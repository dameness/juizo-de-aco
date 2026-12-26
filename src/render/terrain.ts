// Terreno do vale no render: malha em blocos (8×8) com LOD por distância e saias contra frestas, geometria criada
// sob demanda ao redor da câmera (e descartada quando fica longe por um tempo). Um material só para todos os presets:
// lama, grama morta, pedra e cinza saem de duas texturas (alturas das quatro + relevo), misturadas pela altura; estratos
// e neve nas montanhas, margem molhada, poças que refletem o céu com a chuva, cinza e brasas fora da muralha.
// A triangulação é a mesma do heightfield do Jolt: o chão desenhado é o chão em que os pés pisam (LOD 0).
import * as THREE from 'three/webgpu';
import {
  texture, vec2, vec3, vec4, float, mix, max, smoothstep, positionWorld, normalWorldGeometry, cameraViewMatrix, cameraPosition, clamp, time, sin, select,
} from 'three/tsl';
import type { Heightfield } from '../sim/world/types.ts';
import { cellSize, heightAt } from '../sim/world/terrain.ts';
import { burntAt, emberBand, matQuality, tex, wetness } from './materials.ts';
import { LiteMaterial } from './light.ts';

const CHUNK = 32; // células por bloco
const STEPS = [1, 2, 4, 8];
/**
 * Passo dos dois LODs longe (os da malha juntada). Eram 4 e 8 células (11 e 22 m): a crista das montanhas da borda,
 * que são a silhueta do vale, saía em degraus. Com 2 e 4 são ~30 mil vértices (< 65535 do índice de 16 bits).
 */
const FAR_STEPS = [2, 4];

interface Chunk {
  ci: number; cj: number; mesh: THREE.Mesh; lod: number; center: THREE.Vector3;
  geos: (THREE.BufferGeometry | null)[]; used: number[];
}

/** Textura de alturas (float, sem filtro) para shaders que precisam do chão (grama, chuva). */
export function heightTexture(t: Heightfield): THREE.DataTexture {
  const d = new THREE.DataTexture(t.heights, t.res, t.res, THREE.RedFormat, THREE.FloatType);
  d.minFilter = d.magFilter = THREE.NearestFilter;
  d.wrapS = d.wrapT = THREE.ClampToEdgeWrapping;
  d.generateMipmaps = false;
  d.needsUpdate = true;
  return d;
}

/** Pedaço ainda sem malha: a mesma geometria vazia para todos (uma por pedaço ficava registrada na GPU a cada partida). */
const NO_GEO = new THREE.BufferGeometry();

export class TerrainView {
  readonly group = new THREE.Group();
  readonly t: Heightfield;
  readonly material: LiteMaterial;
  private chunks: Chunk[] = [];
  private normals: Float32Array;
  private frame = 0;
  /** multiplica as distâncias de troca de LOD (preset) */
  lodBias = 1;
  readonly splatTex: THREE.DataTexture;
  /**
   * Blocos longe (LOD 2 e 3) numa malha só: os vértices dos dois LODs de todos os blocos ficam num buffer e o índice
   * lista só os blocos que estão longe agora (refeito quando algum muda). Antes cada bloco era um draw call: ~40 por
   * quadro no vale, quase todos de blocos de 45 vértices no horizonte.
   */
  private far: THREE.Mesh | null = null;
  /** início (vértice) e índices de cada bloco em cada LOD longe: [bloco][lod-2] */
  private farRanges: { v0: number; idx: Uint16Array }[][] = [];
  /** LOD de cada bloco na malha juntada (0 = fora dela) */
  private farLod = new Uint8Array(0);
  private side = 0;

  constructor(scene: THREE.Scene, t: Heightfield, waterLevel = -1e3) {
    this.t = t;
    this.normals = computeNormals(t);
    this.splatTex = new THREE.DataTexture(t.splat ?? new Uint8Array(t.res * t.res * 4).fill(64), t.res, t.res, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.splatTex.minFilter = this.splatTex.magFilter = THREE.LinearFilter;
    this.splatTex.wrapS = this.splatTex.wrapT = THREE.ClampToEdgeWrapping;
    this.splatTex.generateMipmaps = false;
    this.splatTex.needsUpdate = true;
    const p = positionWorld.xz;
    const suv = p.sub(vec2(t.originX, t.originZ)).div(t.size).mul((t.res - 1) / t.res).add(0.5 / t.res);
    this.material = groundMaterial(texture(this.splatTex, suv), { waterLevel, mountains: true });
    const n = Math.ceil((t.res - 1) / CHUNK);
    this.side = n;
    this.farLod = new Uint8Array(n * n);
    const c = cellSize(t);
    for (let cj = 0; cj < n; cj++) for (let ci = 0; ci < n; ci++) {
      const mesh = new THREE.Mesh(NO_GEO, this.material);
      mesh.receiveShadow = true;
      mesh.castShadow = false;
      mesh.matrixAutoUpdate = false;
      mesh.visible = false;
      const cx = t.originX + (ci + 0.5) * CHUNK * c, cz = t.originZ + (cj + 0.5) * CHUNK * c;
      this.chunks.push({ ci, cj, mesh, lod: -1, center: new THREE.Vector3(cx, heightAt(t, cx, cz), cz), geos: [null, null, null, null], used: [0, 0, 0, 0] });
      this.group.add(mesh);
    }
    this.buildFar();
    scene.add(this.group);
  }

  private buildFar() {
    const parts: THREE.BufferGeometry[] = [];
    let nv = 0, ni = 0;
    for (const ch of this.chunks) {
      const r: { v0: number; idx: Uint16Array }[] = [];
      for (const lod of [2, 3]) {
        const g = this.buildChunk(ch.ci, ch.cj, FAR_STEPS[lod - 2]);
        r.push({ v0: nv, idx: g.index!.array as Uint16Array });
        nv += g.getAttribute('position').count;
        parts.push(g);
      }
      ni += Math.max(r[0].idx.length, r[1].idx.length);
      this.farRanges.push(r);
    }
    if (nv > 65535) return; // terreno grande demais para índice de 16 bits: fica tudo por bloco, como antes
    const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3);
    let o = 0;
    for (const g of parts) {
      pos.set(g.getAttribute('position').array as Float32Array, o * 3);
      nor.set(g.getAttribute('normal').array as Float32Array, o * 3);
      o += g.getAttribute('position').count;
      g.dispose();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    geo.setIndex(new THREE.BufferAttribute(new Uint16Array(ni), 1));
    geo.setDrawRange(0, 0);
    geo.computeBoundingSphere();
    const m = new THREE.Mesh(geo, this.material);
    m.receiveShadow = true; m.castShadow = false; m.matrixAutoUpdate = false;
    m.frustumCulled = false; // a esfera envolve o vale todo
    m.visible = false;
    this.far = m;
    this.group.add(m);
  }

  /** Escolhe o LOD de cada bloco pela distância da câmera; cria a geometria que faltar (no máx. 3 por quadro). */
  update(cam: THREE.Vector3) {
    this.frame++;
    const half = CHUNK * cellSize(this.t) * 0.5;
    let built = 0;
    let dirty = false;
    for (const ch of this.chunks) {
      const dx = Math.max(0, Math.abs(cam.x - ch.center.x) - half), dz = Math.max(0, Math.abs(cam.z - ch.center.z) - half);
      const d = Math.hypot(dx, dz, Math.max(0, Math.abs(cam.y - ch.center.y) - 40)) / this.lodBias;
      let want = d < 70 ? 0 : d < 170 ? 1 : d < 340 ? 2 : 3;
      if (this.far && want >= 2) {
        // longe: vai na malha juntada
        ch.mesh.visible = false; ch.lod = want + 10;
        if (this.farLod[ch.cj * this.side + ch.ci] !== want) { this.farLod[ch.cj * this.side + ch.ci] = want; dirty = true; }
        continue;
      }
      if (this.farLod[ch.cj * this.side + ch.ci] !== 0) { this.farLod[ch.cj * this.side + ch.ci] = 0; dirty = true; }
      if (!ch.geos[want]) {
        if (built < 3 || ch.lod < 0 || ch.lod >= 10) { ch.geos[want] = this.buildChunk(ch.ci, ch.cj, STEPS[want]); built++; }
        else want = ch.lod; // fica com o que já tem até a vez dele
      }
      if (want !== ch.lod) { ch.mesh.geometry = ch.geos[want]!; ch.lod = want; }
      ch.mesh.visible = true;
      ch.used[want] = this.frame;
      // descarta LODs finos sem uso há ~20 s
      for (let l = 0; l < 2; l++) if (l !== want && ch.geos[l] && this.frame - ch.used[l] > 1200) { ch.geos[l]!.dispose(); ch.geos[l] = null; }
    }
    if (this.far && dirty) {
      const ia = this.far.geometry.index!, dst = ia.array as Uint16Array;
      let n = 0;
      for (let c = 0; c < this.chunks.length; c++) {
        const ch = this.chunks[c], lod = this.farLod[ch.cj * this.side + ch.ci];
        if (lod < 2) continue;
        const r = this.farRanges[c][lod - 2];
        for (let i = 0; i < r.idx.length; i++) dst[n++] = r.idx[i] + r.v0;
      }
      this.far.geometry.setDrawRange(0, n);
      this.far.visible = n > 0;
      ia.needsUpdate = true;
    }
  }

  private buildChunk(ci: number, cj: number, step: number): THREE.BufferGeometry {
    const t = this.t, res = t.res, c = cellSize(t);
    const n = CHUNK / step + 1;
    const i0 = ci * CHUNK, j0 = cj * CHUNK;
    const skirt = 1.5 + step * 1.2;
    const vcount = n * n + 4 * n;
    const pos = new Float32Array(vcount * 3), nor = new Float32Array(vcount * 3);
    const idx: number[] = [];
    let v = 0;
    const put = (i: number, j: number, drop: number) => {
      i = Math.min(i, res - 1); j = Math.min(j, res - 1); // o último bloco tem 31 células (255 = 7×32 + 31)
      const k = j * res + i;
      pos[v * 3] = t.originX + i * c; pos[v * 3 + 1] = t.heights[k] - drop; pos[v * 3 + 2] = t.originZ + j * c;
      nor[v * 3] = this.normals[k * 3]; nor[v * 3 + 1] = this.normals[k * 3 + 1]; nor[v * 3 + 2] = this.normals[k * 3 + 2];
      return v++;
    };
    for (let b = 0; b < n; b++) for (let a = 0; a < n; a++) put(i0 + a * step, j0 + b * step, 0);
    const at = (a: number, b: number) => b * n + a;
    for (let b = 0; b < n - 1; b++) for (let a = 0; a < n - 1; a++) {
      const v00 = at(a, b), v10 = at(a + 1, b), v01 = at(a, b + 1), v11 = at(a + 1, b + 1);
      // diagonal (i,j)→(i+1,j+1), como no Jolt e em heightAt
      idx.push(v00, v01, v11, v00, v11, v10);
    }
    // saias: nas quatro bordas, uma tira que desce (as duas faces, para não depender do sentido)
    const edges: [number, number][][] = [[], [], [], []];
    for (let s = 0; s < n; s++) { edges[0].push([s, 0]); edges[1].push([s, n - 1]); edges[2].push([0, s]); edges[3].push([n - 1, s]); }
    for (const e of edges) {
      const lo: number[] = [];
      for (const [a, b] of e) lo.push(put(i0 + a * step, j0 + b * step, skirt));
      for (let s = 0; s < e.length - 1; s++) {
        const t0 = at(e[s][0], e[s][1]), t1 = at(e[s + 1][0], e[s + 1][1]);
        idx.push(t0, lo[s], t1, t1, lo[s], lo[s + 1], t0, t1, lo[s], t1, lo[s + 1], lo[s]);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setIndex(idx);
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }

  /** Triângulos desenhados (depuração). */
  get triangles(): number {
    let s = 0;
    for (const ch of this.chunks) if (ch.mesh.visible && ch.lod >= 0) s += (ch.mesh.geometry.index?.count ?? 0) / 3;
    if (this.far?.visible) s += this.far.geometry.drawRange.count / 3;
    return s;
  }

  dispose() {
    for (const ch of this.chunks) for (const g of ch.geos) g?.dispose();
    this.far?.geometry.dispose();
    this.chunks = [];
    this.splatTex.dispose();
    this.material.dispose();
    this.group.removeFromParent();
  }
}

function computeNormals(t: Heightfield): Float32Array {
  const r = t.res, c = cellSize(t), H = t.heights;
  const out = new Float32Array(r * r * 3);
  for (let j = 0; j < r; j++) for (let i = 0; i < r; i++) {
    const hl = H[j * r + Math.max(0, i - 1)], hr = H[j * r + Math.min(r - 1, i + 1)];
    const hd = H[Math.max(0, j - 1) * r + i], hu = H[Math.min(r - 1, j + 1) * r + i];
    const nx = (hl - hr) / (2 * c), nz = (hd - hu) / (2 * c);
    const l = Math.hypot(nx, 1, nz);
    out[(j * r + i) * 3] = nx / l; out[(j * r + i) * 3 + 1] = 1 / l; out[(j * r + i) * 3 + 2] = nz / l;
  }
  return out;
}

/** Cor de cada chão, do fundo (altura 0) ao topo (altura 1) da textura: lama, grama morta, pedra, cinza. Linear. */
const RAMP: [number[], number[]][] = [
  [[0.044, 0.032, 0.022], [0.172, 0.124, 0.081]],
  [[0.050, 0.047, 0.024], [0.315, 0.268, 0.138]],
  [[0.040, 0.039, 0.040], [0.300, 0.286, 0.266]],
  [[0.009, 0.009, 0.010], [0.115, 0.106, 0.100]],
];

/** Manchas largas do chão (ruído de 87 m), as mesmas para a terra e para o capim que nasce nela. */
export const GROUND_PATCH = 87;
export function groundPatch(macro: any): { green: any; tone: any } {
  return {
    green: mix(vec3(1, 1, 1), vec3(0.62, 0.92, 0.55), smoothstep(0.5, 0.75, macro.g).mul(0.85)),
    tone: mix(vec3(0.93, 0.97, 1.05), vec3(1.05, 1.0, 0.92), macro.a).mul(mix(float(0.62), float(1.36), macro.r)),
  };
}

/**
 * Chão do mundo (terreno do vale e os pátios de terra). `w0`: peso de cada camada (lama, grama morta, pedra, cinza).
 * Seis a sete leituras de textura no Mínimo, com relevo; antes eram seis sem relevo mais as do mapa de ambiente.
 */
export function groundMaterial(w0: any, o: { waterLevel?: number; mountains?: boolean } = {}): LiteMaterial {
  const P = positionWorld, N = normalWorldGeometry, noise = tex('noise_rgba'), full = !matQuality.lite;
  // na serra a textura escorre morro abaixo (o plano xz puro esticava tudo em listras verticais)
  const p = o.mountains ? P.xz.mul(max(P.y.sub(14), 0).mul(0.85).div(max(P.xz.length(), 1)).add(1)).toVar('groundUv') : P.xz;
  const det = tex('terrain_detail'), rel = tex('terrain_normal');
  const dist = P.sub(cameraPosition).length();
  const macro = texture(noise, p.div(GROUND_PATCH)), mid = texture(noise, p.div(9.7));
  // duas escalas do mesmo detalhe: a de perto some ao longe, onde só a repetição dela apareceria
  const near = smoothstep(75, 12, dist);
  // na serra a mesma textura, esticada em faces de dezenas de metros para a luz rasante desenhar (uma leitura só: quem
  // está na serra está longe)
  const high: any = o.mountains ? smoothstep(9, 24, P.y) : float(0);
  const tile = p.mul(o.mountains ? select(P.xz.length().greaterThan(299), float(1 / 74), float(1 / 3.3)) : float(1 / 3.3)).toVar('groundTile');
  const D = full ? mix(texture(det, p.div(13.7)), texture(det, tile), max(near.mul(0.62).add(0.08), high)) : texture(det, tile);
  // mistura pela altura: a pedra sai da terra, a grama fecha por cima da lama
  const lay = w0.mul(D.mul(0.75).add(0.25)).mul(vec4(1, macro.a.mul(0.7).add(0.65), 1.1, 1));
  const top = max(max(lay.x, lay.y), max(lay.z, lay.w));
  const cut: any = max(lay.sub(top.mul(0.6)), 0);
  const W: any = cut.div(cut.x.add(cut.y).add(cut.z).add(cut.w).add(1e-4)).toVar('groundW');
  const E = D.mul(D).mul(0.45).add(D.mul(0.55)).mul(W);
  let alb: any = vec3(0, 0, 0);
  RAMP.forEach(([a, b], i) => {
    const k = [W.x, W.y, W.z, W.w][i], e = [E.x, E.y, E.z, E.w][i];
    alb = alb.add(vec3(a[0], a[1], a[2]).mul(k)).add(vec3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).mul(e));
  });
  // manchas grandes: capim ainda meio verde em alguns lugares, terra mais escura e úmida em outros
  alb = alb.mul(mix(vec3(1, 1, 1), groundPatch(macro).green, W.y)).mul(groundPatch(macro).tone);
  let rough: any = mix(float(0.95), float(0.78), W.z);
  let bump: any = float(1);
  const relN: any = texture(rel, tile).mul(2).sub(1);
  let slope: any = mix(relN.xy, relN.zw, max(W.z, high)).mul(max(near.mul(0.85).add(0.15), high.mul(1.1)));
  let snow: any = float(0);
  if (o.mountains) {
    // montanha: faixas de rocha, mata na encosta baixa e neve no alto
    if (full) slope = slope.add(texture(rel, p.div(19)).zw.mul(2).sub(1).mul(high.mul(0.45)));
    alb = alb.mul(rockStrata(W.z, macro.r));
    // encosta baixa: mata fechada vista de longe (dá a escala da serra)
    const wood = smoothstep(13, 24, P.y.add(mid.r.sub(0.5).mul(14))).mul(smoothstep(66, 44, P.y.add(macro.g.sub(0.5).mul(46)))).mul(smoothstep(0.42, 0.62, N.y));
    alb = mix(alb, vec3(0.022, 0.036, 0.018).mul(mid.b.mul(1.5).add(0.45)), wood.mul(0.9));
    slope = slope.add(vec2(mid.r.sub(0.5), mid.a.sub(0.5)).mul(wood.mul(1.7)));
    snow = smoothstep(62, 92, P.y.add(macro.a.sub(0.5).mul(34)).add(relN.z.mul(9))).mul(smoothstep(0.5, 0.78, N.y.sub(relN.w.mul(0.12))));
    alb = mix(alb, vec3(0.5, 0.54, 0.6), snow.mul(0.85));
    rough = mix(rough, float(0.6), snow);
  }
  // margem do rio: terra encharcada perto do nível da água
  let wet: any = wetness.mul(float(0.7).add(W.x.mul(0.3))).mul(float(1).sub(snow));
  if (o.waterLevel !== undefined && o.waterLevel > -100) wet = max(wet, smoothstep(o.waterLevel + 1.15, o.waterLevel + 0.15, P.y.add(mid.r.sub(0.5).mul(0.7))));
  wet = clamp(wet, 0, 1);
  // poças: nas baixadas do ruído, só onde é plano; a água alisa o relevo e reflete o céu
  const flat = smoothstep(0.93, 0.985, N.y);
  const pool = smoothstep(0.55, 0.63, mid.r.mul(0.6).add(mid.a.mul(0.3)).add(W.x.mul(0.2)).sub(W.z.mul(0.4)).add(float(1).sub(D.x).mul(0.08)))
    .mul(smoothstep(0.35, 0.8, wetness)).mul(flat);
  alb = alb.mul(mix(float(1), float(0.64), wet)).mul(mix(float(1), float(0.66), pool));
  rough = mix(mix(rough, float(0.36), wet.mul(0.9)), float(0.05), pool);
  bump = mix(float(1), float(0.05), pool);
  // fora da muralha de fogo: cinza e carvão, com uma rede fina de brasas que pulsa na faixa logo depois da borda
  const low = o.mountains ? smoothstep(34, 16, P.y) : float(1), burnt = burntAt(P.xz).mul(low);
  alb = mix(alb, vec3(0.034, 0.031, 0.029).mul(mid.b.mul(0.9).add(0.45)), burnt.mul(0.93));
  // (de longe as fendas são menores que um pixel e cintilavam: viram um brilho médio)
  const crack = mix(smoothstep(0.92, 0.99, float(1).sub((full ? texture(noise, p.div(3.1)) : mid).g.mul(2).sub(1).abs())), float(0.07), smoothstep(14, 42, dist));
  const pulse = sin(time.mul(1.7).add(mid.r.mul(23))).mul(0.3).add(0.7);
  const n = vec3(N.x.add(slope.x.mul(bump)), N.y, N.z.add(slope.y.mul(bump))).normalize();
  return new LiteMaterial({
    color: alb, rough, normal: cameraViewMatrix.mul(vec4(n, 0)).xyz,
    // cavidade do próprio chão: as frestas ficam mais escuras também na sombra
    ao: mix(float(0.62), float(1), max(max(E.x, E.y), max(E.z, E.w)).add(0.25)).min(1),
    emissive: vec3(1.0, 0.3, 0.05).mul(emberBand(P.xz).mul(low)).mul(crack).mul(pulse).mul(2.2),
    spec: true, reflect: true, f0: mix(float(0.035), float(0.09), pool),
  });
}

/** Chão de terra dos mapas planos (liça, treino): lama batida com tufos secos e pedra solta, sorteados pelo ruído. */
let flatGround: LiteMaterial | null = null;
export function flatGroundMaterial(): LiteMaterial {
  if (flatGround) return flatGround;
  const n = texture(tex('noise_rgba'), positionWorld.xz.div(31));
  const grass = smoothstep(0.38, 0.58, n.r.mul(0.7).add(n.a.mul(0.3)));
  return (flatGround = groundMaterial(vec4(float(1).sub(grass.mul(0.7)), grass, smoothstep(0.7, 0.9, n.g).mul(0.3), 0), {}));
}

/**
 * Pedra das montanhas: camadas horizontais (a rocha em estratos, torcidas pelo ruído de macro) e crista mais clara
 * com a altura. Sem isso a encosta era um cinza chapado com a mesma textura esticada de cima para baixo.
 */
function rockStrata(rock: any, macro: any): any {
  const y = positionWorld.y;
  // duas freqüências e fase torcida pelo ruído: faixas largas e irregulares (uma senoide só virava listra de pano)
  const strata = sin(y.mul(0.31).add(macro.mul(9))).mul(0.5).add(sin(y.mul(0.83).sub(macro.mul(5))).mul(0.5)).mul(0.5).add(0.5);
  const ridge = smoothstep(20, 95, y);
  const k = mix(mix(float(0.7), float(1.18), strata), float(1.25), ridge.mul(0.5));
  return mix(float(1), k, clamp(rock, 0, 1).mul(0.9));
}
