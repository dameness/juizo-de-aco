// Terreno do vale no render: malha em blocos (8×8) com LOD por distância e saias contra frestas, geometria criada
// sob demanda ao redor da câmera (e descartada quando fica longe por um tempo). Material com splat (lama, grama morta,
// pedra, cinza) misturado pela altura das texturas, variação de macro escala, molhado e poças com a chuva.
// A triangulação é a mesma do heightfield do Jolt: o chão desenhado é o chão em que os pés pisam (LOD 0).
import * as THREE from 'three/webgpu';
import {
  texture, uniform, vec2, vec3, vec4, float, mix, max, min, smoothstep, positionWorld, normalMap, clamp, dot, pow, time, sin,
} from 'three/tsl';
import type { Heightfield } from '../sim/world/types.ts';
import { cellSize, heightAt } from '../sim/world/terrain.ts';
import { burntAt, emberBand, matSet, tex, wetness } from './materials.ts';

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
  readonly material: THREE.MeshStandardNodeMaterial;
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

  constructor(scene: THREE.Scene, t: Heightfield, opts: { normalMaps: boolean; cheap?: boolean }) {
    this.t = t;
    this.normals = computeNormals(t);
    this.splatTex = new THREE.DataTexture(t.splat ?? new Uint8Array(t.res * t.res * 4).fill(64), t.res, t.res, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.splatTex.minFilter = this.splatTex.magFilter = THREE.LinearFilter;
    this.splatTex.wrapS = this.splatTex.wrapT = THREE.ClampToEdgeWrapping;
    this.splatTex.generateMipmaps = false;
    this.splatTex.needsUpdate = true;
    this.material = opts.cheap ? cheapTerrainMaterial(t, this.splatTex) : terrainMaterial(t, this.splatTex, opts.normalMaps);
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

/**
 * Terreno do preset Mínimo: as quatro cores misturadas direto pelo splat (5 leituras de textura por pixel em vez de ~17),
 * uma mancha grande para quebrar a repetição, molhado só escurecendo; cinza e brasas fora da muralha continuam.
 */
function cheapTerrainMaterial(t: Heightfield, splat: THREE.Texture): THREE.MeshStandardNodeMaterial {
  const m = new THREE.MeshStandardNodeMaterial();
  const sets = [matSet('mud'), matSet('grass_dead'), matSet('rock'), matSet('ash')];
  const scales = [3.2, 2.6, 7, 3.6];
  const p = positionWorld.xz;
  const suv = p.sub(vec2(t.originX, t.originZ)).div(t.size).mul((t.res - 1) / t.res).add(0.5 / t.res);
  const w = texture(splat, suv);
  const sum = w.r.add(w.g).add(w.b).add(w.a).add(1e-4);
  const alb = sets.map((s, i) => texture(s.map, p.div(scales[i])).rgb);
  let albedo: any = alb[0].mul(w.r).add(alb[1].mul(w.g)).add(alb[2].mul(w.b)).add(alb[3].mul(w.a)).div(sum);
  const noise = tex('noise_rgba');
  const macro = texture(noise, p.div(60)).r;
  albedo = albedo.mul(mix(float(0.85), float(1.25), macro)).mul(rockStrata(w.b.div(sum), macro));
  albedo = albedo.mul(mix(float(1), float(0.6), clamp(wetness.mul(0.8), 0, 1)));
  const burnt = burntAt(p);
  albedo = mix(albedo, vec3(0.045, 0.042, 0.04), burnt.mul(0.92));
  m.emissiveNode = vec3(1.0, 0.32, 0.05).mul(emberBand(p)).mul(1.1);
  m.colorNode = albedo;
  m.roughnessNode = mix(float(0.92), float(0.35), clamp(wetness, 0, 1));
  m.metalnessNode = float(0);
  return m;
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
  const k = mix(mix(float(0.78), float(1.14), strata), float(1.25), ridge.mul(0.5));
  return mix(float(1), k, clamp(rock, 0, 1).mul(0.9));
}

/** Material do terreno. Splat em textura (lama, grama morta, pedra, cinza) + altura das texturas para a borda. */
function terrainMaterial(t: Heightfield, splat: THREE.Texture, normals: boolean): THREE.MeshStandardNodeMaterial {
  const m = new THREE.MeshStandardNodeMaterial();
  const sets = [matSet('mud'), matSet('grass_dead'), matSet('rock'), matSet('ash')];
  const scales = [3.2, 2.6, 7, 3.6];
  const p = positionWorld.xz;
  const suv = p.sub(vec2(t.originX, t.originZ)).div(t.size).mul((t.res - 1) / t.res).add(0.5 / t.res);
  const w0 = texture(splat, suv);
  const uvs = scales.map((s) => p.div(s));
  const alb = sets.map((s, i) => texture(s.map, uvs[i]).rgb);
  const orm = sets.map((s, i) => texture(s.orm, uvs[i]));
  // mistura pela altura (o AO da textura faz as vezes de altura): a pedra aparece nas frestas da grama, etc.
  const hb = (i: number, w: any) => w.mul(orm[i].r.mul(0.7).add(0.3));
  const raw = [hb(0, w0.r), hb(1, w0.g), hb(2, w0.b.mul(1.15)), hb(3, w0.a)];
  const top = max(max(raw[0], raw[1]), max(raw[2], raw[3]));
  const sharp = raw.map((r) => max(r.sub(top.mul(0.62)), float(0)));
  const sum = sharp[0].add(sharp[1]).add(sharp[2]).add(sharp[3]).add(1e-4);
  const W = sharp.map((s) => s.div(sum));
  const blend3 = (arr: any[]) => arr[0].mul(W[0]).add(arr[1].mul(W[1])).add(arr[2].mul(W[2])).add(arr[3].mul(W[3]));
  let albedo: any = blend3(alb);
  const ormB: any = blend3(orm);
  // macro: manchas grandes quebram a repetição (umidade, terra mais escura)
  const noise = tex('noise_rgba');
  // Baixo (sem mapa de normal): o ruído vem de 2 leituras em vez de 7 (macro, tom, poças, cinza e brasas tiram canais
  // diferentes das mesmas duas escalas); o terreno é o que mais pixel cobre na tela
  const nA = normals ? null : texture(noise, p.div(90)), nB = normals ? null : texture(noise, p.div(11));
  const macro = nA ? nA.r.mul(0.6).add(nB!.g.mul(0.4)) : texture(noise, p.div(90)).r.mul(0.6).add(texture(noise, p.div(23)).g.mul(0.4));
  const tint = nA ? nA.a : texture(noise, p.div(140)).a;
  albedo = albedo.mul(mix(float(0.85), float(1.3), macro)).mul(mix(vec3(0.95, 0.97, 1.0), vec3(1.04, 1.0, 0.94), tint));
  albedo = albedo.mul(rockStrata(W[2], macro));
  // chuva: tudo molhado escurece e brilha; poças nas manchas baixas de lama
  const puddleN = nB ? nB.r.mul(0.65).add(nB.a.mul(0.35)) : texture(noise, p.div(11)).r.mul(0.65).add(texture(noise, p.div(4.3)).a.mul(0.35));
  const puddle = smoothstep(0.52, 0.6, puddleN.add(W[0].mul(0.22)).sub(W[2].mul(0.5))).mul(smoothstep(0.35, 0.8, wetness));
  const wet = clamp(wetness.mul(float(0.75).add(W[0].mul(0.25))), 0, 1);
  albedo = albedo.mul(mix(float(1), float(0.58), wet)).mul(mix(float(1), float(0.42), puddle));
  // fora da muralha de fogo: cinza e carvão; brasas pulsando na faixa logo depois da borda
  const burnt = burntAt(p);
  const ash = vec3(0.045, 0.042, 0.04).mul((nB ? nB.b : texture(noise, p.div(6)).r).mul(0.8).add(0.5));
  albedo = mix(albedo, ash, burnt.mul(0.92));
  // brasas: rede fina de fendas (cume do ruído de 3 m) que pulsa devagar. As versões antigas eram manchas de ~3 m
  // (Ultra, estouravam em laranja com o bloom) ou sin(tempo + ruído(11 m) * 25) (Baixo): as curvas de nível desse
  // ruído eram círculos concêntricos laranja/marrom por todo o chão perto do fogo. Mesma leitura nos dois presets.
  const en = texture(noise, p.div(3.1)).g;
  const crack = smoothstep(0.92, 0.99, float(1).sub(en.mul(2).sub(1).abs()));
  const pulse = sin(time.mul(1.7).add(en.mul(9))).mul(0.3).add(0.7);
  m.emissiveNode = vec3(1.0, 0.32, 0.05).mul(emberBand(p)).mul(crack).mul(pulse).mul(0.85);
  m.colorNode = albedo;
  m.roughnessNode = min(mix(ormB.g, float(0.18), wet.mul(0.85)), mix(float(1), float(0.03), puddle));
  m.metalnessNode = float(0);
  m.aoNode = ormB.r;
  if (normals) {
    const nrm = sets.map((s, i) => texture(s.normalMap, uvs[i]));
    const nb = blend3(nrm);
    // poça: normal lisa
    m.normalNode = normalMap(vec4(mix(nb.rgb, vec3(0.5, 0.5, 1), puddle), 1), float(1).sub(puddle).mul(0.9));
  }
  void dot; void pow;
  return m;
}
