// Arco, besta e brasa à distância, com a câmera do jogo tensionando (sobre o ombro, afastada): a mira no peito do alvo
// com a tensão cheia acerta a 10 e 25 m (a queda é compensada até o zero da arma); a 50 m o projétil cai abaixo da mira
// e quem sobe a mira pela régua (marca dos 50 m no peito) acerta. Alvo andando: só antecipando. A brasa vai até o fim
// do alcance e se desfaz no ar depois dele.
import { describe, expect, it } from 'vitest';
import { hitRate, oneShot } from './medir-arco.ts';
import { ARROW, BOLT, SPELL } from '../src/sim/data.ts';
import { lobHeight, lobPitch } from '../src/sim/combat/arrows.ts';
import { Sim } from '../src/sim/sim.ts';
import { BTN, neutralInput } from '../src/sim/input.ts';
import { flatWorld } from '../src/sim/world/arenas.ts';
import { v3 } from '../src/sim/math.ts';

const N = 6;
/** Quanto a marca de `d` m da régua fica abaixo do centro da mira (m, no alvo): o que o jogador sobe. */
const ladderLift = (speed: number, zero: number, d: number) => -lobHeight(speed, ARROW.gravity, lobPitch(speed, ARROW.gravity, zero, 0), d);

describe('arco à distância', () => {
  it('a régua: dentro do zero o centro acerta; aos 50 m a flecha cheia passa ~0,7 m abaixo, o virote ~0,5 m', () => {
    expect(Math.abs(lobHeight(ARROW.speedMax, ARROW.gravity, lobPitch(ARROW.speedMax, ARROW.gravity, 25, 0), 25))).toBeLessThan(0.01);
    const a = ladderLift(ARROW.speedMax, ARROW.zero, 50), b = ladderLift(BOLT.speed, BOLT.zero, 50);
    expect(a).toBeGreaterThan(0.5); expect(a).toBeLessThan(0.95);
    expect(b).toBeGreaterThan(0.3); expect(b).toBeLessThan(a);
  });

  for (const mounted of [false, true]) {
    const who = mounted ? 'montado' : 'a pé';
    it(`${who}: alvo parado, mira no peito com a tensão cheia acerta a 10 e 25 m`, async () => {
      for (const dist of [10, 25]) {
        const r = await hitRate({ dist, mounted }, N);
        expect(r.shots).toBe(N);
        expect(r.wound, `${dist} m`).toBeGreaterThanOrEqual(5 / 6);
        expect(r.regions.torso ?? 0, `${dist} m no tronco`).toBeGreaterThanOrEqual(4);
      }
    });
    it(`${who}: a 50 m a mira no peito cai baixo; subindo pela régua acerta a maioria`, async () => {
      // na mira do peito: quando pega, pega nas pernas
      const low = await hitRate({ dist: 50, mounted }, N);
      const upper = (r: typeof low) => ['torso', 'head', 'neck', 'armR', 'armL', 'forearmR', 'forearmL'].reduce((n, k) => n + (r.regions[k] ?? 0), 0);
      expect(upper(low)).toBe(0);
      const r = await hitRate({ dist: 50, mounted, lift: ladderLift(ARROW.speedMax, ARROW.zero, 50) }, N);
      expect(r.wound).toBeGreaterThanOrEqual(0.66);
      expect(upper(r)).toBeGreaterThanOrEqual(3);
    });
  }

  it('alvo andando de lado a 25 m: sem antecipar passa atrás; antecipando acerta', async () => {
    expect((await hitRate({ dist: 25, walk: true }, 4)).wound).toBe(0);
    expect((await hitRate({ dist: 25, walk: true, lead: true }, N)).wound).toBeGreaterThanOrEqual(5 / 6);
  });

  it('segurando tensionado muito tempo a mira treme (e a mira da tela mostra)', async () => {
    const sim = await Sim.create({ seed: 3, mode: 'sandbox', world: flatWorld() });
    const a = sim.addKnight(v3(0, 0, 0), 0, 'archer', 'A');
    const ia = neutralInput(0);
    for (let i = 0; i < 60; i++) { ia.buttons = BTN.ATTACK; sim.step([ia]); }
    expect(a.combat.draw).toBeGreaterThan(0.95);
    expect(a.combat.aimShake()).toBe(0);
    for (let i = 0; i < 60 * (ARROW.steady + 2); i++) { ia.buttons = BTN.ATTACK; sim.step([ia]); if (a.combat.act !== 'draw') break; }
    if (a.combat.act === 'draw') expect(a.combat.aimShake()).toBeGreaterThan(0.5);
    sim.dispose();
    // firme, a 25 m todas no tronco; segurando 4 s a mais, espalha
    const firm = await hitRate({ dist: 25 }, N), tired = await hitRate({ dist: 25, hold: 240 }, N);
    expect(firm.regions.torso ?? 0).toBeGreaterThan(tired.regions.torso ?? 0);
  });
});

describe('besta e brasa à distância', () => {
  it('besta: 10 e 25 m na mira acerta; 50 m pela régua acerta', async () => {
    for (const dist of [10, 25]) expect((await hitRate({ dist, cls: 'crossbowman' }, N)).wound, `${dist} m`).toBeGreaterThanOrEqual(5 / 6);
    expect((await hitRate({ dist: 50, cls: 'crossbowman', lift: ladderLift(BOLT.speed, BOLT.zero, 50) }, N)).wound).toBeGreaterThanOrEqual(0.66);
  });

  it('brasa: reta, acerta a 10, 25 e 50 m (dentro do alcance); além dele se desfaz no ar antes de chegar', async () => {
    const range = SPELL.ember.speed * SPELL.ember.life;
    expect(range).toBeGreaterThan(50);
    for (const dist of [10, 25, 50]) expect((await hitRate({ dist, cls: 'sorcerer' }, 4)).wound, `${dist} m`).toBe(1);
    const far = await oneShot({ dist: Math.min(74, range + 8), cls: 'sorcerer' }, 1);
    expect(far.shots).toBe(1);
    expect(far.touched).toBe(0);
  });
});
