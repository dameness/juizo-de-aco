import { describe, it, expect } from 'vitest';
import { NetServer } from '../src/net/server.ts';
import { NetClient } from '../src/net/client.ts';
import { HASH_EVERY, InputLog, decodeInput, encodeInput, simHash, type WireInput } from '../src/net/proto.ts';
import { Room, type Peer } from '../src/net/room.ts';
import { Match, type MatchCfg } from '../src/game/match.ts';
import { DuelBot } from '../src/sim/ai/duelist.ts';
import { BTN, neutralInput, type InputFrame } from '../src/sim/input.ts';
import type { ServerMsg } from '../src/net/proto.ts';

const until = async (cond: () => boolean, ms: number, what = '') => {
  const t0 = performance.now();
  while (!cond()) { if (performance.now() - t0 > ms) throw new Error(`tempo esgotado ${what}`); await new Promise((r) => setTimeout(r, 3)); }
};

/** Um jogador headless (WebSocket de verdade): monta a partida quando o servidor manda; reconectando, refaz a partida
 *  sem "desenhar" (fastForward) e depois joga no ritmo normal. Guarda o próprio resumo a cada HASH_EVERY passos. */
class Player {
  readonly c: NetClient;
  m: Match | null = null;
  readonly mine = new Map<number, number>();
  readonly drive: (m: Match, step: number) => InputFrame;
  constructor(url: string, name: string, drive: (m: Match, step: number) => InputFrame) {
    this.drive = drive;
    this.c = NetClient.connect(url, name);
    this.c.onStart = (cfg: MatchCfg) => void Match.create(cfg).then((m) => { this.m?.dispose(); this.m = m; this.c.ready(); });
  }
  pump() {
    const m = this.m;
    if (!m) return;
    const rec = () => { if (this.c.stepped % HASH_EVERY === 0) this.mine.set(this.c.stepped, simHash(m.sim)); };
    if (this.c.catching) {
      // como no navegador: um pedaço de tempo por quadro; o resumo é anotado a cada passo
      const t0 = performance.now();
      while (this.c.catching && this.c.buffered && performance.now() - t0 < 15) { this.c.fastForward(m, 0); rec(); }
      return;
    }
    for (let n = this.c.due(); n > 0; n--) {
      m.stepNet(this.c.next()!);
      m.pending.length = 0;
      this.c.check(m.sim);
      rec();
      this.c.sendInput(this.drive(m, this.c.stepped));
    }
  }
  close() { this.c.close(); this.m?.dispose(); this.m = null; }
}

/** Segura a guarda parado; mira marcada (o teste confere que o servidor usa a entrada dele depois de devolver o cavaleiro). */
const guard = (pitch: number) => (m: Match) => {
  const k = m.player!, f = neutralInput(k.yaw);
  f.pitch = pitch; f.lockTarget = m.cfg.mode === 'duel' ? m.foe?.id ?? -1 : -1; f.buttons = k.dead ? 0 : BTN.GUARD;
  return f;
};

describe('online: reconexão', () => {
  // battle royale de 2: o bot de BR sai atrás de saque e a zona só fecha minutos depois (num duelo o bot mataria A antes
  // do fim do teste numa máquina carregada, e a sala para de rodar 20 s depois do resultado)
  it('B cai no meio da partida, A segue jogando, B volta: refaz a partida, recebe o cavaleiro do bot e os dois batem com o servidor', async () => {
    const srv = new NetServer({ hz: 120, dist: null, log: () => {} });
    const port = await srv.listen(0);
    const url = `ws://127.0.0.1:${port}/ws`;
    const a = new Player(url, 'Ana', guard(0.05));
    let b = new Player(url, 'Bia', guard(-0.1234));
    const pump = setInterval(() => { a.pump(); b.pump(); }, 2);
    try {
      await until(() => a.c.connected && b.c.connected, 3000, 'conectar');
      a.c.create({ mode: 'br', difficulty: 'escudeiro', teamSize: 2, count: 2 }, 'fullplate');
      await until(() => !!a.c.lobby, 3000, 'sala');
      b.c.join(a.c.lobby!.code, 'fullplate');
      await until(() => (a.c.lobby?.players.length ?? 0) === 2 && !!b.c.token, 3000, 'entrar');
      const code = a.c.lobby!.code, tok = b.c.token;
      expect(tok).toMatch(/^[0-9a-f-]{36}$/);
      expect(a.c.token).not.toBe(tok); // cada um recebe só a sua
      a.c.send({ t: 'start' });
      await until(() => !!a.m && !!b.m, 15000, 'montar');
      await until(() => a.c.stepped >= 300 && b.c.stepped >= 300, 30000, 'jogar');

      // B cai: o cavaleiro dele vira bot no servidor; A segue
      const room = srv.rooms.get(code)!;
      const bk = room.match!.seatKnights[1];
      b.close();
      await until(() => !!room.match!.brBots[bk.id], 3000, 'bot');
      const backs: string[] = [];
      a.c.onBack = (n) => backs.push(n);
      const at = a.c.stepped;
      await until(() => a.c.stepped >= at + 600, 30000, 'A sozinho');

      // B volta com a ficha (um cliente novo, como depois de recarregar a página)
      b = new Player(url, 'Bia', guard(-0.1234));
      await until(() => b.c.connected, 3000, 'reconectar');
      b.c.join(code.toLowerCase(), 'mail', tok);
      await until(() => !!b.c.startCfg, 5000, 'start da volta');
      expect(b.c.catching).toBe(true);
      const live = b.c.catchTo;
      expect(live).toBeGreaterThan(at + 590);
      expect(b.c.startCfg!.me).toBe(1);
      // enquanto refaz, o bot ainda dirige e o cliente não manda entrada
      expect(room.members[1].rejoining).toBe(true);
      await until(() => !b.c.catching, 60000, `alcançar (${b.c.stepped}/${live})`);
      expect(b.c.stepped).toBeGreaterThanOrEqual(live);
      expect(backs).toEqual(['Bia']);
      // alcançou: a primeira entrada devolve o cavaleiro (o bot sai)
      await until(() => !room.members[1].rejoining, 5000, 'devolver');
      expect(room.match!.brBots[bk.id]).toBeNull();
      expect(room.match!.result).toBeNull();
      expect(b.m!.player!.name).toBe('Bia');
      expect(b.m!.player!.id).toBe(bk.id);
      const after = b.c.stepped;
      await until(() => b.c.stepped >= after + 480 && a.c.stepped >= after + 480, 30000,
        `jogar depois (a ${a.c.stepped} b ${b.c.stepped} depois de ${after}; sala ${room.step}, resultado ${JSON.stringify(room.match!.result)})`);
      // o servidor usa a entrada de B (a mira marcada) de novo
      expect(room.match!.inputs[bk.id].pitch).toBeCloseTo(-0.1234, 3);

      // os dois conferiram com o servidor (o histórico e os passos ao vivo) e os resumos locais batem entre si
      expect(a.c.desyncAt).toBe(-1);
      expect(b.c.desyncAt).toBe(-1);
      expect(b.c.checked).toBeGreaterThanOrEqual(Math.floor((after + 480) / HASH_EVERY) - 2);
      const common = [...b.mine.keys()].filter((t) => a.mine.has(t));
      expect(common.length).toBeGreaterThan(Math.floor((after + 400) / HASH_EVERY) - 2);
      expect(common.some((t) => t > after)).toBe(true);
      for (const t of common) expect(b.mine.get(t), `passo ${t}`).toBe(a.mine.get(t));
    } finally {
      clearInterval(pump); a.close(); b.close(); srv.close();
    }
  }, 120000);

  it('volta com o cavaleiro já morto: refaz até a morte, assiste e segue em sincronia', async () => {
    const srv = new NetServer({ hz: 240, dist: null, log: () => {} });
    const port = await srv.listen(0);
    const url = `ws://127.0.0.1:${port}/ws`;
    // A luta com a IA mais forte (calculada no próprio cliente, entra como entrada de jogador); B fica parado de gibão
    let duel: DuelBot | null = null;
    const a = new Player(url, 'Ana', (m) => {
      const k = m.player!, f = neutralInput(k.yaw);
      if (!duel) duel = new DuelBot(k, 'carrasco', 99);
      return k.dead ? f : duel.think(m.foe, f);
    });
    let b = new Player(url, 'Bia', guard(0));
    const pump = setInterval(() => { a.pump(); b.pump(); }, 2);
    try {
      await until(() => a.c.connected && b.c.connected, 3000, 'conectar');
      a.c.create({ mode: 'duel', difficulty: 'escudeiro', teamSize: 2, count: 2 }, 'brute');
      await until(() => !!a.c.lobby, 3000, 'sala');
      b.c.join(a.c.lobby!.code, 'gambeson');
      await until(() => (a.c.lobby?.players.length ?? 0) === 2 && !!b.c.token, 3000, 'entrar');
      const code = a.c.lobby!.code, tok = b.c.token;
      a.c.send({ t: 'start' });
      await until(() => !!a.m && !!b.m && b.c.stepped >= 120, 15000, 'montar');
      const room = srv.rooms.get(code)!;
      const bk = room.match!.seatKnights[1];
      b.close();
      await until(() => !!room.match!.bots[bk.id], 3000, 'bot');
      // no servidor o cavaleiro de B fica parado (sem bot): A o mata. Só muda quem decide a entrada do servidor, que
      // vai para os clientes como qualquer outra: a partida segue a mesma para todos
      room.match!.bots[bk.id] = null;
      // quanto o Carrasco leva para matar varia muito com o tempo da rede (13 a 170+ s nas medições): folga larga
      await until(() => bk.dead, 330000, 'A matar B');
      const deadAt = room.step;

      b = new Player(url, 'Bia', guard(0));
      await until(() => b.c.connected, 3000, 'reconectar');
      b.c.join(code, 'gambeson', tok);
      await until(() => !!b.c.startCfg, 5000, 'start da volta');
      expect(b.c.catchTo).toBeGreaterThanOrEqual(deadAt);
      await until(() => !b.c.catching && b.c.stepped >= b.c.catchTo + 120, 60000, 'alcançar');
      const me = b.m!.player!;
      expect(me.id).toBe(bk.id);
      expect(me.dead).toBe(true);
      expect(b.m!.result?.loser).toBe(bk.id);
      expect(b.m!.result?.winner).toBe(room.match!.seatKnights[0].id);
      expect(b.c.checked).toBeGreaterThan(Math.floor(deadAt / HASH_EVERY) - 2);
      expect(b.c.desyncAt).toBe(-1);
      expect(a.c.desyncAt).toBe(-1);
      const common = [...b.mine.keys()].filter((t) => a.mine.has(t));
      expect(common.length).toBeGreaterThan(3);
      for (const t of common) expect(b.mine.get(t), `passo ${t}`).toBe(a.mine.get(t));
    } finally {
      clearInterval(pump); a.close(); b.close(); srv.close();
    }
  }, 460000);
});

/** Um jogador falso da sala (sem rede). */
const peer = (name: string) => {
  const got: ServerMsg[] = [];
  const p: Peer & { got: ServerMsg[] } = { name, got, send: (m) => { got.push(m); } };
  return p;
};

describe('online: reconexão na sala', () => {
  it('ficha errada entra como novo (não toma o cavaleiro de ninguém); a certa volta ao mesmo assento com o histórico todo', async () => {
    const room = new Room('ABRJ', { mode: 'duel', difficulty: 'escudeiro', teamSize: 2, count: 2 }, 5);
    const a = peer('Ana'), b = peer('Bia');
    room.join(a, 'duelist'); room.join(b, 'mail');
    const tok = (b.got.filter((x) => x.t === 'lobby').at(-1) as Extract<ServerMsg, { t: 'lobby' }>).tok!;
    await room.start();
    room.onMessage(a, { t: 'ready' }); room.onMessage(b, { t: 'ready' });
    for (let s = 0; s < 150; s++) room.tick();
    room.leave(b);
    for (let s = 0; s < 100; s++) room.tick();
    const intruso = peer('Bia');
    expect(room.join(intruso, 'mail', 'ficha-falsa')).toMatch(/cheia|já começou/);
    const b2 = peer('Bia');
    expect(room.join(b2, 'mail', tok)).toBeNull();
    expect(room.members.length).toBe(2);
    const st = b2.got[0] as Extract<ServerMsg, { t: 'start' }>;
    expect(st).toMatchObject({ t: 'start', you: 1, live: 250 });
    // 250 passos em blocos, na ordem, e os 4 resumos
    const fs = b2.got.filter((x) => x.t === 'f') as Extract<ServerMsg, { t: 'f' }>[];
    expect(fs[0].tick).toBe(0);
    expect(fs.reduce((n, x) => n + x.f.length, 0)).toBe(250);
    const sent = a.got.filter((x) => x.t === 'f') as Extract<ServerMsg, { t: 'f' }>[];
    expect(fs.flatMap((x) => x.f)).toEqual(sent.flatMap((x) => x.f).slice(0, 250));
    expect(b2.got.filter((x) => x.t === 'hash').map((x) => (x as { tick: number }).tick)).toEqual([60, 120, 180, 240]);
    expect(a.got.at(-2)).toEqual({ t: 'back', seat: 1, name: 'Bia' });
    // os próximos passos chegam a ele logo depois do histórico
    room.tick();
    expect((b2.got.filter((x) => x.t === 'f').at(-1) as { tick: number }).tick).toBe(250);
    room.dispose();
  }, 30000);

  it('o registro de entradas devolve exatamente o que guardou, atravessando blocos', () => {
    const log = new InputLog(3);
    const steps: WireInput[][] = [];
    for (let s = 0; s < 3700; s++) {
      const st: WireInput[] = [0, 1, 2].map((k) => [s % 255 - 127, k ? -k : 0, s * 31 - 50000, k * 7, s ^ k, k - 1, (s + k) % 4 - 1, (s * 5 + k) % 4096, s % 7 ? 0 : (1 << 24) + s] as WireInput);
      steps.push(st); log.push(st);
    }
    expect(log.steps).toBe(3700);
    expect(log.slice(0, 3700)).toEqual(steps);
    expect(log.slice(3590, 3610)).toEqual(steps.slice(3590, 3610));
    expect(log.slice(3690, 9999)).toEqual(steps.slice(3690));
  });
});

describe('online: muito atrás do servidor', () => {
  it('aba escondida (passos acumulados): alcança sem desenhar e volta ao ritmo normal, conferindo os resumos', async () => {
    const cfg: MatchCfg = {
      mode: 'duel', seed: 12, loadout: 'duelist', foe: 'mail', ai: 'bot', difficulty: 'escudeiro',
      seats: [{ name: 'A', loadout: 'duelist', team: 0 }, { name: 'B', loadout: 'mail', team: 1 }],
    };
    // "servidor": 900 passos com entradas fixas e os resumos
    const srv = await Match.create({ ...cfg, me: -1 });
    const frames: WireInput[][] = [], hashes: number[] = [];
    for (let s = 1; s <= 900; s++) {
      const used = srv.sim.knights.map((k) => { const f = neutralInput(k.yaw); f.buttons = BTN.GUARD; return encodeInput(f); });
      srv.stepNet(used.map((w) => decodeInput(w)));
      frames.push(used);
      if (s % HASH_EVERY === 0) hashes.push(simHash(srv.sim));
    }
    srv.dispose();
    const sent: string[] = [];
    const ws = { onopen: null as (() => void) | null, onmessage: null as ((ev: { data: unknown }) => void) | null, onclose: null, onerror: null,
      send: (d: string) => { sent.push(d); }, close: () => {} };
    const c = new NetClient(ws, 'A');
    ws.onopen!();
    const deliver = (m: ServerMsg) => ws.onmessage!({ data: JSON.stringify(m) });
    deliver({ t: 'start', cfg, you: 0 });
    const m = await Match.create(c.startCfg!);
    deliver({ t: 'f', tick: 0, f: frames });
    hashes.forEach((h, i) => deliver({ t: 'hash', tick: (i + 1) * HASH_EVERY, h }));
    expect(c.due()).toBe(0);
    expect(c.catching).toBe(true);
    expect(c.catchKind).toBe('atraso');
    c.sendInput(neutralInput());
    expect(sent.some((x) => x.includes('"t":"in"'))).toBe(false); // sem entrada enquanto alcança
    while (c.catching) c.fastForward(m, 50);
    expect(c.buffered).toBeLessThanOrEqual(20);
    for (let n = 0; n < 200 && c.buffered; n++) for (let k = c.due(); k > 0; k--) { m.stepNet(c.next()!); c.check(m.sim); }
    expect(c.stepped).toBe(900);
    expect(c.checked).toBe(15);
    expect(c.desyncAt).toBe(-1);
    c.sendInput(neutralInput());
    expect(sent.some((x) => x.includes('"t":"in"'))).toBe(true);
    m.dispose();
  }, 60000);
});
