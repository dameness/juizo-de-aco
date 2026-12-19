// Materiais PBR a partir das texturas procedurais geradas (public/assets/gen).
import * as THREE from 'three/webgpu';
import { texture, uv, uniform, mix, float, vec3, positionWorld, normalWorld, abs, pow, max, normalMap, color, smoothstep } from 'three/tsl';
import type { SurfaceMat } from '../sim/world/types.ts';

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
export const wetness = uniform(0);
/**
 * Preset Mínimo: materiais sem mapa de normal e com menos leituras de textura (vale para o que for criado depois).
 * anisotropy: filtro anisotrópico das texturas (até 4 leituras por amostra no chão visto de lado; 1 no Mínimo, 2 no Baixo).
 */
export const matQuality = { lite: false, anisotropy: 4 };

/** Muralha de fogo (BR): centro e raio do anel. Fora dele o chão vira cinza, árvores carbonizam, a grama some. */
export const zoneCenter = uniform(new THREE.Vector2(0, 0));
export const zoneRadius = uniform(1e7);
/** 0..1: quanto o ponto (xz do mundo) está queimado (fora do anel). */
export function burntAt(pxz: any): any { return smoothstep(-1.5, 7, pxz.sub(zoneCenter).length().sub(zoneRadius)); }
/** Faixa de brasas logo fora da borda (emissivo). */
export function emberBand(pxz: any): any {
  const d = pxz.sub(zoneCenter).length().sub(zoneRadius);
  return smoothstep(-0.5, 1.5, d).mul(smoothstep(22, 2, d));
}

export interface MatSet { readonly map: THREE.Texture; readonly normalMap: THREE.Texture; readonly orm: THREE.Texture }
export function matSet(name: string): MatSet {
  // normal e ORM carregam na primeira leitura: no Mínimo nenhum mapa de normal é usado (~5 MB de PNG) nem o ORM do
  // terreno e do cenário triplanar; no Baixo os de normal do terreno (~2 MB) ficam de fora
  return { map: tex(`${name}_albedo`, true), get normalMap() { return tex(`${name}_normal`); }, get orm() { return tex(`${name}_orm`); } };
}

const surfaceTex: Record<SurfaceMat, string> = {
  stone: 'stone_wall', cobble: 'cobble', wood: 'wood', mud: 'mud', grass: 'grass_dead', ash: 'ash', plaster: 'plaster', metal: 'metal', dirt: 'mud',
};

const matCache = new Map<string, THREE.MeshStandardNodeMaterial>();

/** Material de superfície do mundo com UV em metros (escala = metros por repetição). Usa projeção triplanar para caixas. */
export function surfaceMaterial(mat: SurfaceMat, opts: { triplanar?: boolean; scale?: number; tint?: number } = {}): THREE.MeshStandardNodeMaterial {
  const key = `${mat}|${opts.triplanar}|${opts.scale}|${opts.tint}`;
  const c = matCache.get(key);
  if (c) return c;
  const set = matSet(surfaceTex[mat]);
  const m = new THREE.MeshStandardNodeMaterial();
  const scale = opts.scale ?? 2.5;
  if (opts.triplanar) {
    // triplanar simples: mistura as três projeções pelo normal do mundo
    const p = positionWorld.div(scale);
    const w = pow(abs(normalWorld), vec3(4));
    const wn = w.div(max(w.x.add(w.y).add(w.z), float(1e-4)));
    const samp = (t: THREE.Texture) =>
      texture(t, p.zy).mul(wn.x).add(texture(t, p.xz).mul(wn.y)).add(texture(t, p.xy).mul(wn.z));
    const albedo = samp(set.map).rgb;
    if (matQuality.lite) {
      m.colorNode = albedo.mul(mix(float(1), float(0.55), wetness)).mul(color(opts.tint ?? 0xffffff));
      m.roughnessNode = mix(float(0.85), float(0.12), wetness.mul(0.9));
      m.metalnessNode = float(0);
    } else {
      const orm = samp(set.orm);
      const wet = wetness.mul(float(1).sub(orm.b));
      m.colorNode = albedo.mul(mix(float(1), float(0.55), wet)).mul(color(opts.tint ?? 0xffffff));
      m.roughnessNode = mix(orm.g, float(0.08), wet.mul(0.9));
      m.metalnessNode = orm.b;
      m.aoNode = orm.r;
    }
  } else {
    const st = uv().div(scale);
    const albedo = texture(set.map, st).rgb;
    const orm = texture(set.orm, st);
    const wet = wetness.mul(float(1).sub(orm.b));
    m.colorNode = albedo.mul(mix(float(1), float(0.55), wet)).mul(color(opts.tint ?? 0xffffff));
    m.roughnessNode = mix(orm.g, float(0.08), wet.mul(0.9));
    m.metalnessNode = orm.b;
    m.aoNode = orm.r;
    if (!matQuality.lite) m.normalNode = normalMap(texture(set.normalMap, st), float(1.0));
  }
  matCache.set(key, m);
  return m;
}

/** Caixa com UVs em metros em cada face (para materiais não triplanares). */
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
