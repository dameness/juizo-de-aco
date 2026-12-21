// O vale (~0,5 km² jogáveis) do battle royale: terreno por heightmap com montanhas em volta, castelo em ruínas no centro-norte,
// vila queimada a leste, floresta escura a oeste, campos cercados ao sul, rio raso e estradas. Tudo pela seed, puro dado.
import { q4, qFromYaw, v3, clamp, lerp, smoothstep } from '../math.ts';
import { fbm2, ridged2, hashFloat } from '../noise.ts';
import { Rng } from '../rng.ts';
import { heightAt, slopeAt } from './terrain.ts';
import type { AreaDef, Enclosure, Heightfield, LightDef, LootSpot, StaticBox, TreeDef, WaterDef, WorldDef } from './types.ts';
import { DM } from '../dmath.ts';

export const VALLEY = {
  size: 720, res: 256,
  castle: { x: 0, z: 150, h: 13 },
  village: { x: 145, z: -22 },
  forest: { x: -165, z: 20, r: 125 },
  fields: { x: 92, z: -165 },
  /** raio jogável (as montanhas começam depois). Encolhido para 70% (era 430): partidas de 16 com encontro mais cedo. */
  radius: 300,
};

type Seg = [number, number, number, number];
const ROADS: Seg[][] = [];
const ROAD_LINES: { x: number; z: number }[][] = [];
function road(...pts: number[]): Seg[] {
  const out: Seg[] = [];
  const line: { x: number; z: number }[] = [];
  for (let i = 0; i + 1 < pts.length; i += 2) line.push({ x: pts[i], z: pts[i + 1] });
  ROAD_LINES.push(line);
  for (let i = 0; i + 3 < pts.length; i += 2) out.push([pts[i], pts[i + 1], pts[i + 2], pts[i + 3]]);
  return out;
}
// castelo ↔ vila, vila ↔ sul, castelo ↔ oeste, ponte do rio
ROADS.push(road(0, 115, 28, 84, 77, 42, 119, 7, 145, -22));
ROADS.push(road(145, -22, 133, -84, 105, -133, 84, -210, 63, -280));
ROADS.push(road(0, 115, -42, 98, -105, 84, -210, 63, -280, 42));
ROADS.push(road(145, -22, 210, -14, 280, -7));

function segDist(px: number, pz: number, s: Seg): number {
  const [ax, az, bx, bz] = s;
  const dx = bx - ax, dz = bz - az;
  const t = clamp(((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz), 0, 1);
  return DM.hypot(px - (ax + dx * t), pz - (az + dz * t));
}
function roadDist(x: number, z: number): number {
  let d = 1e9;
  for (const r of ROADS) for (const s of r) d = Math.min(d, segDist(x, z, s));
  return d;
}
/** linha central do rio (oeste → leste, ao sul do centro) */
export function riverZ(x: number, seed: number): number { return -80 + DM.sin(x / 77) * 25 + fbm2(x / 112, 3.3, 3, seed + 9) * 12; }

const RIVER_LEVEL = -0.55;
/** raio de referência das montanhas da borda (começam a subir em 0,84 dele) */
const RIM = 336;
/** onde o rio acaba (fração do RIM): no pé das montanhas da borda */
const RIVER_END = 0.86;

function baseHeight(x: number, z: number, seed: number): number {
  let h = fbm2(x / 260, z / 260, 4, seed) * 10 + fbm2(x / 70, z / 70, 3, seed + 1) * 2.2;
  const r = DM.hypot(x, z) / RIM;
  const rim = smoothstep(0.84, 1.06, r);
  h += DM.pow(rim, 1.4) * 75 + ridged2(x / 110, z / 110, 4, seed + 2) * 22 * rim;
  // morro do castelo: platô com rampa larga ao sul (a estrada sobe por ela)
  const C = VALLEY.castle;
  const dc = DM.hypot(x - C.x, (z - C.z) * (z < C.z ? 0.7 : 1));
  const w = 1 - smoothstep(48, 110, dc);
  h = lerp(h, C.h + fbm2(x / 30, z / 30, 2, seed + 3) * 0.15 * (dc > 40 ? 1 : 0), w);
  // vila: chão quase plano
  const V = VALLEY.village;
  const dv = DM.hypot(x - V.x, z - V.z);
  h = lerp(h, 2 + fbm2(x / 40, z / 40, 2, seed + 4) * 0.4, 1 - smoothstep(60, 95, dv));
  // rio: margens baixas e leito raso. Some no pé das montanhas (o leito sobe e sai da água): antes ele cortava a
  // borda num desfiladeiro estreito que o LOD de longe tapava pela metade, e a água aparecia no meio do morro.
  const dr = Math.abs(z - riverZ(x, seed));
  const h0 = h;
  h = Math.min(h, lerp(0.35, h, smoothstep(12, 70, dr)));
  // margens acima da água (o rio não alaga as baixadas em volta), depois o leito raso
  h = Math.max(h, lerp(RIVER_LEVEL + 0.3, h, smoothstep(26, 44, dr)));
  h = lerp(RIVER_LEVEL - 0.9, h, smoothstep(3.5, 9, dr));
  h = lerp(h, h0, smoothstep(RIVER_END - 0.04, RIVER_END + 0.06, r));
  // estradas: alisa (puxa para a média larga)
  const dRoad = roadDist(x, z);
  if (dRoad < 8) {
    const smooth = fbm2(x / 260, z / 260, 4, seed) * 10;
    h = lerp(lerp(h, Math.max(h * 0.6 + smooth * 0.4, h - 0.6), 0.6), h, smoothstep(3, 8, dRoad));
  }
  return h;
}

/** Gera o terreno do vale (heights e splat: lama, grama morta, pedra, cinza). */
export function valleyTerrain(seed: number): Heightfield {
  const { size, res } = VALLEY;
  const t: Heightfield = { originX: -size / 2, originZ: -size / 2, size, res, heights: new Float32Array(res * res), splat: new Uint8Array(res * res * 4) };
  const c = size / (res - 1);
  for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) t.heights[j * res + i] = baseHeight(t.originX + i * c, t.originZ + j * c, seed);
  const V = VALLEY.village, C = VALLEY.castle;
  for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) {
    const x = t.originX + i * c, z = t.originZ + j * c;
    const sl = slopeAt(t, x, z);
    const n = fbm2(x / 25, z / 25, 3, seed + 7);
    let mud = 0.15 + Math.max(0, n) * 0.6, grass = 0.85 - Math.max(0, n) * 0.4, stone = 0, ash = 0;
    stone = smoothstep(0.45, 0.8, sl) * 1.5 + smoothstep(0.9, 1.0, DM.hypot(x, z) / (RIM - 10)) * 0.6;
    const dv = DM.hypot(x - V.x, z - V.z);
    // cinza em manchas (onde as casas arderam), lama pisada entre elas
    const patch = smoothstep(-0.15, 0.3, fbm2(x / 14, z / 14, 3, seed + 8));
    const vil = 1 - smoothstep(45, 90, dv);
    ash = vil * (0.25 + 0.85 * patch);
    mud += vil * (1 - patch) * 0.9;
    const dc = DM.hypot(x - C.x, z - C.z);
    stone += (1 - smoothstep(14, 24, Math.max(Math.abs(x - C.x) - 8, Math.abs(z - C.z) - 4))) * 0.9;
    const dRoad = roadDist(x, z), dr = Math.abs(z - riverZ(x, seed));
    mud += (1 - smoothstep(2, 5, dRoad)) * 2 + (1 - smoothstep(6, 16, dr)) * 1.5;
    const sum = mud + grass + stone + ash;
    const k = j * res + i;
    t.splat![k * 4] = Math.round((mud / sum) * 255);
    t.splat![k * 4 + 1] = Math.round((grass / sum) * 255);
    t.splat![k * 4 + 2] = Math.round((stone / sum) * 255);
    t.splat![k * 4 + 3] = Math.round((ash / sum) * 255);
  }
  return t;
}

export function valleyWorld(seed = 1): WorldDef {
  const terrain = valleyTerrain(seed);
  const rng = new Rng(seed * 31 + 7);
  const S: StaticBox[] = [];
  const lights: LightDef[] = [];
  const H = (x: number, z: number) => heightAt(terrain, x, z);
  /** caixa apoiada no chão: a base desce até o ponto mais baixo do terreno embaixo dela */
  const ground = (x: number, z: number, hx: number, hz: number, yaw: number) => {
    const c = DM.cos(yaw), s = DM.sin(yaw);
    let lo = 1e9;
    for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, 0]]) lo = Math.min(lo, H(x + a * hx * c + b * hz * s, z - a * hx * s + b * hz * c));
    return lo;
  };
  const put = (x: number, y0: number, z: number, hx: number, hy: number, hz: number, mat: StaticBox['mat'], tag: string, yaw = 0, sink = 0.6) => {
    S.push({ pos: v3(x, y0 + hy - sink / 2, z), half: v3(hx, hy + sink / 2, hz), rot: yaw ? qFromYaw(q4(), yaw) : q4(), mat, tag });
  };
  const onGround = (x: number, z: number, hx: number, hy: number, hz: number, mat: StaticBox['mat'], tag: string, yaw = 0) =>
    put(x, ground(x, z, hx, hz, yaw), z, hx, hy, hz, mat, tag, yaw);
  const local = (cx: number, cz: number, yaw: number, lx: number, lz: number) =>
    [cx + lx * DM.cos(yaw) + lz * DM.sin(yaw), cz - lx * DM.sin(yaw) + lz * DM.cos(yaw)] as const;
  // saque: recipiente (baú/armeiro colidem; o render desenha pelo `loot`) e o ponto de onde se alcança
  const loot: LootSpot[] = [];
  const enclosures: Enclosure[] = [];
  const lrng = new Rng(seed * 13 + 5);
  const lootBox = (x: number, z: number, yaw: number, kind: string, rx: number, rz: number, box = true) => {
    const y = H(x, z);
    if (box) {
      const rack = kind === 'rack';
      put(x, y, z, rack ? 0.7 : 0.42, rack ? 0.8 : 0.26, rack ? 0.18 : 0.28, 'wood', 'lootbox', yaw, 0.2);
    }
    loot.push({ pos: v3(x, y, z), yaw, kind, reach: { x: rx, z: rz } });
  };
  /** O círculo (x, z, rad) está livre de construções e de outros recipientes de saque? */
  const clear = (x: number, z: number, rad: number) => {
    for (const s of S) {
      if (s.noCollide || s.tag === 'floor') continue;
      const dx = x - s.pos.x, dz = z - s.pos.z;
      if (Math.abs(dx) > 30 || Math.abs(dz) > 30) continue;
      const yaw = 2 * DM.atan2(s.rot.y, s.rot.w), c = DM.cos(yaw), sn = DM.sin(yaw);
      const lx = dx * c - dz * sn, lz = dx * sn + dz * c;
      if (Math.abs(lx) < s.half.x + rad && Math.abs(lz) < s.half.z + rad) return false;
    }
    return loot.every((l) => DM.hypot(l.pos.x - x, l.pos.z - z) > rad + 1.2 && DM.hypot(l.reach.x - x, l.reach.z - z) > rad + 0.6);
  };

  // ---------- castelo em ruínas (pátio com muralhas quebradas e a torre final) ----------
  const C = VALLEY.castle, cy = H(C.x, C.z);
  const W = 16, D = 13, WH = 4.2;
  put(C.x, cy - 0.15, C.z, W - 0.8, 0.15, D - 0.8, 'cobble', 'floor', 0, 0.4);
  const wall = (x: number, z: number, hx: number, hz: number, h: number, tag = 'wall') => put(C.x + x, H(C.x + x, C.z + z) - 0.3, C.z + z, hx, h, hz, 'stone', tag, 0, 1.2);
  wall(0, D, W, 0.9, WH + 2.5, 'keep');
  wall(-W, 4, 0.9, D - 4, WH);
  wall(W, -2, 0.9, D - 2, WH * 0.55, 'ruin'); // muralha leste desabada pela metade
  wall(-10.5, -D, 5.5, 0.9, WH);
  wall(11.5, -D, 4.5, 0.9, WH * 0.4, 'ruin');
  for (const [x, z, h] of [[-W, D, 7], [W, D, 18], [-W, -D, 5.5], [W, -D, 3]] as const) wall(x, z, 2.6, 2.6, h, h > 10 ? 'tower' : h < 4 ? 'ruin' : 'tower');
  // tesouro da torre na porta da menagem, baús no pátio, armeiros na muralha oeste
  const cl: [number, number, number, string, number, number][] = [
    [0, D - 1.6, Math.PI, 'keep', 0, D - 3], [-8, D - 1.6, Math.PI, 'chest', -8, D - 3], [8.5, D - 1.6, Math.PI, 'chest', 8.5, D - 3],
    [-W + 1.25, 2, Math.PI / 2, 'rack', -W + 2.6, 2], [-W + 1.25, -5, Math.PI / 2, 'rack', -W + 2.6, -5], [W - 1.4, -7, -Math.PI / 2, 'chest', W - 2.8, -7],
  ];
  for (const [x, z, yaw, kind, rx, rz] of cl) lootBox(C.x + x, C.z + z, yaw, kind, C.x + rx, C.z + rz);
  enclosures.push({ x: C.x, z: C.z, yaw: 0, hx: W, hz: D, gateOut: { x: C.x + 1, z: C.z - D - 3.5 }, gateIn: { x: C.x + 1, z: C.z - D + 3 } });
  const BRAZIERS = [[-6, 4], [6, -4]] as const;
  for (let i = 0; i < 9; i++) {
    const x = C.x + rng.range(-W + 2, W - 2), z = C.z + rng.range(-D + 2, D - 2);
    if (DM.hypot(x - C.x, z - C.z) < 5) continue;
    const hx = rng.range(0.4, 1.1), hy = rng.range(0.2, 0.6), hz = rng.range(0.3, 0.8), ry = rng.range(0, 3);
    if (cl.some(([lx, lz, , , rx, rz]) => DM.hypot(C.x + lx - x, C.z + lz - z) < 3 || DM.hypot(C.x + rx - x, C.z + rz - z) < 2.5)) continue;
    // entulho solto: não entra nas muralhas, nas torres, em outro entulho nem no braseiro
    if (!clear(x, z, DM.hypot(hx, hz)) || BRAZIERS.some(([bx, bz]) => DM.hypot(C.x + bx - x, C.z + bz - z) < DM.hypot(hx, hz) + 0.6)) continue;
    onGround(x, z, hx, hy, hz, 'stone', 'rubble', ry);
  }
  for (const [x, z] of BRAZIERS) {
    onGround(C.x + x, C.z + z, 0.3, 0.45, 0.3, 'metal', 'brazier');
    lights.push({ pos: v3(C.x + x, H(C.x + x, C.z + z) + 1.15, C.z + z), color: 0xff7a2a, intensity: 38, range: 13, kind: 'brazier', above: 1.15 });
  }
  for (const x of [-9, -3, 3, 9]) lights.push({ pos: v3(C.x + x, cy + 2.6, C.z + D - 1.25), color: 0xff8a3a, intensity: 26, range: 11, kind: 'torch', facing: Math.PI, above: 2.6 });
  lights.push({ pos: v3(C.x - W + 1.25, cy + 2.6, C.z + 4), color: 0xff8a3a, intensity: 26, range: 11, kind: 'torch', facing: Math.PI / 2, above: 2.6 });
  lights.push({ pos: v3(C.x + W - 0.5, cy + 14, C.z + D - 2.68), color: 0xffa860, intensity: 10, range: 8, kind: 'window', facing: Math.PI });

  // ---------- vila queimada ----------
  const V = VALLEY.village;
  const houses: { x: number; z: number; yaw: number; w: number; d: number; burning: boolean }[] = [];
  // igreja (com a torre) e forca ocupam o meio da praça: círculos que as casas não podem invadir
  const CH_YAW = 0.3, CH = { x: V.x + 4, z: V.z + 8 };
  const [chx, chz] = local(CH.x, CH.z, CH_YAW, 0, 2.3);
  const GAL = { x: V.x - 6, z: V.z - 10 };
  const plaza = [{ x: chx, z: chz, r: 12.5 }, { x: GAL.x, z: GAL.z, r: 3.2 }];
  for (let i = 0; i < 11; i++) {
    const a = (i / 11) * Math.PI * 2 + rng.range(-0.2, 0.2);
    const r0 = rng.range(22, 52);
    const yawJ = rng.range(-0.3, 0.3), w = rng.range(3, 4.5), d = rng.range(4, 6), burning = rng.chance(0.55);
    const hr = DM.hypot(w, d);
    // nada de casa no rio (nem a porta, onde se alcança a arca), na igreja, na forca ou em cima de outra casa
    const ok = (r: number) => {
      const x = V.x + DM.cos(a) * r, z = V.z + DM.sin(a) * r;
      if (Math.abs(z - riverZ(x, seed)) < 13 + hr) return false;
      if (plaza.some((p) => DM.hypot(x - p.x, z - p.z) < p.r + hr)) return false;
      return houses.every((o) => DM.hypot(x - o.x, z - o.z) > hr + DM.hypot(o.w, o.d) - 1);
    };
    let r = -1;
    for (let k = 0; k < 14 && r < 0; k++) {
      const c = r0 + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 3;
      if (c >= 18 && c <= 58 && ok(c)) r = c;
    }
    if (r < 0) continue;
    houses.push({ x: V.x + DM.cos(a) * r, z: V.z + DM.sin(a) * r, yaw: DM.atan2(-DM.cos(a), -DM.sin(a)) + yawJ, w, d, burning });
  }
  for (const h of houses) {
    const y0 = ground(h.x, h.z, h.w, h.d, h.yaw);
    const wh = rng.range(1.45, 1.8), t = 0.2;
    const seg = (lx: number, lz: number, hx: number, hz: number, hh = wh) => {
      const [x, z] = local(h.x, h.z, h.yaw, lx, lz);
      put(x, y0, z, hx, hh, hz, 'plaster', 'house', h.yaw);
    };
    seg(0, h.d, h.w, t); seg(-h.w, 0, t, h.d); seg(h.w, 0, t, h.d);
    // frente com porta (vão de 1,4 m)
    const half = (h.w - 0.7) / 2;
    seg(-h.w + half, -h.d, half, t); seg(h.w - half, -h.d, half, t);
    {
      const [lx, lz] = local(h.x, h.z, h.yaw, 0, -h.d + 0.85), [rx, rz] = local(h.x, h.z, h.yaw, 0, -h.d - 0.7);
      lootBox(lx, lz, h.yaw + Math.PI, 'house', rx, rz);
    }
    // porta marcada (só visual): batente de madeira clara no vão e uma tocha ao lado, para achar a entrada de longe
    {
      const [dx, dz] = local(h.x, h.z, h.yaw, 0, -h.d);
      S.push({ pos: v3(dx, y0 + wh, dz), half: v3(0.78, wh, t + 0.07), rot: qFromYaw(q4(), h.yaw), mat: 'wood', tag: 'doorframe', noCollide: true });
      const [tx, tz] = local(h.x, h.z, h.yaw, 1.15, -h.d - t - 0.12);
      lights.push({ pos: v3(tx, y0 + 1.6, tz), color: 0xff8a3a, intensity: 22, range: 9, kind: 'torch', facing: h.yaw + Math.PI, above: 1.6 });
    }
    // telhado (só visual): inteiro nas casas de pé, caibros queimados nas que ardem. Centro no topo das paredes.
    S.push({ pos: v3(h.x, y0 + wh * 2, h.z), half: v3(h.w + 0.35, 0.1, h.d + 0.35), rot: qFromYaw(q4(), h.yaw), mat: 'wood', tag: h.burning ? 'charred' : 'roof', noCollide: true });
    if (h.burning) {
      const [fx, fz] = local(h.x, h.z, h.yaw, rng.range(-1, 1), rng.range(-1, 1.5));
      lights.push({ pos: v3(fx, y0 + wh * 1.1, fz), color: 0xff6a20, intensity: 80, range: 20, kind: 'fire', size: 1.8 + h.w * 0.3, above: wh * 1.1 });
    }
  }
  // igreja com torre e forca na praça
  {
    const yaw = CH_YAW, cx = CH.x, cz = CH.z, y0 = ground(cx, cz, 5, 9, yaw);
    const seg = (lx: number, lz: number, hx: number, hy: number, hz: number, tag = 'church') => { const [x, z] = local(cx, cz, yaw, lx, lz); put(x, y0, z, hx, hy, hz, 'stone', tag, yaw); };
    seg(0, 9, 5, 3.5, 0.35); seg(-5, 0, 0.35, 3.5, 9); seg(5, 0, 0.35, 3.5, 9); seg(-3, -9, 2, 3.5, 0.35); seg(3, -9, 2, 3.5, 0.35);
    seg(0, 11.5, 2.2, 8, 2.2, 'belfry');
    const [ax, az] = local(cx, cz, yaw, 0, 7.2), [arx, arz] = local(cx, cz, yaw, 0, 5.8);
    lootBox(ax, az, yaw + Math.PI, 'chest', arx, arz);
    const [gox, goz] = local(cx, cz, yaw, 0, -11.5), [gix, giz] = local(cx, cz, yaw, 0, -6.5);
    enclosures.push({ x: cx, z: cz, yaw, hx: 5, hz: 9, gateOut: { x: gox, z: goz }, gateIn: { x: gix, z: giz } });
    const [lx, lz] = local(cx, cz, yaw, 0, 3);
    lights.push({ pos: v3(lx, y0 + 0.8, lz), color: 0xff6a20, intensity: 60, range: 16, kind: 'fire', size: 2.6, above: 0.8 });
  }
  {
    const gx = GAL.x, gz = GAL.z, y0 = H(gx, gz);
    put(gx - 1.5, y0, gz, 0.12, 1.6, 0.12, 'wood', 'gallows'); put(gx + 1.5, y0, gz, 0.12, 1.6, 0.12, 'wood', 'gallows');
    S.push({ pos: v3(gx, y0 + 3.1, gz), half: v3(1.75, 0.1, 0.1), rot: q4(), mat: 'wood', tag: 'gallows' });
    put(gx, y0, gz, 2, 0.3, 1.2, 'wood', 'platform');
  }
  // barris, caixotes e carroças soltos pela vila: nunca dentro de uma casa, da igreja, da forca ou do rio, nem
  // em cima de outro saque, e com o lado de onde se alcança livre (antes uns nasciam enfiados nas paredes)
  for (let i = 0, placed = 0; i < 24 && placed < 10; i++) {
    const a = rng.range(0, Math.PI * 2), r = rng.range(8, 58), x = V.x + DM.cos(a) * r, z = V.z + DM.sin(a) * r;
    const k = rng.int(3), yaw = rng.range(0, 3);
    if (Math.abs(z - riverZ(x, seed)) < 13) continue;
    const tv = DM.atan2(V.x - x, V.z - z);
    if (k === 0) {
      const [rx, rz] = local(x, z, yaw, 0, 1.5);
      if (!clear(x, z, 1.5) || !clear(rx, rz, 0.5)) continue;
      onGround(x, z, 1.3, 0.55, 0.7, 'wood', 'cart', yaw);
      lootBox(x, z, yaw, 'cart', rx, rz, false);
    } else if (k === 1) {
      const rx = x + DM.sin(tv) * 1.1, rz = z + DM.cos(tv) * 1.1;
      if (!clear(x, z, 0.6) || !clear(rx, rz, 0.5)) continue;
      onGround(x, z, 0.4, 0.5, 0.4, 'wood', 'barrel'); lootBox(x, z, 0, 'barrel', rx, rz, false);
    } else {
      const rx = x + DM.sin(tv) * 1.2, rz = z + DM.cos(tv) * 1.2;
      if (!clear(x, z, 0.65) || !clear(rx, rz, 0.5)) continue;
      onGround(x, z, 0.45, 0.4, 0.45, 'wood', 'crate', yaw); lootBox(x, z, yaw, 'barrel', rx, rz, false);
    }
    placed++;
  }

  // ---------- campos cercados ----------
  const F = VALLEY.fields;
  for (const [ox, oz, hw, hd] of [[-30, 0, 26, 20], [32, 8, 22, 28]] as const) {
    const cx = F.x + ox, cz = F.z + oz;
    for (let x = -hw; x < hw; x += 4) for (const z of [-hd, hd]) if (Math.abs(x) > 3 || z > 0) onGround(cx + x + 2, cz + z, 2, 0.45, 0.06, 'wood', 'fence');
    for (let z = -hd; z < hd; z += 4) for (const x of [-hw, hw]) onGround(cx + x, cz + z + 2, 0.06, 0.45, 2, 'wood', 'fence');
    // a IA trata o campo como cercado: vão de x-2..x+6 no lado sul
    enclosures.push({ x: cx, z: cz, yaw: 0, hx: hw, hz: hd, gateOut: { x: cx + 2, z: cz - hd - 2.5 }, gateIn: { x: cx + 2, z: cz - hd + 2.5 } });
  }

  // carroças abandonadas nos campos e acampamentos espalhados no anel do meio (saque perto de quem nasce na borda)
  for (const [ox, oz] of [[-4, -26], [52, -25]] as const) {
    const x = F.x + ox, z = F.z + oz, yaw = lrng.range(0, 3);
    onGround(x, z, 1.3, 0.55, 0.7, 'wood', 'cart', yaw);
    const [rx, rz] = local(x, z, yaw, 0, 1.5);
    lootBox(x, z, yaw, 'cart', rx, rz, false);
  }
  const camps: { x: number; z: number }[] = [];
  const roadside: { x: number; z: number }[] = [];
  const NCAMP = 16;
  for (let i = 0; i < NCAMP; i++) {
    // dois anéis alternados: um perto de quem nasce na borda, outro a meio caminho do centro
    const a = (i / NCAMP) * Math.PI * 2 + 0.42 + lrng.range(-0.12, 0.12), inner = i % 2 === 1;
    let x = 0, z = 0, ok = false;
    for (let tries = 0; tries < 12 && !ok; tries++) {
      const r = inner ? lrng.range(110, 175) : lrng.range(175, 245);
      x = DM.cos(a + tries * 0.05) * r; z = DM.sin(a + tries * 0.05) * r;
      ok = slopeAt(terrain, x, z) < 0.3 && Math.abs(z - riverZ(x, seed)) > 14 && roadDist(x, z) > 7 &&
        DM.hypot(x - C.x, z - C.z) > 55 && DM.hypot(x - V.x, z - V.z) > 62 && DM.hypot(x - F.x, z - F.z) > 62 &&
        camps.every((c) => DM.hypot(x - c.x, z - c.z) > 40);
    }
    if (!ok) continue;
    camps.push({ x, z });
    const yaw = lrng.range(0, 6.28);
    const [bx, bz] = local(x, z, yaw, 0, 1.6), [rx, rz] = local(x, z, yaw, 0, 0.2);
    lootBox(bx, bz, yaw + Math.PI, 'camp', rx, rz);
    const [lx, lz] = local(x, z, yaw, 1.6, -0.6);
    onGround(lx, lz, 0.9, 0.14, 0.14, 'wood', 'log', yaw + 0.4);
    lights.push({ pos: v3(x, H(x, z) + 0.35, z), color: 0xff7a2a, intensity: 22, range: 10, kind: 'fire', size: 0.45, above: 0.35 });
  }

  // carroças e barris abandonados à beira das estradas (saque no caminho entre os lugares)
  for (const line of ROAD_LINES) for (let i = 0; i + 1 < line.length; i++) {
    const p0 = line[i], p1 = line[i + 1];
    const tx = p1.x - p0.x, tz = p1.z - p0.z, len = DM.hypot(tx, tz);
    if (len < 30) continue;
    const t = lrng.range(0.3, 0.7), side = lrng.chance(0.5) ? 1 : -1;
    const x = p0.x + tx * t + (tz / len) * 5.5 * side, z = p0.z + tz * t - (tx / len) * 5.5 * side;
    if (Math.abs(z - riverZ(x, seed)) < 14 || slopeAt(terrain, x, z) > 0.35) continue;
    if (DM.hypot(x - C.x, z - C.z) < 40 || DM.hypot(x - V.x, z - V.z) < 60) continue;
    // nem em cima das cercas dos campos (a estrada do sul passa entre eles)
    if (!clear(x, z, 1.6)) continue;
    const tv = DM.atan2(p0.x + tx * t - x, p0.z + tz * t - z);
    if (lrng.chance(0.5)) {
      const yaw = DM.atan2(tx, tz) + Math.PI / 2 + lrng.range(-0.3, 0.3);
      onGround(x, z, 1.3, 0.55, 0.7, 'wood', 'cart', yaw);
      const [rx, rz] = local(x, z, yaw, 0, 1.5);
      lootBox(x, z, yaw, 'cart', rx, rz, false);
    } else {
      onGround(x, z, 0.4, 0.5, 0.4, 'wood', 'barrel');
      lootBox(x, z, 0, 'barrel', x + DM.sin(tv) * 1.1, z + DM.cos(tv) * 1.1, false);
    }
    roadside.push({ x, z });
  }

  // ---------- árvores ----------
  const trees: TreeDef[] = [];
  const FO = VALLEY.forest;
  for (let gz = -357; gz <= 357; gz += 7) for (let gx = -357; gx <= 357; gx += 7) {
    const x = gx + (hashFloat(gx, gz, seed) - 0.5) * 6, z = gz + (hashFloat(gz, gx, seed + 1) - 0.5) * 6;
    const r = DM.hypot(x, z);
    // nada de árvore na encosta alta da borda: de longe o terreno (LOD grosso) não acompanha e elas flutuavam
    if (r > RIM * 0.9) continue;
    const df = DM.hypot(x - FO.x, z - FO.z) / FO.r;
    let dens = 0.85 * (1 - smoothstep(0.55, 1.1, df)) + 0.045 + smoothstep(0.78, 0.86, r / RIM) * 0.3;
    dens *= 0.6 + fbm2(x / 60, z / 60, 2, seed + 11) * 0.8;
    if (hashFloat(x * 3.1, z * 1.7, seed + 2) > dens) continue;
    // nada de árvore em estrada, rio, castelo, vila, campos
    if (roadDist(x, z) < 6 || Math.abs(z - riverZ(x, seed)) < 10) continue;
    if (DM.hypot(x - C.x, z - C.z) < 60 || DM.hypot(x - V.x, z - V.z) < 70 || DM.hypot(x - F.x, z - F.z) < 70) continue;
    if (camps.some((c) => DM.hypot(x - c.x, z - c.z) < 7) || roadside.some((c) => DM.hypot(x - c.x, z - c.z) < 4)) continue;
    if (slopeAt(terrain, x, z) > 0.6) continue;
    const kind = df < 0.9 ? (hashFloat(x, z, seed + 5) < 0.82 ? (hashFloat(z, x, seed) < 0.5 ? 0 : 1) : 2) : (hashFloat(x, z, seed + 6) < 0.5 ? 2 : 0);
    // tronco apoiado no ponto mais baixo em volta (sem raiz no ar em chão inclinado)
    const ty = Math.min(H(x, z), H(x + 0.7, z), H(x - 0.7, z), H(x, z + 0.7), H(x, z - 0.7)) - 0.08;
    trees.push({ x, y: ty, z, s: 0.8 + hashFloat(z, x, seed + 3) * 0.6, kind, yaw: hashFloat(x, x, seed) * 6.28 });
  }

  // ---------- água, áreas, nascimento ----------
  const pts: { x: number; z: number }[] = [];
  for (let x = -360; x <= 360; x += 10) { const z = riverZ(x, seed); if (DM.hypot(x, z) < RIM * (RIVER_END + 0.08)) pts.push({ x, z }); }
  const water: WaterDef[] = [{ points: pts, width: 13, level: RIVER_LEVEL }];
  const areas: AreaDef[] = [
    { name: 'castelo', x: C.x, z: C.z, r: 40, acoustic: 'courtyard' },
    { name: 'vila', x: V.x, z: V.z, r: 75, acoustic: 'open' },
    { name: 'floresta', x: FO.x, z: FO.z, r: FO.r, acoustic: 'forest' },
    { name: 'campos', x: F.x, z: F.z, r: 60, acoustic: 'open' },
  ];
  const spawns: WorldDef['spawns'] = [];
  for (let i = 0; i < 16; i++) {
    // um lugar no anel da borda; se cair no rio (o 16º caía na margem em quase metade das seeds), num tronco ou
    // numa encosta íngreme, desliza ao longo do anel até achar chão bom
    let x = 0, z = 0;
    for (let tries = 0; tries < 9; tries++) {
      const a = (i / 16) * Math.PI * 2 + 0.1 + (tries % 2 ? 1 : -1) * Math.ceil(tries / 2) * 0.03;
      x = DM.cos(a) * 268; z = DM.sin(a) * 268;
      for (let k = 0; k < 8 && slopeAt(terrain, x, z) > 0.5; k++) { x *= 0.96; z *= 0.96; }
      if (Math.abs(z - riverZ(x, seed)) > 14 && slopeAt(terrain, x, z) <= 0.5 && trees.every((t) => DM.hypot(t.x - x, t.z - z) > 1.5) && clear(x, z, 1)) break;
    }
    spawns.push({ pos: v3(x, H(x, z), z), yaw: DM.atan2(-x, -z) });
  }
  // esconderijo de nascimento: um acampamento garantido a 7–13 m de cada ponto de nascimento (o jogador novo achava o
  // primeiro saque a 40 m e andava de gibão por minutos). Sorteio à parte (rng próprio): não mexe no resto do vale.
  const krng = new Rng(seed * 17 + 3);
  for (const sp of spawns) {
    const sx = sp.pos.x, sz = sp.pos.z;
    let best: { x: number; z: number; rx: number; rz: number } | null = null;
    for (let tries = 0; tries < 40 && !best; tries++) {
      const a = krng.range(0, Math.PI * 2), r = tries < 24 ? krng.range(7, 13) : krng.range(4, 14);
      const x = sx + DM.cos(a) * r, z = sz + DM.sin(a) * r;
      const tv = DM.atan2(sx - x, sz - z), rx = x + DM.sin(tv) * 1.4, rz = z + DM.cos(tv) * 1.4;
      if (DM.hypot(x, z) > 285 || slopeAt(terrain, x, z) > 0.3 || slopeAt(terrain, rx, rz) > 0.4) continue;
      if (Math.abs(z - riverZ(x, seed)) < 14 || !clear(x, z, 1.1) || !clear(rx, rz, 0.6)) continue;
      if (trees.some((t) => DM.hypot(t.x - x, t.z - z) < 2.2 || DM.hypot(t.x - rx, t.z - rz) < 1.2)) continue;
      best = { x, z, rx, rz };
    }
    if (best) lootBox(best.x, best.z, DM.atan2(best.rx - best.x, best.rz - best.z), 'camp', best.rx, best.rz);
  }
  const duelSpawns = [{ pos: v3(C.x, cy + 0.2, C.z - 3.2), yaw: 0 }, { pos: v3(C.x, cy + 0.2, C.z + 3.2), yaw: Math.PI }];
  const zoneEnd = { x: C.x + lrng.range(-14, 14), z: C.z - 46 + lrng.range(-8, 8) };
  return {
    name: 'valley', statics: S, terrain, trees, water, roads: ROAD_LINES, areas, spawns, lights, duelSpawns, loot, enclosures, zoneEnd,
    radius: VALLEY.radius, acoustic: 'open', ambience: 'dusk-night',
  };
}
