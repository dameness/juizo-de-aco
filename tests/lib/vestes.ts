// Arma × roupa: monta o desenho do cavaleiro (KnightsView) no Node, posa pela sim e mede se o eixo da arma (lâmina,
// cabo, haste) atravessa a superfície do próprio corpo (pano, malha, couro, placa). O three.js faz o skinning na CPU
// (getVertexPosition), então é a malha que o jogador vê, não uma aproximação. Usado por tests/vestes.test.ts e por
// scripts/medir-vestes.ts (tabela por classe e ação).
import * as THREE from 'three/webgpu';
import type { Sim } from '../../src/sim/sim.ts';
import type { Knight } from '../../src/sim/knight/knight.ts';
import { B, BONES, BONE_COUNT } from '../../src/sim/skeleton.ts';

export interface Crossing { bone: number; mat: string; depth: number; /** onde o eixo entra, em m a partir do pomo/conto */ at: number }

const _v = new THREE.Vector3();
const _ray = new THREE.Raycaster();

/** Visual do cavaleiro k dentro do KnightsView (campo privado). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function visualOf(view: unknown, k: Knight): any { return (view as { views: Map<number, unknown> }).views.get(k.id); }

/**
 * Onde o eixo da arma corta a casca do próprio corpo neste quadro. Mãos ficam de fora (seguram a arma); os
 * antebraços também (a haste passa rente ao punho fechado). Devolve um item por osso cortado, com a maior
 * profundidade: quanto do eixo fica dentro do corpo entre a entrada e a saída (m).
 */
export function weaponCrossings(view: unknown, k: Knight, skip = new Set<number>([B.HandR, B.HandL, B.ForearmR, B.ForearmL]), victim?: Knight): Crossing[] {
  const v = visualOf(view, k);
  const vv = victim ? visualOf(view, victim) : v;
  if (!v || !v.meshes.length) return [];
  v.root.updateMatrixWorld(true);
  // eixo da arma: vértices presos ao osso da arma (índice BONE_COUNT), no referencial dele; o maior lado da caixa
  const box = new THREE.Box3();
  let n = 0;
  for (const m of v.meshes as THREE.SkinnedMesh[]) {
    const pos = m.geometry.getAttribute('position'), si = m.geometry.getAttribute('skinIndex'), sw = m.geometry.getAttribute('skinWeight');
    for (let i = 0; i < pos.count; i++) if (si.getX(i) === BONE_COUNT && sw.getX(i) > 0.99) { box.expandByPoint(_v.fromBufferAttribute(pos, i)); n++; }
  }
  if (!n) return [];
  const size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
  const ax = size.x >= size.y && size.x >= size.z ? 'x' : size.y >= size.z ? 'y' : 'z';
  const a = c.clone(), b = c.clone();
  a[ax] = box.min[ax]; b[ax] = box.max[ax];
  const wb = v.skeleton.bones[BONE_COUNT] as THREE.Bone;
  // a = ponta do lado do pomo/conto (a mais perto da empunhadura, origem do osso da arma)
  if (Math.abs(a[ax]) > Math.abs(b[ax])) { const t = a.clone(); a.copy(b); b.copy(t); }
  a.applyMatrix4(wb.matrixWorld); b.applyMatrix4(wb.matrixWorld);
  // casca do corpo na pose de agora (sem a arma e sem os ossos pulados), com o osso e o material de cada triângulo
  const out = new Map<number, Crossing>();
  const dir = b.clone().sub(a), len = dir.length();
  dir.normalize();
  vv.root.updateMatrixWorld(true);
  for (let mi = 0; mi < vv.meshes.length; mi++) {
    const m = vv.meshes[mi] as THREE.SkinnedMesh;
    const g = m.geometry, pos = g.getAttribute('position'), si = g.getAttribute('skinIndex'), idx = g.getIndex();
    const tri: number[] = [], bones: number[] = [];
    const P = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) { m.getVertexPosition(i, _v); _v.applyMatrix4(m.matrixWorld); P[i * 3] = _v.x; P[i * 3 + 1] = _v.y; P[i * 3 + 2] = _v.z; }
    const cnt = idx ? idx.count : pos.count;
    for (let t = 0; t < cnt; t += 3) {
      const i0 = idx ? idx.getX(t) : t, i1 = idx ? idx.getX(t + 1) : t + 1, i2 = idx ? idx.getX(t + 2) : t + 2;
      const bn = si.getX(i0);
      if (bn === BONE_COUNT || skip.has(bn)) continue;
      tri.push(i0, i1, i2); bones.push(bn);
    }
    if (!tri.length) continue;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(P, 3));
    geo.setIndex(tri);
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    _ray.set(a, dir); _ray.far = len;
    const hits = _ray.intersectObject(mesh, false);
    // pares entrada/saída por osso: a profundidade é o trecho do eixo entre o primeiro e o último corte daquele osso
    const per = new Map<number, number[]>();
    for (const h of hits) { const bn = bones[h.faceIndex!]; (per.get(bn) ?? per.set(bn, []).get(bn)!).push(h.distance); }
    const mat = String(vv.bases[mi]?.mat ?? '?');
    for (const [bn, ds] of per) {
      // um corte só: pano solto (saia, tabardo) ou ponta enterrada; conta o lado mais curto do eixo além do corte
      const depth = ds.length >= 2 ? Math.max(...ds) - Math.min(...ds) : Math.min(ds[0], len - ds[0]);
      const prev = out.get(bn);
      if (!prev || depth > prev.depth) out.set(bn, { bone: bn, mat, depth, at: Math.min(...ds) });
    }
    geo.dispose();
  }
  return [...out.values()];
}

/** Nome do osso (tabelas). */
export const boneName = (i: number) => BONES[i]?.name ?? String(i);

/** Ações de teste: nome e a entrada de cada passo (t = passo dentro da ação). */
export interface Action { name: string; steps: number; input: (t: number, f: { moveX: number; moveZ: number; buttons: number; pitch: number; yaw: number }) => void }

export function actions(BTN: Record<string, number>): Action[] {
  return [
    { name: 'parado', steps: 120, input: () => {} },
    { name: 'andando', steps: 150, input: (_t, f) => { f.moveZ = 1; } },
    { name: 'trotando', steps: 150, input: (_t, f) => { f.moveZ = 1; f.buttons = BTN.JOG; } },
    { name: 'correndo', steps: 150, input: (_t, f) => { f.moveZ = 1; f.buttons = BTN.SPRINT; } },
    { name: 'de lado', steps: 120, input: (_t, f) => { f.moveX = 1; } },
    { name: 'guarda', steps: 120, input: (_t, f) => { f.buttons = BTN.GUARD; } },
    { name: 'guarda andando', steps: 120, input: (_t, f) => { f.buttons = BTN.GUARD; f.moveZ = 1; } },
    { name: 'corte alto', steps: 150, input: (t, f) => { f.pitch = -0.5; f.buttons = t % 50 < 4 ? BTN.ATTACK : 0; } },
    { name: 'corte médio', steps: 150, input: (t, f) => { f.pitch = 0; f.buttons = t % 50 < 4 ? BTN.ATTACK : 0; } },
    { name: 'corte baixo', steps: 150, input: (t, f) => { f.pitch = 0.5; f.buttons = t % 50 < 4 ? BTN.ATTACK : 0; } },
    { name: 'estocada', steps: 150, input: (t, f) => { f.buttons = t % 50 < 4 ? BTN.THRUST : 0; } },
  ];
}

/** Roda as ações em k e junta os cortes por ação: quadros com corte (fração) e a pior profundidade por osso. */
export function survey(sim: Sim, view: { sync(s: Sim, a: number): void }, k: Knight, BTN: Record<string, number>, every = 3, only?: string[]) {
  const res: { action: string; frac: number; worst: Map<number, Crossing> }[] = [];
  const ins = sim.knights.map(() => ({ moveX: 0, moveZ: 0, buttons: 0, pitch: 0, yaw: 0, lockTarget: -1 }));
  for (const act of actions(BTN)) {
    if (only && !only.includes(act.name)) continue;
    let frames = 0, crossed = 0;
    const worst = new Map<number, Crossing>();
    for (let t = 0; t < act.steps; t++) {
      const f = ins[0] as { moveX: number; moveZ: number; buttons: number; pitch: number; yaw: number };
      f.moveX = f.moveZ = f.buttons = f.pitch = 0; f.yaw = k.yaw;
      act.input(t, f);
      sim.step(ins as never);
      if (t < 20 || t % every) continue;
      view.sync(sim, 1);
      frames++;
      const cs = weaponCrossings(view, k).filter((c) => c.depth > 0.02);
      if (cs.length) crossed++;
      for (const c of cs) { const p = worst.get(c.bone); if (!p || c.depth > p.depth) worst.set(c.bone, c); }
    }
    // volta ao centro, parado
    for (let t = 0; t < 40; t++) { const f = ins[0]; f.moveX = f.moveZ = f.buttons = 0; sim.step(ins as never); }
    res.push({ action: act.name, frac: frames ? crossed / frames : 0, worst });
  }
  return res;
}
