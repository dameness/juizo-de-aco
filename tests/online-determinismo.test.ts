import { describe, it, expect } from 'vitest';
import { Match, type MatchCfg } from '../src/game/match.ts';
import { simHash, encodeInput, decodeInput, NET_VERSION, type WireInput } from '../src/net/proto.ts';
import { NetServer } from '../src/net/server.ts';
import { DuelBot } from '../src/sim/ai/duelist.ts';

// O online só funciona se a sim do cliente der exatamente o mesmo passo que a do servidor. Aqui o "servidor" roda
// a partida com bots no lugar dos humanos (entradas variadas: arco, armas de haste, agarrão, execução) e dois
// "clientes" só recebem as entradas quantizadas: os três hashes têm de bater em todos os passos.
const CASES = [['duel', 'archer', 'spearman'], ['duel', 'axeman', 'maceman'], ['team', 'archer', 'brute'], ['br', 'archer', 'duelist'],
  ['duel', 'crossbowman', 'sorcerer'], ['team', 'sorcerer', 'crossbowman'], ['br', 'sorcerer', 'crossbowman']] as const;

describe('online: determinismo com as armas novas', () => {
  for (const [mode, a, b] of CASES) {
    it(`${mode}: ${a} x ${b}, servidor e dois clientes batem passo a passo`, async () => {
      const cfg: MatchCfg = {
        mode, seed: 77, loadout: 'duelist', foe: 'mail', ai: 'bot', difficulty: 'campeao', teamSize: 3, count: 6,
        seats: [{ name: 'A', loadout: a, team: 0 }, { name: 'B', loadout: b, team: 1 }],
      };
      const srv = await Match.create({ ...cfg, me: -1 });
      const c1 = await Match.create({ ...cfg, me: 0 });
      const c2 = await Match.create({ ...cfg, me: 1 });
      srv.seatKnights.forEach((k, i) => { if (k) srv.bots[k.id] = new DuelBot(k, 'campeao', 5 + i); });
      let bad = -1;
      const seen = new Set<string>();
      for (let s = 0; s < 1500 && bad < 0; s++) {
        const used: WireInput[] = [];
        srv.step(null, (mm) => { for (const f of mm.inputs) { const w = encodeInput(f); decodeInput(w, f); used.push(w); } });
        c1.stepNet(used.map((w) => decodeInput(w)));
        c2.stepNet(used.map((w) => decodeInput(w)));
        for (const e of srv.pending) {
          if (e.type === 'arrowShot') seen.add(e.ember ? 'brasa' : e.bolt ? 'virote' : 'flecha');
          if (e.type === 'cast') seen.add(e.spell);
        }
        srv.pending.length = 0;
        const h = simHash(srv.sim);
        if (simHash(c1.sim) !== h || simHash(c2.sim) !== h) bad = s;
      }
      expect(bad).toBe(-1);
      expect(srv.sim.tick).toBe(1500);
      // as armas de longe dispararam de verdade (senão o teste não cobre o que diz)
      const has = (n: string) => mode === 'duel' && [a as string, b as string].includes(n);
      if (has('archer')) expect(seen.has('flecha')).toBe(true);
      if (has('crossbowman')) expect(seen.has('virote')).toBe(true);
      if (has('sorcerer')) expect(seen.has('brasa')).toBe(true);
      srv.dispose(); c1.dispose(); c2.dispose();
    }, 300000);
  }

  it('o servidor recusa um jogo compilado de outra versão (e aceita o mesmo e o do npm run dev)', () => {
    const srv = new NetServer({ dist: null, log: () => {}, simId: 'abc123' });
    const answer = (b?: string, v = NET_VERSION) => {
      const got: { t: string; msg?: string }[] = [];
      const c = { name: '', room: null, hello: false, send: (m: { t: string }) => got.push(m) };
      (srv as unknown as { onMsg(c: unknown, m: unknown): void }).onMsg(c, { t: 'hello', v, name: 'x', b });
      return got[0];
    };
    expect(answer('abc123').t).toBe('welcome');
    expect(answer('dev').t).toBe('welcome');
    const old = answer('000000');
    expect(old.t).toBe('error');
    expect(old.msg).toMatch(/versões diferentes/);
    expect(answer(undefined, 1).t).toBe('error');
    srv.close();
  });
});
