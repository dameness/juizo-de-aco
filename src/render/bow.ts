// Arco longo na mão e flechas no mundo. O arco fica no referencial da mão (cabo em Z, como a espada): os braços
// (limbs) dobram para o lado da corda (-Y) conforme a tensão, a corda vai das pontas até o ponto de encaixe e a flecha
// encaixada aparece enquanto puxa. Flechas em voo, cravadas no chão ou no corpo: duas malhas instanciadas.
// Só lê `sim.arrows` e `knight.combat`.
import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Sim } from '../sim/sim.ts';
import { effectOutputs } from './gfx.ts';
import { castsShadow, mirrored } from './layers.ts';
import { buildSwordObject } from './knight/view.ts';
import { WEAPONS } from '../sim/data.ts';

const GY = -0.075;
/** meio comprimento do cabo e de cada braço do arco (m) */
const HANDLE = 0.06, LIMB = 0.86;
/** a corda descansa a esta distância do cabo e vai até este recuo no máximo */
const BRACE = 0.14, DRAW_MAX = 0.36;
const ARROW_LEN = 0.76;
/** inclinação do arco em volta da flecha (rad) */
const CANT = 0.4;

let MATS: { wood: THREE.MeshStandardNodeMaterial; grip: THREE.MeshStandardNodeMaterial; string: THREE.MeshStandardNodeMaterial; steel: THREE.MeshStandardNodeMaterial; fletch: THREE.MeshStandardNodeMaterial; shaft: THREE.MeshStandardNodeMaterial } | null = null;
function mats() {
  return (MATS ??= {
    // teixo claro (cerne amarelado): a silhueta do arco aparece contra a armadura e o chão escuros
    wood: new THREE.MeshStandardNodeMaterial({ color: 0xa47a48, roughness: 0.5, metalness: 0 }),
    grip: new THREE.MeshStandardNodeMaterial({ color: 0x2a1a12, roughness: 0.85, metalness: 0 }),
    string: new THREE.MeshStandardNodeMaterial({ color: 0xeee6d0, roughness: 0.8, metalness: 0, emissive: 0x2a2620 }),
    steel: new THREE.MeshStandardNodeMaterial({ color: 0x8a8d92, roughness: 0.4, metalness: 0.9 }),
    fletch: new THREE.MeshStandardNodeMaterial({ color: 0x2b2724, roughness: 0.95, metalness: 0, side: THREE.DoubleSide }),
    shaft: new THREE.MeshStandardNodeMaterial({ color: 0x8a6a46, roughness: 0.7, metalness: 0 }),
  });
}

/** Um braço do arco: afina da base (0) até a ponta (z = LIMB), com leve curva para a frente (+Y) e a ponta virando. */
function limbGeometry(sign: 1 | -1): THREE.BufferGeometry {
  const segs = 14, rad = 7;
  const pos: number[] = [], idx: number[] = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs, z = sign * t * LIMB;
    // seção achatada (mais larga em X que funda em Y), afinando
    const rx = 0.026 * (1 - t * 0.55), ry = 0.018 * (1 - t * 0.5);
    // reflexo leve: a ponta volta para a frente (+Y)
    const cy = 0.035 * t * t * t;
    for (let j = 0; j < rad; j++) {
      const a = (j / rad) * Math.PI * 2;
      pos.push(Math.cos(a) * rx, cy + Math.sin(a) * ry, z);
    }
  }
  for (let i = 0; i < segs; i++) for (let j = 0; j < rad; j++) {
    const a = i * rad + j, b = i * rad + ((j + 1) % rad), c = a + rad, d = b + rad;
    if (sign > 0) idx.push(a, b, c, b, d, c); else idx.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Flecha ao longo de +Z com a ponta em z = 0 (haste para trás). Peças: haste+penas (madeira) e ponta (aço). */
function arrowGeometries(): { wood: THREE.BufferGeometry; feather: THREE.BufferGeometry; head: THREE.BufferGeometry } {
  const shaft = new THREE.CylinderGeometry(0.0042, 0.0042, ARROW_LEN - 0.05, 5);
  shaft.rotateX(Math.PI / 2);
  shaft.translate(0, 0, -0.05 - (ARROW_LEN - 0.05) / 2);
  const nock = new THREE.CylinderGeometry(0.0055, 0.0045, 0.02, 5);
  nock.rotateX(Math.PI / 2);
  nock.translate(0, 0, -ARROW_LEN + 0.01);
  const wood = mergeGeometries([shaft.toNonIndexed(), nock.toNonIndexed()], false)!;
  const fs: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 3; i++) {
    const f = new THREE.PlaneGeometry(0.022, 0.12);
    f.rotateX(Math.PI / 2); // plano em XZ
    f.translate(0.013, 0, -ARROW_LEN + 0.1);
    f.rotateZ((i / 3) * Math.PI * 2);
    fs.push(f.toNonIndexed());
  }
  const feather = mergeGeometries(fs, false)!;
  const head = new THREE.ConeGeometry(0.011, 0.055, 4);
  head.rotateX(Math.PI / 2);
  head.translate(0, 0, -0.025);
  return { wood, feather, head };
}
let ARROW_GEO: ReturnType<typeof arrowGeometries> | null = null;
const arrowGeo = () => (ARROW_GEO ??= arrowGeometries());

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _m = new THREE.Vector3(), _q = new THREE.Quaternion(), _z = new THREE.Vector3(0, 0, 1);
const _yAxis = new THREE.Vector3(0, 1, 0), _xAxis = new THREE.Vector3(1, 0, 0);

/** Arco no referencial da mão. `update(draw, twang)` dobra os braços, puxa a corda e mostra a flecha encaixada. */
export class BowObject {
  readonly group = new THREE.Group();
  private readonly upper = new THREE.Group();
  private readonly lower = new THREE.Group();
  private readonly strA: THREE.Mesh;
  private readonly strB: THREE.Mesh;
  private readonly nocked = new THREE.Group();
  private readonly geos: THREE.BufferGeometry[] = [];

  constructor(fine: boolean) {
    const M = mats();
    const limb = limbGeometry(1), limbL = limbGeometry(-1);
    const handle = new THREE.CylinderGeometry(0.019, 0.019, HANDLE * 2 + 0.02, 8);
    handle.rotateX(Math.PI / 2);
    const str = new THREE.CylinderGeometry(0.0042, 0.0042, 1, 5);
    str.translate(0, 0.5, 0);
    this.geos.push(limb, limbL, handle, str);
    const h = new THREE.Mesh(handle, M.grip);
    h.position.set(0, GY, 0);
    const u = new THREE.Mesh(limb, M.wood);
    const l = new THREE.Mesh(limbL, M.wood);
    void fine;
    this.upper.position.set(0, GY, HANDLE); this.upper.add(u);
    this.lower.position.set(0, GY, -HANDLE); this.lower.add(l);
    this.strA = new THREE.Mesh(str, M.string);
    this.strB = new THREE.Mesh(str, M.string);
    const ag = arrowGeo();
    const aw = new THREE.Mesh(ag.wood, M.shaft), af = new THREE.Mesh(ag.feather, M.fletch), ah = new THREE.Mesh(ag.head, M.steel);
    // flecha encaixada aponta para +Y (para a frente do arqueiro)
    const ar = new THREE.Group();
    ar.add(aw, af, ah);
    ar.rotation.set(-Math.PI / 2, 0, 0);
    this.nocked.add(ar);
    this.nocked.visible = false;
    for (const m of [h, u, l, aw]) castsShadow(m);
    for (const m of [h, u, l]) mirrored(m);
    // inclinado como o arqueiro segura (ponta de cima para fora): o braço de cima sai de trás da cabeça
    const cant = new THREE.Group();
    cant.rotation.y = -CANT;
    cant.add(h, this.upper, this.lower, this.strA, this.strB, this.nocked);
    // meia volta no eixo do cabo: o punho fecha com os nós dos dedos para o alvo (-Y da mão, como o fio da espada),
    // então a corda fica do lado da palma (+Y da mão), voltada para o arqueiro. Sem isso a corda ficava na frente do
    // arco e era puxada para longe de quem atira.
    const flip = new THREE.Group();
    flip.rotation.z = Math.PI;
    flip.position.y = 2 * GY; // o cabo continua dentro do punho, em (0, GY, 0)
    flip.add(cant);
    this.group.add(flip);
    this.update(0, 0, false);
  }

  /** draw 0..1; twang 0..1 (corda vibrando logo depois do tiro); arrow: flecha encaixada visível. */
  update(draw: number, twang: number, arrow: boolean) {
    const bend = 0.06 + draw * 0.3;
    this.upper.rotation.x = bend;
    this.lower.rotation.x = -bend;
    // pontas (no referencial do arco)
    _a.set(0, 0.035, LIMB).applyAxisAngle(_xAxis, bend).add(this.upper.position);
    _b.set(_a.x, _a.y, -_a.z);
    // ponto de encaixe: atrás do cabo (-Y) a BRACE + puxada; a corda vibra depois do tiro
    const vib = twang > 0 ? Math.sin(twang * 70) * 0.03 * twang : 0;
    _m.set(0, GY - BRACE - draw * DRAW_MAX + vib, 0.01);
    this.span(this.strA, _m, _a);
    this.span(this.strB, _m, _b);
    this.nocked.visible = arrow;
    // ponta da flecha à frente do cabo; ela corre pelo lado do cabo
    if (arrow) this.nocked.position.set(-0.02, _m.y + ARROW_LEN, 0.035);
  }

  private span(mesh: THREE.Mesh, from: THREE.Vector3, to: THREE.Vector3) {
    const d = _z.copy(to).sub(from);
    const len = d.length();
    mesh.position.copy(from);
    mesh.quaternion.setFromUnitVectors(_yAxis, d.multiplyScalar(1 / len));
    mesh.scale.set(1, len, 1);
    _z.set(0, 0, 1);
  }

  dispose() { for (const g of this.geos) g.dispose(); }
}

/** riscos de flecha em voo ao mesmo tempo */
const STREAKS = 48;

/** Flechas em voo, cravadas e caídas (duas malhas instanciadas: madeira/penas e ponta). */
export class ArrowsView {
  private readonly wood: THREE.InstancedMesh;
  private readonly feather: THREE.InstancedMesh;
  private readonly head: THREE.InstancedMesh;
  private readonly mtx = new THREE.Matrix4();
  private readonly s = new THREE.Vector3(1, 1, 1);
  /** virote: curto e grosso (a mesma malha da flecha, escalada) */
  private readonly sb = new THREE.Vector3(1.7, 1.7, 0.5);
  private readonly p = new THREE.Vector3();
  private readonly scene: THREE.Scene;
  /** lanças arremessadas: a malha da própria arma */
  private readonly spears = new Map<number, THREE.Group>();

  /** risco claro atrás de cada flecha/virote em voo (vê-se de longe por onde passou e onde caiu) */
  private readonly streak: THREE.LineSegments;
  private readonly sp: Float32Array;
  private readonly sc: Float32Array;

  constructor(scene: THREE.Scene, max = 200) {
    this.scene = scene;
    const g = arrowGeo(), M = mats();
    this.wood = new THREE.InstancedMesh(g.wood, M.shaft, max);
    this.feather = new THREE.InstancedMesh(g.feather, M.fletch, max);
    this.head = new THREE.InstancedMesh(g.head, M.steel, max);
    for (const m of [this.wood, this.feather, this.head]) { m.count = 0; m.visible = false; m.frustumCulled = false; scene.add(m); }
    castsShadow(this.wood);
    const geo = new THREE.BufferGeometry();
    this.sp = new Float32Array(STREAKS * 6); this.sc = new Float32Array(STREAKS * 6);
    geo.setAttribute('position', new THREE.BufferAttribute(this.sp, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(this.sc, 3).setUsage(THREE.DynamicDrawUsage));
    const lm = new THREE.LineBasicNodeMaterial({ vertexColors: true, transparent: true, depthWrite: false });
    lm.blending = THREE.AdditiveBlending;
    lm.mrtNode = effectOutputs();
    this.streak = new THREE.LineSegments(geo, lm);
    this.streak.frustumCulled = false; this.streak.visible = false;
    geo.setDrawRange(0, 0);
    scene.add(this.streak);
  }

  sync(sim: Sim, alpha: number) {
    let n = 0, ns = 0;
    const max = this.wood.instanceMatrix.count;
    for (const a of sim.arrows.list) {
      if (n >= max || a.state === 'gone' || a.ember || a.spear) continue;
      const t = a.state === 'ground' ? 1 : alpha;
      this.p.set(a.prev.x + (a.pos.x - a.prev.x) * t, a.prev.y + (a.pos.y - a.prev.y) * t, a.prev.z + (a.pos.z - a.prev.z) * t);
      _m.set(a.dir.x, a.dir.y, a.dir.z);
      if (_m.lengthSq() < 1e-6) _m.set(0, 0, 1);
      _q.setFromUnitVectors(_z.set(0, 0, 1), _m.normalize());
      _z.set(0, 0, 1);
      this.mtx.compose(this.p, _q, a.bolt ? this.sb : this.s);
      this.wood.setMatrixAt(n, this.mtx); this.feather.setMatrixAt(n, this.mtx); this.head.setMatrixAt(n, this.mtx);
      n++;
      if (a.state === 'fly' && ns < STREAKS && a.t > 0.05) {
        // do rabo da flecha para trás, até 2,5 m (menos logo depois de sair do arco)
        const len = Math.min(2.5, a.t * 25), o = ns * 6, b = a.bolt ? 0.55 : 0.42;
        this.sp[o] = this.p.x - _m.x * 0.7; this.sp[o + 1] = this.p.y - _m.y * 0.7; this.sp[o + 2] = this.p.z - _m.z * 0.7;
        this.sp[o + 3] = this.p.x - _m.x * (0.7 + len); this.sp[o + 4] = this.p.y - _m.y * (0.7 + len); this.sp[o + 5] = this.p.z - _m.z * (0.7 + len);
        this.sc[o] = b; this.sc[o + 1] = b * 0.96; this.sc[o + 2] = b * 0.88; this.sc[o + 3] = 0; this.sc[o + 4] = 0; this.sc[o + 5] = 0;
        ns++;
      }
    }
    for (const m of [this.wood, this.feather, this.head]) { m.count = n; m.visible = n > 0; if (n) m.instanceMatrix.needsUpdate = true; }
    this.syncSpears(sim, alpha);
    const g = this.streak.geometry;
    this.streak.visible = ns > 0;
    g.setDrawRange(0, ns * 2);
    if (ns) { g.attributes.position.needsUpdate = true; g.attributes.color.needsUpdate = true; }
  }

  /** A lança é a mesma malha da mão: lâmina em +Z a partir de 7 cm do punho, `pos` é a ponta. */
  private syncSpears(sim: Sim, alpha: number) {
    const live = new Set<number>();
    for (const a of sim.arrows.list) {
      if (!a.spear || a.state === 'gone') continue;
      live.add(a.id);
      let m = this.spears.get(a.id);
      if (!m) { m = buildSwordObject(a.spear); this.spears.set(a.id, m); this.scene.add(m); }
      const t = a.state === 'ground' ? 1 : alpha;
      _m.set(a.dir.x, a.dir.y, a.dir.z).normalize();
      m.quaternion.setFromUnitVectors(_z.set(0, 0, 1), _m);
      // ponta no referencial da arma: (0, GY, 0.07 + lâmina)
      this.p.set(0, GY, 0.07 + WEAPONS[a.spear.type].bladeLength).applyQuaternion(m.quaternion);
      m.position.set(a.prev.x + (a.pos.x - a.prev.x) * t, a.prev.y + (a.pos.y - a.prev.y) * t, a.prev.z + (a.pos.z - a.prev.z) * t).sub(this.p);
    }
    for (const [id, m] of this.spears) if (!live.has(id)) this.removeSpear(id, m);
  }

  private removeSpear(id: number, m: THREE.Group) {
    m.removeFromParent();
    m.traverse((o) => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).geometry.dispose(); });
    this.spears.delete(id);
  }

  dispose() {
    for (const [id, m] of this.spears) this.removeSpear(id, m);
    for (const m of [this.wood, this.feather, this.head]) { m.removeFromParent(); m.dispose(); }
    this.streak.removeFromParent(); this.streak.geometry.dispose(); (this.streak.material as THREE.Material).dispose();
  }
}
