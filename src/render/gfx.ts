// Renderer (WebGPURenderer com backend WebGPU ou WebGL2) + pipeline de pós-processamento por preset.
import * as THREE from 'three/webgpu';
import {
  pass, mrt, output, normalView, velocity, positionLocal, positionPrevious, uniform, vec2, vec4, float, screenUV, mix, metalness, roughness, convertToTexture, smoothstep } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { fxaa } from 'three/addons/tsl/display/FXAANode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { ssr } from 'three/addons/tsl/display/SSRNode.js';
import { motionBlur } from 'three/addons/tsl/display/MotionBlur.js';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import { PRESETS, type Preset, type PresetName } from './presets.ts';
import { ShaderKeep } from './shaderkeep.ts';
import { HistoryPass, LitePost, encode, filmic, grade, grain, lens } from './post.ts';

export type Backend = 'webgpu' | 'webgl2';

/**
 * Saídas extras (normal, velocidade, metal/rugosidade) zeradas para partículas e efeitos transparentes:
 * com alfa 0 a mistura não mexe nesses alvos, então AO/SSR/TRAA não veem quadrados onde há fogo, chuva ou névoa.
 * `quick` (0..1): efeito fino ou veloz demais para o filtro temporal do Alto e do Ultra (chuva, faísca, brasa em voo), que dá
 * uns 5% de peso ao quadro de agora e o apagava. Vai no canal azul da velocidade: ali a tela mostra o quadro de agora.
 */
export function effectOutputs(quick: any = null) {
  // `output` precisa estar aqui: sem MRT no passo (Baixo) o mrt do material substitui a saída inteira
  // (a mistura desses alvos segue a do material: ver buildPipeline)
  return mrt({ output, normal: vec4(0, 0, 0, 0), velocity: quick ? vec4(0, 0, 1, quick) : vec4(0, 0, 0, 0), metalrough: vec4(0, 0, 0, 0) });
}

// Posição feita no shader (capim, folha no vento, estandarte): o borrão de movimento e o filtro temporal (Alto e Ultra) medem
// quanto cada ponto andou, e o three comparava com a malha crua: o capim parecia voar pela tela e borrava em volta das fogueiras.
// Aqui o ponto estava no mesmo lugar no quadro anterior: só o movimento da câmera conta.
const nodeMaterial = THREE.NodeMaterial.prototype as any, setupPosition = nodeMaterial.setupPosition;
nodeMaterial.setupPosition = function (this: any, builder: any) {
  const p = setupPosition.call(this, builder);
  if (this.positionNode && builder.needsPreviousData()) (positionPrevious as any).assign(positionLocal);
  return p;
};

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
    dofAmount: uniform(0), dofFocus: uniform(5), exposure: uniform(1),
  };
  private parent: HTMLElement;
  /** pós dos presets leves (Mínimo e Baixo); nos outros quem manda é o `pipeline` */
  private lite: LitePost | null = null;
  /** 1/4 do quadro anterior para os reflexos, nos presets com pipeline */
  private past: HistoryPass | null = null;
  private sceneSize: [number, number] = [1, 1];
  /** o que se desenha antes da cena (o reflexo do chão molhado); `lean` = pular */
  beforeScene: ((w: number, h: number, lean: boolean) => void) | null = null;
  /** nem o Mínimo segura na menor resolução (perf.ts): sem reflexo, sem brilho e sem ampliação */
  private lean = false;
  setLean(on: boolean) {
    if (on === this.lean || !this.lite) return;
    this.lean = on;
    this.lite.setBare(on);
    this.needResize = true;
  }
  /** PC sem folga: abre mão do antisserrilhado da cena antes de a resolução cair mais. Devolve se havia o que tirar. */
  dropSamples(): boolean { return !!this.lite?.dropSamples(); }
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
    // WebGPU não roda na nuvem (sem GPU), então lá fica como sempre foi até ser conferido no PC: ?manter=1 liga, ?manter=0
    // desliga (também no WebGL2, para comparar)
    const manter = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('manter') : null;
    if (manter !== '0' && (this.backend === 'webgl2' || manter === '1')) this.keep = new ShaderKeep(this.renderer);
    // Sombra de peça opaca: o three compilava um shader por material e lia a textura de cor em cada pixel só para achar o
    // alfa, que é 1. Sem a cor, todas usam o mesmo, sem leitura (folha recortada continua com o dela)
    const r = this.renderer as any, shadowNodes = r._getShadowNodes?.bind(r);
    if (shadowNodes) r._getShadowNodes = (m: any) => {
      const c = m.colorNode;
      if (!c || m.transparent || m.alphaTest > 0 || m.alphaTestNode || m.maskNode || m.maskShadowNode || m.castShadowNode) return shadowNodes(m);
      m.colorNode = null;
      try { return shadowNodes(m); } finally { m.colorNode = c; }
    };
    // o tom e o sRGB são nossos (post.ts): o renderer não converte nada
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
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

  /** shaders segurados entre partidas (só no WebGL2 por padrão: ver `init`); null = cada troca recompila tudo */
  private keep: ShaderKeep | null = null;
  /** Chamar ao trocar de partida, antes de descartar a anterior: os shaders dela ficam para a próxima. */
  keepShaders() { this.keep?.keep(true); }

  setPreset(name: PresetName) {
    this.keep?.drop();
    this.preset = PRESETS[name];
    this.renderScale = this.preset.renderScale;
    this.resize();
    this.buildPipeline();
  }

  /** tamanho atual do canvas (mexer nele limpa a tela e refaz os buffers, mesmo que não mude nada) */
  private canvasKey = '';

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    // a ampliação custa pela tela, não pela cena: quando a resolução dinâmica desce, a saída acompanha (até 1,75× a cena)
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5), out = this.preset.outputScale && Math.min(this.preset.outputScale, this.renderScale * 1.75);
    // presets leves: a tela tem o tamanho de saída e só a cena (um alvo à parte) muda com a resolução dinâmica
    const ratio = dpr * (out && !this.lean ? out : this.renderScale), key = `${w}x${h}x${ratio}`;
    if (key !== this.canvasKey) { this.canvasKey = key; this.renderer.setPixelRatio(ratio); this.renderer.setSize(w, h); }
    const k = dpr * this.renderScale;
    this.sceneSize = [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
    this.lite?.setSize(...this.sceneSize);
    this.past?.setSize(...this.sceneSize);
  }

  setRenderScale(s: number) {
    s = Math.max(this.preset.minRenderScale, Math.min(this.preset.renderScale, s));
    if (Math.abs(s - this.renderScale) < 0.02) return;
    this.renderScale = s;
    this.needResize = true;
  }

  /** passo de cena do pipeline atual (prewarmAsync compila os materiais do jeito que ele desenha) */
  private scenePass?: ReturnType<typeof pass>;

  buildPipeline() {
    const p = this.preset;
    this.features.length = 0;
    if (this.pipeline) this.pipeline.dispose?.();
    this.lite?.dispose(); this.lite = null;
    this.past?.dispose(); this.past = null;
    this.scenePass = undefined;
    this.lean = false;
    if (p.lite) {
      const q = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('msaa') : null;
      this.lite = new LitePost(this.uFx, { compact: this.backend === 'webgl2', samples: q !== null ? Number(q) : p.msaa ?? 0 });
      this.lite.setSize(...this.sceneSize);
      this.features.push('brilho', 'raios', 'ampliação');
      return;
    }
    this.pipeline = new THREE.RenderPipeline(this.renderer);
    this.pipeline.outputColorTransform = false;
    const needNormal = p.ao !== 'none' || p.ssr;
    const needVel = p.aa === 'traa' || p.motionBlur;
    const scenePass = pass(this.scene, this.camera);
    this.scenePass = scenePass;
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
    this.past = new HistoryPass(scenePass.renderTarget.texture);
    this.past.setSize(...this.sceneSize);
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
      // de longe o raio de 0,6 m é menor que um pixel e só sobrava chuvisco (o Médio não tem filtro temporal)
      const nearby = smoothstep(-60, -22, scenePass.getViewZNode());
      color = vec4(color.rgb.mul(mix(float(1), aoVal, nearby.mul(0.8))), color.a);
    });
    if (p.ssr) tryFeature('ssr', () => {
      const mr = scenePass.getTextureNode('metalrough');
      const ssrPass = ssr(scenePass.getTextureNode('output') as any, depth, scenePass.getTextureNode('normal') as any, { metalnessNode: mr.r, roughnessNode: mr.g, reflectNonMetals: true, camera: this.camera } as any);
      (ssrPass as any).resolutionScale = 0.5;
      color = vec4(color.rgb.add(ssrPass.rgb.mul(0.7)), color.a);
    });
    if (p.aa === 'traa') tryFeature('traa', () => {
      const now = convertToTexture(color) as any, vel = scenePass.getTextureNode('velocity') as any;
      color = mix(traa(now, depth, vel, this.camera) as any, now, vel.b.saturate()); // o que é veloz, sem filtro (effectOutputs)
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

    // exposição + curva de filme + sRGB, cor, efeitos de tela e grão (as mesmas contas dos presets leves)
    let out: any = vec4(grade(encode(filmic(color.rgb.mul(this.uFx.exposure)))), 1);
    if (p.aa === 'fxaa') tryFeature('fxaa', () => { out = fxaa(out); });
    if (!dbg.includes('screenfx')) out = vec4(lens(out.rgb, screenUV, this.uFx).add(grain(0.016)), 1);
    this.pipeline.outputNode = out;
    this.pipeline.needsUpdate = true;
  }

  render() {
    if (this.needResize) { this.needResize = false; this.resize(); }
    const f = this.fx, u = this.uFx;
    u.vignette.value = f.vignette; u.blur.value = f.blur; u.desat.value = f.desat; u.red.value = f.redFlash;
    u.splat.value = f.bloodSplat; u.flash.value = f.flash; u.exposure.value = f.exposure;
    u.dofAmount.value = f.dofFocus > 0 ? Math.min(1, u.dofAmount.value + 0.1) : Math.max(0, u.dofAmount.value - 0.1);
    if (f.dofFocus > 0) u.dofFocus.value = f.dofFocus;
    const r = this.renderer;
    if (this.debugNoPost) { r.setRenderTarget(null); r.render(this.scene, this.camera); return; }
    if (this.lite) {
      // as matrizes da cena uma vez só: o espelho, a sombra e a cena refaziam tudo (centenas de ossos) cada um
      const s = this.scene;
      s.updateMatrixWorld();
      s.matrixWorldAutoUpdate = false;
      try {
        this.beforeScene?.(...this.sceneSize, this.lean);
        r.setRenderTarget(this.lite.scene);
        r.render(s, this.camera);
      } finally { s.matrixWorldAutoUpdate = true; }
      this.lite.render(r, this.camera);
      return;
    }
    this.beforeScene?.(...this.sceneSize, false);
    this.pipeline.render();
    this.past?.draw(r, this.camera);
    r.setRenderTarget(null);
  }
  debugNoPost = typeof location !== 'undefined' && location.search.includes('nopost');

  /**
   * Compila no carregamento o que a partida vai desenhar: um quadro a mais em que aparece, sem recorte de vista, um
   * objeto de cada combinação material × tipo × atributos da geometria (o que decide o shader), com todas as luzes
   * acesas (muralha de fogo e a luz dela, sangue, faíscas, chuva, construções longe; `extra` = o que está fora da
   * cena, como cavalos longe). Sem isso cada coisa compilava o shader na primeira vez que aparecia, no meio da luta
   * (tranco de dezenas a centenas de ms no PC fraco). Um só de cada: não sobe para a GPU geometria que nunca seria
   * vista (níveis de detalhe, peças longe). O quadro de verdade vem logo depois e cobre este.
   *
   * Sem parar a página: os materiais da cena vão para `compileAsync` do three (compila em
   * paralelo onde há KHR_parallel_shader_compile / pipelines assíncronos do WebGPU, e cede ao navegador entre um item e
   * outro), com `onProgress(feitos, total)`. Depois (`onGpu` avisa) um quadro só com o que o `compileAsync` não cobre (sombras, passes
   * de pós-processamento, e o que o three monta no primeiro desenho), que já sai quase sem compilar.
   */
  async prewarmAsync(extra: THREE.Object3D[] = [], onProgress?: (done: number, total: number) => void, onGpu?: () => void | Promise<void>) {
    const restore = this.warmScene(extra);
    const r = this.renderer as any;
    const t0 = performance.now();
    this.lastWarm = { ms: 0, items: 0, progsAsync: 0, progsFrame: 0, compileMs: 0, drawMs: 0, idleMs: 0 };
    try {
      const p0 = this.info().progs;
      if ((this.scenePass || this.lite) && typeof location !== 'undefined' && new URLSearchParams(location.search).get('warm') !== 'sync') {
        // PassNode.compileAsync não repassa o onProgress do renderer: passa pela chamada dele
        const orig = r.compileAsync.bind(r);
        r.compileAsync = (s: any, c: any, t: any) => orig(s, c, t, (e: ProgressEvent) => { this.lastWarm.items = e.total; onProgress?.(e.loaded, e.total); });
        // com teto de tempo: se o driver nunca avisar que terminou, segue para o quadro de cobertura (compila ali, parado)
        const cap = new Promise<void>((res) => setTimeout(res, 60000));
        const compile = () => {
          if (!this.lite) return (this.scenePass as any).compileAsync(this.renderer);
          this.renderer.setRenderTarget(this.lite.scene); // os programas dependem do formato do alvo
          return this.renderer.compileAsync(this.scene, this.camera).finally(() => this.renderer.setRenderTarget(null));
        };
        try { await Promise.race([compile(), cap]); } catch (e) { console.warn('[gfx] compileAsync falhou, compilando no primeiro quadro', e); } finally { delete r.compileAsync; }
      }
      const p1 = this.info().progs, tc = performance.now();
      this.lastWarm.compileMs = tc - t0;
      this.render();
      const td = performance.now();
      this.lastWarm.drawMs = td - tc;
      this.lastWarm.progsAsync = p1 - p0; this.lastWarm.progsFrame = this.info().progs - p1;
      this.keep?.keep();
      // a tela de carregamento pode estar escondida (troca curta): o quadro com tudo à mostra não pode ficar no canvas
      // enquanto a GPU termina; o de verdade, desenhado antes de ceder ao navegador, cobre
      restore();
      this.render();
      await onGpu?.();
      // o driver só compila de fato no primeiro desenho (SwiftShader/ANGLE, e vários drivers de GPU de verdade): sem esperar
      // aqui o jogo seria solto com a GPU ainda ocupada e os primeiros quadros demorariam segundos
      await this.gpuIdle();
      this.lastWarm.idleMs = performance.now() - td;
    } finally { restore(); this.lastWarm.ms = performance.now() - t0; }
  }

  /** Espera a GPU acabar o que já recebeu, sem travar a página (cerca do WebGL consultada aos poucos; fila do WebGPU). */
  async gpuIdle(timeoutMs = 30000): Promise<void> {
    const be = this.renderer.backend as any;
    if (this.backend === 'webgpu') { await be.device?.queue?.onSubmittedWorkDone?.(); return; }
    const gl = be.gl as WebGL2RenderingContext | undefined;
    const sync = gl?.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!gl || !sync) return;
    gl.flush();
    const t0 = performance.now();
    await new Promise<void>((resolve) => {
      const poll = () => {
        const st = gl.clientWaitSync(sync, 0, 0);
        if (st === gl.ALREADY_SIGNALED || st === gl.CONDITION_SATISFIED || st === gl.WAIT_FAILED || performance.now() - t0 > timeoutMs) { gl.deleteSync(sync); resolve(); }
        else setTimeout(poll, 20);
      };
      poll();
    });
  }
  /** Última pré-compilação: itens e programas pedidos ao compileAsync, programas que ainda sobraram para o quadro de cobertura. */
  lastWarm = { ms: 0, items: 0, progsAsync: 0, progsFrame: 0, compileMs: 0, drawMs: 0, idleMs: 0 };

  /** Deixa à mostra um objeto de cada combinação material × tipo × atributos (ver `prewarm`); devolve quem desfaz. */
  private warmScene(extra: THREE.Object3D[]): () => void {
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
          `${g.index ? 'x' : ''}|${Object.keys(g.attributes).sort().join(',')}|${o.castShadow ? 's' : ''}${o.receiveShadow ? 'r' : ''}|${o.layers.mask}`;
        // repetido, ou ainda sem malha (terreno que espera o nível de detalhe): fica de fora (se não tem filhos, que sumiriam junto)
        if ((seen.has(key) || !g.attributes.position) && !o.children.length) { o.visible = false; return; }
        seen.add(key);
      }
      o.visible = true; o.frustumCulled = false;
    });
    let undone = false;
    return () => {
      if (undone) return;
      undone = true;
      for (let i = 0; i < saved.length; i++) { saved[i].visible = (flags[i] & 1) !== 0; saved[i].frustumCulled = (flags[i] & 2) !== 0; }
      for (const o of [...tmp.children]) tmp.remove(o);
      this.scene.remove(tmp);
    };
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
