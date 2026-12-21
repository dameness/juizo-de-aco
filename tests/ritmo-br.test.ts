// Ritmo do BR: calendário da zona (8–12 min), esconderijo garantido perto de cada nascimento e bots que saqueiam antes de caçar.
// Medição por seed: `node scripts/ritmo-br.ts`.
import { describe, expect, it } from 'vitest';
import { Match } from '../src/game/match.ts';
import { Zone, ZONE_STAGES, ZONE_TOTAL } from '../src/sim/br/zone.ts';
import { Rng } from '../src/sim/rng.ts';
import { rollLoot } from '../src/sim/br/loot.ts';
import { valleyWorld } from '../src/sim/world/valley.ts';

describe('ritmo do BR', () => {
  it('a muralha leva de 9 a 12 min e a primeira fase fica parada por 2–3 min', () => {
    expect(ZONE_TOTAL).toBeGreaterThanOrEqual(9 * 60);
    expect(ZONE_TOTAL).toBeLessThanOrEqual(12 * 60);
    expect(ZONE_STAGES[0].wait).toBeGreaterThanOrEqual(120);
    expect(ZONE_STAGES[0].wait).toBeLessThanOrEqual(180);
    // as esperas seguintes não crescem
    for (let i = 1; i < ZONE_STAGES.length; i++) expect(ZONE_STAGES[i].wait).toBeLessThanOrEqual(ZONE_STAGES[i - 1].wait);
  });

  it('zoneScale (parâmetro zs) acelera o calendário inteiro', () => {
    const z = new Zone({ x: 0, z: 0 }, new Rng(1), 0.1);
    const ev: unknown[] = [];
    let t = 0;
    while (z.phase !== 'closed' && t < ZONE_TOTAL) { z.step(1 / 60, (e) => ev.push(e)); t += 1 / 60; }
    expect(z.phase).toBe('closed');
    expect(t).toBeLessThan(ZONE_TOTAL * 0.1 + 1);
    expect(t).toBeGreaterThan(ZONE_TOTAL * 0.1 - 1);
  });

  it('todo ponto de nascimento tem um recipiente a no máximo 15 m, em várias seeds', () => {
    for (const seed of [1, 2, 3, 5, 8, 13]) {
      const w = valleyWorld(seed);
      for (const sp of w.spawns) {
        const d = Math.min(...w.loot!.map((l) => Math.hypot(l.reach.x - sp.pos.x, l.reach.z - sp.pos.z)));
        expect(d, `seed ${seed}`).toBeLessThanOrEqual(15);
      }
    }
  });

  it('o acampamento dá peça de armadura em mais de 60% das aberturas', () => {
    const rng = new Rng(99);
    let hit = 0;
    const N = 400;
    for (let i = 0; i < N; i++) if (rollLoot('camp', rng).some((it) => it.kind === 'armor')) hit++;
    expect(hit / N).toBeGreaterThan(0.6);
  });

  it('bots só de bots, seeds 1–3: no máximo 2 de 16 morrem nos primeiros 90 s', async () => {
    // medido: 1, 0 e 1 mortes (antes da mudança a primeira morte vinha em 34–61 s, com várias até os 90 s)
    for (const seed of [1, 2, 3]) {
      const m = await Match.create({ mode: 'br', seed, loadout: 'gambeson', foe: 'gambeson', difficulty: 'cavaleiro', ai: 'idle', allBots: true, count: 16 });
      for (let i = 0; i < 90 * 60; i++) m.step(null);
      expect(16 - m.sim.br!.aliveCount, `seed ${seed}`).toBeLessThanOrEqual(2);
      m.dispose();
    }
  }, 120_000);
});
