// Luz do mundo na GPU: a atmosfera (cor do céu e da névoa na mesma conta), o mapa de luz assado (lightbake.ts), o campo
// de tochas e o material leve do cenário. É o que deixa o Mínimo bonito: sombra macia, oclusão, luz de tocha com relevo,
// luz atravessando folha e pano, brilho de molhado e névoa com altura, por menos do que custava só o reflexo do ambiente
// do material padrão do three.
import * as THREE from 'three/webgpu';
import {
  Fn, If, uniform, varying, texture, ivec2, vec2, vec3, vec4, float, int, mix, max, min, exp, smoothstep, clamp, select, sin, time, positionWorld, positionView, cameraPosition, cameraViewMatrix,
  cameraWorldMatrix, normalView, normalWorldGeometry, positionViewDirection, reflectVector, output, diffuseColor, metalness, roughness, renderGroup, property,
} from 'three/tsl';
import type { WorldDef } from '../sim/world/types.ts';
import { bakeLight, type LightBake, type TorchGrid, type Vec3 } from './lightbake.ts';

/** Uniforme que vale para a cena inteira: um bloco só, enviado uma vez por desenho (no grupo de cada objeto ele seria
 *  conferido e reenviado em cada malha, todo quadro). */
export const shared: typeof uniform = ((v: any, t?: any) => (uniform as any)(v, t).setGroup(renderGroup)) as any;

/** Quanto as luzes de fogo e o material do cenário capricham (vale para o que for criado depois). */
export const lightQuality = {
  /** uma conta de luz por tocha (Médio para cima) em vez de uma só na direção média das três */
  eachTorch: false,
};

// ---------------- atmosfera ----------------
/** Cores em luz linear, já multiplicadas pela intensidade; o Environment escreve por quadro. */
export const atmo = {
  /** direção para o sol ou a lua (unitária) e a mesma projetada no chão (unitária) */
  sunDir: shared(new THREE.Vector3(-0.77, 0.45, -0.48)),
  sunFlat: shared(new THREE.Vector2(-0.85, -0.53)),
  sun: shared(new THREE.Color(1, 1, 1)),
  zenith: shared(new THREE.Color(0.1, 0.13, 0.2)),
  horizon: shared(new THREE.Color(0.3, 0.33, 0.38)),
  /** horizonte do lado do sol: é o que doura (ou azula, de noite) a névoa contra a luz */
  glow: shared(new THREE.Color(0.9, 0.6, 0.35)),
  /** névoa: densidade na altura da câmera, queda com a altura (1/m), densidade que não depende da altura, teto */
  fogA: shared(0.004), fogB: shared(0.05), fogFlat: shared(0.002), fogMax: shared(0.94),
};

/** Cor do horizonte na direção `d` (unitária): fria de um lado, dourada do lado do sol. Céu, névoa e água usam a mesma. */
export function haze(d: any): any {
  const g = clamp(d.xz.dot(atmo.sunFlat).mul(0.5).add(0.5), 0, 1);
  return mix(atmo.horizon as any, atmo.glow as any, g.mul(g).mul(g));
}

/** Céu sem nuvens na direção `d`: horizonte, zênite e o halo do sol. É o que a água e o chão molhado refletem. */
export function skyGradient(d: any): any {
  const up = float(1).sub(exp(max(d.y, 0).mul(-3.6)));
  const s = max(d.dot(atmo.sunDir), 0), s2 = s.mul(s), s8 = s2.mul(s2).mul(s2).mul(s2);
  return mix(haze(d), atmo.zenith as any, up).add((atmo.sun as any).mul(s8.mul(0.05).add(s8.mul(s8).mul(s8).mul(s8).mul(0.12))));
}

/**
 * Névoa de cada material (scene.fogNode): integral de uma névoa que rareia com a altura, então ela deita no fundo do vale
 * e as montanhas saem dela. A cor é a do horizonte naquela direção: contra o sol ela acende.
 */
export function buildFog(): any {
  const v = positionWorld.sub(cameraPosition), d = v.length();
  const t = v.y.mul(atmo.fogB);
  const k = select(t.abs().lessThan(0.02), float(1).sub(t.mul(0.5)), float(1).sub(exp(t.negate())).div(t));
  const tau = d.mul(k.mul(atmo.fogA).add(atmo.fogFlat));
  const f = min(float(1).sub(exp(tau.negate())), atmo.fogMax);
  // brilho de aço na borda de uma peça valia dezenas de vezes o fundo: na média das amostras (MSAA) a borda continuava
  // estourada e em degraus. Aqui o que passa do branco dobra devagar.
  const c = output.rgb, hot = max(max(max(c.r, c.g), c.b).sub(1.4), 0);
  return vec4(mix(c.div(hot.mul(0.3).add(1)), haze(v.div(max(d, 1e-3))), f), output.a);
}

// ---------------- mapa de luz assado ----------------
const half = THREE.DataUtils.toHalfFloat;
function mapTexture(data: Uint16Array, res: number): THREE.DataTexture {
  const t = new THREE.DataTexture(data, res, res, THREE.RGBAFormat, THREE.HalfFloatType);
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}
function gridTexture(data: Uint8Array, res: number): THREE.DataTexture {
  const t = new THREE.DataTexture(data, res, res, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

/** Nada assado: tudo no sol, céu aberto, sem tocha. */
const OPEN = mapTexture(new Uint16Array([half(-500), half(1), half(1), 0]), 1);
const NO_TORCH = gridTexture(new Uint8Array(4), 1);
/** Quantas luzes cabem na textura de tochas (o índice é um byte; 0 = nenhuma). */
const MAX_TORCH = 256;
/** Luz de cada tocha: posição e força do momento (a CPU reescreve por quadro: cintilam, apagam, trocam por luz de verdade). */
export const torchData = new Float32Array(MAX_TORCH * 4);
const torchTex = new THREE.DataTexture(torchData, MAX_TORCH, 1, THREE.RGBAFormat, THREE.FloatType);
torchTex.minFilter = torchTex.magFilter = THREE.NearestFilter;
torchTex.generateMipmaps = false;
torchTex.needsUpdate = true;
export function uploadTorches() { torchTex.needsUpdate = true; }

const mapNode = texture(OPEN), gridNode = texture(NO_TORCH), torchNode = texture(torchTex);
/** x0, z0, 1/lado do mapa e quanto a leitura anda para fora da parede (m) */
const uMap = shared(new THREE.Vector4(0, 0, 1, 0.3));
const uGrid = shared(new THREE.Vector4(0, 0, 1, 0.3));
/** até onde o mapa de sombra de verdade cobre o cenário (m); 0 = o cenário não está nele (só gente) */
export const realShadow = shared(0);

/** Sombra e oclusão assadas no ponto `p` do mundo: (altura da sombra, sol no chão, céu, clarão das tochas). */
export function bakedAt(pxz: any): any { return mapNode.sample(pxz.sub(uMap.xy).mul(uMap.z)); }

/** A leitura do mapa de luz do pixel (uma só, dividida por quem precisar dela no mesmo shader). O material pode trazer a
 *  sua pronta em `bakedNode` (a grama e as folhas leem no vértice). */
const bakedLight: any = (Fn((builder: any) => {
  const own = builder.material.bakedNode;
  if (own) return own;
  return bakedAt(positionWorld.xz.add(normalWorldGeometry.xz.mul(uMap.w)));
}, 'vec4') as any).once()().toVar('bakedLight');

/** 0..1: sol neste pixel, pela altura dele contra a sombra que passa ali. */
function sunSeen(b: any): any { return max(b.y, smoothstep(b.x.sub(0.3), b.x.add(0.3), positionWorld.y)); }
/** Sol no pixel, já combinado com o mapa de sombra de verdade: perto da câmera, nos presets em que o cenário está nele,
 *  o assado (mais borrado) só reforça o que já é sombra. */
export const bakedSun: any = (Fn(() => {
  const s = sunSeen(bakedLight);
  const far = smoothstep(realShadow.mul(0.6), realShadow.mul(0.9).add(0.01), positionView.length());
  return mix(clamp(s.mul(1.9), 0, 1), s, far);
}, 'float') as any).once()().toVar('bakedSun');
/** 0..1: quanto do céu o pixel enxerga. */
export const bakedSky: any = bakedLight.z;

/** Direção média e força das tochas no pixel: xyz = soma dos vetores unitários × força, w = soma das forças. */
const torchTerm = (id: any, p: any): any => {
  const l = torchNode.load(ivec2(int(id.mul(255).add(0.5)), 0));
  const v = l.xyz.sub(p), d2 = v.dot(v);
  const w = max(float(1).sub(d2.div(l.w.mul(3.6).add(1e-3))), 0);
  const a = l.w.div(d2.add(0.4)).mul(w).mul(w);
  return vec4(v.mul(a.div(d2.add(1e-3).sqrt())), a);
};
const torchIds: any = (Fn(() => gridNode.sample(positionWorld.xz.add(normalWorldGeometry.xz.mul(uGrid.w)).sub(uGrid.xy).mul(uGrid.z)).level(int(0)), 'vec4') as any).once()().toVar('torchIds');
/** Soma das três: longe das tochas (quase todo o vale) não lê nada além da grade. */
const torchSum = Fn(() => {
  const p = positionWorld.toVar(), ids = torchIds.toVar(), sum = vec4(0, 0, 0, 0).toVar();
  If(ids.x.greaterThan(0), () => {
    sum.addAssign(torchTerm(ids.x, p));
    If(ids.y.greaterThan(0), () => {
      sum.addAssign(torchTerm(ids.y, p));
      If(ids.z.greaterThan(0), () => { sum.addAssign(torchTerm(ids.z, p)); });
    });
  });
  return sum;
}, 'vec4') as any;

/** Cor da luz de fogo (linear). */
export const FIRE = new THREE.Color(1.0, 0.42, 0.13);
const uFire = shared(FIRE);
/** Muralha de fogo do battle royale vista como luz: centro do anel, raio, força (0 = não há). */
export const ringLight = { center: shared(new THREE.Vector2()), radius: shared(1e7), power: shared(0) };

/**
 * Todas as luzes de fogo numa luz só: cada pixel busca na grade as três tochas mais fortes da célula dele e soma as que o
 * alcançam (mais o clarão espalhado do mapa assado e a muralha de fogo). O custo não depende de quantas tochas há no
 * mapa, então o Mínimo também tem luz de tocha de verdade na parede, no chão e na armadura.
 */
export class TorchField extends THREE.Light {
  constructor() { super(0xffffff, 1); (this as any).type = 'TorchField'; }
}
/** A muralha de fogo vista como luz: vem da borda mais perto, um pouco acima do chão (cortina de ~25 m de altura: cai
 *  devagar, como a luz de uma parede acesa, não como a de uma tocha). */
function ringTerm(): any {
  const out = positionWorld.xz.sub(ringLight.center), r = max(out.length(), 1e-3), gap = max(ringLight.radius.sub(r), 0);
  const a = ringLight.power.mul(exp(gap.mul(-0.017))).div(gap.mul(gap).mul(0.0042).add(1));
  return vec4(vec3(out.x.div(r), 0.22, out.y.div(r)).mul(a), a);
}
class TorchFieldNode extends (THREE as any).AnalyticLightNode {
  static get type() { return 'TorchFieldNode'; }
  setup(builder: any) {
    const light = (t: any) => {
      const len = max(t.xyz.length(), 1e-4);
      builder.lightsNode.setupDirectLight(builder, this, { lightDirection: t.xyz.div(len).transformDirection(cameraViewMatrix), lightColor: (uFire as any).mul(len) });
      return t.w.sub(len);
    };
    const own = builder.material.torchNode;
    let loose: any;
    if (own) loose = light(own.toVar('torches'));
    else if (lightQuality.eachTorch) { for (const id of [torchIds.x, torchIds.y, torchIds.z]) light(torchTerm(id, positionWorld).toVar()); loose = light(ringTerm().toVar()); }
    else loose = light(torchSum().add(ringTerm()).toVar('torches'));
    // o que não tem direção: tochas de lados opostos e o clarão rebatido do mapa
    builder.context.irradiance.addAssign((uFire as any).mul(max(loose, 0).mul(0.45).add(bakedLight.w.mul(uGlow))));
  }
}
(TorchField as any).registerNode(TorchFieldNode);
/** força do clarão espalhado (acompanha a noite, como as tochas) */
export const uGlow = shared(1);

/** Troca o mapa de luz (partida nova): os shaders são os mesmos, só mudam as texturas. */
export class BakedWorld {
  private cache = new Map<string, { map: THREE.DataTexture; grid: THREE.DataTexture; bake: LightBake; g: TorchGrid }>();
  /** o mapa em uso, para quem precisar ler na CPU */
  bake: LightBake | null = null;

  /** Assa (ou reaproveita: o pátio é sempre o mesmo e a revanche repete o vale) e liga nos materiais. */
  use(w: WorldDef, sun: Vec3): LightBake {
    const key = worldKey(w, sun);
    let e = this.cache.get(key);
    if (!e) {
      const { map, grid } = bakeLight(w, sun);
      e = { map: mapTexture(pack(map), map.res), grid: gridTexture(grid.idx, grid.res), bake: map, g: grid };
      // no máximo dois mundos guardados (8 MB cada no vale)
      for (const [k, v] of this.cache) if (this.cache.size > 1) { v.map.dispose(); v.grid.dispose(); this.cache.delete(k); }
      this.cache.set(key, e);
    }
    this.bake = e.bake;
    mapNode.value = e.map; gridNode.value = e.grid;
    uMap.value.set(e.bake.x0, e.bake.z0, 1 / e.bake.size, Math.max(0.12, (e.bake.size / e.bake.res) * 0.8));
    uGrid.value.set(e.g.x0, e.g.z0, 1 / e.g.size, (e.g.size / e.g.res) * 0.6);
    torchData.fill(0);
    w.lights.slice(0, MAX_TORCH - 1).forEach((l, i) => { torchData.set([l.pos.x, l.pos.y + 0.1, l.pos.z, 0], (i + 1) * 4); });
    uploadTorches();
    return e.bake;
  }
}

/** O mesmo mundo dá a mesma chave (nome, sol, construções, relevo e luzes). */
function worldKey(w: WorldDef, s: Vec3): string {
  let h = 2166136261;
  const add = (v: number) => { h = Math.imul(h ^ Math.round(v * 100), 16777619); };
  add(s.x); add(s.y); add(s.z);
  for (const b of w.statics) { add(b.pos.x); add(b.pos.y); add(b.pos.z); add(b.half.y); }
  for (const l of w.lights) { add(l.pos.x); add(l.pos.z); }
  if (w.terrain) for (let i = 0; i < w.terrain.heights.length; i += 97) add(w.terrain.heights[i]);
  return `${w.name}|${w.statics.length}|${h >>> 0}`;
}

function pack(b: LightBake): Uint16Array {
  const n = b.res * b.res, out = new Uint16Array(n * 4);
  // 0..1 em meia precisão por tabela (1024 passos): a conversão direta custava mais que assar
  const T = new Uint16Array(1025);
  for (let i = 0; i <= 1024; i++) T[i] = half(i / 1024);
  for (let q = 0; q < n; q++) {
    out[q * 4] = half(b.top[q]);
    out[q * 4 + 1] = T[(b.vis[q] * 1024) | 0]; out[q * 4 + 2] = T[(b.ao[q] * 1024) | 0];
    out[q * 4 + 3] = b.torch[q] > 0 ? half(b.torch[q]) : 0;
  }
  return out;
}

// Efeito sem luz (chama, poeira, sangue, fumaça, faísca): o three monta a conta das luzes nele também e joga o resultado
// fora, e cada pixel transparente pagava de 3 a 6 leituras de textura à toa.
const unlit = THREE.MeshBasicNodeMaterial.prototype as any, setupLit = unlit.setupLighting;
unlit.setupLighting = function (this: any, builder: any) {
  const on = this.lights;
  this.lights = false;
  try { return setupLit.call(this, builder); } finally { this.lights = on; }
};

// ---------------- material leve do cenário ----------------
export interface LiteOpts {
  /** cor (linear), com alfa se `alphaTest` */
  color?: any; normal?: any; rough?: any; ao?: any; emissive?: any;
  /** luz que contorna a forma (pano, folha, pele): 0 = Lambert puro */
  wrap?: number;
  /** cor da luz que atravessa (folha, grama, pano): contra o sol ela acende */
  through?: any;
  /** brilho do sol e das tochas (pedra, chão molhado) */
  spec?: boolean;
  /** reflexo do céu (true) ou o nó de cor refletida (água, espelho) */
  reflect?: any;
  /** refletância de frente (água 0,02; pedra 0,04) */
  /** número, ou nó (o chão usa: a poça espelha mais que a terra) */
  f0?: any;
  side?: THREE.Side; alphaTest?: number;
}

const INV_PI = 1 / Math.PI;
/** Reflexo do ambiente com Fresnel e rugosidade (aproximação de Karis, sem tabela). */
function envBRDF(f0: any, rough: any, nv: any): any {
  const r = vec4(-1, -0.0275, -0.572, 0.022).mul(rough).add(vec4(1, 0.0425, 1.04, -0.04));
  const a = min(r.x.mul(r.x), exp(nv.mul(-6.43))).mul(r.x).add(r.y);
  return f0.mul(a.mul(-1.04).add(r.z)).add(a.mul(1.04).add(r.w));
}

const liteRough: any = property('float', 'liteRough');
class LiteLighting extends (THREE as any).LightingModel {
  readonly m: LiteMaterial;
  constructor(m: LiteMaterial) { super(); this.m = m; }

  direct({ lightDirection, lightColor, reflectedLight, lightNode }: any) {
    const light = lightNode?.light;
    // o preenchimento que vem da câmera é só para gente e cavalo não virarem silhueta
    if (light?.userData?.onlyBodies) return;
    const { opts } = this.m, nl = normalView.dot(lightDirection);
    const lit = opts.wrap ? clamp(nl.add(opts.wrap).div(1 + opts.wrap), 0, 1) : clamp(nl, 0, 1);
    let diff: any = diffuseColor.rgb.mul(lit);
    if (opts.through) {
      // atravessa: a face de trás recebe um pouco, e quem olha contra a luz vê a folha acesa
      const s = max(positionViewDirection.negate().dot(lightDirection), 0), s2 = s.mul(s);
      diff = diff.add(vec3(opts.through).mul(max(nl.negate(), 0).mul(0.5).add(s2.mul(s2).mul(1.5)).add(0.12)));
    }
    reflectedLight.directDiffuse.addAssign(diff.mul(lightColor).mul(INV_PI));
    if (opts.spec) {
      const h = lightDirection.add(positionViewDirection).normalize(), nh = clamp(normalView.dot(h), 0, 1);
      const a = liteRough.mul(liteRough), n = nh.mul(a), q = a.div(float(1).sub(nh.mul(nh)).add(n.mul(n)).add(1e-4));
      const s = min(q.mul(q), 60).mul(liteRough.mul(0.25).add(0.25)).mul(opts.f0 ?? 0.04);
      reflectedLight.directSpecular.addAssign(lightColor.mul(clamp(nl, 0, 1)).mul(s).mul(INV_PI));
    }
  }

  indirect(builder: any) {
    const { irradiance, ambientOcclusion, reflectedLight } = builder.context, { opts } = this.m;
    let amb: any = diffuseColor.rgb;
    if (opts.through) amb = amb.add(vec3(opts.through).mul(0.35));
    reflectedLight.indirectDiffuse.addAssign(irradiance.mul(amb).mul(INV_PI).mul(ambientOcclusion));
    if (opts.reflect) {
      const env = opts.reflect === true ? skyGradient(reflectVector) : opts.reflect;
      const nv = clamp(normalView.dot(positionViewDirection), 0, 1);
      reflectedLight.indirectSpecular.addAssign(env.mul(envBRDF(float(opts.f0 ?? 0.04), liteRough, nv)).mul(ambientOcclusion));
    }
  }
}

/** Material do cenário: difusa, brilho e reflexo de céu baratos, já com a sombra e a oclusão assadas. */
export class LiteMaterial extends THREE.NodeMaterial {
  static override get type() { return 'LiteMaterial'; }
  opts: LiteOpts;
  /** mapa de luz e tochas já lidos no vértice (ver `atVertex`) */
  bakedNode: any = null; torchNode: any = null;
  roughNode: any = null;
  constructor(opts: LiteOpts = {}) {
    super();
    this.lights = true;
    this.opts = opts;
    if (opts.side !== undefined) this.side = opts.side;
    if (opts.alphaTest) this.alphaTest = opts.alphaTest;
    if (opts.color) this.colorNode = opts.color;
    if (opts.normal) this.normalNode = opts.normal;
    if (opts.emissive) (this as any).emissiveNode = opts.emissive;
    this.aoNode = opts.ao ? opts.ao.mul(bakedSky) : bakedSky;
    this.roughNode = opts.rough ?? float(0.9);
  }
  /** Mapa de luz e tochas uma vez por vértice: na folhagem são muitos pixels um sobre o outro e a luz muda devagar. */
  atVertex(pxz: any = positionWorld.xz) {
    this.bakedNode = varying(bakedAt(pxz)); this.torchNode = varying(torchSum().add(ringTerm()));
    return this;
  }
  override setupVariants() {
    metalness.assign(0);
    // o reflexo já está no material: para o SSR (Alto) a superfície é fosca
    roughness.assign(1);
    liteRough.assign(clamp(float(this.roughNode), 0.05, 1));
  }
  override setupLightingModel() { return new LiteLighting(this) as any; }
  // as opções que mudam o shader sem ser nó entram na chave (senão dois materiais iguais em nós dividiriam o programa)
  override customProgramCacheKey() {
    const o = this.opts;
    return `${super.customProgramCacheKey()}|${o.wrap ?? 0}|${o.through ? 1 : 0}|${o.spec ? 1 : 0}|${o.reflect === true ? 1 : o.reflect ? 2 : 0}|${typeof o.f0 === 'object' ? 'n' : o.f0 ?? 0}|${lightQuality.eachTorch ? 1 : 0}`;
  }
}

/** Contorno de luz (Fresnel) para gente e cavalo: a borda pega a cor do céu atrás e, contra o sol, a do sol. Some na
 *  sombra e no fundo da casa. Vai no emissivo do material padrão. */
export function rimLight(k: any = 1): any {
  const view = positionViewDirection.negate().transformDirection(cameraWorldMatrix);
  const f = float(1).sub(clamp(normalView.dot(positionViewDirection), 0, 1)), f3 = f.mul(f).mul(f);
  const toSun = max(view.dot(atmo.sunDir), 0);
  return haze(view).mul(0.3).mul(bakedSky).add((atmo.sun as any).mul(bakedSun).mul(toSun.mul(toSun).mul(0.34).add(0.035))).mul(f3).mul(k);
}

/** Luz por baixo da pele e do pano: passa da borda da sombra tingida com `tint` (complementa a difusa do material padrão). */
export function softScatter(tint: any, width = 0.45): any {
  const l = (atmo.sunDir as any).transformDirection(cameraViewMatrix), nl = normalView.dot(l);
  const wrapped = clamp(nl.add(width).div(1 + width), 0, 1).sub(clamp(nl, 0, 1));
  return vec3(tint).mul(atmo.sun as any).mul(bakedSun).mul(wrapped).mul(INV_PI);
}

/** Cintilar de fogo (0,8..1): mesma conta em qualquer lugar que precise. */
export const flicker = (phase: any): any => sin(time.mul(13).add(phase.mul(7))).mul(0.5).add(sin(time.mul(7.3).add(phase)).mul(0.5)).mul(0.1).add(0.9);
