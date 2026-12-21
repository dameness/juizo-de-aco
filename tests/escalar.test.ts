// Escalar: Espaço olhando para um obstáculo de até 2 m sobe nele (ou pula por cima, se for fino); em campo livre rola.
import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim.ts';
import { BTN, neutralInput, type InputFrame } from '../src/sim/input.ts';
import { B, BONE_COUNT } from '../src/sim/skeleton.ts';
import { q4, v3, vIsFinite } from '../src/sim/math.ts';
import type { StaticBox, WorldDef } from '../src/sim/world/types.ts';
import type { Knight } from '../src/sim/knight/knight.ts';
import { keyRows } from '../src/ui/keyhints.ts';

const box = (x: number, y: number, z: number, hx: number, hy: number, hz: number, tag: string): StaticBox =>
  ({ pos: v3(x, y, z), half: v3(hx, hy, hz), rot: q4(), mat: 'wood', tag });

/** Chão plano e, a 1 m de cada cavaleiro (que olha para +z), um obstáculo: caixote de 1 m, muro de 1,8 m (largo
 *  em cima), cerca fina de 0,9 m, muro de 2,4 m e nada (campo livre). */
const LANES = { box: -12, wall: -6, fence: 0, tall: 6, open: 12 } as const;
function testWorld(): WorldDef {
  const S: StaticBox[] = [box(0, -0.5, 0, 40, 0.5, 40, 'ground')];
  S.push(box(LANES.box, 0.5, 1.6, 1.2, 0.5, 0.6, 'crate'));
  S.push(box(LANES.wall, 0.9, 2.0, 1.6, 0.9, 1.0, 'wall'));
  S.push(box(LANES.fence, 0.45, 1.06, 2, 0.45, 0.06, 'fence'));
  S.push(box(LANES.tall, 1.2, 2.0, 1.6, 1.2, 1.0, 'wall'));
  return { name: 'escalar', statics: S, spawns: [{ pos: v3(0, 0, 0), yaw: 0 }], lights: [], radius: 35, acoustic: 'open', ambience: 'dusk' };
}

function finite(k: Knight) {
  for (let i = 0; i < BONE_COUNT; i++) if (!vIsFinite(k.body.pos[i])) return false;
  return vIsFinite(k.pos);
}

async function lanes(loadout = 'duelist', yaw = 0, world = testWorld()) {
  const sim = await Sim.create({ seed: 3, mode: 'sandbox', world });
  const ks = Object.values(LANES).map((x, i) => sim.addKnight(v3(x, 0, 0), yaw, loadout, `k${i}`));
  const inputs = ks.map(() => neutralInput(yaw));
  for (let i = 0; i < 40; i++) sim.step(inputs);
  return { sim, ks, inputs };
}

/** Aperta o Espaço num passo e roda `steps` passos; devolve os estados vistos por cavaleiro. */
function pressSpace(sim: Sim, ks: Knight[], inputs: InputFrame[], steps: number, move?: [number, number]) {
  const seen = ks.map(() => new Set<string>());
  for (let i = 0; i < steps; i++) {
    for (const inp of inputs) {
      inp.buttons = i === 2 ? BTN.ROLL : 0;
      if (move) { inp.moveX = i <= 2 ? move[0] : 0; inp.moveZ = i <= 2 ? move[1] : 0; }
    }
    sim.step(inputs);
    ks.forEach((k, j) => seen[j].add(k.state));
  }
  return seen;
}

describe('escalar', () => {
  it('a dica do Espaço: escalar no caixote e no muro de 1,8 m, pular a cerca, rolar no muro alto e no campo livre', async () => {
    const { sim, ks } = await lanes();
    expect(ks.map((k) => k.climbHint)).toEqual([1, 1, 2, 0, 0]);
    // o painel de teclas mostra a escalada no lugar de rolar
    const txt = (k: Knight) => keyRows({ me: k, foe: null, threat: null, loot: null, guardDir: false, locked: false }).find((r) => r.k === 'Espaço')?.t;
    expect(txt(ks[0])).toBe('escalar');
    expect(txt(ks[2])).toBe('pular por cima');
    expect(txt(ks[4])).toBe('rolar');
    sim.dispose();
  });

  it('sobe no caixote de 1 m e no muro de 1,8 m e fica de pé em cima; pula a cerca; muro alto e campo livre rolam', async () => {
    const { sim, ks, inputs } = await lanes();
    const st0 = ks.map((k) => k.stamina);
    const minSt = ks.map((k) => k.stamina);
    const seen = pressSpace(sim, ks, inputs, 40);
    ks.forEach((k, j) => { minSt[j] = Math.min(minSt[j], k.stamina); });
    for (let i = 0; i < 120; i++) { for (const inp of inputs) inp.buttons = 0; sim.step(inputs); }
    // caixote (topo 1 m) e muro (topo 1,8 m): em cima, de pé, dentro da caixa
    for (const [j, top] of [[0, 1], [1, 1.8]] as const) {
      const k = ks[j];
      expect(seen[j].has('climb'), k.name).toBe(true);
      expect(seen[j].has('roll'), k.name).toBe(false);
      expect(k.state, k.name).toBe('stand');
      expect(k.pos.y, k.name).toBeGreaterThan(top - 0.05);
      expect(k.pos.y, k.name).toBeLessThan(top + 0.1);
      expect(k.headHeight(), k.name).toBeGreaterThan(1.35);
      expect(finite(k), k.name).toBe(true);
      expect(minSt[j], k.name).toBeLessThan(st0[j] - 10);
    }
    // cerca: do outro lado, no chão
    expect(seen[2].has('climb')).toBe(true);
    expect(ks[2].pos.z).toBeGreaterThan(1.4);
    expect(ks[2].pos.y).toBeLessThan(0.1);
    expect(ks[2].state).toBe('stand');
    // muro de 2,4 m e campo livre: cambalhota como antes
    for (const j of [3, 4]) { expect(seen[j].has('climb'), ks[j].name).toBe(false); expect(seen[j].has('roll'), ks[j].name).toBe(true); }
    expect(ks[3].pos.y).toBeLessThan(0.1);
    sim.dispose();
  });

  it('de costas para o obstáculo, ou pedindo direção para trás, rola', async () => {
    {
      const { sim, ks, inputs } = await lanes('duelist', Math.PI);
      // virados para -z: o obstáculo fica atrás (e a 1 m, a cambalhota para trás bate nele)
      for (const k of ks) k.teleport(k.pos.x, 0, 0);
      expect(ks.map((k) => k.climbHint)).toEqual([0, 0, 0, 0, 0]);
      const seen = pressSpace(sim, ks, inputs, 60);
      for (let j = 0; j < 3; j++) { expect(seen[j].has('climb')).toBe(false); expect(seen[j].has('roll')).toBe(true); }
      sim.dispose();
    }
    {
      const { sim, ks, inputs } = await lanes();
      const seen = pressSpace(sim, ks, inputs, 60, [0, -1]);
      for (let j = 0; j < 3; j++) { expect(seen[j].has('climb')).toBe(false); expect(seen[j].has('roll')).toBe(true); }
      sim.dispose();
    }
  });

  it('não leva para fora da área de jogo (muralha do pátio, cerca da liça)', async () => {
    const w = testWorld();
    w.climbArea = { x0: -30, x1: 30, z0: -30, z1: 1.2 };
    const { sim, ks, inputs } = await lanes('duelist', 0, w);
    expect(ks.map((k) => k.climbHint)).toEqual([0, 0, 0, 0, 0]);
    const seen = pressSpace(sim, ks, inputs, 60);
    expect(seen.some((x) => x.has('climb'))).toBe(false);
    sim.dispose();
  });

  it('golpe no meio da escalada derruba', async () => {
    const { sim, ks, inputs } = await lanes();
    const k = ks[1];
    for (let i = 0; i < 30; i++) {
      for (const inp of inputs) inp.buttons = i === 2 ? BTN.ROLL : 0;
      sim.step(inputs);
      if (i === 20) { expect(k.state).toBe('climb'); k.stagger(0.8, v3(0, 0, 1)); }
    }
    expect(['down', 'getup']).toContain(k.state);
    for (let i = 0; i < 400; i++) sim.step(inputs.map(() => neutralInput()));
    expect(k.state).toBe('stand');
    expect(finite(k)).toBe(true);
    // caiu de volta no chão, fora do muro
    expect(k.pos.y).toBeLessThan(0.1);
    sim.dispose();
  });

  it('determinístico: as mesmas entradas dão o mesmo estado', async () => {
    const run = async () => {
      const { sim, ks, inputs } = await lanes();
      pressSpace(sim, ks, inputs, 150);
      const h = sim.stateHash();
      const ys = ks.map((k) => k.body.pos[B.Head].y);
      sim.dispose();
      return { h, ys };
    };
    const a = await run(), b = await run();
    expect(a.h).toBe(b.h);
    expect(a.ys).toEqual(b.ys);
  });
});
