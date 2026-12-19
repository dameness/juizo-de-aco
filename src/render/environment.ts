// Céu, luzes, névoa, mapa de ambiente e tochas. Clima interpolado entre entardecer cinzento e noite de chuva.
import * as THREE from 'three/webgpu';
import { uniform, positionWorld, normalize, mix, vec3, float, smoothstep, texture, vec2, time, max, color, uv } from 'three/tsl';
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

type UniformF = THREE.UniformNode<'float', number>;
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
  /** tochas com a distância à câmera (reaproveitado: ordenado por quadro sem alocar) */
  private sorted: { tt: Torch; d: number }[] = [];
  private pool: THREE.PointLight[] = [];
  private csm: any = null;
  private envRT: THREE.RenderTarget | null = null;
  private prevEnvRT: THREE.RenderTarget | null = null;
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
    this.sky.renderOrder = -10;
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
  bakeEnvMap() {
    const envScene = new THREE.Scene();
    const n = this.weather.night;
    const top = new THREE.Color(DUSK.sky).lerp(new THREE.Color(NIGHT.sky), n);
    const hor = new THREE.Color(DUSK.horizon).lerp(new THREE.Color(NIGHT.horizon), n);
    const m = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide });
    const d = normalize(positionWorld);
    m.colorNode = mix(mix(color(0x15110e), color(hor), smoothstep(-0.3, 0.02, d.y)), color(top), smoothstep(0.0, 0.6, d.y));
    envScene.add(new THREE.Mesh(new THREE.SphereGeometry(10, 32, 16), m));
    // brilhos quentes de fogo ao redor (o metal precisa refletir o fogo)
    const warm = new THREE.MeshBasicNodeMaterial({ color: new THREE.Color(1.0, 0.45, 0.12).multiplyScalar(2 + n * 6) });
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 + 0.4;
      const b = new THREE.Mesh(new THREE.SphereGeometry(0.6 + (i % 2) * 0.4, 8, 6), warm);
      b.position.set(Math.cos(a) * 8, -0.5 + (i % 3) * 0.8, Math.sin(a) * 8);
      envScene.add(b);
    }
    const pmrem = new THREE.PMREMGenerator(this.gfx.renderer);
    const rt = pmrem.fromScene(envScene, 0.02);
    // a cada partida (e mudança de clima) nascia um alvo novo e a cena de apoio ficava na memória da GPU. Libera o
    // de duas trocas atrás (o anterior ainda pode estar preso a algum material neste quadro) e a cena de apoio.
    this.prevEnvRT?.dispose();
    this.prevEnvRT = this.envRT;
    this.envRT = rt;
    this.gfx.scene.environment = rt.texture;
    this.gfx.scene.environmentIntensity = 0.7 - n * 0.35;
    pmrem.dispose();
    envScene.traverse((o) => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).geometry.dispose(); });
    m.dispose(); warm.dispose();
  }

  setLights(defs: LightDef[]) {
    for (const t of this.torches) {
      this.gfx.scene.remove(t.flame); (t.flame.material as THREE.Material).dispose();
      for (const g of t.glow) { this.gfx.scene.remove(g); g.geometry.dispose(); }
      (t.glow[0]?.material as THREE.Material | undefined)?.dispose(); // as manchas de uma tocha dividem o material
    }
    this.torches = [];
    this.fires?.dispose();
    this.fires = new Fires(this.gfx.scene, defs, this.gfx.preset.particleScale);
    const flameTex = tex('spark', false, false);
    defs.forEach((def, i) => {
      const mat = new THREE.SpriteNodeMaterial({ map: flameTex, color: new THREE.Color(1.0, 0.5, 0.18).multiplyScalar(def.kind === 'window' ? 0 : 0.55), blending: THREE.AdditiveBlending, depthWrite: false, fog: false, transparent: true });
      mat.mrtNode = effectOutputs();
      const flame = new THREE.Sprite(mat);
      flame.position.set(def.pos.x, def.pos.y, def.pos.z);
      flame.scale.setScalar(def.kind === 'brazier' ? 1.3 : 0.6);
      flame.visible = def.kind !== 'window';
      this.gfx.scene.add(flame);
      const gI: UniformF = uniform(0);
      const glow = def.kind === 'window' ? [] : this.makeGlow(def, gI);
      this.torches.push({ def, light: null, flame, seed: i * 1.37, glow, gI });
    });
    this.sorted = this.torches.map((tt) => ({ tt, d: 0 }));
  }

  /**
   * Luz falsa das tochas sem luz real (o Baixo tem só 4): mancha quente aditiva na parede atrás e no chão embaixo.
   * Custa dois quads por tocha e some quando a tocha ganha uma luz de verdade.
   */
  private makeGlow(def: LightDef, gI: UniformF): THREE.Mesh[] {
    const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
    const r = uv().sub(0.5).length().mul(2);
    const fall = float(1).sub(smoothstep(0, 1, r));
    mat.colorNode = color(def.color);
    mat.opacityNode = fall.mul(fall).mul(fall).mul(gI);
    mat.mrtNode = effectOutputs();
    mat.polygonOffset = true; mat.polygonOffsetFactor = -4; mat.polygonOffsetUnits = -4;
    const out: THREE.Mesh[] = [];
    const toC = def.facing !== undefined ? new THREE.Vector3(Math.sin(def.facing) * 5, 0, Math.cos(def.facing) * 5) : new THREE.Vector3(-def.pos.x, 0, -def.pos.z);
    const dC = toC.length();
    toC.normalize();
    const gy = def.pos.y - (def.above ?? def.pos.y);
    const size = def.kind === 'brazier' ? 7.5 : def.kind === 'fire' ? 9 + 3 * (def.size ?? 1) : 5.2;
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(size, size), mat);
    ground.rotation.x = -Math.PI / 2;
    const shift = def.kind === 'torch' && dC > 1 ? 0.7 : 0;
    ground.position.set(def.pos.x + toC.x * shift, gy + 0.04, def.pos.z + toC.z * shift);
    out.push(ground);
    if (def.kind === 'torch' && dC > 1) {
      const wall = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 3.2), mat);
      wall.position.set(def.pos.x - toC.x * 0.3, def.pos.y + 0.05, def.pos.z - toC.z * 0.3);
      wall.lookAt(def.pos.x + toC.x, def.pos.y, def.pos.z + toC.z);
      out.push(wall);
    }
    for (const m of out) { m.renderOrder = 2; m.frustumCulled = true; this.gfx.scene.add(m); }
    return out;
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
    // sol acompanha a câmera (sombra simples)
    this.sun.target.position.copy(camPos);
    this.sun.position.copy(camPos).add(SUN_OFF);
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
    for (let i = 0; i < sorted.length; i++) sorted[i].d = camPos.distanceToSquared(sorted[i].tt.flame.position);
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
      tt.flame.scale.setScalar((tt.def.kind === 'brazier' ? 1.3 : 0.6) * (0.85 + flick * 0.3));
      const fake = i >= maxL;
      for (const g of tt.glow) g.visible = fake;
      if (fake) tt.gI.value = (tt.def.kind === 'brazier' ? 0.55 : 0.5) * flick * (0.4 + n * 0.6);
      if (i < maxL) {
        const l = this.pool[i];
        l.position.set(tt.def.pos.x, tt.def.pos.y + 0.15, tt.def.pos.z);
        l.color.setHex(tt.def.color);
        l.distance = tt.def.range;
        l.intensity = tt.def.intensity * flick * (0.6 + n * 0.6);
        l.castShadow = this.gfx.preset.torchShadows && i < 2;
      }
    }
  }
}

type Torch = { def: LightDef; light: THREE.PointLight | null; flame: THREE.Sprite; seed: number; glow: THREE.Mesh[]; gI: UniformF };
const byDist = (a: { d: number }, b: { d: number }) => a.d - b.d;
const SUN_OFF = new THREE.Vector3(-40, 34, -25);
const COL = {
  duskSky: new THREE.Color(DUSK.sky), nightSky: new THREE.Color(NIGHT.sky),
  duskHorizon: new THREE.Color(DUSK.horizon), nightHorizon: new THREE.Color(NIGHT.horizon),
  duskFog: new THREE.Color(DUSK.fog), nightFog: new THREE.Color(NIGHT.fog), flash: new THREE.Color(0x8890a8),
  duskHemiSky: new THREE.Color(DUSK.hemiSky), nightHemiSky: new THREE.Color(NIGHT.hemiSky),
  duskHemiGround: new THREE.Color(DUSK.hemiGround), nightHemiGround: new THREE.Color(NIGHT.hemiGround),
  duskSun: new THREE.Color(DUSK.sun), nightSun: new THREE.Color(NIGHT.sun),
};
