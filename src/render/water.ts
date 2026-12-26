// Rio raso: fita de água ao longo da linha central, com correnteza, fundo de seixos visível no raso (e as redes de luz do
// sol dançando nele), espuma na margem e a chuva picotando a superfície. O reflexo é o do quadro anterior (post.ts): as
// margens, as árvores e a serra aparecem na água sem desenhar nada de novo, em qualquer preset.
import * as THREE from 'three/webgpu';
import {
  attribute, cameraViewMatrix, clamp, exp, float, max, mix, positionWorld, reflectVector, smoothstep, texture, time, uv, vec2, vec3, vec4, min,
} from 'three/tsl';
import type { WaterDef } from '../sim/world/types.ts';
import { tex } from './materials.ts';
import { LiteMaterial, shared, skyGradient } from './light.ts';
import { rainRings } from './mirror.ts';
import { history } from './post.ts';

/** Até onde o raio refletido anda antes de ser procurado na tela do quadro anterior (m): margem de lá e árvores. */
const REACH = 42;

/** O que o quadro anterior mostra na direção refletida; fora da tela, o céu. */
export function lastFrameReflection(dir: any, lod: number): any {
  const q = history.viewProj.mul(vec4(positionWorld.add(dir.mul(REACH)), 1)), st = q.xy.div(max(q.w, 1e-3)).mul(vec2(0.5, -0.5)).add(0.5);
  const e = st.sub(0.5).abs();
  const seen = smoothstep(0.5, 0.4, max(e.x, e.y)).mul(q.w.greaterThan(0.5).select(1, 0)).mul(history.ready);
  return mix(skyGradient(dir), history.tex.sample(clamp(st, 0.002, 0.998)).level(float(lod)).rgb, seen);
}

export class WaterView {
  readonly group = new THREE.Group();
  /** chuva 0..1 (picota a superfície) */
  readonly rain = shared(0);

  constructor(scene: THREE.Scene, defs: WaterDef[]) {
    for (const w of defs) this.group.add(this.ribbon(w));
    scene.add(this.group);
  }

  private ribbon(w: WaterDef): THREE.Mesh {
    const pts = w.points;
    const half = w.width * 0.5 + 3.5; // passa por baixo das margens: o terreno recorta a borda
    const pos: number[] = [], edge: number[] = [], along: number[] = [], idx: number[] = [];
    let len = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      let tx = b.x - a.x, tz = b.z - a.z;
      const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
      const p = pts[i];
      if (i) len += Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z);
      for (let s = -2; s <= 2; s++) {
        const k = s / 2;
        pos.push(p.x - tz * half * k, w.level, p.z + tx * half * k);
        edge.push(Math.abs(k)); along.push(len, half * k);
      }
      if (i > 0) for (let s = 0; s < 4; s++) {
        const o = (i - 1) * 5 + s, n = i * 5 + s;
        idx.push(o, n + 1, n, o, o + 1, n + 1);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('edge', new THREE.Float32BufferAttribute(edge, 1));
    // u: metros rio abaixo · v: metros a partir do meio (a correnteza segue as curvas)
    g.setAttribute('uv', new THREE.Float32BufferAttribute(along, 2));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(new Array(pos.length).fill(0).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
    g.setIndex(idx);
    g.computeBoundingSphere();
    const mesh = new THREE.Mesh(g, this.material(half));
    mesh.receiveShadow = true;
    return mesh;
  }

  private material(half: number): LiteMaterial {
    const noise = tex('noise_rgba'), p = positionWorld.xz, f = uv();
    // correnteza: duas camadas de ondas descendo em velocidades diferentes (mais lenta perto da margem)
    const n1 = texture(noise, vec2(f.x.sub(time.mul(0.62)).div(6.5), f.y.div(4.2))), n2 = texture(noise, vec2(f.x.sub(time.mul(1.15)).div(2.7), f.y.div(2.1).add(time.mul(0.03))));
    const rings = rainRings(p, this.rain.mul(0.3));
    const slope = vec2(n1.r.sub(0.5), n1.a.sub(0.5)).mul(0.26).add(vec2(n2.a.sub(0.5), n2.r.sub(0.5)).mul(0.2)).add(rings).toVar('ripple');
    const N = vec3(slope.x, 1, slope.y).normalize();
    // fundo: o leito cai de 0 a ~0,9 m entre a margem (~7 m do meio) e o meio
    const off = attribute<'float'>('edge', 'float').mul(half).add(n1.b.sub(0.5).mul(1.6));
    const depth = smoothstep(7.4, 3.4, off).mul(0.95).toVar('depth');
    const q = p.add(slope.mul(depth.mul(1.6)));
    const bed = texture(tex('terrain_detail'), q.div(2.3));
    const pebbles = mix(vec3(0.05, 0.042, 0.03), vec3(0.27, 0.235, 0.17), bed.b.mul(0.65).add(bed.r.mul(0.35)));
    // redes de luz no fundo: onde duas malhas de células que andam em sentidos opostos se cruzam
    const c1 = texture(noise, q.div(5.2).add(vec2(time.mul(0.021), time.mul(0.013)))).g, c2 = texture(noise, q.div(4.1).sub(vec2(time.mul(0.017), time.mul(-0.019)))).g;
    const net = min(c1, c2), caustic = smoothstep(0.42, 0.12, net).mul(smoothstep(0.02, 0.3, depth)).mul(exp(depth.mul(-1.1)));
    const clear = exp(vec3(2.6, 1.55, 1.75).mul(depth.negate()));
    const body = mix(vec3(0.018, 0.034, 0.030), pebbles.mul(caustic.mul(2.6).add(0.75)), clear);
    // espuma: rendada, na beira e nas corredeiras
    const lace = smoothstep(0.35, 0.7, n2.g.mul(0.55).add(n1.b.mul(0.45)));
    const foam = smoothstep(0.24, 0.02, depth).mul(lace).mul(0.65).add(smoothstep(0.72, 0.86, n1.r.mul(0.6).add(n2.r.mul(0.4))).mul(0.35));
    const view = reflectVector, up = vec3(view.x, max(view.y, 0.02), view.z).normalize();
    const mat = new LiteMaterial({
      color: mix(body, vec3(0.42, 0.44, 0.44), foam), rough: mix(float(0.07), float(0.7), foam).add(this.rain.mul(0.06)),
      normal: cameraViewMatrix.mul(vec4(N, 0)).xyz, spec: true, reflect: lastFrameReflection(up, 0.6), f0: 0.022,
    });
    // a beira some numa curva lisa em vez de ser cortada pela malha do chão, que de longe tem células maiores que o leito e
    // deixava o rio em degraus (e interrompido); o desvio de profundidade ganha dela por uns 3 pixels
    mat.opacityNode = smoothstep(6.9, 5.5, off);
    mat.transparent = true;
    mat.polygonOffset = true; mat.polygonOffsetFactor = -3; mat.polygonOffsetUnits = -3;
    return mat;
  }

  dispose() {
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); } });
    this.group.removeFromParent();
  }
}
