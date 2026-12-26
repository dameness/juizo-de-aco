// Gera texturas procedurais tileáveis (albedo sRGB; relevo + rugosidade + AO num arquivo só) em public/assets/gen/.
// Substitui os CC0 do Poly Haven enquanto o host não estiver liberado na nuvem.
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { join } from 'node:path';
import { encodePNG } from './lib/png.ts';
import { fbm2, hashFloat, noise2, ridged2, worley2 } from '../src/sim/noise.ts';

const OUT = 'public/assets/gen';
const force = process.argv.includes('--force');
const VERSION = 'tex-v9';

type Field = Float32Array;
const clamp = (v: number, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const toSRGB = (c: number) => { c = clamp(c); return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055; };

interface Mat {
  N: number;
  h: Field; // altura 0..1
  r: Field; g: Field; b: Field; // albedo linear
  rough: Field; metal?: Field; ao?: Field;
  normalStrength: number;
}

/** Ruído que dá a volta na textura: o tamanho da célula (px) é arredondado para caber um número inteiro de vezes. Com
 *  período quebrado (512/24…) a borda não emendava e o chão, o reboco e o couro mostravam a grade da repetição. */
const cells = (N: number, cell: number) => Math.max(1, Math.round(N / cell));
function tfbm(N: number, x: number, y: number, cell: number, oct: number, seed: number): number {
  const p = cells(N, cell), k = p / N;
  return fbm2(x * k, y * k, oct, seed, p);
}
function tridge(N: number, x: number, y: number, cell: number, oct: number, seed: number): number {
  const p = cells(N, cell), k = p / N;
  return ridged2(x * k, y * k, oct, seed, p);
}

function newField(N: number, fn?: (x: number, y: number) => number): Field {
  const f = new Float32Array(N * N);
  if (fn) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) f[y * N + x] = fn(x, y);
  return f;
}

const q4 = (v: number) => Math.min(255, Math.round(v / 4) * 4);

/** Inclinação (x, y do normal tangente, -1..1) da altura no texel (x, y), com a textura dando a volta. */
function slopeN(h: Field, N: number, x: number, y: number, k: number): [number, number] {
  const hx = h[y * N + ((x + 1) % N)] - h[y * N + ((x - 1 + N) % N)];
  const hy = h[((y + 1) % N) * N + x] - h[((y - 1 + N) % N) * N + x];
  const nx = -hx * k, ny = hy * k, l = Math.hypot(nx, ny, 1);
  return [nx / l, ny / l];
}

/**
 * Cor (sRGB) em _albedo e, em _nra, o normal (só xy: o z sai da conta no shader), a rugosidade e a AO. Uma leitura de
 * textura no lugar de duas (normal + ORM): é o que paga o mapa de normal nos presets baixos.
 */
function writeMat(name: string, m: Mat) {
  const { N } = m;
  const alb = new Uint8Array(N * N * 3), nra = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x;
    alb[i * 3] = toSRGB(m.r[i]) * 255; alb[i * 3 + 1] = toSRGB(m.g[i]) * 255; alb[i * 3 + 2] = toSRGB(m.b[i]) * 255;
    const [nx, ny] = slopeN(m.h, N, x, y, m.normalStrength);
    // passos de 4: não se vê a diferença e o arquivo cai para quase a metade
    nra[i * 4] = q4((nx * 0.5 + 0.5) * 255); nra[i * 4 + 1] = q4((ny * 0.5 + 0.5) * 255);
    nra[i * 4 + 2] = q4(clamp(m.rough[i]) * 255); nra[i * 4 + 3] = Math.max(1, q4(clamp(m.ao ? m.ao[i] : 1) * 255));
  }
  writeFileSync(join(OUT, `${name}_albedo.png`), encodePNG(N, N, alb, 3));
  writeFileSync(join(OUT, `${name}_nra.png`), encodePNG(N, N, nra, 4));
}

/** Campo esticado para 0..1 entre os percentis 1 e 99. */
function normalized(f: Field): Field {
  const s = Float32Array.from(f).sort(), lo = s[Math.floor(s.length * 0.01)], hi = s[Math.floor(s.length * 0.99)];
  return f.map((v) => clamp((v - lo) / Math.max(1e-6, hi - lo)));
}

/**
 * Terreno: os quatro chãos em duas texturas. terrain_detail = altura/claridade da lama, da grama, da pedra e da cinza
 * (um canal cada; a cor sai de uma rampa de dois tons no shader); terrain_normal = relevo do chão macio (RG) e da pedra (BA).
 * O chão é o que mais cobre a tela: 2 leituras no lugar de 4 a 12.
 */
function terrainPack(N: number) {
  const M = mud(N), G = grassDead(N), R = rock(N), A = ash(N);
  const lum = (m: Mat) => normalized(m.r.map((v, i) => v * 0.3 + m.g[i] * 0.6 + m.b[i] * 0.1));
  const lm = lum(M), lg = lum(G), lr = lum(R), la = lum(A), hm = normalized(M.h), hg = normalized(G.h), hr = normalized(R.h), ha = normalized(A.h);
  const det = new Uint8Array(N * N * 4), nor = new Uint8Array(N * N * 4);
  const soft = newField(N, (x, y) => { const i = y * N + x; return hm[i] * 0.55 + hg[i] * 0.3 + ha[i] * 0.15; });
  const enc = (v: number) => q4((v * 0.5 + 0.5) * 255);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x;
    det[i * 4] = (hm[i] * 0.6 + lm[i] * 0.4) * 255; det[i * 4 + 1] = (hg[i] * 0.35 + lg[i] * 0.65) * 255;
    det[i * 4 + 2] = (hr[i] * 0.15 + lr[i] * 0.85) * 255; det[i * 4 + 3] = Math.max(1, (ha[i] * 0.4 + la[i] * 0.6) * 255);
    const s = slopeN(soft, N, x, y, 3.2), r = slopeN(R.h, N, x, y, R.normalStrength);
    nor[i * 4] = enc(s[0]); nor[i * 4 + 1] = enc(s[1]); nor[i * 4 + 2] = enc(r[0]); nor[i * 4 + 3] = Math.max(1, enc(r[1]));
  }
  writeFileSync(join(OUT, 'terrain_detail.png'), encodePNG(N, N, det, 4));
  writeFileSync(join(OUT, 'terrain_normal.png'), encodePNG(N, N, nor, 4));
}

/** AO de cavidade a partir da altura (média local). */
function cavityAO(h: Field, N: number, radius: number, strength: number): Field {
  const ao = newField(N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let s = 0, c = 0;
    for (let j = -radius; j <= radius; j += Math.max(1, radius >> 1)) for (let i = -radius; i <= radius; i += Math.max(1, radius >> 1)) {
      s += h[((y + j + N) % N) * N + ((x + i + N) % N)]; c++;
    }
    ao[y * N + x] = clamp(1 - Math.max(0, s / c - h[y * N + x]) * strength);
  }
  return ao;
}

// ---------------- materiais ----------------
function stoneWall(N: number): Mat {
  const rows = 4, rowH = N / rows;
  const h = newField(N), r = newField(N), g = newField(N), b = newField(N), rough = newField(N);
  // limites dos blocos por fileira (periódico)
  const rowsCuts: number[][] = [];
  for (let row = 0; row < rows; row++) {
    // 2 ou 3 blocos que somam exatamente a largura: sem a lasca que sobrava na emenda
    const w = Array.from({ length: 2 + (row % 2) }, (_, k) => 0.7 + hashFloat(row, k + 1) * 0.6), sum = w.reduce((a, b) => a + b, 0);
    const cuts = [hashFloat(row, 7) * rowH];
    for (const k of w) cuts.push(cuts[cuts.length - 1] + (k / sum) * N);
    rowsCuts.push(cuts);
  }
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const row = Math.floor(y / rowH), ly = y - row * rowH;
    const cuts = rowsCuts[row];
    let k = 0; let px = x; if (px < cuts[0]) px += N;
    while (k < cuts.length - 2 && cuts[k + 1] <= px) k++;
    const x0 = cuts[k], x1 = cuts[k + 1];
    const dx = Math.min(px - x0, x1 - px), dy = Math.min(ly, rowH - ly);
    const jag = tfbm(N, x, y, 24, 3, 11) * 4;
    const edge = Math.min(dx, dy) + jag;
    const id = row * 131 + k;
    const blockTint = hashFloat(id, 3);
    const surf = tfbm(N, x, y, 40, 5, 5) * 0.5 + tfbm(N, x, y, 6, 3, 9) * 0.15;
    const crack = smooth(0.92, 0.985, ridged2(px / 90 + id, y / 90, 4, 21, 0)) * 0.6;
    const bevel = smooth(2, 13, edge);
    const isMortar = edge < 3.5 ? 1 : 0;
    const height = isMortar ? 0.05 + tfbm(N, x, y, 8, 2, 4) * 0.04 : 0.35 + bevel * 0.45 + surf * 0.25 - crack * 0.3;
    const i = y * N + x;
    h[i] = clamp(height);
    const stain = clamp(pfbm((x / N) * 17, (y / N) * 4, 17, 4, 4, 33) * 0.55 + 0.15);
    const base = mix(0.16, 0.3, blockTint) * (0.85 + surf * 0.35) * (1 - stain * 0.35) * (1 - crack * 0.5);
    const warm = (hashFloat(id, 9) - 0.5) * 0.03;
    r[i] = isMortar ? 0.09 : base * (1.0 + warm); g[i] = isMortar ? 0.085 : base * 0.97; b[i] = isMortar ? 0.08 : base * (0.93 - warm);
    rough[i] = isMortar ? 0.97 : 0.82 + surf * 0.1;
  }
  return { N, h, r, g, b, rough, ao: cavityAO(h, N, 6, 2.2), normalStrength: 7 };
}

function cobble(N: number): Mat {
  const cells = 9;
  const h = newField(N), r = newField(N), g = newField(N), b = newField(N), rough = newField(N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const u = (x / N) * cells, v = (y / N) * cells;
    const w = worley2(u + fbm2(u, v, 2, 3, cells) * 0.15, v, 13, cells, 0.85);
    const e = w.f2 - w.f1;
    const dome = smooth(0.02, 0.35, e);
    const t = hashFloat(w.id, 1);
    const surf = tfbm(N, x, y, 18, 4, 2);
    const i = y * N + x;
    const gap = e < 0.06;
    h[i] = gap ? 0.05 + surf * 0.03 : 0.25 + Math.sqrt(dome) * 0.7 + surf * 0.05;
    const base = gap ? 0.05 : mix(0.13, 0.27, t) * (0.9 + surf * 0.25);
    r[i] = gap ? 0.055 : base * 1.02; g[i] = gap ? 0.045 : base; b[i] = gap ? 0.035 : base * 0.95;
    rough[i] = gap ? 0.75 : 0.7 - dome * 0.15 + surf * 0.08;
  }
  return { N, h, r, g, b, rough, ao: cavityAO(h, N, 5, 2.5), normalStrength: 6 };
}

function mud(N: number): Mat {
  const h = newField(N), r = newField(N), g = newField(N), b = newField(N), rough = newField(N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const big = tfbm(N, x, y, 128, 4, 41);
    const mid = tfbm(N, x, y, 24, 4, 42);
    const fine = tfbm(N, x, y, 4, 2, 43);
    const peb = worley2((x / N) * 40, (y / N) * 40, 44, 40, 1);
    const pebble = peb.f1 < 0.18 && hashFloat(peb.id, 2) > 0.7 ? smooth(0.18, 0.05, peb.f1) : 0;
    const height = 0.45 + big * 0.25 + mid * 0.12 + fine * 0.03 + pebble * 0.2;
    const wet = smooth(0.42, 0.3, height);
    const i = y * N + x;
    h[i] = clamp(height);
    const base = 0.075 + mid * 0.025 + big * 0.02;
    r[i] = mix(base * 1.25, 0.03, wet) + pebble * 0.1; g[i] = mix(base * 1.02, 0.025, wet) + pebble * 0.1; b[i] = mix(base * 0.78, 0.02, wet) + pebble * 0.1;
    rough[i] = mix(0.92, 0.18, wet);
  }
  return { N, h, r, g, b, rough, ao: cavityAO(h, N, 4, 1.5), normalStrength: 4 };
}

function grassDead(N: number): Mat {
  const h = newField(N, (x, y) => 0.3 + tfbm(N, x, y, 30, 3, 51) * 0.1);
  const r = newField(N), g = newField(N), b = newField(N), rough = newField(N, () => 0.9);
  for (let i = 0; i < N * N; i++) { r[i] = 0.06; g[i] = 0.05; b[i] = 0.035; }
  const strokes = N * 22;
  for (let s = 0; s < strokes; s++) {
    const x0 = hashFloat(s, 1, 52) * N, y0 = hashFloat(s, 2, 52) * N;
    const ang = (hashFloat(s, 3, 52) - 0.5) * 1.4 + Math.PI / 2 + tfbm(N, x0, y0, 80, 2, 53) * 1.5;
    const len = 6 + hashFloat(s, 4, 52) * 18;
    const t = hashFloat(s, 5, 52);
    const cr = mix(0.2, 0.34, t), cg = mix(0.15, 0.26, t) * (0.85 + hashFloat(s, 6, 52) * 0.3), cb = mix(0.05, 0.1, t);
    const dark = 0.55 + hashFloat(s, 7, 52) * 0.6;
    for (let k = 0; k < len; k++) {
      const px = Math.floor(x0 + Math.cos(ang) * k + N) % N, py = Math.floor(y0 + Math.sin(ang) * k + N) % N;
      const i = py * N + px;
      const tip = k / len;
      h[i] = Math.max(h[i], 0.45 + tip * 0.4 * dark);
      r[i] = cr * dark * (0.7 + tip * 0.4); g[i] = cg * dark * (0.7 + tip * 0.4); b[i] = cb * dark;
      rough[i] = 0.75;
    }
  }
  return { N, h, r, g, b, rough, ao: cavityAO(h, N, 3, 1.8), normalStrength: 5 };
}

function ash(N: number): Mat {
  const h = newField(N), r = newField(N), g = newField(N), b = newField(N), rough = newField(N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const big = tfbm(N, x, y, 90, 4, 61);
    const fine = tfbm(N, x, y, 6, 3, 62);
    const crack = smooth(0.88, 0.97, tridge(N, x, y, 70, 3, 63));
    const flake = smooth(0.55, 0.75, tfbm(N, x, y, 10, 3, 64) + 0.4);
    const i = y * N + x;
    h[i] = clamp(0.5 + big * 0.2 + fine * 0.08 - crack * 0.25 + flake * 0.05);
    const v = 0.035 + big * 0.015 + flake * 0.09 - crack * 0.03;
    r[i] = Math.max(0.01, v * 1.02); g[i] = Math.max(0.01, v); b[i] = Math.max(0.01, v * 0.98);
    rough[i] = 0.95;
  }
  return { N, h, r, g, b, rough, ao: cavityAO(h, N, 3, 2), normalStrength: 4 };
}

/**
 * Rocha fraturada: cristas e grotas (ruído de cume) cortadas em placas inclinadas (cada célula é um plano com a inclinação
 * dela), com fendas finas só nas pequenas (nas grandes a serra virava casco de tartaruga). De perto é pedra quebrada;
 * esticada na serra vira paredão, com faces que pegam ou perdem o sol.
 * `h` sai em unidades da largura da textura: a inclinação do relevo é a de verdade em qualquer escala.
 */
function rock(N: number): Mat {
  const h = newField(N), r = newField(N), g = newField(N), b = newField(N), rough = newField(N);
  const plate = (u: number, v: number, n: number, seed: number, tilt: number) => {
    const w = worley2(u * n, v * n, seed, n, 1), a = hashFloat(w.id, 1, seed) * Math.PI * 2, k = tilt * (0.35 + hashFloat(w.id, 2, seed) * 0.65);
    return { h: ((u * n - w.cx) * Math.cos(a) * k + (v * n - w.cy) * Math.sin(a) * k + hashFloat(w.id, 3, seed) * 0.35) / n, e: w.f2 - w.f1, t: hashFloat(w.id, 4, seed) };
  };
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x, wx = tfbm(N, x, y, 64, 5, 71) * 0.1, wy = tfbm(N, x, y, 64, 5, 74) * 0.1;
    const u = x / N + wx + 1, v = y / N + wy + 1;
    const A = plate(u, v, 5, 75, 0.7), B = plate(u, v, 12, 76, 0.75), C = plate(u, v, 31, 77, 0.65);
    const rid = tridge(N, x + wx * N * 0.5, y + wy * N * 0.5, 128, 5, 78);
    const crack = smooth(0.05, 0, B.e) * 0.4 + smooth(0.07, 0, C.e) * 0.3;
    const grit = tfbm(N, x, y, 6, 3, 73);
    h[i] = A.h * 0.8 + B.h * 0.9 + C.h * 0.8 + rid * 0.11 - crack * 0.012 + grit * 0.0022;
    const vv = (0.105 + rid * 0.07 + A.t * 0.012 + B.t * 0.03 + C.t * 0.03 + grit * 0.03) * (1 - crack * 0.55);
    r[i] = vv * 0.98; g[i] = vv * 0.97; b[i] = vv * 0.95; rough[i] = 0.85;
  }
  return { N, h, r, g, b, rough, normalStrength: N / 2 };
}

function wood(N: number): Mat {
  const planks = 6, pw = N / planks;
  const h = newField(N), r = newField(N), g = newField(N), b = newField(N), rough = newField(N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const p = Math.floor(x / pw), lx = x - p * pw;
    const off = hashFloat(p, 1, 81) * N;
    const yy = (y + off) % N;
    const warp = fbm2(lx / 30, yy / 120, 3, 82 + p, 0) * 6;
    const grain = Math.sin((lx + warp * 3) * 0.55 + fbm2(lx / 8, yy / 60, 2, 83, 0) * 2) * 0.5 + 0.5;
    const edge = Math.min(lx, pw - lx);
    const gap = edge < 2 ? 1 : 0;
    const end = (yy % (N / 2)) < 2 ? 1 : 0;
    const t = hashFloat(p, 2, 81);
    const i = y * N + x;
    const weather = tfbm(N, x, y, 50, 3, 84) * 0.5 + 0.5;
    h[i] = gap || end ? 0.05 : 0.5 + grain * 0.12 + smooth(1, 6, edge) * 0.2;
    const base = mix(0.1, 0.19, t) * (0.75 + grain * 0.35) * (0.8 + weather * 0.3);
    r[i] = gap || end ? 0.015 : base * 1.15; g[i] = gap || end ? 0.012 : base * 0.95; b[i] = gap || end ? 0.01 : base * 0.75;
    rough[i] = 0.8 + grain * 0.1;
  }
  return { N, h, r, g, b, rough, ao: cavityAO(h, N, 3, 2), normalStrength: 5 };
}

function plaster(N: number): Mat {
  const h = newField(N), r = newField(N), g = newField(N), b = newField(N), rough = newField(N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const big = tfbm(N, x, y, 100, 4, 91);
    const fine = tfbm(N, x, y, 5, 3, 92);
    const crack = smooth(0.9, 0.98, tridge(N, x, y, 120, 4, 93));
    const soot = clamp(tfbm(N, x, y, 60, 4, 94) * 1.4 + 0.1);
    const chip = smooth(0.6, 0.7, tfbm(N, x, y, 35, 4, 95) + 0.35);
    const i = y * N + x;
    h[i] = clamp(0.6 + fine * 0.05 + big * 0.08 - crack * 0.3 - chip * 0.25);
    const v = mix(0.42, 0.3, big * 0.5 + 0.5) * (1 - soot * 0.75) * (1 - crack * 0.6);
    const ch = chip > 0.5;
    r[i] = ch ? 0.12 : v; g[i] = ch ? 0.1 : v * 0.96; b[i] = ch ? 0.08 : v * 0.88;
    rough[i] = 0.93;
  }
  return { N, h, r, g, b, rough, ao: cavityAO(h, N, 4, 2), normalStrength: 5 };
}

function metal(N: number): Mat {
  const h = newField(N), r = newField(N), g = newField(N), b = newField(N), rough = newField(N), metalF = newField(N);
  // riscos
  const scratch = newField(N);
  for (let s = 0; s < 260; s++) {
    const x0 = hashFloat(s, 1, 101) * N, y0 = hashFloat(s, 2, 101) * N;
    const ang = hashFloat(s, 3, 101) * Math.PI;
    const len = 20 + hashFloat(s, 4, 101) * 120;
    const depth = 0.3 + hashFloat(s, 5, 101) * 0.7;
    for (let k = 0; k < len; k++) {
      const px = Math.floor(x0 + Math.cos(ang) * k + N * 4) % N, py = Math.floor(y0 + Math.sin(ang) * k + N * 4) % N;
      scratch[py * N + px] = Math.max(scratch[py * N + px], depth);
    }
  }
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x;
    const brush = pfbm((x / N) * 3, (y / N) * 170, 3, 170, 3, 102) * 0.7;
    const dimple = worley2((x / N) * 14, (y / N) * 14, 103, 14, 1);
    const ham = smooth(0, 0.6, dimple.f1) * 0.5;
    const grime = clamp(tfbm(N, x, y, 50, 5, 104) * 1.5 - 0.1);
    const rust = smooth(0.55, 0.75, tfbm(N, x, y, 25, 4, 105) + 0.45) * 0.8;
    h[i] = 0.5 + ham * 0.08 - scratch[i] * 0.04;
    const base = 0.62 - grime * 0.25;
    r[i] = mix(base, 0.18, rust); g[i] = mix(base * 0.995, 0.08, rust); b[i] = mix(base * 1.01, 0.04, rust);
    rough[i] = clamp(0.3 + brush * 0.08 + grime * 0.2 + rust * 0.5 - scratch[i] * 0.12);
    metalF[i] = 1 - rust * 0.7 - grime * 0.15;
  }
  return { N, h, r, g, b, rough, metal: metalF, ao: cavityAO(h, N, 2, 1), normalStrength: 2 };
}

function cloth(N: number): Mat {
  // gibão acolchoado: losangos costurados
  const h = newField(N), r = newField(N), g = newField(N), b = newField(N), rough = newField(N);
  const cell = N / 6;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const u = (x + y) / cell, v = (x - y + N) / cell;
    const du = Math.abs(u - Math.round(u)), dv = Math.abs(v - Math.round(v));
    const d = Math.min(du, dv);
    const puff = Math.sqrt(smooth(0, 0.5, d));
    const weave = (Math.sin(x * 1.6) * Math.sin(y * 1.6)) * 0.5 + 0.5;
    const dirt = tfbm(N, x, y, 60, 4, 111) * 0.5 + 0.5;
    const i = y * N + x;
    h[i] = 0.2 + puff * 0.7 + weave * 0.04;
    const stitch = d < 0.03 ? 0.6 : 1;
    const v0 = (0.55 + weave * 0.08) * (0.7 + dirt * 0.3) * stitch * (0.75 + puff * 0.25);
    r[i] = v0; g[i] = v0; b[i] = v0;
    rough[i] = 0.95;
  }
  return { N, h, r, g, b, rough, ao: cavityAO(h, N, 6, 1.6), normalStrength: 6 };
}

function mail(N: number): Mat {
  const h = newField(N), r = newField(N), g = newField(N), b = newField(N), rough = newField(N), metalF = newField(N);
  const ring = N / 32;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let best = 0;
    // anéis em fileiras deslocadas; cada anel sobrepõe os vizinhos
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const row = Math.floor(y / (ring * 0.8)) + dy;
      const cx = (Math.floor(x / ring) + dx) * ring + (row % 2 ? ring * 0.5 : 0) + ring * 0.5;
      const cy = row * ring * 0.8 + ring * 0.5;
      const d = Math.hypot(((x - cx + N * 1.5) % N) - N * 0.5, ((y - cy + N * 1.5) % N) - N * 0.5) / ring;
      const t = 1 - Math.abs(d - 0.42) / 0.13;
      if (t > best) best = t;
    }
    const i = y * N + x;
    const v = clamp(best);
    h[i] = Math.sqrt(v);
    const dirt = tfbm(N, x, y, 40, 3, 121) * 0.5 + 0.5;
    const c = v > 0 ? 0.5 * (0.7 + dirt * 0.3) : 0.02;
    r[i] = c; g[i] = c * 0.98; b[i] = c * 0.96;
    rough[i] = v > 0 ? 0.38 + dirt * 0.2 : 0.9;
    metalF[i] = v > 0 ? 1 : 0;
  }
  return { N, h, r, g, b, rough, metal: metalF, ao: newField(N, (x, y) => clamp(0.4 + h[y * N + x] * 0.6)), normalStrength: 10 };
}

function leather(N: number): Mat {
  const h = newField(N), r = newField(N), g = newField(N), b = newField(N), rough = newField(N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const w = worley2((x / N) * 30, (y / N) * 30, 131, 30, 1);
    const wr = smooth(0, 0.25, w.f2 - w.f1);
    const big = tfbm(N, x, y, 70, 4, 132) * 0.5 + 0.5;
    const i = y * N + x;
    h[i] = 0.4 + wr * 0.3 + big * 0.1;
    const v = 0.06 + big * 0.05;
    r[i] = v * 1.5; g[i] = v * 0.95; b[i] = v * 0.6;
    rough[i] = 0.6 + (1 - wr) * 0.2;
  }
  return { N, h, r, g, b, rough, ao: cavityAO(h, N, 2, 1.5), normalStrength: 4 };
}

// ---------------- RGBA avulsos ----------------
function writeRGBA(name: string, N: number, fn: (x: number, y: number) => [number, number, number, number]) {
  const d = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const [r, g, b, a] = fn(x, y);
    const i = (y * N + x) * 4;
    d[i] = clamp(r) * 255; d[i + 1] = clamp(g) * 255; d[i + 2] = clamp(b) * 255; d[i + 3] = clamp(a) * 255;
  }
  writeFileSync(join(OUT, `${name}.png`), encodePNG(N, N, d, 4));
}

function bloodAtlas(N: number) {
  // 2x2 respingos. RGB = cor sRGB, A = cobertura.
  const half = N / 2;
  const drops: { x: number; y: number; r: number }[][] = [];
  for (let k = 0; k < 4; k++) {
    const list: { x: number; y: number; r: number }[] = [];
    const dirA = hashFloat(k, 9, 141) * Math.PI * 2;
    const n = 30 + k * 12;
    for (let i = 0; i < n; i++) {
      const along = Math.pow(hashFloat(i, k, 142), 0.7);
      const a = dirA + (hashFloat(i, k, 143) - 0.5) * (k === 3 ? 0.6 : 2.6);
      const dist = along * half * 0.46;
      list.push({ x: Math.cos(a) * dist, y: Math.sin(a) * dist, r: (1 - along) * half * 0.05 + 1.5 });
    }
    drops.push(list);
  }
  writeRGBA('blood_atlas', N, (x, y) => {
    const k = (x >= half ? 1 : 0) + (y >= half ? 2 : 0);
    const lx = (x % half) - half / 2, ly = (y % half) - half / 2;
    const rr = Math.hypot(lx, ly) / (half / 2);
    const blob = noise2(lx / 12, ly / 12, 144 + k) * 0.22;
    let a = smooth(0.42 + blob, 0.36 + blob, rr * (k === 3 ? 1.6 : 1));
    for (const d of drops[k]) {
      const dd = Math.hypot(lx - d.x, ly - d.y);
      a = Math.max(a, smooth(d.r, d.r * 0.6, dd));
    }
    const thick = clamp(a * (0.6 + noise2(lx / 6, ly / 6, 145) * 0.3));
    const r = mix(0.36, 0.22, thick), g = mix(0.03, 0.005, thick), b = mix(0.03, 0.01, thick);
    return [r, g, b, a];
  });
}

/** Cartão de tufo de grama morta (RGB sRGB, A = recorte): lâminas finas, amareladas e secas, base mais escura. */
function grassCard(N: number) {
  const blades: { x: number; lean: number; h: number; w: number; tone: number }[] = [];
  for (let i = 0; i < 26; i++) {
    blades.push({ x: 0.12 + hashFloat(i, 1, 171) * 0.76, lean: (hashFloat(i, 2, 171) - 0.5) * 0.5, h: 0.45 + hashFloat(i, 3, 171) * 0.53, w: 0.012 + hashFloat(i, 4, 171) * 0.014, tone: hashFloat(i, 5, 171) });
  }
  writeRGBA('grass_card', N, (px, py) => {
    const u = px / N, v = 1 - py / N; // v = 0 na base
    let a = 0, tone = 0, hv = 0;
    for (const b of blades) {
      if (v > b.h) continue;
      const t = v / b.h;
      const cx = b.x + b.lean * t * t;
      const w = b.w * (1 - t * 0.92);
      const d = Math.abs(u - cx);
      if (d < w) { const c = 1 - d / w; if (c > a) { a = Math.min(1, c * 3); tone = b.tone; hv = t; } }
    }
    const base = mix(0.16, 1, smooth(0, 0.5, hv));
    const r = mix(0.30, 0.52, tone) * base, g = mix(0.27, 0.43, tone) * base, bl = mix(0.15, 0.22, tone) * base;
    return [toSRGB(r), toSRGB(g), toSRGB(bl), a > 0.5 ? 1 : 0];
  });
}

// ---------------- árvores ----------------
/** Ruído de valor tileável com períodos separados em x e y (px, py inteiros). */
function pnoise(x: number, y: number, px: number, py: number, seed: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const h = (i: number, j: number) => hashFloat(((i % px) + px) % px, ((j % py) + py) % py, seed);
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  return mix(mix(h(ix, iy), h(ix + 1, iy), sx), mix(h(ix, iy + 1), h(ix + 1, iy + 1), sx), sy) * 2 - 1;
}
function pfbm(x: number, y: number, px: number, py: number, oct: number, seed: number): number {
  let s = 0, a = 0.5, n = 0;
  for (let o = 0; o < oct; o++) { s += pnoise(x, y, px, py, seed + o * 17) * a; n += a; x *= 2; y *= 2; px *= 2; py *= 2; a *= 0.5; }
  return s / n;
}

/** Worley tileável com células esticadas na vertical (distância em y encolhida por sy), em unidades de uv. */
function worleyTall(u: number, v: number, nx: number, ny: number, sy: number, seed: number) {
  const gx = u * nx, gy = v * ny, ix = Math.floor(gx), iy = Math.floor(gy);
  let f1 = 9, f2 = 9, id = 0;
  for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
    const cx = ix + di, cy = iy + dj;
    const wx = ((cx % nx) + nx) % nx, wy = ((cy % ny) + ny) % ny;
    const px = cx + hashFloat(wx, wy, seed), py = cy + hashFloat(wx, wy, seed + 1);
    const d = Math.hypot((px - gx) / nx, ((py - gy) / ny) * sy);
    if (d < f1) { f2 = f1; f1 = d; id = wy * nx + wx; } else if (d < f2) f2 = d;
  }
  return { f1, f2, id };
}

/**
 * Casca de conífera: placas compridas e irregulares (Voronoi esticado na vertical, com as bordas onduladas por ruído)
 * separadas por sulcos fundos e avermelhados, fibras verticais nas placas e manchas de líquen.
 */
function bark(N: number): Mat {
  const h = newField(N), r = newField(N), g = newField(N), b = newField(N), rough = newField(N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const u = x / N, v = y / N;
    const wu = u + pfbm(u * 3, v * 3, 3, 3, 3, 191) * 0.035;
    const wv = v + pfbm(u * 3, v * 3, 3, 3, 2, 199) * 0.05;
    const w = worleyTall(wu, wv, 11, 4, 0.22, 192);
    const e = w.f2 - w.f1;
    const plate = hashFloat(w.id, 3, 193);
    const fur = 1 - smooth(0.002, 0.016 + plate * 0.008, e);
    const fib = pfbm(u * 48, v * 6, 48, 6, 3, 194) * 0.5 + 0.5;
    const sc = pfbm(u * 20, v * 14, 20, 14, 2, 195) * 0.5 + 0.5;
    const i = y * N + x;
    h[i] = (1 - fur) * (0.3 + smooth(0, 0.05, e) * 0.3 + plate * 0.18 + fib * 0.12 + sc * 0.07) + fur * 0.03;
    const lich = smooth(0.58, 0.75, pfbm(u * 5, v * 5, 5, 5, 4, 196) * 0.5 + 0.5) * (1 - fur) * 0.5;
    const kk = (0.7 + plate * 0.5) * (0.8 + fib * 0.35) * (0.9 + sc * 0.2);
    const wall = smooth(0.002, 0.01, e); // parede do sulco: mais avermelhada
    let cr = mix(mix(0.022, 0.08, wall), 0.1 * kk, 1 - fur), cg = mix(mix(0.015, 0.045, wall), 0.08 * kk, 1 - fur), cb = mix(mix(0.012, 0.03, wall), 0.066 * kk, 1 - fur);
    cr = mix(cr, 0.115, lich); cg = mix(cg, 0.125, lich); cb = mix(cb, 0.095, lich);
    r[i] = cr; g[i] = cg; b[i] = cb;
    rough[i] = 0.86 + fur * 0.1 - lich * 0.05;
  }
  return { N, h, r, g, b, rough, ao: cavityAO(h, N, 4, 2.4), normalStrength: 7 };
}

/** Raster RGBA simples (cor pré-multiplicada) para desenhar agulhas e galhinhos com borda suave. */
class Raster {
  r: Float32Array; g: Float32Array; b: Float32Array; a: Float32Array; readonly N: number;
  constructor(N: number) { this.N = N; this.r = new Float32Array(N * N); this.g = new Float32Array(N * N); this.b = new Float32Array(N * N); this.a = new Float32Array(N * N); }
  /** Traço de (x0,y0) a (x1,y1), largura w0→w1 (px), cor c0→c1 (linear), recortado na região [rx0,rx1)×[ry0,ry1). */
  seg(x0: number, y0: number, x1: number, y1: number, w0: number, w1: number, c0: number[], c1: number[], reg: number[]) {
    const N = this.N, dx = x1 - x0, dy = y1 - y0, l2 = dx * dx + dy * dy || 1e-6;
    const pad = Math.max(w0, w1) * 0.5 + 1.5;
    const xa = Math.max(reg[0], Math.floor(Math.min(x0, x1) - pad)), xb = Math.min(reg[2] - 1, Math.ceil(Math.max(x0, x1) + pad));
    const ya = Math.max(reg[1], Math.floor(Math.min(y0, y1) - pad)), yb = Math.min(reg[3] - 1, Math.ceil(Math.max(y0, y1) + pad));
    for (let py = ya; py <= yb; py++) for (let px = xa; px <= xb; px++) {
      const qx = px + 0.5 - x0, qy = py + 0.5 - y0;
      const t = clamp((qx * dx + qy * dy) / l2);
      const d = Math.hypot(qx - dx * t, qy - dy * t);
      const cov = clamp((w0 + (w1 - w0) * t) * 0.5 - d + 0.5);
      if (cov <= 0) continue;
      const i = py * N + px, k = 1 - cov;
      this.r[i] = (c0[0] + (c1[0] - c0[0]) * t) * cov + this.r[i] * k;
      this.g[i] = (c0[1] + (c1[1] - c0[1]) * t) * cov + this.g[i] * k;
      this.b[i] = (c0[2] + (c1[2] - c0[2]) * t) * cov + this.b[i] * k;
      this.a[i] = cov + this.a[i] * k;
    }
  }
  /** Pixels vazios da região herdam a cor média das agulhas (sem halo escuro no mipmap). */
  bleed(reg: number[]) {
    const N = this.N;
    let sr = 0, sg = 0, sb = 0, sa = 0;
    for (let y = reg[1]; y < reg[3]; y++) for (let x = reg[0]; x < reg[2]; x++) { const i = y * N + x; sr += this.r[i]; sg += this.g[i]; sb += this.b[i]; sa += this.a[i]; }
    const mr = sr / (sa || 1), mg = sg / (sa || 1), mb = sb / (sa || 1);
    for (let y = reg[1]; y < reg[3]; y++) for (let x = reg[0]; x < reg[2]; x++) {
      const i = y * N + x, a = this.a[i];
      // despré-multiplica e mistura com a média onde a cobertura é baixa
      const ur = a > 1e-3 ? this.r[i] / a : mr, ug = a > 1e-3 ? this.g[i] / a : mg, ub = a > 1e-3 ? this.b[i] / a : mb;
      const k = smooth(0, 0.5, a);
      this.r[i] = mix(mr, ur, k); this.g[i] = mix(mg, ug, k); this.b[i] = mix(mb, ub, k);
    }
  }
  write(name: string) {
    const N = this.N, d = new Uint8Array(N * N * 4);
    for (let i = 0; i < N * N; i++) {
      d[i * 4] = toSRGB(this.r[i]) * 255; d[i * 4 + 1] = toSRGB(this.g[i]) * 255; d[i * 4 + 2] = toSRGB(this.b[i]) * 255; d[i * 4 + 3] = clamp(this.a[i]) * 255;
    }
    writeFileSync(join(OUT, `${name}.png`), encodePNG(N, N, d, 4));
  }
}

/**
 * Atlas das coníferas (RGB sRGB, A = recorte). Metade de cima: ramo de abeto visto de cima (galho do meio da base à
 * ponta, raminhos laterais inclinados para a frente, agulhas curtas e densas, brotos claros nas pontas). Metade de
 * baixo: dois tufos de pinheiro (galhinho entrando por baixo, agulhas compridas em pincel).
 */
function coniferAtlas(N: number) {
  const R = new Raster(N);
  const H = N / 2;
  let seed = 0;
  const rnd = () => hashFloat(seed++, 7, 211);
  const TWIG = [0.06, 0.038, 0.026], TWIG_TIP = [0.075, 0.06, 0.035];
  // ---- abeto ----
  {
    const reg = [0, 0, N, H];
    const cy = H / 2, x0 = N * 0.02, x1 = N * 0.97;
    const along = (s: number) => [x0 + (x1 - x0) * s, cy + Math.sin(s * Math.PI) * N * 0.008];
    // meia largura do ramo (px): o hexágono do cartão (src/render/vegetation.ts, FROND_ROWS/FROND_W: 0,45 na base,
    // 1 em 0,35, 0,25 na ponta) menos o comprimento das agulhas, que passam da ponta dos raminhos
    const env = (s: number) => (H / 2) * 0.88 * (s < 0.35 ? mix(0.45, 1, s / 0.35) : mix(1, 0.25, (s - 0.35) / 0.65)) - N * 0.012;
    type Tw = { ax: number; ay: number; bx: number; by: number; w: number; s: number };
    const twigs: Tw[] = [];
    // galho do meio
    for (let k = 0; k < 24; k++) {
      const s0 = k / 24, s1 = (k + 1) / 24;
      const [ax, ay] = along(s0), [bx, by] = along(s1);
      twigs.push({ ax, ay, bx, by, w: mix(N * 0.009, N * 0.003, s0), s: s0 });
    }
    // raminhos laterais (e, nos grandes, uma segunda ordem)
    for (let s = 0.05; s < 0.93; s += 0.036 + rnd() * 0.012) for (const side of [-1, 1]) {
      // falha aqui e ali e raminhos de tamanhos bem diferentes: a borda do ramo fica rasgada, não um losango liso
      if (rnd() < 0.08) continue;
      const ss = s + (side > 0 ? 0.012 : 0);
      const [ax, ay] = along(ss);
      const ang = (0.72 + rnd() * 0.3) * side; // radianos a partir da direção do galho
      const L = Math.max(N * 0.02, (env(Math.min(1, ss + 0.06)) - N * 0.004) / Math.sin(Math.abs(ang)) * (0.55 + rnd() * 0.45));
      const bx = ax + Math.cos(ang) * L, by = ay + Math.sin(ang) * L;
      // leve curva para a frente
      const mx = (ax + bx) / 2 + L * 0.06, my = (ay + by) / 2;
      twigs.push({ ax, ay, bx: mx, by: my, w: N * 0.0045, s: ss }, { ax: mx, ay: my, bx: bx + L * 0.05, by, w: N * 0.003, s: ss });
      if (L > N * 0.09) for (let q = 0.35; q < 0.8; q += 0.22) {
        const sx = ax + (bx - ax) * q, sy = ay + (by - ay) * q;
        const a2 = ang - side * (0.75 + rnd() * 0.25) * (rnd() < 0.5 ? 1 : -0.6);
        const L2 = L * (0.3 + rnd() * 0.12) * (1 - q * 0.5);
        twigs.push({ ax: sx, ay: sy, bx: sx + Math.cos(a2) * L2, by: sy + Math.sin(a2) * L2, w: N * 0.0025, s: ss + 0.04 });
      }
    }
    // agulhas: em cada raminho, dos dois lados, inclinadas para a frente; as de cima (vistas de ponta) mais curtas
    const needles: number[][] = [];
    for (const t of twigs) {
      const dx = t.bx - t.ax, dy = t.by - t.ay, L = Math.hypot(dx, dy), ux = dx / L, uy = dy / L;
      const step = N * 0.0042;
      for (let d = 0; d < L; d += step) {
        const f = d / L, px = t.ax + ux * d, py = t.ay + uy * d;
        const tip = t.s > 0.2 && f > 0.75 ? 1 : 0;
        for (const side of [-1, 1]) {
          const a = Math.atan2(uy, ux) + side * (0.95 + rnd() * 0.45);
          const nl = N * (0.017 + rnd() * 0.008) * (tip ? 0.8 : 1);
          needles.push([px, py, px + Math.cos(a) * nl, py + Math.sin(a) * nl, tip, t.s, rnd()]);
        }
        if (rnd() < 0.55) {
          const a = rnd() * Math.PI * 2, nl = N * (0.006 + rnd() * 0.006);
          needles.push([px, py, px + Math.cos(a) * nl, py + Math.sin(a) * nl, tip, t.s, rnd()]);
        }
      }
    }
    for (const t of twigs) R.seg(t.ax, t.ay, t.bx, t.by, t.w, t.w * 0.8, TWIG, TWIG_TIP, reg);
    for (const [ax, ay, bx, by, tip, s, k] of needles) {
      const dark = (0.62 + 0.38 * smooth(0, 0.3, s)) * (0.75 + k * 0.5);
      const c0 = [0.016 * dark, 0.028 * dark, 0.014 * dark];
      const c1 = tip ? [0.06 * dark, 0.085 * dark, 0.03 * dark] : [0.032 * dark, 0.054 * dark, 0.024 * dark];
      R.seg(ax, ay, bx, by, N * 0.0036, N * 0.0024, c0, c1, reg);
    }
    R.bleed(reg);
  }
  // ---- tufos de pinheiro ----
  for (let v = 0; v < 2; v++) {
    const reg = [v * H, H, v * H + H, N];
    const ox = v * H, oy = H;
    const tw: number[][] = [];
    // galhinho principal: entra por baixo e sobe torto; laterais em leque
    const bx0 = ox + H * 0.5, by0 = oy + H * 0.99;
    const mainLen = H * (0.5 + v * 0.05);
    const a0 = -Math.PI / 2 + (rnd() - 0.5) * 0.3;
    const mx = bx0 + Math.cos(a0) * mainLen, my = by0 + Math.sin(a0) * mainLen;
    tw.push([bx0, by0, mx, my, H * 0.022]);
    const nb = 4 + v;
    for (let i = 0; i < nb; i++) {
      const f = 0.3 + (i / nb) * 0.6;
      const sx = bx0 + (mx - bx0) * f, sy = by0 + (my - by0) * f;
      const side = i % 2 ? 1 : -1;
      const a = a0 + side * (0.45 + rnd() * 0.45);
      const L = H * (0.24 + rnd() * 0.1) * (1.1 - f * 0.4);
      tw.push([sx, sy, sx + Math.cos(a) * L, sy + Math.sin(a) * L, H * 0.014]);
    }
    for (const t of tw) R.seg(t[0], t[1], t[2], t[3], t[4], t[4] * 0.7, TWIG, TWIG_TIP, reg);
    // agulhas compridas saindo da metade de cima de cada galhinho, para a frente, e um pincel aberto na ponta
    for (const t of tw) {
      const dx = t[2] - t[0], dy = t[3] - t[1], L = Math.hypot(dx, dy), ang = Math.atan2(dy, dx);
      for (let d = L * 0.3; d <= L; d += H * 0.006) {
        const f = d / L, px = t[0] + dx * f, py = t[1] + dy * f;
        for (let k = 0; k < 2; k++) {
          const spread = f > 0.92 ? 1.25 : 0.95;
          const a = ang + (rnd() - 0.5) * 2 * spread;
          const nl = H * (0.19 + rnd() * 0.1) * (0.7 + f * 0.3);
          const dark = 0.7 + rnd() * 0.5;
          // agulha levemente curva: dois traços
          const ca = a + (rnd() - 0.5) * 0.25;
          const qx = px + Math.cos(a) * nl * 0.55, qy = py + Math.sin(a) * nl * 0.55;
          const c0 = [0.022 * dark, 0.036 * dark, 0.026 * dark], c1 = [0.04 * dark, 0.064 * dark, 0.042 * dark], c2 = [0.055 * dark, 0.08 * dark, 0.05 * dark];
          R.seg(px, py, qx, qy, H * 0.012, H * 0.01, c0, c1, reg);
          R.seg(qx, qy, qx + Math.cos(ca) * nl * 0.45, qy + Math.sin(ca) * nl * 0.45, H * 0.01, H * 0.005, c1, c2, reg);
        }
      }
    }
    R.bleed(reg);
  }
  R.write('conifer_atlas');
}

function sprites() {
  writeRGBA('spark', 64, (x, y) => {
    const dx = (x - 31.5) / 32, dy = (y - 31.5) / 32;
    const d = Math.hypot(dx, dy);
    const a = Math.pow(clamp(1 - d), 3);
    return [1, 0.85 + a * 0.15, 0.6 + a * 0.4, a];
  });
  writeRGBA('smoke_atlas', 256, (x, y) => {
    const k = (x >= 128 ? 1 : 0) + (y >= 128 ? 2 : 0);
    const lx = ((x % 128) - 64) / 64, ly = ((y % 128) - 64) / 64;
    const d = Math.hypot(lx, ly);
    const n = fbm2(lx * 2.5 + k * 10, ly * 2.5, 5, 151) * 0.5 + 0.5;
    const a = clamp((1 - d * 1.15) * 1.4) * n;
    const v = 0.55 + n * 0.45;
    return [v, v, v, a];
  });
  // ruído RGBA tileável para shaders (fogo, névoa, chuva)
  writeRGBA('noise_rgba', 256, (x, y) => [
    fbm2(x / 32, y / 32, 4, 161, 8) * 0.5 + 0.5,
    1 - clamp(worley2((x / 256) * 8, (y / 256) * 8, 162, 8).f1),
    ridged2(x / 32, y / 32, 4, 163, 8),
    fbm2(x / 8, y / 8, 3, 164, 32) * 0.5 + 0.5,
  ]);
}

// ---------------- main ----------------
/** Trabalhos independentes, dos mais demorados aos mais rápidos (é a ordem em que os fios de execução os pegam). */
const JOBS: Record<string, () => void> = {
  terreno: () => terrainPack(512),
  plaster: () => writeMat('plaster', plaster(512)), metal: () => writeMat('metal', metal(512)), bark: () => writeMat('bark', bark(512)),
  stone_wall: () => writeMat('stone_wall', stoneWall(512)), wood: () => writeMat('wood', wood(512)), cobble: () => writeMat('cobble', cobble(512)),
  conifera: () => coniferAtlas(1024), sangue: () => bloodAtlas(512), avulsas: () => { sprites(); grassCard(128); },
  leather: () => writeMat('leather', leather(256)), mail: () => writeMat('mail', mail(256)), cloth: () => writeMat('cloth', cloth(256)),
};
const stamp = join(OUT, `.${VERSION}`);
if (!isMainThread) {
  parentPort!.on('message', (n: string) => { const t = Date.now(); JOBS[n](); parentPort!.postMessage([n, Date.now() - t]); });
} else if (!force && existsSync(stamp)) {
  console.log(`[texturas] já geradas (${VERSION}); use --force para refazer`);
} else {
  mkdirSync(OUT, { recursive: true });
  const t0 = Date.now(), queue = Object.keys(JOBS);
  // sobras da versão anterior (normal e ORM em arquivos separados, cor de cada chão do terreno): ninguém mais lê
  for (const f of readdirSync(OUT)) if (/_(normal|orm|albedo|nra)\.png$|^\.tex-/.test(f)) rmSync(join(OUT, f));
  await Promise.all(Array.from({ length: Math.min(queue.length, Math.max(1, Math.min(6, availableParallelism()))) }, () => new Promise<void>((done, fail) => {
    const w = new Worker(new URL(import.meta.url));
    const next = () => { const n = queue.shift(); if (n) w.postMessage(n); else w.terminate().then(() => done(), fail); };
    w.on('message', ([n, ms]: [string, number]) => { process.stdout.write(`${n} ${(ms / 1000).toFixed(1)}s · `); next(); });
    w.on('error', fail);
    next();
  })));
  writeFileSync(stamp, new Date().toISOString());
  console.log(`\n[texturas] ok em ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}
