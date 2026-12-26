// Luz assada no carregamento: um mapa do mundo visto de cima com a sombra do sol (penumbra que abre com a distância),
// a oclusão do céu e o clarão das tochas. O sol/lua do mapa não anda e o cenário não se mexe: a conta que um PC fraco
// não aguenta por quadro é feita uma vez só, e o preset Mínimo ganha sombra macia com UMA leitura de textura por pixel.
// Puro (sem three/DOM): os testes rodam no Node. O lado da GPU está em light.ts.
import type { Heightfield, LightDef, StaticBox, TreeDef, WorldDef } from '../sim/world/types.ts';
import { heightAt } from '../sim/world/terrain.ts';

export interface BakeArea { x0: number; z0: number; size: number; res: number }

export interface LightBake extends BakeArea {
  /** altura (m, absoluta) acima da qual o sol bate neste ponto: sombra em parede, árvore e gente */
  top: Float32Array;
  /** 0..1: quanto do sol chega ao chão */
  vis: Float32Array;
  /** 0..1: quanto do céu o chão enxerga */
  ao: Float32Array;
  /** clarão quente espalhado das tochas (o que as três mais fortes de cada célula não cobrem) */
  torch: Float32Array;
}

/** As três tochas mais fortes de cada célula (índice + 1 no vetor de luzes; 0 = nenhuma). RGBA, A sem uso. */
export interface TorchGrid { x0: number; z0: number; size: number; res: number; idx: Uint8Array }

export interface Vec3 { x: number; y: number; z: number }

/** Sombra que passa luz: copa de árvore, cerca, telhado queimado. */
const PARTIAL: Record<string, number> = { fence: 0.45, charred: 0.45, portcullis: 0.6 };
/** Não faz sombra no mapa (chão, ou pequeno/fino demais para o texel). */
const SKIP = new Set(['ground', 'floor', 'doorframe', 'gallows', 'log', 'lootbox']);
/** Altura sem escala e raio da copa por espécie (pinheiro, abeto, morta): ver vegetation.ts. */
const TREE = [{ h: 11, r: 2.5, op: 0.8 }, { h: 13.5, r: 2.5, op: 0.85 }, { h: 7.5, r: 0.9, op: 0.35 }];

/** Raio de alcance (m) de uma luz de intensidade I (a mesma conta do shader: ver light.ts). */
export const torchRange = (I: number) => Math.sqrt(3.6 * I);
/** Força da luz a d² metros quadrados (sem o ângulo): cai com a distância e some no alcance. */
export function torchFalloff(I: number, d2: number): number {
  const w = 1 - d2 / (3.6 * I);
  return w <= 0 ? 0 : (I / (d2 + 0.4)) * w * w;
}

/** Área assada: o vale inteiro ou, nos mapas planos, o quadrado que cobre as construções e as luzes. */
export function bakeArea(w: WorldDef, res = 1024): BakeArea {
  if (w.terrain) return { x0: w.terrain.originX, z0: w.terrain.originZ, size: w.terrain.size, res };
  let x0 = -8, x1 = 8, z0 = -8, z1 = 8;
  for (const s of w.statics) {
    if (s.tag === 'ground') continue;
    const r = Math.hypot(s.half.x, s.half.z);
    const ex = Math.min(r, isYawed(s) ? r : s.half.x), ez = Math.min(r, isYawed(s) ? r : s.half.z);
    x0 = Math.min(x0, s.pos.x - ex); x1 = Math.max(x1, s.pos.x + ex); z0 = Math.min(z0, s.pos.z - ez); z1 = Math.max(z1, s.pos.z + ez);
  }
  const size = Math.max(x1 - x0, z1 - z0) + 10;
  return { x0: (x0 + x1 - size) / 2, z0: (z0 + z1 - size) / 2, size, res: Math.min(res, 512) };
}
const isYawed = (s: StaticBox) => Math.abs(s.rot.y) > 1e-4;

interface Occluders { ground: Float32Array; solid: Float32Array; base: Float32Array; part: Float32Array; op: Float32Array }
const NONE = -1e6;

/** Alturas por texel: chão, topo/base do que é sólido e topo/opacidade do que deixa passar luz. */
export function rasterize(w: WorldDef, a: BakeArea, trees: TreeDef[] = w.trees ?? []): Occluders {
  const N = a.res, c = a.size / N, n2 = N * N;
  const ground = new Float32Array(n2), solid = new Float32Array(n2).fill(NONE), base = new Float32Array(n2).fill(-NONE);
  const part = new Float32Array(n2).fill(NONE), op = new Float32Array(n2);
  const t = w.terrain;
  if (t) fillGround(ground, a, t);
  for (const s of w.statics) {
    if (s.tag === 'ground') continue;
    const floor = s.tag === 'floor';
    if (!floor && SKIP.has(s.tag)) continue;
    const yaw = 2 * Math.atan2(s.rot.y, s.rot.w), cs = Math.cos(yaw), sn = Math.sin(yaw);
    let hx = s.half.x, hz = s.half.z, y1 = s.pos.y + s.half.y;
    const y0 = s.pos.y - s.half.y;
    // telhado de duas águas: a caixa da sim é só a laje; a cumeeira fica acima (ver worldview.ts)
    const gable = s.tag === 'roof' && w.name !== 'courtyard' ? Math.tan(0.62) * Math.min(hx, hz) : 0;
    if (s.tag === 'belfry') y1 += 3;
    const ext = Math.hypot(hx, hz) + c;
    const i0 = Math.max(0, Math.floor((s.pos.x - ext - a.x0) / c)), i1 = Math.min(N - 1, Math.ceil((s.pos.x + ext - a.x0) / c));
    const j0 = Math.max(0, Math.floor((s.pos.z - ext - a.z0) / c)), j1 = Math.min(N - 1, Math.ceil((s.pos.z + ext - a.z0) / c));
    const k = PARTIAL[s.tag];
    // fino demais para o texel: cobre menos de um quarto dele e não entra
    const cover = Math.min(1, (2 * hx) / c) * Math.min(1, (2 * hz) / c);
    if (cover < 0.22) continue;
    hx = Math.max(hx, c * 0.5); hz = Math.max(hz, c * 0.5);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const dx = a.x0 + (i + 0.5) * c - s.pos.x, dz = a.z0 + (j + 0.5) * c - s.pos.z;
      const lx = dx * cs - dz * sn, lz = dx * sn + dz * cs;
      if (Math.abs(lx) > hx || Math.abs(lz) > hz) continue;
      const q = j * N + i;
      if (floor) { ground[q] = Math.max(ground[q], y1); continue; }
      const top = gable ? y1 + gable * (1 - Math.abs(hx >= hz ? lz / hz : lx / hx)) : y1;
      if (k) { if (top > part[q]) { part[q] = top; op[q] = k; } continue; }
      if (top > solid[q]) solid[q] = top;
      if (y0 < base[q]) base[q] = y0;
    }
  }
  for (const tr of trees) {
    const T = TREE[Math.min(2, tr.kind)], R = T.r * tr.s, H = T.h * tr.s;
    const i0 = Math.max(0, Math.floor((tr.x - R - a.x0) / c)), i1 = Math.min(N - 1, Math.ceil((tr.x + R - a.x0) / c));
    const j0 = Math.max(0, Math.floor((tr.z - R - a.z0) / c)), j1 = Math.min(N - 1, Math.ceil((tr.z + R - a.z0) / c));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const d = Math.hypot(a.x0 + (i + 0.5) * c - tr.x, a.z0 + (j + 0.5) * c - tr.z) / R;
      if (d >= 1) continue;
      const q = j * N + i, top = tr.y + H * (1 - d * 0.92);
      if (top > part[q]) { part[q] = top; op[q] = T.op; }
    }
  }
  return { ground, solid, base, part, op };
}

/** Altura do terreno em cada texel (as linhas do heightfield interpoladas em ordem: ~8× mais rápido que heightAt). */
function fillGround(out: Float32Array, a: BakeArea, t: Heightfield) {
  const N = a.res, c = a.size / N;
  if (a.x0 !== t.originX || a.z0 !== t.originZ || a.size !== t.size) {
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) out[j * N + i] = heightAt(t, a.x0 + (i + 0.5) * c, a.z0 + (j + 0.5) * c);
    return;
  }
  const m = t.res - 1, k = m / N, H = t.heights, r = t.res;
  for (let j = 0; j < N; j++) {
    const gz = (j + 0.5) * k, iz = Math.min(m - 1, Math.floor(gz)), fz = gz - iz;
    for (let i = 0; i < N; i++) {
      const gx = (i + 0.5) * k, ix = Math.min(m - 1, Math.floor(gx)), fx = gx - ix, o = iz * r + ix;
      const h00 = H[o], h11 = H[o + r + 1];
      out[j * N + i] = fz >= fx ? h00 + (h11 - H[o + r]) * fx + (H[o + r] - h00) * fz : h00 + (H[o + 1] - h00) * fx + (h11 - H[o + 1]) * fz;
    }
  }
}

/** Direções dentro do disco do sol (graus): a média delas é a penumbra. */
const DISC = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, -0.7], [0.7, -0.7], [-0.7, 0.7]];

/**
 * Sombra do sol: para cada direção do disco, varre o mapa em linhas paralelas à luz levando a altura da sombra
 * (desce com a inclinação do sol, sobe em cada obstáculo). Custo linear no número de texels, não importa o
 * comprimento da sombra. Duas camadas: a sólida e a que deixa passar luz (copas).
 */
export function sweepSun(o: Occluders, a: BakeArea, sun: Vec3, softDeg = 1.6, rays = DISC.length): { vis: Float32Array; top: Float32Array } {
  const N = a.res, n2 = N * N, c = a.size / N;
  const sumV = new Float32Array(n2), sumT = new Float32Array(n2);
  const az0 = Math.atan2(sun.z, sun.x), el0 = Math.atan2(sun.y, Math.hypot(sun.x, sun.z));
  // a varredura anda no eixo dominante da luz; se for o x, transpõe (o laço de dentro fica contíguo na memória)
  const xMajor = Math.abs(sun.x) >= Math.abs(sun.z);
  const G = xMajor ? transpose(o.ground, N) : o.ground, S = xMajor ? transpose(o.solid, N) : o.solid;
  const P = xMajor ? transpose(o.part, N) : o.part, K = xMajor ? transpose(o.op, N) : o.op;
  const off = new Int32Array(N);
  const D = DISC.slice(0, rays), soft = (softDeg * Math.PI) / 180;
  for (const [ea, ee] of D) {
    const az = az0 + (ea * soft) / Math.max(0.3, Math.cos(el0)), el = Math.max(0.05, el0 + ee * soft);
    // para onde a sombra vai
    const dx = -Math.cos(az), dz = -Math.sin(az);
    const dm = xMajor ? dx : dz, dn = xMajor ? dz : dx;
    const slope = dn / Math.abs(dm), step = c * Math.hypot(1, slope), dh = step * Math.tan(el);
    let lo = 0, hi = 0;
    for (let n = 0; n < N; n++) { off[n] = Math.round(slope * n); if (off[n] < lo) lo = off[n]; if (off[n] > hi) hi = off[n]; }
    const nl = N + hi - lo;
    const hs = new Float32Array(nl).fill(NONE), hp = new Float32Array(nl).fill(NONE), kp = new Float32Array(nl);
    // meia faixa de altura em que a sombra passa de cheia a nenhuma: abre com a distância do obstáculo, para as poucas
    // direções do disco emendarem uma na outra (sem isso a sombra da montanha saía em degraus)
    const age = new Float32Array(nl), agp = new Float32Array(nl), open = step * soft * 0.55;
    for (let n = 0; n < N; n++) {
      const row = (dm > 0 ? n : N - 1 - n) * N;
      const base = hi - off[n]; // linha l = j - off[n] + hi: sempre ≥ 0
      for (let j = 0; j < N; j++) {
        const q = row + j, l = j + base, g = G[q];
        const s = hs[l] - dh, p = hp[l] - dh;
        const w = 0.25 + age[l] * open, wp = 0.25 + agp[l] * open;
        let v = (g + w - s) / (2 * w);
        v = v < 0 ? 0 : v > 1 ? 1 : v;
        let u = (g + wp - p) / (2 * wp);
        u = u < 0 ? 0 : u > 1 ? 1 : u;
        if (u < 1) v *= 1 - kp[l] * (1 - u);
        sumV[q] += v;
        const lowest = g - 2, tp = s > p ? s : p;
        sumT[q] += tp > lowest ? tp : lowest;
        // o próprio terreno faz sombra meio metro mais baixo: sem isso a ladeira suave se sombreava
        // (e a laje do piso, que é uma caixa com o topo no chão, tirava 11% do sol do pátio inteiro)
        const own = S[q] > g + 0.02 ? S[q] : g - 0.5;
        if (s > own) { hs[l] = s; age[l]++; } else { hs[l] = own; age[l] = 0; }
        if (P[q] > p) { hp[l] = P[q]; kp[l] = K[q]; agp[l] = 0; } else { hp[l] = p; agp[l]++; }
      }
    }
  }
  const inv = 1 / D.length;
  for (let q = 0; q < n2; q++) { sumV[q] *= inv; sumT[q] *= inv; }
  return { vis: xMajor ? transpose(sumV, N) : sumV, top: xMajor ? transpose(sumT, N) : sumT };
}

function transpose(f: Float32Array, N: number): Float32Array {
  const out = new Float32Array(N * N), B = 32;
  for (let jj = 0; jj < N; jj += B) for (let ii = 0; ii < N; ii += B) {
    const jm = Math.min(N, jj + B), im = Math.min(N, ii + B);
    for (let j = jj; j < jm; j++) for (let i = ii; i < im; i++) out[i * N + j] = f[j * N + i];
  }
  return out;
}

const DIRS = Array.from({ length: 8 }, (_, k) => [Math.cos((k / 8) * Math.PI * 2 + 0.2), Math.sin((k / 8) * Math.PI * 2 + 0.2)]);

/**
 * Quanto do céu cada ponto do chão enxerga: em 8 direções, o horizonte mais alto entre algumas distâncias.
 * `div`: assa em resolução menor (a oclusão é macia) e interpola. Nunca abaixo de `floor`: lugar fechado continua legível.
 */
export function bakeAO(o: Occluders, a: BakeArea, div = 2, floor = 0.34): Float32Array {
  const N = a.res, M = Math.floor(N / div), c = a.size / M;
  const g = new Float32Array(M * M), h = new Float32Array(M * M), covered = new Uint8Array(M * M);
  for (let j = 0; j < M; j++) for (let i = 0; i < M; i++) {
    const q = (j * div + (div >> 1)) * N + i * div + (div >> 1), k = j * M + i;
    g[k] = o.ground[q];
    // copa: tapa em parte
    const p = o.part[q] > g[k] ? g[k] + (o.part[q] - g[k]) * o.op[q] * 0.55 : NONE;
    h[k] = Math.max(g[k], o.solid[q], p);
    covered[k] = o.solid[q] > g[k] + 1 && o.base[q] > g[k] + 1 ? 1 : 0;
  }
  // anéis de distância (de 1 texel até ~40 m): perto pega a quina da parede, longe pega o vale. Cada anel lê as alturas
  // borradas na proporção da distância (senão cada parede reta deixava degraus no chão)
  const rings: { h: Float32Array; o: { i: number; j: number; inv: number }[] }[] = [];
  for (let d = 1; d * c < 45 && d < M / 4; d *= 2) {
    const r = Math.round(d * 0.45);
    rings.push({
      h: r ? boxBlur(h, M, r) : h,
      o: DIRS.map(([x, z]) => { const i = Math.round(x * d), j = Math.round(z * d); return { i, j, inv: 1 / Math.max(c, Math.hypot(i, j) * c) }; }),
    });
  }
  const ao = new Float32Array(M * M), nr = rings.length;
  for (let j = 0; j < M; j++) for (let i = 0; i < M; i++) {
    const k = j * M + i, y = g[k] + 0.12;
    let occ = 0;
    for (let d = 0; d < 8; d++) {
      let t = 0;
      for (let s = 0; s < nr; s++) {
        const f = rings[s].o[d], ii = i + f.i, jj = j + f.j;
        if (ii < 0 || jj < 0 || ii >= M || jj >= M) break;
        const v = (rings[s].h[jj * M + ii] - y) * f.inv;
        if (v > t) t = v;
      }
      occ += (t * t) / (1 + t * t);
    }
    let v = 1 - occ / 8;
    if (covered[k]) v *= 0.55;
    ao[k] = Math.max(floor, Math.min(1, v));
  }
  return div === 1 ? ao : upsample(blur3(ao, M), M, N);
}

/** Média numa janela quadrada de raio r (duas passadas de soma corrida: o custo não depende do raio). */
function boxBlur(f: Float32Array, M: number, r: number): Float32Array {
  const pass = (src: Float32Array): Float32Array => {
    const out = new Float32Array(M * M), k = 1 / (2 * r + 1);
    for (let j = 0; j < M; j++) {
      const o = j * M;
      let s = 0;
      for (let i = -r; i <= r; i++) s += src[o + Math.max(0, Math.min(M - 1, i))];
      // sai transposta: a segunda passada volta ao normal
      for (let i = 0; i < M; i++) { out[i * M + j] = s * k; s += src[o + Math.min(M - 1, i + r + 1)] - src[o + Math.max(0, i - r)]; }
    }
    return out;
  };
  return pass(pass(f));
}

function blur3(f: Float32Array, M: number): Float32Array {
  const out = new Float32Array(M * M);
  for (let j = 0; j < M; j++) for (let i = 0; i < M; i++) {
    const a = Math.max(0, i - 1), b = Math.min(M - 1, i + 1), c = Math.max(0, j - 1) * M, d = Math.min(M - 1, j + 1) * M, k = j * M;
    out[k + i] = f[k + i] * 0.4 + (f[k + a] + f[k + b] + f[c + i] + f[d + i]) * 0.15;
  }
  return out;
}

/** Interpola um mapa M×M para N×N (centros de texel alinhados). */
function upsample(f: Float32Array, M: number, N: number): Float32Array {
  const out = new Float32Array(N * N), k = M / N;
  for (let j = 0; j < N; j++) {
    const y = Math.max(0, Math.min(M - 1.001, (j + 0.5) * k - 0.5)), j0 = Math.floor(y), fy = y - j0;
    for (let i = 0; i < N; i++) {
      const x = Math.max(0, Math.min(M - 1.001, (i + 0.5) * k - 0.5)), i0 = Math.floor(x), fx = x - i0, q = j0 * M + i0;
      out[j * N + i] = (f[q] * (1 - fx) + f[q + 1] * fx) * (1 - fy) + (f[q + M] * (1 - fx) + f[q + M + 1] * fx) * fy;
    }
  }
  return out;
}

/** A luz `l` chega ao ponto (x, y, z)? Anda no mapa de sólidos entre os dois (sem contar o entorno da própria tocha). */
export function lightReaches(o: Occluders, a: BakeArea, l: LightDef, x: number, y: number, z: number): boolean {
  // tocha e janela presas na parede só iluminam para a frente
  if ((l.kind === 'torch' || l.kind === 'window') && l.facing !== undefined) {
    if ((x - l.pos.x) * Math.sin(l.facing) + (z - l.pos.z) * Math.cos(l.facing) < -0.45) return false;
  }
  const N = a.res, c = a.size / N;
  const dx = l.pos.x - x, dy = l.pos.y - y, dz = l.pos.z - z, d = Math.hypot(dx, dz);
  const n = Math.ceil(d / Math.max(0.35, c * 0.8));
  for (let s = 1; s < n; s++) {
    const t = s / n;
    if (t * d < 0.5 || (1 - t) * d < 1.0) continue;
    const i = Math.floor((x + dx * t - a.x0) / c), j = Math.floor((z + dz * t - a.z0) / c);
    if (i < 0 || j < 0 || i >= N || j >= N) continue;
    const q = j * N + i, h = y + dy * t;
    if (o.solid[q] > h + 0.05 && o.base[q] < h) return false;
  }
  return true;
}

/**
 * Tochas: em cada célula, as três mais fortes que a alcançam (o shader calcula a luz delas por pixel, com o relevo da
 * pedra), e o que sobra, junto com o rebatido, vira um clarão macio no mapa de luz.
 */
export function bakeTorches(o: Occluders, a: BakeArea, lights: LightDef[]): { grid: TorchGrid; glow: Float32Array } {
  const cell = Math.max(0.4, a.size / 512), M = Math.max(8, Math.min(512, Math.round(a.size / cell))), c = a.size / M;
  const idx = new Uint8Array(M * M * 4), power = new Float32Array(M * M * 3), rest = new Float32Array(M * M);
  const N = a.res, k = N / M;
  lights.slice(0, 255).forEach((l, li) => {
    const R = torchRange(l.intensity), I = l.intensity;
    const i0 = Math.max(0, Math.floor((l.pos.x - R - a.x0) / c)), i1 = Math.min(M - 1, Math.floor((l.pos.x + R - a.x0) / c));
    const j0 = Math.max(0, Math.floor((l.pos.z - R - a.z0) / c)), j1 = Math.min(M - 1, Math.floor((l.pos.z + R - a.z0) / c));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const x = a.x0 + (i + 0.5) * c, z = a.z0 + (j + 0.5) * c;
      const q = Math.min(N - 1, Math.floor((j + 0.5) * k)) * N + Math.min(N - 1, Math.floor((i + 0.5) * k));
      const g = o.ground[q];
      const d2 = (l.pos.x - x) ** 2 + (l.pos.y - g - 0.8) ** 2 + (l.pos.z - z) ** 2;
      const p = torchFalloff(I, d2);
      if (p < 0.02) continue;
      // célula cortada por uma parede: vale se algum canto dela enxerga a luz
      let sees = lightReaches(o, a, l, x, g + 0.8, z);
      for (let s = 0; s < 4 && !sees; s++) sees = lightReaches(o, a, l, x + ((s & 1) - 0.5) * c * 0.9, g + 0.8, z + ((s >> 1) - 0.5) * c * 0.9);
      if (!sees) continue;
      const m = j * M + i;
      rest[m] += (I * 0.05) / (d2 + 7) * (p > 0 ? 1 : 0);
      // entra na lista ordenada das três mais fortes; quem cai fora soma no clarão
      let v = p, id = li + 1;
      for (let s = 0; s < 3; s++) if (v > power[m * 3 + s]) {
        const pv = power[m * 3 + s], pi = idx[m * 4 + s];
        power[m * 3 + s] = v; idx[m * 4 + s] = id;
        v = pv; id = pi;
      }
      rest[m] += v * 0.35;
    }
  });
  return { grid: { x0: a.x0, z0: a.z0, size: a.size, res: M, idx }, glow: upsample(blur3(rest, M), M, N) };
}

/** Borda do mapa: fora dele vale a borda repetida, então ela fica sem sombra. */
function openBorder(b: LightBake) {
  const N = b.res;
  for (let k = 0; k < N; k++) for (const q of [k, (N - 1) * N + k, k * N, k * N + N - 1]) { b.vis[q] = 1; b.top[q] = -500; b.ao[q] = 1; b.torch[q] = 0; }
}

/** Assa tudo para um mundo. `sun`: direção para o sol/lua (não precisa ser unitária). */
export function bakeLight(w: WorldDef, sun: Vec3, opts: { res?: number; rays?: number } = {}): { map: LightBake; grid: TorchGrid } {
  const a = bakeArea(w, opts.res);
  const o = rasterize(w, a);
  const { vis, top } = sweepSun(o, a, sun, w.terrain ? 1.6 : 1.1, opts.rays);
  const ao = bakeAO(o, a, 2);
  const { grid, glow } = bakeTorches(o, a, w.lights);
  const map: LightBake = { ...a, vis, top, ao, torch: glow };
  if (!w.terrain) openBorder(map);
  return { map, grid };
}

/** Leitura bilinear do mapa na CPU (testes e quem precisar saber se um ponto está na sombra). */
export function sampleBake(b: LightBake, x: number, z: number): { top: number; vis: number; ao: number; torch: number } {
  const N = b.res, u = Math.max(0, Math.min(N - 1.001, ((x - b.x0) / b.size) * N - 0.5)), v = Math.max(0, Math.min(N - 1.001, ((z - b.z0) / b.size) * N - 0.5));
  const i = Math.floor(u), j = Math.floor(v), fx = u - i, fy = v - j, q = j * N + i;
  const s = (f: Float32Array) => (f[q] * (1 - fx) + f[q + 1] * fx) * (1 - fy) + (f[q + N] * (1 - fx) + f[q + N + 1] * fx) * fy;
  return { top: s(b.top), vis: s(b.vis), ao: s(b.ao), torch: s(b.torch) };
}
