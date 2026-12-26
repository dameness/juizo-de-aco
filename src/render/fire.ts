// Fogo das tochas, braseiros e incêndios: línguas de chama e brasas subindo, tudo calculado na GPU
// (cada partícula nasce, sobe e morre num ciclo próprio pelo tempo; a CPU só passa a orientação da câmera).
import * as THREE from 'three/webgpu';
import { instancedBufferAttribute, uniform, varying, time, fract, sin, vec3, vec2, float, mix, smoothstep, uv, texture, positionLocal, pow, cameraPosition } from 'three/tsl';
import type { LightDef } from '../sim/world/types.ts';
import { tex } from './materials.ts';
import { effectOutputs } from './gfx.ts';

export class Fires {
  readonly mesh: THREE.InstancedMesh;
  private uRight = uniform(new THREE.Vector3(1, 0, 0));
  private uUp = uniform(new THREE.Vector3(0, 1, 0));

  constructor(scene: THREE.Scene, defs: LightDef[], scale: number) {
    const q = Math.max(0.3, Math.min(1.5, scale));
    const items: number[][] = [];
    const add = (d: LightDef, flames: number, embers: number, size: number, height: number, spread: number) => {
      for (let i = 0; i < Math.round(flames * q); i++) {
        const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * spread;
        items.push([d.pos.x + Math.cos(a) * r, d.pos.y - 0.12, d.pos.z + Math.sin(a) * r, Math.random(), size * (0.7 + Math.random() * 0.6), height * (0.7 + Math.random() * 0.6), 1.3 + Math.random() * 1.1, 0]);
      }
      for (let i = 0; i < Math.round(embers * q); i++) {
        items.push([d.pos.x + (Math.random() - 0.5) * spread, d.pos.y, d.pos.z + (Math.random() - 0.5) * spread, Math.random(), 0.018 + Math.random() * 0.014, height * 4, 0.35 + Math.random() * 0.35, 1]);
      }
    };
    for (const d of defs) {
      if (d.kind === 'torch') add(d, 10, 2, 0.21, 0.34, 0.04);
      else if (d.kind === 'brazier') add(d, 22, 8, 0.3, 0.6, 0.22);
      else if (d.kind === 'fire') { const z = d.size ?? 1; add(d, 36 * Math.min(3, z), 16 * Math.min(3, z), 0.6 + 0.22 * z, 1.4 + 0.6 * z, 0.75 * z); }
    }
    const n = Math.max(1, items.length);
    const A = new Float32Array(n * 4), Bf = new Float32Array(n * 4);
    items.forEach((it, i) => { A.set(it.slice(0, 4), i * 4); Bf.set(it.slice(4, 8), i * 4); });
    const geo = new THREE.PlaneGeometry(1, 1);
    const attrA = new THREE.InstancedBufferAttribute(A, 4), attrB = new THREE.InstancedBufferAttribute(Bf, 4);
    const a = instancedBufferAttribute(attrA, 'vec4') as any;
    const b = instancedBufferAttribute(attrB, 'vec4') as any;
    const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide });
    // aditivo não depende da ordem: as duas faces num draw call só (transparente de dois lados desenhava duas vezes)
    mat.forceSinglePass = true;
    const ember = b.w;
    const seed = a.w;
    const life = fract(time.mul(b.z).add(seed));
    // chama: sobe rápido e afina; brasa: sobe longe balançando
    const rise = mix(pow(life, float(0.8)).mul(b.y), life.mul(b.y), ember);
    const sway = mix(float(0.035), float(0.25), ember).mul(life);
    const ox = sin(time.mul(6.3).add(seed.mul(40))).mul(sway);
    const oz = sin(time.mul(5.1).add(seed.mul(23))).mul(sway);
    const center = vec3(a.x.add(ox), a.y.add(rise), a.z.add(oz));
    const grow = smoothstep(0, 0.12, life);
    const size = b.x.mul(mix(float(1).sub(life.mul(0.75)).mul(grow), float(1), ember));
    const stretch = mix(float(1.7), float(1), ember);
    mat.positionNode = center.add(this.uRight.mul(positionLocal.x.mul(size))).add(this.uUp.mul(positionLocal.y.mul(size).mul(stretch)));
    const hot = vec3(1.0, 0.72, 0.36).mul(1.9), mid = vec3(1.0, 0.36, 0.06).mul(1.5), cool = vec3(0.45, 0.06, 0.02);
    const col = mix(mix(hot, mid, smoothstep(0, 0.45, life)), cool, smoothstep(0.45, 1, life));
    const p = uv().sub(0.5).mul(vec2(2, 2));
    const shape = float(1).sub(smoothstep(0.15, 1, p.length()));
    const flick = texture(tex('noise_rgba'), uv().mul(0.6).add(vec2(seed, time.mul(-1.6)))).r.mul(0.7).add(0.45);
    mat.colorNode = mix(col, vec3(1.0, 0.55, 0.2).mul(3), ember);
    // de perto (dentro de uma casa em chamas, junto à tocha) as línguas aditivas, grandes e sobrepostas, cobriam a tela
    // numa névoa clara: somem conforme a câmera chega perto (o alcance acompanha o tamanho da chama)
    const near = smoothstep(b.x.mul(1.2), b.x.mul(4).add(0.6), center.sub(cameraPosition).length());
    mat.opacityNode = shape.mul(mix(pow(float(1).sub(life), float(1.3)).mul(flick).mul(0.75), float(1).sub(life), ember)).mul(mix(near, float(1), ember));
    mat.mrtNode = effectOutputs();
    this.mesh = new THREE.InstancedMesh(geo, mat, n);
    if (!items.length) { this.mesh.count = 0; this.mesh.visible = false; }
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 6;
    scene.add(this.mesh);
  }

  update(cam: THREE.Camera) {
    const e = cam.matrixWorld.elements;
    this.uRight.value.set(e[0], e[1], e[2]);
    this.uUp.value.set(e[4], e[5], e[6]);
  }

  dispose() {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

/**
 * Fumaça das casas em brasa: colunas de baforadas escuras subindo e abrindo com o vento, mais quentes (laranja)
 * perto do fogo. Também na GPU: cada baforada tem fase própria e dá a volta no ciclo.
 */
export class Smoke {
  readonly mesh: THREE.InstancedMesh;
  private uRight = uniform(new THREE.Vector3(1, 0, 0));
  private uUp = uniform(new THREE.Vector3(0, 1, 0));
  readonly wind = uniform(new THREE.Vector3(1.2, 0, 0.5));

  constructor(scene: THREE.Scene, defs: LightDef[], scale: number) {
    const items: number[][] = [];
    const per = Math.round(6 + 12 * Math.max(0.3, Math.min(1.5, scale)));
    for (const d of defs) {
      if (d.kind !== 'fire') continue;
      const big = d.size ?? 1;
      for (let i = 0; i < per; i++) items.push([d.pos.x + (Math.random() - 0.5) * big, d.pos.y + 0.6, d.pos.z + (Math.random() - 0.5) * big, Math.random(), big, 0.05 + Math.random() * 0.03, Math.floor(Math.random() * 4), Math.random()]);
    }
    const n = Math.max(1, items.length);
    const A = new Float32Array(n * 4), Bf = new Float32Array(n * 4);
    items.forEach((it, i) => { A.set(it.slice(0, 4), i * 4); Bf.set(it.slice(4, 8), i * 4); });
    const a = instancedBufferAttribute(new THREE.InstancedBufferAttribute(A, 4), 'vec4') as any;
    const b = instancedBufferAttribute(new THREE.InstancedBufferAttribute(Bf, 4), 'vec4') as any;
    const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: true, side: THREE.DoubleSide });
    const life = fract(time.mul(b.y).add(a.w));
    const rise = life.mul(22).add(life.mul(life).mul(6));
    const drift = (this.wind as any).mul(life.mul(life).mul(9).add(life.mul(4)));
    const center = vec3(a.x, a.y, a.z).add(vec3(drift.x, rise as any, drift.z));
    const size = b.x.mul(1.4).add(life.mul(9)).mul(b.w.mul(0.5).add(0.75));
    mat.positionNode = center.add(this.uRight.mul(positionLocal.x.mul(size))).add(this.uUp.mul(positionLocal.y.mul(size)));
    // a célula do atlas sai no vértice: interpolado, o inteiro virava 1,9999 na borda dos triângulos e o pixel pegava a
    // baforada vizinha (riscos pixelados na fumaça)
    const cell = b.z.add(0.5).floor();
    const cuv = varying(uv().mul(0.5).add(vec2(cell.mod(2).mul(0.5), cell.div(2).floor().mul(0.5))));
    const t = texture(tex('smoke_atlas', false, false), cuv);
    const hot = smoothstep(0.25, 0.0, life);
    mat.colorNode = mix(vec3(0.035, 0.034, 0.036), vec3(0.9, 0.32, 0.08), hot.mul(0.85)).mul(t.r.mul(0.5).add(0.6));
    // fumaça: baforadas de vários metros; a câmera dentro delas escurecia/alaranjava tudo
    const near = smoothstep(size.mul(0.15), size.mul(0.9), center.sub(cameraPosition).length());
    mat.opacityNode = t.a.mul(smoothstep(0, 0.08, life)).mul(pow(float(1).sub(life), float(1.2))).mul(0.85).mul(near);
    mat.mrtNode = effectOutputs();
    this.mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), mat, n);
    if (!items.length) { this.mesh.count = 0; this.mesh.visible = false; }
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
    scene.add(this.mesh);
  }

  update(cam: THREE.Camera, wind: number) {
    const e = cam.matrixWorld.elements;
    this.uRight.value.set(e[0], e[1], e[2]);
    this.uUp.value.set(e[4], e[5], e[6]);
    this.wind.value.set(0.5 + wind * 1.4, 0, 0.2 + wind * 0.6);
  }

  dispose() {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
