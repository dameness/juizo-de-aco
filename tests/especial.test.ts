// Tecla T: arremesso de lança (voa, fere, cai e é recolhida) e golpe de escudo (empurra, desequilibra, quebra a guarda).
import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim.ts';
import { BTN, neutralInput, type InputFrame } from '../src/sim/input.ts';
import { flatWorld } from '../src/sim/world/arenas.ts';
import type { SimEvent } from '../src/sim/events.ts';

async function duel(mine: string, foe: string, dist: number, seed = 3) {
  const sim = await Sim.create({ seed, mode: 'sandbox', world: flatWorld() });
  const a = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, mine, 'A');
  const v = sim.addKnight({ x: 0, y: 0, z: dist }, Math.PI, foe, 'V');
  const ia = neutralInput(0), iv = neutralInput(Math.PI);
  for (let i = 0; i < 60; i++) sim.step([ia, iv]);
  const ev: SimEvent[] = [];
  const run = (n: number, f?: (inp: InputFrame, other: InputFrame) => void) => {
    for (let i = 0; i < n; i++) { f?.(ia, iv); sim.step([ia, iv]); ev.push(...sim.events); }
  };
  return { sim, a, v, ia, ev, run };
}

describe('arremesso de lança', () => {
  it('segurando T a lança fica na mão; soltando, voa, fere quem está longe e cai', async () => {
    for (const dist of [6, 14]) {
      const r = await duel('spearman', 'gambeson', dist);
      r.ia.lockTarget = r.v.id;
      r.run(60, (i) => { i.buttons = BTN.SPECIAL; });
      expect(r.a.combat.act).toBe('toss');
      expect(r.a.eq.weapon?.type).toBe('spear');
      expect(r.sim.arrows.list.length).toBe(0);
      r.run(90, (i) => { i.buttons = 0; });
      expect(r.a.eq.swords[0]).toBeNull();
      const hit = r.ev.find((e) => e.type === 'hit' && e.victim === r.v.id);
      expect(hit, `${dist} m`).toBeDefined();
      expect(r.v.hp).toBeLessThan(100);
      r.run(180);
      // o alvo não embolsa a lança que caiu aos pés dele
      expect(r.v.eq.swords[1]).toBeNull();
      expect(r.sim.arrows.list.find((x) => x.spear)?.state).toBe('ground');
      r.sim.dispose();
    }
  }, 60000);

  it('um toque em T também arremessa; passando por cima a lança volta para a mão', async () => {
    const r = await duel('spearman', 'gambeson', 30);
    r.run(2, (i) => { i.buttons = BTN.SPECIAL; });
    r.run(200, (i) => { i.buttons = 0; i.pitch = 0.05; });
    const s = r.sim.arrows.list.find((x) => x.spear)!;
    expect(s.state).toBe('ground');
    expect(s.pos.z).toBeGreaterThan(8);
    r.run(600, (i) => {
      const dx = s.pos.x - r.a.pos.x, dz = s.pos.z - r.a.pos.z;
      i.yaw = Math.atan2(dx, dz); i.moveZ = r.a.eq.swords[0] ? 0 : 1;
    });
    expect(r.a.eq.weapon?.type).toBe('spear');
    expect(r.sim.arrows.list.length).toBe(0);
    r.sim.dispose();
  }, 60000);
});

describe('golpe de escudo', () => {
  it('empurra, desequilibra e quebra a guarda de quem está à frente; longe, não alcança', async () => {
    for (const lo of ['buckler', 'shieldbearer']) {
      for (const [dist, chega] of [[1.2, true], [3, false]] as const) {
        const r = await duel(lo, 'duelist', dist);
        const z0 = r.v.pos.z;
        let broke = false;
        r.run(2, (i, o) => { i.buttons = BTN.SPECIAL; o.buttons = BTN.GUARD; });
        r.run(60, (i) => { i.buttons = 0; broke ||= r.v.combat.guardBreak > 0; });
        expect(r.ev.some((e) => e.type === 'hit' && e.victim === r.v.id && e.kind === 'kick'), `${lo} ${dist}`).toBe(chega);
        expect(broke).toBe(chega);
        if (chega) expect(r.v.pos.z - z0).toBeGreaterThan(0.15);
        r.sim.dispose();
      }
    }
  }, 60000);
});
