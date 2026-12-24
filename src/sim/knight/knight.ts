// Cavaleiro: cápsula de locomoção (CharacterVirtual) + ragdoll ativo + pose fantasma + estado e atributos.
import type JoltNS from 'jolt-physics/wasm-compat';
import { DT, GRAVITY } from '../constants.ts';
import { BTN, INPUT_REAL, type InputFrame } from '../input.ts';
import {
  DEG, approach, clamp, lerp, q4, qConj, qCopy, qFromYaw, qMul, qNorm, qRot, qToRotVec, smoothstep, v3, vCopy, vDistXZ, vIsFinite,
  vSet, wrapAngle, type Q4, type V3,
} from '../math.ts';
import { B, BONES, BONE_COUNT, REGIONS, subtree, type Region } from '../skeleton.ts';
import { Pose, WorldPose, forwardKinematics } from '../anim/pose.ts';
import { animate, leftArmToHilt, newAnimInput, newGripHold, swordPose, type AnimInput, type BodyState, type SwordPose } from '../anim/animator.ts';
import { Ragdoll } from './ragdoll.ts';
import { Equipment, type ShieldItem, type WeaponItem } from './equipment.ts';
import { ELIXIR, LOOT, SHIELDS, SPELL, WEAPONS, type ShieldTypeId } from '../data.ts';
import { shieldSound } from './shield.ts';
import { Combat, DASH, STEP_IN } from '../combat/combat.ts';
import { GRAP } from '../combat/grapple.ts';
import type { Rng } from '../rng.ts';
import type { PhysicsWorld } from '../physics/jolt.ts';
import type { SimEvent, VoiceCat } from '../events.ts';
import type { WorldDef } from '../world/types.ts';
import { surfaceAt } from '../world/surface.ts';
import { HORSE, type Horse } from '../horse.ts';
import { DM, sinCosOf } from '../dmath.ts';
import { alongGround, newGroundN, readGroundNormal, uphillFactor } from '../physics/ground.ts';
import { widenNumbers } from '../shapes.ts';
import { climbWanted, newClimbPlan, probeClimb, CLIMB, type ClimbPlan } from './climb.ts';

/** fôlego: gasto ×0,75, recupera 26/s (menos o peso da armadura) depois de 0,5 s sem gastar */
export const STAMINA = { costMul: 0.75, regen: 26, delay: 0.5 };
/** Peso relativo (25 kg = 1): armadura vestida mais a fração da bolsa que pesa. Até 1,5 (armadura sozinha não passa de ~1,07). */
export function knightWeight(armorKg: number, bagKg: number): number {
  return clamp((armorKg + bagKg * LOOT.bagLoad) / 25, 0, 1.5);
}
/** Velocidade de corrida a pé com esse peso (m/s). */
export const runSpeed = (weight: number) => 4.3 - 0.9 * weight;

export type DeathRegion = Extract<SimEvent, { type: 'death' }>['region'];

export interface KnightHost {
  phys: PhysicsWorld;
  charVsChar: JoltNS.CharacterVsCharacterCollisionSimple;
  emit(e: SimEvent): void;
  time: number;
  knights: Knight[];
  rng: Rng;
  world: WorldDef;
  /** Solta uma arma no mundo (desarme). Devolve o id do objeto solto. */
  dropItem(item: WeaponItem, pos: V3, rot: Q4, vel: V3): number;
  /** E sem execução: saquear/pegar (battle royale). true se começou. */
  interact?(k: Knight): boolean;
  /** Fim da ação de saque (aplica o que pegou) e saque interrompido. */
  finishLoot?(k: Knight): void;
  cancelLoot?(k: Knight): void;
  /** Cavalos (montaria). */
  horses?: Horse[];
  /** Cai do cavalo (derrubado ou morto). */
  unseat?(k: Knight): void;
  /** Terminou de descer do cavalo. */
  finishDismount?(k: Knight): void;
  /** Solta uma flecha (arco) de `from` na direção yaw/pitch, tensão 0..1. */
  shootArrow?(k: Knight, from: V3, yaw: number, pitch: number, draw: number, bolt?: boolean, ember?: boolean): void;
  shootSpear?(k: Knight, from: V3, yaw: number, pitch: number, item: WeaponItem): void;
  shieldBash?(k: Knight): void;
  /** Repulsão do cajado: o sopro em cone na frente de k. */
  castWave?(k: Knight): void;
  /** Escalar/pular até (x,z) não sai da área de jogo (nem entra no fogo). */
  climbOk?(k: Knight, x: number, z: number): boolean;
}

/** Marca de golpe na armadura/carne (amassado, corte), em coordenadas locais do osso. */
export interface HitMark { bone: number; p: V3; n: V3; dent: number; cut: number; blood: number }

/** Guarda padrão (peito): mãos na altura do umbigo, ponta para o rosto do oponente. */
export const GUARD_POSE: SwordPose = swordPose(v3(-0.12, -0.26, 0.22), v3(-0.42, -0.55, 0.72), v3(0.2, -0.75, -0.45));

/** giro que sobra para a mão da adaga além do antebraço */
const DAGGER_HAND_TWIST = 20 * DEG;
/** tempo correndo sem golpe nem guarda a partir do qual a arma contorna as coxas (s) */
const REST_KEEP_SEC = 0.3;
const _q = q4(), _q2 = q4(), _v = v3(), _v2 = v3();
/** ângulo (a) e seu seno/cosseno (s, c): ver sinCosOf */
const _sc = { a: 0, s: 0, c: 0 };
/** Velocidade pedida no plano (m/s), ajustada por `keepApart` sem alocar. */
const _dv = { x: 0, z: 0 };
/** normal do chão sob a cápsula de quem está andando agora (ver physics/ground.ts) */
const _gn = newGroundN();
/**
 * Distância mínima (centro a centro, m) entre dois cavaleiros em pé. As cápsulas (r 0,3) paravam a ~0,66 m, e com o
 * ombro e o braço da arma isso é um corpo dentro do outro; daqui para dentro quem anda para cima do outro perde a
 * parte da velocidade que o aproxima (cheio a SEP, de graça a SEP + FADE) e quem já está dentro é afastado devagar.
 */
export const BODY_SEP = 0.95;
const BODY_FADE = 0.2;
const Z_AXIS = v3(0, 0, 1);
/** quanto a mão esquerda é puxada para o cabo fora do golpe (0..1 da velocidade por passo) */
const GRIP_HOLD = 0.9;

/** Tira de `_dv` o que aproxima `k` de outro cavaleiro em pé abaixo de BODY_SEP e o afasta de quem já entrou. */
function keepApart(k: Knight) {
  const list = k.host.knights;
  for (let i = 0; i < list.length; i++) {
    const o = list[i];
    if (o === k || o.dead || o.state !== 'stand' || o.mount >= 0 || o.execBy >= 0) continue;
    const dx = o.pos.x - k.pos.x, dz = o.pos.z - k.pos.z;
    if (dx > BODY_SEP + BODY_FADE || dx < -BODY_SEP - BODY_FADE || dz > BODY_SEP + BODY_FADE || dz < -BODY_SEP - BODY_FADE) continue;
    if (Math.abs(o.pos.y - k.pos.y) > 1) continue;
    // agarrados ficam a um palmo de propósito (GRAP.dist)
    if (o.combat.act === 'hold' || o.combat.act === 'held' || k.combat.act === 'hold' || k.combat.act === 'held') continue;
    const d = DM.hypot(dx, dz);
    if (d >= BODY_SEP + BODY_FADE) continue;
    let nx: number, nz: number;
    if (d > 1e-3) { nx = dx / d; nz = dz / d; } else { nx = k.id < o.id ? 1 : -1; nz = 0; } // exatamente no mesmo ponto: cada um para um lado
    const w = d <= BODY_SEP ? 1 : (BODY_SEP + BODY_FADE - d) / BODY_FADE;
    const inward = _dv.x * nx + _dv.z * nz;
    if (inward > 0) { _dv.x -= inward * w * nx; _dv.z -= inward * w * nz; }
    if (d < BODY_SEP) {
      const out = Math.min(1.2, (BODY_SEP - d) * 3);
      _dv.x -= nx * out; _dv.z -= nz * out;
    }
  }
}

export class Knight {
  readonly id: number;
  name: string;
  readonly eq: Equipment;
  /** Base da cápsula (pés) e velocidade. */
  readonly pos = v3();
  readonly vel = v3();
  yaw = 0;
  readonly yawQ = q4();
  char!: JoltNS.CharacterVirtual;
  rag: Ragdoll | null = null;
  readonly pose = new Pose();
  /** Pose fantasma em mundo (alvo). */
  readonly ghost = new WorldPose();
  readonly prevGhost = new WorldPose();
  /** Pose real em mundo (ragdoll ou fantasma) e a do passo anterior (interpolação no render). */
  readonly body = new WorldPose();
  readonly prevBody = new WorldPose();
  readonly anim: AnimInput = newAnimInput();
  state: BodyState = 'stand';
  stateT = 0;
  /** há quanto tempo corre a pé sem golpe nem guarda (s; ver keepOff) */
  restT = 0;
  stateDur = 0;
  // atributos
  hp = 100;
  bleed = 0;
  /** vida perdida sangrando e no fogo (tela de fim: o dano sofrido não é só o dos golpes) */
  bled = 0;
  burned = 0;
  stamina = 100;
  staminaDelay = 0;
  /** vigor do elixir: segundos em que o fôlego volta mais rápido (ELIXIR.regenMul) */
  vigor = 0;
  /** vida que o elixir ainda vai devolver (aos poucos, ELIXIR.heal em ELIXIR.healSec) */
  healLeft = 0;
  balance = 100;
  stun = 0;
  ring = 0;
  dead = false;
  onGround = true;
  armorMass = 0;
  /** massa da bolsa (kg), já contada em parte no peso */
  bagMass = 0;
  /** peso relativo da armadura e da bolsa (25 kg = 1), 0..1,5 */
  weight = 0;
  // locomoção
  gaitPhase = 0;
  private lastFootU = [0, 0];
  prevButtons = 0;
  pressed = 0;
  input: InputFrame | null = null;
  readonly moveWorld = v3();
  rollDir: 'f' | 'b' | 'l' | 'r' = 'f';
  private readonly rollVel = v3();
  /** Escalada: o plano achado (sondagem) e o em andamento; de onde partiu. */
  readonly climb: ClimbPlan = newClimbPlan();
  private readonly climbFrom = v3();
  /** O Espaço agora escala (1), pula por cima (2) ou rola (0). Para o HUD e os bots; a sim decide de novo no aperto. */
  climbHint = 0;
  /** passos até a próxima sondagem da dica (a cada 3, defasado pelo id) */
  private climbScan = 0;
  private captured = new Pose();
  /** Velocidade horizontal de empurrão (cambaleio) */
  readonly push = v3();
  /** Ossos decepados */
  readonly severed = new Uint8Array(BONE_COUNT);
  /** Dano acumulado por região (ordem de REGIONS), para o HUD e a IA. */
  readonly wounds = new Float32Array(REGIONS.length);
  invulnerable = false;
  /** Treino guiado: golpe e sangramento não matam nem decepam (a vida para em 1 e volta); só a execução mata. */
  training = false;
  /** prints: escudo sempre na guarda alta */
  forceShieldUp = false;
  /** Prévia do menu: além do treino, ninguém pode ser executado (a luta de fundo nunca termina). */
  spar = false;
  /** Força dos motores pedida por efeitos (cambaleio, atordoamento). 1 = normal */
  strengthMul = 1;
  strengthRecover = 0;
  readonly combat: Combat;
  /** Marcas de golpe (amassados/cortes) para o render; as mais antigas saem. */
  readonly marks: HitMark[] = [];
  marksVersion = 0;
  /** Versão da armadura/arma (peças quebradas, troca de arma) para o render reconstruir malhas. */
  gearVersion = 0;
  /** Velocidade de giro (rad/s) imposta pelo combate. */
  turnRateMul = 1;
  speedMul = 1;
  lockTarget = -1;
  killer = -1;
  /** tempo (sim) do último golpe que feriu */
  hurtT = -1e9;
  /** cadáver assentado: sem física, a pose fica parada (LOD de física) */
  frozen = false;
  /** segundos seguidos no fogo da zona (render: chamas no corpo) */
  burning = 0;
  /** sendo executado por (id) ou -1 */
  execBy = -1;
  /** time (batalha em times) ou -1 = todos contra todos */
  team = -1;
  /** cavalo montado (id) ou -1; 0..1 subindo/descendo da sela (mountDir 1 sobe, -1 desce) */
  mount = -1;
  mountT = 0;
  mountDir = 0;
  readonly mountFrom = v3();
  private readonly mountIn: InputFrame = { moveX: 0, moveZ: 0, yaw: 0, pitch: 0, buttons: 0, lockTarget: -1, slot: -1, inv: 0, invItem: 0 };
  /** arremesso do agarrão ainda não aplicado no ragdoll (LOD cria o ragdoll depois) */
  private readonly throwVel = v3();
  private throwPending = false;
  /** tempo até o próximo gemido/respiração */
  private voiceT = 1;
  private readonly prevGhostPel = v3();
  private readonly prevGhostRot = q4();
  private ghostPrimed = false;
  readonly ghostVel = v3();
  readonly ghostAng = v3();
  /** Pelve alvo em mundo (debug/render) */
  readonly pelvisTarget = { pos: v3(), rot: q4() };
  readonly host: KnightHost;
  private updSettings: JoltNS.ExtendedUpdateSettings;
  private gravity: JoltNS.Vec3;
  private tmpVec: JoltNS.Vec3;
  voice: number;

  constructor(host: KnightHost, id: number, spawn: V3, yaw: number, loadout: string, name: string, voice = id) {
    this.host = host;
    this.id = id;
    this.name = name;
    this.voice = voice;
    this.climbScan = id % 3;
    this.eq = Equipment.fromLoadout(loadout);
    vCopy(this.pos, spawn);
    this.yaw = yaw;
    qFromYaw(this.yawQ, yaw);
    const J = host.phys.J;
    this.updSettings = new J.ExtendedUpdateSettings();
    this.updSettings.mStickToFloorStepDown = host.phys.vec(0, -0.45, 0);
    this.updSettings.mWalkStairsStepUp = host.phys.vec(0, 0.38, 0);
    this.gravity = new J.Vec3(0, GRAVITY, 0);
    this.tmpVec = new J.Vec3();
    this.createCapsule();
    this.refreshWeight();
    this.combat = new Combat(this);
    this.anim.sword = GUARD_POSE;
    this.buildGhost();
    this.body.copy(this.ghost);
    this.prevBody.copy(this.ghost);
    this.createRagdoll();
    // campos numéricos já como número real (ver shapes.ts): sem ondas de desotimização no meio da partida
    widenNumbers(this); widenNumbers(this.combat); widenNumbers(this.anim); widenNumbers(this.mountIn, INPUT_REAL);
  }

  get phys() { return this.host.phys; }

  private createCapsule() {
    const J = this.host.phys.J;
    const s = new J.CharacterVirtualSettings();
    s.mMass = 90;
    s.mMaxSlopeAngle = 50 * DEG;
    s.mMaxStrength = 300;
    const ph = this.host.phys;
    const ss = new J.RotatedTranslatedShapeSettings(ph.vec(0, 0.9, 0), ph.quat(q4()), new J.CapsuleShapeSettings(0.6, 0.3));
    s.mShape = ss.Create().Get();
    s.mBackFaceMode = J.EBackFaceMode_CollideWithBackFaces;
    s.mCharacterPadding = 0.02;
    s.mPenetrationRecoverySpeed = 1;
    s.mPredictiveContactDistance = 0.1;
    const plane = new J.Plane(ph.vec(0, 1, 0), -0.3);
    s.mSupportingVolume = plane;
    this.char = new J.CharacterVirtual(s, ph.rvec(this.pos.x, this.pos.y, this.pos.z), ph.quat(q4()), ph.system);
    J.destroy(s); J.destroy(ss); J.destroy(plane);
    this.host.charVsChar.Add(this.char);
    this.char.SetCharacterVsCharacterCollision(this.host.charVsChar);
  }

  /** Armadura vestida, escudo e o que vai na bolsa (saque do BR) pesam; a bolsa conta só em parte (LOOT.bagLoad). */
  refreshWeight() {
    this.armorMass = this.eq.armorMass();
    this.bagMass = this.eq.bagMass();
    this.weight = knightWeight(this.armorMass + (this.eq.shield ? SHIELDS[this.eq.shield.type].mass : 0), this.bagMass);
  }

  /** Tipo do escudo que vai preso no braço esquerdo (forma física), ou null: com arma de duas mãos, arco ou o braço
   *  esquerdo decepado ele vai nas costas. */
  shieldOnArm(): ShieldTypeId | null {
    const sh = this.eq.shield, w = this.eq.weapon;
    if (!sh || this.severed[B.HandL] || this.severed[B.ForearmL] || this.severed[B.UpperArmL]) return null;
    if (w && (WEAPONS[w.type].hands >= 2 || WEAPONS[w.type].head === 'bow')) return null;
    return sh.type;
  }

  /** Escudo no braço, pronto para parar golpes (de pé, braço inteiro, arma de uma mão): o item, ou null. */
  shieldUp(): ShieldItem | null {
    const sh = this.eq.shield;
    return sh && this.anim.shield > 0 && !this.dead && this.state === 'stand' ? sh : null;
  }

  /** Gasta o escudo; sem integridade ele racha e cai do braço. true se rachou. */
  wearShield(amount: number, pos: V3): boolean {
    const sh = this.eq.shield;
    if (!sh) return false;
    sh.integrity -= amount;
    if (sh.integrity > 0) return false;
    this.eq.shield = null;
    this.anim.shield = 0;
    this.onShieldChanged();
    this.host.emit({ type: 'shieldBreak', knight: this.id, pos: vCopy(v3(), pos), shield: shieldSound(sh) });
    return true;
  }

  private swordDef() {
    const w = this.eq.weapon;
    const wt = w ? WEAPONS[w.type] : null;
    // arco vai na mão esquerda (só visual/IK): a mão direita, que tem a solda da arma, fica com um toco
    if (wt?.head === 'bow') return { bladeLength: 0.14, bladeWidth: 0.02, gripLength: 0.06, guardWidth: 0.02, mass: 0.3 };
    // besta: a coronha curta na mão (o arco de aço e o resto são visuais)
    if (wt?.head === 'crossbow') return { bladeLength: 0.3, bladeWidth: 0.04, gripLength: 0.08, guardWidth: 0.05, mass: 1.2, flip: true };
    return wt ? { bladeLength: wt.bladeLength, bladeWidth: wt.bladeWidth, gripLength: wt.gripLength, guardWidth: wt.guardWidth, mass: wt.mass } : null;
  }

  /** Cria o ragdoll na pose atual (LOD de física: sem pulo, com a velocidade da cápsula). */
  createRagdoll(withVel = false) {
    if (this.rag || this.frozen) return;
    this.rag = new Ragdoll(this.host.phys, {
      groupId: this.id + 1,
      extraMass: this.eq.massPerBone(),
      sword: this.swordDef(),
      shield: this.shieldOnArm(),
    }, this.body);
    if (withVel) this.rag.teleport(this.body, this.vel);
    if (this.throwPending) this.applyThrow();
    if (this.combat.grip === 'mordschlag') this.rag.setSword(this.swordDef(), true);
    for (let i = 0; i < BONE_COUNT; i++) if (this.severed[i] && (i === 0 || !this.severed[BONES[i].parent])) this.rag.detach(i, 1000 + this.id * 32 + i);
  }

  /** Empunhadura trocou: a forma física da espada na mão muda (mordschlag segura pela lâmina). */
  onGripChange() {
    if (this.severed[B.HandR]) return;
    this.rag?.setSword(this.swordDef(), this.combat.grip === 'mordschlag');
  }

  destroyRagdoll() {
    if (!this.rag) return;
    this.rag.dispose();
    this.rag = null;
  }

  /** Cadáver assentado: some a física, a pose fica como caiu. */
  freeze() {
    if (this.frozen) return;
    this.destroyRagdoll();
    this.frozen = true;
  }

  /** Armadura mudou (saque): peso, massas do ragdoll e malhas. */
  onArmorChanged() {
    this.refreshWeight();
    if (this.rag) { this.destroyRagdoll(); this.createRagdoll(true); }
    this.gearVersion++;
  }

  /** O escudo mudou (pegou, largou, rachou): peso e a forma da mão esquerda. */
  onShieldChanged() {
    this.refreshWeight();
    if (this.rag && !this.dead) { this.destroyRagdoll(); this.createRagdoll(true); }
    this.gearVersion++;
  }

  /** Troca todo o equipamento pelo de outra classe (prévia do menu), sem recriar o cavaleiro. */
  reequip(loadout: string) {
    const n = Equipment.fromLoadout(loadout), e = this.eq;
    for (const sl of Object.keys(e.armor) as (keyof typeof e.armor)[]) e.armor[sl] = n.armor[sl];
    e.swords[0] = n.swords[0]; e.swords[1] = n.swords[1]; e.dagger = n.dagger;
    e.active = n.active; e.bandages = n.bandages; e.elixirs = n.elixirs; e.arrows = n.arrows; e.bolts = n.bolts; e.essence = n.essence;
    e.shield = n.shield;
    this.onArmorChanged();
    // o ragdoll já foi refeito pela armadura, com a arma nova
    this.onWeaponChanged(false);
  }

  /**
   * Arma da mão mudou (troca de slot, saque). O ragdoll é refeito: só trocar a forma da mão deixava massa, inércia e
   * contatos da arma anterior, e a nova ficava solta (pulso esticado) e girando na mão.
   */
  onWeaponChanged(rebuild = true) {
    this.combat.grip = 'normal';
    if (rebuild && this.rag && !this.severed[B.HandR]) { this.destroyRagdoll(); this.createRagdoll(true); }
    this.gearVersion++;
  }

  /** Troca para o slot 0/1 (espadas) ou 2 (adaga). */
  selectWeapon(slot: number): boolean {
    const e = this.eq;
    if (slot === e.active || this.severed[B.HandR]) return false;
    const w = slot === 2 ? e.dagger : e.swords[slot] ?? null;
    if (!w) return false;
    e.active = slot;
    this.onWeaponChanged();
    return true;
  }

  /** Larga a arma da mão no chão (G). */
  dropActive() {
    const e = this.eq;
    const w = e.weapon;
    if (!w || this.severed[B.HandR]) return;
    const hp = this.body.pos[B.HandR], hr = this.body.rot[B.HandR];
    this.host.dropItem(w, hp, hr, { x: DM.sin(this.yaw) * 1.2, y: 0.5, z: DM.cos(this.yaw) * 1.2 });
    if (e.active === 2) e.dagger = null; else e.swords[e.active] = null;
    e.active = e.swords[0] ? 0 : e.swords[1] ? 1 : e.dagger ? 2 : -1;
    this.combat.interrupt();
    this.onWeaponChanged();
  }

  /** A arma da mão foi arremessada: sai do equipamento e a próxima vem para a mão (a ação em curso continua). */
  throwAway() {
    const e = this.eq;
    if (e.active === 2) e.dagger = null; else if (e.active >= 0) e.swords[e.active] = null;
    e.active = e.swords[0] ? 0 : e.swords[1] ? 1 : e.dagger ? 2 : -1;
    this.onWeaponChanged();
  }

  /** Arma atual tem duas mãos na empunhadura? */
  twoHanded(): boolean {
    const w = this.eq.weapon;
    if (!w) return false;
    const h = WEAPONS[w.type].hands;
    if (this.severed[B.HandL] || this.severed[B.ForearmL] || this.severed[B.UpperArmL]) return false;
    // escudo no braço esquerdo: a espada de mão e meia vai numa mão só
    if (this.eq.shield && h < 2) return false;
    return h >= 2 || (h > 1 && !this.anim.sprint);
  }

  // ---------------- passo ----------------
  /** Antes do passo físico. */
  preStep(input: InputFrame) {
    // montado: sem rolar, chutar, agarrar ou beber (o Espaço é do cavalo); o B passa, só para o combate avisar que na
    // sela não se enfaixa
    if (this.mount >= 0) {
      Object.assign(this.mountIn, input);
      this.mountIn.buttons = input.buttons & ~(BTN.ROLL | BTN.KICK | BTN.GRAB | BTN.DRINK);
      input = this.mountIn;
    }
    this.input = input;
    if (this.frozen) return;
    this.pressed = input.buttons & ~this.prevButtons;
    this.prevButtons = input.buttons;
    this.stateT += DT;
    this.updateStats();
    this.updateState(input);
    this.updateClimbHint(input);
    this.combat.update(input, this.pressed);
    // combate limita giro e passo
    const c = this.combat;
    this.turnRateMul = c.act === 'kick' ? 0.3 : c.striking ? 0.25 : c.attacking ? 0.6 : c.act === 'parried' ? 0.3 : c.act === 'grab' || c.act === 'hold' || c.act === 'toss' || c.act === 'bash' ? 0.5 : 1;
    this.speedMul = c.act === 'kick' ? 0.2 : c.attacking ? (c.dash ? DASH.speed : 0.5) : c.act === 'bandage' ? 0.35 : c.act === 'drink' ? 0.45 : c.act === 'parried' || c.act === 'recoil' ? 0.6
      : c.act === 'grab' || c.act === 'toss' || c.act === 'bash' ? 0.6 : c.act === 'hold' ? 0.3 : c.guard ? 0.7 : 1;
    if (this.mount >= 0) this.mountedMove(input);
    else if (this.state === 'climb') this.climbMove();
    else this.moveCapsule(input);
    this.buildGhost();
    this.driveRagdoll();
  }

  /** Na sela: a cápsula segue o cavalo; o tronco olha para onde mira (até ~65° fora do eixo do cavalo). */
  private mountedMove(input: InputFrame) {
    const k = this;
    const h = k.host.horses![k.mount];
    k.mountT = clamp(k.mountT + (k.mountDir * DT) / HORSE.mountDur, 0, 1);
    const s = smoothstep(0, 1, k.mountT);
    h.saddle(_v);
    // a sela já está onde o cavalo chegou neste passo, mas o ragdoll ainda vai andar um passo de física com a
    // velocidade do alvo: o alvo é a sela de antes do passo, senão o cavaleiro escorrega à frente da sela
    _v.x -= h.pos.x - h.prevPos.x; _v.y -= h.pos.y - h.prevPos.y; _v.z -= h.pos.z - h.prevPos.z;
    const hop = k.mountDir !== 0 && k.mountT > 0 && k.mountT < 1 ? DM.sin(Math.PI * k.mountT) * 0.35 : 0;
    const nx = lerp(k.mountFrom.x, _v.x, s), ny = lerp(k.mountFrom.y, _v.y - 0.95, s) + hop, nz = lerp(k.mountFrom.z, _v.z, s);
    vSet(k.vel, (nx - k.pos.x) / DT, (ny - k.pos.y) / DT, (nz - k.pos.z) / DT);
    vSet(k.pos, nx, ny, nz);
    k.char.SetPosition(k.host.phys.rvec(nx, ny, nz));
    k.onGround = true;
    let aim = input.yaw;
    const lock = input.lockTarget >= 0 ? k.host.knights[input.lockTarget] : null;
    if (lock && !lock.dead && lock !== k) aim = DM.atan2(lock.pos.x - k.pos.x, lock.pos.z - k.pos.z);
    // com arco o tronco gira mais na sela (atirar de lado, como arqueiro montado)
    const twist = k.combat.ranged ? 1.5 : 1.15;
    const target = h.yaw + clamp(wrapAngle(aim - h.yaw), -twist, twist) * s;
    k.yaw = wrapAngle(k.yaw + clamp(wrapAngle(target - k.yaw), -8 * DT, 8 * DT));
    qFromYaw(k.yawQ, k.yaw);
    k.anim.sprint = h.speed > 6 && k.mountT >= 1;
    k.anim.mount = s;
    k.anim.mountYaw = wrapAngle(h.yaw - k.yaw);
    k.anim.mountRear = h.rear;
    k.anim.mountBank = h.lean;
    k.anim.mountGait = h.gait;
    k.anim.mountPhase = h.gaitPhase;
    if (k.mountDir < 0 && k.mountT <= 0) k.host.finishDismount?.(k);
    else if (k.mountDir > 0 && k.mountT >= 1) k.mountDir = 0;
  }

  private updateStats() {
    if (this.dead) return;
    // sangramento
    if (this.bleed > 0) {
      this.bled += Math.min(this.bleed * DT, Math.max(0, this.hp));
      this.hp -= this.bleed * DT;
      this.bleed = Math.max(0, this.bleed - DT * 0.05);
    }
    // treino: ninguém morre sangrando, mas o corte sangra alguns segundos (dá tempo de enfaixar na lição da bandagem;
    // a 2/s o sangue parava em ~0,3 s e a lição quase não dava para fazer)
    if (this.training) { this.bleed = Math.min(2.5, Math.max(0, this.bleed - DT * 0.2)); this.hp = Math.min(100, Math.max(1, this.hp + 6 * DT)); }
    // stamina
    this.staminaDelay = Math.max(0, this.staminaDelay - DT);
    if (this.staminaDelay <= 0) this.stamina = Math.min(100, this.stamina + (STAMINA.regen - this.weight * 6) * (this.vigor > 0 ? ELIXIR.regenMul : 1) * DT);
    // elixir: vigor e a vida que volta aos poucos
    if (this.vigor > 0) this.vigor = Math.max(0, this.vigor - DT);
    if (this.healLeft > 0) {
      const d = Math.min(this.healLeft, ELIXIR.heal / ELIXIR.healSec * DT);
      this.healLeft -= d;
      this.hp = Math.min(100, this.hp + d);
    }
    // essência do feiticeiro (volta sozinha depois de um instante sem conjurar)
    const eq = this.eq;
    eq.essenceDelay = Math.max(0, eq.essenceDelay - DT);
    if (eq.essenceDelay <= 0 && eq.essence < SPELL.max) eq.essence = Math.min(SPELL.max, eq.essence + SPELL.regen * DT);
    // equilíbrio (zerado em pé = queda, decidida em updateState)
    if (this.balance > 0 || this.state !== 'stand') this.balance = Math.min(100, this.balance + (28 + this.weight * 6) * DT);
    this.stun = Math.max(0, this.stun - DT);
    this.ring = Math.max(0, this.ring - DT);
    // força dos motores volta
    if (this.strengthMul < 1) this.strengthMul = Math.min(1, this.strengthMul + this.strengthRecover * DT);
    this.anim.hitReactAmt = Math.max(0, this.anim.hitReactAmt - DT * 3.5);
    this.anim.limpR = Math.max(0, this.anim.limpR - DT * 0.004);
    this.anim.limpL = Math.max(0, this.anim.limpL - DT * 0.004);
    if (this.hp <= 0 && !this.dead) { this.die(this.killer, 'bleed', 'bleed'); return; }
    // gemidos de ferido (sem perna, caído sangrando) e respiração ofegante
    this.voiceT -= DT;
    if (this.voiceT <= 0) {
      const r = this.host.rng;
      const wounded = this.state === 'crawl' || (this.state === 'down' && (this.legless() || (this.hp < 35 && this.bleed > 0.5)));
      if (wounded) {
        this.host.emit({ type: 'voice', knight: this.id, cat: 'moan', intensity: clamp(1 - this.hp / 100 + 0.3, 0.3, 1) });
        this.voiceT = r.range(2.4, 4.6);
      } else if (this.stamina < 22 && this.state === 'stand') {
        this.host.emit({ type: 'voice', knight: this.id, cat: 'breath', intensity: clamp(1 - this.stamina / 22, 0.2, 1) });
        this.voiceT = r.range(1.3, 2.0);
      } else this.voiceT = 0.5;
    }
  }

  useStamina(n: number) {
    this.stamina = Math.max(0, this.stamina - n * STAMINA.costMul);
    this.staminaDelay = STAMINA.delay;
  }

  private setState(s: BodyState, dur = 0) {
    this.state = s;
    this.stateT = 0;
    this.stateDur = dur;
  }

  private legless(): boolean {
    return !!(this.severed[B.ThighR] || this.severed[B.ShinR] || this.severed[B.ThighL] || this.severed[B.ShinL]);
  }

  private updateState(input: InputFrame) {
    const k = this;
    switch (k.state) {
      case 'stand': {
        if (k.balance <= 0) { k.fall(); break; }
        if (k.legless()) { k.fall(2.5); break; }
        // aparado (aberto) não rola para fugir da resposta
        if (k.pressed & BTN.ROLL && k.mount < 0 && k.canAct() && k.combat.act !== 'parried' && k.stamina > 12) {
          // olhando para um obstáculo baixo (e sem pedir direção para o lado/trás) o Espaço escala; senão rola
          if (k.combat.act === 'none' && k.stamina >= CLIMB.minStamina && climbWanted(k, input) && probeClimb(k, k.climb)) k.startClimb();
          else k.startRoll(input);
        }
        break;
      }
      case 'climb':
        if (k.stateT >= k.stateDur) k.finishClimb();
        break;
      case 'roll':
        if (k.stateT >= k.stateDur) k.setState('stand');
        k.invulnerable = k.stateT > 0.06 && k.stateT < 0.06 + clamp(0.24 - k.weight * 0.1, 0.1, 0.24);
        break;
      case 'down':
        if (k.stateT >= k.stateDur && !k.dead && k.stun <= 0 && k.execBy < 0) {
          if (k.legless()) { k.setState('crawl'); break; }
          k.startGetup();
        }
        break;
      case 'getup':
        if (k.stateT >= k.stateDur) { k.setState('stand'); k.balance = Math.max(k.balance, 60); }
        break;
      case 'crawl':
        break;
      case 'dead':
        break;
    }
    if (k.state !== 'roll') k.invulnerable = false;
  }

  /** Dica do Espaço para o HUD e os bots (a mesma sondagem do aperto, a cada 3 passos). */
  private updateClimbHint(input: InputFrame) {
    if (this.state !== 'stand' || this.mount >= 0 || !this.canAct() || this.combat.act !== 'none') { this.climbHint = 0; this.climbScan = 0; return; }
    if (--this.climbScan > 0) return;
    this.climbScan = 3;
    this.climbHint = climbWanted(this, input) && probeClimb(this, this.climb) ? (this.climb.vault ? 2 : 1) : 0;
  }

  /** Começa a escalar o obstáculo achado em this.climb. */
  startClimb() {
    const c = this.climb;
    vCopy(this.climbFrom, this.pos);
    this.useStamina(c.cost);
    this.setState('climb', c.dur);
    this.climbHint = 0;
    this.host.emit({ type: 'voice', knight: this.id, cat: 'effort', intensity: clamp(0.4 + c.h * 0.25, 0.4, 0.9) });
  }

  /** Terminou: de pé em cima (ou do outro lado). */
  private finishClimb() {
    const c = this.climb;
    this.teleportCapsule(c.lx, c.ly, c.lz);
    vSet(this.vel, 0, 0, 0);
    this.onGround = true;
    this.setState('stand');
    this.host.emit({ type: 'footstep', knight: this.id, pos: v3(c.lx, c.ly, c.lz), surface: surfaceAt(this.host.world, c.lx, c.ly, c.lz), heavy: this.weight * (c.vault ? 1.2 : 0.8) });
  }

  /**
   * Escalando: a cápsula segue um caminho roteirizado (encosta, sobe, passa por cima, desce do outro lado) e o corpo
   * vai atrás pelo fantasma. Golpe no meio derruba (fall).
   */
  private climbMove() {
    const k = this, c = k.climb;
    const t = clamp(k.stateT / k.stateDur, 0, 1);
    k.yaw = wrapAngle(k.yaw + clamp(wrapAngle(c.yaw - k.yaw), -10 * DT, 10 * DT));
    qFromYaw(k.yawQ, k.yaw);
    const app = smoothstep(0, 0.15, t);
    const ax = lerp(k.climbFrom.x, c.sx, app), az = lerp(k.climbFrom.z, c.sz, app);
    let nx: number, ny: number, nz: number;
    if (!c.vault) {
      const up = smoothstep(0.1, 0.6, t), fw = smoothstep(0.6, 0.92, t);
      ny = lerp(lerp(k.climbFrom.y, c.ey + 0.03, up), c.ly, fw);
      nx = lerp(ax, c.lx, fw); nz = lerp(az, c.lz, fw);
    } else {
      const up = smoothstep(0.06, 0.4, t), ov = smoothstep(0.28, 0.8, t), dn = smoothstep(0.62, 0.96, t);
      ny = lerp(lerp(k.climbFrom.y, c.ey + 0.06, up), c.ly, dn);
      nx = lerp(ax, c.lx, ov); nz = lerp(az, c.lz, ov);
    }
    vSet(k.vel, (nx - k.pos.x) / DT, (ny - k.pos.y) / DT, (nz - k.pos.z) / DT);
    vSet(k.pos, nx, ny, nz);
    const tv = k.tmpVec;
    tv.Set(0, 0, 0);
    k.char.SetLinearVelocity(tv);
    k.char.SetPosition(k.host.phys.rvec(nx, ny, nz));
    k.onGround = true;
  }

  /** Pode iniciar ação (não está caído, rolando ou levantando). */
  canAct(): boolean {
    return this.state === 'stand' && this.stun <= 0 && !this.dead && this.execBy < 0 && this.combat.act !== 'hold' && this.combat.act !== 'held';
  }

  startRoll(input: InputFrame) {
    const mx = input.moveX, mz = input.moveZ;
    const has = DM.hypot(mx, mz) > 0.2;
    // direção no mundo
    const cy = DM.cos(input.yaw), sy = DM.sin(input.yaw);
    let wx: number, wz: number;
    if (has) { wx = sy * mz - cy * mx; wz = cy * mz + sy * mx; } else { wx = -DM.sin(this.yaw); wz = -DM.cos(this.yaw); }
    const l = DM.hypot(wx, wz) || 1; wx /= l; wz /= l;
    // direção relativa ao corpo
    const fx = DM.sin(this.yaw), fz = DM.cos(this.yaw);
    const along = wx * fx + wz * fz, side = wx * fz - wz * fx; // side > 0 = esquerda (+X local)
    this.rollDir = Math.abs(along) >= Math.abs(side) ? (along >= 0 ? 'f' : 'b') : side > 0 ? 'l' : 'r';
    const dur = 0.72 + this.weight * 0.3;
    const dist = 2.7 - this.weight * 0.6;
    vSet(this.rollVel, wx * dist / dur, 0, wz * dist / dur);
    this.useStamina(16 + this.weight * 14);
    this.setState('roll', dur);
    this.host.emit({ type: 'roll', knight: this.id, pos: vCopy(v3(), this.pos) });
    this.host.emit({ type: 'voice', knight: this.id, cat: 'effort', intensity: 0.5 });
  }

  fall(extra = 0) {
    if (this.state === 'down' || this.state === 'dead') return;
    // derrubado escalando: cai de onde está (a cápsula volta a ter gravidade)
    if (this.state === 'climb') { this.onGround = false; this.vel.y = Math.min(this.vel.y, 0); }
    if (this.mount >= 0) { this.host.unseat?.(this); extra += 0.6; }
    this.setState('down', 1.3 + extra + this.weight * 0.3);
    this.strengthMul = 0.04; this.strengthRecover = 0;
    this.host.emit({ type: 'fall', knight: this.id, pos: vCopy(v3(), this.body.pos[B.Pelvis]) });
  }

  /** Arremesso do agarrão: cai com o tronco indo para dir e as pernas varridas para o outro lado. */
  thrown(dir: V3, speed: number) {
    if (this.dead) return;
    vSet(this.throwVel, dir.x * speed, 0, dir.z * speed);
    this.throwPending = true;
    this.fall(0.5);
    if (this.rag) this.applyThrow();
  }

  private applyThrow() {
    const rag = this.rag;
    this.throwPending = false;
    if (!rag) return;
    const t = this.throwVel;
    for (let i = 0; i < BONE_COUNT; i++) {
      if (this.severed[i]) continue;
      const leg = i === B.ThighR || i === B.ThighL || i === B.ShinR || i === B.ShinL || i === B.FootR || i === B.FootL;
      const m = rag.mass[i];
      const s = leg ? -0.55 : 1, up = leg ? 2.4 : 0.6;
      rag.impulse(i, this.body.pos[i], { x: t.x * s * m, y: up * m, z: t.z * s * m });
    }
  }

  private startGetup() {
    // de bruços ou de costas? frente do peito (+Z local) aponta para baixo = de bruços
    const chestF = qRot(_v, this.body.rot[B.Chest], { x: 0, y: 0, z: 1 });
    const prone = chestF.y < 0;
    const head = this.body.pos[B.Head], pel = this.body.pos[B.Pelvis];
    let hx = head.x - pel.x, hz = head.z - pel.z;
    const hl = DM.hypot(hx, hz) || 1; hx /= hl; hz /= hl;
    this.yaw = prone ? DM.atan2(hx, hz) : DM.atan2(-hx, -hz);
    qFromYaw(this.yawQ, this.yaw);
    // cápsula vai para a pelve. Se o corpo ficou mais alto que a cápsula (ela escorregou encosta abaixo, ou foi
    // expulsa de um muro), sobe até o chão de lá: ficando abaixo do terreno, ela caía para sempre por baixo do mapa
    const gy = this.host.phys.groundHeight(pel.x, pel.z, pel.y + 0.6, -Infinity);
    this.teleportCapsule(pel.x, gy > this.pos.y + 0.25 ? gy + 0.02 : this.pos.y, pel.z);
    // captura a pose real como pose local relativa ao novo yaw
    this.captureLocal(this.captured);
    this.anim.prone = prone;
    this.setState('getup', 1.45 + this.weight * 0.45);
    this.strengthMul = 0.35; this.strengthRecover = 0.9;
    this.host.emit({ type: 'getup', knight: this.id });
  }

  /** Converte a pose real (ragdoll) em rotações locais (referencial de yaw atual). */
  captureLocal(out: Pose) {
    const b = this.body;
    qMul(out.rot[B.Pelvis], qConj(_q, this.yawQ), b.rot[B.Pelvis]);
    for (let i = 1; i < BONE_COUNT; i++) {
      qMul(out.rot[i], qConj(_q, b.rot[BONES[i].parent]), b.rot[i]);
      qNorm(out.rot[i], out.rot[i]);
    }
    vSet(_v, b.pos[B.Pelvis].x - this.pos.x, b.pos[B.Pelvis].y - this.pos.y, b.pos[B.Pelvis].z - this.pos.z);
    qRot(out.pelvis, qConj(_q, this.yawQ), _v);
  }

  /** Leva o cavaleiro inteiro (cápsula, pose e ragdoll) para (x,y,z). */
  teleport(x: number, y: number, z: number) {
    this.teleportCapsule(x, y, z);
    this.buildGhost();
    this.body.copy(this.ghost);
    this.prevBody.copy(this.ghost);
    this.rag?.teleport(this.ghost);
  }

  teleportCapsule(x: number, y: number, z: number) {
    vSet(this.pos, x, y, z);
    this.ghostPrimed = false;
    this.char.SetPosition(this.host.phys.rvec(x, y, z));
  }

  /** Alvo do passo para dentro: armando ou no começo do golpe, o travado ou o inimigo de pé no cone da mira. */
  private stepInTarget(lock: Knight | null): Knight | null {
    const c = this.combat;
    if (!this.eq.weapon || !(c.act === 'cut' || c.act === 'thrust')) return null;
    if (!(c.phase === 'wind' || (c.phase === 'strike' && c.t < 0.12))) return null;
    const reach = WEAPONS[this.eq.weapon.type].reach;
    const fx = DM.sin(this.yaw), fz = DM.cos(this.yaw);
    const ok = (o: Knight) => {
      if (o === this || o.dead || o.state !== 'stand' || (this.team >= 0 && o.team === this.team)) return -1;
      const dx = o.pos.x - this.pos.x, dz = o.pos.z - this.pos.z, d = DM.hypot(dx, dz);
      if (d < 0.5 || d > reach + STEP_IN.extra || Math.abs(o.pos.y - this.pos.y) > 1) return -1;
      const cos = (dx * fx + dz * fz) / d;
      return cos < DM.cos(STEP_IN.cone) ? -1 : d - cos;
    };
    if (lock) return ok(lock) >= 0 ? lock : null;
    let best: Knight | null = null, bs = Infinity;
    for (const o of this.host.knights) { const sc = ok(o); if (sc >= 0 && sc < bs) { bs = sc; best = o; } }
    return best;
  }

  private moveCapsule(input: InputFrame) {
    const k = this;
    const J = k.host.phys.J;
    // Lixo de memória: número passado a (ou devolvido por) função que o V8 não embute vira objeto no heap, e esta
    // função é grande demais para embutir quase nada. Seno e cosseno saem juntos num objeto fixo (_sc) e as contas
    // pequenas (clamp, approach, wrapAngle) vão escritas aqui; a conta é a mesma, número a número.
    // direção pedida no mundo (relativa à câmera)
    _sc.a = input.yaw; sinCosOf(_sc);
    const cy = _sc.c, sy = _sc.s;
    readGroundNormal(k.char, k.onGround, _gn);
    const ix = input.moveX, iz = input.moveZ;
    const mx = ix < -1 ? -1 : ix > 1 ? 1 : ix, mz = iz < -1 ? -1 : iz > 1 ? 1 : iz;
    k.moveWorld.x = sy * mz - cy * mx; k.moveWorld.y = 0; k.moveWorld.z = cy * mz + sy * mx;
    const mag = Math.min(1, DM.hypot(k.moveWorld.x, k.moveWorld.z));
    const sprint = !!(input.buttons & BTN.SPRINT) && mag > 0.3 && k.stamina > 1 && k.state === 'stand' && k.turnRateMul >= 1 && !k.combat.busy && !k.combat.guard;
    k.anim.sprint = sprint;
    let desired = 0;
    let tx = 0, tz = 0;
    const ex = k.combat.exec;
    const hp = k.state === 'stand' && !k.dead ? k.combat.holdPartner() : null;
    if (hp) {
      // agarrados: os dois se encaram a um palmo; quem segura pode arrastar (devagar), quem é seguro vai junto
      const dx = hp.pos.x - k.pos.x, dz = hp.pos.z - k.pos.z, d = DM.hypot(dx, dz) || 1;
      const holder = k.combat.act === 'hold';
      const pull = clamp((d - GRAP.dist) * 5, -1.5, 1.5) * (holder ? 0.35 : 0.65);
      let vx = dx / d * pull, vz = dz / d * pull;
      if (holder && mag > 0.2) { const walk = (1.75 - 0.3 * k.weight) * 0.4 * mag; vx += k.moveWorld.x / mag * walk; vz += k.moveWorld.z / mag * walk; }
      else if (!holder) {
        // segue quem arrasta
        const o = hp.vel; vx += o.x * 0.9; vz += o.z * 0.9;
      }
      desired = DM.hypot(vx, vz);
      if (desired > 1e-4) { tx = vx / desired; tz = vz / desired; }
      const targetYaw = DM.atan2(dx, dz);
      k.yaw = wrapAngle(k.yaw + clamp(wrapAngle(targetYaw - k.yaw), -6 * DT, 6 * DT));
    } else if (ex && k.state === 'stand') {
      // execução: vai até o ponto de apoio e encara o alvo
      const sx = k.combat.execStand.x - k.pos.x, sz = k.combat.execStand.z - k.pos.z;
      const d = DM.hypot(sx, sz);
      desired = Math.min(2.2, d * 6);
      if (d > 1e-3) { tx = sx / d; tz = sz / d; }
      const p = k.combat.execPoint;
      const targetYaw = DM.atan2(p.x - k.pos.x, p.z - k.pos.z);
      k.yaw = wrapAngle(k.yaw + clamp(wrapAngle(targetYaw - k.yaw), -7 * DT, 7 * DT));
    } else if (k.combat.act === 'loot' && k.combat.lootStand && k.state === 'stand' && !k.dead) {
      // saque: um passo até o baú/cadáver e encara o que revista
      const st = k.combat.lootStand, at = k.combat.lootAt!;
      const sx = st.x - k.pos.x, sz = st.z - k.pos.z, d = DM.hypot(sx, sz);
      desired = d > 0.08 ? Math.min(1.3, d * 4) : 0;
      if (d > 1e-3) { tx = sx / d; tz = sz / d; }
      const targetYaw = DM.atan2(at.x - k.pos.x, at.z - k.pos.z);
      k.yaw = wrapAngle(k.yaw + clamp(wrapAngle(targetYaw - k.yaw), -6 * DT, 6 * DT));
    } else if (k.state === 'stand' && !k.dead) {
      const walk = 1.75 - 0.3 * k.weight, run = runSpeed(k.weight), jogV = 2.85 - 0.55 * k.weight;
      const jog = !sprint && !!(input.buttons & BTN.JOG) && !k.combat.busy && !k.combat.guard;
      desired = (sprint ? run : jog ? jogV : walk) * mag * k.speedMul;
      if (k.stun > 0) desired *= 0.35;
      if (k.combat.act === 'draw') desired *= k.combat.phase === 'wind' ? 0.5 : 0.75; // tensionando o arco: passo curto
      if (k.combat.act === 'reload') desired *= 0.4; // girando a manivela da besta: quase parado
      if (k.combat.act === 'wave') desired *= 0.3; // repulsão: firma os pés
      const limp = Math.max(k.anim.limpR, k.anim.limpL);
      desired *= 1 - limp * 0.45;
      if (mag > 1e-3) { tx = k.moveWorld.x / mag; tz = k.moveWorld.z / mag; }
      // andar para trás é mais lento
      _sc.a = k.yaw; sinCosOf(_sc);
      const back = tx * _sc.s + tz * _sc.c;
      if (back < -0.3) desired *= 0.72;
      // subida: um pouco mais devagar, de propósito (descida sem bônus)
      desired *= uphillFactor(_gn, tx, tz, 0.3);
      if (sprint) k.useStaminaSoft(9 * DT);
      // giro: correndo vira para onde corre; senão encara a câmera (ou o alvo travado)
      let targetYaw = input.yaw;
      const lock = input.lockTarget >= 0 ? k.host.knights[input.lockTarget] : null;
      if (lock && !lock.dead && lock !== k) targetYaw = DM.atan2(lock.pos.x - k.pos.x, lock.pos.z - k.pos.z);
      if (sprint) targetYaw = DM.atan2(tx, tz);
      // passo para dentro do golpe: avança até o alvo que está um pouco além do alcance e se vira para ele
      const si = k.stepInTarget(lock && !lock.dead && lock !== k ? lock : null);
      if (si) {
        const dx = si.pos.x - k.pos.x, dz = si.pos.z - k.pos.z, d = DM.hypot(dx, dz) || 1;
        const want = WEAPONS[k.eq.weapon!.type].reach - STEP_IN.keep;
        const v = clamp((d - want) * 6, 0, STEP_IN.speed);
        const vx = tx * desired + (dx / d) * v, vz = tz * desired + (dz / d) * v;
        desired = DM.hypot(vx, vz);
        if (desired > 1e-4) { tx = vx / desired; tz = vz / desired; }
        targetYaw = DM.atan2(dx, dz);
      }
      const rate = (sprint ? 6 : 8) * k.turnRateMul * (k.stun > 0 ? 0.4 : 1) * (si ? 1.6 : 1);
      let dy = targetYaw - k.yaw;
      while (dy > Math.PI) dy -= Math.PI * 2;
      while (dy < -Math.PI) dy += Math.PI * 2;
      const lo = -rate * DT, hi = rate * DT;
      let ny = k.yaw + (dy < lo ? lo : dy > hi ? hi : dy);
      while (ny > Math.PI) ny -= Math.PI * 2;
      while (ny < -Math.PI) ny += Math.PI * 2;
      k.yaw = ny;
    } else if (k.state === 'roll') {
      const t = k.stateT / k.stateDur;
      const prof = DM.pow(DM.sin(Math.PI * clamp(t * 1.05, 0, 1)), 0.6) * 1.28;
      tx = k.rollVel.x; tz = k.rollVel.z; desired = prof;
    } else if (k.state === 'crawl' && k.execBy < 0 && !k.dead) {
      desired = 0.35 * mag; if (mag > 1e-3) { tx = k.moveWorld.x / mag; tz = k.moveWorld.z / mag; }
      if (mag > 0.2) k.yaw = wrapAngle(k.yaw + clamp(wrapAngle(DM.atan2(tx, tz) - k.yaw), -1.2 * DT, 1.2 * DT));
    }
    qFromYaw(k.yawQ, k.yaw);
    // aceleração
    const accel = k.state === 'roll' ? 60 : sprint ? 9 : 12;
    _dv.x = tx * desired + k.push.x; _dv.z = tz * desired + k.push.z;
    if (k.state === 'stand' && !k.dead && !hp && !ex && k.mount < 0 && k.execBy < 0 && k.combat.act !== 'loot') keepApart(k);
    const dvx = _dv.x, dvz = _dv.z, md = accel * DT;
    const vx0 = k.vel.x, vz0 = k.vel.z;
    k.vel.x = vx0 < dvx ? Math.min(vx0 + md, dvx) : Math.max(vx0 - md, dvx);
    k.vel.z = vz0 < dvz ? Math.min(vz0 + md, dvz) : Math.max(vz0 - md, dvz);
    k.push.x *= 0.85; k.push.z *= 0.85;
    // gravidade
    if (k.onGround) k.vel.y = Math.min(0, k.vel.y); else k.vel.y += GRAVITY * DT;
    const tv = k.tmpVec;
    // no chão a velocidade vai deitada na rampa, com a mesma horizontal (ver physics/ground.ts)
    tv.Set(k.vel.x, k.onGround ? alongGround(_gn, k.vel.x, k.vel.z) : k.vel.y, k.vel.z);
    k.char.SetLinearVelocity(tv);
    // a pé: bate no estático e no corpo dos cavalos (o cavalo é sólido; ver horse.ts, peças do corpo)
    k.char.ExtendedUpdate(DT, k.gravity, k.updSettings, k.host.phys.bpFilterWalker, k.host.phys.objFilterWalker, k.host.phys.bodyFilter, k.host.phys.shapeFilter, k.host.phys.iface.GetTempAllocator());
    const p = k.char.GetPosition();
    const nx = p.GetX(), ny = p.GetY(), nz = p.GetZ();
    // velocidade real (após colisão). Não passa da pedida: a cápsula expulsa de um muro (levantando colado nele,
    // descendo do cavalo) andava ~10 m/s nesse passo, e essa velocidade ficava, escorregando o cavaleiro metros para longe
    const want = DM.hypot(k.vel.x, k.vel.z) + 0.5;
    k.vel.x = (nx - k.pos.x) / DT; k.vel.z = (nz - k.pos.z) / DT;
    const got = DM.hypot(k.vel.x, k.vel.z);
    if (got > want) { k.vel.x *= want / got; k.vel.z *= want / got; }
    vSet(k.pos, nx, ny, nz);
    k.onGround = k.char.GetGroundState() === J.EGroundState_OnGround;
    if (k.onGround && k.vel.y < 0) k.vel.y = 0;
    // fase da marcha
    const sp = DM.hypot(k.vel.x, k.vel.z);
    const run = smoothstep(2.2, 3.6, sp);
    const stride = lerp(1.2, 2.3, run) * clamp(sp / lerp(1.6, 4.2, run), 0.4, 1.3);
    if (k.state === 'crawl') k.gaitPhase += sp / 0.5 * Math.PI * 2 * DT;
    else if (sp > 0.05) k.gaitPhase += (sp / stride) * Math.PI * 2 * DT;
    k.emitFootsteps(sp);
  }

  useStaminaSoft(n: number) { this.stamina = Math.max(0, this.stamina - n * STAMINA.costMul); this.staminaDelay = Math.max(this.staminaDelay, 0.3); }

  private emitFootsteps(speed: number) {
    if (this.state !== 'stand' || speed < 0.3) return;
    const run = smoothstep(2.2, 3.6, speed);
    const stanceFrac = lerp(0.62, 0.42, run);
    for (let f = 0; f < 2; f++) {
      const u = (((this.gaitPhase + f * Math.PI) / (Math.PI * 2)) % 1 + 1) % 1;
      if (u < this.lastFootU[f] && u < stanceFrac) {
        const foot = this.body.pos[f === 0 ? B.FootR : B.FootL];
        this.host.emit({ type: 'footstep', knight: this.id, pos: vCopy(v3(), foot), surface: surfaceAt(this.host.world, this.pos.x, this.pos.y, this.pos.z), heavy: this.weight * (0.6 + run * 0.6) });
      }
      this.lastFootU[f] = u;
    }
  }

  /** Monta a pose fantasma a partir do estado. */
  buildGhost() {
    if (this.ghostPrimed) this.prevGhost.copy(this.ghost);
    const a = this.anim;
    a.state = this.state;
    a.t = this.stateDur > 0 ? clamp(this.stateT / this.stateDur, 0, 1) : 0;
    a.rollDir = this.rollDir;
    if (this.state === 'climb') {
      // borda (mãos) no referencial do corpo: x esquerda, z frente
      const c = this.climb, dx = c.ex - this.pos.x, dz = c.ez - this.pos.z, cy = DM.cos(this.yaw), sy = DM.sin(this.yaw);
      vSet(a.climbEdge, dx * cy - dz * sy, c.ey - this.pos.y, dx * sy + dz * cy);
      a.climbVault = c.vault;
    }
    // velocidade local
    const c = DM.cos(-this.yaw), s = DM.sin(-this.yaw);
    a.localVel.x = this.vel.x * c + this.vel.z * s;
    a.localVel.z = -this.vel.x * s + this.vel.z * c;
    a.gaitPhase = this.gaitPhase;
    a.pitch = this.input?.pitch ?? 0;
    // arremessando, a esquerda solta a lança (vai à frente, apontando)
    a.twoHanded = this.twoHanded() && this.combat.act !== 'toss';
    const w = this.eq.weapon;
    if (!w || this.severed[B.HandR]) a.sword = null;
    a.freeLeftArm = !!(this.severed[B.HandL] || this.severed[B.ForearmL]);
    a.bowLeft = !!w && WEAPONS[w.type].head === 'bow' && !a.freeLeftArm;
    // escudo: só com arma de uma mão (ou nenhuma); a guarda (botão direito) sobe o escudo
    const sh = this.eq.shield;
    a.shield = sh && !a.freeLeftArm && !a.twoHanded && !a.bowLeft ? (sh.type === 'heater' ? 2 : 1) : 0;
    const up = a.shield && (this.combat.guard || this.combat.act === 'bash' || this.forceShieldUp) ? 1 : 0;
    a.shieldUp += (up - a.shieldUp) * Math.min(1, DT * 10);
    // besta: a esquerda segura a coronha à frente da direita; cajado: a esquerda um palmo acima da direita (abaixo, a
    // 42 cm, ficava fora do alcance do braço com o cajado em guarda e a mão esquerda boiava na barriga)
    a.leftHandOffset = w ? (WEAPONS[w.type].head === 'crossbow' ? 0.3 : WEAPONS[w.type].head === 'staff' ? 0.15 : -Math.min(0.11, WEAPONS[w.type].gripLength * 0.45)) : -0.1;
    a.tightWrist = !!w && WEAPONS[w.type].head === 'staff';
    // adaga: o armado do corte pedia a mão girada além do pulso e ela virava na mão (ver distributeTwist)
    a.handTwistMax = w && w.type === 'dagger' ? DAGGER_HAND_TWIST : 0;
    a.gripFlip = !!w && WEAPONS[w.type].head === 'crossbow';
    a.bladeReach = w && WEAPONS[w.type].head !== 'bow' ? 0.07 + WEAPONS[w.type].bladeLength : 0;
    // cajado: a esquerda segura a haste acima da direita e o pé do cajado já fica ao lado do corpo
    const hd = w ? WEAPONS[w.type].head : undefined;
    a.buttReach = w && hd !== 'bow' && hd !== 'crossbow' && hd !== 'staff' ? WEAPONS[w.type].gripLength + 0.01 : 0;
    // correndo a pé com arma de duas mãos (as de uma mão passam longe das coxas: 2 cm em média), a arma contorna as
    // coxas depois de um tempo sem golpe nem guarda (entre aparo e resposta não: lá cada quadro conta) e solta logo que
    // um golpe ou a guarda começa
    this.restT = this.combat.act === 'none' && !this.combat.guard && this.mount < 0 && this.anim.sprint && a.twoHanded ? this.restT + DT : 0;
    const rest = this.restT > REST_KEEP_SEC ? 1 : 0;
    a.keepOff += (rest - a.keepOff) * Math.min(1, DT * (rest ? 8 : 40));
    a.legless = this.legless();
    if (this.state === 'getup') {
      a.captured = this.captured;
      a.capturedBlend = 1 - smoothstep(0, 0.3, a.t);
    } else if (this.state === 'down' || this.state === 'dead') {
      this.captureLocal(this.captured);
      a.captured = this.captured; a.capturedBlend = 0;
    } else { a.captured = null; a.capturedBlend = 0; }
    animate(a, this.pose);
    forwardKinematics(this.pose, this.pos, this.yawQ, this.ghost);
    // velocidades do fantasma (feed-forward da pelve)
    const gp = this.ghost.pos[B.Pelvis], gr = this.ghost.rot[B.Pelvis];
    if (this.ghostPrimed) {
      vSet(this.ghostVel, (gp.x - this.prevGhostPel.x) / DT, (gp.y - this.prevGhostPel.y) / DT, (gp.z - this.prevGhostPel.z) / DT);
      const l = DM.hypot(this.ghostVel.x, this.ghostVel.y, this.ghostVel.z);
      if (l > 9) vSet(this.ghostVel, this.ghostVel.x * 9 / l, this.ghostVel.y * 9 / l, this.ghostVel.z * 9 / l);
      qMul(_q, gr, qConj(_q2, this.prevGhostRot));
      qToRotVec(this.ghostAng, qNorm(_q, _q));
      vSet(this.ghostAng, this.ghostAng.x / DT, this.ghostAng.y / DT, this.ghostAng.z / DT);
      const la = DM.hypot(this.ghostAng.x, this.ghostAng.y, this.ghostAng.z);
      if (la > 14) vSet(this.ghostAng, this.ghostAng.x * 14 / la, this.ghostAng.y * 14 / la, this.ghostAng.z * 14 / la);
    } else { vSet(this.ghostVel, 0, 0, 0); vSet(this.ghostAng, 0, 0, 0); this.ghostPrimed = true; this.prevGhost.copy(this.ghost); }
    vCopy(this.prevGhostPel, gp); qCopy(this.prevGhostRot, gr);
  }

  private driveRagdoll() {
    const rag = this.rag;
    if (!rag) return;
    let strength = 1, pelvisDrive = 1, assist = 0;
    switch (this.state) {
      case 'stand': strength = this.strengthMul; pelvisDrive = clamp(this.strengthMul * 1.3, 0, 1); assist = 0.12 * this.strengthMul * this.strengthMul; break;
      case 'roll': {
        const t = this.stateT / this.stateDur;
        strength = 0.9; pelvisDrive = 1; assist = 0.55 * (1 - smoothstep(0.85, 1, t)) + 0.15;
        break;
      }
      case 'climb': {
        const t = this.stateT / this.stateDur;
        strength = 1; pelvisDrive = 1; assist = 0.45 * (1 - smoothstep(0.88, 1, t)) + 0.15;
        break;
      }
      case 'getup': {
        const t = this.stateT / this.stateDur;
        strength = lerp(0.35, 1, smoothstep(0, 0.6, t)) * Math.max(this.strengthMul, 0.35);
        pelvisDrive = smoothstep(0.0, 0.45, t);
        assist = smoothstep(0.05, 0.4, t) * 0.35 * (1 - smoothstep(0.85, 1, t));
        break;
      }
      case 'crawl': strength = 0.55; pelvisDrive = 0.25; break;
      case 'down': strength = 0.04; pelvisDrive = 0; break;
      case 'dead': strength = 0; pelvisDrive = 0; break;
    }
    rag.strength = strength;
    rag.pelvisDrive = pelvisDrive;
    // em pé/rolando/levantando o chão é da cápsula: pernas animadas atravessam o estático
    const upright = this.state === 'stand' || this.state === 'roll' || this.state === 'climb' || (this.state === 'getup' && this.stateT / this.stateDur > 0.55);
    rag.setLegsOnStatic(!upright);
    vCopy(this.pelvisTarget.pos, this.ghost.pos[B.Pelvis]);
    qCopy(this.pelvisTarget.rot, this.ghost.rot[B.Pelvis]);
    rag.setFriction(this.state === 'roll' ? 0.08 : this.state === 'getup' ? 0.9 : 0.6);
    if (this.holdsHilt()) leftArmToHilt(this.anim, this.pose, this.body, this.gripHist);
    else vSet(this.gripHist.bias, 0, 0, 0);
    rag.drive(this.pose.rot, this.pelvisTarget, this.ghostVel, this.body, this.ghostAng);
    rag.assistAll(this.ghost, this.prevGhost, assist, this.body);
    // mãos: assistência de mundo durante o golpe (precisão da lâmina)
    const ha = this.combat.handAssist * Math.min(1, this.strengthMul);
    if (ha > 0 && this.state === 'stand') {
      // a posição segue com folga (a física manda), a orientação da lâmina (gume) segue firme
      const ff = this.combat.act === 'mord' && this.combat.phase === 'strike' ? this.prevGhost : null;
      rag.assist(B.HandR, this.ghost.pos[B.HandR], this.ghost.rot[B.HandR], ha, this.body, Math.min(0.85, ha * 2.4), ff);
      // besta: a esquerda segue o fantasma como antes (vai girada na mão, ver gripFlip)
      if (!this.holdsHilt() && this.anim.twoHanded && this.combat.grabAmt <= 0) rag.assist(B.HandL, this.ghost.pos[B.HandL], this.ghost.rot[B.HandL], ha * 0.6, this.body);
    }
    if (this.holdsHilt()) this.holdHilt(rag, Math.max(GRIP_HOLD * Math.min(1, this.strengthMul), ha * 0.6));
  }

  /** Arma de duas mãos (menos a besta), de pé: a mão esquerda segura o cabo da arma real (ver holdHilt e leftArmToHilt). */
  private holdsHilt() {
    const head = this.eq.weapon ? WEAPONS[this.eq.weapon.type].head : null;
    return this.anim.twoHanded && head !== 'crossbow' && !this.anim.freeLeftArm && !this.anim.bowLeft && !!this.anim.sword && this.combat.grabAmt <= 0 && this.state === 'stand';
  }
  /** cotovelo/giro do braço esquerdo refeito contra o corpo físico (separado do fantasma) e o termo integral */
  private readonly gripHist = newGripHold();
  /**
   * Mão esquerda puxada para o cabo da arma real (antes: para a mão do fantasma, e só no golpe). Os motores do braço
   * levam a mão perto (leftArmToHilt); isto fecha o resto e acompanha o cabo no golpe rápido. O alvo é o ponto do cabo
   * na mão direita física, mesma orientação (como no animador). Só a mão esquerda é puxada, nunca a arma.
   */
  private holdHilt(rag: Ragdoll, gain: number) {
    const a = this.anim, off = a.grip === 'half' ? 0.48 : a.grip === 'mordschlag' ? 0.18 : a.leftHandOffset;
    const r = this.body.rot[B.HandR], pr = this.prevBody.rot[B.HandR], p = this.body.pos[B.HandR], pp = this.prevBody.pos[B.HandR];
    qRot(_v, r, Z_AXIS); qRot(_v2, pr, Z_AXIS);
    const tx = p.x + _v.x * off, ty = p.y + _v.y * off, tz = p.z + _v.z * off;
    // assist puxa (alvo - mão) * 0,5 por passo; somar 2 × o passo do cabo dá a velocidade do cabo de alimentação direta
    vSet(_v, tx + 2 * (tx - pp.x - _v2.x * off), ty + 2 * (ty - pp.y - _v2.y * off), tz + 2 * (tz - pp.z - _v2.z * off));
    rag.assist(B.HandL, _v, r, gain, this.body);
  }

  /** Depois do passo físico. */
  postStep() {
    this.prevBody.copy(this.body);
    if (this.frozen) return;
    if (this.rag) this.rag.read(this.body);
    else this.body.copy(this.ghost);
    const pel = this.body.pos[B.Pelvis];
    if (!vIsFinite(pel)) {
      // nunca deveria acontecer: reconstrói o ragdoll
      this.destroyRagdoll(); this.body.copy(this.ghost); this.createRagdoll();
      return;
    }
    // cambaleio/queda: a cápsula segue a pelve
    const tgt = this.ghost.pos[B.Pelvis];
    const dx = pel.x - tgt.x, dz = pel.z - tgt.z;
    const off = DM.hypot(dx, dz);
    if (this.state === 'down' || this.state === 'dead' || this.state === 'crawl') {
      this.push.x = dx * 6; this.push.z = dz * 6;
    } else if (off > 0.12 && this.state === 'stand') {
      const k = clamp((off - 0.12) * 5, 0, 1) * (1.2 - this.strengthMul);
      this.push.x += dx * 8 * k * DT * 60 * 0.1; this.push.z += dz * 8 * k * DT * 60 * 0.1;
      // muito desequilibrado: perde equilíbrio
      if (off > 0.55) this.balance -= 120 * DT;
    }
    // tronco muito inclinado: cai
    if (this.state === 'stand') {
      const up = qRot(_v2, this.body.rot[B.Chest], { x: 0, y: 1, z: 0 });
      if (up.y < 0.35) this.balance = 0;
    }
  }

  /** Cambaleio: os motores perdem força e o corpo cede na direção do golpe. src = direção de onde veio (mundo). */
  stagger(amount: number, src: V3) {
    if (this.dead) return;
    if (this.state === 'climb') { this.fall(0.3); return; }
    const a = clamp(amount, 0, 1.5);
    this.strengthMul = Math.min(this.strengthMul, clamp(1 - 0.55 * a, 0.2, 0.92));
    this.strengthRecover = 1.1;
    this.hitReact(src, Math.min(1, 0.4 + a));
    this.push.x -= src.x * 1.6 * a; this.push.z -= src.z * 1.6 * a;
    if (this.combat.act !== 'none' && this.combat.phase === 'wind') this.combat.interrupt();
    this.host.emit({ type: 'stagger', knight: this.id, strength: a });
  }

  /** Reação visual a golpe (tronco e cabeça vão para trás). src = direção de onde veio, em mundo. */
  hitReact(src: V3, amt: number) {
    const c = DM.cos(-this.yaw), s = DM.sin(-this.yaw);
    vSet(this.anim.hitReact, src.x * c + src.z * s, 0, -src.x * s + src.z * c);
    this.anim.hitReactAmt = Math.max(this.anim.hitReactAmt, amt);
  }

  /** Arranca a subárvore do osso (corte). */
  sever(bone: number, attacker: number, dir: V3, pos: V3, speed: number) {
    if (this.severed[bone]) return;
    for (const i of subtree(bone)) this.severed[i] = 1;
    const debris = 1000 + this.id * 32 + bone;
    if (this.rag) {
      this.rag.detach(bone, debris);
      const m = subtree(bone).reduce((s, i) => s + this.rag!.mass[i], 0);
      const j = Math.min(4, speed * 0.25) * m;
      this.rag.impulse(bone, pos, { x: dir.x * j, y: dir.y * j + m * 1.2, z: dir.z * j });
    }
    const region = BONES[bone].region;
    this.host.emit({ type: 'sever', knight: this.id, bone, region, pos: vCopy(v3(), pos), dir: vCopy(v3(), dir), attacker, debris });
    this.bleed = Math.min(12, this.bleed + (bone === B.Neck || bone === B.Head ? 12 : bone === B.UpperArmR || bone === B.UpperArmL || bone === B.ThighR || bone === B.ThighL ? 6 : 3.5));
    this.gearVersion++;
    if (this.severed[B.HandR] && this.eq.weapon) {
      // a espada vai junto com a mão
      this.loseWeapon();
      this.host.emit({ type: 'disarm', knight: this.id, debris, by: attacker });
    }
    if (bone === B.Neck || bone === B.Head) { this.die(attacker, 'decap', 'neck'); return; }
    if (!this.dead) this.host.emit({ type: 'voice', knight: this.id, cat: 'agony', intensity: 1 });
    if (this.legless()) this.fall(2.5);
  }

  /** Arma sai da mão: some do equipamento (a física decide se vai junto com a mão ou se é solta). */
  private loseWeapon() {
    const e = this.eq;
    if (e.active === 2) e.dagger = null;
    else if (e.active >= 0) e.swords[e.active] = null;
    e.active = -1;
    this.combat.grip = 'normal';
    this.combat.interrupt();
    this.gearVersion++;
  }

  /** Desarme: a arma voa da mão; saca a adaga se tiver. */
  dropWeapon(dir: V3, by = -1) {
    const w = this.eq.weapon;
    if (!w || this.severed[B.HandR]) return;
    const hp = this.body.pos[B.HandR], hr = this.body.rot[B.HandR];
    const id = this.host.dropItem(w, hp, hr, { x: dir.x * 3, y: 2.5, z: dir.z * 3 });
    this.loseWeapon();
    if (this.eq.dagger && w !== this.eq.dagger) this.eq.active = 2;
    this.rag?.setSword(this.swordDef(), false);
    this.host.emit({ type: 'disarm', knight: this.id, debris: id, by });
  }

  /** Registra marca de golpe (amassado/corte) em coordenadas do osso. */
  addMark(bone: number, worldP: V3, worldN: V3, dent: number, cut: number, blood: number) {
    const r = this.body.rot[bone], p = this.body.pos[bone];
    const inv = qConj(_q, r);
    const lp = qRot(v3(), inv, { x: worldP.x - p.x, y: worldP.y - p.y, z: worldP.z - p.z });
    const ln = qRot(v3(), inv, worldN);
    // junta com uma marca próxima
    for (const m of this.marks) {
      if (m.bone === bone && DM.hypot(m.p.x - lp.x, m.p.y - lp.y, m.p.z - lp.z) < 0.05) {
        m.dent = Math.min(1, m.dent + dent); m.cut = Math.min(1, m.cut + cut); m.blood = Math.min(1, m.blood + blood);
        this.marksVersion++;
        return;
      }
    }
    this.marks.push({ bone, p: lp, n: ln, dent: Math.min(1, dent), cut: Math.min(1, cut), blood: Math.min(1, blood) });
    if (this.marks.length > 40) this.marks.shift();
    this.marksVersion++;
  }

  /** Região do corpo atingível? (decepada não conta) */
  regionAlive(r: Region): boolean {
    for (let i = 0; i < BONE_COUNT; i++) if (BONES[i].region === r && !this.severed[i]) return true;
    return false;
  }

  die(killer: number, cause: string, region: DeathRegion, voice: VoiceCat = 'death') {
    if (this.dead) return;
    this.dead = true;
    if (this.mount >= 0) this.host.unseat?.(this);
    this.hp = Math.min(this.hp, 0);
    this.killer = killer;
    this.setState('dead');
    this.strengthMul = 0;
    this.host.charVsChar.Remove(this.char);
    this.host.emit({ type: 'death', knight: this.id, killer, cause, region, pos: vCopy(v3(), this.body.pos[B.Chest]) });
    if (cause !== 'decap') this.host.emit({ type: 'voice', knight: this.id, cat: voice, intensity: 1 });
  }

  /** Altura da cabeça em relação à base da cápsula. */
  headHeight(): number { return this.body.pos[B.Head].y - this.pos.y; }

  dispose() {
    this.destroyRagdoll();
    this.host.charVsChar.Remove(this.char);
    const J = this.host.phys.J;
    J.destroy(this.char); J.destroy(this.updSettings); J.destroy(this.gravity); J.destroy(this.tmpVec);
  }

  distanceTo(o: Knight): number { return vDistXZ(this.pos, o.pos); }
  /** Mesmo time (batalha em times): a lâmina, o chute, a execução e a leitura de ameaça ignoram aliados. */
  isAlly(o: Knight): boolean { return o !== this && this.team >= 0 && o.team === this.team; }
}


