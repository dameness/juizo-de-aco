import { describe, it, expect } from 'vitest';
import { NetServer } from '../src/net/server.ts';
import { NetClient, type Transport } from '../src/net/client.ts';
import { decodeInput, encodeInput, roomCode } from '../src/net/proto.ts';
import { Match, type MatchCfg } from '../src/game/match.ts';
import { BTN, neutralInput, quantizeInput, type InputFrame } from '../src/sim/input.ts';

/** WebSocket com atraso simulado nos dois sentidos (ordem preservada, com variação). */
class LaggySocket implements Transport {
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private ws: WebSocket;
  private up: { at: number; d: string }[] = [];
  private down: { at: number; d: unknown }[] = [];
  private seed: number;
  private timer: ReturnType<typeof setInterval>;
  readonly lag: number;
  constructor(url: string, lag: number, seed: number) {
    this.lag = lag; this.seed = seed;
    this.ws = new WebSocket(url);
    this.ws.onopen = () => this.onopen?.();
    this.ws.onclose = () => { clearInterval(this.timer); this.onclose?.(); };
    this.ws.onerror = () => this.onerror?.();
    this.ws.onmessage = (ev) => this.down.push({ at: this.when(this.down), d: ev.data });
    // uma fila por sentido, entregue em ordem quando vence o atraso de cada mensagem
    this.timer = setInterval(() => {
      const now = performance.now();
      while (this.up.length && this.up[0].at <= now) { const m = this.up.shift()!; if (this.ws.readyState === 1) this.ws.send(m.d); }
      while (this.down.length && this.down[0].at <= now) this.onmessage?.({ data: this.down.shift()!.d });
    }, 2);
  }
  private when(q: { at: number }[]) {
    this.seed = (this.seed * 16807) % 2147483647;
    const at = performance.now() + this.lag / 2 + (this.seed % 1000) / 1000 * this.lag * 0.4;
    return Math.max(at, q.length ? q[q.length - 1].at : 0);
  }
  send(data: string) { this.up.push({ at: this.when(this.up), d: data }); }
  close() { clearInterval(this.timer); this.ws.close(); }
}

const until = async (cond: () => boolean, ms: number) => {
  const t0 = performance.now();
  while (!cond()) { if (performance.now() - t0 > ms) throw new Error('tempo esgotado'); await new Promise((r) => setTimeout(r, 5)); }
};

/** Um jogador headless: monta a partida quando o servidor manda e dá os passos conforme chegam. */
class Bot {
  readonly c: NetClient;
  m: Match | null = null;
  readonly drive: (m: Match, step: number) => InputFrame;
  constructor(url: string, name: string, lag: number, seed: number, drive: (m: Match, step: number) => InputFrame) {
    this.drive = drive;
    this.c = new NetClient(new LaggySocket(url, lag, seed), name);
    this.c.onStart = (cfg: MatchCfg) => void Match.create(cfg).then((m) => { this.m?.dispose(); this.m = m; this.c.ready(); });
  }
  pump() {
    const m = this.m;
    if (!m) return;
    // muito atrás (máquina carregada): alcança sem "desenhar", como o jogo
    if (this.c.catching) { this.c.fastForward(m, 10); return; }
    for (let n = this.c.due(); n > 0; n--) {
      const f = this.c.next()!;
      m.stepNet(f);
      this.c.check(m.sim);
      this.c.sendInput(this.drive(m, this.c.stepped));
    }
  }
  close() { this.c.close(); this.m?.dispose(); this.m = null; }
}

describe('online', () => {
  it('entrada vai e volta exata; código de sala legível', () => {
    const f: InputFrame = { moveX: 0.37, moveZ: -1, yaw: 2.123456, pitch: -0.3, buttons: BTN.ATTACK | BTN.GUARD, lockTarget: 3, slot: 1, inv: 0x2a5c6, invItem: (1 << 24) + 77 };
    expect(decodeInput(encodeInput(f))).toEqual(quantizeInput(f));
    expect(decodeInput(encodeInput(decodeInput(encodeInput(f))))).toEqual(quantizeInput(f));
    expect(roomCode(12345)).toMatch(/^[A-HJKMNP-Z]{4}$/);
  });

  it('duelo entre dois clientes com atraso: as três sims batem passo a passo', async () => {
    const srv = new NetServer({ hz: 180, dist: null, log: () => {} });
    const port = await srv.listen(0);
    const url = `ws://127.0.0.1:${port}/ws`;
    // A anda para frente e corta; B segura a guarda e chuta de vez em quando
    const a = new Bot(url, 'Ana', 60, 7, (m, s) => {
      const k = m.player!, f = neutralInput(k.yaw);
      f.moveZ = 1; f.lockTarget = m.foe?.id ?? -1; f.buttons = s % 50 < 3 ? BTN.ATTACK : 0; return f;
    });
    const b = new Bot(url, 'Bia', 90, 11, (m, s) => {
      const k = m.player!, f = neutralInput(k.yaw);
      f.lockTarget = m.foe?.id ?? -1; f.buttons = BTN.GUARD | (s % 90 < 2 ? BTN.KICK : 0); return f;
    });
    const pump = setInterval(() => { a.pump(); b.pump(); }, 3);
    try {
      await until(() => a.c.connected && b.c.connected, 3000);
      a.c.create({ mode: 'duel', difficulty: 'cavaleiro', teamSize: 4, count: 16 }, 'fullplate');
      await until(() => !!a.c.lobby, 3000);
      b.c.join(a.c.lobby!.code.toLowerCase(), 'mail');
      await until(() => (a.c.lobby?.players.length ?? 0) === 2, 3000);
      expect(a.c.lobby!.players.map((p) => p.name)).toEqual(['Ana', 'Bia']);
      a.c.send({ t: 'start' });
      await until(() => !!a.m && !!b.m, 15000);
      const spawnZ = a.m!.player!.pos.z;
      await until(() => a.c.stepped >= 480 && b.c.stepped >= 480, 30000).catch((e) => {
        const r = [...srv.rooms.values()][0];
        throw new Error(`${e.message}: a ${a.c.stepped}/${a.c.buffered} b ${b.c.stepped}/${b.c.buffered} sala ${r?.step} esperando ${r?.waiting}`);
      });
      expect(a.c.checked).toBeGreaterThan(5);
      expect(b.c.checked).toBeGreaterThan(5);
      expect(a.c.desyncAt).toBe(-1);
      expect(b.c.desyncAt).toBe(-1);
      // cada um dirige o próprio cavaleiro e vê o do outro
      expect(a.m!.player!.name).toBe('Ana');
      expect(b.m!.player!.name).toBe('Bia');
      expect(a.m!.player!.id).not.toBe(b.m!.player!.id);
      expect(Math.abs(a.m!.player!.pos.z - spawnZ)).toBeGreaterThan(1);
      expect(a.m!.sim.knights[0].eq.armor.helmet?.piece).toBe(b.m!.sim.knights[0].eq.armor.helmet?.piece);
      // o servidor está à frente dos clientes, mas é a mesma luta
      const room = [...srv.rooms.values()][0];
      expect(room.step).toBeGreaterThanOrEqual(a.c.stepped);
    } finally {
      clearInterval(pump); a.close(); b.close(); srv.close();
    }
  }, 60000);

  it('times com bots nas vagas; quem cai vira bot e a sala segue em sincronia', async () => {
    const srv = new NetServer({ hz: 240, dist: null, log: () => {} });
    const port = await srv.listen(0);
    const url = `ws://127.0.0.1:${port}/ws`;
    const fight = (m: Match, s: number) => {
      const k = m.player!, f = neutralInput(k.yaw);
      if (!k.dead) { f.moveZ = 1; f.buttons = s % 40 < 3 ? BTN.ATTACK : 0; }
      return f;
    };
    const a = new Bot(url, 'Ana', 40, 3, fight), b = new Bot(url, 'Bia', 70, 5, fight);
    const pump = setInterval(() => { a.pump(); b.pump(); }, 3);
    try {
      await until(() => a.c.connected && b.c.connected, 3000);
      a.c.create({ mode: 'team', difficulty: 'escudeiro', teamSize: 3, count: 16 }, 'duelist');
      await until(() => !!a.c.lobby, 3000);
      b.c.join(a.c.lobby!.code, 'brute');
      await until(() => (a.c.lobby?.players.length ?? 0) === 2, 3000);
      expect(a.c.lobby!.players.map((p) => p.team)).toEqual([0, 1]);
      a.c.send({ t: 'start' });
      await until(() => !!a.m && !!b.m, 20000);
      expect(a.m!.sim.knights.length).toBe(6);
      expect(a.m!.player!.team).toBe(0);
      expect(b.m!.player!.team).toBe(1);
      await until(() => a.c.stepped >= 300 && b.c.stepped >= 300, 30000);
      const bid = b.m!.player!.id;
      b.close();
      const room = [...srv.rooms.values()][0];
      await until(() => !!room.match!.bots[bid], 3000);
      const at = a.c.stepped;
      await until(() => a.c.stepped >= at + 480, 30000);
      expect(a.c.checked).toBeGreaterThan(8);
      expect(a.c.desyncAt).toBe(-1);
    } finally {
      clearInterval(pump); a.close(); srv.close();
    }
  }, 90000);
});
