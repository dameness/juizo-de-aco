// Materiais do cenário a partir das texturas procedurais geradas (public/assets/gen). Cada material são duas texturas:
// cor (`_albedo`) e "relevo" (`_nra`: normal em RG, rugosidade em B, cavidade em A), então relevo, brilho e oclusão
// custam UMA leitura e cabem também no Mínimo.
import * as THREE from 'three/webgpu';
import {
  attribute, cameraViewMatrix, clamp, float, mix, normalMap, normalWorldGeometry, positionWorld, select, smoothstep, texture, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl';
import type { SurfaceMat } from '../sim/world/types.ts';
import { LiteMaterial, bakedSky, shared } from './light.ts';
import { mirrorColor, rainRings } from './mirror.ts';

const loader = new THREE.TextureLoader();
const cache = new Map<string, THREE.Texture>();
const BASE = `${import.meta.env.BASE_URL}assets/gen/`;

export function tex(name: string, srgb = false, repeat = true): THREE.Texture {
  const key = `${name}|${srgb}`;
  let t = cache.get(key);
  if (!t) {
    t = loader.load(`${BASE}${name}.png`);
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = matQuality.anisotropy;
    cache.set(key, t);
  }
  return t;
}

/** Molhado global (chuva): 0 seco, 1 encharcado. Abaixa a rugosidade e escurece o albedo. */
export const wetness = shared(0);
/**
 * lite (Mínimo): menos leituras de textura (vale para o que for criado depois).
 * anisotropy: filtro anisotrópico das texturas (até 4 leituras por amostra no chão visto de lado; 1 no Mínimo, 2 no Baixo).
 */
export const matQuality = { lite: false, anisotropy: 4 };

/** Muralha de fogo (BR): centro e raio do anel. Fora dele o chão vira cinza, árvores carbonizam, a grama some. */
export const zoneCenter = shared(new THREE.Vector2(0, 0));
export const zoneRadius = shared(1e7);
/** 0..1: quanto o ponto (xz do mundo) está queimado (fora do anel). */
export function burntAt(pxz: any): any { return smoothstep(-1.5, 7, pxz.sub(zoneCenter).length().sub(zoneRadius)); }
/** Faixa de brasas logo fora da borda (emissivo). */
export function emberBand(pxz: any): any {
  const d = pxz.sub(zoneCenter).length().sub(zoneRadius);
  return smoothstep(-0.5, 1.5, d).mul(smoothstep(22, 2, d));
}

export interface MatSet { readonly map: THREE.Texture; readonly nra: THREE.Texture }
export function matSet(name: string): MatSet {
  // o relevo carrega na primeira leitura (escudo e aço polido só usam a cor)
  return { map: tex(`${name}_albedo`, true), get nra() { return tex(`${name}_nra`); } };
}

/** Normal de tangente a partir do RG do relevo (o Z é refeito aqui: a textura não gasta canal com ele). */
export function unpackNormal(rg: any, k: any = 1): any {
  const xy = rg.mul(2).sub(1).mul(k);
  return vec3(xy, float(1).sub(clamp(xy.dot(xy), 0, 0.96)).sqrt());
}
/** Mapa de normal (RG do relevo) para malha qualquer: a tangente sai das derivadas do uv. */
export function reliefNormal(nra: any, k = 1): any {
  const n = normalMap(nra, float(k));
  (n as any).unpackNormalMode = THREE.NormalRGPacking;
  return n;
}
/** Metal não tem canal próprio: na chapa e na malha de aço, o que é liso é metal e o que é áspero é ferrugem ou vão. */
export const metalFrom = (rough: any): any => float(1).sub(smoothstep(0.55, 0.8, rough));

/** Normal do mundo (tangente alinhada à parede: horizontal × vertical) para a de vista, sem derivadas. */
export function wallNormal(tn: any): any {
  const N = normalWorldGeometry;
  const flat = N.y.abs().greaterThan(0.98);
  const T = select(flat, vec3(1, 0, 0), vec3(N.z, 0, N.x.negate()).normalize());
  const n = T.mul(tn.x).add(N.cross(T).mul(tn.y)).add(N.mul(tn.z)).normalize();
  return cameraViewMatrix.mul(vec4(n, 0)).xyz;
}

const surfaceTex: Partial<Record<SurfaceMat, string>> = { stone: 'stone_wall', cobble: 'cobble', wood: 'wood', plaster: 'plaster', metal: 'metal' };
/** cor de cada pedra na conta final: puxa a parede para o quente e o chão para o frio (a textura é quase cinza) */
const TONE: Partial<Record<SurfaceMat, [number, number, number]>> = { stone: [1.1, 1.02, 0.9], cobble: [0.98, 1.0, 1.02], plaster: [1.08, 1.0, 0.88], wood: [1.06, 1.0, 0.92] };

export interface SurfaceOpts {
  scale?: number; tint?: number;
  /** a geometria traz `rise` (altura do vértice acima do chão): barra de sujeira, umidade e contato no pé da parede */
  rise?: boolean;
  /** chão que espelha (mirror.ts) onde a água empoça */
  mirror?: boolean;
}
const matCache = new Map<string, THREE.NodeMaterial>();

/** Material de superfície do mundo com UV em metros (escala = metros por repetição). */
export function surfaceMaterial(mat: SurfaceMat, opts: SurfaceOpts = {}): THREE.NodeMaterial {
  const key = `${mat}|${opts.scale}|${opts.tint}|${opts.rise ? 1 : 0}|${opts.mirror ? 1 : 0}`;
  let m = matCache.get(key);
  if (!m) matCache.set(key, m = mat === 'metal' ? ironMaterial(opts) : stoneMaterial(mat, opts));
  return m;
}

/** Tom e repetição em uniformes, não em constantes: madeira clara, escura e queimada usam o mesmo shader (o carregamento
 *  compilava um por tom). */
function tuning(opts: SurfaceOpts, tone: [number, number, number] = [1, 1, 1]) {
  const c = new THREE.Color(opts.tint ?? 0xffffff);
  return { tint: uniform(new THREE.Vector3(c.r * tone[0], c.g * tone[1], c.b * tone[2])), st: uv().mul(uniform(1 / (opts.scale ?? 2.5))) };
}

function ironMaterial(opts: SurfaceOpts): THREE.MeshStandardNodeMaterial {
  const m = new THREE.MeshStandardNodeMaterial(), set = matSet('metal'), { tint, st } = tuning(opts);
  const r = texture(set.nra, st), metal = metalFrom(r.b), wet = wetness.mul(float(1).sub(metal));
  m.colorNode = texture(set.map, st).rgb.mul(mix(float(1), float(0.6), wet)).mul(tint);
  m.roughnessNode = mix(r.b, float(0.12), wet.mul(0.8));
  m.metalnessNode = metal;
  m.aoNode = r.a.mul(bakedSky);
  if (!matQuality.lite) m.normalNode = reliefNormal(r, 1);
  return m;
}

function stoneMaterial(mat: SurfaceMat, opts: SurfaceOpts): LiteMaterial {
  const set = matSet(surfaceTex[mat] ?? 'cobble'), { tint, st } = tuning(opts, TONE[mat]);
  const r = texture(set.nra, st), stone = mat === 'stone' || mat === 'cobble';
  let alb: any = texture(set.map, st).rgb.mul(tint);
  let ao: any = r.a, wet: any = wetness.mul(0.85), rough: any = r.b;
  // água parada: enche primeiro as juntas e os pontos baixos (cavidade), nas manchas do ruído grande
  const N = normalWorldGeometry, up = smoothstep(0.75, 0.95, N.y);
  if (stone) {
    const n = texture(tex('noise_rgba'), positionWorld.xz.add(positionWorld.y.mul(vec2(0.31, 0.57))).div(11));
    // manchas grandes: a parede não é da mesma cor de ponta a ponta
    alb = alb.mul(mix(float(0.78), float(1.2), n.r));
    if (opts.mirror) return wetFloor(alb, r, n);
    const pool = up.mul(smoothstep(0.5, 0.72, n.a.mul(0.75).add(float(1).sub(r.a).mul(0.6)).add(wetness.mul(0.12)))).mul(smoothstep(0.3, 0.8, wetness));
    if (opts.rise) {
      const h = attribute<'float'>('rise', 'float');
      // pé da parede: terra respingada, limo e a sombra do encontro com o chão
      const grime = float(1).sub(smoothstep(0.05, 1.5, h.add(n.a.sub(0.5).mul(1.1))));
      const moss = grime.mul(smoothstep(0.42, 0.66, n.r)).mul(0.8);
      alb = mix(alb, alb.mul(vec3(0.5, 0.42, 0.33)), grime.mul(0.75));
      alb = mix(alb, vec3(0.042, 0.055, 0.02).mul(r.a.add(0.35)), moss);
      ao = ao.mul(mix(float(0.55), float(1), smoothstep(-0.05, 0.9, h)));
      // escorrido de água por baixo do parapeito
      if (!matQuality.lite) {
        const streak = texture(tex('noise_rgba'), vec2(st.x.mul(0.9), st.y.mul(0.045))).r;
        alb = alb.mul(mix(float(1), float(0.62), smoothstep(0.52, 0.75, streak).mul(float(1).sub(up))));
      }
    }
    wet = clamp(wet.mul(mix(float(0.55), float(1), up)), 0, 1);
    const m = new LiteMaterial({
      color: alb.mul(mix(float(1), float(0.6), wet)).mul(mix(float(1), float(0.55), pool)),
      rough: mix(mix(rough, float(0.32), wet.mul(0.85)), float(0.06), pool),
      ao: mix(ao, float(1), pool.mul(0.7)),
      normal: wallNormal(unpackNormal(r.rg, mix(float(1.25), float(0.12), pool))),
      spec: true, reflect: true,
    });
    return m;
  }
  if (opts.rise) {
    const h = attribute<'float'>('rise', 'float');
    ao = ao.mul(mix(float(0.6), float(1), smoothstep(-0.05, 0.7, h)));
    alb = mix(alb.mul(vec3(0.6, 0.53, 0.45)), alb, smoothstep(0.0, 0.9, h));
  }
  return new LiteMaterial({
    color: alb.mul(mix(float(1), float(0.62), wet)), rough: mix(rough, float(0.3), wet.mul(0.8)), ao,
    normal: wallNormal(unpackNormal(r.rg, 1.1)), spec: true, reflect: !matQuality.lite,
  });
}

/** Calçamento do pátio na chuva: a pedra fica escura e lisa, a água enche as juntas e forma poças, e a poça espelha o
 *  fogo, os muros e quem luta (mirror.ts), tremendo com os pingos. */
function wetFloor(alb: any, r: any, n: any): LiteMaterial {
  const wet = clamp(wetness.mul(1.1), 0, 1), low = float(1).sub(r.a);
  const pool = smoothstep(0.44, 0.62, n.a.mul(0.62).add(n.r.mul(0.3)).add(low.mul(0.42)).add(wetness.mul(0.1))).mul(smoothstep(0.3, 0.8, wetness)).toVar('pool');
  const film = wet.mul(0.75).add(pool.mul(0.25));
  const rings = rainRings(positionWorld.xz, wetness.mul(0.16)).mul(pool);
  const tn = unpackNormal(r.rg, mix(float(1.3), float(0.08), pool));
  const w = vec3(tn.x.add(rings.x), tn.z, tn.y.negate().add(rings.y)).normalize().toVar('floorN');
  const rough = mix(mix(r.b, float(0.3), wet), float(0.04), pool);
  return new LiteMaterial({
    color: alb.mul(mix(float(1), float(0.5), film)), rough, ao: mix(r.a, float(1), pool.mul(0.8)),
    normal: cameraViewMatrix.mul(vec4(w, 0)).xyz, spec: true, reflect: mirrorColor(w, rough), f0: 0.045,
  });
}

/** Caixa com UVs em metros em cada face. */
export function worldBoxGeometry(hx: number, hy: number, hz: number): THREE.BoxGeometry {
  const g = new THREE.BoxGeometry(hx * 2, hy * 2, hz * 2);
  const uvAttr = g.getAttribute('uv') as THREE.BufferAttribute;
  // ordem das faces: +x, -x, +y, -y, +z, -z (4 vértices cada)
  const dims: [number, number][] = [[hz * 2, hy * 2], [hz * 2, hy * 2], [hx * 2, hz * 2], [hx * 2, hz * 2], [hx * 2, hy * 2], [hx * 2, hy * 2]];
  for (let f = 0; f < 6; f++) for (let v = 0; v < 4; v++) {
    const i = f * 4 + v;
    uvAttr.setXY(i, uvAttr.getX(i) * dims[f][0], uvAttr.getY(i) * dims[f][1]);
  }
  uvAttr.needsUpdate = true;
  return g;
}
