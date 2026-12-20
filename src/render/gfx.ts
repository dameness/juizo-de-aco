// Renderer (WebGPURenderer com backend WebGPU ou WebGL2) + pipeline de pós-processamento por preset.
import * as THREE from 'three/webgpu';
import {
  pass, mrt, output, normalView, velocity, uniform, vec2, vec3, vec4, float, screenUV, renderOutput,
  mix, smoothstep, length, fract, sin, dot, time, metalness, roughness, texture3D, convertToTexture,
} from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { fxaa } from 'three/addons/tsl/display/FXAANode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { ssr } from 'three/addons/tsl/display/SSRNode.js';
import { lut3D } from 'three/addons/tsl/display/Lut3DNode.js';
import { motionBlur } from 'three/addons/tsl/display/MotionBlur.js';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import { PRESETS, type Preset, type PresetName } from './presets.ts';

export type Backend = 'webgpu' | 'webgl2';

/**
 * Saídas extras (normal, velocidade, metal/rugosidade) zeradas para partículas e efeitos transparentes:
 * com alfa 0 a mistura não mexe nesses alvos, então AO/SSR/TRAA não veem quadrados onde há fogo, chuva ou névoa.
 */
export function effectOutputs() {
  // `output` precisa estar aqui: sem MRT no passo (Baixo) o mrt do material substitui a saída inteira
  // (a mistura desses alvos segue a do material: ver buildPipeline)
  return mrt({ output, normal: vec4(0, 0, 0, 0), velocity: vec4(0, 0, 0, 0), metalrough: vec4(0, 0, 0, 0) });
}

export interface GfxOptions { canvasParent: HTMLElement; preset: PresetName; backend?: Backend | 'auto' }

/** Efeitos de tela controlados pelo jogo (dano, zumbido, câmera lenta, execução). */
export interface ScreenFx {
  vignette: number; // 0..1 extra
  blur: number; // visão turva 0..1
  desat: number; // 0..1
  redFlash: number; // 0..1
  bloodSplat: number; // 0..1 respingo na tela
  flash: number; // 0..1 clarão (raio)
  dofFocus: number; // distância de foco (execução); 0 = desligado
  exposure: number;
}

export class Gfx {
  renderer!: THREE.WebGPURenderer;
  pipeline!: THREE.RenderPipeline;
  backend: Backend = 'webgl2';
  preset: Preset;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(62, 1, 0.05, 2000);
  renderScale = 1;
  readonly fx: ScreenFx = { vignette: 0, blur: 0, desat: 0, redFlash: 0, bloodSplat: 0, flash: 0, dofFocus: 0, exposure: 1 };
  private uFx = {
    vignette: uniform(0), blur: uniform(0), desat: uniform(0), red: uniform(0), splat: uniform(0), flash: uniform(0),
    dofAmount: uniform(0), dofFocus: uniform(5), exposure: uniform(1), grain: uniform(0.035), seed: uniform(0),
  };
  private parent: HTMLElement;
  readonly features: string[] = [];
  private failed: string[] = [];
  /** Nós de pós desligados para medir (scripts/prof-custo.ts); como ?off=, mas trocável sem recarregar. */
  debugOff: string[] = [];

  constructor(opts: GfxOptions) {
    this.parent = opts.canvasParent;
    this.preset = PRESETS[opts.preset];
  }

  async init(backendPref: Backend | 'auto' = 'auto') {
    const hasWebGPU = typeof navigator !== 'undefined' && 'gpu' in navigator && !!(await (navigator as any).gpu?.requestAdapter?.().catch(() => null));
    let want: Backend = backendPref === 'auto' ? (this.preset.preferWebGPU && hasWebGPU ? 'webgpu' : 'webgl2') : backendPref;
    if (want === 'webgpu' && !hasWebGPU) want = 'webgl2';
    this.renderer = new THREE.WebGPURenderer({ antialias: false, forceWebGL: want === 'webgl2', powerPreference: 'high-performance', alpha: false });
    await this.renderer.init();
    this.backend = (this.renderer.backend as any).isWebGPUBackend ? 'webgpu' : 'webgl2';
    if (this.backend === 'webgpu') {
      // se o device cair (driver instável), recarrega no WebGL2
      (this.renderer.backend as any).device?.lost?.then((info: any) => {
        if (info?.reason === 'destroyed') return;
        console.warn('[gfx] WebGPU caiu, voltando ao WebGL2', info?.message);
        const u = new URL(location.href); u.searchParams.set('backend', 'webgl2'); location.replace(u.toString());
      });
    }
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.domElement.id = 'game-canvas';
    this.parent.appendChild(this.renderer.domElement);
    this.renderScale = this.preset.renderScale;
    this.resize();
    window.addEventListener('resize', () => { this.needResize = true; });
    this.buildPipeline();
  }

  /** Redimensionar limpa o canvas: só acontece logo antes de desenhar (senão pisca um quadro preto). */
  private needResize = false;

  setPreset(name: PresetName) {
    this.preset = PRESETS[name];
    this.renderScale = this.preset.renderScale;
    this.resize();
    this.buildPipeline();
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5) * this.renderScale);
    this.renderer.setSize(w, h);
  }

  setRenderScale(s: number) {
    s = Math.max(this.preset.minRenderScale, Math.min(this.preset.renderScale, s));
    if (Math.abs(s - this.renderScale) < 0.02) return;
    this.renderScale = s;
    this.needResize = true;
  }

  /** LUT 3D procedural: sombras frias e azuladas, altas luzes quentes, dessaturação geral, contraste em S. */
  private makeLUT(size = 24): THREE.Data3DTexture {
    const data = new Uint8Array(size * size * size * 4);
    const sCurve = (x: number) => x * x * (3 - 2 * x);
    for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
      let R = r / (size - 1), G = g / (size - 1), B = b / (size - 1);
      const L = 0.2126 * R + 0.7152 * G + 0.0722 * B;
      // dessatura (mantém os laranjas do fogo um pouco mais vivos)
      const warm = Math.max(0, R - B) * Math.max(0, R - G * 0.6);
      const sat = 0.62 + warm * 0.9;
      R = L + (R - L) * sat; G = L + (G - L) * sat; B = L + (B - L) * sat;
      // split toning: sombras para o azul-esverdeado, altas para o âmbar
      const sh = 1 - Math.min(1, L * 2.2), hi = Math.max(0, L - 0.55) * 2;
      R += -0.025 * sh + 0.03 * hi; G += 0.004 * sh + 0.012 * hi; B += 0.03 * sh - 0.03 * hi;
      // contraste
      const c = (x: number) => Math.min(1, Math.max(0, 0.82 * sCurve(Math.min(1, Math.max(0, x))) + 0.18 * x));
      R = c(R); G = c(G); B = c(B);
      // preto levemente levantado (névoa)
      R = 0.012 + R * 0.985; G = 0.014 + G * 0.983; B = 0.018 + B * 0.98;
      const i = (r + g * size + b * size * size) * 4;
      data[i] = R * 255; data[i + 1] = G * 255; data[i + 2] = B * 255; data[i + 3] = 255;
    }
    const tex = new THREE.Data3DTexture(data, size, size, size);
    tex.format = THREE.RGBAFormat; tex.type = THREE.UnsignedByteType;
    tex.minFilter = THREE.LinearFilter; tex.magFilter = THREE.LinearFilter;
    tex.wrapS = tex.wrapT = tex.wrapR = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = false; tex.needsUpdate = true;
    return tex;
  }

  private lut?: THREE.Data3DTexture;

  buildPipeline() {
    const p = this.preset;
    this.features.length = 0;
    if (this.pipeline) this.pipeline.dispose?.();
    this.pipeline = new THREE.RenderPipeline(this.renderer);
    this.pipeline.outputColorTransform = false;
    const needNormal = p.ao !== 'none' || p.ssr;
    const needVel = p.aa === 'traa' || p.motionBlur;
    const scenePass = pass(this.scene, this.camera);
    const mrtNodes: Record<string, any> = { output };
    if (needNormal) mrtNodes.normal = normalView;
    if (needVel) mrtNodes.velocity = velocity;
    if (p.ssr) mrtNodes.metalrough = vec2(metalness, roughness);
    if (Object.keys(mrtNodes).length > 1) {
      // alvos extras misturam como o material (o padrão é sobrescrever): opacos continuam sobrescrevendo e os
      // efeitos transparentes, que escrevem alfa 0 neles (effectOutputs), deixam o que já estava
      const m = mrt(mrtNodes);
      const matBlend = new THREE.BlendMode(THREE.MaterialBlending);
      for (const k of Object.keys(mrtNodes)) if (k !== 'output') m.setBlendMode(k, matBlend);
      scenePass.setMRT(m);
    }
    let color: any = scenePass.getTextureNode('output');
    const depth = scenePass.getTextureNode('depth');

    const dbg = [...this.debugOff, ...(typeof location !== 'undefined' ? new URLSearchParams(location.search).get('off')?.split(',') ?? [] : [])];
    const tryFeature = (name: string, fn: () => void) => {
      if (this.failed.includes(name) || dbg.includes(name)) return;
      try { fn(); this.features.push(name); } catch (e) { this.failed.push(name); console.warn('[gfx] recurso desligado:', name, e); }
    };

    if (p.ao !== 'none') tryFeature('gtao', () => {
      const aoPass = ao(depth, scenePass.getTextureNode('normal'), this.camera);
      aoPass.resolutionScale = p.ao === 'half' ? 0.5 : 1;
      (aoPass as any).radius.value = 0.6;
      (aoPass as any).thickness.value = 1.2;
      const aoVal = aoPass.getTextureNode().sample(screenUV).r;
      color = vec4(color.rgb.mul(mix(float(1), aoVal, 0.85)), color.a);
    });
    if (p.ssr) tryFeature('ssr', () => {
      const mr = scenePass.getTextureNode('metalrough');
      const ssrPass = ssr(scenePass.getTextureNode('output') as any, depth, scenePass.getTextureNode('normal') as any, { metalnessNode: mr.r, roughnessNode: mr.g, reflectNonMetals: true, camera: this.camera } as any);
      (ssrPass as any).resolutionScale = 0.5;
      color = vec4(color.rgb.add(ssrPass.rgb.mul(0.7)), color.a);
    });
    if (p.aa === 'traa') tryFeature('traa', () => {
      color = traa(color, depth, scenePass.getTextureNode('velocity'), this.camera);
    });
    if (p.motionBlur) tryFeature('motionblur', () => {
      color = motionBlur(convertToTexture(color) as any, scenePass.getTextureNode('velocity').mul(0.35));
    });
    if (p.dof) tryFeature('dof', () => {
      const viewZ = scenePass.getViewZNode();
      const d = dof(color, viewZ, this.uFx.dofFocus, float(4), this.uFx.dofAmount.mul(0.012));
      color = mix(color, d as any, this.uFx.dofAmount);
    });
    if (p.bloom) tryFeature('bloom', () => {
      const b = bloom(color, 0.35, 0.45, 0.82);
      color = vec4(color.rgb.add(b.rgb), color.a);
    });

    // exposição + tone mapping + sRGB
    let out: any = renderOutput(vec4(color.rgb.mul(this.uFx.exposure), 1));
    if (p.aa === 'fxaa') tryFeature('fxaa', () => { out = fxaa(out); });
    // LUT
    if (!p.lite) tryFeature('lut', () => {
      this.lut ??= this.makeLUT();
      out = lut3D(out, texture3D(this.lut) as any, 24, float(1));
    });
    // efeitos de tela: visão turva, dessaturação, vinheta, flash vermelho, grão
    const uv = screenUV;
    const fx = this.uFx;
    const centered = uv.sub(0.5);
    const r = length(centered.mul(vec2(1.2, 1)));
    const lum = dot(out.rgb, vec3(0.2126, 0.7152, 0.0722));
    let rgb: any = mix(out.rgb, vec3(lum), fx.desat);
    const vig = smoothstep(0.35, 1.05, r).mul(float(0.5).add(fx.vignette.mul(0.6)));
    rgb = rgb.mul(float(1).sub(vig));
    rgb = mix(rgb, vec3(0.32, 0.0, 0.0), fx.red.mul(smoothstep(0.2, 0.9, r)).mul(0.8));
    rgb = mix(rgb, rgb.mul(vec3(0.45, 0.02, 0.02)), fx.splat.mul(smoothstep(0.45, 0.95, r.add(sin(uv.x.mul(23)).mul(0.04)).add(sin(uv.y.mul(17)).mul(0.04)))));
    rgb = rgb.add(vec3(0.75, 0.8, 0.95).mul(fx.flash));
    const n = fract(sin(dot(uv.add(fract(time.mul(0.37))), vec2(12.9898, 78.233))).mul(43758.5453));
    if (!p.lite) rgb = rgb.add(n.sub(0.5).mul(fx.grain));
    let final: any = dbg.includes('screenfx') ? out : vec4(rgb, 1);
    this.pipeline.outputNode = final;
    this.pipeline.needsUpdate = true;
  }

  render() {
    if (this.needResize) { this.needResize = false; this.resize(); }
    const f = this.fx, u = this.uFx;
    u.vignette.value = f.vignette; u.blur.value = f.blur; u.desat.value = f.desat; u.red.value = f.redFlash;
    u.splat.value = f.bloodSplat; u.flash.value = f.flash; u.exposure.value = f.exposure;
    u.dofAmount.value = f.dofFocus > 0 ? Math.min(1, u.dofAmount.value + 0.1) : Math.max(0, u.dofAmount.value - 0.1);
    if (f.dofFocus > 0) u.dofFocus.value = f.dofFocus;
    if (this.debugNoPost) this.renderer.render(this.scene, this.camera);
    else this.pipeline.render();
  }
  debugNoPost = typeof location !== 'undefined' && location.search.includes('nopost');

  /**
   * Compila no carregamento o que a partida vai desenhar: um quadro a mais em que aparece, sem recorte de vista, um
   * objeto de cada combinação material × tipo × atributos da geometria (o que decide o shader), com todas as luzes
   * acesas (muralha de fogo e a luz dela, sangue, faíscas, chuva, construções longe; `extra` = o que está fora da
   * cena, como cavalos longe). Sem isso cada coisa compilava o shader na primeira vez que aparecia, no meio da luta
   * (tranco de dezenas a centenas de ms no PC fraco). Um só de cada: não sobe para a GPU geometria que nunca seria
   * vista (níveis de detalhe, peças longe). O quadro de verdade vem logo depois e cobre este.
   */
  prewarm(extra: THREE.Object3D[] = []) {
    const tmp = new THREE.Group();
    for (const o of extra) if (!o.parent) tmp.add(o);
    this.scene.add(tmp);
    const saved: THREE.Object3D[] = [], flags: number[] = [];
    const seen = new Set<string>();
    this.scene.traverse((o) => {
      saved.push(o); flags.push((o.visible ? 1 : 0) | (o.frustumCulled ? 2 : 0));
      const m = o as THREE.Mesh;
      if (m.material && m.geometry) {
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        const g = m.geometry;
        const a = o as any;
        const key = `${mats.map((x) => x.id).join(',')}|${o.type}|${a.isInstancedMesh ? 'i' : ''}${a.instanceColor ? 'c' : ''}|${a.skeleton?.bones.length ?? ''}|` +
          `${g.index ? 'x' : ''}|${Object.keys(g.attributes).sort().join(',')}|${o.castShadow ? 's' : ''}${o.receiveShadow ? 'r' : ''}`;
        // repetido: fica de fora (se não tem filhos, que sumiriam junto)
        if (seen.has(key) && !o.children.length) { o.visible = false; return; }
        seen.add(key);
      }
      o.visible = true; o.frustumCulled = false;
    });
    try { this.render(); } finally {
      for (let i = 0; i < saved.length; i++) { saved[i].visible = (flags[i] & 1) !== 0; saved[i].frustumCulled = (flags[i] & 2) !== 0; }
      for (const o of [...tmp.children]) tmp.remove(o);
      this.scene.remove(tmp);
    }
  }

  info() {
    const i = this.renderer.info, pl = (this.renderer as any)._pipelines;
    let objs = 0, lights = 0;
    this.scene.traverseVisible((o) => {
      if ((o as any).isMesh || (o as any).isPoints || (o as any).isLine || (o as any).isSprite) objs++;
      else if ((o as any).isLight && !(o as any).isAmbientLight) lights++;
    });
    // passos = render() por quadro (sombra, cena, pós); luzes = as que entram no shader de cada pixel iluminado
    return { calls: i.render.drawCalls, passes: i.render.frameCalls, tris: i.render.triangles, geos: i.memory.geometries, texs: i.memory.textures,
      progs: pl ? pl.programs.vertex.size + pl.programs.fragment.size : 0, pipes: pl ? pl.caches.size : 0, objs, lights };
  }
}
