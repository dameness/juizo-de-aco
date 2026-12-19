// Defesa e luta de armadura: estados que não podem ficar presos, alvos que não podem ser agarrados, parry/resposta.
import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim.ts';
import { BTN, neutralInput, type InputFrame } from '../src/sim/input.ts';
import { flatWorld } from '../src/sim/world/arenas.ts';
import type { SimEvent } from '../src/sim/events.ts';
import type { Knight } from '../src/sim/knight/knight.ts';

interface Pair { sim: Sim; a: Knight; v: Knight; ia: InputFrame; iv: InputFrame }

async function pair(dist: number, foe = 'duelist', seed = 3): Promise<Pair> {
  const sim = await Sim.create({ seed, mode: 'sandbox', world: flatWorld() });
  const a = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'fullplate', 'A');
  const v = sim.addKnight({ x: 0, y: 0, z: dist }, Math.PI, foe, 'V');
  const ia = neutralInput(0), iv = neutralInput(Math.PI);
  for (let i = 0; i < 60; i++) sim.step([ia, iv]);
  return { sim, a, v, ia, iv };
}

function run(p: Pair, n: number, aBtn: (i: number) => number, vBtn: (i: number) => number = () => 0): SimEvent[] {
  const ev: SimEvent[] = [];
  for (let i = 0; i < n; i++) {
    p.ia.buttons = aBtn(i);
    p.iv.buttons = vBtn(i);
    p.sim.step([p.ia, p.iv]);
    ev.push(...p.sim.events);
  }
  return ev;
}

const grabAt0 = (i: number) => (i < 2 ? BTN.GRAB : 0);

describe('defesa', () => {
  it('agarrão que se desfaz sozinho solta também quem segurava (não fica preso no agarrão)', async () => {
    const q = await pair(0.9);
    const ev = run(q, 130, grabAt0);
    expect(ev.some((e) => e.type === 'grapple' && e.move === 'release')).toBe(true);
    expect(q.v.combat.act).toBe('none');
    expect(q.a.combat.act).toBe('none');
    expect(q.a.canAct()).toBe(true);
    // e volta a golpear
    const ev2 = run(q, 40, (i) => (i < 2 ? BTN.ATTACK : 0));
    expect(ev2.some((e) => e.type === 'swing' && e.knight === q.a.id)).toBe(true);
    q.sim.dispose();
  });
});
