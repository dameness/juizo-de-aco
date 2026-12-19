// Folga entre a perna do cavaleiro e o flanco do cavalo (casca do tronco em horseview), no passo, trote e galope.
import { vi } from 'vitest';
import * as THREE from 'three/webgpu';
vi.mock('../src/render/materials.ts', () => ({ surfaceMaterial: () => new THREE.MeshStandardNodeMaterial() }));
import { Sim } from '../src/sim/sim.ts';
import { flatWorld } from '../src/sim/world/arenas.ts';
import { neutralInput, BTN } from '../src/sim/input.ts';
import { B, BONES } from '../src/sim/skeleton.ts';
import { qRot, v3 } from '../src/sim/math.ts';

export interface Folga { shin: number; foot: number; thigh: number }

/** menor folga (m) de canela, pé e ponta da coxa (perto do joelho) ao flanco; negativo = atravessa */
export async function measureStirrup(gait: 'passo' | 'trote' | 'galope', ticks = 240): Promise<Folga> {
  const { barrelHalfWidth } = await import('../src/render/horseview.ts');
  const sim = await Sim.create({ seed: 1, mode: 'sandbox', world: flatWorld() });
  const k = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'duelist', 'V');
  sim.addHorse({ x: 1.4, y: 0, z: 0 }, 0);
  const ik = neutralInput(0);
  for (let i = 0; i < 90; i++) { ik.buttons = i < 2 ? BTN.INTERACT : 0; sim.step([ik]); }
  const h = sim.horses[0];
  const btn = gait === 'passo' ? 0 : gait === 'trote' ? BTN.JOG : BTN.SPRINT | BTN.JOG;
  const out: Folga = { shin: 9, foot: 9, thigh: 9 };
  const p = v3(), c = v3();
  const parts: [keyof Folga, number, number, number][] = [
    ['thigh', B.ThighR, 0.75, 1], ['thigh', B.ThighL, 0.75, 1], ['shin', B.ShinR, 0, 1], ['shin', B.ShinL, 0, 1], ['foot', B.FootR, 0, 1], ['foot', B.FootL, 0, 1],
  ];
  for (let i = 0; i < ticks; i++) {
    ik.moveZ = 1; ik.buttons = btn; ik.yaw = h.yaw;
    sim.step([ik]);
    if (i < 60 || k.mount !== h.id) continue;
    const cy = Math.cos(h.yaw), sy = Math.sin(h.yaw), cl = Math.cos(h.lean), sl = Math.sin(h.lean);
    const px = -h.rear * 0.85 + h.pitch(), cp = Math.cos(px), sp = Math.sin(px), lift = h.bob() - h.crouch();
    for (const [part, b, t0, t1] of parts) {
      const d = BONES[b];
      for (let s = 0; s <= 6; s++) {
        const t = t0 + (t1 - t0) * (s / 6);
        p.x = d.capA.x + (d.capB.x - d.capA.x) * t; p.y = d.capA.y + (d.capB.y - d.capA.y) * t; p.z = d.capA.z + (d.capB.z - d.capA.z) * t;
        qRot(c, k.body.rot[b], p);
        // mundo → corpo do cavalo (root → fall(lean em z) → pivô no quadril (0,9 + bob − crouch, −0,55) com inclinação em x)
        let x = k.body.pos[b].x + c.x - h.pos.x, y = k.body.pos[b].y + c.y - h.pos.y, z = k.body.pos[b].z + c.z - h.pos.z;
        [x, z] = [x * cy - z * sy, x * sy + z * cy];
        [x, y] = [x * cl + y * sl, -x * sl + y * cl];
        y -= 0.9 + lift; z += 0.55;
        [y, z] = [y * cp + z * sp, -y * sp + z * cp];
        y += 0.9; z -= 0.55;
        const w = barrelHalfWidth(y, z);
        if (w <= 0) continue;
        out[part] = Math.min(out[part], Math.abs(x) - d.radius - w);
      }
    }
  }
  sim.dispose();
  return out;
}
