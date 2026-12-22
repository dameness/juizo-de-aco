// Cavalo de guerra: cápsula de locomoção própria (CharacterVirtual), dirigido pelo InputFrame de quem monta.
// Andar, trote e galope (Shift, gasta o fôlego do cavalo); empinar (Espaço) com coice das patas da frente;
// atropelar quem estiver na frente no galope; tomar golpes, refugar e derrubar o cavaleiro; morrer.
// Determinístico: só usa o rng da sim e o passo fixo.
import type JoltNS from 'jolt-physics/wasm-compat';
import { DT, GRAVITY } from './constants.ts';
import { BTN, type InputFrame } from './input.ts';
import { DEG, approach, clamp, lerp, segSegDistSq, smoothstep, v3, vCopy, vSet, wrapAngle, type V3 } from './math.ts';
import { L_HORSE, type JBody, type PhysicsWorld } from './physics/jolt.ts';
import type { SimEvent } from './events.ts';
import type { Rng } from './rng.ts';
import type { Knight } from './knight/knight.ts';
import { DM, sinCosOf } from './dmath.ts';
import { widenNumbers } from './shapes.ts';
import { alongGround, newGroundN, readGroundNormal, uphillFactor } from './physics/ground.ts';

export const HORSE = {
  walk: 2.0, trot: 4.6, gallop: 9.4, back: 1.3,
  accel: 4.2, brake: 8.5,
  /** giro (rad/s) parado e a galope */
  turnSlow: 2.7, turnFast: 1.25,
  radius: 0.55,
  /** altura da sela e recuo dela em relação ao centro */
  saddleY: 1.32, saddleZ: -0.12,
  hp: 190,
  /** galope gasta fôlego; sem fôlego (≤ winded) só trota até recuperar unwinded */
  gallopCost: 7, regen: 13, winded: 4, unwinded: 15,
  /** acima disso atropela quem estiver na frente */
  trample: 4.0,
  rearDur: 1.25, rearCost: 16,
  /** montar/desmontar (s) */
  mountDur: 0.55,
  /** distância para montar com E */
  mountRange: 2.4,
  /** do centro até o focinho e até a garupa (o corpo não entra no muro) */
  nose: 1.25, rump: 1.0,
  /** folga mínima entre os corpos (garupa→focinho) de dois cavalos: a cabeça não entra no outro */
  gap: 0.6,
  /** folga do focinho e da garupa até o muro ao girar parado */
  wallGap: 0.05,
};

/** comprimento da passada (m) por andamento: a fase da passada anda velocidade/passada (o render casa as patas com isso) */
export const HORSE_STRIDE = [1.4, 1.4, 2.3, 3.3];

export type HorseState = 'stand' | 'rear' | 'dead';

/** Pescoço e cabeça (rad), na ordem dos grupos do desenho (horseview): base do pescoço (x, y), alto do pescoço (x) e
 *  cabeça (x, y, z). As peças sólidas do corpo seguem a mesma pose. */
export interface NeckPose { neckX: number; neckY: number; neck2X: number; headX: number; headY: number; headZ: number }
export const newNeckPose = (): NeckPose => ({ neckX: 0, neckY: 0, neck2X: 0, headX: 0, headY: 0, headZ: 0 });
const sm = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/**
 * Pose do pescoço e da cabeça: aceno no passo (duas vezes por passada), firme no trote, vai e vem no galope; estica com
 * a velocidade, levanta na freada, baixa para pastar parado, joga para trás empinando; vira para dentro da curva.
 * `ph` é a fase da passada em voltas (0..1 por passada), `time` o relógio da sim (pastar e olhar em volta parado).
 * O render chama com os valores interpolados entre dois passos; a sim, com os do passo (peças sólidas).
 */
export function neckPose(h: Horse, sp: number, ph: number, rear: number, surge: number, fallT: number, time: number, out: NeckPose): NeckPose {
  const moving = h.gait > 0 && !h.dead;
  const wWalk = moving ? 1 - sm(2.6, 3.4, sp) : 0;
  const wTrot = moving ? sm(2.6, 3.4, sp) * (1 - sm(5.8, 6.6, sp)) : 0;
  const wCanter = moving ? sm(5.8, 6.6, sp) * (1 - sm(7.6, 8.6, sp)) : 0;
  const wGallop = moving ? sm(7.6, 8.6, sp) : 0;
  const ampK = moving ? sm(0.05, 0.9, sp) : 0;
  const gal = wCanter + wGallop;
  const TAU = Math.PI * 2;
  const graze = !moving && h.state === 'stand' ? Math.max(0, DM.sin(time * 0.25 + h.id * 1.7) - 0.55) * 1.6 : 0;
  const hurt = Math.max(0, 1 - (h.time - h.hurtT) * 3);
  const nod = wWalk * DM.sin(ph * TAU * 2 + 0.6) * 0.07 * ampK + wTrot * DM.sin(ph * TAU * 2) * 0.02
    + gal * DM.sin(ph * TAU - 0.4) * 0.14;
  out.neckX = graze * 0.75 + gal * 0.32 + wTrot * 0.08 + nod - rear * 0.5 - hurt * 0.45 + fallT * 0.6 - surge * 0.25;
  out.neck2X = graze * 0.4 + gal * 0.12 + nod * 0.6 - rear * 0.2 - surge * 0.15;
  out.headX = graze * 0.35 - gal * 0.25 + rear * 0.35 - hurt * 0.3 - nod * 0.5 + surge * 0.1;
  const look = h.yawRate * 0.22 + (moving ? 0 : DM.sin(time * 0.37 + h.id * 2.3) * 0.25 * (1 - graze));
  out.neckY = look * 0.5;
  out.headY = look * 0.6;
  out.headZ = -look * 0.3;
  return out;
}

/**
 * Peças sólidas do corpo: cápsulas cinemáticas no Jolt (camada L_HORSE) que seguem a pose do desenho. Batem na cápsula
 * de quem anda a pé, nos ragdolls, nas armas e nos destroços (antes o cavalo era só um cilindro em pé no meio do corpo
 * e uma mola que empurrava devagar: dava para entrar na cabeça, no pescoço e na garupa). Pontas (a, b) e raio no
 * referencial do grupo do desenho: tronco no corpo, pescoço baixo no grupo do pescoço, alto no do alto, cabeça no da
 * cabeça (antes da escala dela). Pernas ficam de fora (finas, embaixo do tronco).
 */
export const HORSE_PARTS = [
  { name: 'tronco', a: [0, 1.0, -0.7], b: [0, 1.0, 0.5], r: 0.3 },
  // eixo do tubo do pescoço (horseview: neckA girado 0,464; neckB 0,695) e da cabeça (headTube −Y girado −0,67)
  { name: 'pescoço', a: [0, 0.02 * 0.894, 0.02 * 0.448], b: [0, 0.42 * 0.894, 0.42 * 0.448], r: 0.16 },
  { name: 'pescoço alto', a: [0, 0, 0], b: [0, 0.4 * 0.768, 0.4 * 0.640], r: 0.11 },
  { name: 'cabeça', a: [0, -0.05 * 0.784, 0.02 + 0.05 * 0.621], b: [0, -0.5 * 0.784, 0.02 + 0.5 * 0.621], r: 0.115 },
] as const;
/** escala do grupo da cabeça no desenho */
const HEAD_SCALE = [1.1, 1.2, 1.2] as const;
/** grupo de colisão do cavalo sem ninguém: longe dos cavaleiros (id + 1) e dos pedaços soltos (1000 + id·32 + osso) */
const HORSE_GROUP0 = 90000;
/** subgrupos das peças: o cavalo montado usa o grupo de quem monta, e dentro do grupo nada colide (ossos 0..16) */
const PART_SUB0 = 20;
/** quem desceu ou caiu da sela ainda atravessa o cavalo por este tempo (o corpo estava dentro dele) */
const EX_RIDER_GRACE = 1.2;

// Transformação afim em 12 números: rotação 3×3 por linhas (m[0..8]) e translação (m[9..11]). Multiplica à direita,
// como os grupos aninhados do three.js (rotação de Euler XYZ = Rx·Ry·Rz).
type Mat = Float64Array;
const mTrans = (m: Mat, x: number, y: number, z: number) => {
  m[9] += m[0] * x + m[1] * y + m[2] * z; m[10] += m[3] * x + m[4] * y + m[5] * z; m[11] += m[6] * x + m[7] * y + m[8] * z;
};
const mRotX = (m: Mat, a: number) => {
  if (a === 0) return;
  const c = DM.cos(a), s = DM.sin(a);
  for (let r = 0; r < 9; r += 3) { const y = m[r + 1], z = m[r + 2]; m[r + 1] = y * c + z * s; m[r + 2] = z * c - y * s; }
};
const mRotY = (m: Mat, a: number) => {
  if (a === 0) return;
  const c = DM.cos(a), s = DM.sin(a);
  for (let r = 0; r < 9; r += 3) { const x = m[r], z = m[r + 2]; m[r] = x * c - z * s; m[r + 2] = x * s + z * c; }
};
const mRotZ = (m: Mat, a: number) => {
  if (a === 0) return;
  const c = DM.cos(a), s = DM.sin(a);
  for (let r = 0; r < 9; r += 3) { const x = m[r], y = m[r + 1]; m[r] = x * c + y * s; m[r + 1] = y * c - x * s; }
};
const mPoint = (m: Mat, x: number, y: number, z: number, out: V3) =>
  vSet(out, m[0] * x + m[1] * y + m[2] * z + m[9], m[3] * x + m[4] * y + m[5] * z + m[10], m[6] * x + m[7] * y + m[8] * z + m[11]);
const _mB = new Float64Array(12), _mN = new Float64Array(12), _mN2 = new Float64Array(12), _mH = new Float64Array(12);
const _np = newNeckPose();
/** pontas das peças numa pose hipotética (gapAtG) */
const _hyp: V3[] = Array.from({ length: HORSE_PARTS.length * 2 }, () => v3());
/** folga 3D mínima entre as superfícies de dois cavalos (m) */
const PART_GAP = 0.03;

export interface HorseHost {
  phys: PhysicsWorld;
  horses: Horse[];
  horseVsHorse: JoltNS.CharacterVsCharacterCollisionSimple;
  knights: Knight[];
  rng: Rng;
  emit(e: SimEvent): void;
  /** Coice/atropelo: aplica o golpe na vítima (o atacante é quem monta). */
  horseStrike(h: Horse, v: Knight, speed: number, dir: V3, power: number): void;
}

const _f = v3(), _d = v3(), _r0 = v3(), _r1 = v3();
const _pq = { x: 0, y: 0, z: 0, w: 1 };
const _st = { s: 0, t: 0 };
/** Giro que leva o eixo Y da cápsula do Jolt para a direção a→b (arco mais curto). */
function segQuat(a: V3, b: V3, out: { x: number; y: number; z: number; w: number }) {
  let dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  const l = DM.hypot(dx, dy, dz) || 1;
  dx /= l; dy /= l; dz /= l;
  // eixo = Y × d = (dz, 0, −dx); w = 1 + Y·d
  const w = 1 + dy;
  if (w < 1e-6) { out.x = 1; out.y = 0; out.z = 0; out.w = 0; return out; }
  const n = DM.hypot(dz, dx, w);
  out.x = dz / n; out.y = 0; out.z = -dx / n; out.w = w / n;
  return out;
}
/** normal do chão sob o cavalo que anda agora */
const _gn = newGroundN();
/** direção (x, z) de afastamento do outro cavalo mais próximo, achada por gapAt */
const _sep = { x: 0, z: 0 };

// Lixo de memória: número passado a (ou devolvido por) função que o V8 não embute vira objeto no heap. gapAt roda
// várias vezes por cavalo por passo: pontos em objetos fixos ({x,z}), resultados em campos, seno/cosseno do giro
// guardados por cavalo (recalculados quando o giro muda). A conta é a mesma, número a número.
type P2 = { x: number; z: number };
/** Distância (no chão) do ponto p ao segmento a→b, em _q.d; o ponto mais próximo fica em _q. */
const _q = { x: 0, z: 0, d: 0 };
function ptSeg(p: P2, a: P2, b: P2): void {
  const px = p.x, pz = p.z, ax = a.x, az = a.z, bx = b.x, bz = b.z;
  const ex = bx - ax, ez = bz - az;
  const ll = ex * ex + ez * ez;
  const t = ll > 1e-9 ? clamp(((px - ax) * ex + (pz - az) * ez) / ll, 0, 1) : 0;
  _q.x = ax + ex * t; _q.z = az + ez * t;
  _q.d = DM.hypot(px - _q.x, pz - _q.z);
}
const cross = (a: P2, b: P2, p: P2) => (b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x);
/** pontas (garupa e focinho) deste cavalo (A, B) e do outro (C, E) no gapAt */
const _A = { x: 0, z: 0 }, _B = { x: 0, z: 0 }, _C = { x: 0, z: 0 }, _E = { x: 0, z: 0 };
/** entrada do gapAt (pose x, z, yaw) e a saída (d) */
const _g = { x: 0, z: 0, yaw: 0, d: 0 };
const _sc = { a: 0, s: 0, c: 0 };
/** pergunta do avoidHorses: giro, passo e folga de agora */
const _ok = { yaw: 0, m: 0, g0: 0 };

export class Horse {
  readonly id: number;
  readonly pos = v3();
  readonly prevPos = v3();
  readonly vel = v3();
  yaw = 0;
  prevYaw = 0;
  /** velocidade para a frente (negativa = recuando) */
  speed = 0;
  hp = HORSE.hp;
  stamina = 100;
  /** esgotou o fôlego no galope e ainda não recuperou o bastante para galopar de novo */
  winded = false;
  rider = -1;
  state: HorseState = 'stand';
  stateT = 0;
  /** fase da passada (rad) e o andamento atual: 0 parado, 1 passo, 2 trote, 3 galope */
  gaitPhase = 0;
  gait = 0;
  /** inclinação lateral na curva (rad) e quanto está empinado (0..1); anteriores para interpolar */
  lean = 0; prevLean = 0;
  /** giro atual (rad/s): curva com inércia, o cavalo não vira na hora */
  yawRate = 0;
  /** arranque (+) ou freada (−), suavizado, -1..1: o corpo agacha atrás ao arrancar e senta na freada */
  surge = 0; prevSurge = 0;
  rear = 0; prevRear = 0;
  /** queda ao morrer (0..1) e para que lado */
  fallT = 0; prevFallT = 0; fallSide = 1;
  hurtT = -1e9;
  /** pelagem: variação de cor (render) */
  readonly look: number;
  private rearHit = false;
  private readonly trampled = new Map<number, number>();
  /** peças sólidas do corpo (HORSE_PARTS), cinemáticas */
  readonly parts: JBody[] = [];
  /** grupo de colisão atual das peças; quem desceu/caiu por último e quando */
  private partGroup = -1;
  private exRider = -1; private exRiderT = -1e9;
  /** as peças pararam longe de todos (sem mover): na volta vão direto à pose, sem arrastar nada pelo caminho */
  private partsParked = false;
  /** pontas das peças [a0, b0, a1, b1, ...] no referencial do cavalo (sem posição e giro) e no mundo, da última partsPose */
  private readonly loc: V3[] = Array.from({ length: HORSE_PARTS.length * 2 }, () => v3());
  readonly ends: V3[] = Array.from({ length: HORSE_PARTS.length * 2 }, () => v3());
  private onGround = true;
  private char: JoltNS.CharacterVirtual;
  private readonly updSettings: JoltNS.ExtendedUpdateSettings;
  private readonly gravity: JoltNS.Vec3;
  private readonly tmpVec: JoltNS.Vec3;
  private readonly host: HorseHost;
  time = 0;

  constructor(host: HorseHost, id: number, spawn: V3, yaw: number, look: number) {
    this.host = host;
    this.id = id;
    this.look = look;
    vCopy(this.pos, spawn); vCopy(this.prevPos, spawn);
    this.yaw = this.prevYaw = yaw;
    const J = host.phys.J;
    this.updSettings = new J.ExtendedUpdateSettings();
    this.updSettings.mStickToFloorStepDown = new J.Vec3(0, -0.5, 0);
    this.updSettings.mWalkStairsStepUp = new J.Vec3(0, 0.45, 0);
    this.gravity = new J.Vec3(0, GRAVITY, 0);
    this.tmpVec = new J.Vec3();
    const s = new J.CharacterVirtualSettings();
    s.mMass = 500;
    s.mMaxSlopeAngle = 45 * DEG;
    s.mMaxStrength = 800;
    s.mShape = new J.RotatedTranslatedShapeSettings(new J.Vec3(0, 1.0, 0), new J.Quat(0, 0, 0, 1), new J.CapsuleShapeSettings(0.45, HORSE.radius)).Create().Get();
    s.mBackFaceMode = J.EBackFaceMode_CollideWithBackFaces;
    s.mCharacterPadding = 0.02;
    s.mPenetrationRecoverySpeed = 1;
    s.mPredictiveContactDistance = 0.1;
    s.mSupportingVolume = new J.Plane(new J.Vec3(0, 1, 0), -0.45);
    this.char = new J.CharacterVirtual(s, new J.RVec3(spawn.x, spawn.y, spawn.z), new J.Quat(0, 0, 0, 1), host.phys.system);
    J.destroy(s);
    host.horseVsHorse.Add(this.char);
    this.char.SetCharacterVsCharacterCollision(host.horseVsHorse);
    this.createParts();
    widenNumbers(this); // ver shapes.ts
  }

  /** Cria as peças sólidas (HORSE_PARTS) já na pose de agora. */
  private createParts() {
    const ph = this.host.phys, J = ph.J;
    this.partsPose();
    for (let i = 0; i < HORSE_PARTS.length; i++) {
      const a = this.ends[i * 2], b = this.ends[i * 2 + 1];
      const half = DM.hypot(b.x - a.x, b.y - a.y, b.z - a.z) / 2;
      const ss = new J.CapsuleShapeSettings(half, HORSE_PARTS[i].r);
      const shape = ss.Create().Get();
      segQuat(a, b, _pq);
      const cs = new J.BodyCreationSettings(shape, ph.rvec((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2), ph.quat(_pq), J.EMotionType_Kinematic, L_HORSE);
      cs.mFriction = 0.6;
      const cg = new J.CollisionGroup(ph.groupFilter, HORSE_GROUP0 + this.id, PART_SUB0 + i);
      cs.mCollisionGroup = cg;
      const body = ph.bi.CreateBody(cs);
      J.destroy(cg); J.destroy(cs); J.destroy(ss);
      ph.bi.AddBody(body.GetID(), J.EActivation_Activate);
      ph.owners.set(body.GetID().GetIndexAndSequenceNumber(), { kind: 'horse', id: this.id, part: i });
      this.parts.push(body);
    }
    this.partGroup = HORSE_GROUP0 + this.id;
  }

  /**
   * Pontas das peças sólidas (em loc e ends), pela mesma cadeia de grupos do desenho: posição e giro → queda ao
   * morrer ou inclinação na curva → quadril de trás (empinar, balanço do galope, sobe-e-desce) → pescoço → cabeça.
   */
  private partsPose() {
    const h = this;
    const m = _mB;
    m.fill(0); m[0] = m[4] = m[8] = 1;
    if (h.fallT > 0) {
      const sd = h.fallSide, th = h.fallT * Math.PI * 0.47;
      mTrans(m, sd * 0.45 * (1 - DM.cos(th)) + sd * DM.sin(th) * 0.1, -DM.sin(th) * 0.28, 0);
      mRotZ(m, -sd * th);
    } else mRotZ(m, h.lean);
    mTrans(m, 0, 0.9 + h.bob() - h.crouch(), -0.55);
    mRotX(m, -h.rear * 0.85 + h.pitch());
    mTrans(m, 0, -0.9, 0.55);
    const sp = Math.abs(h.speed);
    neckPose(h, sp, h.gaitPhase / (Math.PI * 2), h.rear, h.surge, h.fallT, h.time, _np);
    _mN.set(m); mTrans(_mN, 0, 1.1, 0.6); mRotX(_mN, _np.neckX); mRotY(_mN, _np.neckY);
    _mN2.set(_mN); mTrans(_mN2, 0, 0.32, 0.16); mRotX(_mN2, _np.neck2X);
    _mH.set(_mN2); mTrans(_mH, 0, 0.36, 0.3); mRotX(_mH, _np.headX); mRotY(_mH, _np.headY); mRotZ(_mH, _np.headZ);
    for (let i = 0; i < HORSE_PARTS.length; i++) {
      const P = HORSE_PARTS[i], f = i === 0 ? m : i === 1 ? _mN : i === 2 ? _mN2 : _mH;
      const sx = i === 3 ? HEAD_SCALE[0] : 1, sy = i === 3 ? HEAD_SCALE[1] : 1, sz = i === 3 ? HEAD_SCALE[2] : 1;
      mPoint(f, P.a[0] * sx, P.a[1] * sy, P.a[2] * sz, h.loc[i * 2]);
      mPoint(f, P.b[0] * sx, P.b[1] * sy, P.b[2] * sz, h.loc[i * 2 + 1]);
    }
    h.trig();
    h.placeParts(h.pos.x, h.pos.y, h.pos.z, h.fs, h.fc, h.ends);
  }

  /** As pontas locais (loc) levadas ao mundo com o cavalo em (x, y, z) olhando para (fs, fc) = (sen, cos) do giro. */
  private placeParts(x: number, y: number, z: number, fs: number, fc: number, out: V3[]) {
    for (let i = 0; i < out.length; i++) {
      const p = this.loc[i];
      vSet(out[i], x + fc * p.x + fs * p.z, y + p.y, z - fs * p.x + fc * p.z);
    }
  }

  /** Pontas (a, b) da peça sólida i na pose de agora e o raio dela (testes e medições). */
  partSeg(i: number, a: V3, b: V3): number {
    this.partsPose();
    vCopy(a, this.ends[i * 2]); vCopy(b, this.ends[i * 2 + 1]);
    return HORSE_PARTS[i].r;
  }

  /**
   * Leva as peças sólidas à pose deste passo (MoveKinematic: chegam lá no passo de física, empurrando o que estiver no
   * caminho). Montado, as peças entram no grupo de colisão de quem monta (as pernas dele abraçam o tronco); quem
   * desceu ou caiu ainda atravessa o cavalo por EX_RIDER_GRACE s. Longe de todo cavaleiro as peças param (e dormem).
   */
  private syncParts() {
    const h = this, ph = h.host.phys, J = ph.J;
    if (h.rider >= 0) { h.exRider = h.rider; h.exRiderT = h.time; }
    const g = h.rider >= 0 ? h.rider + 1 : h.exRider >= 0 && h.time - h.exRiderT < EX_RIDER_GRACE ? h.exRider + 1 : HORSE_GROUP0 + h.id;
    if (g !== h.partGroup) {
      h.partGroup = g;
      for (let i = 0; i < h.parts.length; i++) {
        const cg = new J.CollisionGroup(ph.groupFilter, g, PART_SUB0 + i);
        ph.bi.SetCollisionGroup(h.parts[i].GetID(), cg);
        J.destroy(cg);
      }
    }
    let near = h.rider >= 0;
    for (let i = 0; !near && i < h.host.knights.length; i++) {
      const k = h.host.knights[i];
      const dx = k.pos.x - h.pos.x, dz = k.pos.z - h.pos.z;
      if (dx * dx + dz * dz < 9 * 9) near = true;
    }
    if (!near) { h.partsParked = true; return; }
    h.partsPose();
    for (let i = 0; i < h.parts.length; i++) {
      const a = h.ends[i * 2], b = h.ends[i * 2 + 1];
      segQuat(a, b, _pq);
      const id = h.parts[i].GetID(), p = ph.rvec((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
      if (h.partsParked) ph.bi.SetPositionAndRotation(id, p, ph.quat(_pq), J.EActivation_Activate);
      else ph.bi.MoveKinematic(id, p, ph.quat(_pq), DT);
    }
    h.partsParked = false;
  }

  get dead() { return this.state === 'dead'; }
  /** Pode ser montado agora. */
  get free() { return !this.dead && this.rider < 0 && this.state === 'stand'; }

  fwd(out: V3): V3 { this.trig(); out.x = this.fs; out.y = 0; out.z = this.fc; return out; }
  /** DM.sin/DM.cos do giro atual, guardados (ver trig) */
  private fs = 0; private fc = 1; private trigYaw = 0; private trigOk = false;
  /** Atualiza fs/fc se o giro mudou (Object.is: -0 e NaN contam como o valor que são). */
  private trig() {
    if (this.trigOk && Object.is(this.trigYaw, this.yaw)) return;
    this.trigOk = true; this.trigYaw = this.yaw; _sc.a = this.yaw; sinCosOf(_sc); this.fs = _sc.s; this.fc = _sc.c;
  }

  /** Ponto da sela (onde fica a pelve de quem monta), com o balanço da passada e o empinar. */
  saddle(out: V3): V3 {
    const f = this.fwd(_f);
    const bob = this.bob();
    const rz = HORSE.saddleZ - this.rear * 0.25;
    // a sela fica 0,43 m à frente do quadril de trás, em volta do qual o corpo balança (galope) e senta (freada)
    const dy = -DM.sin(this.pitch()) * 0.43 - this.crouch();
    // na curva o corpo deita para dentro em volta dos cascos: a sela vai junto (senão o cavaleiro fica no ar ao lado)
    const sl = DM.sin(this.lean) * HORSE.saddleY;
    return vSet(out, this.pos.x + f.x * rz - sl * f.z, this.pos.y + HORSE.saddleY * DM.cos(this.lean) + bob + this.rear * 0.32 + dy, this.pos.z + f.z * rz + sl * f.x);
  }

  /** Andando o corpo vai mais baixo (as patas abrem em tesoura e o casco alcança o chão nas pontas da passada). */
  crouch(): number {
    const sp = Math.abs(this.speed);
    const s = (a: number, b: number) => { const t = clamp((sp - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
    return this.dead ? 0 : 0.06 * s(0, 2.5);
  }

  /** Inclinação do corpo para a frente (rad, + = frente desce): balanço do galope e arranque/freada. Sem o empinar. */
  pitch(phase = this.gaitPhase): number {
    const rock = this.gait === 3 ? DM.sin(phase - Math.PI / 2) * (Math.abs(this.speed) > 8 ? 0.07 : 0.055) : 0;
    return (rock + this.surge * 0.05) * (this.state === 'stand' ? 1 : 0.3);
  }

  /** Sobe e desce da sela conforme o andamento. */
  bob(phase = this.gaitPhase): number {
    const amp = this.gait === 3 ? 0.07 : this.gait === 2 ? 0.045 : this.gait === 1 ? 0.015 : 0;
    // passo e trote: dois solavancos por passada, no alto na suspensão entre as diagonais; galope: um, depois que as
    // da frente saem do chão (mesmas fases das patas no render)
    const ph = this.gait === 3 ? phase - Math.PI * 1.2 : phase * 2 + Math.PI * 0.62;
    return amp * DM.sin(ph) * (this.state === 'stand' ? 1 : 0.3);
  }

  /** Passo do cavalo (antes dos cavaleiros). `input` é o de quem monta, ou null. */
  step(input: InputFrame | null, rider: Knight | null) {
    const h = this;
    vCopy(h.prevPos, h.pos); h.prevYaw = h.yaw; h.prevLean = h.lean; h.prevRear = h.rear; h.prevFallT = h.fallT; h.prevSurge = h.surge;
    h.time += DT;
    h.stateT += DT;
    for (const [id, t] of h.trampled) { if (t - DT <= 0) h.trampled.delete(id); else h.trampled.set(id, t - DT); }
    const pressed = input ? input.buttons & ~h.prevButtons : 0;
    h.prevButtons = input ? input.buttons : 0;
    let target = 0, turn = 0;
    const turnRate = lerp(HORSE.turnSlow, HORSE.turnFast, clamp(Math.abs(h.speed) / HORSE.gallop, 0, 1));
    if (h.state === 'dead') {
      h.fallT = Math.min(1, h.fallT + DT / 0.9);
    } else if (h.state === 'rear') {
      const u = h.stateT / HORSE.rearDur;
      h.rear = u < 0.45 ? smoothstep(0, 0.45, u) : 1 - smoothstep(0.62, 1, u);
      if (!h.rearHit && u > 0.62) { h.rearHit = true; h.hooves(); }
      if (u >= 1) { h.state = 'stand'; h.stateT = 0; h.rear = 0; }
    } else if (input && rider) {
      // para onde quem monta manda (relativo à câmera), com giro limitado pela velocidade
      const cy = DM.cos(input.yaw), sy = DM.sin(input.yaw);
      const mx = clamp(input.moveX, -1, 1), mz = clamp(input.moveZ, -1, 1);
      const wx = sy * mz - cy * mx, wz = cy * mz + sy * mx;
      const mag = Math.min(1, DM.hypot(wx, wz));
      // sem fôlego: só volta a galopar depois de recuperar um pouco (senão fica no vai-e-vem trote/galope no fim da barra)
      if (h.stamina <= HORSE.winded) h.winded = true;
      else if (h.stamina >= HORSE.unwinded) h.winded = false;
      const gallop = !!(input.buttons & BTN.SPRINT) && !h.winded;
      const trot = !!(input.buttons & BTN.JOG);
      const top = gallop ? HORSE.gallop : trot ? HORSE.trot : HORSE.walk;
      if (mag > 0.2) {
        const diff = wrapAngle(DM.atan2(wx, wz) - h.yaw);
        const ad = Math.abs(diff);
        turn = clamp(diff * 5, -turnRate, turnRate); // giro desejado (rad/s)
        if (ad < 1.3) target = top * mag * (1 - ad * 0.35);
        else if (ad > 2.5 && h.speed < 1.2) { target = -HORSE.back; turn = 0; } // ré: S com a câmera atrás
        else target = Math.min(top, HORSE.trot) * 0.35;
      }
      if (gallop && h.speed > HORSE.trot + 0.4) h.stamina = Math.max(0, h.stamina - HORSE.gallopCost * DT);
      if (pressed & BTN.ROLL && h.stamina > HORSE.rearCost * 0.5 && h.speed < HORSE.trot + 1.5) h.startRear(true);
    }
    if (!(h.speed > HORSE.trot + 0.4)) h.stamina = Math.min(100, h.stamina + HORSE.regen * DT);
    if (h.state !== 'stand') target = 0;
    // subida: mais devagar, de propósito (descida sem bônus); a velocidade vai deitada na rampa (physics/ground.ts)
    readGroundNormal(h.char, h.onGround, _gn);
    if (target > 0) { const f0 = h.fwd(_f); target *= uphillFactor(_gn, f0.x, f0.z, 0.25); }
    const speeding = Math.abs(target) > Math.abs(h.speed) && target * h.speed >= 0;
    const sp0 = h.speed;
    h.speed = approach(h.speed, target, (speeding ? HORSE.accel : HORSE.brake) * DT);
    h.surge = approach(h.surge, clamp((Math.abs(h.speed) - Math.abs(sp0)) / DT / HORSE.brake, -1, 1), 4 * DT);
    // curva com inércia: o giro acelera e desacelera (mais pesado a galope)
    if (h.state !== 'stand') turn = 0;
    h.yawRate = approach(h.yawRate, turn, lerp(9, 4.5, clamp(Math.abs(h.speed) / HORSE.gallop, 0, 1)) * DT);
    h.yaw = wrapAngle(h.yaw + h.yawRate * DT);
    // girando com o focinho ou a garupa contra o muro (a cápsula só cobre o meio do corpo): não gira para dentro dele
    if (h.yaw !== h.prevYaw && h.turnIntoWall()) { h.yaw = h.prevYaw; h.yawRate = 0; }
    // inclina na curva
    h.lean = approach(h.lean, clamp(-h.yawRate * h.speed * 0.035, -0.22, 0.22), 1.5 * DT);
    // cabeça e garupa contra os outros cavalos: segura o giro ou o passo que meteria um corpo no outro
    let mv = h.avoidHorses(h.speed);
    // de cara com outro cavalo e quem monta ainda manda para a frente: desvia a cabeça para o lado (senão os dois
    // ficavam focinho com focinho, cada um segurando o giro do outro, até alguém dar ré)
    if (rider && h.state === 'stand' && target > 0.3 && mv < 0.05 && h.nearGap < HORSE.gap + 0.08) h.yieldTurn(turnRate);
    // a cápsula é um cilindro em pé no meio do corpo: sem isso a cabeça e a garupa entram no muro
    if (mv > 0.01) mv = Math.min(mv, Math.max(0, h.wallDist(1, HORSE.nose + mv * DT + 0.1) - HORSE.nose) / DT);
    else if (mv < -0.01) mv = Math.max(mv, -Math.max(0, h.wallDist(-1, HORSE.rump - mv * DT + 0.1) - HORSE.rump) / DT);
    const f = h.fwd(_f);
    h.vel.x = f.x * mv; h.vel.z = f.z * mv;
    // já sobrepostos (nasceram assim ou o deslize os juntou): afasta devagar
    if (!h.dead && h.overlap > 0) {
      const ps = Math.min(1.5, h.overlap * 5);
      h.vel.x += h.sepX * ps; h.vel.z += h.sepZ * ps;
    }
    if (h.onGround) h.vel.y = Math.min(0, h.vel.y); else h.vel.y += GRAVITY * DT;
    const J = h.host.phys.J, ph = h.host.phys;
    h.tmpVec.Set(h.vel.x, h.onGround ? alongGround(_gn, h.vel.x, h.vel.z) : h.vel.y, h.vel.z);
    h.char.SetLinearVelocity(h.tmpVec);
    h.char.ExtendedUpdate(DT, h.gravity, h.updSettings, ph.bpFilterChar, ph.objFilterChar, ph.bodyFilter, ph.shapeFilter, ph.iface.GetTempAllocator());
    const p = h.char.GetPosition();
    const nx = p.GetX(), ny = p.GetY(), nz = p.GetZ();
    const real = ((nx - h.pos.x) * f.x + (nz - h.pos.z) * f.z) / DT;
    vSet(h.pos, nx, ny, nz);
    h.onGround = h.char.GetGroundState() === J.EGroundState_OnGround;
    // pousou: zera a queda. Sem isso o cavalo ficava empurrando o chão a ~1 m/s para baixo, e o Jolt desviava esse
    // empurrão ao longo da rampa: parado numa ladeira ele descia sozinho (até 65 m em 10 s no vale)
    if (h.onGround && h.vel.y < 0) h.vel.y = 0;
    // bateu num muro a galope: para seco e refuga (quem monta pode cair)
    if (h.state === 'stand' && h.speed > 6 && real < h.speed * 0.35) {
      h.host.emit({ type: 'horse', horse: h.id, what: 'crash', pos: vCopy(v3(), h.pos), speed: h.speed });
      if (rider) rider.balance -= h.speed * 9;
      h.speed = 0;
      h.startRear(false);
    } else if (h.state === 'stand' && Math.abs(real) < Math.abs(h.speed) * 0.5) h.speed = real;
    // andamento e passada
    const sp = Math.abs(h.speed);
    h.gait = h.dead ? 0 : sp < 0.15 ? 0 : sp < 3 ? 1 : sp < 6.2 ? 2 : 3;
    const stride = HORSE_STRIDE[h.gait];
    if (h.gait > 0) {
      const before = h.gaitPhase;
      h.gaitPhase += (sp / stride) * Math.PI * 2 * DT;
      // batida dos cascos (som)
      // passo 4 tempos, trote 2, meio-galope 3, galope 4
      const beats = h.gait === 3 ? (sp > 8 ? 4 : 3) : h.gait === 2 ? 2 : 4;
      if (Math.floor(before / (Math.PI * 2) * beats) !== Math.floor(h.gaitPhase / (Math.PI * 2) * beats)) {
        h.host.emit({ type: 'horse', horse: h.id, what: 'hoof', pos: vCopy(v3(), h.pos), speed: sp });
      }
    }
    if (rider && h.state === 'stand') h.trampleAndPush(rider);
    else h.pushOut();
    h.syncParts();
  }
  private prevButtons = 0;
  /** quanto o corpo invade o de outro cavalo (m, além da folga) e para onde sair */
  private overlap = 0;
  private sepX = 0; private sepZ = 0;

  /** Menor distância (no chão) entre o corpo deste cavalo na pose (x, z, yaw) e o de outro cavalo; a direção de
   *  afastamento do mais próximo fica em _sep. Infinity se não há nenhum perto. */
  private gapAt(x: number, z: number, yaw: number): number {
    _g.x = x; _g.z = z; _g.yaw = yaw;
    this.gapAtG();
    return _g.d;
  }
  /** gapAt com a pose em _g (x, z, yaw) e a resposta em _g.d */
  private gapAtG(): void {
    const x = _g.x, z = _g.z;
    _sc.a = _g.yaw; sinCosOf(_sc);
    const fx = _sc.s, fz = _sc.c;
    _A.x = x - fx * HORSE.rump; _A.z = z - fz * HORSE.rump; _B.x = x + fx * HORSE.nose; _B.z = z + fz * HORSE.nose;
    const ax = _A.x, az = _A.z, bx = _B.x, bz = _B.z;
    // perto o bastante para o corpo real (focinho a até ~1,7 m do centro) chegar no outro
    const near = 1.8 * 2 + HORSE.gap + 0.3;
    let best = Infinity, hyp = false;
    for (const o of this.host.horses) {
      if (o === this || Math.abs(o.pos.y - this.pos.y) > 2) continue;
      const dx = o.pos.x - x, dz = o.pos.z - z;
      if (dx * dx + dz * dz > near * near) continue;
      o.trig();
      const ox = o.fs, oz = o.fc;
      _C.x = o.pos.x - ox * HORSE.rump; _C.z = o.pos.z - oz * HORSE.rump; _E.x = o.pos.x + ox * HORSE.nose; _E.z = o.pos.z + oz * HORSE.nose;
      const cx = _C.x, cz = _C.z, ex = _E.x, ez = _E.z;
      let d: number, sx: number, sz: number;
      // segmentos que se cruzam: distância 0, sai pelo lado oposto ao centro do outro
      const c1 = cross(_A, _B, _C), c2 = cross(_A, _B, _E);
      const c3 = cross(_C, _E, _A), c4 = cross(_C, _E, _B);
      if (((c1 > 0 && c2 < 0) || (c1 < 0 && c2 > 0)) && ((c3 > 0 && c4 < 0) || (c3 < 0 && c4 > 0))) {
        d = 0; sx = -dx; sz = -dz;
      } else {
        // senão o mais perto é sempre uma das quatro pontas contra o outro segmento
        ptSeg(_A, _C, _E); d = _q.d; sx = ax - _q.x; sz = az - _q.z;
        ptSeg(_B, _C, _E);
        if (_q.d < d) { d = _q.d; sx = bx - _q.x; sz = bz - _q.z; }
        ptSeg(_C, _A, _B);
        if (_q.d < d) { d = _q.d; sx = _q.x - cx; sz = _q.z - cz; }
        ptSeg(_E, _A, _B);
        if (_q.d < d) { d = _q.d; sx = _q.x - ex; sz = _q.z - ez; }
      }
      // corpo de verdade (peças sólidas em 3D): o segmento do chão vai só até HORSE.nose, mas a cabeça passa dele
      // (~1,6 m; a galope ~1,7) e entrava no outro. A folga das peças conta como a do chão (0 encostado = HORSE.gap)
      if (!hyp) { this.placeParts(x, this.pos.y, z, fx, fz, _hyp); hyp = true; }
      for (let i = 0; i < HORSE_PARTS.length; i++) {
        const pa = _hyp[i * 2], pb = _hyp[i * 2 + 1];
        for (let j = 0; j < HORSE_PARTS.length; j++) {
          const qa = o.ends[j * 2], qb = o.ends[j * 2 + 1];
          const d3 = Math.sqrt(segSegDistSq(pa, pb, qa, qb, _st)) - HORSE_PARTS[i].r - HORSE_PARTS[j].r - PART_GAP + HORSE.gap;
          if (d3 < d) {
            d = d3;
            const s0 = _st.s, t0 = _st.t;
            sx = pa.x + (pb.x - pa.x) * s0 - qa.x - (qb.x - qa.x) * t0;
            sz = pa.z + (pb.z - pa.z) * s0 - qa.z - (qb.z - qa.z) * t0;
          }
        }
      }
      if (d < best) {
        best = d;
        const l = DM.hypot(sx, sz);
        // centros juntos: para o lado do próprio corpo
        if (l > 1e-5) { _sep.x = sx / l; _sep.z = sz / l; } else { _sep.x = fz; _sep.z = -fx; }
      }
    }
    _g.d = best;
  }

  /** folga até o cavalo mais perto neste passo (Infinity se nenhum perto) e de que lado ele está (+ = à esquerda) */
  private nearGap = Infinity;
  private nearSide = 0;

  /** Bloqueado de frente por outro cavalo: gira a cabeça para longe dele (para a direita se ele está bem na frente),
   *  no giro de parado, só se o giro não aproximar os corpos. */
  private yieldTurn(rate: number) {
    const h = this;
    const dir = h.nearSide > 0.05 ? -1 : h.nearSide < -0.05 ? 1 : -1;
    const g0 = h.gapAt(h.pos.x, h.pos.z, h.yaw);
    const step = rate * 0.6 * DT;
    for (const d of [dir, -dir]) {
      const y = wrapAngle(h.yaw + d * step);
      if (h.gapAt(h.pos.x, h.pos.z, y) >= g0 - 1e-4 && !h.turnsIntoWall(y)) { h.yaw = y; h.yawRate = d * rate * 0.6; return; }
    }
  }

  /** Girar para `yaw` meteria o focinho ou a garupa num muro (e mais do que agora)? */
  private turnsIntoWall(yaw: number): boolean {
    const c1 = this.wallClear(yaw);
    return c1 < HORSE.wallGap && c1 < this.wallClear(this.yaw) - 1e-4;
  }

  /** Segura o giro deste passo e/ou encurta o passo `mv` (m/s ao longo do focinho) se meteriam o corpo no de outro
   *  cavalo. Afastar-se (ou não chegar mais perto) é sempre permitido, então dois cavalos colados conseguem sair. */
  private avoidHorses(mv: number): number {
    const h = this;
    h.nearGap = Infinity;
    if (h.host.horses.length < 2) { h.overlap = 0; return mv; }
    const G = HORSE.gap;
    const g0 = h.gapAt(h.pos.x, h.pos.z, h.prevYaw);
    h.nearGap = g0;
    if (g0 < Infinity) {
      // de que lado está o cavalo mais perto (o afastamento aponta dele para cá: o lado é o oposto)
      h.nearSide = -(_sep.x * DM.cos(h.prevYaw) - _sep.z * DM.sin(h.prevYaw));
    }
    h.overlap = g0 < G - 0.02 ? G - g0 : 0;
    h.sepX = _sep.x; h.sepZ = _sep.z;
    _ok.g0 = g0;
    _ok.yaw = h.yaw; _ok.m = mv;
    if (h.fits()) return mv;
    const turned = h.yaw !== h.prevYaw;
    // o giro é que mete a cabeça no outro: segue reto
    _ok.yaw = h.prevYaw; _ok.m = mv;
    if (turned && h.fits()) { h.yaw = h.prevYaw; h.yawRate = 0; return mv; }
    _ok.yaw = h.yaw; _ok.m = 0;
    if (turned && !h.fits()) { h.yaw = h.prevYaw; h.yawRate = 0; }
    // anda só até encostar
    let lo = 0, hi = 1;
    for (let i = 0; i < 5; i++) { const t = (lo + hi) / 2; _ok.yaw = h.yaw; _ok.m = mv * t; if (h.fits()) lo = t; else hi = t; }
    return mv * lo;
  }

  /** O passo _ok.m (m/s) virado para _ok.yaw deixa folga (ou não chega mais perto que _ok.g0)? */
  private fits(): boolean {
    const h = this, yaw = _ok.yaw, m = _ok.m;
    _sc.a = yaw; sinCosOf(_sc);
    _g.x = h.pos.x + _sc.s * m * DT; _g.z = h.pos.z + _sc.c * m * DT; _g.yaw = yaw;
    h.gapAtG();
    const g = _g.d;
    return g >= HORSE.gap || g >= _ok.g0 - 1e-4;
  }

  /** O giro deste passo mete o focinho ou a garupa num muro (e mais do que antes do giro)? */
  private turnIntoWall(): boolean {
    const c1 = this.wallClear(this.yaw);
    if (c1 >= HORSE.wallGap) return false;
    return c1 < this.wallClear(this.prevYaw) - 1e-4;
  }

  /** Folga do focinho e da garupa até o muro mais próximo, com o cavalo virado para `yaw`. */
  private wallClear(yaw: number): number {
    const m = 0.3;
    return Math.min(this.wallDist(1, HORSE.nose + m, yaw) - HORSE.nose, this.wallDist(-1, HORSE.rump + m, yaw) - HORSE.rump);
  }

  /** Distância até um muro (superfície quase vertical: duas alturas batem juntas; encosta não conta) à frente
   *  (dir 1) ou atrás (dir −1), até `max`. Infinity se livre. Olha na altura do peito (muros, casas) e na das
   *  canelas (cercas e caixas baixas, que a altura do peito não pega: sem isso a cabeça e o peito passavam pela cerca). */
  private wallDist(dir: number, max: number, yaw = this.yaw): number {
    return Math.min(this.wallAt(dir, max, yaw, 1.0, 1.55), this.wallAt(dir, max, yaw, 0.5, 0.8));
  }

  private wallAt(dir: number, max: number, yaw: number, y0: number, y1: number): number {
    const f = vSet(_f, DM.sin(yaw), 0, DM.cos(yaw)), ph = this.host.phys;
    vSet(_r1, f.x * dir * max, 0, f.z * dir * max);
    const a = ph.rayStatic(vSet(_r0, this.pos.x, this.pos.y + y0, this.pos.z), _r1);
    if (a < 0) return Infinity;
    const b = ph.rayStatic(vSet(_r0, this.pos.x, this.pos.y + y1, this.pos.z), _r1);
    if (b < 0 || Math.abs(a - b) * max > 0.35 * (y1 - y0) / 0.55) return Infinity;
    return Math.min(a, b) * max;
  }

  startRear(byRider: boolean) {
    if (this.dead) return;
    this.state = 'rear'; this.stateT = 0; this.rearHit = false;
    if (byRider) this.stamina = Math.max(0, this.stamina - HORSE.rearCost);
    this.host.emit({ type: 'horse', horse: this.id, what: 'neigh', pos: vCopy(v3(), this.pos), speed: 0 });
  }

  /** Patas da frente descendo: derruba quem estiver logo à frente. */
  private hooves() {
    const f = this.fwd(_f);
    const fx = this.pos.x + f.x * 1.25, fz = this.pos.z + f.z * 1.25;
    for (const k of this.host.knights) {
      if (k.dead || k.id === this.rider || k.mount >= 0) continue;
      // as patas de quem monta poupam os aliados dele
      const r = this.rider >= 0 ? this.host.knights[this.rider] : null;
      if ((r && k.isAlly(r)) || k.invulnerable) continue; // aliados, e a cambalhota escapa do coice
      const dx = k.pos.x - fx, dz = k.pos.z - fz;
      if (dx * dx + dz * dz > 1.15 * 1.15 || Math.abs(k.pos.y - this.pos.y) > 1.2) continue;
      vSet(_d, f.x, -0.3, f.z);
      this.host.horseStrike(this, k, 9, _d, 1.5);
      if (!k.dead) k.thrown(vSet(_d, f.x, 0, f.z), 3.2);
    }
    this.host.emit({ type: 'horse', horse: this.id, what: 'stomp', pos: v3(fx, this.pos.y, fz), speed: 9 });
  }

  /** Corpo do cavalo como segmento (de trás para a frente) no chão. */
  private segDist(x: number, z: number): { d: number; s: number } {
    const f = this.fwd(_f);
    const ax = this.pos.x - f.x * 0.95, az = this.pos.z - f.z * 0.95;
    const L = 2.05;
    const s = clamp(((x - ax) * f.x + (z - az) * f.z) / L, 0, 1);
    const px = ax + f.x * L * s, pz = az + f.z * L * s;
    return { d: DM.hypot(x - px, z - pz), s };
  }

  /** A galope atropela; devagar só empurra para o lado. */
  private trampleAndPush(rider: Knight) {
    const f = this.fwd(_f);
    this.partsPose();
    for (const k of this.host.knights) {
      if (k.dead || k === rider || k.mount >= 0 || k.state === 'dead') continue;
      if (Math.abs(k.pos.y - this.pos.y) > 1.5) continue;
      const { d, s } = this.segDist(k.pos.x, k.pos.z);
      const r = 0.36 + 0.3;
      if (d > r + 0.8) continue;
      // atropelo: o peito, o pescoço ou a cabeça chegam na cápsula de quem está na frente. O corpo é sólido (empurra a
      // cápsula antes de o centro dela chegar perto do eixo), então a conta é pela folga até as peças, com o que o
      // cavalo anda em dois passos. Quem rola na hora certa (invulnerável) escapa; só é empurrado
      const fast = this.speed > HORSE.trample && s > 0.55;
      if (fast && this.gapTo(k) < 0.12 + this.speed * DT * 2 && k.state !== 'down' && !k.invulnerable && !this.trampled.has(k.id) && !k.isAlly(rider)) {
        this.trampled.set(k.id, 1.2);
        // joga para a frente e para o lado de onde estava
        const side = (k.pos.x - this.pos.x) * f.z - (k.pos.z - this.pos.z) * f.x;
        const sg = side >= 0 ? 1 : -1;
        vSet(_d, f.x + f.z * sg * 0.6, 0.15, f.z - f.x * sg * 0.6);
        const l = DM.hypot(_d.x, _d.z); _d.x /= l; _d.z /= l;
        this.host.horseStrike(this, k, this.speed * 1.45, _d, 1.2 + this.speed * 0.06);
        if (!k.dead) k.thrown(vSet(v3(), _d.x, 0, _d.z), 2 + this.speed * 0.45);
        this.speed *= 0.82;
        this.host.emit({ type: 'horse', horse: this.id, what: 'trample', pos: vCopy(v3(), k.pos), speed: this.speed });
      } else if (d < r) this.pushKnight(k, d, r);
    }
  }

  /** Folga (m) entre a cápsula de andar do cavaleiro e a peça sólida mais perto (pontas de partsPose; < 0 = encostou). */
  private gapTo(k: Knight): number {
    vSet(_r0, k.pos.x, k.pos.y + 0.3, k.pos.z); vSet(_r1, k.pos.x, k.pos.y + 1.5, k.pos.z);
    let g = Infinity;
    for (let i = 0; i < HORSE_PARTS.length; i++) {
      const d = Math.sqrt(segSegDistSq(_r0, _r1, this.ends[i * 2], this.ends[i * 2 + 1], _st)) - HORSE_PARTS[i].r - 0.3;
      if (d < g) g = d;
    }
    return g;
  }

  private pushOut() {
    for (const k of this.host.knights) {
      if (k.dead || k.mount >= 0 || k.id === this.rider) continue;
      if (Math.abs(k.pos.y - this.pos.y) > 1.5) continue;
      const r = (this.dead ? 0.3 : 0.36) + 0.3;
      const { d } = this.segDist(k.pos.x, k.pos.z);
      if (d < r) this.pushKnight(k, d, r);
    }
  }

  private pushKnight(k: Knight, d: number, r: number) {
    const f = this.fwd(_f);
    const { s } = this.segDist(k.pos.x, k.pos.z);
    const ax = this.pos.x - f.x * 0.95 + f.x * 2.05 * s, az = this.pos.z - f.z * 0.95 + f.z * 2.05 * s;
    let dx = k.pos.x - ax, dz = k.pos.z - az;
    const l = DM.hypot(dx, dz);
    if (l < 1e-4) { dx = f.z; dz = -f.x; } else { dx /= l; dz /= l; }
    const pen = r - d;
    k.push.x += dx * pen * 10; k.push.z += dz * pen * 10;
  }

  /** Golpe no cavalo. Devolve true se morreu agora. */
  hurt(dmg: number, rng: Rng): boolean {
    if (this.dead) return false;
    this.hp -= dmg;
    this.hurtT = this.time;
    if (this.hp <= 0) { this.die(rng); return true; }
    this.host.emit({ type: 'horse', horse: this.id, what: dmg > 18 ? 'scream' : 'hurt', pos: vCopy(v3(), this.pos), speed: dmg });
    // dor forte: refuga e empina
    if (dmg > 22 && this.state === 'stand' && rng.next() < 0.4) this.startRear(false);
    return false;
  }

  die(rng: Rng) {
    if (this.dead) return;
    const sp = this.speed;
    this.state = 'dead'; this.stateT = 0; this.hp = 0; this.speed *= 0.3;
    this.fallSide = rng.next() < 0.5 ? -1 : 1;
    this.host.emit({ type: 'horse', horse: this.id, what: 'death', pos: vCopy(v3(), this.pos), speed: 0 });
    this.throwRider(sp);
  }

  /** Cavalo morreu com alguém na sela: quem estava montado é jogado para o lado contrário da queda (e para a
   *  frente, com o embalo); quem só subia volta para o chão; quem já descia termina de descer. */
  private throwRider(speed: number) {
    const r = this.rider >= 0 ? this.host.knights[this.rider] : null;
    if (!r || r.dead || r.mount !== this.id) return;
    if (r.mountDir < 0) return;
    if (r.mountDir > 0) { r.mountDir = -1; return; }
    const f = this.fwd(_f), s = -this.fallSide;
    const sp = Math.max(0, speed);
    vSet(_d, f.z * s + f.x * sp * 0.12, 0, -f.x * s + f.z * sp * 0.12);
    const l = DM.hypot(_d.x, _d.z) || 1;
    r.thrown(vSet(_d, _d.x / l, 0, _d.z / l), 1.6 + sp * 0.35);
  }

  /** Onde descer: pela esquerda do cavalo; com muro (ou árvore) ali, pela direita; senão por trás. Pé no chão de
   *  lá (encosta). Devolve false se não houver lado livre (quem monta fica na sela). */
  sideGround(out: V3): boolean {
    const f = this.fwd(_f), ph = this.host.phys;
    const sides = [[f.z, -f.x, 1.0], [-f.z, f.x, 1.0], [-f.x, -f.z, 1.9]];
    for (const [dx, dz, d] of sides) {
      // caminho do corpo até o ponto, na altura da canela e do peito, com folga do raio da cápsula
      const reach = d + 0.38;
      let blocked = false;
      for (const y of [0.35, 1.1]) {
        if (ph.rayStatic(vSet(_r0, this.pos.x, this.pos.y + y, this.pos.z), vSet(_r1, dx * reach, 0, dz * reach)) >= 0) { blocked = true; break; }
      }
      if (blocked) continue;
      const x = this.pos.x + dx * d, z = this.pos.z + dz * d;
      const gy = ph.groundHeight(x, z, this.pos.y + 1.2, this.pos.y - 9);
      if (gy < this.pos.y - 1.2) continue; // barranco
      vSet(out, x, gy + 0.05, z);
      return true;
    }
    return false;
  }

  dispose() {
    for (const b of this.parts) this.host.phys.removeBody(b);
    this.parts.length = 0;
    this.host.horseVsHorse.Remove(this.char);
    const J = this.host.phys.J;
    J.destroy(this.char); J.destroy(this.updSettings); J.destroy(this.gravity); J.destroy(this.tmpVec);
  }
}
