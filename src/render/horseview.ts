// Cavalos de guerra num mundo de fantasia sombria: pelagens naturais (negro, castanho, alazão, baio, tordilho, branco,
// ruão, pampa malhado; com meias e estrela/listra na cara), arreios escuros (sela, testeira de ferro, manta esfarrapada
// ou couraça no pescoço). Raro: o "pesadelo", negro com máscara de osso, chifre e olhos de brasa.
// Anatomia: barril, peito, cernelha, garupa e nádegas; pescoço arqueado em três partes; cabeça em cunha (ganacha,
// chanfro, focinho); patas com ombro/coxa, joelho/jarrete, boleto e quartela, casco. Andaduras com o padrão real das
// patas (passo em 4 tempos, trote em diagonais, meio-galope em 3, galope em 4), apoio e voo de cada pata, mistura
// suave entre elas; cabeça que acena no passo e acompanha o galope; crina e cauda com atraso de mola.
// Só lê `sim.horses`.
import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Sim } from '../sim/sim.ts';
import type { Horse } from '../sim/horse.ts';
import { HORSE, HORSE_STRIDE, neckPose, newNeckPose } from '../sim/horse.ts';
import { DT } from '../sim/constants.ts';
import { surfaceMaterial } from './materials.ts';
import { attribute, vec3 } from 'three/tsl';
import { bakedSky, rimLight, softScatter } from './light.ts';
import { castsShadow } from './layers.ts';
import { shadowProxy } from './shadowproxy.ts';

const TAU = Math.PI * 2;

interface Coat {
  name: string;
  base: number;
  /** extremidades escuras (canelas, orelhas, focinho): castanho, baio */
  points?: number;
  hair: number;
  /** branco malhado (pampa) */
  pinto?: boolean;
  /** pintas claras (tordilho) */
  dapple?: boolean;
  /** pelos brancos misturados (ruão) */
  roan?: boolean;
  /** meias brancas: bit por pata [DE, DD, TE, TD] */
  socks?: number;
  /** listra branca na cara */
  blaze?: boolean;
  /** o raro: olhos de brasa, máscara de osso e chifre */
  nightmare?: boolean;
}

/** por `look` (0..15, sorteado na sim) */
const COATS: Coat[] = [
  { name: 'negro', base: 0x15110f, hair: 0x0a0807 },
  { name: 'castanho', base: 0x4a2716, points: 0x120c09, hair: 0x0d0907 },
  { name: 'castanho-escuro', base: 0x2c1810, points: 0x0f0a08, hair: 0x0a0706 },
  { name: 'alazão', base: 0x7a3d1c, hair: 0x5e2c14, socks: 0b0010 },
  { name: 'tordilho', base: 0x9a968e, points: 0x4a4644, hair: 0xb8b4ac, dapple: true },
  { name: 'branco', base: 0xc2bcb0, hair: 0xd2ccc0 },
  { name: 'pampa negro', base: 0x16120f, hair: 0x1a1512, pinto: true },
  { name: 'pampa castanho', base: 0x5a3018, hair: 0x2a170c, pinto: true, blaze: true },
  { name: 'baio', base: 0xa07a4a, points: 0x1a120c, hair: 0x140d09 },
  { name: 'ruão', base: 0x4e3a30, points: 0x1c1410, hair: 0x15100d, roan: true },
  { name: 'negro calçado', base: 0x13100e, hair: 0x0a0807, socks: 0b1001, blaze: true },
  { name: 'castanho estrelado', base: 0x55301a, points: 0x140d09, hair: 0x0e0907, blaze: true, socks: 0b0100 },
  { name: 'alazão calçado', base: 0x6a3418, hair: 0x7a4a26, socks: 0b1111, blaze: true },
  { name: 'tordilho escuro', base: 0x5e5c58, points: 0x2a2826, hair: 0x2e2c2a, dapple: true },
  { name: 'pampa baio', base: 0x9a7244, hair: 0x6a4a28, pinto: true, socks: 0b0011 },
  { name: 'pesadelo', base: 0x0d0c0e, hair: 0x060506, nightmare: true },
];
const CLOTHS = [0x141113, 0x2c0a0c, 0x18151a, 0x1a1e14, 0x20160e];

/** [DE, DD, TE, TD] fase de cada pata por andadura; duty = fração da passada com a pata no chão; flex = dobra no voo */
interface GaitDef { off: number[]; duty: number; flex: number; stride: number }
export const WALK: GaitDef = { off: [0.25, 0.75, 0, 0.5], duty: 0.6, flex: 0.7, stride: HORSE_STRIDE[1] };
const TROT: GaitDef = { off: [0, 0.5, 0.5, 0], duty: 0.38, flex: 1.15, stride: HORSE_STRIDE[2] };
/** meio-galope à direita: TE; depois TD e DE juntas; DD (a mão que lidera) por último */
const CANTER: GaitDef = { off: [0.33, 0.6, 0, 0.33], duty: 0.32, flex: 1.25, stride: HORSE_STRIDE[3] };
/** galope (4 tempos): TE, TD, DE, DD, e o voo */
const GALLOP: GaitDef = { off: [0.42, 0.55, 0, 0.12], duty: 0.28, flex: 1.45, stride: HORSE_STRIDE[3] };

const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * Perna no plano do corpo: do quadril ao casco em repouso (R, ângulo a0 a partir da vertical, + = para a frente) e a
 * quartela+casco que gira no boleto (comprimento pl, ângulo beta).
 */
interface Bones { R: number; a0: number; pl: number; beta: number }
const bones = (z: number, y: number, pz: number, py: number): Bones => ({ R: Math.hypot(z, y), a0: Math.atan2(z, -y), pl: Math.hypot(pz, py), beta: Math.atan2(pz, py) });
/** diant.: ombro 0,5 + canela 0,3 + quartela/casco; tras.: coxa 0,5 (jarrete 12 cm atrás) + canela 0,33 + quartela/casco */
export const FRONT = bones(0.065, -0.993, 0.065, 0.193);
const HIND = bones(-0.055, -1.0075, 0.065, 0.1775);

/**
 * Casco plantado em (z, y) relativo ao quadril (y < 0): a pata de apoio vai esticada (joelho e jarrete como em
 * repouso) e gira no quadril até o casco; sobrando perna, o boleto cede (como sob o peso de verdade); faltando, o
 * casco descola um pouco nas pontas da passada (a pinça sai por último).
 */
export function ik(b: Bones, z: number, y: number, pitch: number, out: { hip: number; knee: number; fet: number }) {
  const ang = Math.asin(Math.max(-0.95, Math.min(0.95, z / b.R)));
  const short = Math.max(0, b.R * Math.cos(ang) + y);
  const f = Math.min(0.95, Math.max(0, Math.acos(Math.max(-1, Math.min(1, Math.cos(b.beta) - short / b.pl))) - b.beta));
  // o corpo inclinado (+ = frente desce) gira a pata para trás junto: compensa
  out.hip = -(ang - b.a0 + pitch);
  out.knee = 0;
  out.fet = -f;
}

const _ik0 = { hip: 0, knee: 0, fet: 0 };
/** altura do casco (y < 0) em relação ao quadril para uma pose; os ângulos somam a inclinação do corpo */
function hoofY(front: boolean, a1: number, knee: number, fet: number): number {
  const a2 = a1 + knee, a3 = a2 + fet;
  // y' = y cos θ - z sin θ (rotação em x; + leva o que está abaixo para trás)
  return front
    ? -0.5 * Math.cos(a1) - 0.3 * Math.cos(a2) + (-0.193 * Math.cos(a3) - 0.065 * Math.sin(a3))
    : (-0.5 * Math.cos(a1) + 0.12 * Math.sin(a1)) - 0.33 * Math.cos(a2) + (-0.1775 * Math.cos(a3) - 0.065 * Math.sin(a3));
}
/**
 * Pose de uma pata num instante da passada (0..1), já em rotações: apoio com o casco plantado (IK, o corpo passa por
 * cima) e voo que dobra, recolhe o casco e o lança para a frente, ligando o fim do apoio ao começo do próximo.
 */
export function legPose(p: number, g: GaitDef, front: boolean, H: number, pitch: number, out: { hip: number; knee: number; fet: number }, w: number) {
  const b = front ? FRONT : HIND;
  const D = g.duty * g.stride / 2;
  const y = -(H - 0.02);
  let hip: number, knee: number, fet: number;
  if (p < g.duty) {
    const s = p / g.duty;
    ik(b, D * (1 - 2 * s), y, pitch, _ik0);
    hip = _ik0.hip; knee = _ik0.knee; fet = _ik0.fet;
  } else {
    const s = (p - g.duty) / (1 - g.duty);
    // a pata vai de onde saiu (-D) até onde vai pousar (+D); a perna esticada no ponto do meio toca o chão,
    // e as dobras (joelho/jarrete e boleto) a tiram de lá
    const e = s * s * (3 - 2 * s);
    ik(b, -D + 2 * D * e, y, pitch, _ik0);
    hip = _ik0.hip;
    const k = Math.sin(Math.PI * s);
    const fl = g.flex * k;
    // joelho da frente dobra para trás; jarrete leva a canela para a frente. A dobra conta a partir da inclinação
    // da coxa: com a perna esticada para a frente, dobrar o joelho só endireitaria a canela e o casco afundaria
    // jarrete: dobra moderada (a canela nunca deita); quem recolhe o casco é o boleto
    knee = _ik0.knee + (front ? fl + 2 * Math.max(0, -hip) * k : -Math.min(1.1, (g.flex * 0.75 + 1.6 * Math.max(0, hip)) * Math.sin(Math.PI * Math.min(1, s * 1.3))));
    fet = _ik0.fet + g.flex * (front ? 0.75 : 0.9) * Math.sin(Math.PI * Math.min(1, s * 1.2));
    // garantia: no voo a ponta do casco não passa por dentro do chão (atrás: dobra o boleto primeiro; a canela de
    // trás nunca passa de ~60° para a frente, senão a perna vira um pau deitado)
    for (let i = 0; i < 24 && hoofY(front, hip + pitch, knee, fet) < y + 0.05 * k; i++) {
      if (front) knee += 0.08;
      else if (s > 0.6 && hip + knee > -1.05) knee -= 0.05; // no fim do voo a perna já estica para pousar
      else if (fet < 1.3) fet += 0.08;
      else if (hip + knee > -1.05) knee -= 0.06;
      else break;
    }
  }
  out.hip += hip * w; out.knee += knee * w; out.fet += fet * w;
}

/** hoof: vértices do casco no referencial do boleto (o casco faz parte da malha com skinning; os testes medem o apoio) */
interface Leg { hip: THREE.Group; knee: THREE.Group; fet: THREE.Group; front: boolean; side: number; i: number; hoof: Float32Array }

/** mecha solta da cauda: gira em volta do topo com fase própria */
interface Strand { o: THREE.Group; a: number; ph: number }

/** Esfera fixa para o recorte (no referencial do cavalo): cobre empinar, cair e o pescoço esticado. */
const HORSE_SPHERE = new THREE.Sphere(new THREE.Vector3(0, 1.1, 0), 2.6);

interface Entry {
  h: Horse;
  coat: Coat;
  root: THREE.Group;
  fall: THREE.Group;
  pivot: THREE.Group;
  neck: THREE.Group;
  neck2: THREE.Group;
  head: THREE.Group;
  ears: THREE.Group[];
  mane: THREE.Group[];
  tail: THREE.Group[];
  strands: Strand[];
  /** mechas da cauda visíveis (perto da câmera) */
  fine: boolean;
  legs: Leg[];
  eyes: THREE.MeshBasicNodeMaterial | null;
  cloth: THREE.Mesh | null;
  // estado só do render (molas da cauda e da crina)
  tailA: number; tailV: number; tailS: number; tailSV: number;
  lastT: number;
}

type MatKey = 'coat' | 'hair' | 'iron' | 'steel' | 'leather' | 'bone' | 'eye' | 'hoof';
type Zone = 'body' | 'neck' | 'head' | 'leg' | 'hoof' | 'hair';
interface Part { geo: THREE.BufferGeometry; zone: Zone; leg: number }

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _s = new THREE.Vector3(), _p = new THREE.Vector3();
const _v = new THREE.Vector3(), _n = new THREE.Vector3(), _nm = new THREE.Matrix3(), _c = new THREE.Color(), _c2 = new THREE.Color();

export class HorsesView {
  readonly group = new THREE.Group();
  /** pose do pescoço e da cabeça (neckPose da sim), reaproveitada a cada cavalo */
  private readonly np = newNeckPose();
  /** posição da câmera (para o nível de detalhe) e a distância até onde as mechas finas aparecem (m) */
  cam: THREE.Vector3 | null = null;
  detailDist = 45;
  /**
   * Câmera e distância de desenho: o cavalo a mais de 30 m fora da vista (com 6 m de folga, para a sombra que entra
   * na tela) ou além da distância sai da cena e não é animado nesse quadro (sem as ~50 matrizes de ossos por cavalo
   * nem a conta da passada). Volta já posado no quadro em que reaparece.
   */
  camera: THREE.Camera | null = null;
  drawDist = Infinity;
  private readonly frustum = new THREE.Frustum();
  private readonly pv = new THREE.Matrix4();
  private readonly cullSph = new THREE.Sphere();
  private entries: Entry[] = [];
  private readonly skeletons: THREE.Skeleton[] = [];
  private readonly geos: THREE.BufferGeometry[] = [];
  private readonly mats: THREE.Material[] = [];
  private readonly iron = surfaceMaterial('metal', { scale: 0.6, tint: 0x2b2724 });
  /** aço polido das peças de barda (testeira, crineira), do mesmo tom da armadura do cavaleiro */
  private readonly steel = surfaceMaterial('metal', { scale: 0.6, tint: 0xa9adb3 });
  private readonly bone = surfaceMaterial('plaster', { scale: 0.5, tint: 0x8c8274 });
  private readonly leather = surfaceMaterial('wood', { scale: 0.7, tint: 0x24170f });
  private readonly coatMat: THREE.MeshStandardNodeMaterial;
  private readonly hairMat: THREE.MeshStandardNodeMaterial;
  private readonly eyeMat: THREE.MeshStandardNodeMaterial;
  private readonly clothMats = new Map<number, THREE.Material>();
  // formas-base (clonadas por peça)
  private readonly sph = new THREE.SphereGeometry(1, 14, 10);
  private readonly trunk = trunkGeometry();
  private readonly cyl = new THREE.CylinderGeometry(1, 0.85, 1, 10);
  /** antebraço e perna de cima: músculo que afina até o joelho/jarrete */
  private readonly taper = new THREE.CylinderGeometry(1, 0.5, 1, 12);
  private readonly cone = new THREE.ConeGeometry(1, 1, 8);
  private readonly box = new THREE.BoxGeometry(1, 1, 1);
  private readonly hoof = new THREE.CylinderGeometry(0.78, 1, 1, 12);
  private readonly ring = new THREE.CylinderGeometry(1, 1, 1, 18, 1, true);
  // patas afinando, joelho/jarrete angulosos (seção de 6 lados), canela fina com o tendão atrás, boleto e quartela
  private readonly fUpper = limbGeometry([[0.08, 0.02], [0.05, 0.08], [-0.04, 0.105], [-0.14, 0.1], [-0.26, 0.08], [-0.38, 0.058], [-0.47, 0.045], [-0.53, 0.025]], 0.8, 1.05, 12, (y) => (y > -0.16 ? -0.015 : 0));
  private readonly fKnee = limbGeometry([[0.065, 0.02], [0.045, 0.044], [-0.02, 0.048], [-0.06, 0.04], [-0.085, 0.02]], 0.85, 1, 6, () => 0.004);
  private readonly fCannon = limbGeometry([[-0.02, 0.03], [-0.06, 0.029], [-0.12, 0.025], [-0.22, 0.025], [-0.27, 0.031], [-0.31, 0.039], [-0.34, 0.035], [-0.36, 0.015]], 0.78, 1.22, 10, () => -0.004);
  private readonly hUpper = limbGeometry([[0.1, 0.03], [0.06, 0.1], [-0.04, 0.14], [-0.16, 0.12], [-0.3, 0.085], [-0.42, 0.056], [-0.5, 0.046], [-0.55, 0.025]], 0.55, 1, 12);
  private readonly hHock = limbGeometry([[0.075, 0.02], [0.05, 0.046], [0, 0.052], [-0.05, 0.043], [-0.085, 0.02]], 0.72, 1.15, 6, () => -0.012);
  private readonly hCannon = limbGeometry([[-0.02, 0.032], [-0.06, 0.03], [-0.13, 0.026], [-0.25, 0.026], [-0.3, 0.032], [-0.34, 0.04], [-0.37, 0.036], [-0.39, 0.015]], 0.78, 1.22, 10, () => -0.004);
  private readonly pastern = limbGeometry([[0.02, 0.028], [0, 0.036], [-0.03, 0.03], [-0.08, 0.027], [-0.11, 0.034], [-0.135, 0.015]], 0.85, 1, 10);
  // pescoço: duas peças lisas que se encaixam (curva contínua da cernelha à nuca); a base é larga entre as paletas
  private readonly neckA = tubeUp([[-0.22, 0.03], [-0.17, 0.17], [-0.05, 0.215], [0.08, 0.205], [0.2, 0.18], [0.32, 0.155], [0.42, 0.14], [0.5, 0.1], [0.53, 0.02]], (y) => 0.6 + 0.3 * smooth(0.15, -0.15, y), 1, 16);
  /** cabeça: tubo da nuca ao focinho (perfil ao longo de -Y), afinando; a ganacha funda embaixo, atrás */
  private readonly headTube = limbGeometry([[0.03, 0.03], [0.0, 0.09], [-0.05, 0.122], [-0.12, 0.128], [-0.2, 0.108], [-0.28, 0.09], [-0.36, 0.079], [-0.44, 0.073], [-0.5, 0.075], [-0.545, 0.068], [-0.575, 0.045], [-0.59, 0.006]],
    (y) => 0.74 + 0.08 * smooth(-0.4, -0.52, y), 1, 16, (y) => -0.045 * Math.exp(-(((y + 0.12) / 0.09) ** 2)) - 0.012 * smooth(-0.44, -0.56, y));
  private readonly neckB = tubeUp([[-0.15, 0.03], [-0.11, 0.125], [0, 0.142], [0.12, 0.125], [0.24, 0.106], [0.34, 0.096], [0.42, 0.086], [0.47, 0.05], [0.49, 0.015]], 0.6, 1, 16);
  // cauda: sabugo curto e o volume de crina que alarga até a ponta
  private readonly dock = limbGeometry([[0.04, 0.02], [0, 0.05], [-0.1, 0.042], [-0.2, 0.03], [-0.25, 0.012]], 0.9, 1, 10);
  private readonly tailHair = [0, 1, 2, 3, 4].map((i) => {
    const r0 = 0.026 + i * 0.008, r1 = 0.034 + i * 0.008;
    return limbGeometry(i < 4 ? [[0.03, r0 * 0.4], [0, r0], [-0.1, (r0 + r1) / 2], [-0.19, r1], [-0.22, r1 * 0.5]]
      : [[0.03, r0 * 0.4], [0, r0], [-0.08, r1], [-0.17, r1 * 0.6], [-0.24, 0.01]], 0.85, 1, 10);
  });
  /** testeira: casca afunilada (larga na testa, estreita no focinho) aberta atrás */
  private readonly chanfron = shellGeometry(0.34, [0.098, 0.062], [0.09, 0.078], 1.05);
  /** mecha de crina: lâmina chata que afina até a ponta (ápice em -Y) */
  private readonly lock = (() => { const g = new THREE.ConeGeometry(1, 1, 6); g.rotateZ(Math.PI); return g; })();
  /** manta da sela: casca curva sobre o dorso */
  private readonly pad = new THREE.CylinderGeometry(1, 1, 1, 20, 1, true, -1.15, 2.3);

  constructor(scene: THREE.Scene) {
    scene.add(this.group);
    this.coatMat = this.mat(new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.52, metalness: 0.04 }));
    this.hairMat = this.mat(new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.88, metalness: 0, side: THREE.DoubleSide }));
    // pelo contra a luz: a borda do cavalo acende, a crina deixa passar um pouco
    const vcol = attribute('color', 'vec3') as any;
    for (const [m, k, soft] of [[this.coatMat, 1.1, 0.35], [this.hairMat, 1.5, 0.8]] as const) {
      m.aoNode = bakedSky;
      (m as any).emissiveNode = rimLight(k).add(softScatter(vcol.mul(vec3(1.0, 0.72, 0.5)).mul(soft)));
    }
    this.eyeMat = this.mat(new THREE.MeshStandardNodeMaterial({ color: 0x050403, roughness: 0.12, metalness: 0.1 }));
    for (const g of [this.sph, this.cyl, this.taper, this.cone, this.box, this.hoof, this.ring, this.fUpper, this.fKnee, this.fCannon, this.hUpper, this.hHock,
      this.hCannon, this.pastern, this.neckA, this.neckB, this.headTube, this.dock, ...this.tailHair, this.pad, this.chanfron, this.lock]) this.geos.push(g);
  }

  private mat<T extends THREE.Material>(m: T): T { this.mats.push(m); return m; }
  /** O cavalo inteiro numa malha só para o mapa de sombra. */
  private proxy(geos: THREE.BufferGeometry[], skeleton: THREE.Skeleton) { const p = shadowProxy(geos, skeleton, HORSE_SPHERE); this.geos.push(p.geometry); return p; }

  private clothMat(color: number) {
    let m = this.clothMats.get(color);
    if (!m) { m = this.mat(new THREE.MeshStandardNodeMaterial({ color, roughness: 0.95, metalness: 0, side: THREE.DoubleSide })); this.clothMats.set(color, m); }
    return m;
  }

  /**
   * Manta esfarrapada: casca que segue a curva do tronco (por cima do dorso até a parte mais larga do barril) e dali
   * cai reta, com a barra cortada em tiras de comprimentos diferentes. Coordenadas do corpo (vai no grupo `body`).
   */
  private clothGeometry(seed: number): THREE.BufferGeometry {
    let s = seed * 9301 + 49297;
    const rnd = () => { s = (s * 9301 + 49297) % 233280; return s / 233280; };
    const NZ = 18, NA = 8, ND = 4, z0 = -0.56, z1 = 0.3;
    const cols = 2 * (NA + ND) + 1;
    const cut: number[] = [];
    for (let i = 0; i <= NZ; i++) cut.push(rnd() * 0.16 + (i % 3 === 0 ? 0.08 : 0));
    const pos: number[] = [], idx: number[] = [];
    for (let i = 0; i <= NZ; i++) {
      const u = i / NZ, z = z0 + u * (z1 - z0);
      const top = curve(TOP, z), bot = curve(BOT, z), w = curve(WID, z);
      const yc = (top + bot) / 2, hh = (top - bot) / 2;
      // pontas da frente e de trás um pouco mais curtas (a manta arredonda nos cantos)
      const end = Math.sin(Math.PI * Math.min(1, Math.max(0, u)));
      const drop = 0.12 + 0.16 * Math.sqrt(end) + cut[i];
      for (let k = 0; k < cols; k++) {
        const side = k < NA + ND ? -1 : 1;
        const m = side < 0 ? NA + ND - k : k - (NA + ND); // 0 no dorso, cresce para o lado
        let x: number, y: number;
        if (m <= NA) {
          const a = Math.PI / 2 - (m / NA) * (Math.PI / 2);
          const c = Math.cos(a), sn = Math.sin(a);
          const ex = Math.pow(c, 0.88), ey = Math.pow(sn, 0.9);
          const taper = 1 - 0.28 * sn * sn;
          x = side * (ex * w * taper + 0.014 + 0.01 * c);
          y = yc + ey * hh + 0.014 * sn;
        } else {
          const d = (m - NA) / ND;
          x = side * (w + 0.024 + 0.02 * d);
          y = yc - d * drop;
        }
        pos.push(x, y, z);
      }
    }
    for (let i = 0; i < NZ; i++) for (let k = 0; k < cols - 1; k++) {
      const a = i * cols + k, b = a + cols;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    this.geos.push(g);
    return g;
  }

  /** Cor da pelagem num ponto (coordenadas do cavalo em repouso), com marcas brancas, extremidades e malhas. */
  private coatColor(c: Coat, seed: number, zone: Zone, leg: number, p: THREE.Vector3, n: THREE.Vector3, hp: THREE.Vector3, out: THREE.Color) {
    out.setHex(c.base);
    if (zone === 'hair') { out.setHex(c.hair); out.multiplyScalar(0.85 + 0.3 * frac(Math.sin(p.x * 91 + p.y * 37 + p.z * 53) * 4375.5)); return; }
    if (zone === 'hoof') { out.setHex(c.socks && c.socks & (1 << leg) ? 0x6e6250 : 0x1e1a17); return; }
    // sombra natural: barriga e por dentro das patas um pouco mais claras no castanho/alazão, dorso mais escuro
    if (zone === 'body' || zone === 'neck') {
      const under = smooth(0.95, 0.7, p.y) * (n.y < 0 ? 1 : 0.4);
      out.lerp(_c2.setHex(0xffffff), under * 0.06);
      out.multiplyScalar(1 - smooth(1.05, 1.3, p.y) * 0.1);
    }
    if (c.dapple && (zone === 'body' || zone === 'neck')) {
      // pintas claras numa rede escura
      const d = Math.sin(p.x * 21 + seed) * Math.sin(p.y * 19) * Math.sin(p.z * 17 + seed * 0.7);
      out.multiplyScalar(d > 0.25 ? 1.18 : 0.88);
    }
    if (c.roan) out.lerp(_c2.setHex(0xc8c0b4), frac(Math.sin(p.x * 173 + p.y * 311 + p.z * 97) * 9157.3) < 0.4 && zone !== 'head' ? 0.45 : 0);
    // extremidades escuras: canelas, ponta das orelhas, focinho
    if (c.points !== undefined) {
      let k = 0;
      if (zone === 'leg') k = smooth(0.62, 0.42, p.y);
      else if (zone === 'head') k = Math.max(smooth(0.06, 0.13, hp.y) * 0.9, smooth(-0.28, -0.36, hp.y) * 0.6);
      out.lerp(_c2.setHex(c.points), k);
    }
    if (c.pinto && zone !== 'head') {
      // malhas brancas grandes e irregulares (pampa), mais no lombo e nas patas de baixo
      const m = Math.sin(p.x * 3.1 + seed) * 0.6 + Math.sin(p.z * 4.3 - seed * 1.7) * 0.8 + Math.sin(p.y * 5.2 + p.z * 2.1 + seed * 0.3) * 0.7
        + (zone === 'leg' ? 0.5 - p.y : 0);
      out.lerp(_c2.setHex(0xe8e2d6), smooth(0.35, 0.55, m));
    }
    if (zone === 'leg' && c.socks && c.socks & (1 << leg)) out.lerp(_c2.setHex(0xe8e2d6), smooth(0.34, 0.26, p.y));
    if (zone === 'head' && c.blaze) {
      // listra: faixa estreita na frente da cara, da testa ao focinho
      const front = hp.z > -0.02 && n.dot(_v.set(0, 0.62, 0.78)) > 0.35;
      if (front && Math.abs(hp.x) < 0.032 + Math.max(0, -hp.y - 0.25) * 0.15) out.setHex(0xe6e0d4);
    }
    if (zone === 'head' && !c.nightmare) {
      // focinho mais escuro e macio
      out.multiplyScalar(1 - smooth(-0.3, -0.38, hp.y) * 0.35);
    }
  }

  private build(h: Horse): Entry {
    const coat = COATS[h.look % COATS.length];
    const trap = coat.nightmare ? 1 : h.look % 3; // 0 só sela; 1 manta esfarrapada; 2 couraça no pescoço e peitoral
    const parts = new Map<THREE.Object3D, Map<MatKey, Part[]>>();
    const add = (g: THREE.Object3D, base: THREE.BufferGeometry, key: MatKey, zone: Zone, x: number, y: number, z: number, sx: number, sy: number, sz: number, rx = 0, ry = 0, rz = 0, leg = -1) => {
      const geo = base.clone();
      _e.set(rx, ry, rz);
      geo.applyMatrix4(_m.compose(_p.set(x, y, z), _q.setFromEuler(_e), _s.set(sx, sy, sz)));
      let byMat = parts.get(g);
      if (!byMat) { byMat = new Map(); parts.set(g, byMat); }
      let list = byMat.get(key);
      if (!list) { list = []; byMat.set(key, list); }
      list.push({ geo, zone, leg });
      if (key === 'hoof') lastHoof = (geo.getAttribute('position').array as Float32Array).slice();
    };
    let lastHoof = new Float32Array(0);
    const grp = (parent: THREE.Object3D, x: number, y: number, z: number) => { const g = new THREE.Group(); g.position.set(x, y, z); parent.add(g); return g; };
    const { sph, cyl, taper, cone, box, hoof, ring } = this;

    const root = new THREE.Group();
    const fall = grp(root, 0, 0, 0);
    // o corpo gira (empinar, galope, freada) em volta do quadril de trás
    const hipZ = -0.55, hipY = 0.9;
    const pivot = grp(fall, 0, hipY, hipZ);
    const body = grp(pivot, 0, -hipY, -hipZ);

    // ── tronco numa peça só, pelo perfil de um cavalo de guerra: nádegas, garupa, lombo, sela, cernelha e peito
    add(body, this.trunk, 'coat', 'body', 0, 0, 0, 1, 1, 1);
    for (const s of [-1, 1]) {
      // paleta (escápula) e músculo da coxa marcando o contorno
      add(body, sph, 'coat', 'body', s * 0.14, 1.06, 0.42, 0.065, 0.2, 0.13, -0.35);
      // musculatura que cobre o encaixe das patas no tronco (ombro/tríceps, peitoral, coxa e glúteo):
      // a junta fica dentro de um volume contínuo e some a emenda de boneco
      add(body, sph, 'coat', 'body', s * 0.15, 0.88, 0.45, 0.075, 0.17, 0.13, -0.15);
      add(body, sph, 'coat', 'body', s * 0.075, 0.87, 0.6, 0.085, 0.15, 0.1, 0.2);
      add(body, sph, 'coat', 'body', s * 0.145, 0.93, -0.6, 0.08, 0.21, 0.19, 0.25);
      add(body, sph, 'coat', 'body', s * 0.1, 0.98, -0.8, 0.075, 0.2, 0.1, -0.25);
    }
    // raiz do pescoço: preenche a frente da cernelha quando o pescoço sobe e desce
    add(body, sph, 'coat', 'body', 0, 1.1, 0.6, 0.16, 0.2, 0.2, 0.3);
    // ── sela baixa curvada sobre o dorso (manta, assento, arção e patilha baixos), cilha fina, loros e estribos
    const SZ = HORSE.saddleZ;
    add(body, this.pad, 'leather', 'body', 0, 0.955, SZ, 0.245, 0.5, 0.29, -Math.PI / 2);
    add(body, sph, 'leather', 'body', 0, 1.262, SZ, 0.2, 0.04, 0.26);
    add(body, sph, 'leather', 'body', 0, 1.3, SZ + 0.22, 0.11, 0.055, 0.05, 0.3);
    add(body, sph, 'leather', 'body', 0, 1.32, SZ - 0.24, 0.15, 0.07, 0.045, -0.35);
    add(body, ring, 'leather', 'body', 0, 0.955, 0.2, 0.264, 0.035, 0.358, Math.PI / 2);
    for (const s of [-1, 1]) {
      // loro abre para fora: o estribo fica sob a ponta do pé do cavaleiro, do lado de fora da barriga
      add(body, box, 'leather', 'body', s * 0.345, 0.88, 0.06, 0.012, 0.66, 0.028, 0, 0, s * 0.29);
      add(body, ring, 'iron', 'body', s * 0.44, 0.503, 0.07, 0.055, 0.012, 0.065, Math.PI / 2);
      add(body, box, 'iron', 'body', s * 0.44, 0.44, 0.07, 0.11, 0.01, 0.045);
    }
    let cloth: THREE.Mesh | null = null;
    if (trap === 1) {
      cloth = new THREE.Mesh(this.clothGeometry(h.id + 1), this.clothMat(CLOTHS[h.look % CLOTHS.length]));
      castsShadow(cloth);
      body.add(cloth);
    }
    if (trap === 2 || coat.nightmare) {
      // peitoral: correia larga de couro em volta do peito até a sela, com um medalhão de ferro na frente
      // (uma placa escura de lado lia como um buraco no cavalo)
      add(body, ring, 'leather', 'body', 0, 0.97, 0.42, 0.262, 0.06, 0.37, 0.22);
      add(body, sph, 'steel', 'body', 0, 0.9, 0.785, 0.055, 0.055, 0.022, 0.2);
    }
    // cauda: sabugo e cinco trechos de crina em mola, cada um mais largo, que caem e balançam
    const tail: THREE.Group[] = [];
    const strands: Strand[] = [];
    let tp: THREE.Object3D = grp(body, 0, 1.13, -0.93);
    for (let i = 0; i < 5; i++) {
      const g = grp(tp, 0, 0, 0);
      if (i === 1) g.position.set(0, -0.2, 0); else if (i > 1) g.position.set(0, -0.13, 0);
      tail.push(g);
      if (i === 0) add(g, this.dock, 'coat', 'body', 0, 0, 0, 1, 1, 1);
      add(g, this.tailHair[i], 'hair', 'hair', 0, i === 0 ? -0.06 : 0, -0.01, 1, 1, 1);
      for (let j = 0; j < 4; j++) {
        const a = (j / 4) * TAU + i * 0.8;
        const sp = 0.022 + i * 0.008;
        add(g, box, 'hair', 'hair', Math.cos(a) * sp, -0.11, Math.sin(a) * sp, 0.01, 0.18 + ((j + i) % 3) * 0.04, 0.01, Math.sin(a) * 0.1, a, Math.cos(a) * 0.1);
      }
      if (i >= 3) {
        // mechas soltas na ponta: cada uma com o seu atraso, abrindo em leque e mais longas na última
        for (let j = 0; j < 6; j++) {
          const a = (j / 6) * TAU + i * 1.3;
          const sp = 0.03 + i * 0.01;
          const len = (i === 4 ? 0.3 : 0.22) + ((j * 7 + i) % 4) * 0.035;
          const st = grp(g, Math.cos(a) * sp, -0.05, Math.sin(a) * sp);
          add(st, box, 'hair', 'hair', 0, -len / 2, 0, 0.012, len, 0.006, 0, a, 0);
          strands.push({ o: st, a, ph: j * 1.7 + i * 0.9 });
        }
      }
      tp = g;
    }

    // ── pescoço arqueado (base e alto) e cabeça
    const neck = grp(body, 0, 1.1, 0.6);
    add(neck, this.neckA, 'coat', 'neck', 0, 0, 0, 1, 1, 1, 0.464);
    const neck2 = grp(neck, 0, 0.32, 0.16);
    add(neck2, this.neckB, 'coat', 'neck', 0, 0, 0, 1, 1, 1, 0.695);
    if (trap === 2) {
      // crineira: lâminas de ferro curvas sobre a crista, seguindo o pescoço
      for (const [g, th, sa, r] of [[neck, 0.464, 0.1, 0.2], [neck, 0.464, 0.3, 0.16], [neck2, 0.695, 0.08, 0.13], [neck2, 0.695, 0.25, 0.104]] as const) {
        add(g, this.pad, 'steel', 'neck', 0, sa * Math.cos(th), sa * Math.sin(th), r * 0.62 + 0.014, 0.16, r + 0.014, th, Math.PI);
      }
    }
    const mane: THREE.Group[] = [];
    for (let i = 0; i < 3; i++) {
      // crina caída para o lado esquerdo do cavaleiro (direita do cavalo), em três trechos que tremulam
      // na crista: a linha de cima do pescoço
      const g = grp(i < 1 ? neck : neck2, 0, i === 0 ? 0.3 : i === 1 ? 0.12 : 0.25, i === 0 ? -0.03 : i === 1 ? -0.07 : 0.08);
      mane.push(g);
      add(g, box, 'hair', 'hair', 0, 0, 0, 0.035, 0.045, 0.26, i === 0 ? 0.464 - Math.PI / 2 : 0.695 - Math.PI / 2);
      // mechas em lâmina que afinam, desencontradas no comprimento: a ponta da crina fica irregular, não em degraus
      for (let j = 0; j < 9; j++) {
        const len = 0.2 + ((i * 3 + j * 5) % 7) * 0.022;
        add(g, this.lock, 'hair', 'hair', -0.05 - (j % 2) * 0.012, 0.01 + j * 0.022 - len * 0.42, j * 0.015, 0.034, len, 0.012, 0, 0, -0.32 - (j % 3) * 0.06);
      }
    }
    const head = grp(neck2, 0, 0.36, 0.3);
    // proporção de cavalo de guerra: a cabeça é ~1/3 do comprimento do tronco, mais longa que larga
    head.scale.set(1.1, 1.2, 1.2);
    // cabeça em cunha apontando para a frente e para baixo
    // longa, afinando da ganacha ao focinho (eixo ~52° abaixo da horizontal)
    add(head, this.headTube, 'coat', 'head', 0, 0, 0.02, 1, 1, 1, -0.67);
    add(head, sph, 'coat', 'head', 0, 0.01, 0.0, 0.085, 0.09, 0.1); // nuca
    add(head, sph, 'coat', 'head', 0, -0.475, 0.305, 0.045, 0.03, 0.06, 0.9); // beiço de baixo
    for (const s of [-1, 1]) {
      // ganacha: o disco redondo da bochecha, bem marcado atrás e embaixo
      add(head, sph, 'coat', 'head', s * 0.05, -0.11, -0.015, 0.032, 0.088, 0.095, 0.35);
      add(head, sph, 'eye', 'head', s * 0.04, -0.432, 0.37, 0.016, 0.024, 0.018, 0.9); // narinas
      if (!coat.nightmare) add(head, sph, 'eye', 'head', s * 0.088, -0.035, 0.1, 0.021, 0.024, 0.024);
    }
    // topete: três mechas que caem da nuca pela testa
    for (const [x, l, rz] of [[0, 0.17, 0], [0.025, 0.13, 0.25], [-0.025, 0.14, -0.25]] as const) {
      add(head, this.lock, 'hair', 'hair', x, 0.02 - 0.784 * l * 0.5, 0.1 + 0.62 * l * 0.5, 0.026, l, 0.01, Math.PI - 0.67, 0, rz);
    }
    const ears: THREE.Group[] = [];
    for (const s of [-1, 1]) {
      const e = grp(head, s * 0.05, 0.08, -0.03);
      ears.push(e);
      add(e, cone, 'coat', 'head', 0, 0.09, 0, 0.042, 0.19, 0.03, -0.1, 0, -s * 0.16);
    }
    // cabeçada e embocadura de couro escuro
    add(head, ring, 'leather', 'head', 0, -0.31, 0.27, 0.072, 0.035, 0.088, 0.9 - Math.PI / 2);
    for (const s of [-1, 1]) {
      add(head, box, 'leather', 'head', s * 0.096, -0.15, 0.1, 0.012, 0.36, 0.022, -0.5);
      add(head, sph, 'steel', 'head', s * 0.064, -0.43, 0.27, 0.018, 0.018, 0.018);
    }
    if (coat.nightmare) {
      // máscara de osso, chifre de ferro e órbitas com brasa
      add(head, sph, 'bone', 'head', 0, -0.12, 0.22, 0.1, 0.07, 0.24, 0.9);
      add(head, cone, 'iron', 'head', 0, 0.12, 0.12, 0.035, 0.26, 0.035, 0.5);
      for (const s of [-1, 1]) add(head, sph, 'hair', 'hair', s * 0.1, -0.01, 0.07, 0.036, 0.036, 0.036);
    } else {
      // testeira de ferro (chanfrão): casca curva que veste a testa e o chanfro e afina até o focinho, com a crista
      // no meio e a borda dobrada; segue o eixo da cabeça (o mesmo giro do tubo)
      add(head, this.chanfron, 'steel', 'head', 0, -0.2116, 0.1877, 1, 1, 1, -0.67);
      add(head, box, 'steel', 'head', 0, -0.1545, 0.2598, 0.014, 0.3, 0.014, -0.67);
    }

    // ── patas: ombro/coxa → joelho/jarrete → boleto → quartela e casco
    const legs: Leg[] = [];
    const LEGS: [boolean, number, number][] = [[true, 1, 0.5], [true, -1, 0.5], [false, 1, -0.62], [false, -1, -0.62]];
    LEGS.forEach(([front, side, z], i) => {
      const hip = grp(body, side * (front ? 0.16 : 0.15), 1.02, z);
      let knee: THREE.Group, fet: THREE.Group;
      if (front) {
        add(hip, this.fUpper, 'coat', 'leg', 0, 0, 0.01, 1, 1, 1, 0, 0, 0, i);
        knee = grp(hip, 0, -0.5, 0);
        add(knee, this.fKnee, 'coat', 'leg', 0, 0, 0, 1, 1, 1, 0, 0, 0, i);
        add(knee, this.fCannon, 'coat', 'leg', 0, 0, 0, 1, 1, 1, 0, 0, 0, i);
        fet = grp(knee, 0, -0.3, 0);
      } else {
        // a perna de cima vai do quadril ao jarrete (12 cm atrás)
        add(hip, this.hUpper, 'coat', 'leg', 0, 0, 0, 1, 1, 1, 0.235, 0, 0, i);
        knee = grp(hip, 0, -0.5, -0.12);
        add(knee, this.hHock, 'coat', 'leg', 0, 0, 0, 1, 1, 1, 0, 0, 0, i);
        // ponta do jarrete
        add(knee, cone, 'coat', 'leg', 0, 0.045, -0.06, 0.022, 0.07, 0.026, -0.45, 0, 0, i);
        add(knee, this.hCannon, 'coat', 'leg', 0, 0, 0, 1, 1, 1, 0, 0, 0, i);
        fet = grp(knee, 0, -0.33, 0);
      }
      // pelos do boleto (cabeludo, de cavalo de guerra)
      add(fet, box, 'hair', 'hair', 0, -0.04, -0.045, 0.05, 0.09, 0.025, -0.3);
      // quartela inclinada para a frente e o casco com a sola no chão
      add(fet, this.pastern, 'coat', 'leg', 0, 0, 0, 1, 1, 1, -0.5, 0, 0, i);
      add(fet, hoof, 'hoof', 'hoof', 0, front ? -0.15 : -0.135, 0.065, 0.056, 0.085, 0.062, 0, 0, 0, i);
      legs.push({ hip, knee, fet, front, side, i, hoof: lastHoof });
    });

    // ── junta as peças por grupo e material; a pelagem é pintada por vértice
    root.updateMatrixWorld(true);
    const seed = h.id * 1.37 + h.look * 0.71;
    const eyes = coat.nightmare ? this.mat(new THREE.MeshBasicNodeMaterial({ color: new THREE.Color(0.9, 0.12, 0.04) })) : null;
    if (eyes) for (const s of [-1, 1]) {
      const m = new THREE.Mesh(this.sph, eyes);
      m.position.set(s * 0.11, -0.01, 0.08); m.scale.setScalar(0.022);
      head.add(m);
    }
    const headInv = new THREE.Matrix4().copy(head.matrixWorld).invert();
    // Cada grupo animado (tronco, pescoço, cabeça, trechos da cauda e da crina, ossos das patas) vira um osso, e todas
    // as peças de um material viram uma malha com skinning rígido: ~7 draw calls por cavalo em vez de ~50 (uma por
    // grupo e material), também no mapa de sombra. O visual e a animação (rotações dos grupos) são os mesmos.
    const bones = [...parts.keys()];
    const boneOf = new Map(bones.map((g, i) => [g, i]));
    const byKey = new Map<MatKey, { geo: THREE.BufferGeometry; bone: number }[]>();
    for (const [g, byMat] of parts) {
      _nm.getNormalMatrix(g.matrixWorld);
      for (const [key, list] of byMat) {
        if (key === 'coat' || key === 'hair' || key === 'hoof') {
          for (const pt of list) {
            const pos = pt.geo.getAttribute('position'), nor = pt.geo.getAttribute('normal');
            const col = new Float32Array(pos.count * 3);
            for (let i = 0; i < pos.count; i++) {
              _v.fromBufferAttribute(pos, i).applyMatrix4(g.matrixWorld);
              _n.fromBufferAttribute(nor, i).applyMatrix3(_nm).normalize();
              const hp = _p.copy(_v).applyMatrix4(headInv);
              this.coatColor(coat, seed, pt.zone, pt.leg, _v, _n, hp, _c);
              col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b;
            }
            pt.geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
          }
        }
        // casco e pelagem dividem o material (e a malha)
        const mk: MatKey = key === 'hoof' ? 'coat' : key;
        let out = byKey.get(mk);
        if (!out) { out = []; byKey.set(mk, out); }
        for (const pt of list) {
          // para o referencial do cavalo (a raiz está na origem durante a montagem)
          pt.geo.applyMatrix4(g.matrixWorld);
          out.push({ geo: pt.geo, bone: boneOf.get(g)! });
        }
      }
    }
    const skeleton = new THREE.Skeleton(bones as unknown as THREE.Bone[]); // calcula as inversas na pose de montagem
    const solid: THREE.BufferGeometry[] = [];
    for (const [key, list] of byKey) {
      for (const { geo, bone } of list) {
        const n = geo.getAttribute('position').count;
        geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(n * 4).map((_, i) => (i % 4 === 0 ? bone : 0)), 4));
        geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Float32Array(n * 4).map((_, i) => (i % 4 === 0 ? 1 : 0)), 4));
      }
      const merged = mergeGeometries(list.map((p) => p.geo), false);
      for (const p of list) p.geo.dispose();
      if (!merged) continue;
      this.geos.push(merged);
      const mat = key === 'coat' ? this.coatMat : key === 'hair' ? this.hairMat : key === 'iron' ? this.iron : key === 'steel' ? this.steel : key === 'leather' ? this.leather : key === 'bone' ? this.bone : this.eyeMat;
      const mesh = new THREE.SkinnedMesh(merged, mat);
      mesh.bind(skeleton, new THREE.Matrix4());
      mesh.boundingSphere = HORSE_SPHERE;
      mesh.receiveShadow = true;
      root.add(mesh);
      if (key !== 'eye') solid.push(merged);
    }
    root.add(this.proxy(solid, skeleton));
    this.skeletons.push(skeleton);

    this.group.add(root);
    return { h, coat, root, fall, pivot, neck, neck2, head, ears, mane, tail, strands, fine: true, legs, eyes, cloth, tailA: 0.2, tailV: 0, tailS: 0, tailSV: 0, lastT: -1 };
  }

  /** Cavalos fora da cena agora (longe ou fora da vista): o pré-aquecimento dos shaders desenha eles também. */
  hiddenRoots(): THREE.Object3D[] { return this.entries.filter((e) => !e.root.parent).map((e) => e.root); }

  /** Por quadro: posição e pose de cada cavalo (alpha interpola entre os dois últimos passos da sim). */
  sync(sim: Sim, alpha: number, t: number) {
    while (this.entries.length < sim.horses.length) this.entries.push(this.build(sim.horses[this.entries.length]));
    const pose = { hip: 0, knee: 0, fet: 0 };
    const viewCam = this.camera;
    if (viewCam) {
      viewCam.updateMatrixWorld();
      this.pv.multiplyMatrices(viewCam.projectionMatrix, viewCam.matrixWorldInverse);
      this.frustum.setFromProjectionMatrix(this.pv);
    }
    for (const e of this.entries) {
      const h = e.h;
      const dt = e.lastT < 0 ? 1 / 60 : Math.min(0.1, Math.max(0, t - e.lastT));
      e.lastT = t;
      const lp = (a: number, b: number) => a + (b - a) * alpha;
      e.root.position.set(lp(h.prevPos.x, h.pos.x), lp(h.prevPos.y, h.pos.y), lp(h.prevPos.z, h.pos.z));
      if (viewCam) {
        this.cullSph.center.set(e.root.position.x, e.root.position.y + 1.2, e.root.position.z);
        this.cullSph.radius = 3 + 6;
        // a câmera ainda é a do quadro anterior: perto (30 m) sempre anima, senão um giro rápido mostraria o cavalo
        // um quadro atrasado
        const d2 = viewCam.position.distanceToSquared(e.root.position);
        const shown = d2 < this.drawDist * this.drawDist && (d2 < 30 * 30 || this.frustum.intersectsSphere(this.cullSph));
        if (!shown) { if (e.root.parent) e.root.removeFromParent(); continue; }
        if (!e.root.parent) this.group.add(e.root);
      }
      let dy = h.yaw - h.prevYaw;
      if (dy > Math.PI) dy -= TAU; else if (dy < -Math.PI) dy += TAU;
      e.root.rotation.y = h.prevYaw + dy * alpha;
      const rear = lp(h.prevRear, h.rear), lean = lp(h.prevLean, h.lean), fallT = lp(h.prevFallT, h.fallT);
      const sp = Math.abs(h.speed);
      // fase da passada entre os dois últimos passos da sim (como a posição): sem isso, a 40–50 fps as patas, o balanço
      // e o sobe-e-desce andavam aos saltos de 1 ou 2 passos por quadro enquanto o corpo deslizava liso
      const gph = h.gait > 0 && !h.dead ? h.gaitPhase - (1 - alpha) * (sp / HORSE_STRIDE[h.gait]) * TAU * DT : h.gaitPhase;
      const ph = gph / TAU;
      const moving = h.gait > 0 && !h.dead;
      // mistura das andaduras pela velocidade (sem saltos na troca)
      const wWalk = moving ? 1 - smooth(2.6, 3.4, sp) : 0;
      const wTrot = moving ? smooth(2.6, 3.4, sp) * (1 - smooth(5.8, 6.6, sp)) : 0;
      const wCanter = moving ? smooth(5.8, 6.6, sp) * (1 - smooth(7.6, 8.6, sp)) : 0;
      const wGallop = moving ? smooth(7.6, 8.6, sp) : 0;
      const ampK = moving ? smooth(0.05, 0.9, sp) : 0;
      const gal = wCanter + wGallop;
      // corpo: inclinação da sim (balanço do galope + arranque/freada) e o sobe-e-desce da passada
      e.pivot.rotation.x = -rear * 0.85 + h.pitch(gph);
      const crouch = h.crouch();
      e.pivot.position.y = 0.9 + h.bob(gph) - crouch;
      e.fall.rotation.z = lean;
      if (fallT > 0) {
        const s = h.fallSide, th = fallT * Math.PI * 0.47;
        e.fall.position.set(s * 0.45 * (1 - Math.cos(th)) + s * Math.sin(th) * 0.1, -Math.sin(th) * 0.28, 0);
        e.fall.rotation.z = -s * th;
      } else e.fall.position.set(0, 0, 0);

      // pescoço e cabeça: aceno no passo (duas vezes por passada), firme no trote, vai e vem no galope; estica com a
      // velocidade, levanta na freada, baixa para pastar parado, joga para trás empinando; vira para dentro da curva
      // (a conta é a da sim, neckPose, com o relógio da sim: as peças sólidas do cavalo seguem a mesma pose)
      const hurt = Math.max(0, 1 - (h.time - h.hurtT) * 3);
      const nod = wWalk * Math.sin(ph * TAU * 2 + 0.6) * 0.07 * ampK + wTrot * Math.sin(ph * TAU * 2) * 0.02
        + gal * Math.sin(ph * TAU - 0.4) * 0.14;
      const surge = lp(h.prevSurge, h.surge);
      const np = neckPose(h, sp, ph, rear, surge, fallT, h.time - (1 - alpha) * DT, this.np);
      e.neck.rotation.x = np.neckX;
      e.neck2.rotation.x = np.neck2X;
      e.head.rotation.x = np.headX;
      e.neck.rotation.y = np.neckY;
      e.head.rotation.y = np.headY;
      e.head.rotation.z = np.headZ;
      // orelhas: viram de vez em quando; deitadas no galope, com dor e empinado
      for (let i = 0; i < 2; i++) {
        const tw = Math.max(0, Math.sin(t * 0.9 + h.id * 3.1 + i * 2.2) - 0.7) * 2.5;
        const back = Math.min(1, gal * 0.6 + hurt + rear);
        e.ears[i].rotation.x = -back * 0.9 + tw * 0.4;
        e.ears[i].rotation.y = (i ? -1 : 1) * tw * 0.6;
      }
      // crina: tremula com a velocidade e com o balanço do pescoço
      for (let i = 0; i < e.mane.length; i++) {
        const f = Math.sin(t * (6 + sp * 1.2) + i * 1.7) * Math.min(1, sp / 6) * 0.3 + Math.sin(t * 1.3 + i) * 0.05;
        e.mane[i].rotation.z = f - nod * 0.8;
        e.mane[i].rotation.x = Math.min(0.5, sp * 0.05);
      }
      // cauda: o sabugo levanta um pouco com a velocidade (mola), balança com a passada e espanta mosca parado
      const want = 0.18 + Math.min(1, sp / 9) * 0.35 + gal * 0.2 + rear * 0.5 - h.pitch(gph) * 2 + (h.dead ? -0.2 : 0);
      e.tailV += ((want - e.tailA) * 60 - e.tailV * 9) * dt;
      e.tailA += e.tailV * dt;
      const swish = !moving ? Math.max(0, Math.sin(t * 0.6 + h.id * 1.1) - 0.5) * Math.sin(t * 7) * 0.9 : Math.sin(ph * TAU) * 0.15 * ampK;
      e.tailSV += (((swish - h.yawRate * 0.25) - e.tailS) * 50 - e.tailSV * 7) * dt;
      e.tailS += e.tailSV * dt;
      // a crina cai do sabugo e, com velocidade, o vento a leva para trás; cada trecho tem um ângulo-alvo no mundo
      // (não uma curva uniforme) e uma onda corre por ela com atraso crescente: S solto, não banana
      const flow = Math.min(1, sp / 3), streamK = Math.min(1, sp / 10);
      const wf = 2.4 + sp * 0.55, wa = 0.05 + 0.2 * streamK;
      let prev = e.tailA;
      for (let i = 0; i < e.tail.length; i++) {
        if (i === 0) { e.tail[0].rotation.x = e.tailA; continue; }
        const k = i / (e.tail.length - 1);
        const abs = 0.05 + e.tailA * 0.2 + streamK * (0.3 + 0.6 * k) + Math.sin(t * wf - i * 1.35 + h.id) * (0.03 + wa * k)
          + (1 - flow) * Math.sin(t * 0.9 - i * 0.7 + h.id) * 0.03;
        e.tail[i].rotation.x = abs - prev;
        prev = abs;
        e.tail[i].rotation.z = e.tailS * (i === 1 ? 0.6 : 0.3) + Math.sin(t * (1.7 + sp * 0.3) - i * 1.1 + h.id) * (0.03 + 0.05 * flow) * k;
      }
      // mechas soltas da cauda (12 malhas de 1 cm de largura): longe viram menos de um pixel, então somem e não
      // custam desenho, sombra nem conta por quadro
      const cam = this.cam, fine = !cam || (e.root.position.x - cam.x) ** 2 + (e.root.position.z - cam.z) ** 2 < this.detailDist * this.detailDist;
      // (as mechas são ossos da malha do cavalo: escala quase zero as recolhe)
      if (fine !== e.fine) { e.fine = fine; for (const st of e.strands) st.o.scale.setScalar(fine ? 1 : 1e-4); }
      if (fine) for (const st of e.strands) {
        st.o.rotation.x = Math.sin(t * (wf * 1.3) + st.ph) * (0.05 + 0.18 * streamK) + streamK * 0.15;
        st.o.rotation.z = Math.cos(st.a) * (0.12 + 0.1 * streamK) + Math.sin(t * 2.1 + st.ph * 1.3) * 0.06 * (0.3 + flow);
      }

      // olhos de brasa (só o pesadelo)
      if (e.eyes) {
        const glow = h.dead ? 0.05 : 0.55 + 0.25 * Math.sin(t * 2.1 + h.id) + rear * 0.6 + hurt;
        e.eyes.color.setRGB(0.9 * glow, 0.12 * glow, 0.04 * glow);
      }

      const back = h.speed < 0;
      const q = -rear * 0.85 + h.pitch(gph);
      for (const L of e.legs) {
        pose.hip = 0; pose.knee = 0; pose.fet = 0;
        if (moving) {
          // altura do quadril sobre o chão com o corpo inclinado em volta do quadril de trás
          const zr = (L.front ? 0.5 : -0.62) + 0.55;
          const H = 0.9 + h.bob(gph) - crouch + 0.12 * Math.cos(q) - zr * Math.sin(q);
          const raw = (k: GaitDef) => { const p = ph + k.off[L.i]; return back ? 1 - (p - Math.floor(p)) : p - Math.floor(p); };
          if (wWalk > 0) legPose(raw(WALK), WALK, L.front, H, q, pose, wWalk);
          if (wTrot > 0) legPose(raw(TROT), TROT, L.front, H, q, pose, wTrot);
          if (wCanter > 0) legPose(raw(CANTER), CANTER, L.front, H, q, pose, wCanter);
          if (wGallop > 0) legPose(raw(GALLOP), GALLOP, L.front, H, q, pose, wGallop);
          // começando a andar: mistura com a pata parada
          pose.hip *= ampK; pose.knee *= ampK; pose.fet *= ampK;
        } else if (!h.dead && !L.front) {
          // parado: descansa uma pata de trás (a ponta do casco no chão), troca de vez em quando
          const r = Math.sin(t * 0.07 + h.id) * (L.i === 2 ? 1 : -1);
          const w = smooth(0, 0.3, r);
          pose.knee = -0.25 * w; pose.fet = 0.5 * w; pose.hip = -0.05 * w;
        }
        // pose já em rotações (rotation.x positivo leva o que está abaixo para trás)
        let hip = pose.hip, knee = pose.knee, fet = pose.fet;
        if (L.front) {
          // empinado: as da frente dobram e pedalam no ar
          const kick = rear * (0.9 + Math.sin(h.time * 14 + L.side) * 0.5);
          hip -= rear * 0.5 + kick * 0.3;
          knee += rear * 1.7;
          fet += rear * 0.8;
        } else if (!moving) {
          // as de trás seguram o peso: compensam a inclinação do corpo e dobram o jarrete
          hip += rear * 0.85 - h.pitch(gph);
          knee += rear * 0.38;
        }
        if (h.dead) { hip -= fallT * (L.front ? 0.5 : -0.4) * L.side * 0.4; knee += fallT * 0.3; }
        L.hip.rotation.x = hip;
        L.knee.rotation.x = knee;
        L.fet.rotation.x = fet;
      }
    }
  }

  dispose() {
    this.group.removeFromParent();
    for (const g of this.geos) g.dispose();
    for (const m of this.mats) m.dispose();
    for (const s of this.skeletons) s.dispose();
    this.entries = [];
  }
}

function frac(x: number) { return x - Math.floor(x); }

/** curva por pontos (z crescente), interpolação suave */
function curve(pts: [number, number][], z: number): number {
  if (z <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (z <= pts[i][0]) {
      const [z0, a] = pts[i - 1], [z1, b] = pts[i];
      const t = (z - z0) / (z1 - z0), e = t * t * (3 - 2 * t);
      return a + (b - a) * e;
    }
  }
  return pts[pts.length - 1][1];
}

/**
 * Tronco do cavalo como um tubo de seções (frente +z, chão em y = 0): linha do dorso (garupa alta, lombo, sela,
 * cernelha), linha de baixo (nádegas, flanco, barriga, cilha, peito) e largura; seção mais estreita no dorso.
 */
/** perfil do tronco ao longo de z: linha de cima, linha de baixo e meia largura */
const TOP: [number, number][] = [[-0.98, 0.98], [-0.94, 1.15], [-0.87, 1.26], [-0.76, 1.32], [-0.62, 1.34], [-0.48, 1.325], [-0.34, 1.27], [-0.12, 1.232], [0.08, 1.245], [0.26, 1.33], [0.4, 1.38], [0.5, 1.36], [0.6, 1.26], [0.7, 1.11], [0.79, 0.96]];
const BOT: [number, number][] = [[-0.98, 0.94], [-0.93, 0.83], [-0.84, 0.79], [-0.7, 0.83], [-0.55, 0.84], [-0.42, 0.79], [-0.26, 0.72], [-0.08, 0.665], [0.1, 0.625], [0.26, 0.6], [0.4, 0.615], [0.52, 0.68], [0.66, 0.79], [0.79, 0.9]];
const WID: [number, number][] = [[-0.98, 0.05], [-0.94, 0.15], [-0.86, 0.215], [-0.7, 0.245], [-0.52, 0.24], [-0.34, 0.225], [-0.1, 0.25], [0.12, 0.258], [0.3, 0.24], [0.46, 0.205], [0.62, 0.18], [0.72, 0.14], [0.79, 0.05]];

/**
 * Casca aberta ao longo de Y (centrada na origem, comprimento `len`), virada para +Z: arco de ±`arc` rad, meia largura
 * `rx` e profundidade `rz` interpoladas do topo (+Y) para baixo. Dupla face não precisa: a frente é o lado de fora.
 */
function shellGeometry(len: number, rx: [number, number], rz: [number, number], arc: number, ny = 6, na = 12): THREE.BufferGeometry {
  const pos: number[] = [], idx: number[] = [];
  for (let i = 0; i <= ny; i++) {
    const t = i / ny, y = len / 2 - t * len;
    const ax = rx[0] + (rx[1] - rx[0]) * t, az = rz[0] + (rz[1] - rz[0]) * t;
    for (let j = 0; j <= na; j++) {
      const a = -arc + (j / na) * 2 * arc;
      pos.push(Math.sin(a) * ax, y, Math.cos(a) * az);
    }
  }
  const row = na + 1;
  for (let i = 0; i < ny; i++) for (let j = 0; j < na; j++) {
    const a = i * row + j, b = a + row;
    idx.push(a, b, a + 1, a + 1, b, b + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/**
 * Meia largura do tronco do cavalo (casca de trunkGeometry) na altura `y` e no ponto `z` do corpo; 0 fora dele.
 * Serve para medir se a perna do cavaleiro fica do lado de fora do flanco.
 */
export function barrelHalfWidth(y: number, z: number): number {
  if (z < -0.98 || z > 0.79) return 0;
  const top = curve(TOP, z), bot = curve(BOT, z), w = curve(WID, z);
  const yc = (top + bot) / 2, hh = (top - bot) / 2;
  const ey = (y - yc) / hh;
  if (ey <= -1 || ey >= 1) return 0;
  const sn = Math.sign(ey) * Math.pow(Math.abs(ey), 1 / 0.9);
  const c = Math.sqrt(1 - sn * sn);
  return Math.pow(c, 0.88) * w * (1 - 0.28 * Math.max(0, sn) * Math.max(0, sn));
}

function trunkGeometry(): THREE.BufferGeometry {
  const NZ = 30, NR = 22;
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], idx: number[] = [];
  for (let i = 0; i <= NZ; i++) {
    const u = i / NZ, z = -0.98 + u * 1.77;
    const top = curve(TOP, z), bot = curve(BOT, z), w = curve(WID, z);
    const yc = (top + bot) / 2, hh = (top - bot) / 2;
    for (let j = 0; j <= NR; j++) {
      // costura embaixo da barriga
      const a = -Math.PI / 2 + (j / NR) * Math.PI * 2;
      const c = Math.cos(a), sn = Math.sin(a);
      // superelipse (mais cheia que elipse) e o dorso mais estreito que a barriga
      const ex = Math.sign(c) * Math.pow(Math.abs(c), 0.88), ey = Math.sign(sn) * Math.pow(Math.abs(sn), 0.9);
      const taper = 1 - 0.28 * Math.max(0, sn) * Math.max(0, sn);
      pos.push(ex * w * taper, yc + ey * hh, z);
      nor.push(0, 0, 0);
      uv.push(j / NR, u);
    }
  }
  const row = NR + 1;
  for (let i = 0; i < NZ; i++) for (let j = 0; j < NR; j++) {
    const a = i * row + j, b = a + row;
    idx.push(a, a + 1, b, a + 1, b + 1, b);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  // as pontas do tubo fecham num ponto de largura quase nula: basta a normal apontar para fora
  return g;
}

/**
 * Tubo de seção elíptica ao longo de -Y (do topo y = 0 para baixo) com o raio por altura (`prof`: [y, r], y
 * decrescente), largura de lado `sx` e profundidade `sz` relativas, e o centro deslocado em z por `dz(y)`. As pontas
 * fecham num ponto (raio ~0), então peças vizinhas se encaixam sem bola na junta.
 */
function limbGeometry(prof: [number, number][], sx: number | ((y: number) => number), sz: number, seg = 12, dz: (y: number) => number = () => 0): THREE.BufferGeometry {
  const pos: number[] = [], idx: number[] = [];
  const n = prof.length;
  for (let i = 0; i < n; i++) {
    const [y, r] = prof[i];
    for (let j = 0; j <= seg; j++) {
      const a = (j / seg) * TAU;
      pos.push(Math.cos(a) * r * (typeof sx === 'number' ? sx : sx(y)), y, Math.sin(a) * r * sz + dz(y));
    }
  }
  const row = seg + 1;
  for (let i = 0; i < n - 1; i++) for (let j = 0; j < seg; j++) {
    const a = i * row + j, b = a + row;
    idx.push(a, a + 1, b, a + 1, b + 1, b);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Tubo ao longo de +Y (base em y = 0), para pescoço: mesmo formato de `limbGeometry`, perfil com y crescente. */
function tubeUp(prof: [number, number][], sx: number | ((y: number) => number), sz: number, seg = 16, dz: (y: number) => number = () => 0): THREE.BufferGeometry {
  const g = limbGeometry(prof, sx, sz, seg, dz);
  // o perfil já vem em y crescente: inverte o sentido das faces para a normal apontar para fora
  const idx = g.getIndex()!;
  for (let i = 0; i < idx.count; i += 3) { const t = idx.getX(i + 1); idx.setX(i + 1, idx.getX(i + 2)); idx.setX(i + 2, t); }
  g.computeVertexNormals();
  return g;
}
