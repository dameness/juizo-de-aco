// Cavalo de guerra: cápsula de locomoção própria (CharacterVirtual), dirigido pelo InputFrame de quem monta.
// Andar, trote e galope (Shift, gasta o fôlego do cavalo); empinar (Espaço) com coice das patas da frente;
// atropelar quem estiver na frente no galope; tomar golpes, refugar e derrubar o cavaleiro; morrer.
// Determinístico: só usa o rng da sim e o passo fixo.
import type JoltNS from 'jolt-physics/wasm-compat';
import { DT, GRAVITY } from './constants.ts';
import { BTN, type InputFrame } from './input.ts';
import { DEG, approach, clamp, lerp, smoothstep, v3, vCopy, vSet, wrapAngle, type V3 } from './math.ts';
import type { PhysicsWorld } from './physics/jolt.ts';
import type { SimEvent } from './events.ts';
import type { Rng } from './rng.ts';
import type { Knight } from './knight/knight.ts';
import { DM, sinCosOf } from './dmath.ts';
import { widenNumbers } from './shapes.ts';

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
    widenNumbers(this); // ver shapes.ts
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
    h.tmpVec.Set(h.vel.x, h.vel.y, h.vel.z);
    h.char.SetLinearVelocity(h.tmpVec);
    h.char.ExtendedUpdate(DT, h.gravity, h.updSettings, ph.bpFilterChar, ph.objFilterChar, ph.bodyFilter, ph.shapeFilter, ph.iface.GetTempAllocator());
    const p = h.char.GetPosition();
    const nx = p.GetX(), ny = p.GetY(), nz = p.GetZ();
    const real = ((nx - h.pos.x) * f.x + (nz - h.pos.z) * f.z) / DT;
    vSet(h.pos, nx, ny, nz);
    h.onGround = h.char.GetGroundState() === J.EGroundState_OnGround;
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
    const near = HORSE.nose * 2 + HORSE.gap + 0.5;
    let best = Infinity;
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
    for (const k of this.host.knights) {
      if (k.dead || k === rider || k.mount >= 0 || k.state === 'dead') continue;
      if (Math.abs(k.pos.y - this.pos.y) > 1.5) continue;
      const { d, s } = this.segDist(k.pos.x, k.pos.z);
      const r = 0.36 + 0.3;
      if (d > r) continue;
      // quem rola na hora certa (invulnerável) escapa do atropelo; só é empurrado
      if (this.speed > HORSE.trample && s > 0.55 && k.state !== 'down' && !k.invulnerable && !this.trampled.has(k.id) && !k.isAlly(rider)) {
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
      } else this.pushKnight(k, d, r);
    }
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
    this.host.horseVsHorse.Remove(this.char);
    const J = this.host.phys.J;
    J.destroy(this.char); J.destroy(this.updSettings); J.destroy(this.gravity); J.destroy(this.tmpVec);
  }
}
