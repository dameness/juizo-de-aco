// Céu, luzes, névoa, mapa de ambiente e tochas. Clima interpolado entre entardecer cinzento e noite de chuva.
import * as THREE from 'three/webgpu';
import { uniform, positionWorld, normalize, mix, vec3, float, smoothstep, texture, vec2, time, max, color, uv, attribute } from 'three/tsl';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import type { Gfx } from './gfx.ts';
import type { LightDef } from '../sim/world/types.ts';
import { tex } from './materials.ts';
import { Fires } from './fire.ts';
import { effectOutputs } from './gfx.ts';

export interface Weather {
  /** 0 = entardecer cinzento, 1 = noite de chuva. */
  night: number;
  rain: number;
  fogDensity: number;
  lightning: number;
}

const DUSK = { sky: 0x5d656e, horizon: 0x8a8682, fog: 0x4d5257, sun: 0xb7bcc4, sunI: 1.6, hemiSky: 0x6e7782, hemiGround: 0x2a241f, hemiI: 0.9 };
const NIGHT = { sky: 0x0a0d13, horizon: 0x1a202b, fog: 0x11161e, sun: 0x7d90c0, sunI: 1.0, hemiSky: 0x2c3a52, hemiGround: 0x0e0c0b, hemiI: 0.68 };

export class Environment {
  readonly weather: Weather = { night: 0, rain: 0, fogDensity: 0.018, lightning: 0 };
  readonly sun: THREE.DirectionalLight;
  readonly hemi: THREE.HemisphereLight;
  /** Luz de preenchimento fria vinda do lado da câmera: à noite os lutadores não viram silhuetas. */
  readonly fill: THREE.DirectionalLight;
  private fwd = new THREE.Vector3();
  /** Reforço do preenchimento (a prévia do menu ilumina o cavaleiro escolhido). */
  fillBoost = 0;
  readonly sky: THREE.Mesh;
  private uSky = { zenith: uniform(new THREE.Color()), horizon: uniform(new THREE.Color()), night: uniform(0), flash: uniform(0) };
  private torches: Torch[] = [];
  private flames: THREE.Mesh | null = null;
  private flameList: Torch[] = [];
  private glows: THREE.Mesh | null = null;
  private glowFull: Float32Array | null = null;
  private glowMoved = true;
  /** tochas com a distância à câmera (reaproveitado: ordenado por quadro sem alocar) */
  private sorted: { tt: Torch; d: number }[] = [];
  private pool: THREE.PointLight[] = [];
  private csm: any = null;
  private envRT: THREE.RenderTarget | null = null;
  private fires: Fires | null = null;
  readonly fog: THREE.FogExp2;

  private gfx: Gfx;
  constructor(gfx: Gfx) {
    this.gfx = gfx;
    const scene = gfx.scene;
    this.fog = new THREE.FogExp2(DUSK.fog, 0.018);
    scene.fog = this.fog;
    this.hemi = new THREE.HemisphereLight(DUSK.hemiSky, DUSK.hemiGround, DUSK.hemiI);
    scene.add(this.hemi);
    this.fill = new THREE.DirectionalLight(0x9aa8c4, 0);
    this.fill.castShadow = false;
    scene.add(this.fill);
    scene.add(this.fill.target);
    this.sun = new THREE.DirectionalLight(DUSK.sun, DUSK.sunI);
    this.sun.position.set(-40, 30, -25);
    this.sun.castShadow = true;
    scene.add(this.sun);
    scene.add(this.sun.target);

    // céu: gradiente + nuvens de ruído
    const skyMat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false });
    const dir = normalize(positionWorld.sub(vec3(0, 0, 0)));
    const noiseTex = tex('noise_rgba');
    const cloudUV = dir.xz.div(max(dir.y, float(0.08))).mul(0.12).add(vec2(time.mul(0.004), time.mul(0.002)));
    const clouds = texture(noiseTex, cloudUV).r.mul(texture(noiseTex, cloudUV.mul(2.7)).r.mul(0.6).add(0.4));
    const h = smoothstep(-0.05, 0.45, dir.y);
    const base = mix(this.uSky.horizon, this.uSky.zenith, h);
    const cloudCol = mix(vec3(0.42, 0.43, 0.45), vec3(0.025, 0.03, 0.04), this.uSky.night);
    const withClouds = mix(base, cloudCol, smoothstep(0.35, 0.8, clouds).mul(0.75).mul(smoothstep(0.0, 0.2, dir.y)));
    skyMat.colorNode = withClouds.add(vec3(0.6, 0.65, 0.8).mul(this.uSky.flash).mul(clouds.add(0.3)));
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(900, 32, 16), skyMat);
    this.sky.frustumCulled = false;
    // por último entre os opacos (os transparentes vêm depois de qualquer jeito): só pinta o que nada cobriu. Antes era o
    // primeiro e o céu (duas leituras de ruído) era calculado na tela inteira e depois coberto pelo chão e pelos muros
    this.sky.renderOrder = 1000;
    scene.add(this.sky);
    this.applyShadowPreset();
    this.update(0, new THREE.Vector3());
  }

  applyShadowPreset() {
    const p = this.gfx.preset;
    const s = this.sun.shadow;
    this.sun.castShadow = p.shadowCascades > 0;
    s.mapSize.set(p.shadowMapSize, p.shadowMapSize);
    s.bias = -0.0004;
    s.normalBias = 0.03;
    // sem a CSM a sombra volta à padrão: a propriedade tem de sumir (o three testa `!== undefined`; com null o shader
    // saía com "* null" e não compilava ao trocar de preset no meio da partida, ex. Alto → Mínimo → Baixo)
    if (this.csm) { this.csm.dispose?.(); this.csm = null; delete (s as any).shadowNode; }
    if (p.shadowCascades > 1) {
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
      const r = p.shadowFar * 0.5;
      s.camera.left = -r; s.camera.right = r; s.camera.top = r; s.camera.bottom = -r;
      s.camera.near = 1; s.camera.far = 200;
      s.camera.updateProjectionMatrix();
    }
    (s as any).needsUpdate = true;
  }

  /** Gera o mapa de ambiente (reflexo do metal) a partir de uma cena simples com céu e brilhos de fogo. */
  /**
   * Mapa de ambiente (céu + brilhos de fogo) pré-filtrado. Gerador, cena de apoio e alvo são os mesmos a cada troca
   * (partida nova ou o clima escurecendo): só as cores mudam. Um alvo novo a cada troca trocava a textura do ambiente
   * de todos os materiais, e cada um recompilava o shader no meio da partida (~40 programas de uma vez: um tranco).
   */
  private envBake: { pmrem: THREE.PMREMGenerator; scene: THREE.Scene; top: any; hor: any; warm: any } | null = null;
  bakeEnvMap() {
    if (!this.envBake) {
      const scene = new THREE.Scene();
      const top = uniform(new THREE.Color()), hor = uniform(new THREE.Color()), warm = uniform(new THREE.Color());
      const m = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide });
      const d = normalize(positionWorld);
      m.colorNode = mix(mix(color(0x15110e), hor, smoothstep(-0.3, 0.02, d.y)), top, smoothstep(0.0, 0.6, d.y));
      scene.add(new THREE.Mesh(new THREE.SphereGeometry(10, 32, 16), m));
      // brilhos quentes de fogo ao redor (o metal precisa refletir o fogo)
      const wm = new THREE.MeshBasicNodeMaterial();
      wm.colorNode = warm;
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2 + 0.4;
        const b = new THREE.Mesh(new THREE.SphereGeometry(0.6 + (i % 2) * 0.4, 8, 6), wm);
        b.position.set(Math.cos(a) * 8, -0.5 + (i % 3) * 0.8, Math.sin(a) * 8);
        scene.add(b);
      }
      this.envBake = { pmrem: new THREE.PMREMGenerator(this.gfx.renderer), scene, top, hor, warm };
    }
    const eb = this.envBake;
    const n = this.weather.night;
    eb.top.value.set(DUSK.sky).lerp(new THREE.Color(NIGHT.sky), n);
    eb.hor.value.set(DUSK.horizon).lerp(new THREE.Color(NIGHT.horizon), n);
    eb.warm.value.setRGB(1.0, 0.45, 0.12).multiplyScalar(2 + n * 6);
    this.envRT = eb.pmrem.fromScene(eb.scene, 0.02, 0.1, 100, this.envRT ? { renderTarget: this.envRT as any } : {});
    if (this.gfx.scene.environment !== this.envRT.texture) this.gfx.scene.environment = this.envRT.texture;
    this.gfx.scene.environmentIntensity = 0.7 - n * 0.35;
  }

  setLights(defs: LightDef[]) {
    for (const m of [this.flames, this.glows]) {
      if (!m) continue;
      m.removeFromParent(); m.geometry.dispose(); (m.material as THREE.Material).dispose();
    }
    this.flames = this.glows = null;
    this.torches = [];
    this.fires?.dispose();
    this.fires = new Fires(this.gfx.scene, defs, this.gfx.preset.particleScale);
    defs.forEach((def, i) => {
      this.torches.push({ def, pos: new THREE.Vector3(def.pos.x, def.pos.y, def.pos.z), size: 0, seed: i * 1.37, glow0: -1, glowN: 0, fake: true, gI: 0 });
    });
    this.buildFlames();
    this.buildGlows();
    this.sorted = this.torches.map((tt) => ({ tt, d: 0 }));
  }

  /**
   * Chamas das tochas: todas numa malha só (um draw call), quads virados para a câmera refeitos por quadro.
   * Antes era um Sprite (e um draw call) por tocha: ~25 a mais por quadro na vila do BR. Mesmo visual do Sprite:
   * quad no plano da câmera, cor × textura, aditivo, sem névoa.
   */
  private buildFlames() {
    const lit = this.torches.filter((t) => t.def.kind !== 'window');
    if (!lit.length) return;
    const n = lit.length, g = new THREE.BufferGeometry();
    const pos = new THREE.BufferAttribute(new Float32Array(n * 12), 3).setUsage(THREE.DynamicDrawUsage);
    const uvs = new Float32Array(n * 8), idx = new Uint16Array(n * 6);
    for (let i = 0; i < n; i++) {
      uvs.set([0, 0, 1, 0, 1, 1, 0, 1], i * 8);
      idx.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3], i * 6);
    }
    g.setAttribute('position', pos);
    g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    const mat = new THREE.MeshBasicNodeMaterial({ map: tex('spark', false, false), color: new THREE.Color(1.0, 0.5, 0.18).multiplyScalar(0.55), blending: THREE.AdditiveBlending, depthWrite: false, fog: false, transparent: true });
    mat.mrtNode = effectOutputs();
    const m = new THREE.Mesh(g, mat);
    m.frustumCulled = false;
    m.matrixAutoUpdate = false;
    this.gfx.scene.add(m);
    this.flames = m;
    this.flameList = lit;
  }

  /**
   * Luz falsa das tochas sem luz real (o Baixo tem poucas): mancha quente aditiva na parede atrás e no chão embaixo.
   * Todas as manchas numa malha só (um draw call); a intensidade de cada tocha vai num atributo por vértice, e a
   * tocha que ganha luz de verdade tem as manchas recolhidas a um ponto (sem custo de pixel).
   */
  private buildGlows() {
    const quads: { tt: Torch; corners: THREE.Vector3[] }[] = [];
    const c4 = (w: number, h: number, o: THREE.Object3D) => {
      o.updateMatrix();
      return [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]].map(([x, y]) => new THREE.Vector3(x, y, 0).applyMatrix4(o.matrix));
    };
    for (const tt of this.torches) {
      const def = tt.def;
      if (def.kind === 'window') continue;
      const toC = def.facing !== undefined ? new THREE.Vector3(Math.sin(def.facing) * 5, 0, Math.cos(def.facing) * 5) : new THREE.Vector3(-def.pos.x, 0, -def.pos.z);
      const dC = toC.length();
      toC.normalize();
      const gy = def.pos.y - (def.above ?? def.pos.y);
      const size = def.kind === 'brazier' ? 7.5 : def.kind === 'fire' ? 9 + 3 * (def.size ?? 1) : 5.2;
      const ground = new THREE.Object3D();
      ground.rotation.x = -Math.PI / 2;
      const shift = def.kind === 'torch' && dC > 1 ? 0.7 : 0;
      ground.position.set(def.pos.x + toC.x * shift, gy + 0.04, def.pos.z + toC.z * shift);
      tt.glow0 = quads.length * 4;
      quads.push({ tt, corners: c4(size, size, ground) });
      if (def.kind === 'torch' && dC > 1) {
        const wall = new THREE.Object3D();
        wall.position.set(def.pos.x - toC.x * 0.3, def.pos.y + 0.05, def.pos.z - toC.z * 0.3);
        wall.lookAt(def.pos.x + toC.x, def.pos.y, def.pos.z + toC.z);
        quads.push({ tt, corners: c4(3.6, 3.2, wall) });
      }
      tt.glowN = quads.length * 4 - tt.glow0;
    }
    if (!quads.length) return;
    const n = quads.length, g = new THREE.BufferGeometry();
    const full = new Float32Array(n * 12), uvs = new Float32Array(n * 8), col = new Float32Array(n * 12), idx = new Uint16Array(n * 6);
    const c = new THREE.Color();
    quads.forEach((q, i) => {
      q.corners.forEach((v, k) => { full[i * 12 + k * 3] = v.x; full[i * 12 + k * 3 + 1] = v.y; full[i * 12 + k * 3 + 2] = v.z; });
      uvs.set([0, 0, 1, 0, 1, 1, 0, 1], i * 8);
      c.setHex(q.tt.def.color);
      for (let k = 0; k < 4; k++) col.set([c.r, c.g, c.b], i * 12 + k * 3);
      idx.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3], i * 6);
    });
    this.glowFull = full;
    g.setAttribute('position', new THREE.BufferAttribute(full.slice(), 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    g.setAttribute('gcol', new THREE.BufferAttribute(col, 3));
    g.setAttribute('gint', new THREE.BufferAttribute(new Float32Array(n * 4), 1).setUsage(THREE.DynamicDrawUsage));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeBoundingSphere();
    const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
    const r = uv().sub(0.5).length().mul(2);
    const fall = float(1).sub(smoothstep(0, 1, r));
    mat.colorNode = attribute('gcol', 'vec3') as any;
    mat.opacityNode = fall.mul(fall).mul(fall).mul(attribute('gint', 'float') as any);
    mat.mrtNode = effectOutputs();
    mat.polygonOffset = true; mat.polygonOffsetFactor = -4; mat.polygonOffsetUnits = -4;
    const m = new THREE.Mesh(g, mat);
    m.renderOrder = 2;
    m.matrixAutoUpdate = false;
    this.gfx.scene.add(m);
    this.glows = m;
  }

  /** Atualiza clima, céu, sombra, tochas (as mais próximas da câmera ganham luz real). */
  update(t: number, camPos: THREE.Vector3, cam?: THREE.Camera) {
    if (cam && this.fires) this.fires.update(cam);
    const w = this.weather, n = w.night, C = COL;
    // cores sem alocar por quadro (eram ~20 THREE.Color novas por quadro)
    this.uSky.zenith.value.copy(C.duskSky).lerp(C.nightSky, n);
    this.uSky.horizon.value.copy(C.duskHorizon).lerp(C.nightHorizon, n);
    this.uSky.night.value = n;
    this.uSky.flash.value = w.lightning;
    this.fog.color.copy(C.duskFog).lerp(C.nightFog, n).lerp(C.flash, w.lightning * 0.5);
    this.fog.density = w.fogDensity * (1 + w.rain * 0.4);
    this.hemi.color.copy(C.duskHemiSky).lerp(C.nightHemiSky, n);
    this.hemi.groundColor.copy(C.duskHemiGround).lerp(C.nightHemiGround, n);
    this.hemi.intensity = DUSK.hemiI + (NIGHT.hemiI - DUSK.hemiI) * n + w.lightning * 3;
    this.sun.color.copy(C.duskSun).lerp(C.nightSun, n);
    this.sun.intensity = DUSK.sunI + (NIGHT.sunI - DUSK.sunI) * n + w.lightning * 6;
    // sol acompanha a câmera (sombra simples). Sem CSM o centro anda em passos de um texel do mapa no plano da luz:
    // a borda da sombra não tremula quando a câmera anda
    const pr = this.gfx.preset;
    if (!this.csm && this.sun.castShadow) {
      const texel = pr.shadowFar / pr.shadowMapSize;
      const x = Math.round(camPos.dot(L_RIGHT) / texel) * texel, y = Math.round(camPos.dot(L_UP) / texel) * texel, z = camPos.dot(L_BACK);
      this.sun.target.position.set(0, 0, 0).addScaledVector(L_RIGHT, x).addScaledVector(L_UP, y).addScaledVector(L_BACK, z);
    } else this.sun.target.position.copy(camPos);
    this.sun.position.copy(this.sun.target.position).add(SUN_OFF);
    this.sky.position.copy(camPos);
    // preenchimento: de trás e acima da câmera para onde ela olha
    if (cam) cam.getWorldDirection(this.fwd); else this.fwd.set(0, 0, -1);
    this.fwd.y = 0; if (this.fwd.lengthSq() < 1e-6) this.fwd.set(0, 0, -1); this.fwd.normalize();
    this.fill.position.copy(camPos).addScaledVector(this.fwd, -6);
    this.fill.position.x += this.fwd.z * 3; this.fill.position.y += 7; this.fill.position.z += -this.fwd.x * 3;
    this.fill.target.position.copy(camPos).addScaledVector(this.fwd, 8);
    this.fill.intensity = 0.12 + 0.62 * n + this.fillBoost;

    // tochas: escolhe as mais próximas para luzes reais
    const maxL = this.gfx.preset.maxPointLights;
    const sorted = this.sorted;
    for (let i = 0; i < sorted.length; i++) sorted[i].d = camPos.distanceToSquared(sorted[i].tt.pos);
    sorted.sort(byDist);
    while (this.pool.length < maxL) {
      const l = new THREE.PointLight(0xff8a3a, 0, 12, 2);
      l.castShadow = false;
      this.gfx.scene.add(l);
      this.pool.push(l);
    }
    // o preset desceu (Opções ou o autoajuste): luz a mais sai da cena; apagada, ela ainda pesava em todo pixel iluminado
    while (this.pool.length > maxL) this.pool.pop()!.removeFromParent();
    for (const l of this.pool) l.intensity = 0;
    for (let i = 0; i < sorted.length; i++) {
      const tt = sorted[i].tt;
      const flick = 0.78 + 0.22 * (Math.sin(t * 13 + tt.seed * 7) * 0.5 + Math.sin(t * 7.3 + tt.seed) * 0.3 + Math.sin(t * 23 + tt.seed * 3) * 0.2);
      tt.size = (tt.def.kind === 'brazier' ? 1.3 : 0.6) * (0.85 + flick * 0.3);
      const fake = i >= maxL;
      if (fake !== tt.fake) { tt.fake = fake; this.glowMoved = true; }
      tt.gI = fake ? (tt.def.kind === 'brazier' ? 0.55 : 0.5) * flick * (0.4 + n * 0.6) : 0;
      if (i < maxL) {
        const l = this.pool[i];
        l.position.set(tt.def.pos.x, tt.def.pos.y + 0.15, tt.def.pos.z);
        l.color.setHex(tt.def.color);
        l.distance = tt.def.range;
        l.intensity = tt.def.intensity * flick * (0.6 + n * 0.6);
        l.castShadow = this.gfx.preset.torchShadows && i < 2;
      }
    }
    this.syncGlows();
    if (cam) this.syncFlames(cam);
  }

  /** Intensidade das manchas (por vértice); as da tocha com luz de verdade recolhidas a um ponto. */
  private syncGlows() {
    const m = this.glows;
    if (!m || !this.glowFull) return;
    const gint = m.geometry.getAttribute('gint') as THREE.BufferAttribute, gi = gint.array as Float32Array;
    for (const tt of this.torches) for (let v = tt.glow0; v < tt.glow0 + tt.glowN; v++) gi[v] = tt.gI;
    gint.needsUpdate = true;
    if (this.glowMoved) {
      this.glowMoved = false;
      const pa = m.geometry.getAttribute('position') as THREE.BufferAttribute, p = pa.array as Float32Array, F = this.glowFull;
      for (const tt of this.torches) for (let v = tt.glow0; v < tt.glow0 + tt.glowN; v++) {
        const src = tt.fake ? v : tt.glow0; // sem mancha: os vértices vão todos para o primeiro canto (área zero)
        p[v * 3] = F[src * 3]; p[v * 3 + 1] = F[src * 3 + 1]; p[v * 3 + 2] = F[src * 3 + 2];
      }
      pa.needsUpdate = true;
    }
  }

  /** Quads das chamas no plano da câmera (como o Sprite fazia). */
  private syncFlames(cam: THREE.Camera) {
    const m = this.flames;
    if (!m) return;
    cam.updateMatrixWorld(); // a câmera acabou de mexer neste quadro
    const e = cam.matrixWorld.elements;
    const rx = e[0], ry = e[1], rz = e[2], ux = e[4], uy = e[5], uz = e[6];
    const pa = m.geometry.getAttribute('position') as THREE.BufferAttribute, p = pa.array as Float32Array;
    const L = this.flameList;
    for (let i = 0; i < L.length; i++) {
      const tt = L[i], h = tt.size * 0.5, o = i * 12;
      const ax = (rx + ux) * h, ay = (ry + uy) * h, az = (rz + uz) * h, bx = (rx - ux) * h, by = (ry - uy) * h, bz = (rz - uz) * h;
      const x = tt.pos.x, y = tt.pos.y, z = tt.pos.z;
      // (-r -u), (+r -u), (+r +u), (-r +u)
      p[o] = x - ax; p[o + 1] = y - ay; p[o + 2] = z - az;
      p[o + 3] = x + bx; p[o + 4] = y + by; p[o + 5] = z + bz;
      p[o + 6] = x + ax; p[o + 7] = y + ay; p[o + 8] = z + az;
      p[o + 9] = x - bx; p[o + 10] = y - by; p[o + 11] = z - bz;
    }
    pa.needsUpdate = true;
  }
}

/** Tocha: posição da chama, tamanho do quadro (cintila), a faixa de vértices das manchas na malha das manchas. */
type Torch = { def: LightDef; pos: THREE.Vector3; size: number; seed: number; glow0: number; glowN: number; fake: boolean; gI: number };
const byDist = (a: { d: number }, b: { d: number }) => a.d - b.d;
const SUN_OFF = new THREE.Vector3(-40, 34, -25);
// eixos da câmera de sombra (lookAt do sol para o alvo, com +Y para cima): direita, cima e para trás
const L_BACK = SUN_OFF.clone().normalize();
const L_RIGHT = new THREE.Vector3(0, 1, 0).cross(L_BACK).normalize();
const L_UP = L_BACK.clone().cross(L_RIGHT).normalize();
const COL = {
  duskSky: new THREE.Color(DUSK.sky), nightSky: new THREE.Color(NIGHT.sky),
  duskHorizon: new THREE.Color(DUSK.horizon), nightHorizon: new THREE.Color(NIGHT.horizon),
  duskFog: new THREE.Color(DUSK.fog), nightFog: new THREE.Color(NIGHT.fog), flash: new THREE.Color(0x8890a8),
  duskHemiSky: new THREE.Color(DUSK.hemiSky), nightHemiSky: new THREE.Color(NIGHT.hemiSky),
  duskHemiGround: new THREE.Color(DUSK.hemiGround), nightHemiGround: new THREE.Color(NIGHT.hemiGround),
  duskSun: new THREE.Color(DUSK.sun), nightSun: new THREE.Color(NIGHT.sun),
};
