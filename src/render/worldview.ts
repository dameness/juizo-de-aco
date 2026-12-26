// Malhas do mapa estático (a partir do WorldDef) e dos objetos soltos da sim.
import * as THREE from 'three/webgpu';
import { cameraViewMatrix, float, mix, normalLocal, normalWorldGeometry, positionLocal, positionWorld, sin, smoothstep, texture, time, uv, vec2, vec3, vec4 } from 'three/tsl';
import type { StaticBox, SurfaceMat, WorldDef } from '../sim/world/types.ts';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Sim } from '../sim/sim.ts';
import { matSet, surfaceMaterial, tex, wetness, worldBoxGeometry } from './materials.ts';
import { flatGroundMaterial } from './terrain.ts';
import { LiteMaterial, flicker } from './light.ts';
import { castsShadow, mirrored } from './layers.ts';
import { buildSwordObject } from './knight/view.ts';

/** lod: 0 = sempre (até a distância de desenho), 1 = só de perto, 2 = a meia distância, 3 = só de longe (versões grossas) */
type Bucket = { mat: SurfaceMat; tint: number; scale: number; shadow: boolean; lod: number; cell: string; geos: THREE.BufferGeometry[] };
const _m4 = new THREE.Matrix4(), _q4 = new THREE.Quaternion(), _p4 = new THREE.Vector3(), _s4 = new THREE.Vector3(1, 1, 1);
const CELL = 128;
/** Células menores para o que troca de versão com a distância (cercas). */
const LOD_CELL = 32;
/** Até onde a versão fina (traves de cerca) aparece; depois entra a grossa (uma tábua contínua, sem tracejado) e,
 *  bem longe, a cerca inteira como uma faixa só (a tábua também ficava menor que um pixel e voltava o tracejado). */
const NEAR_DIST = 45, MID_DIST = 110;
/** Construções são caixas juntadas (baratas): nunca somem antes disto, nem no Mínimo (antes a igreja sumia e só a
 *  ponta da torre ficava boiando no céu; as casas sumiam e o fogo delas ficava). */
const STRUCT_MIN_DIST = 280;
const _qa = new THREE.Quaternion(), _qb = new THREE.Quaternion();
/** célula de cada malha juntada (para juntar as esferas por célula) */
const g4cell = new WeakMap<THREE.Object3D, string>();

/** Trecho de uma malha juntada: caixa e triângulos (não indexada) de uma das peças de origem. */
interface RayPart { box: THREE.Box3; first: number; count: number }
const _ray = new THREE.Ray(), _hitBox = new THREE.Vector3(), _pa = new THREE.Vector3(), _pb = new THREE.Vector3(), _pc = new THREE.Vector3();
const _pt = new THREE.Vector3(), _sph = new THREE.Sphere();
/**
 * Raycast de uma malha juntada (no referencial do mundo) que só testa os triângulos das peças cuja caixa o raio
 * alcança até `far`. Acha os mesmos acertos que o Mesh.raycast padrão (mesmo teste de triângulo e de lado); se a
 * malha sair do lugar, volta ao padrão.
 */
function partRaycast(mesh: THREE.Mesh, parts: RayPart[]): THREE.Mesh['raycast'] {
  return (raycaster, intersects) => {
    if (!isIdentity(mesh.matrixWorld)) { THREE.Mesh.prototype.raycast.call(mesh, raycaster, intersects); return; }
    const geo = mesh.geometry, mat = mesh.material as THREE.Material;
    if (mat === undefined) return;
    _sph.copy(geo.boundingSphere!);
    const ray = raycaster.ray;
    _ray.copy(ray).recast(raycaster.near); // igual ao Mesh.raycast: esfera testada a partir do `near`
    if (!_sph.containsPoint(_ray.origin)) {
      if (_ray.intersectSphere(_sph, _hitBox) === null) return;
      if (_ray.origin.distanceToSquared(_hitBox) > (raycaster.far - raycaster.near) ** 2) return;
    }
    _ray.copy(ray);
    const pos = geo.getAttribute('position');
    const back = mat.side === THREE.BackSide, cull = mat.side === THREE.FrontSide;
    for (const p of parts) {
      const at = _ray.intersectBox(p.box, _hitBox);
      if (at === null || _ray.origin.distanceTo(at) > raycaster.far) continue;
      for (let t = p.first, end = p.first + p.count; t < end; t++) {
        _pa.fromBufferAttribute(pos, t * 3); _pb.fromBufferAttribute(pos, t * 3 + 1); _pc.fromBufferAttribute(pos, t * 3 + 2);
        const hit = back ? _ray.intersectTriangle(_pc, _pb, _pa, true, _pt) : _ray.intersectTriangle(_pa, _pb, _pc, cull, _pt);
        if (hit === null) continue;
        const distance = ray.origin.distanceTo(_pt);
        if (distance < raycaster.near || distance > raycaster.far) continue;
        intersects.push({ distance, point: _pt.clone(), object: mesh, faceIndex: t });
      }
    }
  };
}
/** Anteparo invisível, só para o raio da câmera: entre as barras da grade ele passava e a câmera ficava atrás delas. */
function rayPane(s: StaticBox): THREE.Object3D {
  const box = new THREE.Box3(new THREE.Vector3(s.pos.x - s.half.x, s.pos.y - s.half.y, s.pos.z - s.half.z), new THREE.Vector3(s.pos.x + s.half.x, s.pos.y + s.half.y + 0.85, s.pos.z + s.half.z));
  const pane = new THREE.Object3D();
  pane.raycast = (rc, hits) => {
    const p = rc.ray.intersectBox(box, new THREE.Vector3());
    if (!p) return;
    const distance = rc.ray.origin.distanceTo(p);
    if (distance >= rc.near && distance <= rc.far) hits.push({ distance, point: p, object: pane });
  };
  return pane;
}
function isIdentity(m: THREE.Matrix4) {
  const e = m.elements;
  return e[0] === 1 && e[5] === 1 && e[10] === 1 && e[15] === 1 && e[1] === 0 && e[2] === 0 && e[3] === 0 && e[4] === 0
    && e[6] === 0 && e[7] === 0 && e[8] === 0 && e[9] === 0 && e[11] === 0 && e[12] === 0 && e[13] === 0 && e[14] === 0;
}

/** Tons por uso (multiplicam a textura). */
// crate: barris, caixas e carroças de saque ficam à vista de perto e eram quase pretos (0x4e3e33 sobre a madeira escura
// e o fim de tarde do BR); de propósito mais claros que o enxaimel das casas
const TINT = { fenceFar: 0x8a7a68, timber: 0x4e3e33, crate: 0xf0dcc0, crateIron: 0x8a847c, charred: 0x1d1a18, burnt: 0x6a625a, roof: 0x5c4c40, iron: 0x2a2724, rope: 0x6a5a40 };

export class WorldView {
  readonly group = new THREE.Group();
  private propMeshes = new Map<number, THREE.Object3D>();
  private buckets = new Map<string, Bucket>();
  /** cada malha juntada; as de lod 0 da mesma célula de 128 m aparecem e somem juntas (esfera da célula inteira) */
  private cells: { mesh: THREE.Object3D; center: THREE.Vector3; radius: number; lod: number }[] = [];
  /** altura do chão (terreno) para detalhes apoiados */
  private ground: (x: number, z: number) => number = () => 0;
  drawDistance = 1e9;
  constructor(scene: THREE.Scene) { scene.add(this.group); }

  dispose() {
    this.group.traverse((o) => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).geometry.dispose(); });
    this.group.removeFromParent();
    this.propMeshes.clear();
  }

  build(world: WorldDef, ground?: (x: number, z: number) => number) {
    if (ground) this.ground = ground;
    const burnt = world.statics.filter((s) => s.tag === 'charred');
    for (const s of world.statics) {
      if (s.tag === 'brazier') { this.group.add(brazier(s)); continue; }
      if (s.tag === 'ground') {
        // chão de terra: o desenho vai muito além da borda do mapa e some na névoa (senão acabava numa linha dura)
        const paved = s.mat === 'cobble' || s.mat === 'stone', far = paved ? 0 : 500;
        const mesh = new THREE.Mesh(worldBoxGeometry(s.half.x + far, s.half.y, s.half.z + far), paved ? surfaceMaterial(s.mat, { scale: 3, mirror: s.mat === 'cobble' }) : flatGroundMaterial());
        mesh.position.set(s.pos.x, s.pos.y, s.pos.z);
        mesh.receiveShadow = true;
        this.group.add(mesh);
        continue;
      }
      this.shape(s, burnt);
    }
    this.decorate(world);
    this.flush();
    for (const s of world.statics) if (s.tag === 'portcullis') this.group.add(rayPane(s));
  }

  /**
   * Peças soltas paradas (braseiros, chão, janelas, suportes de tocha, estandartes, porta) juntadas por material e
   * célula: eram um draw call cada (~35 por quadro no pátio do duelo). Mesmo material, mesma geometria no mundo,
   * mesma sombra; o raio da câmera testa só as peças cuja caixa ele cruza.
   */
  private mergeLoose() {
    const cellMeshes = new Set(this.cells.map((c) => c.mesh));
    const loose = this.group.children.filter((o) => !cellMeshes.has(o) && !(o as THREE.InstancedMesh).isInstancedMesh);
    const groups = new Map<string, { mat: THREE.Material; cast: boolean; recv: boolean; layers: number; cell: string; geos: THREE.BufferGeometry[] }>();
    const drop: THREE.Object3D[] = [];
    for (const root of loose) {
      root.updateMatrixWorld(true);
      // só malhas simples e grupos (luz, linha, instâncias ou malha com vários materiais ficam como estão)
      let ok = true;
      root.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh ? Array.isArray(m.material) || (m as any).isInstancedMesh || (m as any).isSkinnedMesh : !(o as any).isGroup && o.type !== 'Object3D') ok = false;
      });
      if (!ok) continue;
      root.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        let g = m.geometry.clone().applyMatrix4(m.matrixWorld);
        if (g.index) { const n = g.toNonIndexed(); g.dispose(); g = n; }
        for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
        // todas com os mesmos atributos (senão a junção falha)
        if (!g.getAttribute('normal')) g.computeVertexNormals();
        if (!g.getAttribute('uv')) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.getAttribute('position').count * 2), 2));
        g.morphAttributes = {};
        g.clearGroups();
        g.computeBoundingBox();
        const c = g.boundingBox!.getCenter(_p4);
        const cell = `0|${Math.floor(c.x / CELL)}|${Math.floor(c.z / CELL)}`;
        const mat = m.material as THREE.Material;
        const key = `${mat.uuid}|${m.castShadow}|${m.receiveShadow}|${m.layers.mask}|${cell}`;
        let e = groups.get(key);
        if (!e) groups.set(key, e = { mat, cast: m.castShadow, recv: m.receiveShadow, layers: m.layers.mask, cell, geos: [] });
        e.geos.push(g);
      });
      drop.push(root);
    }
    for (const e of groups.values()) {
      const merged = mergeGeometries(e.geos, false);
      if (!merged) {
        // não juntou (atributos diferentes): cada peça fica sozinha, já no referencial do mundo
        for (const g of e.geos) { const m = new THREE.Mesh(g, e.mat); m.castShadow = e.cast; m.receiveShadow = e.recv; m.layers.mask = e.layers; m.matrixAutoUpdate = false; this.group.add(m); }
        continue;
      }
      merged.computeBoundingSphere();
      const mesh = new THREE.Mesh(merged, e.mat);
      const parts: RayPart[] = [];
      let first = 0;
      for (const g of e.geos) {
        const n = g.getAttribute('position').count / 3;
        parts.push({ box: g.boundingBox!.clone(), first, count: n });
        first += n;
        g.dispose();
      }
      mesh.raycast = partRaycast(mesh, parts);
      mesh.castShadow = e.cast; mesh.receiveShadow = e.recv; mesh.layers.mask = e.layers;
      mesh.matrixAutoUpdate = false;
      this.group.add(mesh);
      const bs = merged.boundingSphere!;
      this.cells.push({ mesh, center: bs.center.clone(), radius: bs.radius, lod: 0 });
      g4cell.set(mesh, e.cell);
    }
    for (const r of drop) {
      r.removeFromParent();
      r.traverse((o) => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).geometry.dispose(); });
    }
  }

  /** Caixa (meia-extensão) num referencial local da estática: centro local (lx,ly,lz), giro extra opcional. */
  private box(s: StaticBox, mat: SurfaceMat, tint: number, lx: number, ly: number, lz: number, hx: number, hy: number, hz: number, extra?: THREE.Quaternion, shadow = true, lod = 0) {
    const g = worldBoxGeometry(hx, hy, hz);
    this.place(g, s, lx, ly, lz, extra);
    this.add(g, mat, tint, shadow, s.pos.x + lx, s.pos.z + lz, lod);
  }
  private place(g: THREE.BufferGeometry, s: StaticBox, lx: number, ly: number, lz: number, extra?: THREE.Quaternion) {
    _q4.set(s.rot.x, s.rot.y, s.rot.z, s.rot.w);
    _p4.set(lx, ly, lz).applyQuaternion(_q4).add(new THREE.Vector3(s.pos.x, s.pos.y, s.pos.z));
    if (extra) _q4.multiply(extra);
    g.applyMatrix4(_m4.compose(_p4, _q4, _s4));
  }
  private add(g: THREE.BufferGeometry, mat: SurfaceMat, tint: number, shadow: boolean, x: number, z: number, lod = 0) {
    const cs = lod ? LOD_CELL : CELL;
    const cell = `${lod}|${Math.floor(x / cs)}|${Math.floor(z / cs)}`;
    const key = `${mat}|${tint}|${shadow}|${cell}`;
    let b = this.buckets.get(key);
    if (!b) { b = { mat, tint, scale: 2, shadow, lod, cell, geos: [] }; this.buckets.set(key, b); }
    if (g.index) g = g.toNonIndexed();
    g.deleteAttribute('uv1' as any);
    b.geos.push(g);
  }

  /** Forma por tag. */
  private shape(s: StaticBox, burnt: StaticBox[]) {
    const { x: hx, y: hy, z: hz } = s.half;
    const top = hy;
    const W = 0xffffff;
    switch (s.tag) {
      // baús e armeiros: desenhados pelo LootView (tampa abre, armas aparecem)
      case 'lootbox': return;
      case 'log': {
        const alongX = hx >= hz, L = alongX ? hx : hz;
        const g = new THREE.CylinderGeometry(hy, hy * 1.1, L * 2, 8, 1);
        this.place(g, s, 0, 0, 0, new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(alongX ? 0 : 1, 0, alongX ? 1 : 0), Math.PI / 2));
        this.add(g, 'wood', TINT.timber, true, s.pos.x, s.pos.z);
        return;
      }
      case 'fence': {
        const alongX = hx >= hz, L = alongX ? hx : hz;
        for (const e of [-1, 1]) this.box(s, 'wood', TINT.timber, alongX ? e * (L - 0.06) : 0, 0, alongX ? 0 : e * (L - 0.06), 0.06, hy, 0.06);
        // de perto, duas traves finas; de longe, uma tábua só cobrindo as duas (as traves de 10 cm viravam tracejado
        // preto e branco a 100 m: menores que um pixel)
        for (const y of [top - 0.15, top - 0.55]) this.box(s, 'wood', 0xffffff, 0, y, 0, alongX ? L : 0.03, 0.05, alongX ? 0.03 : L, undefined, true, 1);
        this.box(s, 'wood', TINT.fenceFar, 0, top - 0.35, 0, alongX ? L : 0.03, 0.25, alongX ? 0.03 : L, undefined, false, 2);
        this.box(s, 'wood', TINT.fenceFar, 0, -0.05, 0, alongX ? L : 0.04, hy - 0.05, alongX ? 0.04 : L, undefined, false, 3);
        return;
      }
      case 'barrel': {
        const g = new THREE.CylinderGeometry(hx * 0.92, hx * 0.92, hy * 2, 10, 1);
        this.place(g, s, 0, 0, 0);
        this.add(g, 'wood', TINT.crate, true, s.pos.x, s.pos.z);
        for (const y of [top - 0.15, top - 0.75]) {
          const r = new THREE.CylinderGeometry(hx * 0.95, hx * 0.95, 0.05, 10, 1, true);
          this.place(r, s, 0, y, 0);
          this.add(r, 'metal', TINT.crateIron, false, s.pos.x, s.pos.z);
        }
        return;
      }
      case 'cart': {
        const alongX = hx >= hz, L = alongX ? hx : hz, Wd = alongX ? hz : hx;
        this.box(s, 'wood', TINT.crate, 0, top - 0.32, 0, alongX ? L : Wd, 0.05, alongX ? Wd : L);
        for (const e of [-1, 1]) this.box(s, 'wood', TINT.crate, alongX ? 0 : e * Wd, top - 0.12, alongX ? e * Wd : 0, alongX ? L : 0.04, 0.17, alongX ? 0.04 : L);
        const rot = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(alongX ? 0 : 1, 0, alongX ? 1 : 0), Math.PI / 2);
        for (const a of [-0.55, 0.55]) for (const e of [-1, 1]) {
          const w = new THREE.CylinderGeometry(0.45, 0.45, 0.08, 12, 1);
          const lx = alongX ? a * L : e * (Wd + 0.06), lz = alongX ? e * (Wd + 0.06) : a * L;
          this.place(w, s, lx, top - 0.65, lz, rot);
          this.add(w, 'wood', TINT.crate, true, s.pos.x, s.pos.z);
        }
        // varais
        this.box(s, 'wood', TINT.crate, alongX ? L + 0.8 : 0, top - 0.6, alongX ? 0 : L + 0.8, alongX ? 0.8 : 0.04, 0.03, alongX ? 0.04 : 0.8,
          new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(alongX ? 0 : 1, 0, alongX ? 1 : 0), alongX ? -0.25 : 0.25));
        return;
      }
      case 'house': {
        // parede de taipa com enxaimel; casa queimada fica com fuligem
        const sx = s.pos.x, sz = s.pos.z;
        const isBurnt = burnt.some((b) => Math.hypot(b.pos.x - sx, b.pos.z - sz) < 8);
        this.box(s, 'plaster', isBurnt ? TINT.burnt : W, 0, 0, 0, hx, hy, hz);
        const alongX = hx >= hz, L = alongX ? hx : hz, T = alongX ? hz : hx;
        const n = Math.max(1, Math.round(L / 0.8));
        const timber = isBurnt ? TINT.charred : TINT.timber;
        for (const side of [-1, 1]) {
          const off = side * (T + 0.03);
          for (let i = 0; i <= n; i++) {
            const a = -L + (i / n) * 2 * L;
            this.box(s, 'wood', timber, alongX ? a : off, 0.3, alongX ? off : a, 0.07, hy - 0.3, 0.07, undefined, false);
          }
          for (const y of [top - 0.08, 0.3 + (top - 0.3) * 0.15]) this.box(s, 'wood', timber, alongX ? 0 : off, y, alongX ? off : 0, alongX ? L : 0.07, 0.08, alongX ? 0.07 : L, undefined, false);
        }
        return;
      }
      case 'roof': {
        // duas águas com a cumeeira no eixo longo da casa; tábuas escuras e caibros por baixo
        const alongX = hx >= hz, L = alongX ? hx : hz, Wd = alongX ? hz : hx;
        const pitch = 0.62, rise = Math.tan(pitch) * Wd;
        const axis = new THREE.Vector3(alongX ? 1 : 0, 0, alongX ? 0 : 1);
        for (const e of [-1, 1]) {
          const q = new THREE.Quaternion().setFromAxisAngle(axis, alongX ? e * pitch : -e * pitch);
          const off = Wd * 0.5;
          this.box(s, 'wood', TINT.roof, alongX ? 0 : e * off, rise * 0.5 + 0.08, alongX ? e * off : 0, alongX ? L : Wd / Math.cos(pitch) * 0.5 + 0.12, 0.07, alongX ? Wd / Math.cos(pitch) * 0.5 + 0.12 : L, q);
        }
        this.box(s, 'wood', TINT.timber, 0, rise + 0.12, 0, alongX ? L + 0.1 : 0.1, 0.1, alongX ? 0.1 : L + 0.1);
        // empenas (triângulo de taipa nas pontas)
        for (const e of [-1, 1]) {
          const tri = new THREE.BufferGeometry();
          const a = Wd - 0.3, P = (lx: number, ly: number) => (alongX ? [e * (L - 0.35), ly, lx] : [lx, ly, e * (L - 0.35)]);
          tri.setAttribute('position', new THREE.Float32BufferAttribute([...P(-a, 0), ...P(a, 0), ...P(0, rise - 0.05), ...P(a, 0), ...P(-a, 0), ...P(0, rise - 0.05)], 3));
          tri.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 2 * a, 0, a, rise, 0, 0, 2 * a, 0, a, rise], 2));
          tri.computeVertexNormals();
          this.place(tri, s, 0, 0, 0);
          this.add(tri, 'plaster', 0xffffff, true, s.pos.x, s.pos.z);
        }
        return;
      }
      case 'charred': {
        // telhado que ardeu: caibros pretos, metade caída para dentro, cumeeira partida
        const alongX = hx >= hz, L = alongX ? hx : hz, Wd = alongX ? hz : hx;
        const n = Math.max(3, Math.round(L / 0.9));
        for (let i = 0; i <= n; i++) {
          const a = -L + 0.3 + (i / n) * (2 * L - 0.6);
          const fallen = (i * 7) % 3 === 0;
          for (const e of [-1, 1]) {
            if (fallen && e > 0) continue;
            const ang = fallen ? 1.1 : 0.62;
            const axis = new THREE.Vector3(alongX ? 1 : 0, 0, alongX ? 0 : 1);
            const q = new THREE.Quaternion().setFromAxisAngle(axis, (alongX ? e : -e) * ang);
            const len = Wd / Math.cos(0.62) * 0.5;
            const off = Wd * 0.5, y = Math.tan(0.62) * Wd * 0.5 - (fallen ? 0.9 : 0);
            this.box(s, 'wood', TINT.charred, alongX ? a : e * off, y, alongX ? e * off : a, alongX ? 0.07 : len, 0.07, alongX ? len : 0.07, q);
          }
        }
        this.box(s, 'wood', TINT.charred, alongX ? -L * 0.45 : 0, Math.tan(0.62) * Wd, alongX ? 0 : -L * 0.45, alongX ? L * 0.55 : 0.09, 0.09, alongX ? 0.09 : L * 0.55);
        // viga caída atravessada no chão da casa
        const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.15, 0.6, 0.3));
        this.box(s, 'wood', TINT.charred, 0.3, -hy - 2.2, 0.2, 0.1, 0.1, L * 0.8, q);
        return;
      }
      case 'gallows': {
        this.box(s, 'wood', TINT.timber, 0, 0, 0, hx, hy, hz);
        if (hx > 1) {
          // corda com laço no meio da trave
          const rope = new THREE.CylinderGeometry(0.018, 0.018, 1.1, 5);
          this.place(rope, s, 0.3, -0.6, 0);
          this.add(rope, 'wood', TINT.rope, true, s.pos.x, s.pos.z);
          const loop = new THREE.TorusGeometry(0.13, 0.02, 5, 10);
          this.place(loop, s, 0.3, -1.25, 0);
          this.add(loop, 'wood', TINT.rope, true, s.pos.x, s.pos.z);
        }
        return;
      }
      case 'belfry': {
        this.box(s, 'stone', W, 0, 0, 0, hx, hy, hz);
        const spire = new THREE.ConeGeometry(Math.max(hx, hz) * 1.45, 5.5, 4, 1);
        this.place(spire, s, 0, top + 2.75, 0, new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 4));
        this.add(spire, 'wood', TINT.charred, true, s.pos.x, s.pos.z);
        return;
      }
      case 'crate':
        this.box(s, 'wood', TINT.crate, 0, 0, 0, hx, hy, hz);
        return;
      case 'well': {
        // poço: anel de pedra com borda saliente, tampa de tábuas (dá para subir nele: a sim é uma caixa cheia) e um balde
        const R = Math.min(hx, hz);
        const prof: [number, number][] = [[R, -hy], [R * 0.93, hy - 0.15], [R * 1.06, hy - 0.13], [R * 1.04, hy], [R * 0.68, hy]];
        for (let i = 0; i + 1 < prof.length; i++) {
          const a = prof[i], b = prof[i + 1], g = new THREE.LatheGeometry([new THREE.Vector2(...a), new THREE.Vector2(...b)], 16);
          const uv = g.getAttribute('uv'), len = Math.hypot(b[0] - a[0], b[1] - a[1]);
          for (let k = 0; k < uv.count; k++) uv.setXY(k, uv.getX(k) * 2 * Math.PI * R, uv.getY(k) * len);
          this.place(g, s, 0, 0, 0);
          this.add(g, 'stone', W, true, s.pos.x, s.pos.z);
        }
        const lid = new THREE.CylinderGeometry(R * 0.76, R * 0.76, 0.05, 16, 1), luv = lid.getAttribute('uv');
        for (let k = 0; k < luv.count; k++) luv.setXY(k, luv.getX(k) * R * 1.52, luv.getY(k) * R * 1.52); // tábuas em escala
        this.place(lid, s, 0, hy + 0.005, 0);
        this.add(lid, 'wood', TINT.crate, true, s.pos.x, s.pos.z);
        for (const e of [-1, 1]) this.box(s, 'wood', TINT.crate, 0, hy + 0.035, e * R * 0.36, R * 0.62, 0.015, 0.05);
        const pail = new THREE.CylinderGeometry(0.14, 0.11, 0.25, 10, 1);
        this.place(pail, s, R * 0.62, hy + 0.125, -R * 0.6);
        this.add(pail, 'wood', TINT.crate, true, s.pos.x, s.pos.z);
        return;
      }
      case 'portcullis': {
        // grade de ferro descida no portão (a caixa da sim é inteiriça e desenhada crua era uma chapa clara): barras em pé com
        // ponta, que somem no arco, e travessas por trás
        const up = hy + 0.85, n = Math.round((hx * 2) / 0.32), r = 0.032;
        for (let i = 0; i <= n; i++) {
          const x = -hx + 0.05 + (i / n) * (hx * 2 - 0.1);
          this.box(s, 'metal', TINT.crateIron, x, (up - hy) / 2 + 0.05, 0.02, r, (up + hy) / 2 - 0.05, r);
          const tip = new THREE.ConeGeometry(r * 1.4, 0.1, 4, 1);
          this.place(tip, s, x, -hy + 0.05, 0.02, new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI));
          this.add(tip, 'metal', TINT.crateIron, true, s.pos.x, s.pos.z);
        }
        for (let y = -hy + 0.3; y < up; y += 0.42) this.box(s, 'metal', TINT.crateIron, 0, y, -0.03, hx, r * 1.1, 0.02);
        return;
      }
      case 'doorframe': {
        // batente da casa do BR: dois montantes e a verga, mais claros que a parede (a entrada se acha de longe);
        // a madeira da porta fica aberta (o vão é a passagem)
        const w = hx - 0.07;
        for (const e of [-1, 1]) this.box(s, 'wood', TINT.crate, e * w, 0, 0, 0.09, hy, hz);
        this.box(s, 'wood', TINT.crate, 0, hy - 0.1, 0, hx, 0.1, hz);
        return;
      }
      default:
        this.box(s, s.mat, W, 0, 0, 0, hx, hy, hz);
    }
  }

  /** Junta as geometrias de cada balde (material × tom × célula de 128 m) numa malha só. */
  private flush() {
    for (const b of this.buckets.values()) {
      const merged = mergeGeometries(b.geos, false);
      if (!merged) { for (const g of b.geos) g.dispose(); continue; }
      merged.computeBoundingSphere();
      if (b.mat !== 'metal') this.addRise(merged);
      const mesh = new THREE.Mesh(merged, surfaceMaterial(b.mat, { scale: b.scale, tint: b.tint === 0xffffff ? undefined : b.tint, rise: b.mat !== 'metal' }));
      if (b.mat === 'stone' || b.mat === 'plaster') mirrored(mesh);
      // raio da câmera (colisão e mira, 2 por quadro): testa só as peças cuja caixa o raio cruza, não os milhares
      // de triângulos da célula inteira
      const parts: RayPart[] = [];
      let first = 0;
      for (const g of b.geos) {
        const n = g.getAttribute('position').count / 3;
        g.computeBoundingBox();
        parts.push({ box: g.boundingBox!.clone(), first, count: n });
        first += n;
      }
      // a versão de longe não pega o raio da câmera (de perto ela nem aparece: a câmera passaria entre as traves)
      mesh.raycast = b.lod >= 2 ? () => {} : partRaycast(mesh, parts);
      for (const g of b.geos) g.dispose();
      mesh.castShadow = b.shadow;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; // parada: o three não recompõe a matriz a cada quadro
      this.group.add(mesh);
      const bs = merged.boundingSphere!;
      this.cells.push({ mesh, center: bs.center.clone(), radius: bs.radius, lod: b.lod });
      g4cell.set(mesh, b.cell);
    }
    this.mergeLoose();
    // a célula de 128 m inteira aparece ou some junta (cada material tinha a própria esfera: a torre de madeira da
    // igreja, num balde que ia de uma ponta da vila à outra, ficava no céu depois de as paredes de pedra sumirem)
    const union = new Map<string, THREE.Box3>();
    for (const c of this.cells) {
      const key = g4cell.get(c.mesh);
      if (!key || c.lod) continue;
      const bb = new THREE.Box3().setFromCenterAndSize(c.center, new THREE.Vector3(c.radius * 2, c.radius * 2, c.radius * 2));
      const u = union.get(key);
      if (u) u.union(bb); else union.set(key, bb);
    }
    for (const c of this.cells) {
      const u = !c.lod && union.get(g4cell.get(c.mesh) ?? '');
      if (!u) continue;
      const sp = u.getBoundingSphere(new THREE.Sphere());
      c.center.copy(sp.center); c.radius = sp.radius;
    }
    this.buckets.clear();
  }

  /** `rise`: altura de cada vértice acima do chão ali embaixo (o pé da parede fica sujo, úmido e mais escuro). */
  private addRise(g: THREE.BufferGeometry) {
    const p = g.getAttribute('position'), r = new Float32Array(p.count);
    for (let i = 0; i < p.count; i++) r[i] = p.getY(i) - this.ground(p.getX(i), p.getZ(i));
    g.setAttribute('rise', new THREE.BufferAttribute(r, 1));
  }

  /** Corte por distância de desenho (preset) e troca das versões fina/grossa (cercas). */
  update(cam: THREE.Vector3) {
    const far = Math.max(this.drawDistance, STRUCT_MIN_DIST);
    for (const c of this.cells) {
      const d = cam.distanceTo(c.center) - c.radius;
      const band = d < NEAR_DIST ? 1 : d < MID_DIST ? 2 : 3;
      c.mesh.visible = d < far && (c.lod === 0 || c.lod === band);
    }
  }

  /** Detalhe só visual a partir das tags: ameias, janelas acesas, estandartes, porta, suportes de tocha. */
  private decorate(world: WorldDef) {
    const merlons: THREE.Matrix4[] = [];
    const q = new THREE.Quaternion(), v = new THREE.Vector3();
    const addMerlon = (s: StaticBox, lx: number, lz: number, sx: number, sz: number) => {
      q.set(s.rot.x, s.rot.y, s.rot.z, s.rot.w);
      v.set(lx, s.half.y + 0.32, lz).applyQuaternion(q).add(new THREE.Vector3(s.pos.x, s.pos.y, s.pos.z));
      merlons.push(new THREE.Matrix4().compose(v.clone(), q.clone(), new THREE.Vector3(sx, 0.64, sz)));
    };
    // centro da fortificação: o parapeito fica do lado de fora
    const forts = world.statics.filter((s) => s.tag === 'wall' || s.tag === 'tower' || s.tag === 'keep');
    const cen = new THREE.Vector3();
    for (const s of forts) cen.add(new THREE.Vector3(s.pos.x, 0, s.pos.z));
    if (forts.length) cen.divideScalar(forts.length);
    for (const s of forts) {
      const { x: hx, z: hz } = s.half;
      const edge = (along: 'x' | 'z', off: number, len: number) => {
        const n = Math.max(1, Math.floor(len / 1.1));
        for (let i = 0; i < n; i++) {
          const t = -len + (i + 0.5) * (2 * len / n);
          if (along === 'x') addMerlon(s, t, off, 0.55, 0.42); else addMerlon(s, off, t, 0.42, 0.55);
        }
      };
      if (s.tag === 'tower') { edge('x', hz - 0.21, hx); edge('x', -hz + 0.21, hx); edge('z', hx - 0.21, hz - 0.42); edge('z', -hx + 0.21, hz - 0.42); }
      // parapeito do lado de fora (longe do centro do mapa)
      else if (hx >= hz) edge('x', s.pos.z >= cen.z ? hz - 0.21 : -hz + 0.21, hx);
      else edge('z', s.pos.x >= cen.x ? hx - 0.21 : -hx + 0.21, hz);
    }
    if (merlons.length) {
      const im = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), surfaceMaterial('stone', { scale: 2 }), merlons.length);
      merlons.forEach((m, i) => im.setMatrixAt(i, m));
      im.castShadow = true; im.receiveShadow = true; im.matrixAutoUpdate = false;
      this.group.add(im);
    }
    // janelas acesas e suportes de tocha
    const glow = windowMaterial();
    const frame = surfaceMaterial('wood', { scale: 1, tint: 0x3a2a20 });
    const iron = surfaceMaterial('metal', { scale: 1, tint: 0x222222 });
    for (const l of world.lights) {
      const toC = l.facing ?? Math.atan2(-l.pos.x, -l.pos.z);
      if (l.kind === 'window') {
        const g = new THREE.Group();
        const pane = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 1.3), glow);
        const bar = new THREE.Mesh(new THREE.BoxGeometry(0.06, 1.3, 0.05), frame);
        const bar2 = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.06, 0.05), frame);
        const sill = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.12, 0.25), surfaceMaterial('stone', { scale: 2 }));
        bar.position.z = bar2.position.z = 0.02; sill.position.set(0, -0.72, 0.05);
        mirrored(pane);
        g.add(pane, bar, bar2, sill);
        const f = l.facing ?? (Math.abs(l.pos.z) > Math.abs(l.pos.x) ? (l.pos.z > 0 ? Math.PI : 0) : (l.pos.x > 0 ? -Math.PI / 2 : Math.PI / 2));
        g.position.set(l.pos.x + Math.sin(f) * 0.08, l.pos.y, l.pos.z + Math.cos(f) * 0.08);
        g.rotation.y = f;
        this.group.add(g);
      } else if (l.kind === 'torch') {
        // tocha inclinada para fora, presa por um suporte de ferro na parede
        const c = new THREE.Vector3(Math.sin(toC), 0, Math.cos(toC));
        const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.024, 0.5, 6), frame);
        stick.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(c.x * 0.4, 1, c.z * 0.4).normalize());
        stick.position.set(l.pos.x - c.x * 0.1, l.pos.y - 0.3, l.pos.z - c.z * 0.1);
        const arm = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.04, 0.36), iron);
        arm.position.set(l.pos.x - c.x * 0.2, l.pos.y - 0.4, l.pos.z - c.z * 0.2);
        arm.rotation.y = toC;
        const plate = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.22, 0.03), iron);
        plate.position.set(l.pos.x - c.x * 0.36, l.pos.y - 0.4, l.pos.z - c.z * 0.36);
        plate.rotation.y = toC;
        const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.04, 0.1, 7), iron);
        cup.position.set(l.pos.x, l.pos.y - 0.06, l.pos.z);
        this.group.add(stick, arm, plate, cup);
      }
    }
    // estandartes e porta na fachada da menagem
    const keep = world.statics.find((s) => s.tag === 'keep');
    if (keep) {
      const inward = cen.z < keep.pos.z ? -1 : 1;
      const front = keep.pos.z + (keep.half.z + 0.03) * inward;
      const face = inward < 0 ? Math.PI : 0;
      const kx = keep.pos.x, gy = this.ground(kx, front);
      const cloth = bannerMaterial();
      for (const x of [-2.3, 2.3, -8.6, 8.6]) {
        const g = new THREE.Group();
        // pano com malha para balançar; a ponta em rabo de andorinha sai puxando a última fileira para cima no meio
        const geo = new THREE.PlaneGeometry(1.15, 4.6, 4, 12), gp = geo.getAttribute('position'), gu = geo.getAttribute('uv');
        for (let i = 0; i < gp.count; i++) {
          const px = gp.getX(i), k = (2.3 - gp.getY(i)) / 4.6;
          gp.setY(i, gp.getY(i) + (1 - Math.abs(px) / 0.575) * 0.6 * k ** 6);
          gu.setXY(i, px, gp.getY(i));
        }
        const ban = new THREE.Mesh(geo, cloth);
        const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1.4, 6), iron);
        rod.rotation.z = Math.PI / 2; rod.position.y = 2.35;
        ban.castShadow = true;
        mirrored(ban);
        g.add(ban, rod);
        g.position.set(kx + x, gy + 7.2, front + 0.08 * inward);
        g.rotation.set(-0.025, face, 0);
        this.group.add(g);
      }
      const door = new THREE.Mesh(new THREE.BoxGeometry(2.6, 3.6, 0.2), surfaceMaterial('wood', { scale: 1, tint: 0x4a3a2e }));
      door.position.set(kx, gy + 1.8, front + 0.05 * inward);
      const arch = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.45, 0.35), surfaceMaterial('stone', { scale: 2 }));
      arch.position.set(kx, gy + 3.8, front + 0.1 * inward);
      door.receiveShadow = arch.castShadow = true;
      this.group.add(door, arch);
    }
  }

  syncProps(sim: Sim, alpha: number) {
    for (const p of sim.props) {
      let m = this.propMeshes.get(p.id);
      if (!m) {
        if (p.kind === 'weapon' && p.item) m = buildSwordObject(p.item);
        else {
          const box = new THREE.Mesh(worldBoxGeometry(p.half.x, p.half.y, p.half.z), surfaceMaterial('wood', { scale: 1 }));
          castsShadow(box); box.receiveShadow = true;
          m = box;
        }
        this.group.add(m);
        this.propMeshes.set(p.id, m);
      }
      m.position.set(
        p.prevPos.x + (p.pos.x - p.prevPos.x) * alpha,
        p.prevPos.y + (p.pos.y - p.prevPos.y) * alpha,
        p.prevPos.z + (p.pos.z - p.prevPos.z) * alpha,
      );
      _qa.set(p.prevRot.x, p.prevRot.y, p.prevRot.z, p.prevRot.w);
      _qb.set(p.rot.x, p.rot.y, p.rot.z, p.rot.w);
      m.quaternion.copy(_qa.slerp(_qb, alpha));
    }
    // arma recolhida do chão (saque): some
    if (this.propMeshes.size > sim.props.length) {
      const live = new Set(sim.props.map((p) => p.id));
      for (const [id, m] of this.propMeshes) if (!live.has(id)) { m.removeFromParent(); this.propMeshes.delete(id); }
    }
  }
}

/** Vidro com luz de vela por trás: mais claro no meio e embaixo, tremendo de leve. */
let WINDOW: THREE.MeshBasicNodeMaterial | null = null;
function windowMaterial(): THREE.MeshBasicNodeMaterial {
  if (WINDOW) return WINDOW;
  const m = new THREE.MeshBasicNodeMaterial(), p = uv();
  const d = p.sub(vec2(0.5, 0.34)).mul(vec2(1.5, 1.05)).length();
  m.colorNode = mix(vec3(3.4, 1.75, 0.62), vec3(0.75, 0.24, 0.05), smoothstep(0.05, 0.78, d)).mul(flicker(positionWorld.x.add(positionWorld.y)));
  return (WINDOW = m);
}

/** Estandarte vermelho com a cruz: pregas, trama, balanço no vento e a luz atravessando o pano. O uv vem em metros. */
let BANNER: LiteMaterial | null = null;
function bannerMaterial(): LiteMaterial {
  if (BANNER) return BANNER;
  const p = uv(), set = matSet('cloth'), hang = float(2.3).sub(p.y).div(4.6);
  const cross = smoothstep(0.012, 0, p.x.abs().sub(0.08)).mul(smoothstep(0.012, 0, p.y.sub(0.1).abs().sub(1.8)))
    .max(smoothstep(0.012, 0, p.y.sub(0.9).abs().sub(0.08)).mul(smoothstep(0.012, 0, p.x.abs().sub(0.35))));
  const weave = texture(set.map, p.mul(1.7)).rgb.mul(1.5), stain = texture(tex('noise_rgba'), p.mul(0.23).add(positionWorld.xz.mul(0.13)));
  const hem = smoothstep(0.575, 0.53, p.x.abs());
  const col = mix(vec3(0.33, 0.014, 0.012), vec3(0.62, 0.52, 0.34), cross).mul(weave).mul(mix(float(0.55), float(1.15), stain.r)).mul(hem.mul(0.35).add(0.65))
    .mul(mix(float(1), float(0.55), smoothstep(0.55, 1, hang).mul(stain.a))).mul(mix(float(1), float(0.62), wetness));
  const phase = positionWorld.x.mul(0.9).add(p.y.mul(1.1));
  const fold = p.x.mul(13).add(sin(p.y.mul(1.3)).mul(1.2)).sub(time.mul(0.9)).cos().mul(0.42);
  const N = normalWorldGeometry, T = vec3(N.z, 0, N.x.negate());
  BANNER = new LiteMaterial({
    color: col, rough: float(0.9), wrap: 0.35, through: col.mul(vec3(1.2, 0.5, 0.35)), side: THREE.DoubleSide,
    normal: cameraViewMatrix.mul(vec4(N.add(T.mul(fold)).normalize(), 0)).xyz,
  });
  BANNER.positionNode = positionLocal.add(normalLocal.mul(sin(time.mul(1.5).add(phase)).mul(0.6).add(sin(time.mul(2.7).add(phase.mul(2.3))).mul(0.25)).add(0.7).mul(hang.mul(hang)).mul(0.17)));
  return BANNER;
}

/** Brasas do braseiro: fendas acesas entre carvões, pulsando. */
let COALS: THREE.MeshBasicNodeMaterial | null = null;
function coalMaterial(): THREE.MeshBasicNodeMaterial {
  if (COALS) return COALS;
  const m = new THREE.MeshBasicNodeMaterial(), n = texture(tex('noise_rgba'), positionWorld.xz.mul(0.9));
  const heat = smoothstep(0.25, 0.75, n.g.mul(0.6).add(n.a.mul(0.4)).add(sin(time.mul(1.9).add(n.r.mul(17))).mul(0.12)));
  m.colorNode = mix(vec3(0.05, 0.012, 0.004), vec3(3.2, 0.85, 0.12), heat);
  return (COALS = m);
}

/** Braseiro: bacia de ferro em três pés com brasas acesas (o fogo vem de fire.ts). */
function brazier(s: StaticBox): THREE.Group {
  const g = new THREE.Group();
  const iron = surfaceMaterial('metal', { scale: 1, tint: 0x2a2724 });
  const top = s.half.y * 2;
  const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.2, 0.26, 14, 1, true), iron);
  bowl.position.y = top - 0.13;
  (bowl.material as THREE.Material).side = THREE.DoubleSide;
  const rim = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.025, 6, 20), iron);
  rim.rotation.x = Math.PI / 2; rim.position.y = top;
  const coals = new THREE.Mesh(new THREE.CircleGeometry(0.38, 14), coalMaterial());
  coals.rotation.x = -Math.PI / 2; coals.position.y = top - 0.05;
  g.add(bowl, rim, coals);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.045, top - 0.1, 0.045), iron);
    leg.position.set(Math.cos(a) * 0.24, (top - 0.1) / 2, Math.sin(a) * 0.24);
    leg.rotation.set(Math.sin(a) * 0.18, 0, -Math.cos(a) * 0.18);
    g.add(leg);
  }
  g.traverse((o) => { o.castShadow = true; });
  coals.castShadow = false;
  mirrored(coals); mirrored(bowl);
  g.position.set(s.pos.x, s.pos.y - s.half.y, s.pos.z);
  return g;
}
