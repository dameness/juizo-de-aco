import { expect, it, vi } from 'vitest';
import * as THREE from 'three/webgpu';
// o material de superfície usa nós de textura; aqui basta um material simples
vi.mock('../src/render/materials.ts', () => ({ surfaceMaterial: () => new THREE.MeshStandardNodeMaterial() }));

it('as 16 pelagens montam sem NaN e os cascos pisam no chão nas andaduras', async () => {
  const { HorsesView } = await import('../src/render/horseview.ts');
  const { Sim } = await import('../src/sim/sim.ts');
  const { flatWorld } = await import('../src/sim/world/arenas.ts');
  const { neutralInput, BTN } = await import('../src/sim/input.ts');
  const sim = await Sim.create({ seed: 1, mode: 'sandbox', world: flatWorld() });
  sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'duelist', 'V');
  for (let i = 0; i < 16; i++) { const h = sim.addHorse(i === 0 ? { x: 1.4, y: 0, z: 0 } : { x: -30 + (i % 4) * 5, y: 0, z: 30 + Math.floor(i / 4) * 5 }, 0); (h as { look: number }).look = i; }
  const scene = new THREE.Scene();
  const hv = new HorsesView(scene);
  const ik = neutralInput(0);
  for (let i = 0; i < 40; i++) { ik.buttons = i < 2 ? BTN.INTERACT : 0; sim.step([ik]); }
  const h = sim.horses[0];
  expect(sim.knights[0].mount).toBe(0);
  const entry = (hv as unknown as { entries: { root: THREE.Object3D; legs: { fet: THREE.Object3D; hoof: Float32Array }[] }[] }).entries;
  // ponto mais baixo do casco (vértices no referencial do boleto, levados ao mundo)
  const v = new THREE.Vector3();
  const hoofY = () => {
    const en = entry[0]; en.root.updateMatrixWorld(true);
    return en.legs.map((L) => {
      let lo = Infinity;
      for (let i = 0; i < L.hoof.length; i += 3) lo = Math.min(lo, v.set(L.hoof[i], L.hoof[i + 1], L.hoof[i + 2]).applyMatrix4(L.fet.matrixWorld).y);
      return lo - h.pos.y;
    });
  };
  hv.sync(sim, 1, h.time);
  expect(entry.length).toBe(16);
  scene.traverse((o) => { if ((o as THREE.Mesh).isMesh) { expect(Number.isFinite(o.matrixWorld.elements[13])).toBe(true); } });
  for (const [btn, maxDip] of [[0, 0.06], [BTN.JOG, 0.06], [BTN.SPRINT | BTN.JOG, 0.06]] as const) {
    ik.moveZ = 1; ik.buttons = btn;
    let lo = 9, hi = -9, grounded = 0, n = 0;
    for (let i = 0; i < 200; i++) {
      sim.step([ik]);
      if (i < 100) continue;
      hv.sync(sim, 1, h.time);
      for (const y of hoofY()) { lo = Math.min(lo, y); hi = Math.max(hi, y); if (y < 0.04) grounded++; n++; }
    }
    expect(lo).toBeGreaterThan(-maxDip); // não afunda no chão
    expect(hi).toBeGreaterThan(0.12); // a pata sobe na passada
    expect(grounded / n).toBeGreaterThan(0.2); // e passa parte do tempo apoiada
  }
  hv.dispose(); sim.dispose();
});
