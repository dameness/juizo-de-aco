// Battle royale no render: muralha de fogo (chamas em shader numa cortina circular que segue o chão, fumaça por cima,
// brasas perto da câmera e uma luz no trecho mais próximo), chamas no corpo de quem queima, e os recipientes de saque.
import * as THREE from 'three/webgpu';
import {
  texture, uniform, vec2, vec3, float, mix, smoothstep, uv, time, positionLocal, sin, cos, floor, fract, pow, clamp, instancedBufferAttribute,
  varying, cameraPosition,
} from 'three/tsl';
import type { Heightfield } from '../sim/world/types.ts';
import type { Zone } from '../sim/br/zone.ts';
import type { Sim } from '../sim/sim.ts';
import { heightAt } from '../sim/world/terrain.ts';
import { tex, zoneCenter, zoneRadius } from './materials.ts';
import { effectOutputs } from './gfx.ts';

const SEG = 512;
const WALL_H = 30;

/** Altura do terreno no shader (bilinear a partir da textura de alturas). */
function groundNode(t: Heightfield, heights: THREE.Texture, x: any, z: any): any {
  const c = t.size / (t.res - 1);
  const gx = x.sub(t.originX).div(c), gz = z.sub(t.originZ).div(c);
  const ix = floor(gx), iz = floor(gz), fx = gx.sub(ix), fz = gz.sub(iz);
  const tuv = (ox: number, oz: number) => vec2(ix.add(ox + 0.5).div(t.res), iz.add(oz + 0.5).div(t.res));
  const h00 = texture(heights, tuv(0, 0)).r, h10 = texture(heights, tuv(1, 0)).r, h01 = texture(heights, tuv(0, 1)).r, h11 = texture(heights, tuv(1, 1)).r;
  return mix(mix(h00, h10, fx), mix(h01, h11, fx), fz);
}

export class FireWall {
  readonly group = new THREE.Group();
  private readonly flames: THREE.Mesh;
  private readonly smoke: THREE.Mesh;
  private readonly embers: THREE.InstancedMesh;
  readonly light: THREE.PointLight;
  private readonly uAnchor = uniform(0);
  private readonly uRight = uniform(new THREE.Vector3(1, 0, 0));
  private readonly uUp = uniform(new THREE.Vector3(0, 1, 0));
  private readonly t: Heightfield;
  /** distância da câmera à borda (áudio, HUD) */
  distance = 1e9;

  /** cheap (Baixo/Mínimo): chamas com 2 leituras de ruído em vez de 5 e fumaça com 1 em vez de 2 (a cortina cobre muito pixel) */
  constructor(scene: THREE.Scene, t: Heightfield, heights: THREE.Texture, particleScale: number, withLight = true, cheap = false) {
    this.t = t;
    // cortina: u = ângulo (0..1), v = altura (0..1); a posição vem do shader (anel atual + chão)
    const geo = new THREE.PlaneGeometry(1, 1, SEG, 6);
    const noise = tex('noise_rgba');
    const ring = (lift: number, height: number) => {
      const a = uv().x.mul(Math.PI * 2);
      const x = zoneCenter.x.add(cos(a).mul(zoneRadius)), z = zoneCenter.y.add(sin(a).mul(zoneRadius));
      const g = groundNode(t, heights, x, z);
      return vec3(x, g.add(lift).add(uv().y.mul(height)), z);
    };
    // chamas: aditivas, línguas subindo (ruído rolando para cima), quente embaixo
    {
      const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false });
      m.forceSinglePass = true; // aditivo não depende da ordem: as duas faces num draw call só (eram dois)
      const wp = ring(-2, WALL_H);
      m.positionNode = wp;
      // de perto a cortina cobre a tela inteira e as camadas aditivas estouram no branco: apaga o que está a poucos metros
      // (dentro do fogo a câmera fica colada na cortina de 30 m de altura: antes o mínimo era 0,4 e a tela virava uma
      // névoa laranja; agora some quase toda a menos de ~4 m e volta cheia a ~30 m)
      const near = smoothstep(3.5, 30, varying(wp).sub(cameraPosition).length()).mul(0.88).add(0.12);
      // línguas: ruído esticado na vertical (~9 m por ladrilho em volta, 50 m na altura), torcido por um ruído lento;
      // a altura das chamas varia ao longo do anel e no tempo
      const around = uv().x.mul(zoneRadius.mul(Math.PI * 2 / 9));
      const v = uv().y;
      const warp = cheap ? sin(around.mul(1.9).add(v.mul(2.5)).sub(time.mul(1.1))).mul(0.5).add(0.5) : texture(noise, vec2(around.mul(0.31), v.mul(0.4).sub(time.mul(0.17)))).b;
      const n1 = texture(noise, vec2(around.add(warp.mul(0.35)), v.mul(0.55).sub(time.mul(0.5)))).r;
      const n2 = texture(noise, vec2(around.mul(2.1).add(0.37), v.mul(1.4).sub(time.mul(1.15)))).g;
      const n = n1.mul(0.62).add(n2.mul(0.38));
      const hmax = cheap
        ? sin(around.mul(0.44).add(time.mul(0.16))).mul(sin(around.mul(0.17).sub(time.mul(0.09)))).mul(0.5).add(0.5).mul(0.65).add(0.3)
        : texture(noise, vec2(around.mul(0.07), time.mul(0.025))).a.mul(0.65).add(0.3);
      const fall = v.div(hmax);
      const tongue = smoothstep(0.32, 0.72, n.sub(fall.mul(0.85)).add(0.42));
      const base = smoothstep(0.06, 0.0, v).mul(n.mul(0.3).add(0.06));
      const heat = tongue.add(base);
      const col = mix(vec3(1.0, 0.45, 0.11).mul(1.2), vec3(0.85, 0.13, 0.02).mul(0.9), smoothstep(0.0, 0.6, fall));
      m.colorNode = mix(col, vec3(0.3, 0.035, 0.0), smoothstep(0.55, 1.0, fall));
      m.opacityNode = heat.mul(smoothstep(1.08, 0.6, fall)).mul(0.78).mul(near);
      m.mrtNode = effectOutputs();
      this.flames = new THREE.Mesh(geo, m);
      this.flames.frustumCulled = false;
      this.flames.renderOrder = 4;
    }
    // fumaça: cortina escura por cima, rolando com o vento
    {
      const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: true });
      const swp = ring(WALL_H * 0.35, WALL_H * 2.2);
      m.positionNode = swp;
      const snear = smoothstep(6, 45, varying(swp).sub(cameraPosition).length()).mul(0.8).add(0.2);
      const around = uv().x.mul(zoneRadius.mul(Math.PI * 2 / 140));
      const v = uv().y;
      const n0 = texture(noise, vec2(around.add(time.mul(0.006)), v.mul(0.45).sub(time.mul(0.03))));
      const n = cheap ? n0.r.mul(0.7).add(n0.a.mul(0.3)) : n0.r.mul(0.7).add(texture(noise, vec2(around.mul(2.1), v.mul(0.9).sub(time.mul(0.06)))).a.mul(0.3));
      m.colorNode = mix(vec3(0.16, 0.045, 0.015), vec3(0.02, 0.018, 0.02), smoothstep(0.0, 0.2, v));
      m.opacityNode = smoothstep(0.2, 0.8, n).mul(smoothstep(0.0, 0.12, v)).mul(smoothstep(1.0, 0.35, v)).mul(0.8).mul(snear);
      m.mrtNode = effectOutputs();
      this.smoke = new THREE.Mesh(geo, m);
      this.smoke.frustumCulled = false;
      this.smoke.renderOrder = 3;
    }
    // brasas: num arco de ~140 m em volta do ponto da borda mais perto da câmera
    {
      const n = Math.round(700 * Math.max(0.25, Math.min(1.5, particleScale)));
      const A = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) A.set([Math.random() * 2 - 1, Math.random(), 0.12 + Math.random() * 0.25, Math.random() * 2 - 1], i * 4);
      const a = instancedBufferAttribute(new THREE.InstancedBufferAttribute(A, 4), 'vec4') as any;
      const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
      const life = fract(time.mul(a.z).add(a.y));
      const ang = this.uAnchor.add(a.x.mul(float(70).div(zoneRadius.max(30))));
      const r = zoneRadius.add(a.w.mul(6)).add(life.mul(a.w).mul(10));
      const x = zoneCenter.x.add(cos(ang).mul(r)), z = zoneCenter.y.add(sin(ang).mul(r));
      const g = groundNode(t, heights, x, z);
      const y = g.add(pow(life, float(0.8)).mul(36));
      const sway = sin(time.mul(2.3).add(a.y.mul(40))).mul(life).mul(1.5);
      const size = float(0.09).mul(float(1).sub(life.mul(0.6)));
      m.positionNode = (vec3((x as any).add(sway), y as any, z as any) as any).add((this.uRight as any).mul(positionLocal.x.mul(size))).add((this.uUp as any).mul(positionLocal.y.mul(size)));
      const p = uv().sub(0.5).mul(2);
      m.colorNode = vec3(1.0, 0.5, 0.15).mul(4);
      m.opacityNode = float(1).sub(smoothstep(0.2, 1, p.length())).mul(float(1).sub(life));
      m.mrtNode = effectOutputs();
      this.embers = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), m, n);
      this.embers.frustumCulled = false;
      this.embers.renderOrder = 5;
    }
    this.light = new THREE.PointLight(0xff6a1c, 0, 70, 1.6);
    this.light.castShadow = false;
    this.group.add(this.flames, this.smoke, this.embers);
    if (withLight) this.group.add(this.light);
    scene.add(this.group);
  }

  update(zone: Zone, cam: THREE.Camera, t: number) {
    const c = zone.cur;
    zoneCenter.value.set(c.x, c.z);
    zoneRadius.value = Math.max(0.5, c.r);
    const e = cam.matrixWorld.elements;
    this.uRight.value.set(e[0], e[1], e[2]);
    this.uUp.value.set(e[4], e[5], e[6]);
    const p = cam.position;
    const ang = Math.atan2(p.z - c.z, p.x - c.x);
    this.uAnchor.value = ang;
    const d = Math.abs(Math.hypot(p.x - c.x, p.z - c.z) - c.r);
    this.distance = d;
    // luz no trecho mais perto: pulsa
    const lx = c.x + Math.cos(ang) * c.r, lz = c.z + Math.sin(ang) * c.r;
    this.light.position.set(lx, heightAt(this.t, lx, lz) + 4, lz);
    const flick = 0.8 + 0.2 * Math.sin(t * 11) * Math.sin(t * 7.3 + 1);
    // perto da borda a luz pontual (4 m acima do chão) lavava o chão de branco: menos forte nos últimos 15 m
    this.light.intensity = d < 90 ? 520 * flick * (1 - d / 90) * (0.45 + 0.55 * Math.min(1, d / 15)) : 0;
    this.group.visible = c.r < 515;
  }

  dispose() {
    this.group.removeFromParent();
    this.flames.geometry.dispose();
    (this.flames.material as THREE.Material).dispose();
    (this.smoke.material as THREE.Material).dispose();
    this.embers.geometry.dispose();
    (this.embers.material as THREE.Material).dispose();
    zoneRadius.value = 1e7;
  }
}

/** Chamas no corpo de quem está no fogo: partículas na CPU (poucos cavaleiros queimam ao mesmo tempo). */
export class BodyFire {
  private readonly mesh: THREE.InstancedMesh;
  private readonly n: number;
  private readonly pos: Float32Array;
  private readonly life: Float32Array;
  private readonly max: Float32Array;
  private readonly size: Float32Array;
  private next = 0;
  private readonly attr: THREE.InstancedBufferAttribute;
  private readonly data: Float32Array;
  private readonly uRight = uniform(new THREE.Vector3(1, 0, 0));
  private readonly uUp = uniform(new THREE.Vector3(0, 1, 0));
  private acc = 0;

  constructor(scene: THREE.Scene) {
    this.n = 500;
    this.pos = new Float32Array(this.n * 3);
    this.life = new Float32Array(this.n);
    this.max = new Float32Array(this.n).fill(1);
    this.size = new Float32Array(this.n);
    this.data = new Float32Array(this.n * 4);
    this.attr = new THREE.InstancedBufferAttribute(this.data, 4).setUsage(THREE.DynamicDrawUsage);
    const a = instancedBufferAttribute(this.attr, 'vec4') as any;
    const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
    const u = a.w; // 0 nasceu .. 1 morreu
    // língua de fogo estreita e alta (o quadrado redondo de antes, somado em dezenas, virava um borrão laranja sobre o
    // corpo): o quad nasce de pé no osso, encolhe e some no topo
    m.positionNode = vec3(a.x, a.y, a.z).add((this.uRight as any).mul(positionLocal.x.mul(float(0.2).mul(float(1).sub(u.mul(0.5)))))).add((this.uUp as any).mul(positionLocal.y.add(0.5).mul(float(0.62).mul(float(1).sub(u.mul(0.35))))));
    const p = uv().sub(vec2(0.5, 0)).mul(vec2(2, 1)); // x -1..1, y 0 (base) .. 1 (ponta)
    const wid = pow(float(1).sub(p.y), float(0.8)).mul(0.95).add(0.02);
    const flick = sin(time.mul(23).add(a.x.mul(97))).mul(0.12).add(1);
    const shape = smoothstep(wid.mul(flick), wid.mul(0.3), p.x.abs()).mul(smoothstep(0.0, 0.12, p.y)).mul(float(1).sub(smoothstep(0.7, 1.0, p.y)));
    // laranja como a muralha, sem estourar para o branco-creme (aditivo em camadas) e mais escuro na ponta
    m.colorNode = mix(vec3(1.0, 0.5, 0.14).mul(1.15), vec3(0.8, 0.12, 0.02), clamp(p.y.add(u.mul(0.5)), 0, 1));
    m.opacityNode = shape.mul(float(1).sub(u)).mul(0.5);
    m.mrtNode = effectOutputs();
    this.mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), m, this.n);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    scene.add(this.mesh);
  }

  update(dt: number, sim: Sim, cam: THREE.Camera, bonePos: (id: number, bone: number) => THREE.Vector3 | null) {
    const e = cam.matrixWorld.elements;
    this.uRight.value.set(e[0], e[1], e[2]);
    this.uUp.value.set(e[4], e[5], e[6]);
    // nascem nos ossos de quem queima (mais quanto mais tempo no fogo)
    this.acc += dt;
    const spawnN = Math.floor(this.acc * 40);
    this.acc -= spawnN / 40;
    for (let s = 0; s < spawnN; s++) for (const k of sim.knights) {
      if (k.burning <= 0.05) continue;
      const per = Math.min(3, 1 + Math.floor(k.burning / 4));
      for (let j = 0; j < per; j++) {
        const b = bonePos(k.id, Math.floor(Math.random() * 16));
        if (!b) continue;
        const i = this.next; this.next = (this.next + 1) % this.n;
        this.pos[i * 3] = b.x + (Math.random() - 0.5) * 0.2; this.pos[i * 3 + 1] = b.y; this.pos[i * 3 + 2] = b.z + (Math.random() - 0.5) * 0.2;
        this.life[i] = this.max[i] = 0.35 + Math.random() * 0.4;
        this.size[i] = 1;
      }
    }
    let live = 0;
    for (let i = 0; i < this.n; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      this.pos[i * 3 + 1] += dt * 1.1;
      const u = 1 - Math.max(0, this.life[i]) / this.max[i];
      const o = live * 4, d = this.data;
      d[o] = this.pos[i * 3]; d[o + 1] = this.pos[i * 3 + 1]; d[o + 2] = this.pos[i * 3 + 2]; d[o + 3] = u;
      live++;
    }
    this.mesh.count = live;
    this.mesh.visible = live > 0;
    if (live) this.attr.needsUpdate = true;
  }

  dispose() { this.mesh.removeFromParent(); this.mesh.geometry.dispose(); (this.mesh.material as THREE.Material).dispose(); }
}
