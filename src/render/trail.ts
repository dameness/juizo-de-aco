// Rastro do golpe: uma fita aditiva fina entre a base e a ponta da lâmina nos últimos instantes do golpe.
// Só visual: lê a pose desenhada da arma. Uma malha para todos os cavaleiros (1 draw call).
import * as THREE from 'three/webgpu';
import { attribute, smoothstep } from 'three/tsl';
import { effectOutputs } from './gfx.ts';

const N = 10; // amostras por rastro
const LIFE = 0.13; // segundos que uma amostra vive
const MAX_TRAILS = 24;

interface Trail { base: Float32Array; tip: Float32Array; t: Float64Array; n: number; head: number; seen: number }

const _b = new THREE.Vector3(), _t = new THREE.Vector3();

export class Trails {
  private readonly trails = new Map<number, Trail>();
  private readonly geo = new THREE.BufferGeometry();
  private readonly vp: Float32Array;
  private readonly vc: Float32Array;
  readonly mesh: THREE.Mesh;
  private frame = 0;

  constructor(scene: THREE.Scene) {
    const quads = MAX_TRAILS * (N - 1);
    this.vp = new Float32Array(quads * 6 * 3);
    this.vc = new Float32Array(quads * 6 * 3);
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.vp, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('color', new THREE.BufferAttribute(this.vc, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setDrawRange(0, 0);
    const mat = new THREE.MeshBasicNodeMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: true });
    mat.blending = THREE.AdditiveBlending;
    mat.mrtNode = effectOutputs(smoothstep(0.02, 0.2, attribute<'vec3'>('color', 'vec3').g));
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    scene.add(this.mesh);
  }

  /** Amostra a lâmina de `id` (objeto da arma: lâmina ao longo de +Z, de `from` a `to`). */
  sample(id: number, blade: THREE.Object3D, from: number, to: number, active: boolean, now: number) {
    let tr = this.trails.get(id);
    if (!active && !tr) return;
    if (!tr) {
      if (this.trails.size >= MAX_TRAILS) return;
      tr = { base: new Float32Array(N * 3), tip: new Float32Array(N * 3), t: new Float64Array(N), n: 0, head: 0, seen: 0 };
      this.trails.set(id, tr);
    }
    tr.seen = this.frame;
    if (!active) return;
    blade.localToWorld(_b.set(0, 0, from));
    blade.localToWorld(_t.set(0, 0, to));
    const i = tr.head;
    tr.base[i * 3] = _b.x; tr.base[i * 3 + 1] = _b.y; tr.base[i * 3 + 2] = _b.z;
    tr.tip[i * 3] = _t.x; tr.tip[i * 3 + 1] = _t.y; tr.tip[i * 3 + 2] = _t.z;
    tr.t[i] = now;
    tr.head = (i + 1) % N;
    tr.n = Math.min(N, tr.n + 1);
  }

  /** Monta a fita com as amostras vivas. Chamado uma vez por quadro, depois das amostras. */
  update(now: number) {
    let q = 0;
    const vp = this.vp, vc = this.vc;
    for (const [id, tr] of this.trails) {
      if (tr.seen !== this.frame) { this.trails.delete(id); continue; }
      // da mais nova para a mais velha
      let prev = -1;
      for (let s = 0; s < tr.n; s++) {
        const i = (tr.head - 1 - s + N) % N;
        const age = now - tr.t[i];
        if (age > LIFE) { tr.n = s; break; }
        if (prev >= 0) {
          const a0 = 1 - (now - tr.t[prev]) / LIFE, a1 = 1 - age / LIFE;
          const o = q * 18;
          // base fraca, ponta forte; cor de aço frio
          const put = (k: number, src: Float32Array, j: number, f: number) => {
            vp[o + k * 3] = src[j * 3]; vp[o + k * 3 + 1] = src[j * 3 + 1]; vp[o + k * 3 + 2] = src[j * 3 + 2];
            vc[o + k * 3] = 0.42 * f; vc[o + k * 3 + 1] = 0.44 * f; vc[o + k * 3 + 2] = 0.5 * f;
          };
          const f0 = a0 * a0, f1 = a1 * a1;
          put(0, tr.base, prev, f0 * 0.05); put(1, tr.tip, prev, f0); put(2, tr.tip, i, f1);
          put(3, tr.base, prev, f0 * 0.05); put(4, tr.tip, i, f1); put(5, tr.base, i, f1 * 0.05);
          q++;
          if (q >= MAX_TRAILS * (N - 1)) break;
        }
        prev = i;
      }
    }
    this.geo.setDrawRange(0, q * 6);
    if (q > 0) {
      (this.geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      (this.geo.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
    }
    this.frame++;
  }

  dispose() {
    this.mesh.removeFromParent();
    this.geo.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
