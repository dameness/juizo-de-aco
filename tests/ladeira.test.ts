// Ladeiras: parado numa rampa ninguém escorrega (o cavalo descia sozinho: a queda não zerava ao pousar) e a subida
// só fica um pouco mais lenta, de propósito (a velocidade horizontal era projetada na rampa e a perda se acumulava:
// correndo a 20° o cavaleiro estabilizava em ~1,3 m/s). Medição completa: node scripts/medir-ladeira.ts
import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim.ts';
import { BTN, neutralInput } from '../src/sim/input.ts';
import { rampWorld } from './lib/rampa.ts';
import { valleyWorld } from '../src/sim/world/valley.ts';
import { heightAt, slopeAt } from '../src/sim/world/terrain.ts';

const flat = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - b.x, a.z - b.z);

describe('ladeiras', () => {
  it('cavaleiro sobe correndo a 25° quase como no plano e parado não escorrega', async () => {
    const sim = await Sim.create({ seed: 3, mode: 'sandbox', world: rampWorld(25) });
    const k = sim.addKnight({ x: 0, y: 30, z: 0 }, 0, 'plate', 'A');
    const ik = neutralInput(0);
    for (let i = 0; i < 90; i++) sim.step([ik]);
    const p0 = { ...k.pos };
    for (let i = 0; i < 300; i++) sim.step([ik]);
    expect(flat(k.pos, p0)).toBeLessThan(0.02);
    ik.moveZ = 1; ik.buttons = BTN.SPRINT;
    for (let i = 0; i < 60; i++) sim.step([ik]);
    const a = { ...k.pos };
    for (let i = 0; i < 60; i++) sim.step([ik]);
    const v = flat(k.pos, a);
    // no plano corre ~4,3 m/s (placa); a 25° o fator proposital é 1 − 0,3·tan 25° ≈ 0,86
    expect(v).toBeGreaterThan(3.4);
    expect(v).toBeLessThan(4.1);
    sim.dispose();
  });

  it('cavalo que cai na rampa fica parado; montado sobe a trote quase como no plano', async () => {
    const sim = await Sim.create({ seed: 3, mode: 'sandbox', world: rampWorld(20) });
    const k = sim.addKnight({ x: -1.4, y: 30.5, z: 0 }, 0, 'plate', 'A');
    // nasce no ar: pousa com velocidade de queda (era ela que fazia o cavalo descer a rampa)
    const h = sim.addHorse({ x: 0, y: 30.6, z: 0 }, 0);
    const ik = neutralInput(0);
    for (let i = 0; i < 90; i++) sim.step([ik]);
    const p0 = { ...h.pos };
    for (let i = 0; i < 600; i++) sim.step([ik]);
    expect(flat(h.pos, p0)).toBeLessThan(0.02);
    for (let i = 0; i < 60; i++) { ik.buttons = i < 2 ? BTN.INTERACT : 0; sim.step([ik]); }
    expect(k.mount).toBe(h.id);
    const p1 = { ...h.pos };
    for (let i = 0; i < 300; i++) sim.step([ik]);
    expect(flat(h.pos, p1)).toBeLessThan(0.02);
    ik.moveZ = 1; ik.buttons = BTN.JOG;
    for (let i = 0; i < 120; i++) sim.step([ik]);
    const a = { ...h.pos };
    for (let i = 0; i < 60; i++) sim.step([ik]);
    expect(flat(h.pos, a)).toBeGreaterThan(4.6 * 0.85);
    sim.dispose();
  });

  it('no vale, cavalos soltos em encostas andáveis não descem sozinhos', async () => {
    const w = valleyWorld(1), t = w.terrain!;
    const sim = await Sim.create({ seed: 3, mode: 'sandbox', world: w });
    let s = 7;
    const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
    const hs = [];
    for (let i = 0; i < 4000 && hs.length < 8; i++) {
      const x = (rnd() - 0.5) * 500, z = (rnd() - 0.5) * 500;
      const sl = slopeAt(t, x, z);
      if (sl < 0.15 || sl > 0.6 || !(w.trees ?? []).every((tr) => Math.hypot(tr.x - x, tr.z - z) > 4)) continue;
      hs.push(sim.addHorse({ x, y: heightAt(t, x, z) + 0.1, z }, rnd() * 6));
    }
    expect(hs.length).toBe(8);
    const ins = [neutralInput(0)];
    for (let i = 0; i < 60; i++) sim.step(ins);
    const p0 = hs.map((h) => ({ ...h.pos }));
    for (let i = 0; i < 600; i++) sim.step(ins);
    for (let i = 0; i < hs.length; i++) expect(flat(hs[i].pos, p0[i])).toBeLessThan(0.05);
    sim.dispose();
  });
});
