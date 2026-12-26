// Vegetação do vale: árvores instanciadas (pinheiro, abeto, árvore morta/queimada) com dois níveis de detalhe e
// tufos de grama morta só perto da câmera, posicionados na GPU (a CPU não mexe na grama por quadro).
// Árvore = casca (tronco, raízes e galhos; opaca, textura de casca com relevo) + folhagem (cartões recortados do atlas
// de agulhas, com normais "da copa" para a luz não denunciar os planos). Duas malhas por espécie: perto e longe.
import * as THREE from 'three/webgpu';
import {
  attribute, uniform, vec2, vec3, float, mix, sin, fract, smoothstep, texture, positionLocal, time, instanceIndex,
  uv, floor, max, vec4, cameraViewMatrix, positionWorld, normalViewGeometry, dFdx, dFdy, log2, length, clamp, abs, varying, int,
  normalFlat, positionViewDirection, positionGeometry,
} from 'three/tsl';
import type { Heightfield, TreeDef } from '../sim/world/types.ts';
import { burntAt, matSet, reliefNormal, tex, wetness } from './materials.ts';
import { LiteMaterial, realShadow } from './light.ts';
import { GROUND_PATCH, groundPatch } from './terrain.ts';

// ---------------- geometria procedural ----------------
type V3 = THREE.Vector3;
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const UP = V(0, 1, 0);
const lerp = THREE.MathUtils.lerp;

function rng(seed: number) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/** Um balde de vértices (casca ou folhagem). */
class Part {
  pos: number[] = []; nor: number[] = []; col: number[] = []; uv: number[] = []; idx: number[] = [];
  vert(p: V3, n: V3, c: readonly number[], u: number, v: number) {
    this.pos.push(p.x, p.y, p.z); this.nor.push(n.x, n.y, n.z); this.col.push(c[0], c[1], c[2]); this.uv.push(u, v);
    return this.pos.length / 3 - 1;
  }
  tri(a: number, b: number, c: number) { this.idx.push(a, b, c); }
}

/** Regiões do atlas das coníferas (u0, v0, u1, v1): ramo de abeto em cima (base em u0, ponta em u1), tufos embaixo. */
const FROND_UV = [0.004, 0.504, 0.996, 0.996];
/** Contorno do ramo (o mesmo do gerador do atlas): linhas do cartão ao longo do ramo e meia largura de cada uma. */
const FROND_ROWS = [0, 0.35, 1], FROND_W = [0.45, 1, 0.25];
const TUFT_UV = [[0.004, 0.004, 0.496, 0.496], [0.504, 0.004, 0.996, 0.496]];

class TreeGeo {
  readonly bark = new Part();
  readonly leaf = new Part();

  /** Tubo ao longo da polilinha P (anéis com transporte paralelo, costura duplicada para o uv), raio R por ponto.
   *  rfn deforma o raio pelo ângulo (raízes); cap fecha a base (para quem olha de baixo); flat: uv fixo (cor lisa, sem
   *  o desenho da casca). */
  limb(P: V3[], R: number[], sides: number, col: (i: number) => readonly number[], rfn?: (i: number, a: number) => number, cap = false, flat = false) {
    const b = this.bark, n = P.length;
    const T = P.map((_, i) => P[Math.min(i + 1, n - 1)].clone().sub(P[Math.max(i - 1, 0)]).normalize());
    const nrm = Math.abs(T[0].y) < 0.9 ? V(0, 1, 0).cross(T[0]).normalize() : V(1, 0, 0).cross(T[0]).normalize();
    // casca na mesma escala no tronco grosso; nos galhos finos uma volta só
    const uRep = Math.max(1, Math.round((2 * Math.PI * R[0]) / 0.75));
    const base = b.pos.length / 3;
    const bin = V(), dir = V(), p = V();
    let len = 0;
    for (let i = 0; i < n; i++) {
      if (i > 0) { len += P[i].distanceTo(P[i - 1]); nrm.addScaledVector(T[i], -nrm.dot(T[i])).normalize(); }
      bin.crossVectors(T[i], nrm);
      const c = col(i);
      for (let s = 0; s <= sides; s++) {
        const a = (s / sides) * Math.PI * 2;
        dir.copy(nrm).multiplyScalar(Math.cos(a)).addScaledVector(bin, Math.sin(a));
        p.copy(P[i]).addScaledVector(dir, R[i] * (rfn ? rfn(i, a) : 1));
        b.vert(p, dir, c, flat ? 0.5 : (s / sides) * uRep, flat ? 0.5 : len / 1.8);
      }
    }
    for (let i = 0; i < n - 1; i++) for (let s = 0; s < sides; s++) {
      const a = base + i * (sides + 1) + s, c = a + sides + 1;
      b.tri(a, a + 1, c); b.tri(a + 1, c + 1, c);
    }
    if (cap) {
      const c = b.vert(P[0], T[0].clone().negate(), col(0), 0.5, 0.5);
      for (let s = 0; s < sides; s++) b.tri(c, base + s + 1, base + s);
    }
  }

  /**
   * Cartão de folhagem hexagonal (3×3 vértices, no formato do ramo do atlas: os cantos transparentes ficam de fora e
   * não custam pixel): segue path(t) (t 0..1, base → ponta) e abre para os lados (side, meia largura hw) com as abas
   * caídas (drop). Normal = média da do cartão com a da copa (out), sempre para fora.
   */
  card(path: (t: number) => V3, side: V3, hw: number, drop: number, reg: readonly number[], tint: readonly number[],
    shade: (t: number) => number, out: (p: V3) => V3) {
    const L = this.leaf, base = L.pos.length / 3;
    const p = V(), cn = V(), tg = V(), nn = V();
    const vc = (reg[1] + reg[3]) / 2, vh = (reg[3] - reg[1]) / 2;
    for (let r = 0; r < 3; r++) {
      const t = FROND_ROWS[r], wf = FROND_W[r];
      const c0 = path(t);
      tg.copy(path(Math.min(1, t + 0.05))).sub(path(Math.max(0, t - 0.05))).normalize();
      for (let c = -1; c <= 1; c++) {
        p.copy(c0).addScaledVector(side, c * wf * hw).addScaledVector(UP, -Math.abs(c) * wf * drop);
        cn.crossVectors(side, tg).normalize(); if (cn.y < 0) cn.negate();
        cn.addScaledVector(side, c * 0.6).normalize();
        nn.copy(cn).multiplyScalar(0.35).addScaledVector(out(p), 0.65).normalize();
        const k = shade(t);
        L.vert(p, nn, [tint[0] * k, tint[1] * k, tint[2] * k], reg[0] + (reg[2] - reg[0]) * t, vc - c * wf * vh);
      }
    }
    for (let r = 0; r < 2; r++) for (let c = 0; c < 2; c++) {
      const a = base + r * 3 + c, b2 = a + 3;
      L.tri(a, b2, a + 1); L.tri(a + 1, b2, b2 + 1);
    }
  }

  /** Tufo de pinheiro: dois quads cruzados nascendo em p e crescendo ao longo de axis, girados por roll. */
  tuft(p: V3, axis: V3, size: number, roll: number, reg: readonly number[], tint: readonly number[], shade: number, out: (p: V3) => V3) {
    const L = this.leaf;
    const s1 = (Math.abs(axis.y) < 0.95 ? V(0, 1, 0) : V(1, 0, 0)).cross(axis).normalize().applyAxisAngle(axis, roll);
    const s2 = axis.clone().cross(s1).normalize();
    const q = V(), nn = V();
    for (const s of [s1, s2]) {
      const base = L.pos.length / 3;
      for (const [cx, cy] of [[-1, 0], [1, 0], [1, 1], [-1, 1]]) {
        q.copy(p).addScaledVector(axis, (cy - 0.04) * size).addScaledVector(s, cx * size * 0.5);
        nn.copy(out(q)).addScaledVector(UP, 0.25).normalize();
        const k = shade * (cy ? 1 : 0.65);
        L.vert(q, nn, [tint[0] * k, tint[1] * k, tint[2] * k], cx < 0 ? reg[0] : reg[2], cy ? reg[3] : reg[1]);
      }
      L.tri(base, base + 1, base + 2); L.tri(base, base + 2, base + 3);
    }
  }

  /** Casca (grupo 0, material 0) e folhagem (grupo 1, material 1) numa geometria só: um InstancedMesh por nível. */
  build(): THREE.BufferGeometry {
    const b = this.bark, l = this.leaf, nb = b.pos.length / 3;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([...b.pos, ...l.pos], 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute([...b.nor, ...l.nor], 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute([...b.col, ...l.col], 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute([...b.uv, ...l.uv], 2));
    g.setIndex([...b.idx, ...l.idx.map((i) => i + nb)]);
    g.addGroup(0, b.idx.length, 0);
    if (l.idx.length) g.addGroup(b.idx.length, l.idx.length, 1);
    g.computeBoundingSphere();
    return g;
  }
}

/** Tom de um cartão: brilho e matiz (mais amarelo ou mais azulado) sorteados. */
function leafTint(r: () => number): number[] {
  const k = 0.8 + r() * 0.4, h = r() - 0.5;
  return [k * (1 + h * 0.1), k, k * (1 - h * 0.16)];
}

const BRANCH_COL = [0.62, 0.58, 0.55];
// (multiplica a casca, que é marrom: puxa bem para o verde, senão sob o sol baixo o miolo parece um tronco gigante)
const CORE_COL = [0.12, 0.44, 0.2];

/** Tronco de conífera: afunila até a ponta, com o pé alargado em raízes (lóbulos) e uma leve curva (lean). */
function conTrunk(g: TreeGeo, r: () => number, H: number, r0: number, detail: boolean, lean: (f: number) => V3, tint: (y: number) => readonly number[]) {
  const n = detail ? 10 : 4, P: V3[] = [], R: number[] = [], Y: number[] = [];
  for (let i = 0; i < n; i++) {
    const f = Math.pow(i / (n - 1), 1.5);
    const y = -0.5 + (H + 0.5) * f;
    const l = lean(Math.max(0, y) / H);
    P.push(V(l.x, y, l.z)); Y.push(y);
    R.push(trunkR(y, H, r0) + (y < 0.9 ? r0 * 0.75 * Math.pow(1 - (y + 0.5) / 1.4, 2) : 0));
  }
  const ph = r() * 6.28;
  g.limb(P, R, detail ? 8 : 5, (i) => tint(Y[i]), detail ? (i, a) => {
    const y = Y[i];
    if (y > 0.9) return 1;
    const k = Math.pow(1 - (y + 0.5) / 1.4, 2);
    return 1 + 0.55 * k * (Math.pow(0.5 + 0.5 * Math.cos(5 * a + ph + Math.sin(3 * a) * 0.6), 2) - 0.35);
  } : undefined);
}
const trunkR = (y: number, H: number, r0: number) => r0 * Math.pow(Math.max(0, 1 - y / H), 0.85) + 0.02;

/** Copa do abeto: cone que se estreita até a ponta. */
const spruceR = (f: number) => 2.55 * Math.pow(1 - f, 0.92) + 0.18;
const SPRUCE = { H: 13.5, y0: 1.5 };
/** Copa do pinheiro: alta e arredondada, tronco nu embaixo. */
const pineR = (f: number) => 2.7 * Math.pow(Math.sin(Math.PI * (0.14 + 0.86 * Math.min(1, f))), 0.75) + 0.15;
const PINE = { H: 11, yc: 5 };

/** Raio da copa (m, na árvore sem escala) na altura hy, 0 fora dela: a câmera do ombro não entra nas copas. */
export function canopyRadius(kind: number, hy: number): number {
  if (kind === 1) return hy < SPRUCE.y0 - 0.5 || hy > SPRUCE.H ? 0 : spruceR(Math.max(0, (hy - SPRUCE.y0) / (SPRUCE.H - SPRUCE.y0)));
  if (kind === 0) return hy < PINE.yc - 0.4 || hy > PINE.H ? 0 : pineR(Math.max(0, (hy - PINE.yc) / (PINE.H - PINE.yc))) * 0.9;
  return 0;
}

/** Abeto: tronco reto com raízes, verticilos de galhos que caem e voltam a subir na ponta, cobertos de ramos de
 *  agulhas; miolo escuro opaco. */
function spruce(detail: boolean): THREE.BufferGeometry {
  const g = new TreeGeo(), r = rng(101);
  const { H, y0 } = SPRUCE, r0 = 0.24;
  conTrunk(g, r, H, r0, detail, (f) => V(Math.sin(f * 4) * 0.04 * f, 0, Math.cos(f * 3) * 0.04 * f), () => [1, 1, 1]);
  const out = (p: V3) => {
    const l = Math.hypot(p.x, p.z);
    return l < 1e-3 ? V(0, 1, 0) : V((p.x / l) * 0.8, 0.6, (p.z / l) * 0.8).normalize();
  };
  const step = detail ? 0.6 : 1.3;
  for (let y = y0; y < H - 0.6; y += step * (0.85 + r() * 0.3)) {
    const f = (y - y0) / (H - y0);
    const R = spruceR(f);
    const nb = detail ? 4 + Math.floor(r() * 2) : 4;
    const rot = r() * Math.PI * 2;
    const hk = 0.62 + 0.38 * f;
    for (let i = 0; i < nb; i++) {
      const a = rot + (i / nb) * Math.PI * 2 + (r() - 0.5) * 0.6;
      const hd = V(Math.cos(a), 0, Math.sin(a));
      const L = R * (0.8 + r() * 0.35);
      const pitch = lerp(-0.1, 0.35, f) + (r() - 0.5) * 0.15;
      const droop = lerp(0.34, 0.05, f) * (0.8 + r() * 0.4);
      const upturn = lerp(0.2, 0, f);
      const b0 = V(hd.x * trunkR(y, H, r0), y, hd.z * trunkR(y, H, r0));
      const path = (t: number) => b0.clone().addScaledVector(hd, L * t).addScaledVector(UP, L * (Math.sin(pitch) * t - droop * t * t + upturn * t * t * t));
      if (detail && L > 1.2) g.limb([path(0), path(0.7)], [0.04 * Math.sqrt(L), 0.012], 3, () => BRANCH_COL);
      const tint = leafTint(r);
      const roll = (r() - 0.5) * 0.5;
      const side = V(-hd.z, 0, hd.x).applyAxisAngle(hd, roll);
      const hw = Math.min(0.74, 0.25 + L * 0.22) * (detail ? 1 : 1.4);
      g.card((t) => path(0.05 + 0.95 * t), side, hw, hw * 0.55, FROND_UV, tint, (t) => hk * (0.55 + 0.45 * t), out);
      // ramos laterais nos galhos compridos (enchem o miolo da copa)
      if (detail && L > 1.3) for (const sg of [-1, 1]) {
        const sa = a + sg * (0.55 + r() * 0.25);
        const sd = V(Math.cos(sa), 0, Math.sin(sa));
        const sL = L * (0.42 + r() * 0.1);
        const sb = path(0.28 + r() * 0.2);
        const sp = (t: number) => sb.clone().addScaledVector(sd, sL * t).addScaledVector(UP, -droop * 0.8 * sL * t * t);
        g.card(sp, V(-sd.z, 0, sd.x), hw * 0.75, hw * 0.4, FROND_UV, leafTint(r), (t) => hk * (0.5 + 0.4 * t), out);
      }
    }
  }
  // ponta: broto de pé (dois ramos cruzados)
  const top = leafTint(r);
  for (const ang of [0, Math.PI / 2]) g.card((t) => V(0, H - 1.4 + 1.7 * t, 0), V(Math.cos(ang), 0, Math.sin(ang)), 0.3, 0.03, FROND_UV, top, () => 1, out);
  // miolo escuro, de cor lisa (com a casca parecia um barril listrado de perto): não se vê o céu através da copa.
  // De perto é fino e começa mais alto (quem passa embaixo não dá de cara com ele)
  const cf = [0, 0.3, 0.6, 0.9];
  g.limb(cf.map((f) => V(0, y0 + (detail ? 1.2 : 0.2) + f * (H - y0 - 1.2), 0)), cf.map((f) => spruceR(f) * (detail ? 0.32 : 0.38) * (1 - f * 0.4)), detail ? 7 : 6, () => CORE_COL, undefined, true, true);
  return g.build();
}

/** Pinheiro: tronco alto e nu (tocos de galhos secos, casca alaranjada no alto), copa redonda de galhos que sobem com
 *  tufos de agulhas compridas nas pontas. */
function pine(detail: boolean): THREE.BufferGeometry {
  const g = new TreeGeo(), r = rng(57);
  const { H, yc } = PINE, r0 = 0.23;
  const lean = (f: number) => V(0.4 * f * f, 0, 0.12 * Math.sin(f * 2.5));
  conTrunk(g, r, H, r0, detail, lean, (y) => {
    const k = Math.min(1, Math.max(0, (y - H * 0.35) / (H * 0.3)));
    return [1 + k * 0.4, 1, 1 - k * 0.22];
  });
  const trunkAt = (y: number) => lean(y / H).setY(y);
  const C = trunkAt(yc + (H - yc) * 0.45);
  const out = (p: V3) => V(p.x - C.x, (p.y - C.y) * 0.7, p.z - C.z).normalize();
  if (detail) for (let i = 0; i < 7; i++) {
    const y = 1.8 + r() * (yc - 2.2), a = r() * Math.PI * 2;
    const d = V(Math.cos(a), -0.15 - r() * 0.3, Math.sin(a)).normalize();
    const b0 = trunkAt(y), l = 0.25 + r() * 0.4;
    g.limb([b0, b0.clone().addScaledVector(d, l)], [0.035, 0.012], 3, () => BRANCH_COL);
  }
  const levels = detail ? 8 : 5;
  for (let lv = 0; lv < levels; lv++) {
    const y = yc + (H - 0.8 - yc) * ((lv + r() * 0.6) / levels);
    const f = (y - yc) / (H - yc);
    const nb = detail ? 3 + Math.floor(r() * 2) : 2 + Math.floor(r() * 2);
    const rot = r() * Math.PI * 2;
    for (let i = 0; i < nb; i++) {
      const a = rot + (i / nb) * Math.PI * 2 + (r() - 0.5) * 0.8;
      const hd = V(Math.cos(a), 0, Math.sin(a));
      const L = pineR(f) * (0.85 + r() * 0.3);
      const pitch = 0.3 + f * 0.55 + (r() - 0.5) * 0.3;
      const b0 = trunkAt(y);
      const path = (t: number) => b0.clone().addScaledVector(hd, L * t * Math.cos(pitch)).addScaledVector(UP, L * t * Math.sin(pitch) - 0.28 * L * t * t);
      const dirAt = (t: number) => path(Math.min(1, t + 0.05)).sub(path(Math.max(0, t - 0.05))).normalize();
      if (detail) g.limb([path(0), path(0.5), path(1)], [0.06 * Math.sqrt(L), 0.035 * Math.sqrt(L), 0.015], 3, () => BRANCH_COL);
      const tint = leafTint(r), hk = 0.6 + 0.4 * f;
      const ts = detail ? [0.5, 0.75, 1] : L > 1.6 ? [0.6, 1] : [1];
      for (const t of ts) {
        const ax = dirAt(t).multiplyScalar(0.5).addScaledVector(UP, 0.75).add(V((r() - 0.5) * 0.3, 0, (r() - 0.5) * 0.3)).normalize();
        const size = (detail ? 1.1 : 1.6) * (0.85 + r() * 0.3) * (0.75 + 0.25 * t);
        g.tuft(path(t), ax, size, r() * Math.PI, TUFT_UV[r() < 0.5 ? 0 : 1], tint, hk * (0.7 + 0.3 * t), out);
      }
      // um galho lateral nos compridos, com tufo na ponta
      if (detail && L > 1.5) {
        const sa = a + (r() < 0.5 ? -1 : 1) * (0.6 + r() * 0.3);
        const sd = V(Math.cos(sa), 0.35, Math.sin(sa)).normalize();
        const sb = path(0.45), se = sb.clone().addScaledVector(sd, L * 0.45);
        g.limb([sb, se], [0.03, 0.012], 3, () => BRANCH_COL);
        const ax = sd.clone().multiplyScalar(0.5).addScaledVector(UP, 0.75).normalize();
        g.tuft(se, ax, 1.0 * (0.85 + r() * 0.3), r() * Math.PI, TUFT_UV[r() < 0.5 ? 0 : 1], leafTint(r), hk * 0.85, out);
      }
    }
  }
  // topo
  const tt = trunkAt(H - 0.6);
  for (let k = 0; k < (detail ? 3 : 2); k++) {
    const ax = V((r() - 0.5) * 0.6, 1, (r() - 0.5) * 0.6).normalize();
    g.tuft(tt, ax, (detail ? 1.2 : 1.6) * (0.9 + r() * 0.2), r() * Math.PI, TUFT_UV[k % 2], leafTint(r), 1, out);
  }
  // de longe, tufos escuros no meio da copa (a rala não vira uma nuvem de tufos soltos). Antes era um miolo sólido,
  // que aparecia como um barril dentro da copa e sumia ao chegar perto
  if (!detail) for (const f of [0.1, 0.45]) {
    g.tuft(trunkAt(yc + f * (H - yc - 1)), V(0, 1, 0), 2.4, f * 7, TUFT_UV[f < 0.3 ? 0 : 1], leafTint(r), 0.6, out);
  }
  return g.build();
}

/** Árvore morta (queimada): tronco torto com raízes e o topo quebrado, galhos nus que se ramificam (alguns partidos),
 *  casca acinzentada com manchas de carvão. */
function deadTree(detail: boolean): THREE.BufferGeometry {
  const g = new TreeGeo(), r = rng(29);
  const H = 8.5;
  const n = detail ? 8 : 4, P: V3[] = [], R: number[] = [], Y: number[] = [];
  const wob = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(() => [(r() - 0.5) * 0.16, (r() - 0.5) * 0.16]);
  for (let i = 0; i < n; i++) {
    const f = i / (n - 1), y = -0.5 + (H + 0.5) * f;
    const w = detail ? wob[i] : [0, 0];
    P.push(V(0.55 * f * f + w[0] * f, y, Math.sin(f * 3) * 0.18 + w[1] * f)); Y.push(y);
    R.push(0.25 * Math.pow(1 - f * 0.78, 1.1) + 0.03 + (y < 0.9 ? 0.2 * Math.pow(1 - (y + 0.5) / 1.4, 2) : 0));
  }
  const ph = r() * 6.28;
  const char = (y: number) => {
    const k = y < 2.6 ? 0.4 + 0.6 * Math.min(1, Math.max(0, (y - 0.8) / 1.8)) : 1;
    return [0.92 * k, 0.9 * k, 0.9 * k];
  };
  g.limb(P, R, detail ? 7 : 5, (i) => char(Y[i]), detail ? (i, a) => {
    const y = Y[i];
    return y > 0.9 ? 1 + 0.06 * Math.sin(a * 3 + i) : 1 + 0.5 * Math.pow(1 - (y + 0.5) / 1.4, 2) * (Math.pow(0.5 + 0.5 * Math.cos(4 * a + ph), 2) - 0.3);
  } : undefined);
  // ponta partida: lasca fina
  const tip = P[n - 1];
  g.limb([tip, tip.clone().add(V(0.08, 0.6, -0.05))], [R[n - 1] * 0.9, 0.012], detail ? 5 : 3, () => char(H));
  const at = (f: number) => {
    const x = f * (n - 1), i = Math.min(n - 2, Math.floor(x));
    return P[i].clone().lerp(P[i + 1], x - i);
  };
  const branch = (p0: V3, d0: V3, len: number, rad: number, depth: number, segs: number) => {
    const pts = [p0.clone()], rads = [rad];
    const d = d0.clone();
    for (let s = 1; s <= segs; s++) {
      d.add(V((r() - 0.5) * 0.7, (r() - 0.35) * 0.5, (r() - 0.5) * 0.7)).normalize();
      pts.push(pts[s - 1].clone().addScaledVector(d, len / segs));
      rads.push(rad * (1 - (s / segs) * 0.65));
    }
    const c = char(p0.y);
    g.limb(pts, rads, depth >= 2 ? (detail ? 5 : 3) : depth === 1 ? 4 : 3, () => c);
    if (depth <= 0 || !detail) return;
    const kids = 2;
    for (let k = 0; k < kids; k++) {
      const s = 1 + Math.floor(r() * segs);
      const base = pts[Math.min(segs, s)];
      const nd = d0.clone().add(V((r() - 0.5) * 1.6, 0.3 + r() * 0.3, (r() - 0.5) * 1.6)).normalize();
      const broken = r() < 0.22;
      branch(base, nd, len * (broken ? 0.22 : 0.5 + r() * 0.15), rads[Math.min(segs, s)] * 0.8, broken ? 0 : depth - 1, broken ? 1 : Math.max(2, segs - 1));
    }
  };
  const nb = detail ? 7 : 4;
  for (let i = 0; i < nb; i++) {
    const f = 0.32 + (i / nb) * 0.58 + (r() - 0.5) * 0.05;
    const a = i * 2.4 + r() * 0.6;
    const d = V(Math.cos(a), 0.45 + r() * 0.6, Math.sin(a)).normalize();
    branch(at(f), d, (2.3 + r() * 1.2) * (1.15 - f * 0.55), 0.1 - f * 0.045, 2, detail ? 3 : 2);
  }
  return g.build();
}

// ---------------- árvores ----------------
interface TreeSet {
  near: THREE.InstancedMesh; far: THREE.InstancedMesh; defs: TreeDef[];
  /** matriz de cada árvore (16 floats cada), calculada uma vez: árvore não se mexe (o balanço é no shader) */
  mats: Float32Array;
  /** altura de cada árvore (m): esfera de corte */
  hs: Float32Array;
  /** qual árvore está em cada vaga de instância (perto/longe) no quadro anterior */
  nearIdx: Int32Array; farIdx: Int32Array;
}

/** Altura sem escala de cada espécie (pinheiro, abeto, morta). */
const TREE_H = [PINE.H, SPRUCE.H, 8.5];
const hash01 = (x: number, z: number) => { const h = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453; return h - Math.floor(h); };

export class Trees {
  readonly group = new THREE.Group();
  private sets: TreeSet[] = [];
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler();
  private readonly s = new THREE.Vector3();
  private readonly p = new THREE.Vector3();
  private readonly frustum = new THREE.Frustum();
  private readonly pv = new THREE.Matrix4();
  private readonly sphere = new THREE.Sphere();
  private readonly mats: THREE.NodeMaterial[];
  nearDist = 70;
  drawDist = 400;
  /** No Mínimo e no Baixo o mapa de sombra só tem gente: árvore não precisa consultá-lo (4 leituras por pixel de folha). */
  set receiveShadow(on: boolean) { for (const s of this.sets) s.near.receiveShadow = s.far.receiveShadow = on; }
  /** árvores perto desenhadas no último quadro (depuração) */
  stats = { near: 0, far: 0 };

  constructor(scene: THREE.Scene, trees: TreeDef[]) {
    // vento: a copa balança mais que o tronco (fase por instância); casca e folhagem juntas. A altura vem da malha crua
    // (positionGeometry): no positionNode o positionLocal já tem a instância aplicada (posição no mundo)
    const h = max(positionGeometry.y, float(0)).div(12);
    const ph = float(instanceIndex).mul(1.618);
    const sway = sin(time.mul(1.1).add(ph)).mul(0.6).add(sin(time.mul(2.3).add(ph.mul(2.0))).mul(0.25)).mul(h.mul(h)).mul(0.35);
    const swayPos = positionLocal.add(vec3(sway, 0, sway.mul(0.6)));
    // carbonizada fora da muralha de fogo; molhada escurece e brilha
    const burnt = burntAt(positionWorld.xz);
    const wetK = mix(float(1), float(0.62), wetness);
    const CHAR = vec3(0.025, 0.022, 0.02);
    const vc = attribute<'vec3'>('color', 'vec3');

    const bs = matSet('bark'), buv = uv(), br = texture(bs.nra, buv);
    // musgo do lado que não pega sol, mais no pé do tronco
    const moss = smoothstep(0.35, 0.8, br.a).mul(smoothstep(3.2, 0.2, positionGeometry.y)).mul(0.5);
    const barkCol = texture(bs.map, buv).rgb.mul(vc).mul(1.35);
    const bark = new LiteMaterial({
      color: mix(mix(barkCol, vec3(0.045, 0.06, 0.022), moss).mul(wetK), CHAR, burnt),
      rough: mix(br.b, float(0.4), wetness), ao: br.a, normal: reliefNormal(br, 1.2), wrap: 0.15, spec: true,
    });
    bark.positionNode = swayPos;

    // folhagem: a luz contorna a copa e atravessa as agulhas (contra o sol a borda da árvore acende)
    const luv = uv();
    const s = texture(tex('conifer_atlas', true, false), luv);
    // longe, as agulhas finas somem no mipmap (o alfa médio cai abaixo do corte): compensa pela área do pixel no uv
    // (limitado: no cartão rasante o mip vai lá em cima e ele viraria uma faixa opaca)
    const mip = clamp(log2(length(dFdx(luv)).mul(length(dFdy(luv))).sqrt().mul(1024)), 0, 4);
    // cartão de perfil some (é fino): sem isso os ramos vistos de lado viram riscos
    const facing = smoothstep(0.06, 0.3, abs(normalFlat.dot(positionViewDirection)));
    // queimada: as agulhas caem (quase todas; sobra um ou outro ramo, sorteado por pedaço de 30 cm)
    const nz = fract(sin(floor(positionWorld.xz.mul(3)).dot(vec2(12.9898, 78.233))).mul(43758.5453));
    const alpha = s.a.mul(mip.mul(0.22).add(1)).mul(facing).mul(float(1).sub(burnt.mul(nz.mul(0.4).add(0.75))));
    // por dentro da copa é mais escuro: a oclusão cresce para perto do tronco e para baixo dos ramos
    const inner = smoothstep(0.0, 0.32, length(positionGeometry.xz).div(max(positionGeometry.y.mul(-0.2).add(3.2), 0.6)));
    const green = s.rgb.mul(vc).mul(wetK);
    const leaf = new LiteMaterial({
      color: vec4(mix(green.mul(vec3(2.1, 1.95, 1.7)), CHAR, burnt), alpha), through: green.mul(vec3(2.0, 1.7, 0.55)).mul(float(1).sub(burnt)),
      // normais da copa (geometria), sem virar no lado de trás do cartão
      normal: normalViewGeometry, wrap: 0.45, ao: inner.mul(0.55).add(0.45), side: THREE.DoubleSide, alphaTest: 0.5,
    });
    // além do balanço, os ramos tremem (mais longe do tronco, mais)
    const flut = sin(time.mul(2.9).add(positionGeometry.x.mul(1.7)).add(positionGeometry.z.mul(1.3)).add(ph)).mul(length(positionGeometry.xz)).mul(0.018);
    leaf.positionNode = swayPos.add(vec3(0, flut, 0));
    leaf.atVertex();
    this.mats = [bark, leaf];

    const groups: TreeDef[][] = [[], [], []];
    for (const t of trees) groups[Math.min(2, t.kind)].push(t);
    const builders = [pine, spruce, deadTree];
    groups.forEach((defs, k) => {
      const near = new THREE.InstancedMesh(builders[k](true), this.mats, Math.max(1, defs.length));
      const far = new THREE.InstancedMesh(builders[k](false), this.mats, Math.max(1, defs.length));
      near.castShadow = true; far.castShadow = false;
      near.frustumCulled = far.frustumCulled = false;
      near.count = far.count = 0;
      this.group.add(near, far);
      const mats = new Float32Array(defs.length * 16), hs = new Float32Array(defs.length);
      defs.forEach((t, i) => {
        // cada uma um pouco mais alta ou baixa e levemente inclinada (a mesma malha não se repete igual)
        const sy = 0.88 + hash01(t.x, t.z) * 0.24, tilt = (hash01(t.z, t.x) - 0.5) * 0.06;
        this.q.setFromEuler(this.e.set(tilt, t.yaw, tilt * 0.7, 'YXZ'));
        this.s.set(t.s, t.s * sy, t.s);
        this.m.compose(this.p.set(t.x, t.y, t.z), this.q, this.s);
        this.m.toArray(mats, i * 16);
        hs[i] = TREE_H[k] * t.s * sy;
      });
      this.sets.push({ near, far, defs, mats, hs, nearIdx: new Int32Array(defs.length).fill(-1), farIdx: new Int32Array(defs.length).fill(-1) });
    });
    this.receiveShadow = realShadow.value > 0;
    scene.add(this.group);
  }

  /** Recalcula as instâncias visíveis (corte por frustum e distância) e o nível de detalhe de cada árvore.
   *  Só copia matrizes (pré-calculadas) para as vagas que mudaram e só manda ao GPU quando algo mudou. */
  update(cam: THREE.PerspectiveCamera) {
    this.pv.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.pv);
    const cp = cam.position;
    const nd2 = this.nearDist * this.nearDist, dd2 = this.drawDist * this.drawDist;
    this.stats.near = this.stats.far = 0;
    for (const set of this.sets) {
      let n = 0, f = 0, dn = false, df = false;
      const na = set.near.instanceMatrix.array as Float32Array, fa = set.far.instanceMatrix.array as Float32Array;
      for (let i = 0; i < set.defs.length; i++) {
        const t = set.defs[i];
        const dx = t.x - cp.x, dz = t.z - cp.z, d2 = dx * dx + dz * dz;
        if (d2 > dd2) continue;
        const h = set.hs[i];
        this.sphere.center.set(t.x, t.y + h * 0.5, t.z); this.sphere.radius = h * 0.55 + 1;
        if (!this.frustum.intersectsSphere(this.sphere)) continue;
        if (d2 < nd2) {
          if (set.nearIdx[n] !== i) { set.nearIdx[n] = i; copy16(na, n, set.mats, i); dn = true; }
          n++;
        } else {
          if (set.farIdx[f] !== i) { set.farIdx[f] = i; copy16(fa, f, set.mats, i); df = true; }
          f++;
        }
      }
      if (n !== set.near.count) { set.near.count = n; dn = true; }
      if (f !== set.far.count) { set.far.count = f; df = true; }
      // tipo de árvore sem nenhuma à vista: sem draw call (nem no mapa de sombra)
      set.near.visible = n > 0; set.far.visible = f > 0;
      if (dn) set.near.instanceMatrix.needsUpdate = true;
      if (df) set.far.instanceMatrix.needsUpdate = true;
      this.stats.near += n; this.stats.far += f;
    }
  }

  dispose() {
    for (const s of this.sets) { s.near.geometry.dispose(); s.far.geometry.dispose(); s.near.dispose(); s.far.dispose(); }
    for (const m of this.mats) m.dispose();
    this.group.removeFromParent();
  }
}
/** Copia a matriz i de src para a vaga n de dst (sem criar um subarray por vaga: girar a câmera trocava centenas) */
function copy16(dst: Float32Array, n: number, src: Float32Array, i: number) {
  const a = n * 16, b = i * 16;
  for (let k = 0; k < 16; k++) dst[a + k] = src[b + k];
}

// ---------------- grama ----------------
/**
 * Tufos de grama morta numa caixa que acompanha a câmera (como a chuva): cada tufo tem uma posição base e
 * "dá a volta" quando a câmera anda. A altura vem da textura de alturas (bilinear na mão, 4 leituras) e a densidade
 * do peso de grama do splat. Longe da câmera o tufo encolhe até sumir.
 */
export class Grass {
  readonly mesh: THREE.Mesh;
  private uCam = uniform(new THREE.Vector3());

  constructor(scene: THREE.Scene, t: Heightfield, heights: THREE.Texture, splat: THREE.Texture, count: number, radius: number) {
    this.count = count;
    // tufo: 3 quads cruzados
    const pos: number[] = [], nor: number[] = [], uvs: number[] = [], base: number[] = [], idx: number[] = [];
    const r = rng(77);
    for (let i = 0; i < count; i++) {
      const bx = r(), bz = r(), seed = r();
      const w = 0.45 + r() * 0.35, hgt = 0.35 + r() * 0.4;
      for (let q = 0; q < 3; q++) {
        const a = (q / 3) * Math.PI + seed * 3;
        const cx = Math.cos(a) * w * 0.5, cz = Math.sin(a) * w * 0.5;
        const o = pos.length / 3;
        // pontas abertas para fora
        pos.push(-cx, 0, -cz, cx, 0, cz, cx * 1.25, hgt, cz * 1.25, -cx * 1.25, hgt, -cz * 1.25);
        for (let v = 0; v < 4; v++) { nor.push(0, 1, 0); base.push(bx, bz, seed); }
        uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
        idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    g.setAttribute('base', new THREE.Float32BufferAttribute(base, 3));
    g.setIndex(idx);
    const b = attribute<'vec3'>('base', 'vec3');
    const box = float(radius * 2);
    const camXZ = vec2(this.uCam.x, this.uCam.z);
    const rel = fract(b.xy.sub(camXZ.div(box))).sub(0.5).mul(box);
    const wp = camXZ.add(rel);
    // altura do terreno: bilinear em 4 amostras (textura float sem filtro)
    const c = t.size / (t.res - 1);
    const gx = wp.x.sub(t.originX).div(c), gz = wp.y.sub(t.originZ).div(c);
    const ix = floor(gx), iz = floor(gz), fx = gx.sub(ix), fz = gz.sub(iz);
    const tuv = (ox: number, oz: number) => vec2(ix.add(ox + 0.5).div(t.res), iz.add(oz + 0.5).div(t.res));
    const h00 = texture(heights, tuv(0, 0)).r, h10 = texture(heights, tuv(1, 0)).r, h01 = texture(heights, tuv(0, 1)).r, h11 = texture(heights, tuv(1, 1)).r;
    const hy = mix(mix(h00, h10, fx), mix(h01, h11, fx), fz);
    const suv = vec2(wp.x.sub(t.originX).div(t.size), wp.y.sub(t.originZ).div(t.size)).mul((t.res - 1) / t.res).add(0.5 / t.res);
    const sp = texture(splat, suv);
    const dens = smoothstep(0.32, 0.55, sp.g.sub(sp.b.mul(0.8)).sub(sp.a.mul(0.6)));
    const d = rel.length();
    const fade = smoothstep(radius * 0.98, radius * 0.6, d);
    const scale = dens.mul(fade).mul(b.z.mul(0.5).add(0.75)).mul(float(1).sub(burntAt(wp)));
    const sway = sin(time.mul(1.7).add(b.x.mul(60))).mul(0.06).mul(positionLocal.y);
    const card = texture(tex('grass_card', true, false), uv());
    // o pé do tufo tem a cor do chão naquele ponto (as mesmas manchas) e a ponta clareia: o capim some no campo ao longe
    // sem uma linha onde ele acaba
    const patch = groundPatch(texture(tex('noise_rgba'), wp.div(GROUND_PATCH)).level(int(0)));
    const place = varying(vec3(0.185, 0.155, 0.076).mul(patch.green).mul(patch.tone).mul(mix(float(0.8), float(1.15), b.z)).mul(mix(float(1), float(0.62), wetness)));
    const blade = place.mul(card.g.mul(2.6).add(0.25)).mul(uv().y.mul(1.1).add(0.55));
    const mat = new LiteMaterial({
      color: vec4(blade, card.a), through: blade.mul(vec3(0.95, 0.95, 0.6)).mul(uv().y),
      // normal sempre para cima (em espaço de vista): o tufo pega a luz como o chão, sem face preta de costas
      normal: cameraViewMatrix.mul(vec4(0, 1, 0, 0)).xyz.normalize(), wrap: 0.3, ao: clamp(uv().y.mul(0.65).add(0.4), 0, 1),
      side: THREE.DoubleSide, alphaTest: 0.5,
    });
    mat.atVertex(wp);
    mat.userData.oneTap = true;
    mat.positionNode = vec3(wp.x.add(positionLocal.x.mul(scale)).add(sway), hy.add(positionLocal.y.mul(scale)).sub(0.03), wp.y.add(positionLocal.z.mul(scale)).add(sway.mul(0.5)));
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = true;
    scene.add(this.mesh);
  }

  update(cam: THREE.Vector3) { this.uCam.value.copy(cam); }

  /** Quantos tufos desenhar (até os que foram criados): o preset que desce no meio da partida afina a grama na hora.
   *  As posições são sorteadas, então os primeiros n tufos cobrem a área toda, só mais ralos. */
  setCount(n: number) {
    this.mesh.geometry.setDrawRange(0, Math.max(0, Math.min(n, this.count)) * 18);
    this.mesh.visible = n > 0;
  }
  private count = 0;

  dispose() { this.mesh.geometry.dispose(); (this.mesh.material as THREE.Material).dispose(); this.mesh.removeFromParent(); }
}
