import { describe, it, expect } from 'vitest';
import { Room, STARVE_RELEASE, type Peer } from '../src/net/room.ts';
import { NetServer } from '../src/net/server.ts';
import { NetClient, PLAYOUT_CALM, PLAYOUT_MAX, PLAYOUT_TARGET, type Transport } from '../src/net/client.ts';
import { decodeInput, encodeInput, simHash, HASH_EVERY, type ClientMsg, type ServerMsg, type WireInput } from '../src/net/proto.ts';
import { Match, type MatchCfg } from '../src/game/match.ts';
import { BTN, STANCE, neutralInput, stanceOf, withStance } from '../src/sim/input.ts';

/** Um jogador falso: guarda o que o servidor manda. */
const peer = (name: string) => {
  const got: ServerMsg[] = [];
  const p: Peer & { got: ServerMsg[] } = { name, got, send: (m) => { got.push(m); } };
  return p;
};

describe('online: sala do servidor', () => {
  it('jogador que some (Alt+Tab, aba escondida) solta as teclas: o cavaleiro para em vez de seguir andando e cortando', async () => {
    const room = new Room('ABCD', { mode: 'duel', difficulty: 'escudeiro', teamSize: 2, count: 2 }, 5);
    const a = peer('Ana'), b = peer('Bia');
    room.join(a, 'duelist'); room.join(b, 'mail');
    await room.start();
    room.onMessage(a, { t: 'ready' }); room.onMessage(b, { t: 'ready' });
    const m = room.match!, ka = m.seatKnights[0];
    const held = neutralInput(ka.yaw);
    held.moveZ = 1; held.buttons = BTN.ATTACK | BTN.SPRINT | withStance(0, STANCE.left); held.pitch = 0.2;
    // A manda um passo andando com o ataque segurado e some; B segue mandando entrada parada
    room.onMessage(a, { t: 'in', seq: 0, f: [encodeInput(held)] });
    for (let s = 0; s < STARVE_RELEASE + 10; s++) {
      room.onMessage(b, { t: 'in', seq: s, f: [encodeInput(neutralInput(m.seatKnights[1].yaw))] });
      room.tick();
      const f = m.inputs[ka.id];
      if (s < STARVE_RELEASE) {
        // um engasgo curto da rede repete a última entrada (segurar a guarda não pisca)
        expect(f.moveZ).toBe(1);
        expect(f.buttons & BTN.ATTACK).toBeTruthy();
      }
    }
    const f = m.inputs[ka.id];
    expect(f.moveZ).toBe(0);
    expect(f.moveX).toBe(0);
    expect(f.buttons & ~(3 << 12)).toBe(0);
    // a postura da guarda e a mira ficam onde estavam
    expect(stanceOf(f.buttons)).toBe(STANCE.left);
    expect(f.pitch).toBeCloseTo(0.2, 4);
    // a entrada que vai para os clientes é a mesma que o servidor usou
    const last = a.got.filter((x) => x.t === 'f').at(-1) as Extract<ServerMsg, { t: 'f' }>;
    expect(last.f.at(-1)![ka.id][1]).toBe(0);
    // quando volta a mandar, anda de novo
    room.onMessage(a, { t: 'in', seq: 1, f: [encodeInput(held)] });
    room.tick();
    expect(m.inputs[ka.id].moveZ).toBe(1);
    room.dispose();
  }, 30000);

  it('entrada absurda da rede é limitada (movimento no máximo 1, mira de verdade)', async () => {
    const room = new Room('ABCE', { mode: 'duel', difficulty: 'escudeiro', teamSize: 2, count: 2 }, 9);
    const a = peer('Ana');
    room.join(a, 'duelist');
    await room.start();
    room.onMessage(a, { t: 'ready' });
    const ka = room.match!.seatKnights[0];
    room.onMessage(a, { t: 'in', seq: 0, f: [[9999, -9999, 31416, 99999, BTN.GUARD, 3, 7, -5, 12]] });
    room.tick();
    const f = room.match!.inputs[ka.id];
    expect(f.moveX).toBe(1);
    expect(f.moveZ).toBe(-1);
    expect(f.pitch).toBeCloseTo(Math.PI / 2, 3);
    expect(f.slot).toBe(2);
    expect(f.buttons).toBe(BTN.GUARD);
    expect(f.inv).toBe(0);
    expect(f.invItem).toBe(12);
    room.dispose();
  }, 30000);
});

/** Socket falso: o teste entrega as mensagens do servidor na hora que quiser. */
class FakeSocket implements Transport {
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readonly sent: ClientMsg[] = [];
  send(d: string) { this.sent.push(JSON.parse(d) as ClientMsg); }
  close() { this.onclose?.(); }
  deliver(m: ServerMsg) { this.onmessage?.({ data: JSON.stringify(m) }); }
}

describe('online: conferência do resumo no cliente', () => {
  const cfg: MatchCfg = {
    mode: 'duel', seed: 31, loadout: 'duelist', foe: 'mail', ai: 'bot', difficulty: 'escudeiro',
    seats: [{ name: 'A', loadout: 'duelist', team: 0 }, { name: 'B', loadout: 'mail', team: 1 }],
  };
  /** 60 passos de entrada (A anda e corta) e o resumo do "servidor" no passo 60 */
  const serverRun = async () => {
    const srv = await Match.create({ ...cfg, me: -1 });
    const frames: WireInput[][] = [];
    for (let s = 0; s < HASH_EVERY; s++) {
      const used = srv.sim.knights.map((k, i) => {
        const f = neutralInput(k.yaw);
        if (i === 0) { f.moveZ = 1; f.buttons = s % 20 < 2 ? BTN.ATTACK : 0; }
        return encodeInput(f);
      });
      srv.stepNet(used.map((w) => decodeInput(w)));
      frames.push(used);
    }
    const h = simHash(srv.sim);
    srv.dispose();
    return { frames, h };
  };

  for (const order of ['hash antes', 'hash depois'] as const) {
    it(`confere mesmo quando o ${order === 'hash antes' ? 'resumo chega antes do passo' : 'passo já foi dado quando o resumo chega'}`, async () => {
      const { frames, h } = await serverRun();
      for (const wrong of [false, true]) {
        const ws = new FakeSocket();
        const c = new NetClient(ws, 'A');
        ws.onopen!();
        ws.deliver({ t: 'start', cfg, you: 0 });
        const m = await Match.create(c.startCfg!);
        ws.deliver({ t: 'f', tick: 0, f: frames });
        if (order === 'hash antes') ws.deliver({ t: 'hash', tick: HASH_EVERY, h: wrong ? h ^ 1 : h });
        while (c.buffered) { m.stepNet(c.next()!); c.check(m.sim); }
        expect(c.stepped).toBe(HASH_EVERY);
        if (order === 'hash depois') ws.deliver({ t: 'hash', tick: HASH_EVERY, h: wrong ? h ^ 1 : h });
        expect(c.checked).toBe(1);
        expect(c.desyncAt).toBe(wrong ? HASH_EVERY : -1);
        expect(ws.sent.some((x) => x.t === 'desync')).toBe(wrong);
        m.dispose();
      }
    }, 30000);
  }

  it('o resumo vê um braço fora do lugar (antes só olhava a pelve)', async () => {
    const m = await Match.create({ ...cfg, me: -1 });
    m.stepNet(m.sim.knights.map((k) => neutralInput(k.yaw)));
    const h = simHash(m.sim);
    m.sim.knights[1].body.pos[10].x += 1e-9;
    expect(simHash(m.sim)).not.toBe(h);
    m.dispose();
  }, 30000);
});

describe('online: conexão', () => {
  it('distingue a queda (servidor fechou, rede caiu) de sair por vontade própria', () => {
    const a = new FakeSocket(), ca = new NetClient(a, 'A');
    a.onopen!();
    a.onclose!();
    expect(ca.closed).toBe(true);
    expect(ca.dropped).toBe(true);
    const b = new FakeSocket(), cb = new NetClient(b, 'B');
    b.onopen!();
    cb.close();
    expect(cb.closed).toBe(true);
    expect(cb.dropped).toBe(false);
    // caída, a partida só dá os passos que já chegaram e para (sem inventar entrada)
    expect(ca.due()).toBe(0);
  });
});

describe('online: entrar e trocar de time', () => {
  it('quem chega com a partida no resultado entra na sala e joga a próxima; com a luta rolando, espera', async () => {
    const room = new Room('ABCF', { mode: 'duel', difficulty: 'escudeiro', teamSize: 2, count: 2 }, 3);
    const a = peer('Ana'), b = peer('Bia');
    room.join(a, 'duelist');
    await room.start();
    room.onMessage(a, { t: 'ready' });
    room.tick();
    expect(room.join(b, 'mail')).toMatch(/já começou/);
    room.match!.result = { winner: 0, loser: 1, cause: 'x', region: 'x', at: 1 };
    expect(room.join(b, 'mail')).toBeNull();
    const lob = b.got.filter((x) => x.t === 'lobby').at(-1) as Extract<ServerMsg, { t: 'lobby' }>;
    expect(lob.running).toBe(true);
    expect(lob.you).toBe(1);
    // quem espera não recebe as entradas da partida dos outros
    for (let s = 0; s < HASH_EVERY; s++) room.tick();
    expect(b.got.some((x) => x.t === 'f' || x.t === 'hash')).toBe(false);
    expect(a.got.some((x) => x.t === 'f')).toBe(true);
    // a revanche já leva os dois
    room.onMessage(a, { t: 'again' });
    await until(() => b.got.some((x) => x.t === 'start'));
    const st = b.got.find((x) => x.t === 'start') as Extract<ServerMsg, { t: 'start' }>;
    expect(st.you).toBe(1);
    expect(st.cfg.seats!.map((x) => x.name)).toEqual(['Ana', 'Bia']);
    room.onMessage(a, { t: 'ready' }); room.onMessage(b, { t: 'ready' });
    room.tick();
    expect(b.got.some((x) => x.t === 'f')).toBe(true);
    room.dispose();
  }, 30000);

  it('se todos da partida saem, quem esperava vira anfitrião e começa', async () => {
    const room = new Room('ABCG', { mode: 'duel', difficulty: 'escudeiro', teamSize: 2, count: 2 }, 4);
    const a = peer('Ana'), b = peer('Bia');
    room.join(a, 'duelist');
    await room.start();
    room.match!.result = { winner: 0, loser: 1, cause: 'x', region: 'x', at: 1 };
    room.join(b, 'mail');
    room.leave(a);
    const lob = b.got.filter((x) => x.t === 'lobby').at(-1) as Extract<ServerMsg, { t: 'lobby' }>;
    expect(lob.players[lob.you].host).toBe(true);
    room.onMessage(b, { t: 'start' });
    await until(() => b.got.some((x) => x.t === 'start'));
    const st = b.got.find((x) => x.t === 'start') as Extract<ServerMsg, { t: 'start' }>;
    expect(st.cfg.seats!.map((x) => x.name)).toEqual(['Bia']);
    expect(st.you).toBe(0);
    room.dispose();
  }, 30000);

  it('time cheio não aceita mais um (ninguém fica sem cavaleiro)', () => {
    const room = new Room('ABCH', { mode: 'team', difficulty: 'escudeiro', teamSize: 2, count: 16 }, 6);
    const ps = ['Ana', 'Bia', 'Caio'].map(peer);
    for (const p of ps) room.join(p, 'duelist');
    expect(room.members.map((m) => m.team)).toEqual([0, 1, 0]);
    room.onMessage(ps[1], { t: 'team', team: 0 });
    expect(room.members[1].team).toBe(1);
    expect(ps[1].got.at(-1)).toEqual({ t: 'error', msg: 'Esse time está cheio.' });
    room.onMessage(ps[0], { t: 'team', team: 1 });
    expect(room.members[0].team).toBe(1);
    room.dispose();
  });
});

const until = async (cond: () => boolean, ms = 10000) => {
  const t0 = performance.now();
  while (!cond()) { if (performance.now() - t0 > ms) throw new Error('tempo esgotado'); await new Promise((r) => setTimeout(r, 5)); }
};

describe('online: servidor de arquivos', () => {
  it('endereço malformado responde 400 e o servidor continua de pé', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'juizo-dist-'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html>ok');
    const srv = new NetServer({ dist: dir, log: () => {}, simId: 'x' });
    const port = await srv.listen(0);
    try {
      const bad = await fetch(`http://127.0.0.1:${port}/%E0%A4%A`, { signal: AbortSignal.timeout(3000) });
      expect(bad.status).toBe(400);
      const ok = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(3000) });
      expect(ok.status).toBe(200);
      expect(await ok.text()).toContain('ok');
    } finally { srv.close(); }
  });
});

describe('online: sair enquanto a partida é montada', () => {
  it('ninguém troca de assento; o cavaleiro de quem saiu vira bot', async () => {
    const room = new Room('ABCJ', { mode: 'team', difficulty: 'escudeiro', teamSize: 2, count: 16 }, 8);
    const a = peer('Ana'), b = peer('Bia');
    room.join(a, 'duelist'); room.join(b, 'brute');
    const starting = room.start();
    room.leave(a); // sai no meio do Match.create
    await starting;
    const st = b.got.find((x) => x.t === 'start') as Extract<ServerMsg, { t: 'start' }>;
    expect(st.you).toBe(1);
    expect(st.cfg.seats![1].name).toBe('Bia');
    const m = room.match!;
    expect(m.bots[m.seatKnights[0].id]).toBeTruthy();
    expect(m.bots[m.seatKnights[1].id]).toBeFalsy();
    room.dispose();
  }, 30000);

  it('se todos saem enquanto monta, a partida montada é descartada', async () => {
    const room = new Room('ABCK', { mode: 'duel', difficulty: 'escudeiro', teamSize: 2, count: 2 }, 2);
    const a = peer('Ana');
    room.join(a, 'duelist');
    const starting = room.start();
    room.leave(a);
    room.dispose();
    await starting;
    expect(room.match).toBeNull();
  }, 30000);
});

describe('online: aba escondida', () => {
  it('o cliente solta as teclas na hora, mantendo a mira e a postura da guarda', () => {
    const ws = new FakeSocket(), c = new NetClient(ws, 'A');
    ws.onopen!();
    c.release(); // fora de partida: nada
    expect(ws.sent.some((x) => x.t === 'in')).toBe(false);
    ws.deliver({ t: 'start', cfg: { mode: 'duel', seed: 1, loadout: 'duelist', foe: 'mail', ai: 'bot', difficulty: 'escudeiro' }, you: 0 });
    const f = neutralInput(1.25);
    f.moveZ = 1; f.moveX = -1; f.pitch = -0.3; f.lockTarget = 1; f.buttons = BTN.GUARD | BTN.SPRINT | withStance(0, STANCE.right);
    c.sendInput(f);
    c.release();
    const msg = ws.sent.filter((x) => x.t === 'in').at(-1) as Extract<ClientMsg, { t: 'in' }>;
    const got = decodeInput(msg.f[0]);
    expect(got.moveZ).toBe(0);
    expect(got.moveX).toBe(0);
    expect(got.buttons).toBe(withStance(0, STANCE.right));
    expect(got.yaw).toBeCloseTo(1.25, 4);
    expect(got.pitch).toBeCloseTo(-0.3, 4);
    expect(got.lockTarget).toBe(1);
    expect(msg.seq).toBe(1);
  });
});

describe('online: variação da rede', () => {
  it('a pré-carga cresce quando a fila seca (Wi-Fi) e volta a 2 com a rede calma', () => {
    const ws = new FakeSocket(), c = new NetClient(ws, 'A');
    ws.onopen!();
    ws.deliver({ t: 'start', cfg: { mode: 'duel', seed: 1, loadout: 'duelist', foe: 'mail', ai: 'bot', difficulty: 'escudeiro' }, you: 0 });
    const w = [encodeInput(neutralInput()), encodeInput(neutralInput())];
    let tick = 0;
    const recv = (n: number) => { const f = Array.from({ length: n }, () => w); ws.deliver({ t: 'f', tick, f }); tick += n; };
    /** um quadro do jogo: dá os passos devidos */
    const play = () => { let n = 0; for (let k = c.due(); k > 0; k--) { c.next(); n++; } return n; };
    expect(c.target).toBe(PLAYOUT_TARGET);
    // rede com variação: em média um passo por quadro, mas às vezes nada por 4 quadros e depois 5 de uma vez
    const burst = [1, 0, 0, 0, 0, 5];
    let dry = 0;
    for (let i = 0; i < 396; i++) { if (burst[i % 6]) recv(burst[i % 6]); if (play() === 0) dry++; }
    expect(c.target).toBeGreaterThan(PLAYOUT_TARGET);
    expect(c.target).toBeLessThanOrEqual(PLAYOUT_MAX);
    // com a pré-carga maior, a mesma variação não seca mais a fila
    let dryLate = 0;
    for (let i = 0; i < 396; i++) { if (burst[i % 6]) recv(burst[i % 6]); if (play() === 0) dryLate++; }
    expect(dryLate).toBe(0);
    expect(dry).toBeGreaterThan(0);
    // rede calma (um passo por quadro): volta devagar para 2
    for (let i = 0; i < PLAYOUT_CALM * PLAYOUT_MAX; i++) { recv(1); play(); }
    expect(c.target).toBe(PLAYOUT_TARGET);
    expect(c.buffered).toBeLessThanOrEqual(PLAYOUT_TARGET + 2);
  });
});
