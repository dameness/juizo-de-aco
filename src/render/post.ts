// Depois da cena: a curva de filme (ACES), o tratamento de cor, os efeitos de dano na tela e, nos presets leves, o brilho
// que vaza das luzes, os raios de sol e a ampliação com antisserrilhado. No Mínimo a cena é desenhada pequena; quem dá a
// cara de imagem inteira é este arquivo, em passes minúsculos (1/4 da resolução).
import * as THREE from 'three/webgpu';
import {
  Fn, If, abs, clamp, dot, float, fract, length, max, min, mix, screenCoordinate, select, sin, smoothstep, texture, time, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl';
import { atmo, shared } from './light.ts';

const LUMA = [0.299, 0.587, 0.114] as const;
const luma = (c: any): any => dot(c, vec3(...LUMA));

// ---------------- tom e cor (todos os presets) ----------------
/** Curva de filme ACES (ajuste de Stephen Hill): altas luzes dobram devagar e puxam para o branco, sombras fecham. */
export function filmic(hdr: any): any {
  const c = hdr.mul(1.75);
  const v = vec3(dot(c, vec3(0.59719, 0.35458, 0.04823)), dot(c, vec3(0.076, 0.90834, 0.01566)), dot(c, vec3(0.0284, 0.13383, 0.83777)));
  const a = v.mul(v.add(0.0245786)).sub(0.000090537), b = v.mul(v.mul(0.983729).add(0.432951)).add(0.238081);
  const f = a.div(b);
  return clamp(vec3(dot(f, vec3(1.60475, -0.53108, -0.07367)), dot(f, vec3(-0.10208, 1.10813, -0.00605)), dot(f, vec3(-0.00327, -0.07276, 1.07602))), 0, 1);
}
/** Linear → sRGB (sem o trecho reto perto do preto: a diferença não aparece). */
export const encode = (c: any): any => max(c, 0).pow(1 / 2.4).mul(1.055).sub(0.055).max(0);
/** Tratamento de cor: sombra fria, luz quente, contraste em S suave. Entra e sai já em sRGB. */
export function grade(c: any): any {
  const l = luma(c);
  const t = c.mul(mix(vec3(0.95, 1.0, 1.075), vec3(1.035, 1.0, 0.945), smoothstep(0.08, 0.7, l)));
  const s = mix(vec3(l), t, 1.05);
  return mix(s, s.mul(s).mul(float(3).sub(s.mul(2))), 0.32);
}

export interface LensUniforms { vignette: any; desat: any; red: any; splat: any; flash: any; exposure: any }
/** Vinheta e efeitos de dano (dessaturação, vermelho nas bordas, respingo, clarão). */
export function lens(rgb: any, p: any, fx: LensUniforms): any {
  const c = p.sub(0.5), r = length(c.mul(vec2(1.2, 1)));
  let o: any = mix(rgb, vec3(luma(rgb)), fx.desat);
  o = o.mul(float(1).sub(smoothstep(0.35, 1.05, r).mul(float(0.55).add(fx.vignette.mul(0.6)))));
  o = mix(o, vec3(0.32, 0, 0), fx.red.mul(smoothstep(0.2, 0.9, r)).mul(0.8));
  o = mix(o, o.mul(vec3(0.45, 0.02, 0.02)), fx.splat.mul(smoothstep(0.45, 0.95, r.add(sin(p.x.mul(23)).mul(0.04)).add(sin(p.y.mul(17)).mul(0.04)))));
  return o.add(vec3(0.75, 0.8, 0.95).mul(fx.flash));
}
/** Grão que troca a cada quadro: esconde degraus de cor no céu e na névoa e disfarça a ampliação. */
export function grain(amount: any): any {
  const q = screenCoordinate.xy.add(fract(time.mul(7.13)).mul(61));
  return fract(fract(dot(q, vec2(0.06711056, 0.00583715))).mul(52.9829189)).sub(0.5).mul(amount);
}

// ---------------- passes ----------------
/** `compact`: HDR sem alfa em 32 bits por pixel (11+11+10), metade da memória do meio float: numa GPU integrada é a banda
 *  de memória que segura o quadro. Só no WebGL2 (no WebGPU depende de recurso opcional do aparelho). O three continua vendo
 *  RGBA: declarado como RGB ele tira o alfa da saída do shader, e tudo que é transparente (sangue, chama, chuva) some. */
export function hdrTarget(compact: boolean, extra: Record<string, unknown> = {}): THREE.RenderTarget {
  return new THREE.RenderTarget(1, 1, {
    type: THREE.HalfFloatType, format: THREE.RGBAFormat, ...(compact ? { internalFormat: 'R11F_G11F_B10F' } : {}), depthBuffer: false,
    generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, ...extra,
  });
}
const target = (half = true) => hdrTarget(false, half ? {} : { type: THREE.UnsignedByteType });
class Quad {
  readonly mat = new THREE.NodeMaterial();
  private readonly mesh = new THREE.QuadMesh(this.mat);
  constructor(name: string, node: any) {
    this.mat.name = name;
    this.mat.fragmentNode = node;
    this.mat.depthTest = this.mat.depthWrite = false;
    this.mesh.name = name;
  }
  draw(r: THREE.WebGPURenderer, to: THREE.RenderTarget | null) { r.setRenderTarget(to); this.mesh.render(r); }
  dispose() { this.mat.dispose(); }
}

/**
 * Um quarto da imagem do quadro anterior (HDR, já suavizada): alimenta o brilho e é o que a água e o chão molhado
 * refletem do mundo sem desenhar nada de novo. `viewProj` é a câmera daquele quadro.
 */
const NONE = new THREE.Texture();
export const history = {
  tex: texture(NONE) as any,
  viewProj: shared(new THREE.Matrix4()) as any,
  /** 0 enquanto não há quadro anterior */
  ready: shared(0) as any,
};

/** Reduz a cena a 1/4 (16 pixels em 4 leituras), pesando menos o que estoura para faísca sozinha não piscar. No alfa vai o
 *  quanto passa do claro normal da cena (joelho suave): é o que vaza no brilho. */
function quarterNode(src: any, texel: any): any {
  const p = uv(), at = (x: number, y: number) => {
    const c = min(src.sample(p.add(texel.mul(vec2(x, y)))).rgb, vec3(24, 24, 24));
    return vec4(c, 1).mul(float(1).div(luma(c).mul(0.35).add(1)));
  };
  const s = at(-1, -1).add(at(1, -1)).add(at(-1, 1)).add(at(1, 1)), c = s.rgb.div(s.w).toVar();
  const k = max(max(max(c.r, c.g), c.b).sub(0.75), 0);
  return vec4(c, k.mul(k).div(k.add(0.6)));
}
/** O que vaza do nível `lod` do 1/4 (mipmap): quatro leituras em cruz, na cor do que está ali. */
const leak = (t: any, p: any, texel: any, lod: number): any => {
  const r = 0.8 * 2 ** lod, at = (x: number, y: number) => t.sample(p.add(texel.mul(vec2(x * r, y * r)))).level(float(lod));
  const c = at(-1, -1).add(at(1, -1)).add(at(-1, 1)).add(at(1, 1)).mul(0.25).toVar();
  return c.rgb.mul(c.a.div(max(max(max(c.r, c.g), c.b), 1e-3)));
};

/** Desenha o 1/4 do quadro a partir da textura da cena (em qualquer preset). */
export class HistoryPass {
  /** com mipmaps: 1/8, 1/16 e 1/32 saem de graça para o brilho e para reflexo borrado */
  readonly rt = (() => { const t = target(); t.texture.generateMipmaps = true; t.texture.minFilter = THREE.LinearMipmapLinearFilter; return t; })();
  private readonly quad: Quad;
  private readonly texel = uniform(new THREE.Vector2(1, 1));
  /** 1 / tamanho do próprio 1/4 */
  readonly texel4 = uniform(new THREE.Vector2(1, 1));
  constructor(scene: THREE.Texture) { this.quad = new Quad('historico', quarterNode(texture(scene), this.texel)); }
  setSize(w: number, h: number) {
    const a = Math.max(1, w >> 2), b = Math.max(1, h >> 2);
    this.rt.setSize(a, b); this.texel.value.set(1 / w, 1 / h); this.texel4.value.set(1 / a, 1 / b);
  }
  draw(r: THREE.WebGPURenderer, cam: THREE.PerspectiveCamera) {
    this.quad.draw(r, this.rt);
    history.tex.value = this.rt.texture;
    history.viewProj.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    history.ready.value = 1;
  }
  dispose() {
    this.quad.dispose(); this.rt.dispose();
    if (history.tex.value === this.rt.texture) history.tex.value = NONE;
  }
}

/** Sol na tela (0..1, origem em cima) e força dos raios: some quando ele sai do quadro ou fica nas costas. */
export const sunOnScreen = { uv: uniform(new THREE.Vector2(0.5, 0.5)), rays: uniform(0) };
const _p = new THREE.Vector3();
export function trackSun(cam: THREE.PerspectiveCamera) {
  _p.copy(atmo.sunDir.value).multiplyScalar(500).add(cam.position);
  const front = _p.clone().sub(cam.position).dot(cam.getWorldDirection(new THREE.Vector3())) > 0;
  _p.project(cam);
  sunOnScreen.uv.value.set(_p.x * 0.5 + 0.5, 0.5 - _p.y * 0.5);
  const off = Math.max(Math.abs(_p.x), Math.abs(_p.y));
  sunOnScreen.rays.value = front ? Math.max(0, Math.min(1, (1.9 - off) / 0.9)) : 0;
}
/** Raios de luz: o claro do céu perto do sol arrastado para longe dele; o que está na frente (árvore, torre) corta. */
function rays(bright: any, p: any): any {
  const sun = sunOnScreen.uv as any, to = sun.sub(p), n = 10;
  const j = fract(fract(dot(screenCoordinate.xy, vec2(0.06711056, 0.00583715))).mul(52.9829189));
  let s: any = vec3(0, 0, 0);
  for (let i = 0; i < n; i++) {
    const q = p.add(to.mul(j.add(i).div(n).mul(0.85)));
    const near = smoothstep(0.62, 0.0, length(sun.sub(q).mul(vec2(1.6, 1))));
    const c = bright.sample(q).level(float(1));
    s = s.add(c.rgb.mul(c.a.min(1.5)).mul(near).mul(1 - i / (n * 1.6)));
  }
  return s.div(n).mul(sunOnScreen.rays);
}

/**
 * Pós dos presets leves: cena pequena em HDR → 1/4 → brilho em três tamanhos e raios de sol → tom e cor → tela. O último
 * passe amplia seguindo as bordas (antisserrilhado), então meia resolução não vira escada.
 */
export class LitePost {
  // (o nome da textura é o que casa com `effectOutputs`: sem ele os efeitos transparentes não têm onde escrever)
  readonly scene: THREE.RenderTarget;
  private readonly ldr = target(false);
  private readonly quarter: HistoryPass;
  private readonly glow: THREE.RenderTarget;
  private readonly t1 = uniform(new THREE.Vector2());
  private readonly spill: Quad;
  private readonly develop: Quad; private readonly developBare: Quad; private readonly present: Quad;
  private samples: number;
  /** sem brilho, sem amostras a mais e com a imagem final no tamanho da cena, só com as bordas suavizadas (PC que não
   *  segura nem o Mínimo na menor resolução) */
  bare = false;
  setBare(on: boolean) {
    this.bare = on;
    this.scene.samples = on ? 0 : this.samples;
    this.scene.dispose(); // os buffers são refeitos no próximo desenho
  }
  /** Tira as amostras a mais das bordas (a ampliação ainda suaviza a escada). Devolve se havia o que tirar. */
  dropSamples(): boolean {
    if (!this.samples) return false;
    this.samples = this.scene.samples = 0;
    this.scene.dispose();
    return true;
  }

  /** `samples`: amostras por pixel só nas bordas das peças (MSAA) */
  constructor(fx: LensUniforms, o: { compact: boolean; samples: number }, grainAmount = 0.022) {
    this.scene = hdrTarget(o.compact, { depthBuffer: true, samples: o.samples, resolveDepthBuffer: false });
    this.scene.texture.name = 'output';
    this.samples = o.samples;
    this.glow = hdrTarget(o.compact);
    this.quarter = new HistoryPass(this.scene.texture);
    const p = uv();
    const q = texture(this.quarter.rt.texture) as any, tx = this.quarter.texel4;
    // o brilho que vaza (três tamanhos) e os raios de sol
    this.spill = new Quad('brilho', vec4(leak(q, p, tx, 1).mul(0.55).add(leak(q, p, tx, 2).mul(0.75)).add(leak(q, p, tx, 3).mul(0.95)).add(rays(q, p).mul(0.9)), 1));
    const develop = (glow: boolean) => {
      let c: any = (texture(this.scene.texture) as any).rgb;
      if (glow) c = c.add((texture(this.glow.texture) as any).rgb.mul(0.4));
      const o = clamp(lens(grade(encode(filmic(c.mul(fx.exposure)))), p, fx), 0, 1).toVar();
      return vec4(o, luma(o));
    };
    this.develop = new Quad('revelar', develop(true));
    this.developBare = new Quad('revelar-seco', develop(false));
    this.present = new Quad('ampliar', upscale(this.ldr.texture, this.t1, grainAmount));
  }

  /** `w`×`h`: tamanho da cena em pixels. */
  setSize(w: number, h: number) {
    this.scene.setSize(w, h); this.ldr.setSize(w, h); this.quarter.setSize(w, h);
    this.t1.value.set(1 / w, 1 / h);
    this.glow.setSize(Math.max(1, w >> 2), Math.max(1, h >> 2));
  }

  /** Tudo o que vem depois da cena já desenhada em `this.scene`. */
  render(r: THREE.WebGPURenderer, cam: THREE.PerspectiveCamera) {
    if (this.bare) { history.ready.value = 0; this.developBare.draw(r, this.ldr); this.present.draw(r, null); return; }
    this.quarter.draw(r, cam);
    trackSun(cam);
    this.spill.draw(r, this.glow);
    this.develop.draw(r, this.ldr);
    this.present.draw(r, null);
  }

  dispose() {
    for (const q of [this.spill, this.develop, this.developBare, this.present, this.quarter]) q.dispose();
    for (const t of [this.scene, this.ldr, this.glow]) t.dispose();
    history.ready.value = 0;
  }
}

/**
 * Amplia a imagem pequena para a tela: onde há borda, mistura ao longo dela (a direção sai dos quatro vizinhos, como no
 * FXAA) em vez de atravessada, e a escada vira linha; no resto, realça de leve. 5 leituras no liso, 9 na borda.
 */
function upscale(src: THREE.Texture, texel: any, grainAmount: number): any {
  return Fn(() => {
    const t = texture(src) as any, p = uv();
    const at = (d: any) => t.sample(p.add(d)).level(float(0));
    const c = at(vec2(0, 0)).toVar();
    const nw = at(texel.mul(vec2(-0.5, -0.5))).a.toVar(), ne = at(texel.mul(vec2(0.5, -0.5))).a.toVar();
    const sw = at(texel.mul(vec2(-0.5, 0.5))).a.toVar(), se = at(texel.mul(vec2(0.5, 0.5))).a.toVar();
    const lo = min(min(nw, ne), min(sw, se)).toVar(), hi = max(max(nw, ne), max(sw, se)).toVar();
    const out = c.rgb.toVar();
    If(hi.sub(lo).greaterThan(max(hi.mul(0.09), 0.028)), () => {
      const dx = sw.add(se).sub(nw.add(ne)), dy = nw.add(sw).sub(ne.add(se));
      const k = float(1).div(min(abs(dx), abs(dy)).add(max(nw.add(ne).add(sw).add(se).mul(0.03125), 0.0078)));
      const dir = clamp(vec2(dx, dy).mul(k), -8, 8).mul(texel).toVar();
      const a = at(dir.mul(-1 / 6)).rgb.add(at(dir.mul(1 / 6)).rgb).mul(0.5).toVar();
      const b = a.mul(0.5).add(at(dir.mul(-0.5)).rgb.add(at(dir.mul(0.5)).rgb).mul(0.25)).toVar();
      const l = luma(b);
      out.assign(select(l.lessThan(lo).or(l.greaterThan(hi)), a, b));
    }).Else(() => {
      const d = c.a.sub(nw.add(ne).add(sw).add(se).mul(0.25));
      out.addAssign(clamp(d.mul(1.6), -0.06, 0.06));
    });
    return vec4(out.add(grain(grainAmount)), 1);
  })();
}

