import { describe, it, expect } from 'vitest';
import { Match, LOADOUT_INFO, randomFoe, DIFFICULTY_ORDER, type MatchCfg } from '../src/game/match.ts';
import { DIFFICULTIES, DuelBot, type Difficulty } from '../src/sim/ai/duelist.ts';
import { Room, type Peer } from '../src/net/room.ts';
import { decodeInput, encodeInput, simHash, type WireInput } from '../src/net/proto.ts';
import { neutralInput } from '../src/sim/input.ts';
import { runNovice } from '../scripts/lib/novato.ts';

// O Escudeiro (a dificuldade mais fácil) golpeia mais devagar e pune menos abertura. O fator do golpe sai da cfg da
// partida (Match.spawn), nunca do bot: no online o servidor cria bots que os clientes não têm.
const SLOW = DIFFICULTIES.escudeiro.swing!;
const base: MatchCfg = { mode: 'duel', seed: 5, loadout: 'duelist', foe: 'mail', difficulty: 'escudeiro', ai: 'bot' };
const swings = (m: Match) => m.sim.knights.map((k) => k.combat.swing);

describe('Escudeiro: golpe mais lento', () => {
  it('só o Escudeiro tem os botões que o amansam', () => {
    expect(SLOW).toBeGreaterThanOrEqual(0.75);
    expect(SLOW).toBeLessThanOrEqual(0.85);
    for (const d of DIFFICULTY_ORDER) if (d !== 'escudeiro') { expect(DIFFICULTIES[d].swing).toBeUndefined(); expect(DIFFICULTIES[d].punish).toBeUndefined(); }
  });

  it('duelo e torneio: o bot em 0,8, você em 1; nas outras dificuldades, todos em 1', async () => {
    const cases: [Partial<MatchCfg>, number][] = [
      [{}, SLOW], [{ difficulty: 'cavaleiro' }, 1], [{ difficulty: 'campeao' }, 1], [{ difficulty: 'carrasco' }, 1],
      // torneio: manda a dificuldade do campeão, não a da cfg
      [{ champion: 'mendo', difficulty: 'carrasco' }, SLOW], [{ champion: 'bertrand' }, 1], [{ champion: 'juiz' }, 1],
      // treino livre contra o bot
      [{ mode: 'sandbox' }, SLOW],
    ];
    for (const [c, want] of cases) {
      const m = await Match.create({ ...base, ...c });
      expect(swings(m), JSON.stringify(c)).toEqual([1, want]);
      // o piloto automático (vídeo, demonstração) não mexe no cavaleiro do jogador
      m.autopilot('escudeiro');
      expect(m.player!.combat.swing).toBe(1);
      m.dispose();
    }
  });

  it('times e battle royale: cada bot com o fator da dificuldade dele, humanos em 1', async () => {
    const t = await Match.create({ ...base, mode: 'team', teamSize: 3 });
    for (const k of t.sim.knights) expect(k.combat.swing).toBe(k === t.player ? 1 : SLOW);
    t.dispose();
    const br = await Match.create({ ...base, mode: 'br', difficulty: 'cavaleiro' });
    let slow = 0, full = 0;
    for (const k of br.sim.knights) {
      const b = br.brBots[k.id];
      expect(k.combat.swing).toBe(b?.duel.diff.swing ?? 1);
      if (b) { if (k.combat.swing === SLOW) slow++; else full++; }
    }
    expect(br.player!.combat.swing).toBe(1);
    expect(slow).toBeGreaterThan(0); // no BR a dificuldade é sorteada por bot: há dos dois
    expect(full).toBeGreaterThan(0);
    br.dispose();
  });

  it('o golpe a pé demora 1/0,8; a cavalo, o fator não vale', async () => {
    const m = await Match.create({ ...base, difficulty: 'cavaleiro' });
    const c = m.foe!.combat;
    m.step(null);
    const v = c.speed;
    c.swing = SLOW; m.step(null);
    expect(c.speed / v).toBeCloseTo(SLOW, 6);
    m.dispose();
    const h = await Match.create({ ...base, map: 'tiltyard', mounted: true });
    h.step(null);
    expect(h.foe!.mount).toBeGreaterThanOrEqual(0);
    expect(h.foe!.combat.swing).toBe(SLOW);
    const rode = h.foe!.combat.speed;
    h.foe!.combat.swing = 1; h.step(null);
    expect(h.foe!.combat.speed).toBeCloseTo(rode, 6);
    h.dispose();
  });

  it('o aviso do aparo (impactEta) acompanha o golpe lento: erra tão pouco quanto no golpe normal', async () => {
    // o adversário golpeia um alvo parado; no começo de cada golpe guarda quando a lâmina deve chegar e confere no acerto
    const late = async (difficulty: Difficulty, swing: number) => {
      const errs: number[] = [];
      for (const seed of [1, 2]) {
        const m = await Match.create({ ...base, seed, difficulty, foe: 'duelist' });
        const foe = m.foe!, me = m.player!;
        foe.combat.swing = swing; me.training = me.spar = true;
        const f = neutralInput(me.yaw);
        let id = -1, due = -1;
        for (let i = 0; i < 60 * 15; i++) {
          m.step(f); m.pending.length = 0;
          const c = foe.combat;
          if (c.attacking && c.swingId !== id) { id = c.swingId; due = i / 60 + c.impactEta(); }
          for (const e of m.sim.events) if (e.type === 'hit' && e.attacker === foe.id && due >= 0) { errs.push(i / 60 - due); due = -1; }
        }
        m.dispose();
      }
      expect(errs.length).toBeGreaterThan(3);
      return errs.reduce((a, b) => a + Math.abs(b), 0) / errs.length;
    };
    const normal = await late('escudeiro', 1), slow = await late('escudeiro', SLOW);
    console.log(`erro do aviso: normal ${(normal * 1000).toFixed(0)} ms, lento ${(slow * 1000).toFixed(0)} ms`);
    expect(slow).toBeLessThan(normal + 0.04);
  }, 60_000);
});

describe('Escudeiro: online', () => {
  const peer = (name: string): Peer => ({ name, send: () => {} });

  it('quem cai vira bot no servidor sem mudar o golpe do cavaleiro dele', async () => {
    for (const mode of ['duel', 'team', 'br'] as const) {
      const room = new Room('ESCU', { mode, difficulty: 'escudeiro', teamSize: 2, count: 4 }, 5);
      const a = peer('Ana'), b = peer('Bia');
      room.join(a, 'duelist'); room.join(b, 'mail');
      await room.start();
      room.onMessage(a, { t: 'ready' }); room.onMessage(b, { t: 'ready' });
      const m = room.match!, k = m.seatKnights[1];
      const before = swings(m);
      room.leave(b);
      expect(m.bots[k.id] ?? m.brBots[k.id]).toBeTruthy();
      for (let i = 0; i < 30; i++) room.tick();
      expect(swings(m)).toEqual(before);
      for (const s of m.seatKnights) expect(s.combat.swing).toBe(1);
      room.dispose();
    }
  }, 60_000);

  it('com um bot de Escudeiro no lugar de quem caiu, servidor e cliente seguem com hashes iguais', async () => {
    for (const mode of ['duel', 'team'] as const) {
      const cfg: MatchCfg = { ...base, mode, seed: 77, teamSize: 2, seats: [{ name: 'A', loadout: 'duelist', team: 0 }, { name: 'B', loadout: 'mail', team: 1 }] };
      const srv = await Match.create({ ...cfg, me: -1 }), cli = await Match.create({ ...cfg, me: 0 });
      expect(swings(cli)).toEqual(swings(srv));
      let hits = 0;
      for (let s = 0; s < 900; s++) {
        // os dois caem, um depois do outro: só o servidor tem os bots deles
        if (s === 60 || s === 120) { const k = srv.seatKnights[s / 60 - 1]; srv.bots[k.id] = new DuelBot(k, 'escudeiro', 5 + s); }
        const used: WireInput[] = [];
        srv.step(null, (mm) => { for (const f of mm.inputs) { const w = encodeInput(f); decodeInput(w, f); used.push(w); } });
        cli.stepNet(used.map((w) => decodeInput(w)));
        for (const e of srv.sim.events) if (e.type === 'hit') hits++;
        srv.pending.length = cli.pending.length = 0;
        if (s % 20 === 0) expect(simHash(cli.sim), `${mode} passo ${s}`).toBe(simHash(srv.sim));
      }
      expect(hits).toBeGreaterThan(0); // lutaram de verdade
      srv.dispose(); cli.dispose();
    }
  }, 60_000);
});

describe('Escudeiro: adversário sorteado e dureza', () => {
  it('"Qualquer um" não sorteia arqueiro nem besteiro no Escudeiro; nas outras saem todas as classes', () => {
    const all = Object.keys(LOADOUT_INFO).filter((n) => n !== 'gambeson').sort();
    for (const d of DIFFICULTY_ORDER) {
      const got = new Set<string>();
      for (let s = 0; s < 60; s++) got.add(randomFoe(d, s));
      expect([...got].sort(), d).toEqual(d === 'escudeiro' ? all.filter((n) => n !== 'archer' && n !== 'crossbowman') : all);
    }
  });

  it('o iniciante que só aperta botões morre bem menos no Escudeiro do que no Cavaleiro', async () => {
    // lote pequeno e determinístico (as taxas de verdade são de scripts/novato.ts): mortes antes de 20 s
    const early = async (difficulty: Difficulty) => {
      let n = 0;
      for (const seed of [1, 2, 3]) for (const foe of ['duelist', 'brute']) {
        const r = await runNovice(seed, foe, { policy: 'toques', difficulty, maxSec: 20 });
        if (!r.win && !r.timeout) n++;
      }
      return n;
    };
    const easy = await early('escudeiro'), knight = await early('cavaleiro');
    console.log(`mortes antes de 20 s em 6 lutas: Escudeiro ${easy}, Cavaleiro ${knight}`);
    expect(easy).toBeLessThanOrEqual(2);
    expect(knight).toBeGreaterThanOrEqual(easy + 3);
  }, 60_000);
});
