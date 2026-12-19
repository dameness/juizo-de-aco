// Vegetação do vale: árvores instanciadas (pinheiro, abeto, árvore morta/queimada) com dois níveis de detalhe e
// tufos de grama morta só perto da câmera, posicionados na GPU (a CPU não mexe na grama por quadro).
import * as THREE from 'three/webgpu';
import {
  attribute, uniform, vec2, vec3, float, mix, sin, fract, smoothstep, texture, positionLocal, time, instanceIndex,
  uv, floor, max, vec4, cameraViewMatrix, positionWorld,
} from 'three/tsl';
import type { Heightfield, TreeDef } from '../sim/world/types.ts';
import { burntAt, tex, wetness } from './materials.ts';

// ---------------- geometria procedural ----------------
class GeoBuilder {
  pos: number[] = []; col: number[] = []; uv: number[] = []; idx: number[] = [];
  vert(x: number, y: number, z: number, r: number, g: number, b: number, u = 0, v = 0) {
    this.pos.push(x, y, z); this.col.push(r, g, b); this.uv.push(u, v);
    return this.pos.length / 3 - 1;
  }
  tri(a: number, b: number, c: number) { this.idx.push(a, b, c); }
  /** Cilindro afunilado de a até b (raios ra, rb). */
  tube(ax: number, ay: number, az: number, bx: number, by: number, bz: number, ra: number, rb: number, sides: number, c0: number[], c1: number[]) {
    const d = new THREE.Vector3(bx - ax, by - ay, bz - az);
    const len = d.length(); d.normalize();
    const t1 = Math.abs(d.y) < 0.9 ? new THREE.Vector3(0, 1, 0).cross(d).normalize() : new THREE.Vector3(1, 0, 0).cross(d).normalize();
    const t2 = d.clone().cross(t1);
    const base = this.pos.length / 3;
    for (let ring = 0; ring < 2; ring++) {
      const r = ring ? rb : ra, cx = ring ? bx : ax, cy = ring ? by : ay, cz = ring ? bz : az, c = ring ? c1 : c0;
      for (let s = 0; s < sides; s++) {
        const a = (s / sides) * Math.PI * 2;
        const ox = t1.x * Math.cos(a) + t2.x * Math.sin(a), oy = t1.y * Math.cos(a) + t2.y * Math.sin(a), oz = t1.z * Math.cos(a) + t2.z * Math.sin(a);
        this.vert(cx + ox * r, cy + oy * r, cz + oz * r, c[0], c[1], c[2], s / sides, ring * len);
      }
    }
    for (let s = 0; s < sides; s++) {
      const s1 = (s + 1) % sides;
      this.tri(base + s, base + s1, base + sides + s1);
      this.tri(base + s, base + sides + s1, base + sides + s);
    }
  }
  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.idx);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
}

function rng(seed: number) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const BARK = [0.075, 0.06, 0.05], BARK_DARK = [0.035, 0.03, 0.026];
const NEEDLE_IN = [0.018, 0.026, 0.02], NEEDLE_OUT = [0.06, 0.075, 0.055];

/** Pinheiro (variante 0) e abeto (1): tronco e "saias" de galhos caídos com a borda recortada. */
function conifer(variant: number, detail: boolean): THREE.BufferGeometry {
  const g = new GeoBuilder(), r = rng(11 + variant * 7);
  const H = variant === 0 ? 11 : 13.5;
  // de longe: menos saias, mas com a mesma silhueta (com 3 saias bem separadas virava uma pilha de cones soltos)
  const whorls = detail ? (variant === 0 ? 7 : 9) : (variant === 0 ? 5 : 6);
  g.tube(0, -0.4, 0, 0, H, 0, 0.19, 0.03, detail ? 7 : 4, BARK_DARK, BARK);
  const segs = detail ? 11 : 7;
  for (let w = 0; w < whorls; w++) {
    const f = w / (whorls - 1);
    const y0 = H * (variant === 0 ? 0.3 : 0.18) + f * H * (variant === 0 ? 0.62 : 0.74);
    const R = (detail ? 1 : 1.06) * (variant === 0 ? 2.5 : 2.1) * Math.pow(1 - f * 0.88, 0.95) + 0.25;
    const drop = R * (variant === 0 ? 0.55 : 0.75) * (detail ? 1 : 1.2);
    const top = g.vert(0, y0 + (detail ? 0.5 : 0.9), 0, NEEDLE_IN[0], NEEDLE_IN[1], NEEDLE_IN[2]);
    const ring: number[] = [];
    const rot = r() * 6.28;
    for (let s = 0; s < segs * 2; s++) {
      const a = rot + (s / (segs * 2)) * Math.PI * 2;
      const tip = s % 2 === 0;
      const rr = R * (tip ? 1 + (r() - 0.5) * 0.35 : 0.72);
      const yy = y0 - drop * (tip ? 1 : 0.7) + (r() - 0.5) * 0.25;
      const k = 0.6 + r() * 0.4;
      ring.push(g.vert(Math.cos(a) * rr, yy, Math.sin(a) * rr, NEEDLE_OUT[0] * k, NEEDLE_OUT[1] * k, NEEDLE_OUT[2] * k));
    }
    for (let s = 0; s < ring.length; s++) g.tri(top, ring[(s + 1) % ring.length], ring[s]);
  }
  return g.build();
}

/** Árvore morta (queimada): tronco torto e galhos nus subindo, ramificando duas vezes. */
function deadTree(detail: boolean): THREE.BufferGeometry {
  const g = new GeoBuilder(), r = rng(29);
  const H = 8.5;
  const lean = 0.5;
  g.tube(0, -0.4, 0, lean * 0.4, H * 0.55, 0.1, 0.24, 0.15, detail ? 7 : 4, BARK_DARK, BARK);
  g.tube(lean * 0.4, H * 0.55, 0.1, lean, H, -0.1, 0.15, 0.04, detail ? 6 : 3, BARK, BARK_DARK);
  const branch = (x: number, y: number, z: number, dx: number, dy: number, dz: number, len: number, rad: number, depth: number) => {
    const ex = x + dx * len, ey = y + dy * len, ez = z + dz * len;
    g.tube(x, y, z, ex, ey, ez, rad, rad * 0.45, detail ? 5 : 3, BARK, BARK_DARK);
    if (depth <= 0 || !detail) return;
    for (let i = 0; i < 2; i++) {
      const a = r() * Math.PI * 2;
      const nd = new THREE.Vector3(dx + Math.cos(a) * 0.7, dy + 0.35, dz + Math.sin(a) * 0.7).normalize();
      branch(ex, ey, ez, nd.x, nd.y, nd.z, len * 0.55, rad * 0.45, depth - 1);
    }
  };
  const n = detail ? 6 : 4;
  for (let i = 0; i < n; i++) {
    const f = 0.38 + (i / n) * 0.55;
    const a = (i / n) * Math.PI * 2 * 1.618 + r();
    const d = new THREE.Vector3(Math.cos(a), 0.55 + r() * 0.6, Math.sin(a)).normalize();
    branch(lean * f, H * f, 0, d.x, d.y, d.z, 2.2 + r() * 1.4 - f, 0.09 - f * 0.04, 2);
  }
  return g.build();
}

// ---------------- árvores ----------------
interface TreeSet {
  near: THREE.InstancedMesh; far: THREE.InstancedMesh; defs: TreeDef[];
  /** matriz de cada árvore (16 floats cada), calculada uma vez: árvore não se mexe (o balanço é no shader) */
  mats: Float32Array;
  /** qual árvore está em cada vaga de instância (perto/longe) no quadro anterior */
  nearIdx: Int32Array; farIdx: Int32Array;
}

export class Trees {
  readonly group = new THREE.Group();
  private sets: TreeSet[] = [];
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly s = new THREE.Vector3();
  private readonly p = new THREE.Vector3();
  private readonly frustum = new THREE.Frustum();
  private readonly pv = new THREE.Matrix4();
  private readonly sphere = new THREE.Sphere();
  private readonly mat: THREE.MeshStandardNodeMaterial;
  nearDist = 70;
  drawDist = 400;
  /** árvores perto desenhadas no último quadro (depuração) */
  stats = { near: 0, far: 0 };

  constructor(scene: THREE.Scene, trees: TreeDef[]) {
    const mat = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide });
    const vc = attribute<'vec3'>('color', 'vec3');
    const noise = tex('noise_rgba');
    const grain = texture(noise, uv().mul(vec2(2, 0.7))).g.mul(0.5).add(0.75);
    // carbonizada fora da muralha de fogo
    mat.colorNode = mix(vc.mul(grain).mul(mix(float(1), float(0.7), wetness)), vec3(0.025, 0.022, 0.02), burntAt(positionWorld.xz));
    mat.roughnessNode = mix(float(0.92), float(0.45), wetness);
    mat.metalnessNode = float(0);
    // vento: a copa balança mais que o tronco (fase por instância)
    const h = max(positionLocal.y, float(0)).div(12);
    const ph = float(instanceIndex).mul(1.618);
    const sway = sin(time.mul(1.1).add(ph)).mul(0.6).add(sin(time.mul(2.3).add(ph.mul(2.0))).mul(0.25)).mul(h.mul(h)).mul(0.35);
    mat.positionNode = positionLocal.add(vec3(sway, 0, sway.mul(0.6)));
    this.mat = mat;
    const groups: TreeDef[][] = [[], [], []];
    for (const t of trees) groups[Math.min(2, t.kind)].push(t);
    const geos = [
      [conifer(0, true), conifer(0, false)], [conifer(1, true), conifer(1, false)], [deadTree(true), deadTree(false)],
    ];
    groups.forEach((defs, k) => {
      const near = new THREE.InstancedMesh(geos[k][0], mat, Math.max(1, defs.length));
      const far = new THREE.InstancedMesh(geos[k][1], mat, Math.max(1, defs.length));
      near.castShadow = true; near.receiveShadow = true; far.castShadow = false; far.receiveShadow = true;
      near.frustumCulled = far.frustumCulled = false;
      near.count = far.count = 0;
      this.group.add(near, far);
      const mats = new Float32Array(defs.length * 16);
      defs.forEach((t, i) => {
        this.q.setFromAxisAngle(_Y, t.yaw);
        this.s.setScalar(t.s);
        this.m.compose(this.p.set(t.x, t.y, t.z), this.q, this.s);
        this.m.toArray(mats, i * 16);
      });
      this.sets.push({ near, far, defs, mats, nearIdx: new Int32Array(defs.length).fill(-1), farIdx: new Int32Array(defs.length).fill(-1) });
    });
    scene.add(this.group);
  }

  /** Recalcula as instâncias visíveis (corte por frustum e distância) e o nível de detalhe de cada árvore.
   *  Só copia matrizes (pré-calculadas) para as vagas que mudaram e só manda ao GPU quando algo mudou. */
  update(cam: THREE.PerspectiveCamera) {
    this.pv.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.pv);
    const cp = cam.position;
    const nd2 = this.nearDist * this.nearDist, dd2 = this.drawDist * this.drawDist;
    this.stats.near = this.stats.far = 0;
    for (const set of this.sets) {
      let n = 0, f = 0, dn = false, df = false;
      const na = set.near.instanceMatrix.array as Float32Array, fa = set.far.instanceMatrix.array as Float32Array;
      for (let i = 0; i < set.defs.length; i++) {
        const t = set.defs[i];
        const dx = t.x - cp.x, dz = t.z - cp.z, d2 = dx * dx + dz * dz;
        if (d2 > dd2) continue;
        this.sphere.center.set(t.x, t.y + 6 * t.s, t.z); this.sphere.radius = 8 * t.s;
        if (!this.frustum.intersectsSphere(this.sphere)) continue;
        if (d2 < nd2) {
          if (set.nearIdx[n] !== i) { set.nearIdx[n] = i; copy16(na, n, set.mats, i); dn = true; }
          n++;
        } else {
          if (set.farIdx[f] !== i) { set.farIdx[f] = i; copy16(fa, f, set.mats, i); df = true; }
          f++;
        }
      }
      if (n !== set.near.count) { set.near.count = n; dn = true; }
      if (f !== set.far.count) { set.far.count = f; df = true; }
      // tipo de árvore sem nenhuma à vista: sem draw call (nem no mapa de sombra)
      set.near.visible = n > 0; set.far.visible = f > 0;
      if (dn) set.near.instanceMatrix.needsUpdate = true;
      if (df) set.far.instanceMatrix.needsUpdate = true;
      this.stats.near += n; this.stats.far += f;
    }
  }

  dispose() {
    for (const s of this.sets) { s.near.geometry.dispose(); s.far.geometry.dispose(); s.near.dispose(); s.far.dispose(); }
    this.mat.dispose();
    this.group.removeFromParent();
  }
}
const _Y = new THREE.Vector3(0, 1, 0);
/** Copia a matriz i de src para a vaga n de dst (sem criar um subarray por vaga: girar a câmera trocava centenas) */
function copy16(dst: Float32Array, n: number, src: Float32Array, i: number) {
  const a = n * 16, b = i * 16;
  for (let k = 0; k < 16; k++) dst[a + k] = src[b + k];
}

// ---------------- grama ----------------
/**
 * Tufos de grama morta numa caixa que acompanha a câmera (como a chuva): cada tufo tem uma posição base e
 * "dá a volta" quando a câmera anda. A altura vem da textura de alturas (bilinear na mão, 4 leituras) e a densidade
 * do peso de grama do splat. Longe da câmera o tufo encolhe até sumir.
 */
export class Grass {
  readonly mesh: THREE.Mesh;
  private uCam = uniform(new THREE.Vector3());

  constructor(scene: THREE.Scene, t: Heightfield, heights: THREE.Texture, splat: THREE.Texture, count: number, radius: number) {
    this.count = count;
    // tufo: 3 quads cruzados
    const pos: number[] = [], nor: number[] = [], uvs: number[] = [], base: number[] = [], idx: number[] = [];
    const r = rng(77);
    for (let i = 0; i < count; i++) {
      const bx = r(), bz = r(), seed = r();
      const w = 0.45 + r() * 0.35, hgt = 0.35 + r() * 0.4;
      for (let q = 0; q < 3; q++) {
        const a = (q / 3) * Math.PI + seed * 3;
        const cx = Math.cos(a) * w * 0.5, cz = Math.sin(a) * w * 0.5;
        const o = pos.length / 3;
        // pontas abertas para fora
        pos.push(-cx, 0, -cz, cx, 0, cz, cx * 1.25, hgt, cz * 1.25, -cx * 1.25, hgt, -cz * 1.25);
        for (let v = 0; v < 4; v++) { nor.push(0, 1, 0); base.push(bx, bz, seed); }
        uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
        idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    g.setAttribute('base', new THREE.Float32BufferAttribute(base, 3));
    g.setIndex(idx);
    const mat = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide, alphaTest: 0.5 });
    const b = attribute<'vec3'>('base', 'vec3');
    const box = float(radius * 2);
    const camXZ = vec2(this.uCam.x, this.uCam.z);
    const rel = fract(b.xy.sub(camXZ.div(box))).sub(0.5).mul(box);
    const wp = camXZ.add(rel);
    // altura do terreno: bilinear em 4 amostras (textura float sem filtro)
    const c = t.size / (t.res - 1);
    const gx = wp.x.sub(t.originX).div(c), gz = wp.y.sub(t.originZ).div(c);
    const ix = floor(gx), iz = floor(gz), fx = gx.sub(ix), fz = gz.sub(iz);
    const tuv = (ox: number, oz: number) => vec2(ix.add(ox + 0.5).div(t.res), iz.add(oz + 0.5).div(t.res));
    const h00 = texture(heights, tuv(0, 0)).r, h10 = texture(heights, tuv(1, 0)).r, h01 = texture(heights, tuv(0, 1)).r, h11 = texture(heights, tuv(1, 1)).r;
    const hy = mix(mix(h00, h10, fx), mix(h01, h11, fx), fz);
    const suv = vec2(wp.x.sub(t.originX).div(t.size), wp.y.sub(t.originZ).div(t.size)).mul((t.res - 1) / t.res).add(0.5 / t.res);
    const sp = texture(splat, suv);
    const dens = smoothstep(0.32, 0.55, sp.g.sub(sp.b.mul(0.8)).sub(sp.a.mul(0.6)));
    const d = rel.length();
    const fade = smoothstep(radius * 0.98, radius * 0.6, d);
    const scale = dens.mul(fade).mul(b.z.mul(0.5).add(0.75)).mul(float(1).sub(burntAt(wp)));
    const sway = sin(time.mul(1.7).add(b.x.mul(60))).mul(0.06).mul(positionLocal.y);
    mat.positionNode = vec3(wp.x.add(positionLocal.x.mul(scale)).add(sway), hy.add(positionLocal.y.mul(scale)).sub(0.03), wp.y.add(positionLocal.z.mul(scale)).add(sway.mul(0.5)));
    const card = texture(tex('grass_card', true, false), uv());
    mat.colorNode = card.rgb.mul(mix(float(1), float(0.6), wetness)).mul(mix(float(0.38), float(0.6), b.z));
    mat.opacityNode = card.a;
    mat.roughnessNode = mix(float(0.95), float(0.5), wetness);
    mat.metalnessNode = float(0);
    // normal sempre para cima (em espaço de vista): o tufo pega a luz como o chão, sem face preta de costas
    mat.normalNode = cameraViewMatrix.mul(vec4(0, 1, 0, 0)).xyz.normalize();
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = true;
    scene.add(this.mesh);
  }

  update(cam: THREE.Vector3) { this.uCam.value.copy(cam); }

  /** Quantos tufos desenhar (até os que foram criados): o preset que desce no meio da partida afina a grama na hora.
   *  As posições são sorteadas, então os primeiros n tufos cobrem a área toda, só mais ralos. */
  setCount(n: number) {
    this.mesh.geometry.setDrawRange(0, Math.max(0, Math.min(n, this.count)) * 18);
    this.mesh.visible = n > 0;
  }
  private count = 0;

  dispose() { this.mesh.geometry.dispose(); (this.mesh.material as THREE.Material).dispose(); this.mesh.removeFromParent(); }
}
