// Visual dos cavaleiros: uma malha com skinning rígido por material (poucos draw calls) + espada na mão.
// Lê só o estado da sim (pose real interpolada); nunca escreve nela.
import * as THREE from 'three/webgpu';
import { attribute, color, float, mix, texture, uv, vec3 } from 'three/tsl';
import { BONES, BONE_COUNT, B, GRIP_LOCAL, REST_POS } from '../../sim/skeleton.ts';
import type { Knight } from '../../sim/knight/knight.ts';
import type { WeaponItem } from '../../sim/knight/equipment.ts';
import type { Sim } from '../../sim/sim.ts';
import { WEAPONS } from '../../sim/data.ts';
import { matSet, metalFrom, reliefNormal, wetness } from '../materials.ts';
import { LiteMaterial, bakedSky, rimLight, softScatter } from '../light.ts';
import { castsShadow, mirrored } from '../layers.ts';
import { shadowProxy } from '../shadowproxy.ts';
import { MAT_IDS, ModelBuilder, type Geo, type MatId } from './geo.ts';
import { buildKnightModel, buildSwordGeometry, lookFor } from './model.ts';
import { BowObject } from '../bow.ts';
import { CrossbowObject } from '../crossbow.ts';
import { StaffObject } from '../staff.ts';
import { ShieldObject } from '../shield.ts';
import { shieldMount } from '../../sim/knight/shield.ts';
import { SHIELD_LOOKS, type ShieldTypeId } from '../../sim/data.ts';
import { SPELL } from '../../sim/data.ts';
import { smoothstep } from '../../sim/math.ts';
import { Trails } from '../trail.ts';
import { heldElixirGeometries } from '../grounditems.ts';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

let MATS: Record<MatId, THREE.MeshStandardNodeMaterial> | null = null;

function makeMaterials(): Record<MatId, THREE.MeshStandardNodeMaterial> {
  const vcol = attribute('color', 'vec3') as any;
  const tm = (name: string, scale: number, o: { metal?: number; roughMul?: number; roughAdd?: number; normal?: number; darken?: number; soft?: number[] }) => {
    const s = matSet(name);
    const m = new THREE.MeshStandardNodeMaterial();
    const st = uv().mul(scale);
    const r = texture(s.nra, st);
    const wet = wetness.mul(0.6);
    const alb = texture(s.map, st).rgb.mul(vcol).mul(o.darken ?? 1);
    m.colorNode = alb.mul(mix(float(1), float(0.7), wet));
    m.roughnessNode = mix(r.b.mul(o.roughMul ?? 1).add(o.roughAdd ?? 0), float(0.12), wet);
    m.metalnessNode = o.metal !== undefined ? metalFrom(r.b).mul(o.metal) : float(0);
    m.aoNode = r.a.mul(bakedSky);
    m.normalNode = reliefNormal(r, o.normal ?? 1);
    // contorno de luz contra o céu; no pano e no couro, a luz que passa por baixo da fibra
    let glow = rimLight(o.metal !== undefined ? 0.3 : 0.8);
    if (o.soft) glow = glow.add(softScatter(alb.mul(vec3(o.soft[0], o.soft[1], o.soft[2]))));
    (m as any).emissiveNode = glow;
    return m;
  };
  const plain = (c: number, rough: number, metal: number) => {
    const m = new THREE.MeshStandardNodeMaterial();
    m.colorNode = color(c).mul(vcol);
    m.roughnessNode = float(rough);
    m.metalnessNode = float(metal);
    m.aoNode = bakedSky;
    return m;
  };
  const plate = tm('metal', 1.4, { metal: 1, roughMul: 0.7, roughAdd: 0.04, normal: 0.45 });
  // aço: albedo do metal fica perto do branco; a cor vem do vértice (aço claro / escurecido)
  plate.colorNode = texture(matSet('metal').map, uv().mul(1.4)).rgb.mul(vcol).mul(vec3(1.05, 1.06, 1.1));
  const mail = tm('mail', 2.8, { metal: 0.75, roughMul: 1.1, normal: 1.0 });
  const cloth = tm('cloth', 3.6, { roughMul: 1, normal: 1, darken: 1.25, soft: [1.0, 0.85, 0.75] });
  const leather = tm('leather', 3, { roughMul: 1, normal: 1, darken: 3.2 });
  const skin = plain(0xffffff, 0.62, 0);
  // pele: a luz entra e sai avermelhada na borda da sombra
  (skin as any).emissiveNode = softScatter(vcol.mul(vec3(1.0, 0.36, 0.24)), 0.6).add(rimLight(0.8));
  const dark = plain(0x070606, 1, 0);
  dark.colorNode = color(0x070606);
  const brass = plain(0xa0803c, 0.35, 1);
  for (const m of [cloth, skin, dark]) m.side = THREE.DoubleSide;
  return { plate, mail, cloth, leather, skin, dark, brass };
}

export function knightMaterials() { return (MATS ??= makeMaterials()); }

/**
 * Pele, fendas escuras e latão de um cavaleiro numa malha só (um draw call em vez de três, também no mapa de sombra):
 * a cor de cada um vai assada na cor do vértice e a rugosidade/metal num atributo por vértice. Mesmo visual dos
 * três materiais (que continuam existindo para armas e peças no chão).
 */
const TRIM_SRC: { id: MatId; tint: number | null; rough: number; metal: number }[] = [
  { id: 'skin', tint: 0xffffff, rough: 0.62, metal: 0 },
  { id: 'dark', tint: null, rough: 1, metal: 0 }, // a cor é fixa (não segue o vértice)
  { id: 'brass', tint: 0xa0803c, rough: 0.35, metal: 1 },
];
let TRIM: THREE.MeshStandardNodeMaterial | null = null;
export function trimMaterial() {
  if (TRIM) return TRIM;
  const m = new THREE.MeshStandardNodeMaterial();
  const rm = attribute('trim', 'vec2') as any;
  m.colorNode = attribute('color', 'vec3') as any;
  m.roughnessNode = rm.x;
  m.metalnessNode = rm.y;
  m.aoNode = bakedSky;
  // pele (não metal, rugosidade 0,62): luz por baixo dela; a fenda escura (rugosidade 1) e o latão ficam de fora
  const flesh = float(1).sub(rm.x).mul(float(1).sub(rm.y)).mul(2.6);
  (m as any).emissiveNode = softScatter((attribute('color', 'vec3') as any).mul(vec3(1.0, 0.36, 0.24)).mul(flesh), 0.6).add(rimLight(float(1).sub(rm.x).mul(1.6)));
  m.side = THREE.DoubleSide;
  return (TRIM = m);
}
const _tc = new THREE.Color();
/** Tira pele/escuro/latão do mapa e devolve a malha juntada (com `kind` por vértice: índice em TRIM_SRC). */
function mergeTrim(geos: Map<MatId, THREE.BufferGeometry>): { geo: THREE.BufferGeometry; kind: Uint8Array } | null {
  const parts = TRIM_SRC.map((t, k) => ({ t, k, g: geos.get(t.id) })).filter((x) => !!x.g) as { t: typeof TRIM_SRC[number]; k: number; g: THREE.BufferGeometry }[];
  if (!parts.length) return null;
  let nv = 0, ni = 0;
  for (const p of parts) { nv += p.g.getAttribute('position').count; ni += p.g.index!.count; }
  const pos = new Float32Array(nv * 3), nrm = new Float32Array(nv * 3), uvs = new Float32Array(nv * 2), col = new Float32Array(nv * 3);
  const si = new Uint16Array(nv * 4), sw = new Float32Array(nv * 4), trim = new Float32Array(nv * 2), kind = new Uint8Array(nv);
  const idx = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
  let v0 = 0, i0 = 0;
  for (const { t, k, g } of parts) {
    const n = g.getAttribute('position').count;
    pos.set(g.getAttribute('position').array as Float32Array, v0 * 3);
    nrm.set(g.getAttribute('normal').array as Float32Array, v0 * 3);
    uvs.set(g.getAttribute('uv').array as Float32Array, v0 * 2);
    si.set(g.getAttribute('skinIndex').array as Uint16Array, v0 * 4);
    sw.set(g.getAttribute('skinWeight').array as Float32Array, v0 * 4);
    const c = g.getAttribute('color').array as Float32Array;
    if (t.tint === null) _tc.setHex(0x070606); else _tc.setHex(t.tint);
    for (let v = 0; v < n; v++) {
      const o = (v0 + v) * 3;
      if (t.tint === null) { col[o] = _tc.r; col[o + 1] = _tc.g; col[o + 2] = _tc.b; }
      else { col[o] = c[v * 3] * _tc.r; col[o + 1] = c[v * 3 + 1] * _tc.g; col[o + 2] = c[v * 3 + 2] * _tc.b; }
      trim[(v0 + v) * 2] = t.rough; trim[(v0 + v) * 2 + 1] = t.metal;
      kind[v0 + v] = k;
    }
    const src = g.index!.array;
    for (let i = 0; i < src.length; i++) idx[i0 + i] = src[i] + v0;
    v0 += n; i0 += src.length;
    geos.delete(t.id);
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  out.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
  out.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
  out.setAttribute('trim', new THREE.BufferAttribute(trim, 2));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return { geo: out, kind };
}

const _qa = new THREE.Quaternion(), _qb = new THREE.Quaternion();

/**
 * Lâmina de aço no escuro: metal só reflete o ambiente, e o pátio à noite quase não tem; a espada do jogador sumia.
 * A cor de vértice da lâmina sobe (reflexo ~2× mais forte, sem tocar na armadura) para a linha do aço aparecer.
 */
const BLADE_GAIN = 2.1;
function sheen(g: THREE.BufferGeometry) {
  const c = g.getAttribute('color') as THREE.BufferAttribute | undefined;
  if (!c) return;
  for (let i = 0; i < c.count; i++) c.setXYZ(i, c.getX(i) * BLADE_GAIN, c.getY(i) * BLADE_GAIN, c.getZ(i) * BLADE_GAIN);
}

/** Malha da espada no referencial da mão (também usada para armas soltas no chão). */
export function buildSwordObject(w: WeaponItem): THREE.Group {
  const def = WEAPONS[w.type];
  if (def.head === 'bow') { const g = new THREE.Group(); g.add(new BowObject(w.quality === 'fine').group); return g; }
  if (def.head === 'staff') { const g = new THREE.Group(); const x = new StaffObject(w.quality === 'fine'); x.update(0.2, 0, 0); g.add(x.group); return g; }
  if (def.head === 'crossbow') { const g = new THREE.Group(); const x = new CrossbowObject(w.quality === 'fine'); x.update(w.loaded ? 1 : 0, !!w.loaded, 0); g.add(x.group); return g; }
  const { steel, grip } = buildSwordGeometry(def, w.type);
  const mats = knightMaterials();
  const g = new THREE.Group();
  const toMesh = (parts: Geo[], mat: MatId, col: number) => {
    const mb = new ModelBuilder();
    for (const p of parts) mb.add(mat, B.Pelvis, p, col);
    const geo = mb.geometries().get(mat)!;
    if (mat === 'plate') sheen(geo);
    // ModelBuilder soma REST_POS do osso; aqui queremos o referencial da mão
    const rp = REST_POS[B.Pelvis];
    geo.translate(-rp.x, -rp.y, -rp.z);
    geo.deleteAttribute('skinIndex'); geo.deleteAttribute('skinWeight');
    const m = new THREE.Mesh(geo, mats[mat]);
    castsShadow(m); mirrored(m);
    g.add(m);
  };
  const tint = w.quality === 'rusty' ? 0x8a6a58 : w.quality === 'fine' ? 0xd8dce2 : 0xc0c4ca;
  toMesh(steel, 'plate', tint);
  // armas de haste: cabo de madeira escura
  toMesh(grip, 'leather', def.head ? (w.quality === 'fine' ? 0x2e1c12 : 0x3a2a1e) : w.quality === 'fine' ? 0x5a2a1a : 0x6a5040);
  return g;
}

/** Arma de lâmina/haste (não arco, besta nem cajado): vai na malha do cavaleiro, presa a um osso a mais. */
function isBlade(w: WeaponItem | null | undefined): w is WeaponItem {
  if (!w) return false;
  const h = WEAPONS[w.type].head;
  return h !== 'bow' && h !== 'crossbow' && h !== 'staff';
}
/** Índice do osso da arma no esqueleto do visual (depois dos ossos da sim). */
const WEAPON_BONE = BONE_COUNT;

/**
 * Lâmina e cabo no referencial da mão, presos ao osso da arma, para somar às malhas de aço e de couro do cavaleiro
 * (dois draw calls a menos por cavaleiro, em cada passo: cena e sombra). Mesma geometria, cor e material de
 * `buildSwordObject`.
 */
function bladeGeometries(w: WeaponItem): Map<MatId, THREE.BufferGeometry> {
  const def = WEAPONS[w.type];
  const { steel, grip } = buildSwordGeometry(def, w.type);
  const tint = w.quality === 'rusty' ? 0x8a6a58 : w.quality === 'fine' ? 0xd8dce2 : 0xc0c4ca;
  const gripCol = def.head ? (w.quality === 'fine' ? 0x2e1c12 : 0x3a2a1e) : w.quality === 'fine' ? 0x5a2a1a : 0x6a5040;
  const rp = REST_POS[B.Pelvis];
  const out = new Map<MatId, THREE.BufferGeometry>();
  for (const [mat, parts, col] of [['plate', steel, tint], ['leather', grip, gripCol]] as [MatId, Geo[], number][]) {
    const mb = new ModelBuilder();
    for (const p of parts) mb.add(mat, B.Pelvis, p, col);
    const g = mb.geometries().get(mat);
    if (!g) continue;
    if (mat === 'plate') sheen(g);
    g.translate(-rp.x, -rp.y, -rp.z);
    const si = g.getAttribute('skinIndex') as THREE.BufferAttribute, sw = g.getAttribute('skinWeight') as THREE.BufferAttribute;
    for (let v = 0; v < si.count; v++) { si.setXYZW(v, WEAPON_BONE, 0, 0, 0); sw.setXYZW(v, 1, 0, 0, 0); }
    out.set(mat, g);
  }
  return out;
}

/** kind: só na malha juntada (pele/escuro/latão), índice em TRIM_SRC por vértice */
interface MeshBase { mat: MatId | 'trim'; pos: Float32Array; nrm: Float32Array; col: Float32Array; kind?: Uint8Array }

// coto: domo de carne com o osso no meio (um no corpo, outro no pedaço solto)
let STUMP: { flesh: THREE.BufferGeometry; bone: THREE.BufferGeometry; fleshMat: THREE.Material; boneMat: THREE.Material } | null = null;
function stumpParts() {
  if (STUMP) return STUMP;
  const flesh = new THREE.SphereGeometry(1, 14, 6, 0, Math.PI * 2, 0, Math.PI / 2);
  const bone = new THREE.CylinderGeometry(1, 1.1, 1, 10);
  bone.translate(0, 0.5, 0);
  const fleshMat = new LiteMaterial({ color: vec3(0.15, 0.005, 0.004), rough: float(0.32), wrap: 0.35, through: vec3(0.10, 0.004, 0.002), spec: true, f0: 0.035 });
  const boneMat = new LiteMaterial({ color: vec3(0.62, 0.56, 0.42), rough: float(0.55), wrap: 0.25, spec: true });
  STUMP = { flesh, bone, fleshMat, boneMat };
  return STUMP;
}
function makeStump(radius: number): THREE.Group {
  const sp = stumpParts();
  const g = new THREE.Group();
  const f = new THREE.Mesh(sp.flesh, sp.fleshMat);
  f.scale.set(radius, radius * 0.32, radius);
  const b = new THREE.Mesh(sp.bone, sp.boneMat);
  b.scale.set(radius * 0.28, radius * 0.55, radius * 0.28);
  g.add(f, b);
  return g;
}
const _up = new THREE.Vector3(0, 1, 0), _dir = new THREE.Vector3(), _qs = new THREE.Quaternion();

/** Escudo nas costas: a face para trás, o topo para cima, centrado no meio das costas (referencial do peito).
 *  Transformação do grupo do escudo (que vem no referencial da mão) para o peito. */
const BACK = new Map<string, { p: THREE.Vector3; q: THREE.Quaternion }>();
function backMount(type: ShieldTypeId): { p: THREE.Vector3; q: THREE.Quaternion } {
  let b = BACK.get(type);
  if (!b) {
    const m = shieldMount(type);
    const mq = new THREE.Quaternion(m.rot.x, m.rot.y, m.rot.z, m.rot.w);
    const face = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 0, -1), new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 1, 0)));
    // centro do escudo no referencial dele e onde ele fica nas costas
    const center = type === 'buckler' ? new THREE.Vector3(0.02, 0, 0) : new THREE.Vector3(-0.05, 0, -0.47);
    const at = type === 'buckler' ? new THREE.Vector3(0.08, -0.28, -0.19) : new THREE.Vector3(-0.03, -0.14, -0.23);
    const q = face.clone().multiply(mq.clone().invert());
    // ponto da mão -> escudo -> costas: p_c = face * (center' ) ... o centro vai para `at`
    const o = new THREE.Vector3(m.origin.x, m.origin.y, m.origin.z).applyQuaternion(q).negate();
    const c = center.clone().applyQuaternion(face);
    b = { q, p: o.sub(c).add(at) };
    BACK.set(type, b);
  }
  return b;
}

/** Claridade média de cada material no vulto que o chão molhado reflete (a cor vem do vértice). */
const PROXY_TINT: Record<string, number> = { plate: 0.5, mail: 0.3, cloth: 0.5, leather: 0.35, skin: 0.8, trim: 0.6 };

class KnightVisual {
  readonly root = new THREE.Group();
  readonly bones: THREE.Bone[] = [];
  readonly weaponBone = new THREE.Bone();
  /** a arma de lâmina que está na malha (null: nenhuma, ou arco/besta/cajado, que são objetos à parte) */
  blade: WeaponItem | null = null;
  readonly skeleton: THREE.Skeleton;
  readonly meshes: THREE.SkinnedMesh[] = [];
  /** o corpo inteiro para o mapa de sombra (ver shadowproxy.ts) */
  private proxy: THREE.SkinnedMesh | null = null;
  private readonly bases: MeshBase[] = [];
  sword: THREE.Group | null = null;
  /** osso que segura a arma (o arco vai na mão esquerda) */
  swordBone: number = B.HandR;
  /** espada dentro do grupo da mão (invertida no mordschlag) */
  swordInner: THREE.Group | null = null;
  swordKey = '';
  /** uids da armadura vestida na malha atual (-1 = sem peça; NaN = ainda nada) e a versão do equipamento */
  readonly armorIds: number[] = [NaN, NaN, NaN, NaN, NaN, NaN, NaN, NaN];
  armorVer = -1;
  marksVer = -1;
  grip = '';
  private stumps: { bone: number; onBody: THREE.Group; onPiece: THREE.Group; axis: THREE.Quaternion; axisInv: THREE.Quaternion }[] = [];
  private readonly sphere = new THREE.Sphere(new THREE.Vector3(), 1.6);

  constructor(parent: THREE.Object3D) {
    for (let i = 0; i < BONE_COUNT; i++) {
      const b = new THREE.Bone();
      b.name = BONES[i].name;
      this.bones.push(b);
      this.root.add(b);
    }
    const inv = REST_POS.map((p) => new THREE.Matrix4().makeTranslation(-p.x, -p.y, -p.z));
    // osso da arma: segue a mão (e a pegada invertida do mordschlag); a lâmina já vem no referencial da mão
    this.weaponBone.name = 'arma';
    this.root.add(this.weaponBone);
    this.skeleton = new THREE.Skeleton([...this.bones, this.weaponBone], [...inv, new THREE.Matrix4()]);
    parent.add(this.root);
  }

  /** Malhas do corpo da última montagem (sem a lâmina; pele/escuro/latão já juntados): trocar só de arma não remonta o corpo. */
  private body: { geos: [MatId | 'trim', THREE.BufferGeometry][]; kind: Uint8Array | null } | null = null;
  private disposeBody() { if (this.body) for (const [, g] of this.body.geos) g.dispose(); this.body = null; }

  rebuild(k: Knight) {
    this.disposeBody();
    const geos = buildKnightModel(k.eq, lookFor(k.id, k.team), k.severed).geometries();
    const trim = mergeTrim(geos);
    const list: [MatId | 'trim', THREE.BufferGeometry][] = [...geos];
    if (trim) list.push(['trim', trim.geo]);
    this.body = { geos: list, kind: trim ? trim.kind : null };
    this.remesh();
    this.rebuildStumps(k);
  }

  /** Malhas desenhadas: cópia do corpo (as marcas escrevem nelas), com a lâmina somada ao aço e ao couro. */
  remesh() {
    for (const m of this.meshes) { this.root.remove(m); m.geometry.dispose(); }
    if (this.proxy) { this.root.remove(this.proxy); this.proxy.geometry.dispose(); this.proxy = null; }
    this.meshes.length = 0;
    this.bases.length = 0;
    if (!this.body) return;
    const mats = knightMaterials();
    const blade = this.blade ? bladeGeometries(this.blade) : null;
    // a lâmina vai na malha: a esfera de recorte (no quadril) cresce até a ponta da arma esticada
    const wd = this.blade ? WEAPONS[this.blade.type] : null;
    this.sphere.radius = wd ? Math.max(1.6, 1.0 + wd.bladeLength + wd.gripLength) : 1.6;
    const list: [MatId | 'trim', THREE.BufferGeometry][] = [];
    for (const [mat, src] of this.body.geos) {
      const bg = mat !== 'trim' ? blade?.get(mat) : undefined;
      list.push([mat, (bg && mergeGeometries([src, bg], false)) || src.clone()]);
    }
    // corpo sem peça desse material (sem aço ou sem couro): a parte da arma vira malha própria
    if (blade) for (const [mat, bg] of blade) if (!this.body.geos.some(([m]) => m === mat)) list.push([mat, bg.clone()]);
    if (blade) for (const g of blade.values()) g.dispose();
    for (const [mat, geo] of list) {
      const mesh = new THREE.SkinnedMesh(geo, mat === 'trim' ? trimMaterial() : mats[mat]);
      this.bases.push({
        mat, pos: (geo.getAttribute('position').array as Float32Array).slice(),
        nrm: (geo.getAttribute('normal').array as Float32Array).slice(), col: (geo.getAttribute('color').array as Float32Array).slice(),
        kind: mat === 'trim' ? this.body.kind ?? undefined : undefined,
      });
      mesh.bind(this.skeleton, new THREE.Matrix4());
      mesh.receiveShadow = true;
      mesh.boundingSphere = this.sphere;
      this.meshes.push(mesh);
      this.root.add(mesh);
    }
    this.proxy = shadowProxy(list.map(([, g]) => g), this.skeleton, this.sphere, list.map(([m]) => PROXY_TINT[m] ?? 0.6));
    this.root.add(this.proxy);
    this.marksVer = -1;
  }

  /** Um coto em cada lado de cada corte (osso decepado cujo pai continua no corpo). */
  private rebuildStumps(k: Knight) {
    for (const st of this.stumps) { this.root.remove(st.onBody, st.onPiece); }
    this.stumps.length = 0;
    for (let i = 1; i < BONE_COUNT; i++) {
      if (!k.severed[i] || k.severed[BONES[i].parent]) continue;
      const r = BONES[i].radius * 1.05;
      const off = BONES[i].offset;
      _dir.set(off.x, off.y, off.z).normalize();
      const axis = new THREE.Quaternion().setFromUnitVectors(_up, _dir);
      const axisInv = new THREE.Quaternion().setFromUnitVectors(_up, _dir.clone().negate());
      const onBody = makeStump(r), onPiece = makeStump(r);
      this.root.add(onBody, onPiece);
      this.stumps.push({ bone: i, onBody, onPiece, axis, axisInv });
    }
  }

  /** Amassados (placa afunda e a normal inclina para o centro), arranhões claros e sangue nas malhas. */
  applyMarks(k: Knight) {
    if (k.marksVersion === this.marksVer) return;
    this.marksVer = k.marksVersion;
    for (let mi = 0; mi < this.meshes.length; mi++) {
      const geo = this.meshes[mi].geometry, base = this.bases[mi];
      const P = geo.getAttribute('position') as THREE.BufferAttribute, N = geo.getAttribute('normal') as THREE.BufferAttribute;
      const C = geo.getAttribute('color') as THREE.BufferAttribute, SI = geo.getAttribute('skinIndex') as THREE.BufferAttribute;
      const pa = P.array as Float32Array, na = N.array as Float32Array, ca = C.array as Float32Array;
      pa.set(base.pos); na.set(base.nrm); ca.set(base.col);
      const metal = base.mat === 'plate' || base.mat === 'mail';
      const depthMul = base.mat === 'plate' ? 0.035 : base.mat === 'mail' ? 0.012 : 0.006;
      const nv = pa.length / 3;
      for (const m of k.marks) {
        const rp = REST_POS[m.bone];
        const cx = rp.x + m.p.x, cy = rp.y + m.p.y, cz = rp.z + m.p.z;
        const R = 0.045 + m.dent * 0.03 + m.blood * 0.05;
        const R2 = R * R;
        const D = m.dent * depthMul;
        for (let v = 0; v < nv; v++) {
          if (SI.getX(v) !== m.bone) continue;
          const i = v * 3;
          const dx = base.pos[i] - cx, dy = base.pos[i + 1] - cy, dz = base.pos[i + 2] - cz;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 > R2) continue;
          const f = 1 - d2 / R2, f2 = f * f;
          if (D > 0) {
            // afunda ao longo da normal da marca; normal inclina para o centro (borda da cova)
            pa[i] -= m.n.x * D * f2; pa[i + 1] -= m.n.y * D * f2; pa[i + 2] -= m.n.z * D * f2;
            const g = (4 * D * f) / R2;
            na[i] -= dx * g; na[i + 1] -= dy * g; na[i + 2] -= dz * g;
            const l = Math.hypot(na[i], na[i + 1], na[i + 2]) || 1;
            na[i] /= l; na[i + 1] /= l; na[i + 2] /= l;
          }
          // fenda escura: a cor é fixa (antes o material nem lia a cor do vértice)
          if (base.kind && base.kind[v] === 1) continue;
          // arranhão: aço vivo mais claro no centro
          if ((metal || (base.kind && base.kind[v] === 2)) && m.cut > 0) {
            const sc = 1 + m.cut * 0.6 * f2;
            ca[i] *= sc; ca[i + 1] *= sc; ca[i + 2] *= sc;
          }
          // sangue: escurece e avermelha
          if (m.blood > 0) {
            const b = Math.min(1, m.blood * (0.4 + 0.8 * f));
            ca[i] = ca[i] * (1 - b) + 0.22 * b; ca[i + 1] = ca[i + 1] * (1 - b) + 0.012 * b; ca[i + 2] = ca[i + 2] * (1 - b) + 0.01 * b;
          }
        }
      }
      P.needsUpdate = true; N.needsUpdate = true; C.needsUpdate = true;
    }
  }

  rebuildSword(k: Knight) {
    if (this.sword) {
      this.root.remove(this.sword);
      this.sword.traverse((o) => { if ((o as THREE.Mesh).geometry) (o as THREE.Mesh).geometry.dispose(); });
      this.sword = null;
    }
    this.swordInner = null;
    const w = k.eq.weapon;
    if (!w) return;
    const def = WEAPONS[w.type];
    this.bow?.dispose(); this.bow = null;
    this.xbow?.dispose(); this.xbow = null;
    this.staff?.dispose(); this.staff = null;
    let g: THREE.Group;
    if (def.head === 'bow') { this.bow = new BowObject(w.quality === 'fine'); g = new THREE.Group(); g.add(this.bow.group); }
    else if (def.head === 'crossbow') {
      // na mão a besta vai girada 180° em X em volta da empunhadura (mão por baixo da coronha; ver handSwordShape)
      this.xbow = new CrossbowObject(w.quality === 'fine'); g = new THREE.Group(); g.add(this.xbow.group);
      this.xbow.group.rotation.x = Math.PI; this.xbow.group.position.y = 2 * GRIP_LOCAL.y;
    }
    else if (def.head === 'staff') { this.staff = new StaffObject(w.quality === 'fine'); g = new THREE.Group(); g.add(this.staff.group); }
    // lâmina/haste: desenhada na malha do cavaleiro (osso da arma); o grupo fica só como referencial da mão
    else g = new THREE.Group();
    const outer = new THREE.Group();
    outer.add(g);
    this.swordInner = g;
    this.sword = outer;
    this.root.add(outer);
    this.grip = '';
    this.bladeLength = def.bladeLength;
  }

  bladeLength = 1;
  /** arco na mão (dobra e corda por quadro) */
  bow: BowObject | null = null;
  /** besta na mão (corda armada, virote) */
  xbow: CrossbowObject | null = null;
  /** cajado na mão (o cristal brilha com a essência) */
  staff: StaffObject | null = null;
  /** frasco de elixir na mão esquerda (só enquanto bebe; feito na primeira vez) */
  private flask: THREE.Group | null = null;
  /** Mostra o frasco na mão esquerda (bebendo o elixir) e o leva junto com a mão. */
  updateFlask(show: boolean) {
    if (!show) { if (this.flask) this.flask.visible = false; return; }
    if (!this.flask) {
      const mats = knightMaterials();
      const outer = new THREE.Group(), inner = new THREE.Group();
      for (const [m, g] of heldElixirGeometries()) { const mesh = new THREE.Mesh(g, mats[m]); castsShadow(mesh); inner.add(mesh); }
      inner.position.set(GRIP_LOCAL.x, GRIP_LOCAL.y, GRIP_LOCAL.z);
      outer.add(inner);
      this.root.add(outer);
      this.flask = outer;
    }
    const f = this.flask, hand = this.bones[B.HandL];
    f.visible = true;
    f.position.copy(hand.position);
    f.quaternion.copy(hand.quaternion);
  }
  /** escudo no braço esquerdo (segue a mão esquerda) */
  shield: ShieldObject | null = null;
  shieldKey = '';
  /** Troca o escudo se mudou e o põe na mão esquerda; com arma de duas mãos, arco ou o braço cortado, nas costas. */
  syncShield(k: Knight) {
    const sh = k.eq.shield, key = sh ? `${sh.uid}:${sh.type}:${sh.look}` : '';
    if (key !== this.shieldKey) {
      this.shieldKey = key;
      this.shield?.dispose(); this.shield = null;
      if (sh) { this.shield = new ShieldObject(sh.type, sh.look); this.root.add(this.shield.group); }
    }
    if (!this.shield || !sh) return;
    const g = this.shield.group;
    if (k.shieldOnArm()) {
      const hb = this.bones[B.HandL];
      g.position.copy(hb.position);
      g.quaternion.copy(hb.quaternion);
    } else {
      const cb = this.bones[B.Chest], m = backMount(sh.type);
      g.quaternion.copy(cb.quaternion).multiply(m.q);
      g.position.copy(m.p).applyQuaternion(cb.quaternion).add(cb.position);
    }
  }
  /** Mordschlag: a espada gira 180° na mão (segura pela lâmina, a 0,2 m da ponta). Igual à forma física. */
  setGrip(grip: string) {
    if (grip === this.grip || !this.swordInner) return;
    this.grip = grip;
    const g = this.swordInner;
    if (grip === 'mordschlag') {
      g.rotation.set(0, Math.PI, 0);
      g.position.set(0, 0, this.bladeLength - 0.13);
    } else { g.rotation.set(0, 0, 0); g.position.set(0, 0, 0); }
  }

  sync(k: Knight, alpha: number) {
    const a = k.prevBody, b = k.body;
    for (let i = 0; i < BONE_COUNT; i++) {
      const bone = this.bones[i];
      const pa = a.pos[i], pb = b.pos[i];
      bone.position.set(pa.x + (pb.x - pa.x) * alpha, pa.y + (pb.y - pa.y) * alpha, pa.z + (pb.z - pa.z) * alpha);
      _qa.set(a.rot[i].x, a.rot[i].y, a.rot[i].z, a.rot[i].w);
      _qb.set(b.rot[i].x, b.rot[i].y, b.rot[i].z, b.rot[i].w);
      bone.quaternion.copy(_qa.slerp(_qb, alpha));
    }
    this.finishPose();
  }

  /** Pose gravada (replay): BONE_COUNT × [px py pz qx qy qz qw]. */
  poseFrom(buf: Float32Array) {
    for (let i = 0; i < BONE_COUNT; i++) {
      const o = i * 7, bone = this.bones[i];
      bone.position.set(buf[o], buf[o + 1], buf[o + 2]);
      bone.quaternion.set(buf[o + 3], buf[o + 4], buf[o + 5], buf[o + 6]);
    }
    this.finishPose();
  }

  /** Copia a pose desenhada (replay). */
  poseTo(buf: Float32Array) {
    for (let i = 0; i < BONE_COUNT; i++) {
      const o = i * 7, p = this.bones[i].position, q = this.bones[i].quaternion;
      buf[o] = p.x; buf[o + 1] = p.y; buf[o + 2] = p.z; buf[o + 3] = q.x; buf[o + 4] = q.y; buf[o + 5] = q.z; buf[o + 6] = q.w;
    }
  }

  /** Cotos e espada seguem os ossos. */
  private finishPose() {
    this.sphere.center.copy(this.bones[B.Pelvis].position);
    for (const st of this.stumps) {
      const par = this.bones[BONES[st.bone].parent], ch = this.bones[st.bone];
      const off = BONES[st.bone].offset;
      _dir.set(off.x, off.y, off.z).applyQuaternion(par.quaternion);
      st.onBody.position.copy(par.position).add(_dir);
      st.onBody.quaternion.copy(par.quaternion).multiply(st.axis);
      st.onPiece.position.copy(ch.position);
      st.onPiece.quaternion.copy(_qs.copy(ch.quaternion).multiply(st.axisInv));
    }
    if (this.sword) {
      this.sword.position.copy(this.bones[this.swordBone].position);
      this.sword.quaternion.copy(this.bones[this.swordBone].quaternion);
      const inner = this.swordInner;
      if (this.blade && inner) {
        // osso da arma = mão ∘ pegada (mesma conta do grupo da espada)
        this.weaponBone.position.copy(inner.position).applyQuaternion(this.sword.quaternion).add(this.sword.position);
        this.weaponBone.quaternion.copy(this.sword.quaternion).multiply(inner.quaternion);
      }
    }
  }

  dispose() {
    for (const m of this.meshes) m.geometry.dispose();
    this.proxy?.geometry.dispose();
    this.disposeBody();
    // arma na mão: malhas próprias (e o material do cristal do cajado), que a troca de partida deixava para trás
    this.sword?.traverse((o) => { if ((o as THREE.Mesh).geometry) (o as THREE.Mesh).geometry.dispose(); });
    this.bow?.dispose(); this.xbow?.dispose(); this.staff?.dispose(); this.shield?.dispose();
    this.bow = this.xbow = null; this.staff = null; this.shield = null; this.sword = this.swordInner = null;
    this.flask?.traverse((o) => { if ((o as THREE.Mesh).geometry) (o as THREE.Mesh).geometry.dispose(); });
    this.flask = null;
    this.root.removeFromParent();
  }
}

export class KnightsView {
  readonly group = new THREE.Group();
  private readonly views = new Map<number, KnightVisual>();
  /** rastro da lâmina nos cortes */
  private readonly trails: Trails;
  /** replay da morte: as poses vêm do buffer, então o rastro da lâmina (pose ao vivo) não é desenhado */
  noTrails = false;
  constructor(scene: THREE.Scene) { scene.add(this.group); this.trails = new Trails(scene); }

  sync(sim: Sim, alpha: number) {
    const now = performance.now() / 1000;
    for (const k of sim.knights) {
      let v = this.views.get(k.id);
      if (!v) { v = new KnightVisual(this.group); this.views.set(k.id, v); }
      // mão decepada leva a espada junto: mantém a malha presa ao osso da mão
      const sk = k.severed[B.HandR] ? v.swordKey : k.eq.weapon ? `${k.eq.weapon.uid}` : '';
      let bladeChanged = false;
      if (sk !== v.swordKey) {
        v.swordKey = sk; v.rebuildSword(k);
        const blade = isBlade(k.eq.weapon) ? k.eq.weapon : null;
        if (blade !== v.blade) { v.blade = blade; bladeChanged = true; }
      }
      // armadura mudou: remonta o corpo; só a arma: copia o corpo guardado com a lâmina nova
      if (armorChanged(v, k)) v.rebuild(k);
      else if (bladeChanged) v.remesh();
      if (!k.severed[B.HandR]) v.setGrip(k.combat.grip);
      v.applyMarks(k);
      v.swordBone = v.bow && !k.severed[B.HandL] && !k.severed[B.ForearmL] ? B.HandL : B.HandR;
      v.sync(k, alpha);
      v.updateFlask(k.combat.act === 'drink' && !k.dead && !k.severed[B.HandL] && !k.severed[B.ForearmL]);
      v.syncShield(k);
      if (v.bow) {
        const c = k.combat;
        v.bow.update(c.draw, Math.max(0, 1 - c.shotT / 0.35) * c.shotPower, c.act === 'draw' && c.phase === 'wind' && k.eq.arrows > 0 && !k.severed[B.HandL]);
      } else if (v.xbow) {
        const c = k.combat, w = k.eq.weapon;
        const loaded = !!w?.loaded;
        // recarregando: a corda vem do arco até a noz junto com a manivela; o virote entra no fim
        const span = c.act === 'reload' ? smoothstep(0.12, 0.85, c.t / Math.max(1e-3, c.dur)) : loaded ? 1 : 0;
        v.xbow.update(span, loaded || (c.act === 'reload' && c.t / Math.max(1e-3, c.dur) > 0.88), Math.max(0, 1 - c.shotT / 0.3) * (loaded ? 0 : 1));
      } else if (v.staff) {
        const c = k.combat;
        const casting = (c.act === 'draw' && c.phase === 'wind') ? c.draw : c.act === 'wave' ? (c.phase === 'wind' ? c.t / Math.max(1e-3, c.dur) : 1 - c.t / Math.max(1e-3, c.dur)) : 0;
        v.staff.update(k.dead ? 0 : k.eq.essence / SPELL.max, k.dead ? 0 : casting, now);
      }
      if (v.swordInner && !v.bow && !v.xbow) {
        const c = k.combat;
        const on = (c.act === 'cut' || c.act === 'mord') && c.phase === 'strike' && !k.dead && !k.severed[B.HandR] && !this.noTrails;
        if (on) v.swordInner.updateWorldMatrix(true, false);
        this.trails.sample(k.id, v.swordInner, v.bladeLength * 0.3, v.bladeLength, on, now);
      }
    }
    this.trails.update(now);
    this.warmup();
  }

  /** Pré-aquece: um triângulo invisível de cada material (com e sem esqueleto, arco, coto) desenhado nos primeiros
   *  quadros, para os shaders compilarem no carregamento e não na primeira troca de armadura ou arma. */
  private warm: { group: THREE.Group; frames: number; geos: THREE.BufferGeometry[]; bow: BowObject; xbow: CrossbowObject; staff: StaffObject; shields: ShieldObject[] } | null = null;
  private warmed = false;
  private warmup() {
    if (this.warmed) {
      if (this.warm && --this.warm.frames <= 0) {
        this.group.remove(this.warm.group);
        for (const g of this.warm.geos) g.dispose();
        this.warm.bow.dispose(); this.warm.xbow.dispose(); this.warm.staff.dispose(); for (const s of this.warm.shields) s.dispose();
        this.warm = null;
      }
      return;
    }
    const first = this.views.values().next().value as KnightVisual | undefined;
    if (!first) return;
    this.warmed = true;
    const group = new THREE.Group(), geos: THREE.BufferGeometry[] = [];
    const p = first.bones[B.Pelvis].position;
    const tri = (skin: boolean) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute([p.x, p.y, p.z, p.x, p.y, p.z, p.x, p.y, p.z], 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1], 2));
      g.setAttribute('color', new THREE.Float32BufferAttribute([1, 1, 1, 1, 1, 1, 1, 1, 1], 3));
      g.setAttribute('trim', new THREE.Float32BufferAttribute([1, 0, 1, 0, 1, 0], 2));
      if (skin) {
        g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Array(12).fill(0), 4));
        g.setAttribute('skinWeight', new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4));
      }
      g.setIndex(new THREE.Uint16BufferAttribute([0, 1, 2], 1));
      geos.push(g);
      return g;
    };
    const mats = knightMaterials();
    for (const id of [...MAT_IDS, 'trim' as const]) {
      const mat = id === 'trim' ? trimMaterial() : mats[id];
      const sm = new THREE.SkinnedMesh(tri(true), mat);
      sm.bind(first.skeleton, new THREE.Matrix4());
      sm.receiveShadow = true;
      const m = new THREE.Mesh(tri(false), mat);
      castsShadow(m);
      for (const o of [sm, m]) { o.frustumCulled = false; group.add(o); }
    }
    const sp = stumpParts();
    for (const mat of [sp.fleshMat, sp.boneMat]) { const m = new THREE.Mesh(tri(false), mat); m.frustumCulled = false; group.add(m); }
    const bow = new BowObject(false);
    bow.group.position.copy(p);
    bow.group.scale.setScalar(1e-4);
    bow.group.traverse((o) => { o.frustumCulled = false; });
    group.add(bow.group);
    const xbow = new CrossbowObject(true);
    xbow.group.position.copy(p);
    xbow.group.scale.setScalar(1e-4);
    xbow.group.traverse((o) => { o.frustumCulled = false; });
    group.add(xbow.group);
    const staff = new StaffObject(true);
    staff.group.position.copy(p);
    staff.group.scale.setScalar(1e-4);
    staff.group.traverse((o) => { o.frustumCulled = false; });
    group.add(staff.group);
    // os escudos (cada tipo e aparência): sem eles o primeiro escudo que aparecia compilava no meio da partida
    const shields: ShieldObject[] = [];
    for (const type of Object.keys(SHIELD_LOOKS) as ShieldTypeId[]) for (let look = 0; look < SHIELD_LOOKS[type].length; look++) {
      const sh = new ShieldObject(type, look);
      sh.group.position.copy(p);
      sh.group.scale.setScalar(1e-4);
      sh.group.traverse((o) => { o.frustumCulled = false; });
      group.add(sh.group);
      shields.push(sh);
    }
    this.group.add(group);
    this.warm = { group, frames: 3, geos, bow, xbow, staff, shields };
  }

  /** Replay: copia a pose desenhada do cavaleiro `id` (false se ele não tem visual). */
  capture(id: number, out: Float32Array): boolean {
    const v = this.views.get(id);
    if (!v) return false;
    v.poseTo(out);
    return true;
  }

  /** Replay: desenha o cavaleiro `id` numa pose gravada. */
  pose(id: number, buf: Float32Array) { this.views.get(id)?.poseFrom(buf); }

  /** Posição interpolada de um osso (para câmera e efeitos). */
  bonePos(id: number, bone: number): THREE.Vector3 | null {
    return this.views.get(id)?.bones[bone].position ?? null;
  }

  dispose() { if (this.warm) { for (const g of this.warm.geos) g.dispose(); this.warm.bow.dispose(); this.warm.xbow.dispose(); this.warm.staff.dispose(); for (const s of this.warm.shields) s.dispose(); this.warm = null; } for (const v of this.views.values()) v.dispose(); this.views.clear(); this.group.removeFromParent(); this.trails.dispose(); }
}

/** A armadura mudou desde a última malha? Compara os uids das peças e a versão do equipamento (sem montar string por quadro). */
function armorChanged(v: KnightVisual, k: Knight): boolean {
  const ids = v.armorIds, armor = k.eq.armor;
  let i = 0, changed = v.armorVer !== k.gearVersion;
  for (const slot in armor) {
    const a = armor[slot as keyof typeof armor], id = a ? a.uid : -1;
    if (ids[i] !== id) { ids[i] = id; changed = true; }
    i++;
  }
  v.armorVer = k.gearVersion;
  return changed;
}
