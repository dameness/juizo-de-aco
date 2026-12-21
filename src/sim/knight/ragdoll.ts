// Ragdoll ativo: um corpo Jolt por osso, juntas SwingTwist com motores de posição que perseguem a pose fantasma.
// A pelve é carregada até o alvo (cápsula + animação) por uma mola de velocidade. Força 0 = ragdoll total.
import type JoltNS from 'jolt-physics/wasm-compat';
import { BONES, BONE_COUNT, B, GRIP_LOCAL, subtree } from '../skeleton.ts';
import {
  q4, qConj, qFromAxisAngle, qFromTo, qMul, qNorm, qRot, qToRotVec, v3, vAdd, vNorm, vSub, type Q4, type V3,
} from '../math.ts';
import { L_BODY, L_DEBRIS, L_LIMB, type JBody, type PhysicsWorld } from '../physics/jolt.ts';
import type { WorldPose } from '../anim/pose.ts';
import { HEATER_RC, shieldMount } from './shield.ts';
import { SHIELDS, type ShieldTypeId } from '../data.ts';
import { DT } from '../constants.ts';

export interface SwordShapeDef {
  bladeLength: number; bladeWidth: number; gripLength: number; guardWidth: number; mass: number;
  /** besta: a arma vai girada 180° em X em volta da empunhadura (mão por baixo da coronha): a coronha sai em −Z */
  flip?: boolean;
}

const _a = v3(), _b = v3(), _q = q4(), _q2 = q4(), _rv = v3(), _rv2 = v3();

// Temporários do Jolt para argumentos que ele copia (posição, giro, eixos): um `new` por chamada ficava para sempre no
// heap WASM, que tem tamanho fixo (refazer ragdolls e trocar de arma acabava em "Aborted(OOM)" numa sessão longa).
let _jv: JoltNS.Vec3 | null = null, _jq: JoltNS.Quat | null = null, _jr: JoltNS.RVec3 | null = null;
const jv = (J: any, x: number, y: number, z: number): JoltNS.Vec3 => { (_jv ??= new J.Vec3()).Set(x, y, z); return _jv!; };
const jq = (J: any, x: number, y: number, z: number, w: number): JoltNS.Quat => { (_jq ??= new J.Quat()).Set(x, y, z, w); return _jq!; };
const jr = (J: any, x: number, y: number, z: number): JoltNS.RVec3 => { (_jr ??= new J.RVec3()).Set(x, y, z); return _jr!; };

/** Cria a forma de uma cápsula entre a e b (referencial do osso). */
function capsuleShape(J: any, a: V3, b: V3, r: number): JoltNS.ShapeSettings {
  const d = vSub(v3(), b, a);
  const len = Math.sqrt(d.x * d.x + d.y * d.y + d.z * d.z);
  const mid = v3((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
  const rot = qFromTo(q4(), v3(0, 1, 0), vNorm(v3(), d));
  const inner = new J.CapsuleShapeSettings(Math.max(0.005, len / 2), r);
  return new J.RotatedTranslatedShapeSettings(jv(J, mid.x, mid.y, mid.z), jq(J, rot.x, rot.y, rot.z, rot.w), inner);
}

/** Forma da mão com a espada: punho fechado + lâmina + guarda + pomo, no referencial da mão (lâmina em +Z a partir do punho). */
export function handSwordShape(J: any, sword: SwordShapeDef | null, reversed = false, withHand = true): JoltNS.ShapeSettings {
  const hb = BONES[B.HandR];
  const hand = capsuleShape(J, hb.capA, hb.capB, hb.radius);
  if (!sword) return hand;
  const cs = new J.StaticCompoundShapeSettings();
  const g = GRIP_LOCAL;
  if (withHand) cs.AddShape(jv(J, 0, 0, 0), jq(J, 0, 0, 0, 1), hand, 0);
  else {
    J.destroy(hand);
    // empunhadura (cabo) para a arma solta
    const grip = new J.BoxShapeSettings(jv(J, 0.014, 0.014, Math.max(0.03, (sword.gripLength + 0.07) / 2 - 0.02)), 0.005);
    cs.AddShape(jv(J, g.x, g.y, g.z + (0.07 - sword.gripLength) / 2), jq(J, 0, 0, 0, 1), grip, 0);
  }
  const bl = sword.bladeLength;
  // posições ao longo de Z no modo normal; invertido (mordschlag) espelha: z' = S - z, mão a 0,2 m da ponta
  const S = bl - 0.13;
  const Z = (z: number) => (reversed ? S - z : sword.flip ? -z : z);
  // lâmina: caixa fina; meio a partir da guarda
  const blade = new J.BoxShapeSettings(jv(J, 0.008, sword.bladeWidth / 2, bl / 2), 0.003);
  cs.AddShape(jv(J, g.x, g.y, g.z + Z(BLADE_START + bl / 2)), jq(J, 0, 0, 0, 1), blade, 0);
  // guarda (cruz)
  const guard = new J.BoxShapeSettings(jv(J, 0.012, sword.guardWidth / 2, 0.012), 0.004);
  cs.AddShape(jv(J, g.x, g.y, g.z + Z(GUARD_Z)), jq(J, 0, 0, 0, 1), guard, 0);
  // pomo
  cs.AddShape(jv(J, g.x, g.y, g.z + Z(-sword.gripLength + 0.02)), jq(J, 0, 0, 0, 1), new J.SphereShapeSettings(0.028), 0);
  return cs;
}

/** Parte do peso do escudo que vai no corpo da mão esquerda (o resto conta no peso do cavaleiro): com o peso
 *  inteiro na ponta do braço o motor do ombro não segurava a guarda. */
export const SHIELD_HAND_MASS = 0.3;

/** Mão esquerda com o escudo: punho + disco (broquel) ou duas caixas (escudo grande: corpo e ponta), no referencial
 *  da mão, na mesma montagem do visual (shield.ts). A lâmina que bate nele para de verdade. */
export function handShieldShape(J: any, type: ShieldTypeId | null): JoltNS.ShapeSettings {
  const hb = BONES[B.HandL];
  const hand = capsuleShape(J, hb.capA, hb.capB, hb.radius);
  if (!type) return hand;
  const cs = new J.StaticCompoundShapeSettings();
  cs.AddShape(jv(J, 0, 0, 0), jq(J, 0, 0, 0, 1), hand, 0);
  const m = shieldMount(type);
  const add = (shape: JoltNS.ShapeSettings, c: V3, rot: Q4) => {
    const p = qRot(v3(), m.rot, c);
    const q = qMul(q4(), m.rot, rot);
    cs.AddShape(jv(J, m.origin.x + p.x, m.origin.y + p.y, m.origin.z + p.z), jq(J, q.x, q.y, q.z, q.w), shape, 0);
  };
  if (type === 'buckler') {
    // disco: cilindro com o eixo (Y) na frente do escudo (X)
    add(new J.CylinderShapeSettings(0.025, SHIELDS.buckler.radius ?? 0.18, 0.005), v3(0.015, 0, 0), qFromAxisAngle(q4(), 0, 0, 1, -Math.PI / 2));
  } else {
    const W = SHIELDS.heater.width ?? 0.62, H = SHIELDS.heater.height ?? 0.94;
    // a face é curva: a caixa fica atrás do meio da face e grossa o bastante para cobrir as bordas
    const sag = (W / 2) * (W / 2) / (2 * HEATER_RC);
    add(new J.BoxShapeSettings(jv(J, 0.02 + sag / 2, W / 2 - 0.02, 0.27), 0.01), v3(-sag / 2 - 0.01, 0, -0.29), q4());
    add(new J.BoxShapeSettings(jv(J, 0.02 + sag / 3, W / 4, 0.17), 0.01), v3(-sag / 3 - 0.01, 0, -(H - 0.2)), q4());
  }
  return cs;
}

/** Geometria da espada no referencial da mão (modo normal): lâmina começa em z = 0,07 e a guarda em 0,055. */
export const BLADE_START = 0.07;
export const GUARD_Z = 0.055;

export interface RagdollOpts {
  groupId: number;
  /** Massa extra (armadura) por osso, kg. */
  extraMass: number[];
  sword: SwordShapeDef | null;
  /** escudo no braço esquerdo (forma física na mão esquerda) */
  shield?: ShieldTypeId | null;
}

const LEG_BONES = [B.ThighR, B.ShinR, B.FootR, B.ThighL, B.ShinL, B.FootL];

export class Ragdoll {
  readonly bodies: JBody[] = [];
  readonly constraints: (JoltNS.SwingTwistConstraint | null)[] = [];
  /** Força do motor por osso (0..1), multiplicada pela força global. */
  readonly boneStrength = new Float32Array(BONE_COUNT).fill(1);
  /** Força global dos motores 0..1. */
  strength = 1;
  /** Força da mola da pelve 0..1. */
  pelvisDrive = 1;
  private lastMotorScale = new Float32Array(BONE_COUNT).fill(-1);
  private readonly J: any;
  readonly mass: number[] = [];
  private tq: JoltNS.Quat;
  private tv: JoltNS.Vec3;
  private tv2: JoltNS.Vec3;
  severed = new Uint8Array(BONE_COUNT);

  private phys: PhysicsWorld;
  readonly opts: RagdollOpts;
  constructor(phys: PhysicsWorld, opts: RagdollOpts, pose: WorldPose) {
    this.phys = phys; this.opts = opts;
    const J = (this.J = phys.J);
    this.tq = new J.Quat(); this.tv = new J.Vec3(); this.tv2 = new J.Vec3();
    // 1) corpos na pose de repouso transladada para a posição da pelve atual (constraints são criadas no repouso)
    const base = pose.pos[B.Pelvis];
    const restPos: V3[] = [];
    for (let i = 0; i < BONE_COUNT; i++) {
      const bd = BONES[i];
      const p = bd.parent < 0 ? v3(base.x, base.y, base.z) : vAdd(v3(), restPos[bd.parent], bd.offset);
      restPos.push(p);
      const shapeSettings = i === B.HandR ? handSwordShape(J, opts.sword) : i === B.HandL && opts.shield ? handShieldShape(J, opts.shield) : capsuleShape(J, bd.capA, bd.capB, bd.radius);
      const shape = shapeSettings.Create().Get();
      const cs = new J.BodyCreationSettings(shape, jr(J, p.x, p.y, p.z), jq(J, 0, 0, 0, 1), J.EMotionType_Dynamic, L_BODY);
      const m = bd.mass + (opts.extraMass[i] ?? 0) + (i === B.HandR && opts.sword ? opts.sword.mass : 0) + (i === B.HandL && opts.shield ? SHIELDS[opts.shield].mass * SHIELD_HAND_MASS : 0);
      this.mass.push(m);
      cs.mOverrideMassProperties = J.EOverrideMassProperties_CalculateInertia;
      cs.mMassPropertiesOverride.mMass = m;
      cs.mFriction = 0.6;
      cs.mRestitution = 0.05;
      cs.mLinearDamping = 0.05;
      cs.mAngularDamping = 0.15;
      cs.mMaxAngularVelocity = 40;
      cs.mMaxLinearVelocity = 60;
      cs.mAllowSleeping = false; // cavaleiro vivo nunca dorme (dormir e acordar dá solavanco)
      cs.mMotionQuality = i === B.HandR || (i === B.HandL && opts.shield) ? J.EMotionQuality_LinearCast : J.EMotionQuality_Discrete;
      const cg = new J.CollisionGroup(phys.groupFilter, opts.groupId, i);
      cs.mCollisionGroup = cg;
      J.destroy(cg);
      const body = phys.bi.CreateBody(cs);
      J.destroy(cs);
      // o corpo já segura a forma: as configurações (que guardavam uma referência a ela) podem ir
      J.destroy(shapeSettings);
      phys.bi.AddBody(body.GetID(), J.EActivation_Activate);
      phys.owners.set(body.GetID().GetIndexAndSequenceNumber(), { kind: 'knight', id: opts.groupId, part: i });
      this.bodies.push(body);
    }
    // 2) juntas
    for (let i = 0; i < BONE_COUNT; i++) {
      const bd = BONES[i];
      if (!bd.joint) { this.constraints.push(null); continue; }
      const jd = bd.joint;
      const s = new J.SwingTwistConstraintSettings();
      s.mSpace = J.EConstraintSpace_WorldSpace;
      const jp = restPos[i];
      s.mPosition1 = jr(J, jp.x, jp.y, jp.z);
      s.mPosition2 = jr(J, jp.x, jp.y, jp.z);
      const normalAxis = v3(
        jd.twistAxis.y * jd.planeAxis.z - jd.twistAxis.z * jd.planeAxis.y,
        jd.twistAxis.z * jd.planeAxis.x - jd.twistAxis.x * jd.planeAxis.z,
        jd.twistAxis.x * jd.planeAxis.y - jd.twistAxis.y * jd.planeAxis.x,
      );
      const rc = qMul(q4(),
        qFromAxisAngle(q4(), normalAxis.x, normalAxis.y, normalAxis.z, ((jd.centerNormalDeg ?? 0) * Math.PI) / 180),
        qFromAxisAngle(q4(), jd.planeAxis.x, jd.planeAxis.y, jd.planeAxis.z, (jd.centerDeg * Math.PI) / 180));
      const t1 = qRot(v3(), rc, jd.twistAxis), p1 = qRot(v3(), rc, jd.planeAxis);
      s.mTwistAxis1 = jv(J, t1.x, t1.y, t1.z);
      s.mPlaneAxis1 = jv(J, p1.x, p1.y, p1.z);
      s.mTwistAxis2 = jv(J, jd.twistAxis.x, jd.twistAxis.y, jd.twistAxis.z);
      s.mPlaneAxis2 = jv(J, jd.planeAxis.x, jd.planeAxis.y, jd.planeAxis.z);
      // No Jolt, NormalHalfCone limita a rotação EM TORNO do eixo do plano (o twist gira no plano twist×normal)
      // e PlaneHalfCone limita a rotação em torno do eixo normal. Aqui planeConeDeg = rotação em torno de planeAxis.
      s.mNormalHalfConeAngle = (jd.planeConeDeg * Math.PI) / 180;
      s.mPlaneHalfConeAngle = (jd.normalConeDeg * Math.PI) / 180;
      s.mTwistMinAngle = (jd.twistMinDeg * Math.PI) / 180;
      s.mTwistMaxAngle = (jd.twistMaxDeg * Math.PI) / 180;
      s.mMaxFrictionTorque = 0.5;
      s.mNumVelocityStepsOverride = 16;
      s.mNumPositionStepsOverride = 4;
      for (const ms of [s.mSwingMotorSettings, s.mTwistMotorSettings]) {
        ms.mSpringSettings.mFrequency = jd.freq;
        ms.mSpringSettings.mDamping = 1;
        ms.mMaxTorqueLimit = jd.torque;
        ms.mMinTorqueLimit = -jd.torque;
      }
      const c = J.castObject(s.Create(this.bodies[bd.parent], this.bodies[i]), J.SwingTwistConstraint) as JoltNS.SwingTwistConstraint;
      J.destroy(s);
      phys.system.AddConstraint(c);
      c.SetSwingMotorState(J.EMotorState_Position);
      c.SetTwistMotorState(J.EMotorState_Position);
      this.constraints.push(c);
    }
    // 3) leva os corpos para a pose atual
    this.teleport(pose);
  }

  /** Posiciona todos os corpos na pose dada, zerando velocidades (ou usando vel). */
  teleport(pose: WorldPose, vel?: V3) {
    const J = this.J;
    for (let i = 0; i < BONE_COUNT; i++) {
      const p = pose.pos[i], r = pose.rot[i];
      const id = this.bodies[i].GetID();
      this.phys.bi.SetPositionAndRotation(id, this.phys.rvec(p.x, p.y, p.z), this.phys.quat(r), J.EActivation_Activate);
      this.tv.Set(vel?.x ?? 0, vel?.y ?? 0, vel?.z ?? 0);
      this.tv2.Set(0, 0, 0);
      this.phys.bi.SetLinearAndAngularVelocity(id, this.tv, this.tv2);
    }
  }

  /** Lê as transformações reais dos corpos. */
  read(out: WorldPose) {
    for (let i = 0; i < BONE_COUNT; i++) {
      const b = this.bodies[i];
      const p = b.GetPosition(), r = b.GetRotation();
      const o = out.pos[i], q = out.rot[i];
      o.x = p.GetX(); o.y = p.GetY(); o.z = p.GetZ();
      q.x = r.GetX(); q.y = r.GetY(); q.z = r.GetZ(); q.w = r.GetW();
    }
  }

  linVel(i: number, out: V3): V3 {
    const v = this.bodies[i].GetLinearVelocity();
    out.x = v.GetX(); out.y = v.GetY(); out.z = v.GetZ();
    return out;
  }

  /** Velocidade de um ponto (mundo) preso ao corpo i. */
  pointVel(i: number, p: V3, out: V3): V3 {
    const b = this.bodies[i];
    const v = b.GetLinearVelocity(), w = b.GetAngularVelocity(), c = b.GetCenterOfMassPosition();
    const rx = p.x - c.GetX(), ry = p.y - c.GetY(), rz = p.z - c.GetZ();
    const wx = w.GetX(), wy = w.GetY(), wz = w.GetZ();
    out.x = v.GetX() + wy * rz - wz * ry;
    out.y = v.GetY() + wz * rx - wx * rz;
    out.z = v.GetZ() + wx * ry - wy * rx;
    return out;
  }

  /**
   * Antes do passo físico: motores perseguem as rotações locais do fantasma; pelve vai ao alvo.
   * @param local rotações locais da pose alvo (repouso = identidade)
   * @param pelvisTarget transformação de mundo alvo da pelve
   * @param feedVel velocidade de mundo da cápsula (feed-forward)
   */
  drive(local: Q4[], pelvisTarget: { pos: V3; rot: Q4 }, feedVel: V3, current: WorldPose, feedAng?: V3) {
    const J = this.J;
    const st = this.strength;
    for (let i = 1; i < BONE_COUNT; i++) {
      const c = this.constraints[i];
      if (!c || this.severed[i]) continue;
      const s = st * this.boneStrength[i];
      // atualiza limites de torque só quando muda bastante (cada chamada WASM custa)
      const scale = Math.round(s * 40) / 40;
      if (scale !== this.lastMotorScale[i]) {
        this.lastMotorScale[i] = scale;
        const jd = BONES[i].joint!;
        const tq = jd.torque * scale;
        const sw = c.GetSwingMotorSettings(), tw = c.GetTwistMotorSettings();
        sw.mMaxTorqueLimit = tq; sw.mMinTorqueLimit = -tq;
        tw.mMaxTorqueLimit = tq; tw.mMinTorqueLimit = -tq;
        const f = scale > 0.02 ? jd.freq * (0.35 + 0.65 * scale) : 1;
        sw.mSpringSettings.mFrequency = f; tw.mSpringSettings.mFrequency = f;
        const mode = scale > 0.01 ? J.EMotorState_Position : J.EMotorState_Off;
        c.SetSwingMotorState(mode); c.SetTwistMotorState(mode);
        // compensação de gravidade proporcional à força: músculo firme segura o peso; golpeado, o membro cede
        this.phys.bi.SetGravityFactor(this.bodies[i].GetID(), 1 - 0.85 * scale);
      }
      if (scale > 0.01) {
        const q = local[i];
        this.tq.Set(q.x, q.y, q.z, q.w);
        c.SetTargetOrientationBS(this.tq);
      }
    }
    // pelve: mola de velocidade
    const pd = this.pelvisDrive;
    if (pd > 0.001) {
      const body = this.bodies[B.Pelvis];
      const cp = current.pos[B.Pelvis], cr = current.rot[B.Pelvis];
      const k = 0.55; // fração do erro corrigida por passo
      const lv = body.GetLinearVelocity(), av = body.GetAngularVelocity();
      const tx = (pelvisTarget.pos.x - cp.x) * k / DT + feedVel.x;
      const ty = (pelvisTarget.pos.y - cp.y) * k / DT + feedVel.y;
      const tz = (pelvisTarget.pos.z - cp.z) * k / DT + feedVel.z;
      const blend = Math.min(1, pd);
      this.tv.Set(lv.GetX() + (tx - lv.GetX()) * blend, lv.GetY() + (ty - lv.GetY()) * blend, lv.GetZ() + (tz - lv.GetZ()) * blend);
      // rotação
      qMul(_q, pelvisTarget.rot, qConj(_q2, cr));
      qNorm(_q, _q);
      qToRotVec(_rv, _q);
      const kr = 0.45;
      const wx = (_rv.x * kr) / DT + (feedAng?.x ?? 0), wy = (_rv.y * kr) / DT + (feedAng?.y ?? 0), wz = (_rv.z * kr) / DT + (feedAng?.z ?? 0);
      this.tv2.Set(av.GetX() + (wx - av.GetX()) * blend, av.GetY() + (wy - av.GetY()) * blend, av.GetZ() + (wz - av.GetZ()) * blend);
      this.phys.bi.SetLinearAndAngularVelocity(body.GetID(), this.tv, this.tv2);
    }
  }

  /**
   * Assistência de corpo inteiro (mão de deus): cada corpo persegue sua transformação de mundo no fantasma.
   * Usada em manobras que os motores locais sozinhos não fazem (cambalhota, levantar).
   */
  assistAll(ghost: WorldPose, prevGhost: WorldPose, gain: number, current: WorldPose) {
    if (gain <= 0.001) return;
    const k = 0.35, kr = 0.3;
    for (let i = 1; i < BONE_COUNT; i++) {
      if (this.severed[i]) continue;
      const b = this.bodies[i];
      const cp = current.pos[i], gp = ghost.pos[i], pp = prevGhost.pos[i];
      // cada Get* lido uma vez (devolve número: cada chamada não embutida era um objeto a mais)
      const lv = b.GetLinearVelocity(), av = b.GetAngularVelocity();
      const lx = lv.GetX(), ly = lv.GetY(), lz = lv.GetZ();
      const tx = ((gp.x - cp.x) * k + (gp.x - pp.x)) / DT, ty = ((gp.y - cp.y) * k + (gp.y - pp.y)) / DT, tz = ((gp.z - cp.z) * k + (gp.z - pp.z)) / DT;
      this.tv.Set(lx + (tx - lx) * gain, ly + (ty - ly) * gain, lz + (tz - lz) * gain);
      const ax = av.GetX(), ay = av.GetY(), az = av.GetZ();
      qMul(_q, ghost.rot[i], qConj(_q2, current.rot[i]));
      qToRotVec(_rv, qNorm(_q, _q));
      qMul(_q, ghost.rot[i], qConj(_q2, prevGhost.rot[i]));
      qToRotVec(_rv2, qNorm(_q, _q));
      const wx = (_rv.x * kr + _rv2.x) / DT, wy = (_rv.y * kr + _rv2.y) / DT, wz = (_rv.z * kr + _rv2.z) / DT;
      this.tv2.Set(ax + (wx - ax) * gain, ay + (wy - ay) * gain, az + (wz - az) * gain);
      this.phys.bi.SetLinearAndAngularVelocity(b.GetID(), this.tv, this.tv2);
    }
  }

  /** Impulso num ponto de um corpo. */
  impulse(i: number, p: V3, imp: V3) {
    this.tv.Set(imp.x, imp.y, imp.z);
    this.phys.bi.AddImpulse(this.bodies[i].GetID(), this.tv, this.phys.rvec(p.x, p.y, p.z));
  }

  /** Assistência de mundo num corpo: puxa a velocidade em direção a um alvo (usado nas mãos para golpes precisos). */
  assist(i: number, target: V3, targetRot: Q4 | null, gain: number, current: WorldPose, rotGain = gain, prev: WorldPose | null = null) {
    if ((gain <= 0 && rotGain <= 0) || this.severed[i]) return;
    const b = this.bodies[i];
    const cp = current.pos[i];
    const lv = b.GetLinearVelocity();
    const k = 0.5;
    let tx = ((target.x - cp.x) * k) / DT, ty = ((target.y - cp.y) * k) / DT, tz = ((target.z - cp.z) * k) / DT;
    // alimentação direta: a velocidade do próprio alvo (movimentos muito rápidos, como o mordschlag)
    let fx = 0, fy = 0, fz = 0;
    if (prev) {
      const pp = prev.pos[i];
      tx += (target.x - pp.x) / DT; ty += (target.y - pp.y) / DT; tz += (target.z - pp.z) / DT;
      if (targetRot) {
        qMul(_q, targetRot, qConj(_q2, prev.rot[i]));
        qToRotVec(_rv, qNorm(_q, _q));
        fx = _rv.x / DT; fy = _rv.y / DT; fz = _rv.z / DT;
      }
    }
    const lx = lv.GetX(), ly = lv.GetY(), lz = lv.GetZ();
    this.tv.Set(lx + (tx - lx) * gain, ly + (ty - ly) * gain, lz + (tz - lz) * gain);
    const av = b.GetAngularVelocity();
    const ax = av.GetX(), ay = av.GetY(), az = av.GetZ();
    if (targetRot) {
      qMul(_q, targetRot, qConj(_q2, current.rot[i]));
      qToRotVec(_rv, qNorm(_q, _q));
      const kr = 0.45;
      const g = Math.min(1, rotGain);
      this.tv2.Set(ax + ((_rv.x * kr) / DT + fx - ax) * g, ay + ((_rv.y * kr) / DT + fy - ay) * g, az + ((_rv.z * kr) / DT + fz - az) * g);
    } else this.tv2.Set(ax, ay, az);
    this.phys.bi.SetLinearAndAngularVelocity(b.GetID(), this.tv, this.tv2);
  }

  /** Remove o ragdoll do mundo. */
  dispose() {
    for (const c of this.constraints) if (c) this.phys.system.RemoveConstraint(c);
    for (const b of this.bodies) this.phys.removeBody(b);
    this.bodies.length = 0;
    this.J.destroy(this.tq); this.J.destroy(this.tv); this.J.destroy(this.tv2);
  }

  /**
   * Desmembramento: solta a junta do osso e transforma a subárvore num pedaço solto (camada de destroços, grupo próprio).
   * As juntas dentro da subárvore continuam (a perna cortada leva o pé junto), com motores desligados.
   */
  detach(bone: number, newGroup: number) {
    const J = this.J;
    const c = this.constraints[bone];
    if (c) { this.phys.system.RemoveConstraint(c); this.constraints[bone] = null; }
    for (const i of subtree(bone)) {
      this.severed[i] = 1;
      const b = this.bodies[i];
      this.phys.bi.SetObjectLayer(b.GetID(), L_DEBRIS);
      const cg = new J.CollisionGroup(this.phys.groupFilter, newGroup, i);
      this.phys.bi.SetCollisionGroup(b.GetID(), cg);
      J.destroy(cg);
      this.phys.bi.SetGravityFactor(b.GetID(), 1);
      const ci = this.constraints[i];
      if (ci && i !== bone) { ci.SetSwingMotorState(J.EMotorState_Off); ci.SetTwistMotorState(J.EMotorState_Off); }
    }
  }

  /** Troca a forma da mão: espada normal, invertida (mordschlag: segura pela lâmina) ou mão vazia. */
  setSword(sword: SwordShapeDef | null, reversed = false) {
    const J = this.J;
    const ss = handSwordShape(J, sword, reversed);
    const shape = ss.Create().Get();
    const id = this.bodies[B.HandR].GetID();
    this.phys.bi.SetShape(id, shape, false, J.EActivation_Activate);
    const m = BONES[B.HandR].mass + (this.opts.extraMass[B.HandR] ?? 0) + (sword ? sword.mass : 0);
    // massa E inércia da forma nova (só a massa deixava a inércia da arma anterior: trocar adaga por lança fazia a
    // lança girar como se fosse leve, chicotear e virar na mão, esticando o pulso)
    const mp = shape.GetMassProperties();
    mp.ScaleToMass(m);
    this.bodies[B.HandR].GetMotionProperties().SetMassProperties(J.EAllowedDOFs_All, mp);
    J.destroy(mp);
    J.destroy(ss); // o corpo segura a forma nova
    this.mass[B.HandR] = m;
    this.opts.sword = sword;
  }

  /** Pernas animadas (em pé) não colidem com o estático; caído, colidem. */
  legsOnStatic = true;
  setLegsOnStatic(on: boolean) {
    if (on === this.legsOnStatic) return;
    this.legsOnStatic = on;
    for (const i of LEG_BONES) {
      if (this.severed[i]) continue;
      this.phys.bi.SetObjectLayer(this.bodies[i].GetID(), on ? L_BODY : L_LIMB);
    }
  }

  private friction = 0.6;
  setFriction(f: number) {
    if (f === this.friction) return;
    this.friction = f;
    for (let i = 0; i < BONE_COUNT; i++) if (!this.severed[i]) this.phys.bi.SetFriction(this.bodies[i].GetID(), f);
  }

  setGravityFactor(f: number) {
    for (const b of this.bodies) this.phys.bi.SetGravityFactor(b.GetID(), f);
  }
}

