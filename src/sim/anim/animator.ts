// Animador procedural: gera a pose fantasma (rotações locais) a partir do estado do cavaleiro.
// Pernas por IK de pés (marcha), tronco por ângulos, braços por IK seguindo a espada (referencial do peito).
import { ANKLE_HEIGHT, B, BONES, FOREARM_LEN, GRIP_LOCAL, SHIN_LEN, THIGH_LEN, UPPER_ARM_LEN } from '../skeleton.ts';
import {
  DEG, clamp, lerp, q4, qConj, qCopy, qFromAxisAngle, qFromEulerYXZ, qIdentity, qMul, qNorm, qRot, qSlerp, smoothstep, v3, vAdd,
  vAddScaled, vCopy, vCross, vDot, vLen, vNorm, vScale, vSet, vSub, segSegDistSq, type Q4, type V3,
} from '../math.ts';
import { Pose, WorldPose, forwardKinematics } from './pose.ts';
import { distributeTwist, handFromBlade, newTwoBone, solveTwoBone, toLocal } from './ik.ts';
import { DM } from '../dmath.ts';

/** Pose da espada no referencial do peito: ponto da empunhadura da mão direita, direção da lâmina e do fio. */
export interface SwordPose { p: V3; d: V3; e: V3 }
export type GripMode = 'normal' | 'half' | 'mordschlag';

export function swordPose(p: V3, d: V3, e: V3): SwordPose { return { p: v3(p.x, p.y, p.z), d: vNorm(v3(), d), e: vNorm(v3(), e) }; }
export function lerpSword(out: SwordPose, a: SwordPose, b: SwordPose, t: number): SwordPose {
  out.p.x = lerp(a.p.x, b.p.x, t); out.p.y = lerp(a.p.y, b.p.y, t); out.p.z = lerp(a.p.z, b.p.z, t);
  // direções: slerp aproximado por lerp+normalize (ângulos moderados entre chaves)
  vNorm(out.d, vSet(out.d, lerp(a.d.x, b.d.x, t), lerp(a.d.y, b.d.y, t), lerp(a.d.z, b.d.z, t)));
  vNorm(out.e, vSet(out.e, lerp(a.e.x, b.e.x, t), lerp(a.e.y, b.e.y, t), lerp(a.e.z, b.e.z, t)));
  return out;
}

export type BodyState = 'stand' | 'roll' | 'down' | 'getup' | 'dead' | 'crawl' | 'climb';

export interface AnimInput {
  state: BodyState;
  /** tempo normalizado 0..1 do estado (roll, getup) */
  t: number;
  rollDir: 'f' | 'b' | 'l' | 'r';
  prone: boolean;
  /** velocidade no referencial de yaw (x esquerda, z frente) */
  localVel: V3;
  sprint: boolean;
  gaitPhase: number;
  /** pitch da câmera (olhar) */
  pitch: number;
  /** pose da espada (peito) ou null = braço livre */
  sword: SwordPose | null;
  grip: GripMode;
  twoHanded: boolean;
  /** distância da mão esquerda ao longo da lâmina a partir da empunhadura direita (negativo = em direção ao pomo) */
  leftHandOffset: number;
  /** cajado: o fantasma dobra o pulso direito só até onde a junta física deixa (senão o cajado vira na mão) */
  tightWrist: boolean;
  /** giro máximo que sobra para a mão da arma depois do antebraço (rad; 0 = sem limite). Adaga: ver distributeTwist */
  handTwistMax: number;
  /** besta: a mão segura a coronha por baixo, dedos para cima (a besta vai girada 180° em X na mão; ver handSwordShape) */
  gripFlip: boolean;
  /** da empunhadura à ponta (m); 0 = sem lâmina. A ponta do fantasma nunca desce para dentro do chão */
  bladeReach: number;
  /** da empunhadura ao fim do cabo (pomo, conto da haste) (m); 0 = arma que não contorna o corpo (arco, besta) */
  buttReach: number;
  /** 0..1: quanto a arma contorna as coxas (1 correndo a pé; desce a 0 nos golpes e na guarda, que têm a geometria afinada) */
  keepOff: number;
  /** torção extra do tronco (graus) e inclinação, vindas do golpe */
  torsoYaw: number; torsoPitch: number; torsoRoll: number;
  /** quanto o peito adiantou o giro em relação à espada (graus): a espada, desenhada no peito, gira de volta */
  swordTwistYaw: number; swordTwistPitch: number;
  /** agachamento extra (m) */
  crouch: number;
  /** passo à frente do pé esquerdo/direito durante o golpe (m) */
  lunge: number;
  /** mancar 0..1 (perna direita, esquerda) */
  limpR: number; limpL: number;
  /** chute: 0 = nada, 0..1 progresso */
  kick: number;
  /** reação a golpe: direção local (x, z) e intensidade */
  hitReact: V3; hitReactAmt: number;
  /** pose capturada do ragdoll para misturar no início do levantar */
  captured: Pose | null;
  capturedBlend: number;
  /** braço esquerdo livre: pose alternativa */
  freeLeftArm: boolean;
  /** sem pernas: rastejar */
  legless: boolean;
  /** pose da espada no referencial de yaw (execução) em vez do peito */
  swordInYaw: boolean;
  /** agarrão: alvo da mão esquerda no referencial de yaw e quanto ela vai até ele (0 = na empunhadura/solta) */
  grabL: V3; grabAmt: number;
  /** arco: na mão esquerda (a pose da arma vem desenhada para a direita e é espelhada); a direita puxa a corda */
  bowLeft: boolean;
  /** lado do cotovelo no quadro anterior (referencial de yaw; comprimento 0 = sem histórico): o IK não vira o braço de uma vez */
  elbowR: V3; elbowL: V3;
  /** giro do antebraço no quadro anterior (NaN = sem histórico) */
  twistR: { tw: number }; twistL: { tw: number };
  /** tensionando: o alvo da mão do agarrão é a corda (espelhado para a direita) */
  bowString: boolean;
  /** montado: 0 = a pé, 1 = na sela; yaw do cavalo relativo ao corpo, empinar 0..1, inclinação na curva, andamento e fase */
  mount: number; mountYaw: number; mountRear: number; mountBank: number; mountGait: number; mountPhase: number;
  /** 0..1: a mão da arma acompanha o passo (repouso) */
  sway: number;
  /** escalando: a borda onde as mãos apoiam (referencial de yaw, relativo aos pés) e se passa por cima */
  climbEdge: V3; climbVault: boolean;
  /** escudo no braço esquerdo: 0 = nenhum, 1 = broquel (no punho), 2 = escudo grande (no antebraço) */
  shield: number;
  /** golpe de escudo: -0.35 (recolhido) .. 1 (esticado) */
  bash: number;
  /** 0..1: o escudo sobe para a guarda alta (bloqueio) */
  shieldUp: number;
  /** cabeça/ombros cortados etc. não afetam o fantasma */
}

export function newAnimInput(): AnimInput {
  return {
    state: 'stand', t: 0, rollDir: 'f', prone: false, localVel: v3(), sprint: false, gaitPhase: 0, pitch: 0,
    sword: null, grip: 'normal', twoHanded: true, leftHandOffset: -0.11, tightWrist: false, handTwistMax: 0, gripFlip: false, bladeReach: 0, buttReach: 0, keepOff: 0, torsoYaw: 0, torsoPitch: 0, torsoRoll: 0, swordTwistYaw: 0, swordTwistPitch: 0, crouch: 0, lunge: 0,
    limpR: 0, limpL: 0, kick: 0, hitReact: v3(), hitReactAmt: 0, captured: null, capturedBlend: 0, freeLeftArm: false, legless: false, swordInYaw: false,
    grabL: v3(), grabAmt: 0, bowLeft: false, elbowR: v3(), elbowL: v3(), twistR: { tw: NaN }, twistL: { tw: NaN }, bowString: false, mount: 0, mountYaw: 0, mountRear: 0, mountBank: 0, mountGait: 0, mountPhase: 0, sway: 1, shield: 0, shieldUp: 0, bash: 0,
    climbEdge: v3(), climbVault: false,
  };
}

const eul = (q: Q4, x: number, y: number, z: number) => qFromEulerYXZ(q, x * DEG, y * DEG, z * DEG);
const _local = new WorldPose();
const _tb = newTwoBone();
const _q = q4(), _hand = q4(), _handL = q4();
const _p = v3(), _d = v3(), _e = v3(), _w = v3(), _pole = v3(), _hip = v3(), _ank = v3(), _t = v3();
const _tmpPose = new Pose();

interface FootTarget { pos: V3; yaw: number; pitch: number }
const _footR: FootTarget = { pos: v3(), yaw: 0, pitch: 0 };
const _footL: FootTarget = { pos: v3(), yaw: 0, pitch: 0 };
/** montado: quanto o joelho abre para fora (o polo da IK da perna vai para o lado e contorna a barriga do cavalo) */
let _kneeOut = 0;
/**
 * Marcha do quadro: quanto cada pé está à frente (-1 atrás .. 1 à frente, no rumo do corpo, já vezes `moving`) e o
 * quanto o passo é corrida (0..1). Os braços balançam ao contrário da perna do mesmo lado; o quadril gira com o pé
 * da frente e os ombros ao contrário.
 */
let _footFwdR = 0, _footFwdL = 0, _run = 0, _moving = 0, _pelvisOsc = 0;
/** Pé à frente (+1) ou atrás (-1) ao longo do passo: cosseno com as pontas onde o pé pousa (u = 0) e onde sai
 *  (u = fim do apoio); o apoio é mais longo que o voo, então o meio de cada metade cai no lugar certo. */
function footFwd(u: number, stanceFrac: number): number {
  const th = u < stanceFrac ? Math.PI * (u / stanceFrac) : Math.PI * (1 + (u - stanceFrac) / (1 - stanceFrac));
  return DM.cos(th);
}

/** Pelve + pés: postura de guarda misturada com a marcha. */
function lowerBody(a: AnimInput, pose: Pose) {
  _kneeOut = 0;
  const vx = a.localVel.x, vz = a.localVel.z;
  const speed = DM.hypot(vx, vz);
  const moving = smoothstep(0.08, 0.6, speed);
  const run = smoothstep(2.2, 3.6, speed);
  const dirx = speed > 1e-3 ? vx / speed : 0, dirz = speed > 1e-3 ? vz / speed : 1;
  // pelve
  const stanceYaw = lerp(-22, -6, moving) * (1 - run);
  const lean = lerp(4, 12, run) * dirz + a.torsoPitch * 0.15;
  const bobPhase = a.gaitPhase * 2;
  const bob = (0.018 + run * 0.03) * moving * (0.5 - 0.5 * DM.cos(bobPhase));
  const limp = Math.max(a.limpR, a.limpL);
  const limpDip = limp * moving * 0.05 * Math.max(0, DM.sin(a.gaitPhase + (a.limpR > a.limpL ? 0 : Math.PI)));
  vSet(pose.pelvis, 0, 0.95 - 0.04 * (1 - moving) - run * 0.04 - bob - limpDip - a.crouch, 0);
  eul(pose.rot[B.Pelvis], lean, stanceYaw + a.torsoYaw * 0.35, -dirx * 4 * moving + a.torsoRoll * 0.3);
  _pelvisOsc = 0;

  // pés: guarda (pé esq. à frente) misturada com marcha
  const stride = lerp(1.2, 2.3, run) * clamp(speed / lerp(1.6, 4.2, run), 0.4, 1.3);
  const stanceFrac = lerp(0.62, 0.42, run);
  const lift = lerp(0.11, 0.22, run);
  _run = run; _moving = moving;
  // alvo, lado(x), fase, guarda x, guarda z (sem lista nova por quadro: a animação roda para cada cavaleiro a 60 Hz)
  for (let fi = 0; fi < 2; fi++) {
    const ft = fi === 0 ? _footR : _footL, sx = fi === 0 ? -0.12 : 0.12, off = fi === 0 ? 0 : Math.PI;
    const gx = fi === 0 ? -0.17 : 0.13, gz = fi === 0 ? -0.17 - a.lunge * 0.2 : 0.16 + a.lunge;
    const u = (((a.gaitPhase + off) / (Math.PI * 2)) % 1 + 1) % 1;
    const fw = footFwd(u, stanceFrac) * dirz * moving;
    if (sx < 0) _footFwdR = fw; else _footFwdL = fw;
    let o: number, h: number;
    if (u < stanceFrac) { o = lerp(0.5, -0.5, u / stanceFrac); h = 0; }
    else { const s = (u - stanceFrac) / (1 - stanceFrac); o = lerp(-0.5, 0.5, smoothstep(0, 1, s)); h = DM.sin(Math.PI * s); }
    const walkX = sx + dirx * o * stride * stanceFrac, walkZ = dirz * o * stride * stanceFrac;
    ft.pos.x = lerp(gx, walkX, moving);
    ft.pos.z = lerp(gz, walkZ, moving);
    ft.pos.y = ANKLE_HEIGHT + h * lift * moving;
    ft.yaw = lerp(sx < 0 ? -32 : -4, sx < 0 ? -8 : 8, moving) * DEG;
    ft.pitch = (u >= stanceFrac ? -12 * DM.sin(Math.PI * ((u - stanceFrac) / (1 - stanceFrac))) : 0) * moving * DEG;
  }
  // o quadril gira com o pé da frente (pé direito à frente leva o quadril direito junto: +yaw)
  _pelvisOsc = lerp(5, 8, run) * (_footFwdR - _footFwdL) * 0.5;
  qMul(pose.rot[B.Pelvis], pose.rot[B.Pelvis], eul(_q, 0, _pelvisOsc, 0));
  // chute com a perna direita
  if (a.kick > 0) {
    const k = a.kick;
    const ext = k < 0.45 ? smoothstep(0, 0.45, k) : 1 - smoothstep(0.55, 1, k);
    _footR.pos.x = lerp(_footR.pos.x, -0.08, ext);
    _footR.pos.z = lerp(_footR.pos.z, 0.62, ext);
    _footR.pos.y = lerp(_footR.pos.y, 0.62, ext);
    _footR.pitch = -60 * DEG * ext;
    pose.pelvis.y -= 0.04 * ext;
    pose.pelvis.z -= 0.08 * ext;
    const pq = eul(_q, -12 * ext, 0, 0);
    qMul(pose.rot[B.Pelvis], pose.rot[B.Pelvis], pq);
  }
  // montado: sentado na sela, pés nos estribos dos dois lados do cavalo
  if (a.mount > 0) mountedLegs(a, pose);
  // reação a golpe: a pelve recua
  if (a.hitReactAmt > 0) {
    pose.pelvis.x += a.hitReact.x * 0.08 * a.hitReactAmt;
    pose.pelvis.z += a.hitReact.z * 0.08 * a.hitReactAmt;
  }
}

function mountedLegs(a: AnimInput, pose: Pose) {
  const m = a.mount;
  // na sela não há passo: braços e ombros param de balançar
  _footFwdR *= 1 - m; _footFwdL *= 1 - m; _pelvisOsc *= 1 - m; _moving *= 1 - m;
  const th = a.mountYaw, c = DM.cos(th), sn = DM.sin(th);
  // galope: o cavaleiro se levanta um pouco nos estribos e se curva; empinando, deita no pescoço
  const gal = a.mountGait >= 3 ? 1 : a.mountGait === 2 ? 0.4 : 0;
  const post = a.mountGait === 2 ? Math.max(0, DM.sin(a.mountPhase * 2)) * 0.04 : 0;
  pose.pelvis.x = lerp(pose.pelvis.x, 0, m);
  pose.pelvis.z = lerp(pose.pelvis.z, 0, m);
  pose.pelvis.y = lerp(pose.pelvis.y, 0.95 + gal * 0.05 + post, m);
  // o quadril senta alinhado com o cavalo (as pernas abraçam a sela); só o tronco gira para a mira (upperBody)
  eul(_q, 6 + gal * 14 + a.mountRear * 22 + a.torsoPitch * 0.15, th / DEG, a.mountBank / DEG * 0.8 + a.torsoRoll * 0.2);
  qSlerp(pose.rot[B.Pelvis], pose.rot[B.Pelvis], _q, m);
  // a barriga do cavalo tem 0,5 m de largura na altura do joelho: o joelho abre para fora e o pé fica no estribo do
  // lado de fora dela (perna reta do quadril até 0,1 m do chão da pelve atravessava o flanco até 10 cm)
  _kneeOut = m * 3;
  for (let fi = 0; fi < 2; fi++) {
    const ft = fi === 0 ? _footR : _footL, sx = fi === 0 ? -1 : 1;
    // assento de cavaleiro de armadura: o pé fica no estribo um pouco à frente do quadril (logo atrás do cotovelo do
    // cavalo); no galope ele sobe a pelve e firma o pé à frente
    const lx = sx * 0.38, lz = 0.2 + gal * 0.06, ly = 0.24;
    const x = lx * c + lz * sn, z = -lx * sn + lz * c;
    ft.pos.x = lerp(ft.pos.x, x, m);
    ft.pos.z = lerp(ft.pos.z, z, m);
    ft.pos.y = lerp(ft.pos.y, ly, m);
    ft.yaw = lerp(ft.yaw, th + sx * 0.5, m);
    ft.pitch = lerp(ft.pitch, 18 * DEG, m);
  }
}

/** IK das pernas a partir dos alvos dos pés (referencial de yaw). */
function legsIK(pose: Pose, wp: WorldPose) {
  for (let fi = 0; fi < 2; fi++) {
    const ft = fi === 0 ? _footR : _footL, thigh = fi === 0 ? B.ThighR : B.ThighL, shin = fi === 0 ? B.ShinR : B.ShinL, foot = fi === 0 ? B.FootR : B.FootL;
    vCopy(_hip, wp.pos[thigh]);
    vCopy(_ank, ft.pos);
    // joelho aponta para a frente do pé, um pouco para fora
    const side = thigh === B.ThighR ? -1 : 1;
    vSet(_pole, DM.sin(ft.yaw) + side * (0.15 + _kneeOut), 0.1, DM.cos(ft.yaw));
    solveTwoBone(_hip, _ank, THIGH_LEN, SHIN_LEN, _pole, -1, _tb);
    toLocal(pose.rot[thigh], wp.rot[B.Pelvis], _tb.upper);
    toLocal(pose.rot[shin], _tb.upper, _tb.lower);
    eul(_q, ft.pitch / DEG, ft.yaw / DEG, 0);
    toLocal(pose.rot[foot], _tb.lower, _q);
  }
}

/** Tronco e cabeça. */
function upperBody(a: AnimInput, pose: Pose) {
  const run = smoothstep(2.2, 3.6, DM.hypot(a.localVel.x, a.localVel.z));
  const ty = a.torsoYaw, tp = a.torsoPitch, tr = a.torsoRoll;
  // montado: o quadril segue o cavalo; barriga e peito desfazem essa volta para o peito olhar a mira
  const back = a.mount > 0 ? (-a.mountYaw / DEG) * a.mount * 0.5 : 0;
  // os ombros giram ao contrário do quadril (braço direito à frente com o pé esquerdo); a barriga e o peito desfazem o
  // giro do quadril e somam o dos ombros, a cabeça desfaz o dos ombros e fica olhando para a frente
  const shoulderOsc = -lerp(3, 6, _run) * (_footFwdR - _footFwdL) * 0.5 * a.sway;
  const twist = (shoulderOsc - _pelvisOsc) * 0.5;
  eul(pose.rot[B.Abdomen], 4 + tp * 0.45, 9 * (1 - run) + ty * 0.35 + back + twist, tr * 0.35);
  eul(pose.rot[B.Chest], 3 + tp * 0.4, 10 * (1 - run) + ty * 0.3 + back + twist, tr * 0.35);
  const look = clamp(-a.pitch / DEG, -50, 50);
  eul(pose.rot[B.Neck], look * 0.35 - tp * 0.2, -ty * 0.25 - shoulderOsc * 0.5, -tr * 0.3);
  eul(pose.rot[B.Head], look * 0.45 - tp * 0.25, 3 - ty * 0.3 - shoulderOsc * 0.5, -tr * 0.3);
  if (a.hitReactAmt > 0) {
    const h = a.hitReactAmt;
    qMul(pose.rot[B.Chest], pose.rot[B.Chest], eul(_q, -a.hitReact.z * 18 * h, 0, a.hitReact.x * 14 * h));
    qMul(pose.rot[B.Head], pose.rot[B.Head], eul(_q, -a.hitReact.z * 20 * h, a.hitReact.x * 15 * h, 0));
  }
}

/** Braços por IK a partir da pose da espada. */
function armsIK(a: AnimInput, pose: Pose, wp: WorldPose) {
  const chestP = wp.pos[B.Chest], chestR = wp.rot[B.Chest];
  if (!a.sword) { freeArm(pose, 'R', a); if (!grabArm(a, pose, wp, null)) { if (a.shield) shieldArm(a, pose, wp); else freeArm(pose, 'L', a); } return; }
  const sw = swaySword(a);
  // ponto e direções no referencial de yaw
  const mx = a.bowLeft ? -1 : 1;
  if (a.swordInYaw) { vSet(_p, sw.p.x * mx, sw.p.y, sw.p.z); vSet(_d, sw.d.x * mx, sw.d.y, sw.d.z); vSet(_e, sw.e.x * mx, sw.e.y, sw.e.z); }
  else {
    const cr = a.swordTwistYaw || a.swordTwistPitch ? qMul(_qc, chestR, eul(_qc2, a.swordTwistPitch, a.swordTwistYaw, 0)) : chestR;
    qRot(_p, cr, vSet(_w, sw.p.x * mx, sw.p.y, sw.p.z)); vAdd(_p, _p, chestP);
    qRot(_d, cr, vSet(_w, sw.d.x * mx, sw.d.y, sw.d.z));
    qRot(_e, cr, vSet(_w, sw.e.x * mx, sw.e.y, sw.e.z));
  }
  if (a.grip !== 'mordschlag') keepTipOffGround(_p, _d, _e, a.bladeReach);
  if (a.buttReach > 0 && a.keepOff > 0 && a.grip !== 'mordschlag' && !a.swordInYaw && !a.bowLeft && !a.gripFlip) keepWeaponOffBody(_p, _d, wp, a.buttReach, a.bladeReach, a.keepOff);
  if (a.bowLeft) {
    // arco na esquerda estendida; a direita na corda (alvo da "mão do agarrão" espelhado) ou solta
    handFromBlade(_hand, _d, _e);
    solveArm(a, pose, wp, 'L', _p, _hand);
    if (a.grabAmt > 0) {
      const g = smoothstep(0, 1, a.grabAmt);
      vSet(_hip, lerp(-0.22, a.bowString ? -a.grabL.x : a.grabL.x, g), lerp(0.98, a.grabL.y, g), lerp(0.16, a.grabL.z, g));
      handFromBlade(_handL, GRAB_DR, GRAB_E);
      // puxando: cotovelo para fora e para trás na altura do ombro (silhueta do arqueiro)
      solveArm(a, pose, wp, 'R', _hip, _handL, a.bowString ? DRAW_ELBOW : undefined);
    } else freeArm(pose, 'R', a);
    return;
  }
  // mordschlag: d aponta da mão para a guarda (a forma física da espada já vem invertida na mão)
  // besta: com a mão "de lado" da espada o braço teria de torcer ~170° (antebraço + pulso dão ~97°) e a coronha ficava
  // em pé na mão física; com a mão por baixo da coronha a torção cabe e a besta fica onde a animação aponta
  if (a.gripFlip) handFromBlade(_hand, vScale(_w2, _d, -1), vScale(_w3, _e, -1)); else handFromBlade(_hand, _d, _e);
  solveArm(a, pose, wp, 'R', _p, _hand, undefined, a.tightWrist ? COS_WRIST_TIGHT : COS_WRIST);
  if (grabArm(a, pose, wp, a.twoHanded && !a.freeLeftArm ? _p : null)) return;
  if (a.twoHanded && !a.freeLeftArm) {
    // normal: mão esquerda abaixo no punho; meia-espada: no meio da lâmina; mordschlag: atrás da direita, na lâmina
    const off = a.grip === 'half' ? 0.48 : a.grip === 'mordschlag' ? 0.18 : a.leftHandOffset;
    vAddScaled(_w, _p, _d, off);
    qCopy(_handL, _hand);
    // cajado: o pulso esquerdo também dentro do que a junta deixa (o corpo refaz este braço assim; ver leftArmToHilt)
    solveArm(a, pose, wp, 'L', _w, _handL, undefined, a.tightWrist ? COS_WRIST_L : COS_WRIST);
  } else if (a.shield && !a.freeLeftArm) shieldArm(a, pose, wp);
  else freeArm(pose, 'L', a, 1);
}

// ---------------- escudo (braço esquerdo) ----------------
// Referencial do peito: x esquerda, y cima, z frente. Alvo = empunhadura da mão esquerda.
// Broquel: soco à frente, palma para baixo, a alça atravessa o punho (d) e os dedos apontam para a frente (o disco fica
// diante do punho, de frente para o inimigo). Guarda alta: o punho sobe à altura do queixo, mais esticado.
const BUCK_LOW = v3(0.1, -0.13, 0.44), BUCK_HIGH = v3(0.06, 0.06, 0.47);
const BUCK_D = vNorm(v3(), v3(-1, 0.15, 0.1)), BUCK_E = vNorm(v3(), v3(-0.1, -0.15, 1));
const BUCK_POLE = vNorm(v3(), v3(0.7, -0.8, -0.1));
// Escudo grande: antebraço atravessado à frente da barriga (do cotovelo à esquerda para a mão à direita), a mão fecha na
// alça vertical (d para cima); o escudo, preso no antebraço, cobre o tronco. Guarda alta: sobe até cobrir o rosto.
const HEAT_LOW = v3(-0.05, -0.13, 0.36), HEAT_HIGH = v3(-0.06, -0.02, 0.36);
const HEAT_RUN = v3(-0.03, 0.06, 0.34);
const HEAT_D = v3(0, 1, 0), HEAT_E = vNorm(v3(), v3(-0.92, 0, 0.38));
const HEAT_POLE = vNorm(v3(), v3(1, -0.35, 0.15));
const _st = v3(), _sd = v3(), _se = v3(), _sp = v3(), _sq = q4();
function shieldArm(a: AnimInput, pose: Pose, wp: WorldPose) {
  const chestP = wp.pos[B.Chest], chestR = wp.rot[B.Chest];
  const big = a.shield === 2, u = smoothstep(0, 1, a.shieldUp);
  const lo = big ? HEAT_LOW : BUCK_LOW, hi = big ? HEAT_HIGH : BUCK_HIGH;
  vSet(_st, lerp(lo.x, hi.x, u), lerp(lo.y, hi.y, u), lerp(lo.z, hi.z, u));
  // correndo, o escudo grande sobe até o peito (o joelho sobe alto e a ponta entraria na coxa)
  if (big && _run > 0) { const r = _run * (1 - u); vSet(_st, lerp(_st.x, HEAT_RUN.x, r), lerp(_st.y, HEAT_RUN.y, r), lerp(_st.z, HEAT_RUN.z, r)); }
  // golpe de escudo: o braço recolhe e dispara para a frente
  if (a.bash) { _st.z += a.bash * 0.28; _st.y += Math.max(0, a.bash) * 0.08; }
  // andando, o escudo balança pouco com o passo (fica na frente do corpo)
  _st.y += DM.cos(a.gaitPhase * 2) * 0.008 * _moving * (1 - u);
  qRot(_st, chestR, _st); vAdd(_st, _st, chestP);
  if (big && _run > 0) { const r = _run * (1 - u); vNorm(_sd, vSet(_sd, 0, 1, -0.45 * r)); qRot(_sd, chestR, _sd); }
  else qRot(_sd, chestR, big ? HEAT_D : BUCK_D);
  qRot(_se, chestR, big ? HEAT_E : BUCK_E);
  handFromBlade(_sq, _sd, _se);
  vCopy(_sp, big ? HEAT_POLE : BUCK_POLE);
  solveArm(a, pose, wp, 'L', _st, _sq, _sp);
}

const _sw: SwordPose = { p: v3(), d: v3(), e: v3() };
/**
 * A mão da arma acompanha o passo (só em repouso, `a.sway`): com uma mão o braço balança para a frente e para trás
 * como o braço solto (menos) e a lâmina inclina com o antebraço; com as duas, as mãos só sobem e descem com o passo e
 * vão um pouco com o ombro. Parada, nada muda.
 */
function swaySword(a: AnimInput): SwordPose {
  const src = a.sword!;
  const k = a.sway * _moving;
  if (k <= 1e-4) return src;
  vCopy(_sw.p, src.p); vCopy(_sw.d, src.d); vCopy(_sw.e, src.e);
  const run = _run;
  const fw = -(a.bowLeft ? _footFwdL : _footFwdR);
  const bob = DM.cos(a.gaitPhase * 2);
  if (a.twoHanded && !a.freeLeftArm && !a.bowLeft) {
    _sw.p.z += fw * lerp(0.012, 0.03, run) * k;
    _sw.p.y += bob * lerp(0.006, 0.016, run) * k;
    return _sw;
  }
  // uma mão: a mão desenha um arco (à frente sobe, atrás desce) e a lâmina gira com o antebraço
  _sw.p.z += fw * lerp(0.07, 0.13, run) * k;
  _sw.p.y += (fw * lerp(0.025, 0.06, run) + bob * 0.01 * run) * k;
  _sw.p.x += Math.max(0, fw) * lerp(0.01, 0.04, run) * k;
  const ang = -fw * lerp(10, 22, run) * DEG * k, c = DM.cos(ang), sn = DM.sin(ang);
  for (let vi = 0; vi < 2; vi++) { const v = vi === 0 ? _sw.d : _sw.e, y = v.y, z = v.z; v.y = y * c - z * sn; v.z = y * sn + z * c; }
  return _sw;
}

/** altura mínima da ponta (referencial de yaw: o chão está em y = 0) */
const TIP_MIN_Y = 0.1;
const _qc = q4(), _qc2 = q4();
/**
 * Corte baixo com lâmina longa (montante, lança) desenhado com a ponta abaixo do chão: a lâmina real raspava e
 * agarrava no chão e soltava como mola (a ponta chegava a 40 m/s). Levanta a lâmina em torno da empunhadura até a
 * ponta ficar acima do chão, mantendo o rumo horizontal; o gume volta a ficar perpendicular à lâmina.
 */
function keepTipOffGround(p: V3, d: V3, e: V3, reach: number) {
  if (reach <= 0 || p.y + d.y * reach >= TIP_MIN_Y) return;
  const dy = Math.max(-1, (TIP_MIN_Y - p.y) / reach);
  const h = Math.sqrt(d.x * d.x + d.z * d.z);
  if (h < 1e-4) return;
  const hs = Math.sqrt(Math.max(0, 1 - dy * dy)) / h;
  d.x *= hs; d.z *= hs; d.y = dy;
  const de = vDot(d, e);
  vNorm(e, vSet(e, e.x - d.x * de, e.y - d.y * de, e.z - d.z * de));
}

/**
 * Coxas que a arma contorna correndo: cápsula da física mais a folga da malha desenhada (placa e malha saem 4 a 5 cm da
 * cápsula) e a espessura do cabo. Correndo com arma de duas mãos (mãos no quadril direito) o pomo entrava até 30 cm na
 * coxa que subia. Só as coxas, só correndo: tirar o cabo e o antebraço esquerdo de dentro da barriga na guarda baixa de
 * duas mãos (parado) põe o antebraço na frente dela, e ele passa a aparar flechas e estocadas (testado: a couraça deixa
 * de levar as flechas e as estocadas raspam no braço); andando, o empurrão mexia no corpo o bastante para mudar onde a
 * flecha pega.
 */
const BODY_KEEP: readonly (readonly [number, number])[] = [[B.ThighR, 0.065], [B.ThighL, 0.065]];
/** o quanto a arma pode ser afastada do corpo (m): além disso o braço não alcança */
const KEEP_MAX = 0.25;
const _ka = v3(), _kb = v3(), _ku = v3(), _kt = v3(), _kn = v3(), _kst = { s: 0, t: 0 };
/**
 * A arma (do conto à ponta) não atravessa as próprias coxas: a arma inteira se afasta (as duas mãos vão junto, a direção
 * da lâmina não muda) no plano horizontal, do eixo da coxa para o ponto da arma mais perto dele, só o necessário.
 * Contínua na pose (sem salto entre quadros); `amt` (0..1) liga e desliga aos poucos.
 */
function keepWeaponOffBody(p: V3, d: V3, wp: WorldPose, butt: number, reach: number, amt: number) {
  let push = 0;
  const p0x = p.x, p0z = p.z;
  for (let pass = 0; pass < 2; pass++) {
    for (const [bone, extra] of BODY_KEEP) {
      const bd = BONES[bone], q = wp.rot[bone], o = wp.pos[bone];
      vAdd(_ka, qRot(_ka, q, bd.capA), o); vAdd(_kb, qRot(_kb, q, bd.capB), o);
      vAddScaled(_ku, p, d, -butt); vAddScaled(_kt, p, d, reach);
      const R = bd.radius + extra;
      if (segSegDistSq(_ku, _kt, _ka, _kb, _kst) >= R * R) continue;
      // pontos mais próximos: na arma (_ku) e no eixo da coxa (_ka); para fora, na horizontal (um pouco para a frente
      // quando a arma passa bem pelo eixo)
      vAddScaled(_ku, _ku, vSub(_kn, _kt, _ku), _kst.s);
      vAddScaled(_ka, _ka, vSub(_kn, _kb, _ka), _kst.t);
      const vx = _ku.x - _ka.x, vy = _ku.y - _ka.y, vz = _ku.z - _ka.z;
      let nx = vx, nz = vz + 0.02;
      const nl = Math.sqrt(nx * nx + nz * nz);
      nx /= nl; nz /= nl;
      const vn = vx * nx + vz * nz;
      let s = -vn + Math.sqrt(Math.max(0, vn * vn - (vx * vx + vy * vy + vz * vz - R * R)));
      s = Math.min(s, KEEP_MAX - push);
      if (s <= 0) continue;
      p.x += nx * s; p.z += nz * s;
      push += s;
    }
  }
  if (amt < 1) { p.x = p0x + (p.x - p0x) * amt; p.z = p0z + (p.z - p0z) * amt; }
}

const GRAB_REST = v3(0.24, 0.98, 0.16);
const GRAB_D = vNorm(v3(), v3(-0.9, -0.25, 0.35)), GRAB_E = v3(0, 0, 1);
const GRAB_DR = vNorm(v3(), v3(0.9, -0.25, 0.35));
/** dica de cotovelo do braço da corda (referencial do peito): para fora, quase na horizontal e para trás */
const DRAW_ELBOW = vNorm(v3(), v3(-1, 0.12, -0.45));

/** Mão esquerda no agarrão: da empunhadura (ou do lado do corpo) até o alvo. false = sem agarrão. */
function grabArm(a: AnimInput, pose: Pose, wp: WorldPose, hilt: V3 | null): boolean {
  if (a.grabAmt <= 0 || a.freeLeftArm) return false;
  const off = a.grip === 'half' ? 0.48 : a.grip === 'mordschlag' ? 0.18 : a.leftHandOffset;
  const base = hilt ? vAddScaled(_ank, hilt, _d, off) : vCopy(_ank, GRAB_REST);
  const g = smoothstep(0, 1, a.grabAmt);
  vSet(_hip, lerp(base.x, a.grabL.x, g), lerp(base.y, a.grabL.y, g), lerp(base.z, a.grabL.z, g));
  handFromBlade(_handL, GRAB_D, GRAB_E);
  solveArm(a, pose, wp, 'L', _hip, _handL);
  return true;
}

/** giro máximo do antebraço por quadro do fantasma (a 60 Hz: meia volta em ~6 quadros) */
const TWIST_STEP = 30 * DEG;
function resetArmHistory(a: AnimInput) { vSet(a.elbowR, 0, 0, 0); vSet(a.elbowL, 0, 0, 0); a.twistR.tw = NaN; a.twistL.tw = NaN; }

function solveArm(a: AnimInput, pose: Pose, wp: WorldPose, side: 'R' | 'L', grip: V3, handRot: Q4, pole?: V3, cosWrist = COS_WRIST) {
  const ua = side === 'R' ? B.UpperArmR : B.UpperArmL, fa = side === 'R' ? B.ForearmR : B.ForearmL, ha = side === 'R' ? B.HandR : B.HandL;
  const bend = side === 'R' ? a.elbowR : a.elbowL;
  vCopy(_g, grip);
  const chestR = wp.rot[B.Chest];
  // cotovelo: para baixo, para fora e um pouco para trás
  if (pole) vCopy(_pole, pole); else vSet(_pole, side === 'R' ? -0.75 : 0.75, -0.9, -0.35);
  qRot(_pole, chestR, _pole);
  // 1ª passada: onde o antebraço chega. Se o pulso teria de dobrar além do que a junta física deixa (a arma então
  // ficava virada na mão), gira a mão em torno da lâmina: a ponta aponta para o mesmo lugar, só o fio rola.
  vCopy(_bend0, bend);
  wristFrom(handRot);
  solveTwoBone(wp.pos[ua], _w, UPPER_ARM_LEN, FOREARM_LEN, _pole, 1, _tb, bend);
  if (a.grip !== 'mordschlag' && fitWrist(handRot, _tb.lower, cosWrist)) { vCopy(bend, _bend0); wristFrom(handRot); solveTwoBone(wp.pos[ua], _w, UPPER_ARM_LEN, FOREARM_LEN, _pole, 1, _tb, bend); }
  toLocal(pose.rot[ua], chestR, _tb.upper);
  distributeTwist(_tb.lower, handRot, 85 * DEG, pose.rot[ha], side === 'R' ? a.twistR : a.twistL, TWIST_STEP, side === 'R' && !a.bowLeft ? a.handTwistMax : 0);
  toLocal(pose.rot[fa], _tb.upper, _tb.lower);
}

const _hq = q4(), _hp = v3(), _hz2 = v3(), _hc = q4();
export interface GripHold { elbow: V3; twist: { tw: number }; bias: V3 }
export function newGripHold(): GripHold { return { elbow: v3(), twist: { tw: NaN }, bias: v3() }; }
/** ganho do termo integral (por passo) e o quanto ele pode deslocar o alvo */
const GRIP_KI = 0.15, GRIP_BIAS_MAX = 0.15;
/** dobra do pulso esquerdo que a junta física deixa de fato (70° num eixo, 40° no outro; o fantasma usa 100°) */
const COS_WRIST_L = DM.cos(60 * DEG);
/**
 * Braço esquerdo refeito contra o corpo físico: ombro e peito físicos, alvo no cabo da arma que a mão direita física
 * segura de fato. O fantasma põe a mão esquerda no cabo do fantasma, mas o corpo atrasa, a arma pesa e o pulso físico
 * dobra menos do que o fantasma pede: com os motores seguindo o fantasma a mão esquerda ficava 10–15 cm fora do cabo
 * (até 45 cm no golpe). Aqui o pulso fica dentro do que a junta deixa (a mão rola em volta do cabo) e um termo
 * integral, no referencial do peito, corrige o que os motores não alcançam (gravidade). Sobrescreve só as rotações
 * locais do braço esquerdo que os motores perseguem; o fantasma (e o golpe) não muda.
 */
export function leftArmToHilt(a: AnimInput, pose: Pose, body: WorldPose, h: GripHold) {
  const off = a.grip === 'half' ? 0.48 : a.grip === 'mordschlag' ? 0.18 : a.leftHandOffset;
  qCopy(_hq, body.rot[B.HandR]);
  qRot(_hp, _hq, GRIP_LOCAL); vAdd(_hp, _hp, body.pos[B.HandR]);
  vAddScaled(_hp, _hp, qRot(_hz2, _hq, vSet(_hz2, 0, 0, 1)), off);
  // erro de agora (cabo - empunhadura da mão esquerda) acumulado no referencial do peito
  qRot(_hz2, body.rot[B.HandL], GRIP_LOCAL); vAdd(_hz2, _hz2, body.pos[B.HandL]);
  vSet(_hz2, _hp.x - _hz2.x, _hp.y - _hz2.y, _hp.z - _hz2.z);
  qRot(_hz2, qConj(_hc, body.rot[B.Chest]), _hz2);
  vAddScaled(h.bias, h.bias, _hz2, GRIP_KI);
  const bl = vLen(h.bias);
  if (bl > GRIP_BIAS_MAX) vScale(h.bias, h.bias, GRIP_BIAS_MAX / bl);
  vAdd(_hp, _hp, qRot(_hz2, body.rot[B.Chest], h.bias));
  const e = a.elbowL, t = a.twistL;
  a.elbowL = h.elbow; a.twistL = h.twist;
  solveArm(a, pose, body, 'L', _hp, _hq, undefined, COS_WRIST_L);
  a.elbowL = e; a.twistL = t;
}

/** pulso = empunhadura - R_mão * GRIP_LOCAL */
function wristFrom(handRot: Q4) {
  qRot(_t, handRot, GRIP_LOCAL);
  vSet(_w, _g.x - _t.x, _g.y - _t.y, _g.z - _t.z);
}

/** Dobra máxima do pulso que o fantasma pede. A guarda já usa ~87°; acima de ~100° o corpo não acompanha e a arma
 * parava num meio-termo torto (às vezes invertida). */
const WRIST_MAX = 100 * DEG, COS_WRIST = DM.cos(WRIST_MAX);
const _w2 = v3(), _w3 = v3();
/** cajado: a junta física do pulso dobra 70° num eixo e 40° no outro; pedindo até 45° o cajado fica onde a animação põe */
const COS_WRIST_TIGHT = DM.cos(45 * DEG);
const _g = v3(), _bend0 = v3(), _fd = v3(), _hz = v3(), _hd = v3(), _fp = v3(), _rd = v3(), _rq = q4();
/**
 * Rola a mão em torno da lâmina (eixo +Z da mão) o mínimo para que o eixo da mão (-Y) fique a até WRIST_MAX da
 * direção do antebraço. Devolve true se mudou.
 */
function fitWrist(handRot: Q4, lower: Q4, cosWrist = COS_WRIST): boolean {
  qRot(_fd, lower, vSet(_rd, 0, -1, 0));
  qRot(_hd, handRot, vSet(_rd, 0, -1, 0));
  if (vDot(_hd, _fd) >= cosWrist) return false;
  qRot(_hz, handRot, vSet(_rd, 0, 0, 1));
  // o mais perto que dá para chegar rolando: projeção do antebraço no plano perpendicular à lâmina
  vAddScaled(_fp, _fd, _hz, -vDot(_fd, _hz));
  const lp = vLen(_fp);
  if (lp < 0.3) return false;
  vScale(_fp, _fp, 1 / lp);
  vCross(_rd, _hd, _fp);
  const phi = DM.atan2(vDot(_rd, _hz), vDot(_hd, _fp));
  // menor giro que já põe a dobra dentro do limite (a dobra cai monotonicamente de 0 a phi)
  let lo = 0, hi = 1;
  for (let k = 0; k < 8; k++) {
    const m = (lo + hi) / 2;
    qFromAxisAngle(_rq, _hz.x, _hz.y, _hz.z, phi * m);
    qRot(_rd, _rq, _hd);
    if (vDot(_rd, _fd) >= cosWrist) hi = m; else lo = m;
  }
  qFromAxisAngle(_rq, _hz.x, _hz.y, _hz.z, phi * hi);
  qMul(handRot, _rq, handRot);
  qNorm(handRot, handRot);
  return true;
}

/**
 * Braço sem arma. Andando, balança ao contrário da perna do mesmo lado (na fase do pé, não meio passo atrasado), mais
 * para a frente que para trás e com o cotovelo dobrando quando vai à frente; correndo, cotovelo a ~90° e a mão cruza
 * um pouco para a linha do corpo. `ready` (arma de uma mão na outra): a mão fica erguida à frente da cintura.
 */
function freeArm(pose: Pose, side: 'R' | 'L', a: AnimInput, ready = 0) {
  const s = side === 'R' ? -1 : 1;
  const ua = side === 'R' ? B.UpperArmR : B.UpperArmL, fa = side === 'R' ? B.ForearmR : B.ForearmL, ha = side === 'R' ? B.HandR : B.HandL;
  vSet(side === 'R' ? a.elbowR : a.elbowL, 0, 0, 0); (side === 'R' ? a.twistR : a.twistL).tw = NaN;
  const run = _run, rd = ready * (1 - run);
  // à frente (+1) quando o pé do outro lado está à frente
  const fw = -(side === 'R' ? _footFwdR : _footFwdL) * (1 - rd * 0.55);
  const fwd = Math.max(0, fw), back = Math.max(0, -fw);
  const shoulder = lerp(-9, -4, run) - fwd * lerp(24, 36, run) + back * lerp(14, 30, run);
  const elbow = lerp(16, 82, run) + fwd * lerp(16, 6, run) - back * lerp(6, 14, run);
  // pronta: braço aberto para o lado, antebraço meio erguido à frente do quadril, palma para dentro (fora da linha do
  // corpo: no meio, a mão solta ficava na frente da estocada de quem está à frente)
  eul(pose.rot[ua], lerp(shoulder, -12 + shoulder * 0.3, rd), 0, s * lerp(12 - fwd * 6 * run, 22, rd));
  eul(pose.rot[fa], -lerp(elbow, 58, rd), s * lerp(-10 - 18 * run, -24, rd), 0);
  // pulso: solto andando, firme (um pouco dobrado) correndo
  eul(pose.rot[ha], lerp(-6, -14, Math.max(run, rd)), 0, s * 4 * run);
}

// ---------------- estados especiais ----------------
function rollPose(a: AnimInput, pose: Pose) {
  const t = a.t;
  const tuck = smoothstep(0, 0.18, t) * (1 - smoothstep(0.7, 1, t));
  const spin = smoothstep(0.07, 0.8, t) * Math.PI * 2;
  // bola rolando: centro ~0.5 m, pelve 0.25 abaixo do centro no eixo do corpo
  let ax = 1, az = 0, sign = 1;
  if (a.rollDir === 'b') sign = -1;
  if (a.rollDir === 'l') { ax = 0; az = 1; sign = -1; }
  if (a.rollDir === 'r') { ax = 0; az = 1; sign = 1; }
  qFromAxisAngle(_q, ax, 0, az, spin * sign);
  qRot(_t, _q, v3(0, -0.28, 0));
  const ballY = 0.48 + _t.y;
  vSet(pose.pelvis, _t.x * tuck, lerp(0.93, ballY, tuck), _t.z * tuck);
  qCopy(pose.rot[B.Pelvis], _q);
  eul(pose.rot[B.Abdomen], 38 * tuck, 0, 0);
  eul(pose.rot[B.Chest], 32 * tuck, 0, 0);
  eul(pose.rot[B.Neck], 30 * tuck, 0, 0);
  eul(pose.rot[B.Head], 25 * tuck, 0, 0);
  for (const [th, sh, ft, s] of [[B.ThighR, B.ShinR, B.FootR, -1], [B.ThighL, B.ShinL, B.FootL, 1]] as const) {
    eul(pose.rot[th], lerp(-10, -105, tuck), 0, s * 8 * tuck);
    eul(pose.rot[sh], lerp(15, 125, tuck), 0, 0);
    eul(pose.rot[ft], lerp(-5, 25, tuck), 0, 0);
  }
}

// chaves do levantar: [t, pelvisY, pelvisPitch, thigh, shin, abdomen, chest, upperArm(X), forearm(X), pelvisZ]
type GK = [number, number, number, number, number, number, number, number, number, number];
const GETUP_SUPINE: GK[] = [
  [0.0, 0.14, -90, 0, 0, 0, 0, -20, -10, 0],
  [0.3, 0.2, -38, -75, 110, 28, 22, -10, -30, 0.05],
  [0.62, 0.48, 18, -95, 120, 18, 10, -45, -40, 0.25],
  [1.0, 0.93, 4, -6, 14, 4, 3, -30, -40, 0.1],
];
const GETUP_PRONE: GK[] = [
  [0.0, 0.14, 90, 0, 0, 0, 0, -160, -10, 0],
  [0.3, 0.34, 62, -10, 80, -10, -5, -70, -10, -0.15],
  [0.62, 0.5, 25, -90, 115, 18, 10, -40, -40, -0.1],
  [1.0, 0.93, 4, -6, 14, 4, 3, -30, -40, 0],
];

function getupPose(a: AnimInput, pose: Pose) {
  const keys = a.prone ? GETUP_PRONE : GETUP_SUPINE;
  let i = 0;
  while (i < keys.length - 2 && a.t > keys[i + 1][0]) i++;
  const k0 = keys[i], k1 = keys[i + 1];
  const u = smoothstep(0, 1, clamp((a.t - k0[0]) / (k1[0] - k0[0]), 0, 1));
  const L = (j: number) => lerp(k0[j], k1[j], u);
  vSet(pose.pelvis, 0, L(1), L(9));
  eul(pose.rot[B.Pelvis], L(2), 0, 0);
  eul(pose.rot[B.Abdomen], L(5), 0, 0);
  eul(pose.rot[B.Chest], L(6), 0, 0);
  eul(pose.rot[B.Neck], 10, 0, 0);
  eul(pose.rot[B.Head], 5, 0, 0);
  // perna direita levanta primeiro (ajoelhar), esquerda acompanha
  const lag = clamp(u * 1.3 - 0.3, 0, 1);
  eul(pose.rot[B.ThighR], L(3), 0, -6);
  eul(pose.rot[B.ShinR], L(4), 0, 0);
  eul(pose.rot[B.FootR], -L(3) * 0.2, 0, 0);
  eul(pose.rot[B.ThighL], lerp(k0[3], k1[3] * (i === 1 ? 0.1 : 1), lag), 0, 6);
  eul(pose.rot[B.ShinL], lerp(k0[4], k1[4], lag), 0, 0);
  eul(pose.rot[B.FootL], 0, 0, 0);
  for (const [ua, fa, s] of [[B.UpperArmR, B.ForearmR, -1], [B.UpperArmL, B.ForearmL, 1]] as const) {
    eul(pose.rot[ua], L(7), 0, s * 22);
    eul(pose.rot[fa], L(8), 0, 0);
  }
  qIdentity(pose.rot[B.HandR]); qIdentity(pose.rot[B.HandL]);
}

/**
 * Escalar (subir e ficar em cima) e pular por cima. A cápsula sobe e avança por um caminho roteirizado (knight.ts,
 * climbMove); aqui só o corpo: agacha e estica os braços para a borda, encolhe as pernas puxando, apoia o joelho em
 * cima e levanta (ou passa com as pernas encolhidas e cai do outro lado amortecendo).
 */
function climbPose(a: AnimInput, pose: Pose) {
  const t = a.t;
  let py: number, pz: number, lean: number, thR: number, shR: number, thL: number, shL: number;
  if (!a.climbVault) {
    const reach = smoothstep(0, 0.15, t), pull = smoothstep(0.1, 0.6, t), mantle = smoothstep(0.6, 0.85, t), rise = smoothstep(0.85, 1, t);
    py = lerp(lerp(lerp(0.95, 0.82, reach), 0.55, pull), 0.7, mantle);
    py = lerp(py, 0.93, rise);
    pz = 0.1 * pull * (1 - rise);
    lean = lerp(lerp(lerp(4, 16, reach), 44, pull), 26, mantle);
    lean = lerp(lean, 4, rise);
    thR = lerp(lerp(lerp(-8, -20, reach), -85, pull), -95, mantle);
    shR = lerp(lerp(lerp(14, 30, reach), 115, pull), 125, mantle);
    thL = lerp(lerp(lerp(-8, -14, reach), -60, pull), -25, mantle);
    shL = lerp(lerp(lerp(14, 25, reach), 95, pull), 70, mantle);
    thR = lerp(thR, -6, rise); shR = lerp(shR, 14, rise); thL = lerp(thL, -6, rise); shL = lerp(shL, 14, rise);
  } else {
    const reach = smoothstep(0, 0.12, t), tuck = smoothstep(0.08, 0.4, t), land = smoothstep(0.62, 0.9, t), rise = smoothstep(0.88, 1, t);
    py = lerp(lerp(lerp(0.95, 0.84, reach), 0.6, tuck), 0.72, land);
    py = lerp(py, 0.93, rise);
    pz = 0;
    lean = lerp(lerp(lerp(4, 16, reach), 28, tuck), 14, land);
    lean = lerp(lean, 4, rise);
    thR = lerp(lerp(-8, -88, tuck), -40, land); shR = lerp(lerp(14, 105, tuck), 60, land);
    thL = lerp(lerp(-8, -78, tuck), -34, land); shL = lerp(lerp(14, 115, tuck), 55, land);
    thR = lerp(thR, -6, rise); shR = lerp(shR, 14, rise); thL = lerp(thL, -6, rise); shL = lerp(shL, 14, rise);
  }
  vSet(pose.pelvis, 0, py, pz);
  eul(pose.rot[B.Pelvis], lean * 0.45, 0, 0);
  eul(pose.rot[B.Abdomen], lean * 0.3, 0, 0);
  eul(pose.rot[B.Chest], lean * 0.25, 0, 0);
  // olha para a frente (a borda), não para o chão
  eul(pose.rot[B.Neck], -lean * 0.4, 0, 0);
  eul(pose.rot[B.Head], -lean * 0.3, 0, 0);
  eul(pose.rot[B.ThighR], thR, 0, -6);
  eul(pose.rot[B.ShinR], shR, 0, 0);
  eul(pose.rot[B.FootR], -thR * 0.25, 0, 0);
  eul(pose.rot[B.ThighL], thL, 0, 6);
  eul(pose.rot[B.ShinL], shL, 0, 0);
  eul(pose.rot[B.FootL], -thL * 0.25, 0, 0);
}

const CLIMB_REST = v3(0.3, 0.9, 0.12);
/** mão da arma na borda: lâmina para cima, para fora e um pouco para trás; nós dos dedos para a frente (sobre a borda) */
const CLIMB_BLADE_D = vNorm(v3(), v3(-0.6, 0.75, -0.25)), CLIMB_BLADE_E = v3(0.2, 0.2, 0.95);
/** Mãos na borda (IK dos dois braços) enquanto puxa; soltam no fim. A arma vai junto na mão direita. */
function climbArms(a: AnimInput, pose: Pose, wp: WorldPose) {
  const t = a.t, e = a.climbEdge;
  const hold = smoothstep(0, 0.14, t) * (1 - (a.climbVault ? smoothstep(0.58, 0.74, t) : smoothstep(0.7, 0.88, t)));
  for (const side of ['R', 'L'] as const) {
    if (side === 'L' && a.freeLeftArm) continue;
    const s = side === 'R' ? -1 : 1;
    // borda: um palmo para cada lado do centro, a mão em cima (a pegada fica uns 4 cm acima da superfície)
    vSet(_hip, lerp(s * CLIMB_REST.x, s * 0.2, hold), lerp(CLIMB_REST.y, e.y + 0.05, hold), lerp(CLIMB_REST.z, e.z + 0.06, hold));
    // com arma: a lâmina sai do punho para cima e para fora (deitada ao longo da borda ela raspava no topo)
    if (side === 'R' && a.sword && !a.bowLeft) handFromBlade(_hand, CLIMB_BLADE_D, CLIMB_BLADE_E);
    else handFromBlade(side === 'R' ? _hand : _handL, side === 'R' ? GRAB_DR : GRAB_D, GRAB_E);
    solveArm(a, pose, wp, side, _hip, side === 'R' ? _hand : _handL);
  }
}

function crawlPose(a: AnimInput, pose: Pose) {
  const ph = a.gaitPhase;
  const s = DM.sin(ph), c = DM.cos(ph);
  vSet(pose.pelvis, 0, 0.17, 0);
  eul(pose.rot[B.Pelvis], 88, 0, s * 5);
  eul(pose.rot[B.Abdomen], -8, s * 6, 0);
  eul(pose.rot[B.Chest], -14, s * 8, 0);
  eul(pose.rot[B.Neck], -30, 0, 0);
  eul(pose.rot[B.Head], -25, 0, 0);
  eul(pose.rot[B.UpperArmR], -150 + s * 25, 0, -15);
  eul(pose.rot[B.ForearmR], -40 - Math.max(0, c) * 40, 0, 0);
  eul(pose.rot[B.UpperArmL], -150 - s * 25, 0, 15);
  eul(pose.rot[B.ForearmL], -40 - Math.max(0, -c) * 40, 0, 0);
  for (const b of [B.ThighR, B.ShinR, B.FootR, B.ThighL, B.ShinL, B.FootL]) qIdentity(pose.rot[b]);
  eul(pose.rot[B.ThighR], 0, 0, -8 + s * 6); eul(pose.rot[B.ThighL], 0, 0, 8 + s * 6);
}

/** origem e rotação do referencial de yaw (só lidos pela FK) */
const ROOT0 = v3(), ROOT_Q0 = q4();
/** Calcula a pose local completa. Retorna também a pose de mundo no referencial de yaw (`_local`). */
export function animate(a: AnimInput, pose: Pose): WorldPose {
  pose.reset();
  _footFwdR = _footFwdL = _run = _moving = _pelvisOsc = 0;
  const root = ROOT0, rootRot = ROOT_Q0;
  switch (a.state) {
    case 'roll':
      rollPose(a, pose);
      forwardKinematics(pose, root, rootRot, _local);
      if (a.sword) armsIK({ ...a, sword: { p: v3(-0.05, -0.12, 0.22), d: v3(0.1, 0.25, -1), e: v3(0, -1, 0) }, grip: 'normal' }, pose, _local);
      break;
    case 'getup':
      resetArmHistory(a);
      getupPose(a, pose);
      break;
    case 'crawl':
      resetArmHistory(a);
      crawlPose(a, pose);
      break;
    case 'climb':
      resetArmHistory(a);
      climbPose(a, pose);
      forwardKinematics(pose, root, rootRot, _local);
      climbArms(a, pose, _local);
      break;
    case 'down': case 'dead':
      resetArmHistory(a);
      // ragdoll livre: mantém a última pose (motores quase desligados)
      if (a.captured) pose.copy(a.captured);
      break;
    default: {
      lowerBody(a, pose);
      upperBody(a, pose);
      forwardKinematics(pose, root, rootRot, _local);
      legsIK(pose, _local);
      forwardKinematics(pose, root, rootRot, _local);
      armsIK(a, pose, _local);
    }
  }
  if (a.captured && a.capturedBlend > 0 && a.state !== 'down' && a.state !== 'dead') {
    _tmpPose.copy(pose);
    pose.blend(_tmpPose, a.captured, a.capturedBlend);
  }
  return forwardKinematics(pose, root, rootRot, _local);
}

