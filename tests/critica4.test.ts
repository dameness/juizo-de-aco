// Terceira crítica de fora: cada caso é um defeito que um jogador exigente notaria, reduzido ao mínimo.
import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim.ts';
import { BTN, neutralInput, type InputFrame } from '../src/sim/input.ts';
import { flatWorld } from '../src/sim/world/arenas.ts';
import type { SimEvent } from '../src/sim/events.ts';
import { Equipment } from '../src/sim/knight/equipment.ts';
import { computeStrike, type StrikeInput } from '../src/sim/combat/damage.ts';
import { EXEC, executable } from '../src/sim/combat/execution.ts';
import { B } from '../src/sim/skeleton.ts';
import { deathText } from '../src/game/match.ts';

function headHit(loadout: string, o: Partial<StrikeInput>) {
  const eq = Equipment.fromLoadout(loadout);
  return computeStrike({
    kind: 'blunt', speed: 10, weapon: 'mace', quality: 'common', power: 1, grip: 'normal', bone: B.Head, region: 'head', t: 0.5, angle: 0,
    edge: 1, layers: eq.layersAt('head'), roll: 0.1, roll2: 0.9, victimWeight: eq.armorMass() / 25, closedHelmet: eq.helmetClosed(), ...o,
  });
}

async function pair(a: string, b: string, dist: number) {
  const sim = await Sim.create({ seed: 3, mode: 'sandbox', world: flatWorld() });
  const ka = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, a, 'A');
  const kb = sim.addKnight({ x: 0, y: 0, z: dist }, Math.PI, b, 'B');
  const ia = neutralInput(0), ib = neutralInput(Math.PI);
  for (let i = 0; i < 60; i++) sim.step([ia, ib]);
  const ev: SimEvent[] = [];
  const run = (n: number, f?: (inp: InputFrame) => void) => { for (let i = 0; i < n; i++) { f?.(ia); sim.step([ia, ib]); ev.push(...sim.events); } };
  return { sim, a: ka, b: kb, ia, ev, run };
}

describe('crítica 4', () => {
  it('cutucada fraca na cabeça (cajado, chapa da espada) não atordoa; pancada de verdade atordoa como antes', () => {
    // cajado a 4 m/s no elmo fechado: antes ~1 s de atordoamento (e execução em pé)
    expect(headHit('fullplate', { weapon: 'staff', speed: 4 }).stun).toBe(0);
    // chapa da espada de raspão (corte com o lado vira pancada fraca)
    expect(headHit('fullplate', { kind: 'cut', weapon: 'longsword', speed: 6, edge: 0.3 }).stun).toBe(0);
    // maça a 9 m/s e mordschlag a 11 m/s continuam atordoando bem
    expect(headHit('fullplate', { weapon: 'mace', speed: 9 }).stun).toBeGreaterThan(2);
    expect(headHit('fullplate', { weapon: 'longsword', grip: 'mordschlag', speed: 11 }).stun).toBeGreaterThan(2);
  });

  it('em pé, só se executa com atordoamento que ainda dura', async () => {
    const r = await pair('duelist', 'fullplate', 1.2);
    r.b.stun = EXEC.standStun - 0.05;
    expect(executable(r.b)).toBe(false);
    r.b.stun = 1;
    expect(executable(r.b)).toBe(true);
    r.sim.dispose();
  });

  it('morte por flecha diz flechada (antes: "estocada")', async () => {
    const r = await pair('archer', 'gambeson', 10);
    r.b.hp = 3;
    r.run(60, (inp) => { inp.buttons = BTN.ATTACK; });
    r.run(120, (inp) => { inp.buttons = 0; });
    const d = r.ev.find((e): e is Extract<SimEvent, { type: 'death' }> => e.type === 'death');
    expect(d?.cause).toBe('arrow');
    expect(deathText(d!.cause, d!.region)).toMatch(/^flechada/);
    r.sim.dispose();
  });

  it('morte por brasa diz brasa (antes: "pancada")', async () => {
    const r = await pair('sorcerer', 'gambeson', 9);
    r.b.hp = 3;
    r.run(3, (inp) => { inp.buttons = BTN.ATTACK; inp.pitch = -0.02; });
    r.run(120, (inp) => { inp.buttons = 0; });
    const d = r.ev.find((e): e is Extract<SimEvent, { type: 'death' }> => e.type === 'death');
    expect(d?.cause).toBe('ember');
    expect(deathText(d!.cause, d!.region)).toMatch(/^brasa/);
    r.sim.dispose();
  });
});
