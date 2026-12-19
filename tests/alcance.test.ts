// Alcance real: a mira dourada (strikeReach) tem que bater com o que o golpe alcança de fato,
// contando o passo para dentro do golpe. Adaga curta, lança longa.
import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim.ts';
import { BTN, neutralInput } from '../src/sim/input.ts';
import { flatWorld } from '../src/sim/world/arenas.ts';
import { strikeReach } from '../src/sim/combat/combat.ts';
import { LOADOUTS } from '../src/sim/data.ts';

async function lands(att: string, dist: number, btn: number, kind?: string): Promise<boolean> {
  const sim = await Sim.create({ seed: 4, mode: 'sandbox', world: flatWorld() });
  sim.addKnight({ x: 0, y: 0, z: 0 }, 0, att, 'A');
  sim.addKnight({ x: 0, y: 0, z: dist }, Math.PI, 'gambeson', 'V');
  const ia = neutralInput(0), iv = neutralInput(Math.PI);
  for (let i = 0; i < 60; i++) sim.step([ia, iv]);
  let hit = false;
  for (let i = 0; i < 80 && !hit; i++) {
    ia.buttons = i < 3 ? btn : 0;
    sim.step([ia, iv]);
    hit = sim.events.some((e) => e.type === 'hit' && (!kind || e.kind === kind));
  }
  sim.dispose();
  return hit;
}

describe('alcance', () => {
  for (const [att, btn, kind] of [['gambeson', BTN.ATTACK], ['spearman', BTN.THRUST], ['spearman', BTN.ATTACK, 'thrust']] as const) {
    const r = strikeReach(LOADOUTS[att].weapon);
    it(`${att} (${btn === BTN.ATTACK ? 'clique' : 'R'}): acerta na borda da mira dourada (${r.toFixed(1)} m) e erra bem além`, async () => {
      // a estocada da lança tem que entrar de ponta, não só raspar o braço
      expect(await lands(att, r - 0.05, btn, kind)).toBe(true);
      expect(await lands(att, r + 0.7, btn)).toBe(false);
    });
  }
  it('a lança alcança mais longe que a adaga', () => {
    expect(strikeReach('spear')).toBeGreaterThan(strikeReach('dagger') + 1);
  });
});
