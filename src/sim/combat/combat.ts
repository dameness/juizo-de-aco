// Controlador de combate de um cavaleiro: lê o InputFrame e produz a pose da espada, torção do tronco, chute e
// assistência das mãos. Golpes: corte (7 direções), estocada, mordschlag, chute; guarda que se orienta pela ameaça;
// parry no começo da guarda (perfeito se apertada em cima do golpe) e contra-golpe que sai do aparo; finta (guarda
// durante o armado); carga segurando o botão. Agarrão (mão esquerda): trava os dois; quem segura escolhe a técnica,
// quem é seguro luta para se soltar (grapple.ts decide o desfecho).
import { HORSE } from '../horse.ts';
import { DT } from '../constants.ts';
import { BTN, stanceOf, type InputFrame } from '../input.ts';
import { clamp, DEG, lerp, smoothstep, v3, vCopy, vSet, wrapAngle, type V3 } from '../math.ts';
import { lerpSword, swordPose, type GripMode, type SwordPose } from '../anim/animator.ts';
import { ARROW, BASH, BOLT, ELIXIR, QUALITIES, SPEAR_THROW, SPELL, WEAPONS, type WeaponTypeId } from '../data.ts';
import { CUTS, cutPose, cutTwist, guardPose, mordPose, newSwordPose, pickCut, THRUST_LEN, thrustPose, thrustWindPose, type CutDir } from './moves.ts';
import { DMG } from './damage.ts';
import { B } from '../skeleton.ts';
import type { Knight } from '../knight/knight.ts';
import { GRAP, breakAt, grabTarget, resolveHoldMove, type HoldMove } from './grapple.ts';
import { bowMuzzle, lobPitch } from './arrows.ts';
import { EXEC, armpitSide, chooseKind, execKill, execPose, execStandoff, execTarget, findExecVictim, stanceDir, type ExecState } from './execution.ts';
import { DM } from '../dmath.ts';
import { BLADE_START } from '../knight/ragdoll.ts';

export type ActKind = 'none' | 'cut' | 'thrust' | 'mord' | 'kick' | 'recoil' | 'parried' | 'exec' | 'bandage' | 'loot' | 'grab' | 'hold' | 'held' | 'draw' | 'reload' | 'wave' | 'drink' | 'toss' | 'bash';
export type Phase = 'wind' | 'strike' | 'recover';

/** Repouso: ponta para a frente e para baixo, fora da linha central (só a guarda ativa cobre o corpo). */
export const GUARD_IDLE: SwordPose = swordPose(v3(-0.12, -0.26, 0.22), v3(-0.42, -0.55, 0.72), v3(0.2, -0.75, -0.45));
/**
 * Repouso das armas de uma mão: antebraço caído para a frente, a mão ao lado do corpo e um palmo à frente, a lâmina
 * saindo do punho para a frente e para cima (o gume segue o antebraço: pulso quase reto). Com a guarda de duas mãos
 * (mãos na barriga) a adaga ficava colada no corpo.
 */
const IDLE_1H: SwordPose = swordPose(v3(-0.23, -0.34, 0.28), v3(-0.06, 0.5, 0.86), v3(0.01, -0.86, 0.51));
/** Maça: o mesmo, com a cabeça para cima. */
const IDLE_MACE: SwordPose = swordPose(v3(-0.23, -0.34, 0.28), v3(-0.05, 0.8, 0.6), v3(-0.01, -0.6, 0.8));
/** Adaga: mão um palmo e meio à frente da barriga, a ponta para a frente e para cima (pronta para estocar). Mais para
 *  fora do corpo ela ficava no fim do corte de quem está à frente e aparava sem querer. */
const IDLE_DAGGER: SwordPose = swordPose(v3(-0.15, -0.24, 0.36), v3(0.12, 0.62, 0.78), v3(-0.06, -0.78, 0.62));
/** Correndo com arma de uma mão: a mão vai junto do braço (o balanço vem do animador), a lâmina para cima e à frente. */
const RUN_1H: SwordPose = swordPose(v3(-0.24, -0.3, 0.16), v3(-0.08, 0.62, 0.78), v3(0.01, -0.78, 0.62));
const RUN_DAGGER: SwordPose = swordPose(v3(-0.23, -0.28, 0.2), v3(0.06, 0.45, 0.89), v3(-0.02, -0.89, 0.45));
/** Correndo com arma de duas mãos: as duas mãos no cabo junto ao quadril direito, a lâmina em pé e um pouco à frente
 *  (como quem carrega a arma), em vez de apontada para a frente feito lança. */
const RUN_2H: SwordPose = swordPose(v3(-0.16, -0.3, 0.24), v3(-0.06, 0.78, 0.62), v3(0, -0.62, 0.78));
/** Lança a cavalo, em repouso: em pé ao lado da coxa direita, a ponta para cima e um pouco à frente (antes ia na
 *  guarda baixa de duas mãos, de lado, atravessada na frente do cavalo). */
const LANCE_REST: SwordPose = swordPose(v3(-0.2, -0.26, 0.22), v3(-0.08, 0.95, 0.3), v3(0, -0.3, 0.95));
/** Lança a cavalo no galope: deitada sob o braço, a ponta à frente e um pouco para a esquerda (por cima do pescoço);
 *  um pouco erguida aqui porque no galope o cavaleiro se curva para a frente. */
const LANCE_COUCH: SwordPose = swordPose(v3(-0.16, -0.2, 0.2), v3(0.12, 0.36, 0.93), v3(0, -0.93, 0.36));
/** Arco correndo: na mão esquerda, baixo, ao lado do corpo. */
const RUN_BOW: SwordPose = swordPose(v3(-0.22, -0.34, 0.1), v3(-0.12, 0.7, 0.7), v3(0, -1, 0));
/** Saque na troca de arma: de onde a mão traz a arma nova (cinto do lado direito; as de duas mãos, do ombro). */
const DRAW_DAGGER: SwordPose = swordPose(v3(-0.25, -0.42, 0.06), v3(0.02, -0.99, 0.12), v3(0, 0.12, 0.99));
const DRAW_1H: SwordPose = swordPose(v3(-0.2, -0.4, 0.08), v3(0.15, -0.85, -0.5), v3(0.1, -0.5, 0.86));
const DRAW_2H: SwordPose = swordPose(v3(-0.2, 0.04, 0.18), v3(-0.25, 0.9, 0.35), v3(0, -0.36, 0.93));
const PARRIED_POSE: SwordPose = swordPose(v3(-0.32, 0.18, 0.12), v3(-0.85, 0.5, 0.1), v3(0, 0, 1));
const HALF_GUARD: SwordPose = swordPose(v3(-0.06, -0.06, 0.26), v3(0.05, 0.2, 1), v3(0, -1, 0.2));
const MORD_GUARD: SwordPose = swordPose(v3(-0.1, 0.1, 0.22), v3(0.1, 0.85, 0.4), v3(0, 0.2, -1));
/** Enfaixando: espada baixa, ponta no chão, ao lado do corpo. */
const BANDAGE_POSE: SwordPose = swordPose(v3(-0.22, -0.42, 0.12), v3(-0.2, -0.9, 0.35), v3(0, 0, 1));
export const BANDAGE = { dur: 2.4, keep: 0.15 };
/** B ou H apertado no meio de um golpe fica guardado por este tempo e começa quando o golpe acaba; rolando, atordoado ou
 *  levantando, o tempo só corre quando o corpo responde. */
export const REQUEST_SEC = 1.2;
/** apertar um destes desiste do pedido */
const GIVE_UP = BTN.ATTACK | BTN.THRUST | BTN.GUARD | BTN.ROLL | BTN.KICK | BTN.GRAB | BTN.SPECIAL;
/** dano de um golpe que interrompe a bandagem (hits.ts) e desiste do pedido */
const REQUEST_HURT = 2;
const woundSum = (k: Knight) => { let s = 0; for (let i = 0; i < k.wounds.length; i++) s += k.wounds[i]; return s; };
/** Segurando: espada numa mão, baixa ao lado; pomo armado (para trás do ombro) e pomo no rosto. */
const HOLD_POSE: SwordPose = swordPose(v3(-0.26, -0.36, 0.16), v3(-0.25, -0.75, 0.6), v3(0.2, -0.6, -0.75));
const POMMEL_WIND: SwordPose = swordPose(v3(-0.3, 0.12, -0.02), v3(-0.25, 0.55, -1), v3(-1, 0, 0));
const POMMEL_HIT: SwordPose = swordPose(v3(-0.04, 0.26, 0.5), v3(-0.35, 0.45, -1), v3(-1, 0, 0));
/** Botões que quem está preso aperta para se soltar. */
const STRUGGLE = BTN.ATTACK | BTN.THRUST | BTN.GUARD | BTN.KICK | BTN.GRAB | BTN.ROLL;
/** golpes que esperam na fila se apertados antes da hora (sai assim que der) */
const BUFFERED = BTN.ATTACK | BTN.THRUST | BTN.KICK;
export const BUFFER_SEC = 0.35;
/** depois da cambalhota: corte com armado curto */
export const ROLL_CUT_SEC = 0.4;
/** depois do golpe que acertou (ou foi aparado): sem acerto acidental na mesma vítima por este tempo */
export const AFTER_SWING_SEC = 0.35;
/** investida (golpe correndo): força e vigor a mais */
export const DASH = { power: 1.25, stamina: 6, speed: 1.6 };
/**
 * Passo para dentro do golpe: armando e golpeando, quem ataca avança até o alvo à frente (travado ou no cone da
 * mira) se ele estiver até `extra` m além do alcance da arma. Vale para todos (jogador e bots).
 */
export const STEP_IN = { extra: 0.8, speed: 4.2, cone: 0.6, keep: 0.1 };
/**
 * Alcance efetivo (m, centro a centro) com o passo para dentro: é até onde a mira fica dourada. Fica 20 cm aquém do
 * máximo medido no teste, para o dourado nunca prometer um golpe que não chega.
 */
export function strikeReach(type: WeaponTypeId | undefined): number {
  // lança: o clique estoca, e o passo não chega a fechar tudo durante o armado curto (a varrida do R alcança mais)
  return type ? WEAPONS[type].reach + (WEAPONS[type].stepIn ?? STEP_IN.extra) - 0.2 : 1.4;
}
/** Golpe final do combo de cada arma de haste (multiplica a força). */
export const COMBO_FINISH = { axe: 1.3, mace: 1.2, spear: 1.35 };

const _tmp = newSwordPose();

/** Troca de arma: tempo indo buscar a arma nova (s) e rapidez com que a mão vai até lá. */
export const SWAP = { fetch: 0.16, rate: 20 };

/** Arco em repouso: na mão, de lado, a ponta de cima para a frente; nós dos dedos para baixo, corda para cima. */
const BOW_IDLE: SwordPose = swordPose(v3(-0.2, -0.3, 0.16), v3(-0.15, 0.6, 0.78), v3(0, -1, 0));
/** Arco no alto, braço estendido na altura do ombro (antes de girar pela mira). */
const BOW_AIM_P = v3(-0.09, 0.26, 0.62), BOW_AIM_D = v3(0.05, 1, -0.05), BOW_AIM_E = v3(0, 0, 1);
/** onde gira a mira vertical (entre os ombros), no referencial do peito */
const BOW_PIVOT_Y = 0.17;
/** parte da mira vertical que vem do tronco (o resto é o braço) */
const BOW_TORSO = 0.3;
/** giro do tronco ao tensionar (graus): fica de lado, o ombro do arco para o alvo */
const BOW_TWIST = 22;
/** Besta em repouso: na altura do quadril, apontada para a frente e para baixo, as duas mãos na coronha. */
const XBOW_IDLE: SwordPose = swordPose(v3(-0.14, -0.22, 0.22), v3(0, -0.28, 1), v3(0, -1, -0.28));
/** Besta no ombro, mirando (antes de girar pela mira): coronha no rosto, o arco de aço à frente. */
const XBOW_AIM_P = v3(-0.07, 0.23, 0.28), XBOW_AIM_D = v3(0, 0, 1), XBOW_AIM_E = v3(0, -1, 0);
/** Recarregando: a besta de ponta para baixo à frente (pé no estribo), a esquerda gira a manivela. */
const XBOW_RELOAD: SwordPose = swordPose(v3(-0.08, -0.12, 0.3), v3(0, -0.9, 0.35), v3(0, -0.35, -0.9));
/** Cajado em repouso: de pé ao lado do corpo, o cristal no alto, as duas mãos no meio da haste. */
const STAFF_IDLE: SwordPose = swordPose(v3(-0.17, -0.2, 0.24), v3(-0.06, 0.86, 0.5), v3(0, 0.5, -0.86));
/** Cajado erguido conjurando a brasa (antes de girar pela mira): o cristal à frente, acima dos olhos. */
const STAFF_CAST_P = v3(-0.1, 0.02, 0.32), STAFF_CAST_D = v3(0, 0.62, 0.785), STAFF_CAST_E = v3(0, 0.785, -0.62);
/** Repulsão: o cajado recolhe para trás e para cima, depois empurra o cristal para a frente na altura do peito. */
const STAFF_WAVE_WIND: SwordPose = swordPose(v3(-0.14, 0.12, 0.1), v3(-0.05, 0.95, 0.3), v3(0, 0.3, -0.95));
const STAFF_WAVE_HIT: SwordPose = swordPose(v3(-0.05, -0.04, 0.46), v3(0, 0.3, 0.954), v3(0, 0.954, -0.3));
/** Arremesso de lança: erguida ao lado da cabeça, a ponta para a frente; e o braço esticado depois de soltar. */
const TOSS_WIND: SwordPose = swordPose(v3(-0.44, 0.32, 0), v3(0.03, 0.06, 1), v3(0, -1, 0.06));
const TOSS_END: SwordPose = swordPose(v3(-0.12, 0.16, 0.56), v3(0.02, -0.18, 1), v3(0, -1, -0.18));
/** giro do tronco no arremesso (graus): ombro esquerdo para o alvo armando, o direito passa soltando */
const TOSS_TWIST = 24;
/** Golpe de escudo: a arma fica recolhida ao lado enquanto o braço esquerdo bate. */
const BASH_ARM: SwordPose = swordPose(v3(-0.3, -0.3, 0.06), v3(-0.3, 0.25, 0.92), v3(0, -0.97, 0.26));
const _bp = v3(), _bd = v3(), _be = v3();
function pitchX(o: V3, v: V3, a: number, py = 0): V3 {
  const c = DM.cos(a), s = DM.sin(a), y = v.y - py;
  return vSet(o, v.x, py + y * c + v.z * s, v.z * c - y * s);
}
/** Pose do arco erguido com a mira `pitch` (rad, + para cima) já descontada a parte do tronco. */
function yawY(v: V3, a: number): V3 {
  const c = DM.cos(a), s = DM.sin(a);
  return vSet(v, v.x * c - v.z * s, v.y, v.x * s + v.z * c);
}
function bowAimPose(o: SwordPose, pitch: number, twist = 0, xbow = false, staff = false): SwordPose {
  const a = pitch * (1 - BOW_TORSO);
  const P = staff ? STAFF_CAST_P : xbow ? XBOW_AIM_P : BOW_AIM_P, D = staff ? STAFF_CAST_D : xbow ? XBOW_AIM_D : BOW_AIM_D, Ed = staff ? STAFF_CAST_E : xbow ? XBOW_AIM_E : BOW_AIM_E;
  pitchX(_bp, P, a, BOW_PIVOT_Y); pitchX(_bd, D, a); pitchX(_be, Ed, a);
  // o tronco gira de lado (ombro do arco para o alvo): desfaz o giro no referencial do peito
  if (twist) { yawY(_bp, twist); yawY(_bd, twist); yawY(_be, twist); }
  const t = swordPose(_bp, _bd, _be);
  lerpSword(o, t, t, 0);
  return o;
}
function tossPose(o: SwordPose, base: SwordPose, pitch: number, twist: number): SwordPose {
  const a = pitch * (1 - BOW_TORSO);
  pitchX(_bp, base.p, a, BOW_PIVOT_Y); pitchX(_bd, base.d, a); pitchX(_be, base.e, a);
  if (twist) { yawY(_bp, twist); yawY(_bd, twist); yawY(_be, twist); }
  const t = swordPose(_bp, _bd, _be);
  lerpSword(o, t, t, 0);
  return o;
}
/** Mira vertical do arco (rad) a partir do InputFrame: com o arco, o pitch já vem em radianos. */
export const bowPitch = (input: InputFrame) => clamp(input.pitch, -1.1, 1.2);
const ACT_IDX: Record<ActKind, number> = { none: 0, cut: 1, thrust: 2, mord: 3, kick: 4, recoil: 5, parried: 6, exec: 7, bandage: 8, loot: 9, grab: 10, hold: 11, held: 12, draw: 13, reload: 14, wave: 15, drink: 16, toss: 17, bash: 18 };
const CUT_IDX: Record<CutDir, number> = { hr: 0, hl: 1, mr: 2, ml: 3, lr: 4, ll: 5, v: 6 };

/** O próximo corte: o lado de quem ataca (+1 = o golpe vem da esquerda dele, -1 = da direita), a direção (`v`:
 *  vertical, por cima) e se o lado foi escolhido (A/D ou a postura da guarda direcional) ou se só alternou. */
export interface NextCut { side: -1 | 1; cut: CutDir; chosen: boolean }

/**
 * O corte que sai se começar agora, com esta entrada. É a regra de `startCut`, e o HUD (a seta do lado) usa a mesma.
 * `c`: o combate de quem golpeia; `head`: a cabeça da arma na mão (machado e maça têm golpe final por cima).
 */
export function nextCut(c: { readonly side: -1 | 1; readonly chain: number; readonly act: ActKind }, head: string | undefined, input: { readonly buttons: number; readonly moveX: number; readonly pitch: number }): NextCut {
  const st = stanceOf(input.buttons);
  // guarda direcional: o corte sai do lado da postura (alto = vertical); senão A/D escolhe o lado, ou alterna
  const key: -1 | 0 | 1 = st === 1 ? 1 : st === 3 ? -1 : input.moveX > 0.3 ? -1 : input.moveX < -0.3 ? 1 : 0;
  const side: -1 | 1 = key || (c.side === 1 ? -1 : 1);
  // machado: o 3º golpe da sequência desce de cima, mais pesado; maça: um sim, um não
  const chain = c.act === 'cut' || c.act === 'thrust' || c.act === 'mord' ? c.chain + 1 : 0;
  const fin = head === 'axe' ? chain % 3 === 2 : head === 'mace' ? chain % 2 === 1 : false;
  const cut: CutDir = fin || st === 2 ? 'v' : pickCut(st ? Math.min(input.pitch, 0.5) : input.pitch, side);
  return { side, cut, chosen: key !== 0 || st === 2 };
}

export class Combat {
  readonly k: Knight;
  act: ActKind = 'none';
  phase: Phase = 'wind';
  t = 0;
  dur = 0;
  cut: CutDir = 'mr';
  thrustH = 0;
  /** tempo segurando a carga */
  charge = 0;
  power = 1;
  holding = false;
  side: -1 | 1 = 1;
  /** número do golpe (um acerto por vítima por golpe) */
  swingId = 0;
  readonly hitVictims = new Set<number>();
  guard = false;
  guardT = 0;
  /** guarda quebrada (chute, sem vigor): não dá para guardar */
  guardBreak = 0;
  guardH: 'high' | 'mid' | 'low' = 'mid';
  guardSide = -1;
  /** golpe que este cavaleiro está vendo vir (id de quem ataca, -1 nenhum) e há quanto tempo (s) */
  threatId = -1;
  threatT = 0;
  private threatKey = -1;
  grip: GripMode = 'normal';
  hitstop = 0;
  /** janela de contra-ataque depois de um parry */
  riposte = 0;
  /** força do contra-golpe desta janela (maior depois do parry perfeito) */
  ripPower = 1;
  /** a ação em curso é um contra-golpe (armado curto, sem carga, força ripPower) */
  rip = false;
  /** pose de saída e pose no começo da ação (para misturar) */
  readonly out: SwordPose = newSwordPose();
  private readonly from: SwordPose = newSwordPose();
  private readonly target: SwordPose = newSwordPose();
  /** assistência de mundo nas mãos (0..1) para precisão */
  handAssist = 0;
  /** chute: progresso 0..1 (0 = sem chute) */
  kick = 0;
  kickHit = false;
  /** cooldown de acertos acidentais por vítima */
  readonly pairCooldown = new Map<number, number>();
  torsoYaw = 0; torsoPitch = 0; lunge = 0;
  /** giro do tronco no tempo antigo (lâmina atrás do peito): a espada é desenhada contra ele, o tronco real adianta */
  private swingYaw = 0; private swingPitch = 0;
  /** velocidade de ação (arma, qualidade, peso, vigor) */
  speed = 1;
  /** fator da dificuldade nessa velocidade, só a pé (bot fácil golpeia mais devagar; humano sempre 1): quem escreve é
   *  Match.spawn. A cavalo não vale: a passagem é curta e o Escudeiro quase não acertava mais (1,7 → 1 golpe por duelo). */
  swing = 1;
  /** golpes encadeados nesta sequência (0 = primeiro) */
  chain = 0;
  /** força extra do golpe final do combo */
  finisher = 1;
  /** golpe de escudo: quanto o braço está esticado (0..1) */
  bash = 0;
  private bashDone = false;
  /** direção do arremesso, travada quando o botão é solto */
  private tossYaw = 0;
  private tossPitch = 0;
  /** execução em curso */
  exec: ExecState | null = null;
  /** alvo da execução (mundo) e ponto onde o executor deve ficar */
  readonly execPoint = v3();
  readonly execStand = v3();
  crouch = 0;
  /** pose da arma no referencial de yaw (execução), não no do peito */
  swordInYaw = false;
  /** agarrão: quem eu seguro (act 'hold') ou quem me segura (act 'held'); -1 nenhum */
  holdId = -1;
  /** técnica em curso segurando (null = esperando a escolha) */
  grapMove: HoldMove | null = null;
  private grapDone = false;
  /** apertos de quem está preso (cada um tira chance da técnica; os bastantes soltam) */
  struggle = 0;
  /** estava aberto (golpeando, se recuperando) quando foi pego */
  grabOpened = false;
  /** mão esquerda no agarrão: alvo no referencial de yaw e quanto vale (0..1) */
  readonly grabL = v3();
  grabAmt = 0;
  /** botão que soltou o golpe em curso (segurá-lo carrega): o clique ou o R, conforme a arma */
  atkBtn: number = BTN.ATTACK;
  /** fila de comando (golpe/chute apertado cedo) e quanto falta para expirar */
  buf = 0;
  bufT = 0;
  /** bandagem (BTN.BANDAGE) ou elixir (BTN.DRINK) pedido no meio de um golpe, 0 nenhum; quanto falta e as feridas até ali */
  req = 0;
  private reqT = 0;
  private reqWounds = 0;
  /** tempo desde a cambalhota (corte saindo dela) */
  rollT = 0;
  /** golpe atual é uma investida (começou correndo) */
  dash = false;
  /** guarda direcional: a postura (0 automática, 1 esquerda, 2 alto, 3 direita) do último quadro */
  stance = 0;
  /** onde a mão esquerda remexe durante o saque (mundo) */
  lootAt: V3 | null = null;
  /** um passo para perto do que revista (entre o ponto de alcance e o objeto) */
  lootStand: V3 | null = null;
  private readonly lootAtV = v3();
  private readonly lootStandV = v3();
  /** troca de arma: tempo desde a troca e a pose de onde a mão traz a arma nova (null = direto para a guarda) */
  swapT = 9;
  swapFrom: SwordPose | null = null;
  /** 0..1: quanto a mão da arma acompanha o passo (só em repouso; golpe, guarda e ações seguram a arma onde ela vai) */
  sway = 1;
  /** arco: tensão da corda (0..1) e há quanto tempo está tensionado no máximo */
  draw = 0;
  drawHold = 0;
  /** tensão da última flecha (0 = nenhuma) e tempo desde ela (corda vibrando) */
  shotPower = 0;
  shotT = 9;

  constructor(k: Knight) {
    this.k = k;
    lerpSword(this.out, GUARD_IDLE, GUARD_IDLE, 0);
  }

  get busy() { return this.act !== 'none'; }
  /** Com o arco na mão. */
  get bow() { const w = this.k.eq.weapon; return !!w && WEAPONS[w.type].head === 'bow'; }
  /** Com a besta na mão. */
  /** Montado num cavalo a galope (acima do trote). */
  gallopNow(): boolean {
    const k = this.k;
    if (k.mount < 0) return false;
    const h = k.host.horses?.[k.mount];
    return !!h && Math.abs(h.speed) > HORSE.trot + 0.4;
  }

  get xbow() { const w = this.k.eq.weapon; return !!w && WEAPONS[w.type].head === 'crossbow'; }
  /** Com o cajado na mão. */
  get staff() { const w = this.k.eq.weapon; return !!w && WEAPONS[w.type].head === 'staff'; }
  /** Mirando um arremesso de lança (a mira da tela é a do arco). */
  get tossing() { return this.act === 'toss' && this.phase !== 'recover'; }
  /** Arma de longe na mão (arco, besta ou cajado): a mira é a do arco. */
  get ranged() { return this.bow || this.xbow || this.staff; }
  /** Besta na mão e armada. */
  get loaded() { const w = this.k.eq.weapon; return !!w && WEAPONS[w.type].head === 'crossbow' && !!w.loaded; }

  get striking() { return (this.act === 'cut' || this.act === 'thrust' || this.act === 'mord') && this.phase === 'strike'; }
  get attacking() { return (this.act === 'cut' || this.act === 'thrust' || this.act === 'mord') && this.phase !== 'recover'; }

  private start(act: ActKind, phase: Phase, dur: number) {
    lerpSword(this.from, this.out, this.out, 0);
    this.act = act; this.phase = phase; this.t = 0; this.dur = dur; this.rip = false;
  }
  private next(phase: Phase, dur: number) {
    lerpSword(this.from, this.out, this.out, 0);
    this.phase = phase; this.t = 0; this.dur = dur;
  }
  private end() {
    // a lâmina que ficou encostada em quem o golpe acertou não conta um acerto acidental ao se soltar
    if (this.act === 'cut' || this.act === 'thrust' || this.act === 'mord') for (const id of this.hitVictims) this.pairCooldown.set(id, Math.max(this.pairCooldown.get(id) ?? 0, AFTER_SWING_SEC));
    lerpSword(this.from, this.out, this.out, 0); this.draw = 0; this.bash = 0; this.act = 'none'; this.t = 0; this.dur = 0; this.holding = false; this.rip = false; this.dash = false; }

  /** Interrompe a ação (golpe recebido, queda). */
  interrupt() {
    this.req = 0;
    if (this.act === 'hold' || this.act === 'held') this.releaseHold();
    if (this.act === 'exec') this.finishExec();
    if (this.act === 'bandage') this.k.host.emit({ type: 'bandage', knight: this.k.id, phase: 'cut' });
    if (this.act === 'drink') this.k.host.emit({ type: 'drink', knight: this.k.id, phase: 'cut' });
    if (this.act === 'reload') { this.k.host.emit({ type: 'reload', knight: this.k.id, done: false }); this.crouch = 0; }
    if (this.act === 'wave') this.crouch = 0;
    if (this.act === 'loot') { this.end(); this.crouch = 0; this.k.host.cancelLoot?.(this.k); }
    if (this.act !== 'none' && this.act !== 'parried') this.end();
    this.kick = 0;
    this.draw = 0;
  }

  recoil(sec = DMG.deflect.recoil) {
    // a lâmina que resvalou pode ser a de quem saqueava, enfaixava, recarregava, executava ou agarrava (acerto
    // acidental): larga isso direito antes (senão o saque ficava pendurado, o corpo agachado, a vítima presa)
    if (this.act !== 'none' && this.act !== 'cut' && this.act !== 'thrust' && this.act !== 'mord' && this.act !== 'recoil' && this.act !== 'parried') this.interrupt();
    this.start('recoil', 'recover', sec);
    this.hitVictims.clear();
    this.kick = 0;
  }

  parried(perfect = false) {
    this.start('parried', 'recover', perfect ? DMG.parry.parriedPerfect : DMG.parry.parried);
    this.kick = 0;
    this.k.strengthMul = Math.min(this.k.strengthMul, perfect ? 0.4 : 0.55);
    this.k.strengthRecover = perfect ? 0.6 : 0.8;
  }

  /** Tempo estimado (s) até a lâmina chegar, para o golpe em curso; -1 se não está golpeando (aviso do HUD, IA). */
  impactEta(): number {
    if (!this.attacking) return -1;
    const strike = this.act === 'cut' ? 0.36 : this.act === 'thrust' ? (this.grip === 'half' ? 0.15 : 0.17) : 0.3;
    const frac = this.act === 'cut' ? 0.62 : this.act === 'thrust' ? 0.8 : 0.55;
    if (this.phase === 'wind') return Math.max(0, this.dur - this.t) + (strike / this.speed) * frac;
    return Math.max(0, this.dur * frac - this.t);
  }

  /** A guarda cobre este atacante: guardando, de frente para ele e já leu a linha do golpe. */
  covers(att: Knight): boolean {
    const k = this.k;
    if (!this.guard || k.state !== 'stand' || this.threatId !== att.id || this.threatT < DMG.parry.read) return false;
    // guarda direcional: só cobre o golpe que vem do lado da postura (o mesmo lado que a cunha vermelha mostra)
    if (this.stance && stanceFor(attackLine(att.combat)) !== this.stance) return false;
    const dx = att.pos.x - k.pos.x, dz = att.pos.z - k.pos.z, l = DM.hypot(dx, dz) || 1;
    return (dx * DM.sin(k.yaw) + dz * DM.cos(k.yaw)) / l > DMG.parry.front;
  }

  /** Acompanha o golpe mais perto vindo na direção deste cavaleiro (a guarda vai para a linha depois de `read`). */
  private trackThreat() {
    const k = this.k;
    let best: Knight | null = null, bd = 3.8;
    for (const o of k.host.knights) {
      if (o === k || o.dead || !o.combat.attacking || k.isAlly(o)) continue;
      const d = k.distanceTo(o);
      if (d < bd) { bd = d; best = o; }
    }
    if (!best) { this.threatId = -1; this.threatKey = -1; this.threatT = 0; return; }
    const c = best.combat;
    const key = best.id * 1e6 + c.swingId * 100 + ACT_IDX[c.act] * 10 + CUT_IDX[c.cut];
    if (key !== this.threatKey) { this.threatKey = key; this.threatT = 0; }
    this.threatId = best.id;
    this.threatT += DT;
  }

  private cost(n: number): boolean {
    if (this.k.stamina < 4) return false;
    this.k.useStamina(n);
    return true;
  }

  update(input: InputFrame, pressed: number) {
    const k = this.k;
    let w = k.eq.weapon;
    let wt = w ? WEAPONS[w.type] : null;
    const st = k.stamina < 20 ? lerp(0.78, 1, k.stamina / 20) : 1;
    this.speed = (wt ? wt.speed * QUALITIES[w!.quality].speed : 1.1) * (1 - 0.06 * k.weight) * st * (this.riposte > 0 || this.rip ? 1.15 : 1) * (k.mount >= 0 ? 1 : this.swing);
    this.riposte = Math.max(0, this.riposte - DT);
    // pausa de impacto: conta mesmo caído ou atordoado (senão sobra e congela o começo do próximo golpe)
    const frozen = this.hitstop > 0;
    if (frozen) this.hitstop = Math.max(0, this.hitstop - DT);
    this.shotT += DT;
    this.trackThreat();
    this.guardBreak = Math.max(0, this.guardBreak - DT);
    for (const [id, c] of this.pairCooldown) { if (c <= DT) this.pairCooldown.delete(id); else this.pairCooldown.set(id, c - DT); }
    const can = k.state === 'stand' && k.stun <= 0 && !k.dead;
    this.stance = stanceOf(input.buttons);
    // fila de comando: golpe ou chute apertado antes da hora sai assim que der (não no agarrão nem na execução)
    if (pressed & BUFFERED && this.act !== 'hold' && this.act !== 'held' && this.act !== 'grab' && this.act !== 'exec') { this.buf = pressed & BUFFERED; this.bufT = BUFFER_SEC; }
    else if (this.bufT > 0) { this.bufT -= DT; if (this.bufT <= 0) this.buf = 0; }
    this.rollT = k.state === 'roll' ? ROLL_CUT_SEC : Math.max(0, this.rollT - DT);
    // preso: só luta para se soltar (atordoado, nem isso)
    if (this.act === 'held') {
      if (!this.holdPartner() || k.state !== 'stand' || k.dead) this.freeFromHold();
      else {
        this.guard = false;
        if (k.stun <= 0 && pressed & STRUGGLE) this.struggleOnce();
        if (this.act === 'held') {
          this.t += DT;
          this.step(input);
          this.applyAnim();
          return;
        }
        pressed = 0; // o aperto que soltou não vira golpe
      }
    }
    if (!can) {
      // caído ou morto, o pedido guardado não vale mais; rolando, atordoado ou levantando, espera (rolar para longe e
      // apertar B antes de a rolagem acabar é o jeito natural de se enfaixar)
      const lost = k.dead || k.state === 'down' || k.state === 'crawl';
      const req = lost || pressed & GIVE_UP ? 0 : this.req;
      if (k.state !== 'stand' || this.act === 'exec' || this.act === 'grab' || this.act === 'hold') {
        this.interrupt();
        // caído, o aparo acabou (senão volta de pé ainda na pose de aparado)
        if (k.state !== 'stand' && this.act === 'parried') this.end();
        this.guard = false;
      } else if (this.act === 'parried' && (this.t += DT) >= this.dur) this.end(); // atordoado, o tempo de aberto corre (não soma ao atordoamento)
      this.handAssist = 0;
      this.torsoYaw = this.torsoPitch = this.lunge = this.swingYaw = this.swingPitch = 0;
      // a mão esquerda solta o que segurava (agarrão, corda) em vez de ficar estendida no ar
      this.grabAmt *= DM.exp(-DT * 16);
      if (this.grabAmt < 0.01) this.grabAmt = 0;
      this.req = req;
      if (!lost) this.careKeys(pressed, true);
      this.restPose(input);
      this.applyAnim();
      return;
    }
    // guarda
    const guardHeld = !!(input.buttons & BTN.GUARD) && this.guardBreak <= 0;
    if (pressed & BTN.GUARD) this.guardT = 0;
    this.guardT += DT;
    // finta: guarda durante o armado cancela o golpe
    if (pressed & BTN.GUARD && this.act !== 'none' && this.phase === 'wind' && this.act !== 'kick' && this.act !== 'exec' && this.act !== 'hold') { k.useStamina(5); this.end(); }
    // agarrão: segurando, escolhe a técnica; livre, estende a mão
    if (this.act === 'hold') this.holdUpdate(pressed);
    else if (pressed & BTN.GRAB && this.act === 'none' && !k.severed[B.HandL] && !k.severed[B.ForearmL] && this.cost(GRAP.cost)) {
      this.start('grab', 'wind', GRAP.wind);
      k.host.emit({ type: 'voice', knight: k.id, cat: 'effort', intensity: 0.45 });
    }
    // execução; sem vítima, saque (battle royale)
    if (pressed & BTN.INTERACT && (this.act === 'none' || (this.act === 'hold' && this.grapDone)) && !this.tryExecute() && this.act === 'none') k.host.interact?.(k);
    // troca de arma (1/2/3) e largar a da mão (G)
    if (input.slot >= 0 && this.act === 'none' && input.slot !== k.eq.active && k.selectWeapon(input.slot)) this.drawFrom();
    if (pressed & BTN.DROP && this.act === 'none') k.dropActive();
    // a arma pode ter mudado aqui (troca, largou, saque): o golpe que sai abaixo é o da arma que está na mão agora
    w = k.eq.weapon; wt = w ? WEAPONS[w.type] : null;
    // bandagem e elixir: na hora se livre; no meio de um golpe o pedido espera o golpe acabar
    if (this.req) {
      const w2 = woundSum(k);
      if (pressed & GIVE_UP || w2 - this.reqWounds > REQUEST_HURT || (this.reqT -= DT) <= 0) this.req = 0;
      this.reqWounds = w2;
    }
    const held = this.act === 'none' ? this.req : 0;
    if (held) this.req = 0;
    this.careKeys(pressed | held, false);
    // troca de empunhadura (parado)
    if (pressed & BTN.GRIP && this.act === 'none' && wt && w!.type !== 'dagger' && !wt.head) {
      this.grip = this.grip === 'normal' ? (wt.hands > 1 ? 'half' : 'mordschlag') : this.grip === 'half' ? 'mordschlag' : 'normal';
      k.onGripChange();
    }
    const comboOk = this.act === 'none' || (this.phase === 'recover' && this.t > this.dur * 0.25 && (this.act === 'cut' || this.act === 'thrust' || this.act === 'mord'));
    const want = this.buf;
    if (wt && comboOk && want & (BTN.ATTACK | BTN.THRUST)) {
      this.buf = 0; this.bufT = 0;
      // lança: o clique estoca e o R varre com a ponta (golpe de lado)
      const spear = wt.head === 'spear';
      if (wt.head === 'bow' && want & BTN.ATTACK && k.eq.arrows > 0) {
        // arco: segurar tensiona, soltar atira
        if (this.act === 'none' && this.cost(3)) { this.start('draw', 'wind', ARROW.drawSec / this.speed); this.drawHold = 0; }
      } else if (wt.head === 'crossbow' && want & BTN.ATTACK && (w!.loaded || k.eq.bolts > 0)) {
        // besta: armada, segurar ergue e mira, soltar dispara; descarregada, o clique recarrega (lento)
        if (this.act !== 'none') { /* espera */ }
        else if (w!.loaded) { this.start('draw', 'wind', BOLT.aimSec / this.speed); this.drawHold = 0; }
        else if (this.cost(6)) { this.start('reload', 'recover', BOLT.reloadSec / this.speed); k.host.emit({ type: 'reload', knight: k.id, done: false }); }
      } else if (wt.head === 'staff' && want & BTN.ATTACK && k.eq.essence >= SPELL.ember.cost) {
        // cajado: o clique ergue e concentra a brasa; pronta, sai ao soltar (sem essência, o cajado é um bordão)
        if (this.act === 'none') { this.start('draw', 'wind', SPELL.ember.castSec / this.speed); this.drawHold = 0; k.host.emit({ type: 'cast', knight: k.id, spell: 'ember' }); }
      } else if (wt.head === 'staff' && want & BTN.THRUST && k.eq.essence >= SPELL.wave.cost) {
        // R com o cajado: repulsão (sopro em cone que empurra e cambaleia quem está na frente)
        if (this.act === 'none') {
          // a essência só sai quando o sopro sai (golpe no meio do armado não a gasta)
          k.eq.essenceDelay = SPELL.regenDelay;
          this.start('wave', 'wind', SPELL.wave.windSec / this.speed);
          k.host.emit({ type: 'cast', knight: k.id, spell: 'wave' });
        }
      } else if (want & BTN.ATTACK) {
        this.atkBtn = BTN.ATTACK;
        if (this.grip === 'mordschlag') this.startMord();
        else if (this.grip === 'half' || spear) this.startThrust(input.pitch);
        else this.startCut(input);
      } else if (want & BTN.THRUST && this.grip !== 'mordschlag') { this.atkBtn = BTN.THRUST; if (spear) this.startCut(input); else this.startThrust(input.pitch); }
    }
    // T: arremesso (lança) ou golpe de escudo
    if (pressed & BTN.SPECIAL && (this.act === 'none' || comboOk)) this.special(input);
    // chute: nunca na sela (Q na fila e E no mesmo instante montava chutando)
    if (this.buf & BTN.KICK && k.mount >= 0) this.buf &= ~BTN.KICK;
    if (this.buf & BTN.KICK && (this.act === 'none' || (this.phase === 'recover' && (this.act === 'cut' || this.act === 'thrust' || this.act === 'mord' || this.act === 'kick' || this.act === 'bandage' || this.act === 'drink' || this.act === 'loot')))) {
      this.buf = 0; this.bufT = 0;
      if (this.cost(16)) {
        // chute saindo do saque ou da bandagem: larga o que fazia direito (senão o saque ficava pendurado, nunca mais
        // se saqueava, e o corpo ficava agachado)
        if (this.act === 'loot' || this.act === 'bandage' || this.act === 'drink') this.interrupt();
        this.start('kick', 'strike', 0.66 + k.weight * 0.08); this.kickHit = false; this.kick = 0;
      }
    }
    this.guard = guardHeld && this.act === 'none';

    // tempo da ação (parado durante o hitstop)
    if (!frozen && this.act !== 'none') {
      // carga: segurando o botão no fim do armado
      const holdBtn = this.act === 'cut' || this.act === 'mord' || this.act === 'thrust' ? this.atkBtn : 0;
      if (this.phase === 'wind' && this.t >= this.dur && holdBtn && input.buttons & holdBtn && this.charge < DMG.charge.maxSec && !this.rip) {
        this.charge += DT;
        if (this.charge >= DMG.charge.maxSec) k.staminaDelay = Math.max(k.staminaDelay, 0.3);
      } else if (this.act === 'reload' && this.gallopNow()) {
        // a galope não dá para girar a manivela: a recarga para e continua quando o cavalo desacelera
      } else this.t += DT;
    }
    // técnica do agarrão: o desfecho no meio do movimento
    if (this.act === 'hold' && this.phase === 'strike' && !this.grapDone && this.t >= this.dur * GRAP.at) {
      this.grapDone = true;
      const v = this.holdPartner();
      this.holdId = -1;
      resolveHoldMove(k, v, this.grapMove!);
    }
    this.step(input);
    this.applyAnim();
  }

  /** Guarda o pedido; o golpe apertado antes dele na fila fica para trás (vale o último comando). */
  private hold(btn: number) {
    this.req = btn; this.reqT = REQUEST_SEC; this.reqWounds = woundSum(this.k);
    this.buf = 0; this.bufT = 0;
  }

  /** B e H, apertados ou guardados. `wait`: o corpo ainda não responde (rolando, atordoado), só guarda. */
  private careKeys(btn: number, wait: boolean) {
    if (btn & BTN.BANDAGE) this.tryBandage(wait);
    // os dois juntos: vale a bandagem
    if (btn & BTN.DRINK && !(btn & BTN.BANDAGE && this.req)) this.tryDrink(wait);
  }

  /** Dá para começar já? Mirando ou recarregando (dura o quanto se quiser) larga isso; no meio de um golpe, não. */
  private handsFree(): boolean {
    if (this.act === 'reload' || ((this.act === 'draw' || this.act === 'toss') && this.phase === 'wind')) this.interrupt();
    return this.act === 'none';
  }

  /** B: parado, sem golpear, 2,4 s; estanca quase todo o sangramento (na sela não: E e B no mesmo quadro montava e
   *  enfaixava em cima do cavalo). Sem ferida, sem bandagem ou a cavalo, só avisa. */
  private tryBandage(wait: boolean) {
    const k = this.k;
    if (this.act === 'bandage' || this.act === 'drink' || this.act === 'held') return;
    if (k.eq.bandages <= 0) k.host.emit({ type: 'bandage', knight: k.id, phase: 'none' });
    else if (k.bleed <= 0.05) k.host.emit({ type: 'bandage', knight: k.id, phase: 'clean' });
    else if (k.mount >= 0) k.host.emit({ type: 'bandage', knight: k.id, phase: 'mounted' });
    else if (wait || !this.handsFree()) this.hold(BTN.BANDAGE);
    else {
      this.start('bandage', 'recover', BANDAGE.dur);
      k.host.emit({ type: 'bandage', knight: k.id, phase: 'start' });
    }
  }

  /** H: bebe em ELIXIR.drinkSec, andando devagar; não com o vigor do outro ainda ativo nem com tudo cheio. */
  private tryDrink(wait: boolean) {
    const k = this.k;
    if (k.mount >= 0 || k.eq.elixirs <= 0 || this.act === 'bandage' || this.act === 'drink' || this.act === 'held') return;
    if (k.vigor > 0) k.host.emit({ type: 'drink', knight: k.id, phase: 'vigor' });
    else if (k.stamina >= ELIXIR.minStamina && k.hp >= ELIXIR.minHp) k.host.emit({ type: 'drink', knight: k.id, phase: 'full' });
    else if (wait || !this.handsFree()) this.hold(BTN.DRINK);
    else { this.start('drink', 'recover', ELIXIR.drinkSec); k.host.emit({ type: 'drink', knight: k.id, phase: 'start' }); }
  }

  /** T: com a lança na mão, ergue para arremessar; com o escudo no braço, golpe de escudo (a pé). */
  private special(input: InputFrame) {
    const k = this.k, w = k.eq.weapon;
    if (w && WEAPONS[w.type].head === 'spear') {
      if (!this.cost(SPEAR_THROW.stamina)) return;
      this.start('toss', 'wind', SPEAR_THROW.windSec / this.speed);
      this.tossYaw = input.yaw; this.tossPitch = input.pitch;
      this.grip = 'normal';
      k.host.emit({ type: 'voice', knight: k.id, cat: 'effort', intensity: 0.4 });
      return;
    }
    const sh = k.eq.shield;
    if (!sh || k.mount >= 0 || k.anim.shield <= 0 || !this.cost(BASH.stamina)) return;
    this.start('bash', 'wind', BASH.windSec * BASH[sh.type].time / this.speed);
    this.bashDone = false;
    k.host.emit({ type: 'voice', knight: k.id, cat: 'effort', intensity: 0.7 });
  }

  /** Solta a lança: direção travada quando o botão foi solto; travado no alvo, mira o peito dele com a queda. */
  private throwSpear(input: InputFrame) {
    const k = this.k, w = k.eq.weapon;
    if (!w || WEAPONS[w.type].head !== 'spear') return;
    let yaw = this.tossYaw, pitch = this.tossPitch;
    const lock = input.lockTarget >= 0 ? k.host.knights[input.lockTarget] : null;
    if (lock && !lock.dead && lock !== k) yaw = DM.atan2(lock.pos.x - k.pos.x, lock.pos.z - k.pos.z);
    const turn = wrapAngle(yaw - k.yaw);
    if (Math.abs(turn) > 0.6) yaw = k.yaw + Math.sign(turn) * 0.6;
    const from = bowMuzzle(k, yaw, v3());
    if (lock && !lock.dead && lock !== k) {
      const ch = lock.body.pos[B.Chest];
      pitch = lobPitch(SPEAR_THROW.speed, SPEAR_THROW.gravity, DM.hypot(ch.x - from.x, ch.z - from.z), ch.y - from.y);
    }
    const sway = SPEAR_THROW.sway * (k.stun > 0 ? 3 : 1) * (k.stamina < 15 ? 2.5 : 1);
    const r = k.host.rng;
    yaw += (r.next() - 0.5) * 2 * sway;
    pitch += (r.next() - 0.5) * 2 * sway;
    k.host.shootSpear?.(k, from, yaw, pitch, w);
    k.host.emit({ type: 'swing', knight: k.id, pos: vCopy(v3(), from), speed: SPEAR_THROW.speed, weapon: w.type, charged: true });
    k.throwAway();
  }

  /** Parceiro do agarrão (quem eu seguro ou quem me segura), se a pegada ainda vale dos dois lados. */
  holdPartner(): Knight | null {
    if (this.holdId < 0 || (this.act !== 'hold' && this.act !== 'held')) return null;
    const p = this.k.host.knights[this.holdId];
    if (!p || p.dead) return null;
    const pc = p.combat;
    if (pc.holdId !== this.k.id || pc.act !== (this.act === 'hold' ? 'held' : 'hold')) return null;
    return p;
  }

  /** Foi agarrado por h: larga o que fazia e fica preso. */
  seize(h: Knight) {
    const k = this.k;
    this.grabOpened = this.act !== 'none';
    if (this.act === 'exec') this.finishExec();
    if (this.act === 'bandage') k.host.emit({ type: 'bandage', knight: k.id, phase: 'cut' });
    if (this.act === 'drink') k.host.emit({ type: 'drink', knight: k.id, phase: 'cut' });
    if (this.act === 'loot') k.host.cancelLoot?.(k);
    if (this.act === 'reload') k.host.emit({ type: 'reload', knight: k.id, done: false });
    if (this.act === 'grab') this.grabAmt = 0;
    this.start('held', 'wind', 0);
    this.draw = 0;
    this.buf = 0; this.bufT = 0; this.req = 0;
    this.holdId = h.id;
    this.struggle = 0;
    this.kick = 0; this.charge = 0; this.crouch = 0;
    this.guard = false;
    this.riposte = 0;
    this.hitVictims.clear();
  }

  /** Solto (técnica resolvida, escapou ou quem segurava largou). */
  freeFromHold() {
    this.holdId = -1;
    if (this.act === 'held') this.end();
  }

  /** Quem segurava perdeu a pegada: a técnica que estava saindo não resolve. */
  lostHold() {
    this.holdId = -1;
    if (this.act !== 'hold') return;
    if (this.phase === 'wind') this.end(); else this.grapDone = true;
  }

  /** Larga o agarrão dos dois lados (interrupção). */
  private releaseHold() {
    const p = this.holdPartner();
    if (p) {
      if (this.act === 'hold') p.combat.freeFromHold(); else p.combat.lostHold();
      const h = this.act === 'hold' ? this.k : p, v = this.act === 'hold' ? p : this.k;
      this.k.host.emit({ type: 'grapple', knight: h.id, victim: v.id, move: 'release', ok: false, pos: vCopy(v3(), v.body.pos[B.Chest]) });
    }
    this.holdId = -1;
  }

  /** Segurando: confere a pegada, espera a escolha (botões viram técnicas) e solta no fim do tempo. */
  private holdUpdate(pressed: number) {
    const k = this.k;
    if (this.holdId < 0 || this.grapDone) return;
    const v = this.holdPartner();
    if (!v || v.state !== 'stand' || k.distanceTo(v) > 1.5) { if (v) v.combat.freeFromHold(); this.lostHold(); return; }
    if (this.phase !== 'wind') return;
    const m: HoldMove | null = pressed & BTN.ATTACK ? 'throw' : pressed & BTN.GUARD ? 'disarm' : pressed & BTN.THRUST ? 'pommel' : pressed & BTN.KICK ? 'shove' : null;
    if (m) {
      this.grapMove = m;
      this.next('strike', GRAP.moveDur[m]);
      k.host.emit({ type: 'voice', knight: k.id, cat: 'effort', intensity: m === 'throw' ? 0.95 : 0.7 });
    } else if (this.t >= this.dur) { this.releaseHold(); this.end(); } // ninguém escolheu: os dois se largam
  }

  /** Preso: um aperto de luta. Custa vigor; os bastantes soltam e tiram o prumo de quem segurava. */
  private struggleOnce() {
    const k = this.k;
    const h = this.holdPartner();
    if (!h || k.stamina < GRAP.struggleCost) return;
    k.useStamina(GRAP.struggleCost);
    this.struggle++;
    const dx = h.pos.x - k.pos.x, dz = h.pos.z - k.pos.z, l = DM.hypot(dx, dz) || 1;
    k.hitReact(v3(dx / l, 0, dz / l), 0.3);
    if (this.struggle < breakAt(h, k)) return;
    this.freeFromHold();
    h.combat.lostHold();
    h.stagger(0.4, v3(-dx / l, 0, -dz / l));
    k.push.x -= dx / l * 1.5; k.push.z -= dz / l * 1.5;
    k.host.emit({ type: 'grapple', knight: h.id, victim: k.id, move: 'break', ok: false, pos: vCopy(v3(), k.body.pos[B.Chest]) });
    k.host.emit({ type: 'voice', knight: k.id, cat: 'effort', intensity: 0.9 });
  }

  /** Fim do armado do agarrão: pega quem está ao alcance ou fica aberto. */
  private grabConnect() {
    const k = this.k;
    const v = grabTarget(k);
    const c = k.body.pos[B.Chest];
    if (!v) {
      k.host.emit({ type: 'grab', knight: k.id, victim: -1, pos: vCopy(v3(), c), ok: false });
      this.next('recover', GRAP.whiff);
      return;
    }
    this.start('hold', 'wind', GRAP.hold);
    this.holdId = v.id;
    this.grapMove = null;
    this.grapDone = false;
    v.combat.seize(k);
    const vc = v.body.pos[B.Chest];
    k.host.emit({ type: 'grab', knight: k.id, victim: v.id, pos: v3((c.x + vc.x) / 2, (c.y + vc.y) / 2, (c.z + vc.z) / 2), ok: true });
  }

  /** Ponto do mundo no referencial de yaw deste cavaleiro (origem nos pés). */
  private toYaw(o: V3, wx: number, wy: number, wz: number): V3 {
    const k = this.k;
    const cy = DM.cos(k.yaw), sy = DM.sin(k.yaw);
    const dx = wx - k.pos.x, dz = wz - k.pos.z;
    return vSet(o, dx * cy - dz * sy, wy - k.pos.y, dx * sy + dz * cy);
  }

  /** Alvo da mão esquerda no colarinho do outro (a frente do peito dele, virada para mim). */
  private collar(o: V3, other: Knight, up = 0.12): V3 {
    const k = this.k;
    const ch = other.body.pos[B.Chest];
    const dx = k.pos.x - other.pos.x, dz = k.pos.z - other.pos.z, l = DM.hypot(dx, dz) || 1;
    return this.toYaw(o, ch.x + dx / l * 0.2, ch.y + up, ch.z + dz / l * 0.2);
  }

  /** Conta golpes encadeados (o combo de cada arma usa isso). */
  private chainStep(combo: boolean) {
    this.chain = combo && this.act !== 'none' ? this.chain + 1 : 0;
    this.finisher = 1;
  }

  /** o lado do corte em curso veio de tecla ou postura (o HUD e o treino leem; não muda a sim) */
  cutChosen = false;

  private startCut(input: InputFrame) {
    const k = this.k;
    const wt = WEAPONS[k.eq.weapon!.type];
    const dash = k.anim.sprint && this.act === 'none';
    if (!this.cost(10 * wt.stamina + (dash ? DASH.stamina : 0))) return;
    const next = nextCut(this, wt.head, input);
    this.side = next.side;
    this.cut = next.cut;
    this.cutChosen = next.chosen;
    // combo (ou saindo da cambalhota): armado mais curto; contra-golpe logo depois do parry: mais curto ainda
    const combo = this.act !== 'none' || this.rollT > 0;
    this.chainStep(combo);
    // o golpe final do machado e da maça (nextCut já o pôs por cima) pesa mais
    const fin = wt.head === 'axe' ? this.chain % 3 === 2 : wt.head === 'mace' ? this.chain % 2 === 1 : false;
    if (fin) this.finisher = wt.head === 'axe' ? COMBO_FINISH.axe : COMBO_FINISH.mace;
    const rip = this.riposte > 0 && this.act === 'none';
    this.start('cut', 'wind', (rip ? DMG.parry.riposteWind : combo ? 0.22 : dash ? 0.28 : 0.34) / this.speed);
    this.dash = dash;
    this.charge = 0; this.power = 1;
    if (rip) this.beginRiposte();
    this.k.host.emit({ type: 'voice', knight: k.id, cat: 'effort', intensity: rip ? 0.7 : 0.35 });
  }

  private beginRiposte() {
    this.rip = true;
    this.riposte = 0;
    this.k.host.emit({ type: 'riposte', knight: this.k.id, power: this.ripPower });
  }

  private startThrust(pitch: number) {
    const k = this.k;
    const wt = WEAPONS[k.eq.weapon!.type];
    const dash = k.anim.sprint && this.act === 'none';
    if (!this.cost(9 * wt.stamina + (dash ? DASH.stamina : 0))) return;
    this.thrustH = clamp(pitch * 2.2, -1, 1);
    this.chainStep(this.act !== 'none');
    // lança: a 3ª estocada seguida é a investida longa
    if (wt.head === 'spear' && this.chain % 3 === 2) this.finisher = COMBO_FINISH.spear;
    const rip = this.riposte > 0 && this.act === 'none';
    this.start('thrust', 'wind', (rip ? DMG.parry.riposteWind : this.rollT > 0 ? 0.2 : 0.28) / this.speed);
    this.dash = dash;
    this.charge = 0; this.power = 1;
    if (rip) this.beginRiposte();
  }

  /** Da mão à ponta (m) para o armado da estocada: só espadas na empunhadura normal (haste e meia-espada usam o padrão). */
  private thrustLen(): number {
    const w = this.k.eq.weapon;
    if (!w || this.grip !== 'normal') return THRUST_LEN;
    const wt = WEAPONS[w.type];
    return wt.head ? THRUST_LEN : BLADE_START + wt.bladeLength;
  }

  private startMord() {
    const k = this.k;
    const wt = WEAPONS[k.eq.weapon!.type];
    if (!this.cost(13 * wt.stamina)) return;
    this.chainStep(this.act !== 'none');
    const rip = this.riposte > 0 && this.act === 'none';
    this.start('mord', 'wind', (rip ? DMG.parry.riposteWind * 1.6 : 0.4) / this.speed);
    this.charge = 0; this.power = 1;
    if (rip) this.beginRiposte();
    this.k.host.emit({ type: 'voice', knight: k.id, cat: 'effort', intensity: 0.5 });
  }

  private beginStrike(dur: number) {
    this.power = (this.rip ? this.ripPower : 1 + (DMG.charge.maxMul - 1) * clamp(this.charge / DMG.charge.maxSec, 0, 1)) * (this.dash ? DASH.power : 1) * this.finisher;
    this.swingId++;
    this.hitVictims.clear();
    this.next('strike', dur);
    const k = this.k;
    const w = k.eq.weapon;
    k.host.emit({ type: 'swing', knight: k.id, pos: vCopy(v3(), k.body.pos[B.HandR]), speed: 10 * this.power, weapon: w?.type ?? 'none', charged: this.power > 1.15 });
    if (this.power > 1.2) k.host.emit({ type: 'voice', knight: k.id, cat: 'effort', intensity: 0.8 });
  }

  /** Avança a máquina de estados e escreve a pose alvo. */
  private step(input: InputFrame) {
    const k = this.k;
    const tgt = this.target;
    let assist = 0, yaw = 0, pitch = 0, lunge = 0, chase = 22, grab = 0, swYaw = NaN, swPitch = 0;
    const u = this.dur > 0 ? clamp(this.t / this.dur, 0, 1) : 1;
    switch (this.act) {
      case 'none':
        this.restPose(input);
        lerpSword(tgt, this.out, this.out, 0);
        assist = this.guard ? 0.25 : 0;
        chase = this.guard ? 24 : 10;
        break;
      case 'cut': {
        if (this.phase === 'wind') {
          cutPose(_tmp, this.cut, 0);
          lerpSword(tgt, this.from, _tmp, smoothstep(0, 1, u));
          const tw = cutTwist(this.cut, 0);
          yaw = tw.yaw * u * (1 + this.charge); pitch = tw.pitch * u;
          if (u >= 1 && (this.rip || !(input.buttons & this.atkBtn && this.charge < DMG.charge.maxSec))) this.beginStrike(0.36 / this.speed);
          chase = 30;
        } else if (this.phase === 'strike') {
          const s = 0.5 - 0.5 * DM.cos(Math.PI * u);
          cutPose(tgt, this.cut, s);
          const tw = cutTwist(this.cut, s, u);
          yaw = tw.yaw; pitch = tw.pitch;
          const sw = cutTwist(this.cut, s);
          swYaw = sw.yaw; swPitch = sw.pitch; lunge = (this.dash ? 0.3 : 0.12) * DM.sin(Math.PI * u);
          assist = 0.32; chase = 60;
          if (u >= 1) this.next('recover', 0.34 / this.speed);
        } else {
          cutPose(_tmp, this.cut, 1);
          lerpSword(tgt, _tmp, this.baseGuard(input), smoothstep(0, 1, u));
          const tw = cutTwist(this.cut, 1);
          yaw = tw.yaw * (1 - u); pitch = tw.pitch * (1 - u);
          if (u >= 1) this.end();
        }
        break;
      }
      case 'thrust': {
        const half = this.grip === 'half';
        const len = this.thrustLen();
        if (this.phase === 'wind') {
          thrustWindPose(tgt, this.from, this.thrustH, u, half, len);
          yaw = -5 * u; pitch = -4 * u;
          if (u >= 1 && (this.rip || !(input.buttons & this.atkBtn && this.charge < DMG.charge.maxSec))) this.beginStrike((half ? 0.15 : 0.17) / this.speed);
          chase = 30;
        } else if (this.phase === 'strike') {
          thrustPose(tgt, this.thrustH, u, half, len);
          yaw = lerp(-5, 3, u); pitch = lerp(-4, 5, u); lunge = 0.28 * smoothstep(0, 1, u);
          assist = half ? 0.55 : 0.4; chase = 60;
          if (u >= 1) this.next('recover', 0.3 / this.speed);
        } else {
          thrustPose(_tmp, this.thrustH, 1, half, len);
          lerpSword(tgt, _tmp, this.baseGuard(input), smoothstep(0, 1, u));
          yaw = 3 * (1 - u); lunge = 0.28 * (1 - smoothstep(0, 1, u));
          if (u >= 1) this.end();
        }
        break;
      }
      case 'mord': {
        if (this.phase === 'wind') {
          mordPose(_tmp, 0);
          lerpSword(tgt, this.from, _tmp, smoothstep(0, 1, u));
          pitch = -10 * u; yaw = -8 * u;
          if (u >= 1 && (this.rip || !(input.buttons & this.atkBtn && this.charge < DMG.charge.maxSec))) this.beginStrike(0.3 / this.speed);
          chase = 30;
        } else if (this.phase === 'strike') {
          mordPose(tgt, 0.5 - 0.5 * DM.cos(Math.PI * u));
          pitch = lerp(-10, 22, u); yaw = lerp(-8, 6, u); lunge = 0.2 * DM.sin(Math.PI * u);
          assist = 0.5; chase = 60;
          if (u >= 1) this.next('recover', 0.4 / this.speed);
        } else {
          mordPose(_tmp, 1);
          lerpSword(tgt, _tmp, this.baseGuard(input), smoothstep(0, 1, u));
          pitch = 22 * (1 - u);
          if (u >= 1) this.end();
        }
        break;
      }
      case 'toss': {
        if (this.phase === 'wind') {
          // ergue a lança acima do ombro; erguida, sai quando o T não está mais apertado
          const ap = bowPitch(input);
          this.tossYaw = input.yaw; this.tossPitch = ap;
          const tw = smoothstep(0, 1, u);
          tossPose(_tmp, TOSS_WIND, ap, -TOSS_TWIST * DEG * tw);
          lerpSword(tgt, this.from, _tmp, tw);
          yaw = -TOSS_TWIST * tw; pitch = -ap * BOW_TORSO / DEG - 5 * tw;
          chase = 28; assist = 0.6;
          if (u >= 1 && !(input.buttons & BTN.SPECIAL)) this.next('strike', SPEAR_THROW.throwSec / this.speed);
        } else if (this.phase === 'strike') {
          const s = smoothstep(0, 1, u);
          tossPose(_tmp, TOSS_END, this.tossPitch, 10 * DEG * s);
          lerpSword(tgt, this.from, _tmp, s);
          yaw = lerp(-TOSS_TWIST, 14, s); pitch = -this.tossPitch * BOW_TORSO / DEG + 8 * s; lunge = 0.3 * s;
          chase = 60; assist = 0.6;
          if (u >= 1) { this.throwSpear(input); this.next('recover', SPEAR_THROW.recoverSec / this.speed); }
        } else {
          lerpSword(tgt, this.from, this.baseGuard(input), smoothstep(0.2, 1, u));
          yaw = 14 * (1 - u); pitch = 6 * (1 - u); lunge = 0.3 * (1 - smoothstep(0, 1, u));
          if (u >= 1) this.end();
        }
        break;
      }
      case 'bash': {
        const sh = k.eq.shield;
        if (!sh) { this.end(); break; }
        if (this.phase === 'wind') {
          lerpSword(tgt, this.from, BASH_ARM, smoothstep(0, 1, u));
          // recolhe o ombro esquerdo antes de bater
          this.bash = -0.35 * smoothstep(0, 1, u); yaw = 14 * u;
          chase = 30;
          if (u >= 1) this.next('strike', BASH.strikeSec * BASH[sh.type].time / this.speed);
        } else if (this.phase === 'strike') {
          lerpSword(tgt, this.from, BASH_ARM, 1);
          const s = smoothstep(0, 0.7, u);
          this.bash = lerp(-0.35, 1, s); yaw = lerp(14, -24, s); pitch = 8 * s; lunge = 0.34 * s;
          chase = 40;
          if (!this.bashDone && u >= 0.45) { this.bashDone = true; k.host.shieldBash?.(k); }
          if (u >= 1) this.next('recover', BASH.recoverSec * BASH[sh.type].time / this.speed);
        } else {
          const s = smoothstep(0, 1, u);
          lerpSword(tgt, BASH_ARM, this.baseGuard(input), s);
          this.bash = 1 - s; yaw = -24 * (1 - s); pitch = 8 * (1 - s); lunge = 0.34 * (1 - s);
          if (u >= 1) this.end();
        }
        break;
      }
      case 'kick':
        this.kick = u;
        lerpSword(tgt, this.out, this.baseGuard(input), 0.1);
        pitch = -8 * DM.sin(Math.PI * u);
        if (u >= 1) { this.kick = 0; this.end(); }
        break;
      case 'grab': {
        // estende a mão esquerda no colarinho de quem está à frente (ou no vazio)
        lerpSword(tgt, this.from, HOLD_POSE, smoothstep(0, 1, Math.min(1, u * 2)));
        if (this.phase === 'wind') {
          const v = grabTarget(k, GRAP.reach + 0.4);
          if (v) this.collar(this.grabL, v); else vSet(this.grabL, 0.06, 1.3, 0.78);
          grab = smoothstep(0, 1, u);
          yaw = -15 * u; pitch = 8 * u; lunge = 0.18 * u; chase = 26;
          if (u >= 1) this.grabConnect();
        } else {
          // errou: braço estendido, aberto
          grab = 1 - smoothstep(0.3, 1, u);
          yaw = -15 * (1 - u); pitch = 8 * (1 - u); lunge = 0.18 * (1 - u);
          if (u >= 1) this.end();
        }
        break;
      }
      case 'hold': {
        const v = this.holdPartner();
        grab = 1; chase = 20;
        if (this.phase === 'wind') {
          lerpSword(tgt, this.from, HOLD_POSE, smoothstep(0, 0.4, u * 4));
          if (v) this.collar(this.grabL, v);
          yaw = -10; pitch = 6;
          break;
        }
        // técnica: o movimento leva a mão (e o corpo); depois do desfecho a mão solta
        const m = this.grapMove!;
        const s = smoothstep(0, GRAP.at, u);
        if (v) {
          if (m === 'disarm') {
            const hr = v.body.pos[B.HandR];
            this.toYaw(this.grabL, hr.x, hr.y, hr.z);
          } else this.collar(this.grabL, v);
          if (m === 'throw') { this.grabL.x -= 0.4 * s; this.grabL.y -= 0.25 * s; this.grabL.z -= 0.1 * s; }
          else if (m === 'disarm') { this.grabL.x += 0.15 * s; this.grabL.y -= 0.2 * s; this.grabL.z -= 0.1 * s; }
          else if (m === 'shove') { this.grabL.y -= 0.1 * s; this.grabL.z += 0.3 * s; }
        }
        if (this.grapDone) grab = 1 - smoothstep(GRAP.at, 1, u);
        if (m === 'pommel') {
          // pomo armado para trás do ombro e no rosto
          if (u < 0.25) lerpSword(tgt, HOLD_POSE, POMMEL_WIND, smoothstep(0, 0.25, u));
          else if (u < GRAP.at) lerpSword(tgt, POMMEL_WIND, POMMEL_HIT, smoothstep(0.25, GRAP.at, u));
          else lerpSword(tgt, POMMEL_HIT, HOLD_POSE, smoothstep(GRAP.at + 0.1, 1, u));
          yaw = u < 0.25 ? 12 * smoothstep(0, 0.25, u) : lerp(12, -14, smoothstep(0.25, GRAP.at, u)) * (1 - smoothstep(0.6, 1, u));
          pitch = 6 + 6 * DM.sin(Math.PI * u);
          assist = u < 0.7 ? 0.35 : 0; chase = 48;
        } else {
          lerpSword(tgt, this.from, HOLD_POSE, 1);
          const arc = DM.sin(Math.PI * u);
          if (m === 'throw') { yaw = -10 - 35 * arc; pitch = 6 + 14 * arc; lunge = 0.22 * arc; }
          else if (m === 'shove') { yaw = -10 + 18 * arc; pitch = 6 + 16 * arc; lunge = 0.32 * arc; }
          else { yaw = -10 + 12 * arc; pitch = 6 + 10 * arc; }
        }
        if (u >= 1) this.end();
        break;
      }
      case 'held': {
        // preso: espada baixa, tronco para trás, mão esquerda no braço de quem segura
        lerpSword(tgt, this.from, HOLD_POSE, smoothstep(0, 0.15, this.t));
        const h = this.holdPartner();
        if (h) this.collar(this.grabL, h, -0.08);
        grab = 0.7; yaw = 8; pitch = -7; chase = 16;
        break;
      }
      case 'draw': {
        if (this.staff) {
          const ap = bowPitch(input);
          bowAimPose(_tmp, ap, 0, false, true);
          pitch = -ap * BOW_TORSO / DEG;
          if (this.phase === 'wind') {
            // ergue o cajado e concentra; pronta, a brasa sai quando o botão não está mais apertado
            lerpSword(tgt, this.from, _tmp, smoothstep(0, 0.7, u));
            this.draw = smoothstep(0, 1, u);
            yaw = 4 * smoothstep(0, 1, u);
            chase = 26;
            if (u >= 1) {
              this.drawHold += DT;
              if (!(input.buttons & BTN.ATTACK)) { if (k.eq.essence >= SPELL.ember.cost) this.loose(input, ap, false, true); else this.end(); }
            }
          } else {
            // o cajado dá um tranco para a frente e volta
            const kickU = 1 - smoothstep(0, 0.3, u);
            lerpSword(tgt, _tmp, this.baseGuard(input), smoothstep(0.3, 1, u));
            pitch = pitch * (1 - u) + 4 * kickU;
            yaw = 4 * (1 - u);
            this.draw = 0;
            if (u >= 1) this.end();
          }
          break;
        }
        if (this.xbow) {
          const ap = bowPitch(input);
          bowAimPose(_tmp, ap, 0, true);
          pitch = -ap * BOW_TORSO / DEG;
          if (this.phase === 'wind') {
            // ergue ao ombro; erguida, dispara quando o botão não está mais apertado
            lerpSword(tgt, this.from, _tmp, smoothstep(0, 1, u));
            this.draw = u >= 1 ? 1 : 0;
            yaw = 6 * smoothstep(0, 1, u);
            chase = 30;
            if (u >= 1) {
              this.drawHold += DT;
              if (!(input.buttons & BTN.ATTACK)) { if (this.loaded) this.loose(input, ap, true); else this.end(); }
            }
          } else {
            // coice: a besta sobe um pouco e volta à guarda
            const kickU = 1 - smoothstep(0, 0.35, u);
            lerpSword(tgt, _tmp, this.baseGuard(input), smoothstep(0.35, 1, u));
            pitch = pitch * (1 - u) - 5 * kickU;
            yaw = 6 * (1 - u);
            this.draw = 0;
            if (u >= 1) this.end();
          }
          break;
        }
        const ap = bowPitch(input);
        bowAimPose(_tmp, ap, BOW_TWIST * DEG);
        pitch = -ap * BOW_TORSO / DEG;
        // arco na mão esquerda (a pose é espelhada na animação): o ombro esquerdo vai para o alvo
        yaw = -BOW_TWIST * (this.phase === 'wind' ? smoothstep(0, 0.4, u) : 1 - smoothstep(0.3, 1, u));
        if (this.phase === 'wind') {
          // ergue o arco e puxa a corda até o queixo (a mão esquerda leva a corda)
          lerpSword(tgt, this.from, _tmp, smoothstep(0, 0.45, u));
          this.draw = smoothstep(0.15, 1, u);
          if (u >= 1) {
            this.drawHold += DT;
            k.useStaminaSoft(ARROW.holdCost * DT);
          }
          grab = smoothstep(0, 0.3, u);
          this.stringHand(this.grabL, ap, this.draw);
          chase = 26;
          // soltou o botão: atira (se puxou o bastante) ou desiste; sem fôlego segurando, a mão solta sozinha
          const tired = this.drawHold > 0.5 && k.stamina <= 0.5;
          if (!(input.buttons & BTN.ATTACK) || tired) {
            if (this.draw >= ARROW.minDraw && k.eq.arrows > 0) this.loose(input, ap);
            else this.end();
          }
        } else {
          lerpSword(tgt, _tmp, this.baseGuard(input), smoothstep(0.3, 1, u));
          pitch *= 1 - u;
          this.draw = 0;
          grab = 1 - smoothstep(0, 0.5, u);
          this.stringHand(this.grabL, ap, 0);
          this.grabL.x += 0.12 * grab; this.grabL.z -= 0.15 * grab; // a mão que solta a corda abre para trás
          if (u >= 1) this.end();
        }
        break;
      }
      case 'wave': {
        // recolhe o cajado e empurra o cristal para a frente: o sopro sai no fim do armado
        if (this.phase === 'wind') {
          lerpSword(tgt, this.from, STAFF_WAVE_WIND, smoothstep(0, 1, u));
          pitch = -6 * u; yaw = -8 * smoothstep(0, 1, u);
          chase = 24;
          if (u >= 1) {
            k.eq.essence = Math.max(0, k.eq.essence - SPELL.wave.cost); k.eq.essenceDelay = SPELL.regenDelay;
            k.host.castWave?.(k);
            this.next('recover', SPELL.wave.recoverSec / this.speed);
          }
        } else {
          const hit = 1 - smoothstep(0.45, 1, u);
          lerpSword(tgt, STAFF_WAVE_HIT, this.baseGuard(input), smoothstep(0.45, 1, u));
          pitch = 10 * hit * (u < 0.15 ? u / 0.15 : 1); yaw = 10 * hit;
          this.crouch = 0.06 * hit;
          chase = 34;
          if (u >= 1) { this.crouch = 0; this.end(); }
        }
        break;
      }
      case 'reload': {
        // besta de ponta para baixo, a esquerda gira a manivela (o tronco se curva sobre ela)
        lerpSword(tgt, this.from, XBOW_RELOAD, smoothstep(0, 0.15, u));
        if (u > 0.86) lerpSword(tgt, XBOW_RELOAD, this.baseGuard(input), smoothstep(0.86, 1, u));
        const bend = DM.sin(Math.PI * Math.min(1, u * 1.08));
        pitch = 16 * bend; this.crouch = 0.1 * bend;
        grab = smoothstep(0.08, 0.18, u) * (1 - smoothstep(0.8, 0.9, u));
        this.crankHand(this.grabL, u);
        chase = 18;
        if (u >= 1) {
          const w = k.eq.weapon;
          if (w && WEAPONS[w.type].head === 'crossbow' && !w.loaded && k.eq.bolts > 0) { w.loaded = true; k.eq.bolts--; }
          k.host.emit({ type: 'reload', knight: k.id, done: true });
          this.crouch = 0;
          this.end();
        }
        break;
      }
      case 'recoil':
        lerpSword(tgt, this.from, this.baseGuard(input), smoothstep(0, 1, u));
        chase = 14;
        if (u >= 1) this.end();
        break;
      case 'parried':
        lerpSword(tgt, this.from, PARRIED_POSE, smoothstep(0, 0.35, u));
        if (u > 0.6) lerpSword(tgt, PARRIED_POSE, this.baseGuard(input), smoothstep(0.6, 1, u));
        yaw = -20 * DM.sin(Math.PI * u); pitch = -10 * DM.sin(Math.PI * u);
        chase = 18;
        if (u >= 1) this.end();
        break;
      case 'loot':
        // agachado mexendo no baú/cadáver, espada abaixada
        lerpSword(tgt, this.from, BANDAGE_POSE, smoothstep(0, 0.2, u));
        if (u > 0.85) lerpSword(tgt, BANDAGE_POSE, this.baseGuard(input), smoothstep(0.85, 1, u));
        pitch = 30 * DM.sin(Math.PI * Math.min(1, u * 1.1)); this.crouch = 0.22 * DM.sin(Math.PI * Math.min(1, u * 1.1));
        chase = 12;
        {
          // mão esquerda: levanta a tampa/abre o cinto e remexe lá dentro
          const tt = this.t, L = this.grabL;
          grab = smoothstep(0.05, 0.25, u) * (1 - smoothstep(0.8, 0.95, u));
          if (this.lootAt) {
            // na direção do baú/cadáver, até onde o braço alcança
            this.toYaw(L, this.lootAt.x, this.lootAt.y + 0.3, this.lootAt.z);
            const h = DM.hypot(L.x, L.z) || 1, r = Math.min(h, 0.95);
            L.x = L.x / h * r; L.z = L.z / h * r; L.y = clamp(L.y, 0.5, 1.05);
          } else vSet(L, 0.14, 0.6, 0.9);
          L.x += DM.sin(tt * 8.5) * 0.1; L.y += Math.max(0, DM.sin(tt * 5.3)) * 0.12; L.z += DM.sin(tt * 6.7 + 1) * 0.07;
          lunge = 0.3 * grab;
        }
        if (u >= 1) { this.end(); this.crouch = 0; k.host.finishLoot?.(k); }
        break;
      case 'bandage':
        lerpSword(tgt, this.from, BANDAGE_POSE, smoothstep(0, 0.25, u));
        if (u > 0.85) lerpSword(tgt, BANDAGE_POSE, this.baseGuard(input), smoothstep(0.85, 1, u));
        pitch = 22 * DM.sin(Math.PI * Math.min(1, u * 1.15)); yaw = 12 * DM.sin(Math.PI * u);
        chase = 12;
        if (u >= 1) {
          k.eq.bandages--;
          k.bleed = k.bleed * BANDAGE.keep < 0.4 ? 0 : k.bleed * BANDAGE.keep;
          k.host.emit({ type: 'bandage', knight: k.id, phase: 'done' });
          this.end();
        }
        break;
      case 'drink': {
        // a arma baixa como na bandagem; a mão esquerda leva o frasco à boca e a cabeça vai um pouco para trás
        lerpSword(tgt, this.from, BANDAGE_POSE, smoothstep(0, 0.25, u));
        if (u > 0.8) lerpSword(tgt, BANDAGE_POSE, this.baseGuard(input), smoothstep(0.8, 1, u));
        const sip = smoothstep(0.3, 0.45, u) * (1 - smoothstep(0.72, 0.85, u));
        grab = smoothstep(0.05, 0.3, u) * (1 - smoothstep(0.8, 0.95, u));
        vSet(this.grabL, 0.13, 1.5 + 0.08 * sip, 0.3 - 0.04 * sip);
        pitch = -9 * sip;
        chase = 12;
        if (u >= 1) {
          k.eq.elixirs--;
          k.stamina = Math.max(k.stamina, ELIXIR.stamina); k.staminaDelay = 0;
          k.balance = Math.min(100, k.balance + ELIXIR.balance);
          k.vigor = ELIXIR.vigorSec;
          k.healLeft += ELIXIR.heal;
          k.host.emit({ type: 'drink', knight: k.id, phase: 'done' });
          this.end();
        }
        break;
      }
      case 'exec': {
        const e = this.exec!;
        execTarget(e, this.execPoint);
        // alvo no referencial de yaw
        const cy = DM.cos(k.yaw), sy = DM.sin(k.yaw);
        const dx = this.execPoint.x - k.pos.x, dy = this.execPoint.y - k.pos.y, dz = this.execPoint.z - k.pos.z;
        _tl.x = dx * cy - dz * sy; _tl.y = dy; _tl.z = dx * sy + dz * cy;
        // ponto de apoio: ao lado do corpo, à distância ideal
        const so = execStandoff(e);
        vSet(this.execStand, this.execPoint.x + e.stance.x * so, k.pos.y, this.execPoint.z + e.stance.z * so);
        execPose(e, u, _tl, tgt, _body);
        yaw = _body.yaw; pitch = _body.pitch; this.crouch = _body.crouch;
        assist = u > e.climax - 0.2 && u < 0.86 ? 0.55 : 0.3; chase = 40;
        if (!e.done && u >= e.climax) {
          // direção da lâmina no mundo
          const d = tgt.d;
          execKill(k, e, this.execPoint, v3(d.x * cy + d.z * sy, d.y, -d.x * sy + d.z * cy));
        }
        if (u >= 1) { this.finishExec(); this.end(); }
        break;
      }
    }
    // saída: persegue o alvo (rápido no golpe, suave na guarda)
    if (this.hitstop <= 0) lerpSword(this.out, this.out, tgt, 1 - DM.exp(-DT * chase));
    this.handAssist = assist;
    this.grabAmt += (grab - this.grabAmt) * (1 - DM.exp(-DT * 16));
    if (this.grabAmt < 0.01 && grab === 0) this.grabAmt = 0;
    const kk = 1 - DM.exp(-DT * 18);
    this.torsoYaw += (yaw - this.torsoYaw) * kk;
    this.torsoPitch += (pitch - this.torsoPitch) * kk;
    // a lâmina continua no caminho de antes no mundo (mesmo alcance, tempo de contato e dano): só o tronco adianta
    if (swYaw !== swYaw) { swYaw = yaw; swPitch = pitch; }
    this.swingYaw += (swYaw - this.swingYaw) * kk;
    this.swingPitch += (swPitch - this.swingPitch) * kk;
    this.lunge += (lunge - this.lunge) * kk;
    void k;
  }

  /** Pose de repouso: guarda (orientada pela ameaça) ou empunhadura parada. */
  private restPose(input: InputFrame) {
    const base = this.baseGuard(input);
    // trocou de arma: a mão vai primeiro aonde a arma nova estava (cinto, ombro) e de lá sobe para a guarda
    const fetch = this.swapT < SWAP.fetch && this.swapFrom;
    this.swapT += DT;
    lerpSword(this.target, fetch ? this.swapFrom! : base, fetch ? this.swapFrom! : base, 0);
    lerpSword(this.out, this.out, this.target, 1 - DM.exp(-DT * (fetch ? SWAP.rate : this.guard ? 24 : 10)));
  }

  /** Trocou de arma (1/2/3): de onde a mão saca a nova. Arco, besta e cajado vêm direto. */
  private drawFrom() {
    const w = this.k.eq.weapon;
    this.swapT = 0;
    this.swapFrom = !w || this.ranged ? null : w.type === 'dagger' ? DRAW_DAGGER : this.k.twoHanded() ? DRAW_2H : DRAW_1H;
  }

  private baseGuard(input: InputFrame): SwordPose {
    const k = this.k;
    if (this.grip === 'half') return HALF_GUARD;
    if (this.grip === 'mordschlag') return MORD_GUARD;
    const ty = k.eq.weapon?.type;
    if (k.mount >= 0 && ty === 'spear' && !this.guard) return k.anim.sprint ? LANCE_COUCH : LANCE_REST;
    if (k.anim.sprint) return this.bow ? RUN_BOW : this.xbow ? XBOW_IDLE : this.staff ? STAFF_IDLE : ty === 'dagger' ? RUN_DAGGER : k.twoHanded() ? RUN_2H : RUN_1H;
    if (!this.guard) return this.bow ? BOW_IDLE : this.xbow ? XBOW_IDLE : this.staff ? STAFF_IDLE : ty === 'dagger' ? IDLE_DAGGER : ty === 'mace' ? IDLE_MACE : k.twoHanded() ? GUARD_IDLE : IDLE_1H;
    let h: 'high' | 'mid' | 'low' = input.pitch > 0.3 ? 'high' : input.pitch < -0.3 ? 'low' : 'mid';
    let side = h === 'high' ? 0 : -1;
    let thrust = false;
    const best = this.threatId >= 0 && this.threatT > DMG.parry.read ? k.host.knights[this.threatId] : null;
    if (this.stance) {
      // guarda direcional: fica onde o jogador pôs (alto = por cima; esquerda/direita na altura da câmera)
      if (this.stance === 2) { h = 'high'; side = 0; } else side = this.stance === 1 ? 1 : -1;
      if (best) { const L = attackLine(best.combat); thrust = L.thrust && L.h === h; }
    } else if (best) {
      // golpe lido (depois do tempo de reação): a guarda vai para a linha dele
      const L = attackLine(best.combat);
      h = L.h; side = L.side; thrust = L.thrust;
    }
    this.guardH = h; this.guardSide = side;
    return guardPose(_guardTmp, h, side, thrust);
  }

  /** Quanto a mira treme ao soltar (0 firme; 1 braço cansado; até 1,6 sem fôlego): cresce segurando tensionado além
   *  de `steady` s. A mira da tela mostra o mesmo valor. */
  aimShake(): number {
    const P = this.staff ? SPELL.ember : this.xbow ? BOLT : ARROW;
    const hold = this.act === 'draw' ? this.drawHold : 0;
    return clamp((hold - P.steady) / 2.5, 0, 1) + (this.k.stamina < 15 ? 0.6 : 0);
  }

  /** Solta a flecha: direção da mira (yaw do input ou do alvo travado), um tremor que cresce segurando cansado. */
  private loose(input: InputFrame, ap: number, bolt = false, ember = false) {
    const k = this.k;
    let yaw = input.yaw;
    const lock = input.lockTarget >= 0 ? k.host.knights[input.lockTarget] : null;
    if (lock && !lock.dead && lock !== k) yaw = DM.atan2(lock.pos.x - k.pos.x, lock.pos.z - k.pos.z);
    // o corpo ainda virando não desvia a flecha além do que o arco alcança
    const turn = wrapAngle(yaw - k.yaw);
    if (Math.abs(turn) > 0.6) yaw = k.yaw + Math.sign(turn) * 0.6;
    const sway = (ember ? SPELL.ember.sway : bolt ? BOLT.sway : ARROW.sway) * (0.4 + this.aimShake() * 1.6) * (k.stun > 0 ? 3 : 1);
    const r = k.host.rng;
    yaw += (r.next() - 0.5) * 2 * sway;
    const pitch = ap + (r.next() - 0.5) * 2 * sway;
    const from = bowMuzzle(k, yaw, v3());
    if (ember) { k.eq.essence -= SPELL.ember.cost; k.eq.essenceDelay = SPELL.regenDelay; }
    else if (bolt) k.eq.weapon!.loaded = false; else k.eq.arrows--;
    k.host.shootArrow?.(k, from, yaw, pitch, this.draw, bolt, ember);
    this.shotPower = this.draw; this.shotT = 0;
    this.draw = 0;
    this.next('recover', (ember ? SPELL.ember.recover : bolt ? BOLT.recover : ARROW.recover) / this.speed);
  }

  /** Mão esquerda na manivela da besta: gira num círculo de lado, na frente do peito (referencial de yaw). */
  private crankHand(o: V3, u: number) {
    const k = this.k;
    const ch = k.body.pos[B.Chest];
    const a = u * Math.PI * 2 * 4.5;
    vSet(_bp, 0.1, -0.02 + 0.07 * DM.sin(a), 0.3 + 0.07 * DM.cos(a));
    const c = DM.cos(k.yaw), s = DM.sin(k.yaw);
    return this.toYaw(o, ch.x + _bp.x * c + _bp.z * s, ch.y + _bp.y, ch.z - _bp.x * s + _bp.z * c);
  }

  /** Mão esquerda na corda: no arco (0) até o queixo (1), no referencial de yaw, girando com a mira. */
  private stringHand(o: V3, ap: number, draw: number) {
    const k = this.k;
    const ch = k.body.pos[B.Chest];
    // corda no referencial do peito: da mão do arco até a frente do queixo, um pouco à direita
    vSet(_bp, lerp(-0.06, -0.02, draw), lerp(0.15, 0.24, draw), lerp(0.44, 0.1, draw));
    pitchX(_bp, _bp, ap, BOW_PIVOT_Y);
    const c = DM.cos(k.yaw), s = DM.sin(k.yaw);
    return this.toYaw(o, ch.x + _bp.x * c + _bp.z * s, ch.y + _bp.y, ch.z - _bp.x * s + _bp.z * c);
  }

  /** Saque: fica agachado `dur` segundos (vulnerável); o fim chama host.finishLoot. */
  startLoot(dur: number, at?: V3, stand?: { x: number; z: number }) {
    this.lootAt = at ? vCopy(this.lootAtV, at) : null;
    this.lootStand = stand && at ? vSet(this.lootStandV, stand.x + (at.x - stand.x) * 0.35, 0, stand.z + (at.z - stand.z) * 0.35) : null;
    this.start('loot', 'recover', dur);
    this.guard = false;
  }

  /** Começa uma execução se houver vítima ao alcance. */
  tryExecute(): boolean {
    const k = this.k;
    if (k.mount >= 0) return false;
    if (!k.eq.weapon && !k.eq.dagger) return false;
    const v = findExecVictim(k);
    if (!v) return false;
    const kind = chooseKind(k, v);
    let prevSlot = -2;
    if (kind !== 'decap' && k.eq.dagger && k.eq.active !== 2 && !k.severed[B.HandR]) {
      // saca a adaga
      prevSlot = k.eq.active;
      k.eq.active = 2;
      k.onWeaponChanged(); // só trocar a forma da mão a deixava até 45 cm fora do pulso, a execução inteira
    } else if (!k.eq.weapon) return false;
    if (kind === 'decap' && this.grip !== 'normal') { this.grip = 'normal'; k.onGripChange(); }
    const w = k.eq.weapon!;
    const cfg = kind === 'decap' ? EXEC.decap : EXEC.dagger;
    const side = armpitSide(k, v);
    this.exec = { victim: v, kind, dur: cfg.dur, climax: cfg.climax, done: false, prevSlot, blade: WEAPONS[w.type].bladeLength, side, stance: v3() };
    execTarget(this.exec, this.execPoint);
    vCopy(this.exec.stance, stanceDir(k, v, kind, side, this.execPoint));
    v.execBy = k.id;
    v.stun = Math.max(v.stun, cfg.dur);
    if (v.state === 'stand') v.fall(cfg.dur);
    this.start('exec', 'wind', cfg.dur);
    this.swordInYaw = true;
    execTarget(this.exec, this.execPoint);
    k.host.emit({ type: 'execution', knight: k.id, victim: v.id, kind, pos: vCopy(v3(), this.execPoint), duration: cfg.dur });
    k.host.emit({ type: 'voice', knight: k.id, cat: 'effort', intensity: 0.9 });
    return true;
  }

  /** Fim (ou cancelamento) da execução: solta a vítima e volta à arma de antes. */
  private finishExec() {
    const e = this.exec;
    if (!e) return;
    const k = this.k;
    if (e.victim.execBy === k.id) e.victim.execBy = -1;
    if (e.prevSlot !== -2 && !k.severed[B.HandR]) {
      const back = e.prevSlot >= 0 ? k.eq.swords[e.prevSlot] : null;
      if (back) { k.eq.active = e.prevSlot; k.onWeaponChanged(); }
    }
    this.exec = null;
    this.swordInYaw = false;
    this.crouch = 0;
  }

  private applyAnim() {
    const a = this.k.anim;
    // a mão da arma balança com o passo só parada na guarda de repouso; some depressa ao golpear ou guardar
    const free = this.act === 'none' && !this.guard && this.grip === 'normal' && !this.swordInYaw && this.k.state === 'stand' && this.k.mount < 0;
    this.sway += ((free ? 1 : 0) - this.sway) * (1 - DM.exp(-DT * (free ? 6 : 18)));
    a.sway = this.sway;
    a.crouch = this.crouch;
    a.swordInYaw = this.swordInYaw;
    a.sword = this.k.eq.weapon ? this.out : null;
    a.grip = this.grip;
    a.torsoYaw = this.torsoYaw;
    a.torsoPitch = this.torsoPitch;
    a.swordTwistYaw = this.swingYaw - this.torsoYaw;
    a.swordTwistPitch = this.swingPitch - this.torsoPitch;
    a.torsoRoll = 0;
    a.lunge = this.lunge;
    a.kick = this.act === 'kick' ? this.kick : 0;
    a.grabL = this.grabL;
    a.bowString = this.act === 'draw' && this.bow;
    a.bash = this.act === 'bash' ? this.bash : 0;
    a.grabAmt = this.k.severed[B.HandL] || this.k.severed[B.ForearmL] ? 0 : this.grabAmt;
  }

  /** Posição alvo da ponta (debug/IA). */
  tipTarget(out: V3): V3 { return vCopy(out, this.out.p); }
}

/** Linha do golpe em curso vista por quem defende: altura, lado de onde chega (+1 = esquerda de quem defende,
 *  -1 = direita, 0 = por cima) e se é estocada. */
export function attackLine(c: Combat): { h: 'high' | 'mid' | 'low'; side: number; thrust: boolean } {
  if (c.act === 'cut') {
    const def = CUTS[c.cut];
    // golpe pela direita dele chega pela minha esquerda (0 = vertical)
    return { h: def.height === 'high' ? 'high' : def.height === 'low' ? 'low' : 'mid', side: -def.side, thrust: false };
  }
  if (c.act === 'thrust') return { h: c.thrustH > 0.5 ? 'high' : c.thrustH < -0.5 ? 'low' : 'mid', side: -1, thrust: true };
  return { h: 'high', side: 0, thrust: false };
}

/** Postura da guarda direcional que cobre esta linha de golpe (1 esquerda, 2 alto, 3 direita). */
export function stanceFor(L: { h: 'high' | 'mid' | 'low'; side: number }): number {
  return L.h === 'high' && L.side === 0 ? 2 : L.side > 0 ? 1 : L.side < 0 ? 3 : 2;
}

const _guardTmp = newSwordPose();
const _tl = v3();
const _body = { crouch: 0, pitch: 0, yaw: 0 };
