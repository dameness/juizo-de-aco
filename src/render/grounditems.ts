// Itens largados no chão do battle royale (as armas soltas são objetos físicos e já aparecem pelo WorldView):
// peça de armadura deitada (a malha da própria peça, tirada do modelo do cavaleiro), aljava, feixe de virotes, rolo de
// bandagem, frasco de elixir. Só lê `br.ground`.
import * as THREE from 'three/webgpu';
import { ShieldObject, shieldFacing } from './shield.ts';
import type { ShieldTypeId } from '../sim/data.ts';
import type { BattleRoyale, GroundItem } from '../sim/br/br.ts';
import { Equipment, makeArmor, type Item } from '../sim/knight/equipment.ts';
import { PIECES } from '../sim/data.ts';
import { B, REST_POS } from '../sim/skeleton.ts';
import { ModelBuilder, box, cylinder, lathe, type Geo, type MatId } from './knight/geo.ts';
import { buildKnightModel, lookFor } from './knight/model.ts';
import { knightMaterials } from './knight/view.ts';
import { castsShadow } from './layers.ts';

const VIEW_DIST = 70;

/** Geometrias da peça, sem pele (malha parada), já deitada com o fundo em y = 0. */
const pieceCache = new Map<string, [MatId, THREE.BufferGeometry][]>();

/** A peça sozinha: o modelo com ela menos o mesmo modelo com ela quebrada inteira (o corpo é igual nos dois). */
function pieceGeometries(piece: string): [MatId, THREE.BufferGeometry][] {
  const hit = pieceCache.get(piece);
  if (hit) return hit;
  const out = wornPieceGeometries(piece);
  const box3 = new THREE.Box3();
  // deita a peça (de costas no chão), centrada, com o fundo em y = 0
  box3.makeEmpty();
  for (const [, g] of out) { g.rotateX(-Math.PI / 2); g.computeBoundingBox(); box3.union(g.boundingBox!); }
  const c = new THREE.Vector3();
  box3.getCenter(c);
  for (const [, g] of out) { g.translate(-c.x, -box3.min.y + 0.005, -c.z); g.computeBoundingSphere(); }
  pieceCache.set(piece, out);
  return out;
}

/** A peça como vestida (de pé, no lugar do corpo em repouso), geometrias novas a cada chamada (sem cache). */
export function wornPieceGeometries(piece: string): [MatId, THREE.BufferGeometry][] {
  const slot = PIECES[piece].slot;
  const look = lookFor(0);
  const a = new Equipment(), b = new Equipment();
  a.armor[slot] = makeArmor(piece);
  const broken = makeArmor(piece);
  for (const r of Object.keys(broken.integrity) as (keyof typeof broken.integrity)[]) broken.integrity[r] = 0;
  b.armor[slot] = broken;
  const ga = buildKnightModel(a, look).geometries(), gb = buildKnightModel(b, look).geometries();
  const key = (p: ArrayLike<number>, i: number) => `${Math.round(p[i] * 1e4)},${Math.round(p[i + 1] * 1e4)},${Math.round(p[i + 2] * 1e4)}`;
  const out: [MatId, THREE.BufferGeometry][] = [];
  for (const [mat, geo] of ga) {
    const base = new Set<string>();
    const other = gb.get(mat);
    if (other) { const p = other.getAttribute('position').array; for (let i = 0; i < p.length; i += 3) base.add(key(p, i)); }
    const pos = geo.getAttribute('position').array, nrm = geo.getAttribute('normal').array, uv = geo.getAttribute('uv').array, col = geo.getAttribute('color').array;
    const idx = geo.getIndex()!.array;
    const P: number[] = [], N: number[] = [], U: number[] = [], C: number[] = [];
    for (let t = 0; t < idx.length; t += 3) {
      let fresh = 0;
      for (let j = 0; j < 3; j++) if (!base.has(key(pos, idx[t + j] * 3))) fresh++;
      if (fresh < 2) continue;
      for (let j = 0; j < 3; j++) {
        const v = idx[t + j];
        P.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]); N.push(nrm[v * 3], nrm[v * 3 + 1], nrm[v * 3 + 2]);
        U.push(uv[v * 2], uv[v * 2 + 1]); C.push(col[v * 3], col[v * 3 + 1], col[v * 3 + 2]);
      }
    }
    geo.dispose();
    if (!P.length) continue;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
    out.push([mat, g]);
  }
  for (const g of gb.values()) g.dispose();
  return out;
}

/** Feixe simples (aljava, virotes, bandagem, elixir) feito com as peças do modelo (cor por vértice, mesmos materiais). */
const bundleCache = new Map<string, [MatId, THREE.BufferGeometry][]>();
export type BundleKind = 'arrows' | 'bolts' | 'bandage' | 'elixir';
export function bundleGeometries(kind: BundleKind): [MatId, THREE.BufferGeometry][] {
  const hit = bundleCache.get(kind);
  if (hit) return hit;
  const parts: [MatId, Geo, number][] = [];
  const R = 90; // graus (transform/cylinder giram em graus)
  if (kind === 'arrows') {
    // aljava de couro deitada, hastes e penas saindo pela boca
    parts.push(['leather', cylinder(0.055, 0.07, 0.55, 10, [0, 0.07, 0], [0, 0, R]), 0x4a3020]);
    parts.push(['leather', cylinder(0.072, 0.072, 0.04, 10, [0.2, 0.07, 0], [0, 0, R]), 0x2a1a10]);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2, y = 0.07 + Math.sin(a) * 0.03, z = Math.cos(a) * 0.03;
      parts.push(['leather', cylinder(0.005, 0.005, 0.22, 4, [-0.36, y, z], [0, 0, R]), 0x8a6a48]);
      parts.push(['cloth', box(0.07, 0.002, 0.022, [-0.44, y, z]), 0xd8d0c0]);
    }
  } else if (kind === 'bolts') {
    // feixe de virotes amarrado
    for (let i = 0; i < 7; i++) {
      const y = 0.02 + (i % 3) * 0.018, z = (i - 3) * 0.014;
      parts.push(['leather', cylinder(0.007, 0.007, 0.36, 5, [0, y, z], [0, 0, R]), 0x6a5038]);
      parts.push(['plate', cylinder(0.01, 0.002, 0.04, 5, [0.2, y, z], [0, 0, -R]), 0x9aa0a8]);
    }
    parts.push(['leather', cylinder(0.04, 0.04, 0.03, 8, [0.03, 0.035, 0], [0, 0, R]), 0x2a1a10]);
  } else if (kind === 'elixir') {
    // frasco de barro barrigudo, vidrado em verde-escuro, rolha com lacre e cordão no gargalo (de pé, fundo em y = 0)
    // barriga redonda (meia volta de um círculo achatado) até o ombro, gargalo e boca com beiço
    const belly: [number, number][] = [[0, 0], [0.03, 0.001]];
    for (let i = 1; i <= 9; i++) { const a = -Math.PI / 2 + (i / 9) * Math.PI * 0.82; belly.push([0.052 * Math.cos(a) + 0.0005, 0.044 + 0.044 * Math.sin(a)]); }
    parts.push(['skin', lathe([...belly, [0.022, 0.09], [0.016, 0.098], [0.015, 0.118], [0.0195, 0.121], [0.019, 0.127], [0.016, 0.129], [0, 0.129]], { segs: 22 }), 0x24391f]);
    parts.push(['leather', lathe([[0.012, 0.126], [0.0125, 0.142], [0.011, 0.146], [0, 0.146]], { segs: 10 }), 0x8a6a44]);
    parts.push(['skin', lathe([[0.0145, 0.138], [0.016, 0.145], [0.012, 0.15], [0, 0.151]], { segs: 10 }), 0x6a1812]);
    parts.push(['cloth', cylinder(0.0175, 0.0175, 0.008, 12, [0, 0.104, 0]), 0x9a8460]);
    parts.push(['cloth', box(0.004, 0.035, 0.003, [0.018, 0.09, 0.006], [0, 0, 18]), 0x9a8460]);
  } else {
    // rolo de linho
    parts.push(['cloth', cylinder(0.045, 0.045, 0.11, 12, [0, 0.045, 0], [R, 0, 0]), 0xe2dccc]);
    parts.push(['cloth', box(0.1, 0.003, 0.05, [0.06, 0.002, 0.04], [0, 23, 0]), 0xd8d0be]);
  }
  const mb = new ModelBuilder();
  for (const [m, g, col] of parts) mb.add(m, B.Pelvis, g, col);
  const rp = REST_POS[B.Pelvis];
  const out: [MatId, THREE.BufferGeometry][] = [];
  for (const [m, g] of mb.geometries()) {
    g.translate(-rp.x, -rp.y, -rp.z);
    g.deleteAttribute('skinIndex'); g.deleteAttribute('skinWeight');
    g.computeBoundingSphere();
    out.push([m, g]);
  }
  bundleCache.set(kind, out);
  return out;
}

/** O frasco na mão de quem bebe (referencial da mão: o gargalo para +Z, como a lâmina; a mão na barriga do frasco).
 *  Geometrias novas (o chamador libera). */
export function heldElixirGeometries(): [MatId, THREE.BufferGeometry][] {
  return bundleGeometries('elixir').map(([m, g]) => {
    const h = g.clone();
    h.rotateX(Math.PI / 2);
    h.translate(0, 0, -0.045);
    h.computeBoundingSphere();
    return [m, h] as [MatId, THREE.BufferGeometry];
  });
}

/** Escudo deitado no chão, de face para cima (um por tipo e aparência; os do chão são cópias que dividem as malhas). */
const shieldProto = new Map<string, THREE.Group>();
function shieldOnGround(type: ShieldTypeId, look: number): THREE.Group {
  const key = `${type}:${look}`;
  let p = shieldProto.get(key);
  if (!p) {
    p = new THREE.Group();
    const f = shieldFacing(new ShieldObject(type, look));
    f.rotation.x = -Math.PI / 2;
    f.position.y = type === 'buckler' ? 0.05 : 0.06;
    p.add(f);
    shieldProto.set(key, p);
  }
  return p.clone();
}

function objectFor(it: Item): THREE.Group {
  if (it.kind === 'shield') return shieldOnGround(it.type, it.look);
  const g = new THREE.Group();
  const mats = knightMaterials();
  const geos = it.kind === 'armor' ? pieceGeometries(it.piece) : it.kind === 'weapon' ? [] : bundleGeometries(it.kind);
  for (const [m, geo] of geos) {
    const mesh = new THREE.Mesh(geo, mats[m]);
    castsShadow(mesh); mesh.receiveShadow = true;
    g.add(mesh);
  }
  return g;
}

export class GroundItemsView {
  private readonly objs = new Map<number, { g: THREE.Group; it: GroundItem }>();
  private version = -1;
  private readonly parent: THREE.Group;
  private readonly br: BattleRoyale;
  constructor(parent: THREE.Group, br: BattleRoyale) { this.parent = parent; this.br = br; }

  update(cam: THREE.Vector3) {
    if (this.version !== this.br.groundVersion) {
      this.version = this.br.groundVersion;
      const live = new Set<number>();
      for (const it of this.br.ground) {
        live.add(it.uid);
        let o = this.objs.get(it.uid);
        if (!o || o.it !== it) {
          if (o) o.g.removeFromParent();
          const g = objectFor(it.item);
          g.position.set(it.pos.x, it.pos.y, it.pos.z);
          g.rotation.y = it.yaw;
          this.parent.add(g);
          o = { g, it };
          this.objs.set(it.uid, o);
        }
      }
      for (const [uid, o] of this.objs) if (!live.has(uid)) { o.g.removeFromParent(); this.objs.delete(uid); }
    }
    for (const o of this.objs.values()) o.g.visible = Math.hypot(o.it.pos.x - cam.x, o.it.pos.z - cam.z) < VIEW_DIST;
  }

  /** As geometrias ficam no cache (reaproveitadas na próxima partida). */
  dispose() { for (const o of this.objs.values()) o.g.removeFromParent(); this.objs.clear(); }
}
