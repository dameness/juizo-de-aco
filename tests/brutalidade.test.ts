// F3: execuções, rastejar, gemidos e sangramento até a morte.
import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim.ts';
import { BTN, neutralInput } from '../src/sim/input.ts';
import { flatWorld } from '../src/sim/world/arenas.ts';
import { B } from '../src/sim/skeleton.ts';
import type { SimEvent } from '../src/sim/events.ts';

async function setup(att: string, foe: string, dist: number) {
  const sim = await Sim.create({ seed: 5, mode: 'sandbox', world: flatWorld() });
  const a = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, att, 'A');
  const v = sim.addKnight({ x: 0, y: 0, z: dist }, Math.PI, foe, 'V');
  const ia = neutralInput(0), iv = neutralInput(Math.PI);
  for (let i = 0; i < 40; i++) sim.step([ia, iv]);
  return { sim, a, v, ia, iv };
}

function steps(s: Awaited<ReturnType<typeof setup>>, n: number, btnFirst = 0): SimEvent[] {
  const ev: SimEvent[] = [];
  for (let i = 0; i < n; i++) {
    s.ia.buttons = i < 2 ? btnFirst : 0;
    s.sim.step([s.ia, s.iv]);
    ev.push(...s.sim.events);
  }
  return ev;
}

describe('brutalidade', () => {
  it('execução com adaga no visor de quem está caído: saca a adaga, mata em menos de 2 s e volta à espada', async () => {
    const s = await setup('duelist', 'fullplate', 1.3);
    // empurrado para trás: cai de costas (o visor só vale de costas; caindo largado, o lado em que ele cai depende da
    // pose de pé em que estava)
    s.v.fall(3);
    s.v.thrown({ x: 0, y: 0, z: 1 }, 0.7);
    steps(s, 90);
    const ev = steps(s, 120, BTN.INTERACT);
    const ex = ev.find((e) => e.type === 'execution');
    expect(ex && ex.type === 'execution' && ex.kind).toBe('visor');
    expect(ex && ex.type === 'execution' && ex.duration).toBeLessThanOrEqual(2);
    const death = ev.find((e) => e.type === 'death');
    expect(death && death.type === 'death' && death.cause).toBe('execution');
    expect(ev.some((e) => e.type === 'voice' && e.knight === s.v.id && e.cat === 'choke')).toBe(true);
    expect(s.a.eq.weapon?.type).toBe('longsword');
    expect(s.v.execBy).toBe(-1);
    s.sim.dispose();
  });

  it('montante decapita na execução', async () => {
    const s = await setup('brute', 'duelist', 1.4);
    s.v.fall(3);
    steps(s, 90);
    const ev = steps(s, 130, BTN.INTERACT);
    expect(ev.some((e) => e.type === 'execution' && e.kind === 'decap')).toBe(true);
    expect(ev.some((e) => e.type === 'sever' && e.bone === B.Neck)).toBe(true);
    expect(s.v.dead).toBe(true);
    expect(s.v.severed[B.Head]).toBe(1);
    s.sim.dispose();
  });

  it('atordoado em pé pode ser executado pela axila; em pé e alerta, não', async () => {
    const s = await setup('duelist', 'mail', 1.2);
    let ev = steps(s, 30, BTN.INTERACT);
    expect(ev.some((e) => e.type === 'execution')).toBe(false);
    s.v.stun = 2;
    ev = steps(s, 110, BTN.INTERACT);
    expect(ev.some((e) => e.type === 'execution' && e.kind === 'armpit')).toBe(true);
    expect(s.v.dead).toBe(true);
    s.sim.dispose();
  });

  it('sem perna: cai, rasteja, geme e sangra até morrer', async () => {
    const s = await setup('duelist', 'gambeson', 3);
    s.v.sever(B.ThighR, s.a.id, { x: 0, y: 0, z: 1 }, s.v.body.pos[B.ThighR], 18);
    expect(s.v.state).toBe('down');
    let crawled = false, moans = 0;
    const z0 = s.v.pos.z;
    s.iv.moveZ = 1;
    for (let i = 0; i < 60 * 40 && !s.v.dead; i++) {
      s.sim.step([s.ia, s.iv]);
      if (s.v.state === 'crawl') crawled = true;
      for (const e of s.sim.events) if (e.type === 'voice' && e.knight === s.v.id && e.cat === 'moan') moans++;
    }
    expect(crawled).toBe(true);
    expect(moans).toBeGreaterThan(2);
    expect(s.v.dead).toBe(true);
    expect(Math.abs(s.v.pos.z - z0)).toBeGreaterThan(0.3);
    s.sim.dispose();
  });
});
