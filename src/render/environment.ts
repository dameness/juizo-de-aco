// Céu, sol e lua, névoa, mapa de ambiente e fogo das tochas. O clima vai de um entardecer dourado de tempestade a uma
// noite de chuva com lua entre as nuvens. As cores daqui alimentam a atmosfera (light.ts), que céu, névoa, água e chão
// molhado dividem: por isso tudo na tela parece estar debaixo da mesma luz.
import * as THREE from 'three/webgpu';
import {
  Fn, If, attribute, clamp, float, max, mix, positionLocal, positionWorld, smoothstep, texture, time, uniform, uv, vec2, vec3,
} from 'three/tsl';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import type { Gfx } from './gfx.ts';
import type { LightDef, WorldDef } from '../sim/world/types.ts';
import { tex, wetness } from './materials.ts';
import { Fires } from './fire.ts';
import { effectOutputs } from './gfx.ts';
import { BakedWorld, TorchField, atmo, bakedSun, buildFog, haze, realShadow, torchData, uGlow, uploadTorches } from './light.ts';
import { LAYER } from './layers.ts';
import { FloorMirror } from './mirror.ts';

export interface Weather {
  /** 0 = entardecer, 1 = noite de chuva. */
  night: number;
  rain: number;
  lightning: number;
}

type RGB = [number, number, number];
interface Mood {
  /** luz do sol ou da lua (linear, já com a força) */
  sun: RGB;
  /** luz do céu (de cima) e rebatida do chão (de baixo) */
  sky: RGB; ground: RGB;
  zenith: RGB; horizon: RGB; glow: RGB;
  /** preenchimento frio do lado da câmera, só para gente e cavalo */
  fill: number;
}
/** Entardecer: sol baixo rasgando a tempestade, sombra fria e azulada. */
const DUSK: Mood = {
  sun: [4.35, 2.85, 1.62], sky: [0.80, 0.93, 1.18], ground: [0.38, 0.31, 0.23],
  zenith: [0.055, 0.095, 0.18], horizon: [0.185, 0.215, 0.27], glow: [0.98, 0.53, 0.25], fill: 0.4,
};
/** Noite: lua azul, breu quente em volta das tochas. */
const NIGHT: Mood = {
  sun: [0.95, 1.3, 2.2], sky: [0.17, 0.235, 0.39], ground: [0.06, 0.062, 0.075],
  zenith: [0.008, 0.014, 0.031], horizon: [0.026, 0.040, 0.070], glow: [0.080, 0.115, 0.195], fill: 0.62,
};
const setMix = (c: THREE.Color, a: RGB, b: RGB, k: number) => c.setRGB(a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k);
const ss = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** De onde vem a luz em cada mapa: mesma direção no chão, altura (graus) conforme o que há em volta. No pátio o sol é alto
 *  para passar por cima do muro de 8 m; no campo é baixo, para as sombras compridas. */
const SUN_AZ = Math.atan2(-25, -40);
const SUN_EL: Record<string, number> = { courtyard: 47, valley: 27, tiltyard: 25, sandbox: 27 };
export function sunDirection(world: Pick<WorldDef, 'name'>): THREE.Vector3 {
  const el = THREE.MathUtils.degToRad(SUN_EL[world.name] ?? 27);
  return new THREE.Vector3(Math.cos(SUN_AZ) * Math.cos(el), Math.sin(el), Math.sin(SUN_AZ) * Math.cos(el));
}

export class Environment {
  readonly weather: Weather = { night: 0, rain: 0, lightning: 0 };
  readonly sun: THREE.DirectionalLight;
  readonly hemi: THREE.HemisphereLight;
  /** Luz de preenchimento fria vinda do lado da câmera: à noite os lutadores não viram silhuetas. */
  readonly fill: THREE.DirectionalLight;
  /** todas as tochas numa luz só (ver light.ts) */
  readonly torchField = new TorchField();
  /** Reforço do preenchimento (a prévia do menu ilumina o cavaleiro escolhido). */
  fillBoost = 0;
  readonly sky: THREE.Mesh;
  private readonly baked = new BakedWorld();
  private fwd = new THREE.Vector3();
  private uNight = uniform(0);
  private uFlash = uniform(0);
  private uCover = uniform(0.5);
  /** serras pintadas no horizonte dos mapas planos (o vale tem as de verdade) */
  private uHills = uniform(0);
  private torches: Torch[] = [];
  private flames: THREE.Mesh | null = null;
  private flameList: Torch[] = [];
  private sorted: { tt: Torch; d: number }[] = [];
  private pool: THREE.PointLight[] = [];
  private csm: any = null;
  private envRT: THREE.RenderTarget | null = null;
  private fires: Fires | null = null;
  /** mapa aberto e grande (vale) ou fechado (pátio, liça): muda a névoa */
  private big = false;
  // eixos da câmera de sombra (lookAt do sol para o alvo, com +Y para cima): para trás, direita e cima
  private lBack = new THREE.Vector3(); private lRight = new THREE.Vector3(); private lUp = new THREE.Vector3();
  private focus = new THREE.Vector3();

  /** espelho do chão molhado: só no mapa calçado (o pátio) */
  private mirror: FloorMirror | null = null;

  private gfx: Gfx;
  constructor(gfx: Gfx) {
    this.gfx = gfx;
    const scene = gfx.scene;
    scene.fogNode = buildFog();
    this.hemi = new THREE.HemisphereLight(0xffffff, 0xffffff, 1);
    this.fill = new THREE.DirectionalLight(0x9aa8c4, 0);
    this.fill.castShadow = false;
    this.fill.userData.onlyBodies = true;
    this.sun = new THREE.DirectionalLight(0xffffff, 1);
    // a sombra assada do cenário entra na cor da luz: vale para tudo o que o sol ilumina, em qualquer material
    (this.sun as any).colorNode = (atmo.sun as any).mul(bakedSun);
    for (const l of [this.hemi, this.fill, this.sun, this.torchField]) { l.layers.enableAll(); scene.add(l); }
    scene.add(this.fill.target, this.sun.target);

    this.sky = new THREE.Mesh(new THREE.SphereGeometry(900, 32, 20), skyMaterial(this.uNight, this.uFlash, this.uCover, this.uHills));
    this.sky.frustumCulled = false;
    // por último entre os opacos (os transparentes vêm depois de qualquer jeito): só pinta o que nada cobriu
    this.sky.renderOrder = 1000;
    this.sky.layers.enable(LAYER.mirror);
    scene.add(this.sky);
    this.aim(sunDirection({ name: 'valley' }));
    this.applyShadowPreset();
    gfx.beforeScene = (w, h, lean) => this.drawMirror(w, h, lean);
    this.update(0, new THREE.Vector3());
  }

  /** Mundo novo: direção do sol, luz assada (sombra, oclusão, tochas) e o fogo das tochas. */
  setWorld(world: WorldDef) {
    this.big = !!world.terrain;
    this.aim(sunDirection(world));
    this.baked.use(world, atmo.sunDir.value);
    this.setLights(world.lights);
    const paved = !world.terrain && world.statics.some((s) => s.tag === 'ground' && s.mat === 'cobble');
    if (paved) this.mirror ??= new FloorMirror(this.gfx.backend === 'webgl2'); else { this.mirror?.dispose(); this.mirror = null; }
  }

  /** Antes da cena: o reflexo do chão molhado (nada a fazer no seco ou nos mapas de terra). `w`,`h`: tamanho da cena. */
  drawMirror(w: number, h: number, lean: boolean) {
    if (!this.mirror) return;
    if (lean || wetness.value < 0.25) { FloorMirror.off(); return; }
    this.mirror.setSize(w >> 1, h >> 1);
    this.mirror.render(this.gfx.renderer, this.gfx.scene, this.gfx.camera, 0, this.sun);
  }

  private aim(d: THREE.Vector3) {
    atmo.sunDir.value.copy(d);
    atmo.sunFlat.value.set(d.x, d.z).normalize();
    this.lBack.copy(d);
    this.lRight.set(0, 1, 0).cross(this.lBack).normalize();
    this.lUp.copy(this.lBack).cross(this.lRight).normalize();
  }

  applyShadowPreset() {
    const p = this.gfx.preset;
    const s = this.sun.shadow;
    this.sun.castShadow = p.shadowCascades > 0;
    s.mapSize.set(p.shadowMapSize, p.shadowMapSize);
    s.bias = p.staticShadows ? -0.0004 : -0.0012;
    s.normalBias = 0.03;
    // Mínimo e Baixo: só gente, cavalos e objetos soltos no mapa de sombra; a do cenário já está assada
    s.camera.layers.mask = (1 << LAYER.shadow) | (p.staticShadows ? 1 : 0);
    realShadow.value = p.staticShadows ? p.shadowFar : 0;
    // sem a CSM a sombra volta à padrão: a propriedade tem de sumir (o three testa `!== undefined`; com null o shader
    // saía com "* null" e não compilava ao trocar de preset no meio da partida, ex. Alto → Mínimo → Baixo)
    if (this.csm) { this.csm.dispose?.(); this.csm = null; delete (s as any).shadowNode; }
    if (p.shadowCascades > 1) {
      delete (s as any).filterNode;
      try {
        s.camera.near = 1; s.camera.far = 400;
        s.camera.left = -200; s.camera.right = 200; s.camera.top = 200; s.camera.bottom = -200;
        this.csm = new CSMShadowNode(this.sun, { cascades: p.shadowCascades, maxFar: p.shadowFar, mode: 'practical', lightMargin: 60 } as any);
        (s as any).shadowNode = this.csm;
      } catch (e) {
        console.warn('[env] CSM falhou, usando sombra simples', e);
        this.csm = null;
      }
    }
    if (!this.csm) {
      (s as any).filterNode = softEdge;
      const r = p.shadowFar * 0.5;
      s.camera.left = -r; s.camera.right = r; s.camera.top = r; s.camera.bottom = -r;
      s.camera.near = 1; s.camera.far = 120;
      s.camera.updateProjectionMatrix();
    }
    (s as any).needsUpdate = true;
  }

  /**
   * Mapa de ambiente (céu + brilhos de fogo) pré-filtrado: é o que a armadura reflete. Uma faixa clara e dourada no
   * horizonte do sol, céu frio em cima e chão escuro: o aço ganha a linha de luz e o contraste. Gerador, cena de apoio e
   * alvo são os mesmos a cada troca (partida nova ou o clima escurecendo): só as cores mudam. Um alvo novo a cada troca
   * trocava a textura do ambiente de todos os materiais, e cada um recompilava o shader no meio da partida (~40
   * programas de uma vez: um tranco).
   */
  private envBake: { pmrem: THREE.PMREMGenerator; scene: THREE.Scene; warm: any } | null = null;
  bakeEnvMap() {
    if (!this.envBake) {
      const scene = new THREE.Scene();
      const warm = uniform(new THREE.Color());
      const m = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, fog: false });
      const d = positionWorld.normalize();
      const s = max(d.dot(atmo.sunDir), 0), s4 = s.mul(s).mul(s).mul(s);
      const up = float(1).sub(max(d.y, 0).mul(-2.6).exp());
      const band = d.y.mul(d.y).mul(-70).exp();
      const sky = mix(haze(d).mul(band.mul(0.9).add(0.75)), (atmo.zenith as any).mul(1.5), up).add((atmo.sun as any).mul(s4.mul(s4).mul(0.32).add(s4.mul(0.05))));
      m.colorNode = mix((atmo.horizon as any).mul(vec3(0.16, 0.13, 0.10)), sky, smoothstep(-0.12, 0.03, d.y));
      scene.add(new THREE.Mesh(new THREE.SphereGeometry(10, 32, 16), m));
      // brilhos quentes de fogo ao redor (o metal precisa refletir o fogo)
      const wm = new THREE.MeshBasicNodeMaterial({ fog: false });
      wm.colorNode = warm;
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2 + 0.4;
        const b = new THREE.Mesh(new THREE.SphereGeometry(0.6 + (i % 2) * 0.4, 8, 6), wm);
        b.position.set(Math.cos(a) * 8, -0.5 + (i % 3) * 0.8, Math.sin(a) * 8);
        scene.add(b);
      }
      this.envBake = { pmrem: new THREE.PMREMGenerator(this.gfx.renderer), scene, warm };
    }
    const eb = this.envBake, n = this.weather.night, L = this.weather.lightning;
    this.weather.lightning = 0; // o clarão do raio não pode ficar gravado no reflexo
    this.colors();
    this.weather.lightning = L;
    eb.warm.value.setRGB(1.0, 0.42, 0.13).multiplyScalar(1.2 + n * 5.5);
    this.envRT = eb.pmrem.fromScene(eb.scene, 0.02, 0.1, 100, this.envRT ? { renderTarget: this.envRT as any } : {});
    if (this.gfx.scene.environment !== this.envRT.texture) this.gfx.scene.environment = this.envRT.texture;
    this.gfx.scene.environmentIntensity = 0.95 + n * 0.35;
  }

  private setLights(defs: LightDef[]) {
    if (this.flames) { this.flames.removeFromParent(); this.flames.geometry.dispose(); (this.flames.material as THREE.Material).dispose(); this.flames = null; }
    this.fires?.dispose();
    this.fires = new Fires(this.gfx.scene, defs, this.gfx.preset.particleScale);
    this.torches = defs.map((def, i) => ({ def, slot: i + 1, pos: new THREE.Vector3(def.pos.x, def.pos.y, def.pos.z), size: 0, seed: i * 1.37 }));
    this.buildFlames();
    this.sorted = this.torches.map((tt) => ({ tt, d: 0 }));
  }

  /**
   * Chama e halo de cada fogo: todos numa malha só (um draw call), quads virados para a câmera refeitos por quadro. O
   * halo faz as vezes da luz espalhada no ar úmido; a chama é uma língua que o ruído dobra.
   */
  private buildFlames() {
    const lit = this.torches.filter((t) => t.def.kind !== 'window');
    if (!lit.length) return;
    const n = lit.length * 2, g = new THREE.BufferGeometry();
    const pos = new THREE.BufferAttribute(new Float32Array(n * 12), 3).setUsage(THREE.DynamicDrawUsage);
    const uvs = new Float32Array(n * 8), kind = new Float32Array(n * 8), idx = new Uint16Array(n * 6);
    for (let i = 0; i < n; i++) {
      uvs.set([0, 0, 1, 0, 1, 1, 0, 1], i * 8);
      // x: 0 halo, 1 chama · y: fase
      for (let k = 0; k < 4; k++) { kind[i * 8 + k * 2] = i % 2; kind[i * 8 + k * 2 + 1] = (i >> 1) * 1.37; }
      idx.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3], i * 6);
    }
    g.setAttribute('position', pos);
    g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    g.setAttribute('kind', new THREE.BufferAttribute(kind, 2));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    const m = new THREE.Mesh(g, flameMaterial());
    m.frustumCulled = false;
    m.matrixAutoUpdate = false;
    m.renderOrder = 6;
    m.layers.enable(LAYER.mirror);
    this.gfx.scene.add(m);
    this.flames = m;
    this.flameList = lit;
  }

  /** Cores do momento (noite, relâmpago) para o sol, o céu e a névoa. */
  private colors() {
    const w = this.weather, n = w.night, L = w.lightning;
    // o sol se põe antes de a lua clarear: no meio do caminho só o céu ilumina
    const day = 1 - ss(0.22, 0.6, n), moon = ss(0.45, 0.85, n);
    const k = ss(0.05, 0.75, n);
    const s = atmo.sun.value;
    s.setRGB(DUSK.sun[0] * day + NIGHT.sun[0] * moon + 5 * L, DUSK.sun[1] * day * (1 - n * 0.4) + NIGHT.sun[1] * moon + 5.6 * L, DUSK.sun[2] * day * (1 - n * 0.6) + NIGHT.sun[2] * moon + 7 * L);
    setMix(atmo.zenith.value, DUSK.zenith, NIGHT.zenith, k);
    setMix(atmo.horizon.value, DUSK.horizon, NIGHT.horizon, k);
    setMix(atmo.glow.value, DUSK.glow, NIGHT.glow, k);
    // pôr do sol: a barra do horizonte avermelha antes de apagar
    const red = ss(0.08, 0.35, n) * (1 - ss(0.4, 0.75, n));
    atmo.glow.value.g *= 1 - red * 0.35; atmo.glow.value.b *= 1 - red * 0.3;
    if (L > 0) for (const c of [atmo.zenith.value, atmo.horizon.value, atmo.glow.value]) { c.r += 0.16 * L; c.g += 0.19 * L; c.b += 0.26 * L; }
    setMix(this.hemi.color, DUSK.sky, NIGHT.sky, k);
    setMix(this.hemi.groundColor, DUSK.ground, NIGHT.ground, k);
    this.hemi.intensity = 1 + L * 4;
    // no vale a noite é de campo aberto, sem tocha por perto: lua e céu mais fortes para dar para lutar
    if (this.big) {
      const m = 1 + k * 0.9, a = 1 + k * 3;
      s.multiplyScalar(m); this.hemi.color.multiplyScalar(a); this.hemi.groundColor.multiplyScalar(a);
      atmo.horizon.value.multiplyScalar(1 + k * 0.6); atmo.glow.value.multiplyScalar(1 + k * 0.6); atmo.zenith.value.multiplyScalar(1 + k * 0.4);
    }
    this.uNight.value = n;
    this.uFlash.value = L;
    this.uHills.value = this.big ? 0 : 1;
    this.uCover.value = 0.42 + Math.max(n, w.rain) * 0.3;
    // névoa: deita no fundo do vale e engrossa com a chuva; no pátio é baixa e fina (dá profundidade ao muro do fundo)
    const base = this.big ? 0.0011 + n * 0.0012 + w.rain * 0.0016 : n > 0.5 ? 0.022 : 0.0045;
    const fall = this.big ? 0.032 : 0.2;
    atmo.fogB.value = fall;
    atmo.fogA.value = base * Math.exp(-fall * Math.max(-2, this.focus.y));
    atmo.fogFlat.value = this.big ? 0.0006 + w.rain * 0.0007 : 0.0018;
  }

  /** Atualiza clima, céu, sombra e fogo. */
  update(t: number, camPos: THREE.Vector3, cam?: THREE.Camera) {
    if (cam && this.fires) this.fires.update(cam);
    const n = this.weather.night, pr = this.gfx.preset;
    this.focus.copy(camPos);
    this.colors();
    if (cam) cam.getWorldDirection(this.fwd); else this.fwd.set(0, 0, -1);
    this.fwd.y = 0; if (this.fwd.lengthSq() < 1e-6) this.fwd.set(0, 0, -1); this.fwd.normalize();
    // a sombra acompanha a câmera. Sem CSM: o quadrado do mapa fica à frente dela (atrás ninguém vê) e anda em passos de um
    // texel no plano da luz, para a borda da sombra não tremular
    const tp = this.sun.target.position;
    if (!this.csm && this.sun.castShadow) {
      const texel = pr.shadowFar / pr.shadowMapSize, f = this.focus.addScaledVector(this.fwd, pr.shadowFar * 0.3);
      const x = Math.round(f.dot(this.lRight) / texel) * texel, y = Math.round(f.dot(this.lUp) / texel) * texel, z = f.dot(this.lBack);
      tp.set(0, 0, 0).addScaledVector(this.lRight, x).addScaledVector(this.lUp, y).addScaledVector(this.lBack, z);
    } else tp.copy(camPos);
    this.sun.position.copy(tp).addScaledVector(this.lBack, 58);
    this.sky.position.copy(camPos);
    // preenchimento: de trás e acima da câmera para onde ela olha
    this.fill.position.copy(camPos).addScaledVector(this.fwd, -6);
    this.fill.position.x += this.fwd.z * 3; this.fill.position.y += 7; this.fill.position.z += -this.fwd.x * 3;
    this.fill.target.position.copy(camPos).addScaledVector(this.fwd, 8);
    this.fill.intensity = DUSK.fill + (NIGHT.fill - DUSK.fill) * n + this.fillBoost;

    this.syncTorches(t, camPos, n);
    if (cam) this.syncFlames(cam);
  }

  /** Força de cada fogo no momento. No Ultra as duas mais próximas viram luz pontual com sombra e saem do campo. */
  private syncTorches(t: number, camPos: THREE.Vector3, n: number) {
    const maxL = this.gfx.preset.maxPointLights, sorted = this.sorted;
    if (maxL > 0) {
      for (let i = 0; i < sorted.length; i++) sorted[i].d = camPos.distanceToSquared(sorted[i].tt.pos);
      sorted.sort(byDist);
    }
    while (this.pool.length < maxL) {
      const l = new THREE.PointLight(0xff8a3a, 0, 12, 2);
      l.castShadow = this.gfx.preset.torchShadows;
      l.layers.enableAll();
      l.shadow.camera.layers.mask = (1 << LAYER.shadow) | 1;
      l.shadow.bias = -0.004;
      this.gfx.scene.add(l);
      this.pool.push(l);
    }
    // o preset desceu (Opções ou o autoajuste): luz a mais sai da cena; apagada, ela ainda pesava em todo pixel iluminado
    while (this.pool.length > maxL) this.pool.pop()!.removeFromParent();
    for (const l of this.pool) l.intensity = 0;
    const power = 0.62 + n * 0.55;
    for (let i = 0; i < sorted.length; i++) {
      const tt = sorted[i].tt, d = tt.def;
      const flick = d.kind === 'window' ? 1 : 0.78 + 0.22 * (Math.sin(t * 13 + tt.seed * 7) * 0.5 + Math.sin(t * 7.3 + tt.seed) * 0.3 + Math.sin(t * 23 + tt.seed * 3) * 0.2);
      tt.size = (d.kind === 'brazier' ? 1.25 : d.kind === 'fire' ? 1.3 + 0.7 * (d.size ?? 1) : 0.62) * (0.9 + flick * 0.2);
      const I = d.intensity * flick * power, real = i < maxL;
      if (tt.slot < 256) torchData[tt.slot * 4 + 3] = real ? 0 : I;
      if (real) {
        const l = this.pool[i];
        // no meio da chama: rente ao chão, a da fogueira estourava o capim em volta
        l.position.set(d.pos.x, d.pos.y + (d.kind === 'fire' ? 0.95 : d.kind === 'brazier' ? 0.4 : 0.15), d.pos.z);
        l.color.setRGB(1, 0.42, 0.13);
        l.distance = Math.sqrt(3.6 * I);
        l.intensity = I;
      }
    }
    uGlow.value = power;
    uploadTorches();
  }

  /** Quads das chamas e halos no plano da câmera. */
  private syncFlames(cam: THREE.Camera) {
    const m = this.flames;
    if (!m) return;
    cam.updateMatrixWorld(); // a câmera acabou de mexer neste quadro
    const e = cam.matrixWorld.elements;
    const rx = e[0], ry = e[1], rz = e[2], ux = e[4], uy = e[5], uz = e[6];
    const pa = m.geometry.getAttribute('position') as THREE.BufferAttribute, p = pa.array as Float32Array;
    const L = this.flameList;
    for (let i = 0; i < L.length; i++) {
      const tt = L[i], x = tt.pos.x, y = tt.pos.y, z = tt.pos.z;
      quad(p, i * 24, x, y + 0.1, z, tt.size * 1.9, tt.size * 1.9, rx, ry, rz, ux, uy, uz);
      // a chama nasce no topo da tocha e sobe sempre na vertical
      const h = tt.size * 0.85, w = tt.size * 0.4;
      quad(p, i * 24 + 12, x, y - 0.12 + h * 0.62, z, w, h * 0.7, rx, 0, rz, 0, 1, 0);
    }
    pa.needsUpdate = true;
  }
}

/** Quad de meia largura w e meia altura h com centro (x,y,z) nos eixos r e u. */
function quad(p: Float32Array, o: number, x: number, y: number, z: number, w: number, h: number, rx: number, ry: number, rz: number, ux: number, uy: number, uz: number) {
  for (let k = 0; k < 4; k++) {
    const a = k === 1 || k === 2 ? w : -w, b = k > 1 ? h : -h;
    p[o + k * 3] = x + rx * a + ux * b; p[o + k * 3 + 1] = y + ry * a + uy * b; p[o + k * 3 + 2] = z + rz * a + uz * b;
  }
}

/** Sombra de uma leitura borrada (4 amostras do filtro de hardware) que some na borda do quadrado do mapa. */
const softEdge = Fn(({ depthTexture, shadowCoord }: any, builder: any) => {
  const c = shadowCoord.xy, px = float(0.9).div(float(depthTexture.image.width));
  const s = (x: number, y: number) => texture(depthTexture, c.add(vec2(x, y).mul(px))).compare(shadowCoord.z);
  // (na grama uma leitura basta: são muitos fios um sobre o outro)
  const lit = builder.material.userData.oneTap ? s(0, 0) : s(0.5, 1).add(s(-1, 0.5)).add(s(-0.5, -1)).add(s(1, -0.5)).mul(0.25);
  const e = c.sub(0.5).abs();
  return mix(lit, float(1), smoothstep(0.4, 0.49, max(e.x, e.y)));
});

/**
 * Céu: horizonte dourado do lado do sol, zênite frio, nuvens de tempestade com a borda acesa e o disco do sol (ou da
 * lua) atrás delas. A cor de base é a mesma da névoa (haze), então o horizonte emenda com o vale.
 */
function skyMaterial(night: any, flash: any, cover: any, hills: any): THREE.MeshBasicNodeMaterial {
  const m = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false });
  const d = positionLocal.normalize().toVar('skyDir');
  const noise = tex('noise_rgba');
  const s = max(d.dot(atmo.sunDir), 0), s2 = s.mul(s), s8 = s2.mul(s2).mul(s2).mul(s2), s64 = s8.mul(s8).mul(s8).mul(s8).mul(s8).mul(s8).mul(s8).mul(s8);
  const up = float(1).sub(max(d.y, 0).mul(-3.6).exp());
  const sun = atmo.sun as any;
  const base = mix(haze(d), atmo.zenith as any, up);
  // nuvens num teto plano: perto do horizonte elas se achatam e somem na névoa
  const p = d.xz.div(max(d.y, 0).add(0.16)).mul(0.17).add(vec2(time.mul(0.0035), time.mul(0.0018)));
  const big = texture(noise, p), fine = texture(noise, p.mul(3.1).add(vec2(time.mul(0.004), 0)));
  const c = big.r.mul(0.72).add(fine.a.mul(0.28)).toVar('cloud');
  // a mesma nuvem um passo em direção ao sol: onde ela afina para lá, a borda está acesa
  const c2 = texture(noise, p.add((atmo.sunFlat as any).mul(0.035))).r.mul(0.72).add(fine.a.mul(0.28));
  const thick = smoothstep(float(0.93).sub(cover), float(1.2).sub(cover), c.add(0.1));
  const vis = thick.mul(smoothstep(0.015, 0.14, d.y));
  const edge = clamp(c.sub(c2).mul(4.5).add(0.32), 0, 1).mul(float(1).sub(thick.mul(0.55)));
  const dark = mix(haze(d).mul(0.5), (atmo.zenith as any).mul(0.75), smoothstep(0, 0.5, d.y));
  const lit = (atmo.glow as any).mul(edge.mul(s2.mul(0.9).add(0.35))).add(sun.mul(edge.mul(s8).mul(0.4)));
  const halo = sun.mul(s8.mul(0.05).add(s64.mul(0.35)));
  // disco: o sol estoura (o bloom espalha); a lua é um disco com manchas
  const disc = smoothstep(0.99955, 0.99985, d.dot(atmo.sunDir));
  const face = mix(float(9), fine.r.mul(1.4).add(0.9), night);
  const clear = float(1).sub(vis.mul(0.88));
  const air = mix(base.add(halo), dark.add(lit), vis).add(sun.mul(disc).mul(face).mul(clear)).add(halo.mul(vis).mul(0.35))
    .add(vec3(0.5, 0.58, 0.8).mul(flash).mul(c.mul(c).mul(1.6)));
  // serra ao longe (mapas planos): uma linha apagada no fundo, a cordilheira nevada com relevo e os morros de mata na frente;
  // o pé some na névoa. Só calcula na faixa do horizonte, e nada no vale, que tem serra de verdade
  m.colorNode = Fn(() => {
    const out = air.toVar();
    If(hills.greaterThan(0).and(d.y.lessThan(0.2)), () => {
      const y = d.y, zen = atmo.zenith as any, hor = atmo.horizon as any, sf = atmo.sunFlat as any, sd = atmo.sunDir as any;
      const flat = d.xz.div(max(d.xz.length(), 0.05)).toVar(), far = haze(d).toVar();
      const read = (q: any) => texture(noise, q).level(float(0));
      const cut = (h: any) => smoothstep(-0.0022, 0.0022, h.sub(y)).mul(hills);
      const airy = (fall: number, a: number, b: number) => clamp(y.mul(fall).exp().mul(a).add(b), 0, 1);
      const n1 = read(flat.mul(0.43).add(0.31)).toVar(), n2 = read(flat.mul(1.35).add(0.7)).toVar();
      const back = n1.b.mul(0.1).add(n2.r.sub(0.5).mul(0.05)).add(0.045);
      const crest = n1.r.mul(0.115).add(n2.b.sub(0.5).mul(0.055)).add(n2.a.sub(0.5).mul(0.012)).add(0.012).toVar();
      const front = n2.r.mul(0.03).add(n2.a.sub(0.5).mul(0.008)).add(0.004);
      // relevo: o ruído enrolado em volta de quem olha (descer a encosta é andar para fora do círculo) e lido duas vezes,
      // lado a lado: a diferença inclina a encosta e acende a face virada para o sol
      const side = vec2(flat.y.negate(), flat.x).toVar(), at = flat.mul(crest.mul(0.3).sub(y).add(0.1).mul(6).add(2.3)).toVar();
      const relief = (n: any) => n.b.mul(0.6).add(n.a.mul(0.12)).add(n.r.mul(0.28));
      const h = relief(read(at)).toVar(), k = h.sub(relief(read(at.add(side.mul(0.018))))).mul(11).toVar();
      const toward = sf.dot(flat).negate().toVar();
      const lit = max(toward.add(k.mul(sf.dot(side))).mul(sd.xz.length()).add(sd.y.mul(0.6)), 0).div(k.mul(k).add(1.36).sqrt());
      const snow = smoothstep(0.045, 0.075, y.add(h.sub(0.5).mul(0.06)).sub(k.abs().mul(0.006)));
      const rock = mix(vec3(0.105, 0.095, 0.085), vec3(0.62, 0.65, 0.70), snow).mul(mix(float(0.55), float(1.1), smoothstep(0.38, 0.66, h)))
        .mul(sun.mul(lit).add(zen.mul(2.2)).add(hor).mul(0.4));
      const wood = vec3(0.020, 0.030, 0.018).mul(n2.a.add(0.6)).mul(sun.mul(clamp(toward.mul(0.5).add(0.5), 0.1, 1)).mul(0.25).add(zen).add(hor));
      out.assign(mix(out, mix(far, zen.mul(1.1), 0.3), cut(back)));
      out.assign(mix(out, mix(rock, far, airy(-30, 0.7, 0.3)), cut(crest)));
      out.assign(mix(out, mix(wood, far, airy(-60, 0.45, 0.3)), cut(front)));
    });
    return out;
  })();
  return m;
}

/** Língua de fogo (dobrada por um ruído que sobe) e o halo dela no ar, no mesmo material aditivo. */
function flameMaterial(): THREE.MeshBasicNodeMaterial {
  const m = new THREE.MeshBasicNodeMaterial({ blending: THREE.AdditiveBlending, depthWrite: false, fog: false, transparent: true });
  const k = attribute<'vec2'>('kind', 'vec2'), st = uv(), noise = tex('noise_rgba');
  const n = texture(noise, vec2(st.x.mul(0.22).add(k.y), st.y.mul(0.3).sub(time.mul(0.62)).add(k.y.mul(0.37))));
  const y = st.y, bend = n.r.sub(0.5).mul(y.mul(1.5).add(0.12));
  const x = st.x.sub(0.5).mul(2).add(bend).abs();
  // gota: larga embaixo, fina em cima; a ponta se rasga com o ruído
  const width = smoothstep(0, 0.16, y).mul(float(1).sub(y).pow(0.75)).mul(0.62);
  const body = smoothstep(width, width.mul(0.2), x).mul(smoothstep(0, 0.07, y)).mul(smoothstep(1.02, 0.55, y.add(n.a.sub(0.5).mul(0.7))));
  const hot = body.mul(float(1).sub(y.mul(0.8)));
  const flame = mix(vec3(1.0, 0.16, 0.02), vec3(1.0, 0.62, 0.2), hot).mul(body).mul(hot.mul(5).add(1.2));
  const r = st.sub(0.5).length().mul(2), h = max(float(1).sub(r), 0);
  const halo = vec3(1.0, 0.42, 0.13).mul(h.mul(h).mul(h).mul(0.17));
  m.colorNode = mix(halo, flame, k.x);
  m.opacityNode = float(1);
  m.mrtNode = effectOutputs();
  return m;
}

/** Fogo: posição da chama, tamanho do quadro (cintila) e o lugar dela na textura de tochas. */
type Torch = { def: LightDef; slot: number; pos: THREE.Vector3; size: number; seed: number };
const byDist = (a: { d: number }, b: { d: number }) => a.d - b.d;

