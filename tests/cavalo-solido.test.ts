// Cavalo sólido: as peças do corpo (cápsulas cinemáticas, horse.ts HORSE_PARTS) seguem a pose do desenho e não
// deixam o cavaleiro a pé (cápsula de andar) nem o ragdoll entrarem no cavalo; montado, quem monta não bate nele.
import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three/webgpu';
vi.mock('../src/render/materials.ts', () => ({ surfaceMaterial: () => new THREE.MeshStandardNodeMaterial() }));
import { Sim } from '../src/sim/sim.ts';
import { BTN, neutralInput } from '../src/sim/input.ts';
import { flatWorld } from '../src/sim/world/arenas.ts';
import { HORSE_PARTS, type Horse } from '../src/sim/horse.ts';
import type { Knight } from '../src/sim/knight/knight.ts';
import { BONES, BONE_COUNT } from '../src/sim/skeleton.ts';
import { v3, type V3 } from '../src/sim/math.ts';

/** Distância entre os segmentos p0-p1 e q0-q1 (amostrando; basta para medir penetração em cm). */
function segSeg(p0: V3, p1: V3, q0: V3, q1: V3): number {
  let best = Infinity;
  const N = 24;
  for (let i = 0; i <= N; i++) {
    const s = i / N, px = p0.x + (p1.x - p0.x) * s, py = p0.y + (p1.y - p0.y) * s, pz = p0.z + (p1.z - p0.z) * s;
    const ex = q1.x - q0.x, ey = q1.y - q0.y, ez = q1.z - q0.z, l2 = ex * ex + ey * ey + ez * ez || 1;
    const t = Math.max(0, Math.min(1, ((px - q0.x) * ex + (py - q0.y) * ey + (pz - q0.z) * ez) / l2));
    best = Math.min(best, Math.hypot(px - q0.x - ex * t, py - q0.y - ey * t, pz - q0.z - ez * t));
  }
  return best;
}
const a = v3(), b = v3(), c = v3(), d = v3();
/** quanto a cápsula de andar do cavaleiro (raio 0,3, de 0,3 a 1,5 m) entra na peça mais funda do cavalo (m) */
function capsuleIn(k: Knight, h: Horse): number {
  let worst = -Infinity;
  for (let i = 0; i < HORSE_PARTS.length; i++) {
    const r = h.partSeg(i, a, b);
    c.x = k.pos.x; c.y = k.pos.y + 0.3; c.z = k.pos.z; d.x = k.pos.x; d.y = k.pos.y + 1.5; d.z = k.pos.z;
    worst = Math.max(worst, r + 0.3 - segSeg(c, d, a, b));
  }
  return worst;
}
/** quanto o osso mais fundo do ragdoll entra no cavalo (m) */
function ragIn(k: Knight, h: Horse): number {
  let worst = -Infinity;
  for (let j = 0; j < BONE_COUNT; j++) {
    const bd = BONES[j], p = k.body.pos[j], q = k.body.rot[j];
    // pontas da cápsula do osso no mundo
    const rot = (v: V3, o: V3) => { const e = new THREE.Vector3(v.x, v.y, v.z).applyQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w)); o.x = p.x + e.x; o.y = p.y + e.y; o.z = p.z + e.z; };
    rot(bd.capA, c); rot(bd.capB, d);
    for (let i = 0; i < HORSE_PARTS.length; i++) {
      const r = h.partSeg(i, a, b);
      worst = Math.max(worst, r + bd.radius - segSeg(c, d, a, b));
    }
  }
  return worst;
}

describe('cavalo sólido', () => {
  it('as peças sólidas seguem a malha do desenho (parado, galope, empinado, morto)', async () => {
    const { HorsesView } = await import('../src/render/horseview.ts');
    const sim = await Sim.create({ seed: 4, mode: 'sandbox', world: flatWorld() });
    sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'duelist', 'V');
    const h = sim.addHorse({ x: 1.4, y: 0, z: 0 }, 0.3);
    const hv = new HorsesView(new THREE.Scene());
    const en = (hv as unknown as { entries: { pivot: THREE.Object3D; neck: THREE.Object3D; neck2: THREE.Object3D; head: THREE.Object3D }[] }).entries;
    const ik = neutralInput(0);
    const check = () => {
      hv.sync(sim, 1, h.time);
      const e = en[0];
      e.pivot.updateWorldMatrix(true, true);
      const body = new THREE.Matrix4().multiplyMatrices(e.pivot.matrixWorld, new THREE.Matrix4().makeTranslation(0, -0.9, 0.55));
      const frames = [body, e.neck.matrixWorld, e.neck2.matrixWorld, e.head.matrixWorld];
      let worst = 0;
      for (let i = 0; i < HORSE_PARTS.length; i++) {
        h.partSeg(i, a, b);
        const P = HORSE_PARTS[i];
        const wa = new THREE.Vector3(...P.a).applyMatrix4(frames[i]), wb = new THREE.Vector3(...P.b).applyMatrix4(frames[i]);
        worst = Math.max(worst, wa.distanceTo(new THREE.Vector3(a.x, a.y, a.z)), wb.distanceTo(new THREE.Vector3(b.x, b.y, b.z)));
      }
      return worst;
    };
    for (let i = 0; i < 40; i++) { ik.buttons = i < 2 ? BTN.INTERACT : 0; sim.step([ik]); }
    expect(check()).toBeLessThan(0.005);
    ik.moveZ = 1; ik.buttons = BTN.JOG | BTN.SPRINT;
    for (let i = 0; i < 150; i++) { sim.step([ik]); if (i % 30 === 29) expect(check()).toBeLessThan(0.005); }
    ik.moveZ = 0; ik.buttons = 0;
    for (let i = 0; i < 120; i++) sim.step([ik]);
    ik.buttons = BTN.ROLL; sim.step([ik]); ik.buttons = 0;
    for (let i = 0; i < 30; i++) sim.step([ik]);
    expect(h.rear).toBeGreaterThan(0.5);
    expect(check()).toBeLessThan(0.005);
    h.hurt(9999, sim.rng);
    for (let i = 0; i < 90; i++) sim.step([ik]);
    expect(h.dead).toBe(true);
    expect(check()).toBeLessThan(0.005);
    hv.dispose(); sim.dispose();
  });

  it('a pé não se entra no cavalo: correndo contra a cabeça, o flanco e a garupa', async () => {
    // [de onde vem (no referencial do cavalo, que olha para +z), altura de mira]
    const runs: [number, number][] = [[0, 3.5], [3.5, 0], [0, -3.5], [2.5, 2.5], [-3, 1]];
    const sim = await Sim.create({ seed: 5, mode: 'sandbox', world: flatWorld() });
    const h = sim.addHorse({ x: 0, y: 0, z: 0 }, 0);
    const ks = runs.map(([x, z], i) => sim.addKnight({ x: x + i * 30 - 60, y: 0, z }, 0, 'plate', 'K' + i));
    // cada um corre contra um cavalo próprio
    const hs = runs.map((_, i) => (i === 0 ? h : sim.addHorse({ x: i * 30 - 60, y: 0, z: 0 }, 0)));
    ks[0].teleport(runs[0][0], 0, runs[0][1]);
    const ins = ks.map((_, i) => neutralInput(i));
    for (let i = 0; i < 30; i++) sim.step(ins);
    let worstCap = -1, worstRag = -1;
    for (let t = 0; t < 240; t++) {
      ins.forEach((f, i) => {
        const k = ks[i], hh = hs[i];
        // corre para o centro do cavalo (câmera olhando para lá)
        f.yaw = Math.atan2(hh.pos.x - k.pos.x, hh.pos.z - k.pos.z); f.moveZ = 1; f.buttons = BTN.SPRINT;
      });
      sim.step(ins);
      if (t < 20) continue;
      for (let i = 0; i < ks.length; i++) { worstCap = Math.max(worstCap, capsuleIn(ks[i], hs[i])); worstRag = Math.max(worstRag, ragIn(ks[i], hs[i])); }
    }
    if (process.env.MEDIR) process.stderr.write(`cápsula entra ${worstCap.toFixed(3)} ragdoll entra ${worstRag.toFixed(3)}\n`);
    expect(worstCap).toBeLessThan(0.04);
    expect(worstRag).toBeLessThan(0.08);
    sim.dispose();
  });

  it('a cabeça de um cavalo não entra no outro (de frente, de lado, por trás, a passo e a trote)', async () => {
    // o segmento de folga no chão ia só até HORSE.nose (1,25 m), mas o focinho chega a ~1,6 m: a cabeça entrava ~30 cm
    const cases: [number, number][] = [[0, 6], [0.5, 6], [5, 0.3], [0, -6], [4, 4]];
    let worst = -1;
    for (const btn of [0, BTN.JOG]) for (const [x, z] of cases) {
      const sim = await Sim.create({ seed: 2, mode: 'sandbox', world: flatWorld() });
      const target = sim.addHorse({ x: 0, y: 0, z: 0 }, 0);
      const yaw = Math.atan2(-x, -z);
      const k = sim.addKnight({ x: x - 1.4 * Math.cos(yaw), y: 0, z: z + 1.4 * Math.sin(yaw) }, yaw, 'plate', 'R');
      const h = sim.addHorse({ x, y: 0, z }, yaw);
      const ik = neutralInput(yaw);
      for (let i = 0; i < 60; i++) { ik.buttons = i < 2 ? BTN.INTERACT : 0; sim.step([ik]); }
      expect(k.mount).toBe(h.id);
      for (let i = 0; i < 300; i++) {
        // insiste em ir para dentro do outro
        ik.yaw = Math.atan2(target.pos.x - h.pos.x, target.pos.z - h.pos.z); ik.moveZ = 1; ik.buttons = btn;
        sim.step([ik]);
        for (let p = 0; p < HORSE_PARTS.length; p++) for (let q = 0; q < HORSE_PARTS.length; q++) {
          worst = Math.max(worst, h.partSeg(p, a, b) + target.partSeg(q, c, d) - segSeg(a, b, c, d));
        }
      }
      sim.dispose();
    }
    expect(worst).toBeLessThan(0.02);
  });

  it('montado, o cavaleiro não bate no próprio cavalo e desce sem ser cuspido', async () => {
    const sim = await Sim.create({ seed: 7, mode: 'sandbox', world: flatWorld() });
    const k = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'plate', 'V');
    const h = sim.addHorse({ x: 1.4, y: 0, z: 0 }, 0);
    const ik = neutralInput(0);
    for (let i = 0; i < 60; i++) { ik.buttons = i < 2 ? BTN.INTERACT : 0; sim.step([ik]); }
    expect(k.mount).toBe(h.id);
    ik.moveZ = 1; ik.buttons = BTN.JOG;
    let maxV = 0;
    for (let i = 0; i < 240; i++) { ik.yaw = i * 0.01; sim.step([ik]); for (let j = 0; j < BONE_COUNT; j++) maxV = Math.max(maxV, Math.hypot(k.body.pos[j].x - k.prevBody.pos[j].x, k.body.pos[j].z - k.prevBody.pos[j].z) / (1 / 60)); }
    expect(k.state).toBe('stand');
    expect(maxV).toBeLessThan(12);
    ik.moveZ = 0; ik.buttons = 0;
    for (let i = 0; i < 120; i++) sim.step([ik]);
    for (let i = 0; i < 90; i++) { ik.buttons = i < 2 ? BTN.INTERACT : 0; sim.step([ik]); }
    expect(k.mount).toBe(-1);
    expect(k.state).toBe('stand');
    const p = { ...k.pos };
    for (let i = 0; i < 90; i++) sim.step([ik]);
    // ao lado do cavalo, parado (sem ser empurrado para longe pelo corpo dele)
    expect(Math.hypot(k.pos.x - p.x, k.pos.z - p.z)).toBeLessThan(0.3);
    expect(Math.hypot(k.pos.x - h.pos.x, k.pos.z - h.pos.z)).toBeLessThan(2.2);
    sim.dispose();
  });
});
