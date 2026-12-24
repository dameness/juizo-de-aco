// IA de duelo: lê a guarda e a armadura do inimigo, mira nas frestas, finta, rola e faz parry. Só produz InputFrames.
// Percepção com atraso (o bot vê o inimigo como ele estava há `reação` segundos) e erro de mira/tempo dão a dificuldade.
import { DT } from '../constants.ts';
import { BTN, type InputFrame } from '../input.ts';
import { clamp, wrapAngle } from '../math.ts';
import { ARROW, BOLT, SPELL, GAPS, LAYERS, WEAPONS, type GapId } from '../data.ts';
import { bowMuzzle } from '../combat/arrows.ts';
import { v3 } from '../math.ts';
import { DMG } from '../combat/damage.ts';
import { executable } from '../combat/execution.ts';
import { grappleChance, type HoldMove } from '../combat/grapple.ts';
import { Rng } from '../rng.ts';
import { B, type Region } from '../skeleton.ts';
import type { ActKind, Phase } from '../combat/combat.ts';
import type { Knight } from '../knight/knight.ts';
import { DM } from '../dmath.ts';
import { ammoOf, isRanged, rangedSlot, type Equipment } from '../knight/equipment.ts';

export type Difficulty = 'escudeiro' | 'cavaleiro' | 'campeao' | 'carrasco';
/** Jeito de lutar: agressividade (0..1) e peso de cada técnica (1 = normal). */
export interface BotStyle { aggression: number; thrust: number; kick: number; feint: number; grab: number }
export interface DiffDef {
  name: string; desc: string; reaction: number; error: number;
  /** ritmo: multiplica a espera entre uma investida e outra (> 1 ataca menos; padrão 1) */
  pace?: number;
  /** gosto pelo agarrão (multiplica o valor da técnica; padrão 1) */
  grab?: number;
  /** chega andando: nunca corre para encurtar a distância (nem atrás de arco, besta ou cajado) */
  walk?: boolean;
  /** só executa quem está caído: quem está de pé atordoado leva golpe, não a adaga no visor */
  mercy?: boolean;
  /** velocidade dos golpes (< 1 = armado mais longo, dá tempo de ver e aparar; padrão 1). Quem aplica é Match.spawn, pela
   *  cfg da partida, nunca o bot: no online o servidor cria bots que os clientes não têm. */
  swing?: number;
  /** o quanto pune abertura (golpe errado, recuo, aparado): multiplica a chance de golpear na hora, e abaixo de 1 a
   *  abertura não apressa a investida, que vem só no ritmo dele (padrão 1) */
  punish?: number;
}

/** A dificuldade muda o tempo de reação (s) e o erro (0..1: mira, tempo do parry, leitura); o Escudeiro, o mais fácil,
 *  também chega andando, ataca bem menos, quase não agarra e não executa quem está de pé (era quase igual ao Cavaleiro:
 *  cruzava o pátio correndo em 2 s, agarrava, desarmava e executava; arqueiro, besteiro e feiticeiro morriam em segundos). */
export const DIFFICULTIES: Record<Difficulty, DiffDef> = {
  escudeiro: { name: 'Escudeiro', desc: 'ataca pouco e devagar: dá tempo de ver e aparar', reaction: 0.48, error: 0.72, pace: 2.2, grab: 0.12, walk: true, mercy: true, swing: 0.8, punish: 0.5 },
  cavaleiro: { name: 'Cavaleiro', desc: 'duelista honesto', reaction: 0.28, error: 0.34, pace: 1.15, grab: 0.75 },
  campeao: { name: 'Campeão', desc: 'lê a guarda e pune', reaction: 0.19, error: 0.16 },
  carrasco: { name: 'Carrasco', desc: 'quase não erra', reaction: 0.13, error: 0.06 },
};

type TechKind = 'cut' | 'thrust' | 'mord' | 'kick' | 'grab';
interface Tech {
  id: string; kind: TechKind; pitch: number;
  /** distância ideal (m) para a espada longa e tolerância */
  dist: number; tol: number;
  region: Region; gap: GapId | null;
}

/** Técnicas calibradas em Node contra um cavaleiro parado (scripts de calibração no DIARIO da F4). */
const TECHS: Tech[] = [
  { id: 'vertical', kind: 'cut', pitch: 0.72, dist: 1.4, tol: 0.16, region: 'head', gap: null },
  { id: 'alto', kind: 'cut', pitch: 0.4, dist: 1.35, tol: 0.18, region: 'torso', gap: null },
  { id: 'medio', kind: 'cut', pitch: 0.0, dist: 1.45, tol: 0.2, region: 'forearmL', gap: null },
  { id: 'baixo', kind: 'cut', pitch: -0.4, dist: 1.4, tol: 0.18, region: 'shinL', gap: null },
  { id: 'visor', kind: 'thrust', pitch: 0.35, dist: 1.6, tol: 0.1, region: 'head', gap: 'visor' },
  { id: 'rosto', kind: 'thrust', pitch: 0.35, dist: 1.6, tol: 0.12, region: 'head', gap: 'face' },
  { id: 'garganta', kind: 'thrust', pitch: 0.25, dist: 1.65, tol: 0.13, region: 'neck', gap: 'throat' },
  { id: 'peito', kind: 'thrust', pitch: 0.0, dist: 1.62, tol: 0.15, region: 'torso', gap: null },
  { id: 'virilha', kind: 'thrust', pitch: -0.3, dist: 1.66, tol: 0.06, region: 'groin', gap: 'groin' },
  { id: 'mordschlag', kind: 'mord', pitch: 0.3, dist: 1.18, tol: 0.1, region: 'head', gap: null },
  { id: 'chute', kind: 'kick', pitch: 0, dist: 1.05, tol: 0.2, region: 'torso', gap: null },
  { id: 'agarrar', kind: 'grab', pitch: 0, dist: 0.95, tol: 0.2, region: 'torso', gap: null },
];

/** O que o bot lembra de ver no inimigo em cada passo. */
interface Snap {
  act: ActKind; phase: Phase; t: number; dur: number; charge: number; swingId: number;
  guard: boolean; guardBreak: number; state: string; stun: number; stamina: number;
  x: number; z: number; id: number;
}
const newSnap = (): Snap => ({ act: 'none', phase: 'wind', t: 0, dur: 0, charge: 0, swingId: 0, guard: false, guardBreak: 0, state: 'stand', stun: 0, stamina: 100, x: 0, z: 0, id: -1 });

interface ScriptStep { tick: number; buttons: number; pitch: number; moveX: number }

const ATTACKS: ReadonlySet<ActKind> = new Set(['cut', 'thrust', 'mord']);

export class DuelBot {
  readonly k: Knight;
  diff: DiffDef;
  private readonly rng: Rng;
  /** Personalidade: agressividade, gosto por estocada, por chute e por finta. */
  readonly style: BotStyle;
  private readonly snaps: Snap[] = Array.from({ length: 64 }, newSnap);
  private tick = 0;
  private targetId = -1;
  // defesa
  private threatKey = -1;
  private defense: 'none' | 'parry' | 'block' | 'step' | 'roll' | 'ignore' = 'none';
  private pressTick = -1;
  private guardHeld = false;
  // ataque
  private plan: Tech | null = null;
  private planUntil = 0;
  /** espreita (fora do alcance, guarda) ou pressão (entra e golpeia) */
  private mode: 'watch' | 'press' = 'watch';
  private pressAt = 0;
  private commitAt = 0;
  private idleGuard = false;
  private guardDecideAt = 0;
  private aimTech: Tech | null = null;
  private aimErr = 0;
  /** distância em que o último golpe foi lançado */
  private attackDist = 1.8;
  private readonly recent: string[] = [];
  private script: ScriptStep[] = [];
  private chargeUntil = -1;
  private chargeBtn = 0;
  // movimento
  private circleDir: 1 | -1 = 1;
  private circleUntil = 0;
  private wobble = 0;
  private gripCd = 0;
  /** ticks em que o inimigo começou golpes (janela de ~3 s): golpe atrás de golpe vira leitura */
  private readonly spamTicks: number[] = [];
  /** a pé contra montado: próximo golpe a partir deste tick */
  private mountedAt = 0;
  private interactCd = 0;
  /** agarrão: quando escolher a técnica (segurando), próximo aperto de luta (preso), esquiva do agarrão visto */
  private holdAt = -1;
  private struggleAt = -1;
  private grabSeen = false;
  private grabDodge = false;
  /** distância desejada no momento (depuração) */
  wantDist = 2;
  /** arco: tensão em que solta esta flecha e o erro de mira dela (yaw, pitch) */
  private loosAt = 0.9;
  private shotErr = { yaw: 0, pitch: 0 };
  private shootCd = 0;
  lastTech = '';
  /** o alvo tem arco, besta ou cajado carregado na mão: encurta a distância correndo */
  private shooter = false;

  /** `style` fixa o jeito de lutar (campeões do torneio); sem ele, a seed sorteia. */
  constructor(k: Knight, diff: Difficulty | DiffDef, seed: number, style?: Partial<BotStyle>) {
    this.k = k;
    this.diff = typeof diff === 'string' ? DIFFICULTIES[diff] : diff;
    this.rng = new Rng((seed ^ Math.imul(k.id + 7, 0x9e3779b1)) >>> 0);
    const r = this.rng;
    this.style = { aggression: r.range(0.35, 0.85), thrust: r.range(0.8, 1.25), kick: r.range(0.6, 1.4), feint: r.range(0.5, 1.5), grab: r.range(0.5, 1.5) };
    if (style) Object.assign(this.style, style);
    this.circleDir = r.chance(0.5) ? 1 : -1;
    this.schedulePress();
  }

  setDifficulty(d: Difficulty) { this.diff = DIFFICULTIES[d]; }

  private get delayTicks() { return clamp(Math.round(this.diff.reaction / DT), 1, this.snaps.length - 2); }

  private record(t: Knight) {
    const s = this.snaps[this.tick % this.snaps.length];
    const c = t.combat;
    s.act = c.act; s.phase = c.phase; s.t = c.t; s.dur = c.dur; s.charge = c.charge; s.swingId = c.swingId;
    s.guard = c.guard; s.guardBreak = c.guardBreak; s.state = t.state; s.stun = t.stun; s.stamina = t.stamina;
    s.x = t.pos.x; s.z = t.pos.z; s.id = t.id;
  }

  /** O inimigo como o bot o percebe agora (atrasado pela reação). */
  private seen(): Snap {
    const d = Math.min(this.delayTicks, this.tick);
    return this.snaps[(this.tick - d) % this.snaps.length];
  }

  /** Alcance relativo à espada longa (as técnicas foram calibradas com ela). */
  private reachScale(): number {
    const w = this.k.eq.weapon;
    const bl = w ? WEAPONS[w.type].bladeLength : 0;
    return clamp((0.75 + bl) / (0.75 + 0.98), 0.55, 1.25);
  }

  /** prévia da classe no menu: nunca troca de arma (a besta/arco/cajado da classe fica na mão) */
  keepWeapon = false;

  think(target: Knight | null, out: InputFrame): InputFrame {
    const k = this.k;
    out.moveX = 0; out.moveZ = 0; out.buttons = 0; out.slot = -1;
    this.tick++;
    if (!target || k.dead) { out.lockTarget = -1; return out; }
    if (target.id !== this.targetId) { this.targetId = target.id; for (const s of this.snaps) Object.assign(s, newSnap()); this.threatKey = -1; this.plan = null; }
    this.record(target);
    this.shooter = !target.dead && target.combat.ranged && ammoOf(target.eq, target.eq.weapon) > 0;
    const dx = target.pos.x - k.pos.x, dz = target.pos.z - k.pos.z;
    const dist = DM.hypot(dx, dz);
    const yawTo = DM.atan2(dx, dz);
    out.yaw = yawTo;
    out.lockTarget = target.dead ? -1 : target.id;
    out.pitch = 0;
    this.gripCd = Math.max(0, this.gripCd - DT);
    this.interactCd = Math.max(0, this.interactCd - DT);
    if (target.dead) { this.move(out, dist, 2.6, yawTo); return out; }
    if (k.state !== 'stand') {
      // caído, rolando ou levantando: prepara a guarda
      if (k.state === 'getup') out.buttons |= BTN.GUARD;
      this.plan = null; this.script.length = 0;
      return out;
    }
    const c = k.combat;
    const s = this.seen();
    const scale = this.reachScale();

    // execução: inimigo no chão ou atordoado ao alcance (o Escudeiro só executa quem caiu)
    if (executable(target) && (k.eq.weapon || k.eq.dagger) && !(this.diff.mercy && target.state === 'stand')) {
      this.script.length = 0;
      if (dist > 1.35) this.move(out, dist, 1.0, yawTo, 0);
      else if ((c.act === 'none' || (c.act === 'hold' && c.holdId < 0)) && this.interactCd <= 0) { out.buttons |= BTN.INTERACT; this.interactCd = 0.4; }
      return out;
    }
    if (c.act === 'exec') return out;

    // ---------------- agarrão
    if (c.act === 'held') {
      // luta para se soltar: os bons apertam rápido e sem parar, os fracos demoram e cansam
      out.lockTarget = target.id;
      if (this.struggleAt < 0) this.struggleAt = this.tick + this.delayTicks + Math.round(this.rng.range(0, 0.15) / DT);
      if (this.tick >= this.struggleAt && k.stamina > 8) {
        out.buttons |= this.rng.chance(0.5) ? BTN.ATTACK : BTN.GUARD;
        this.struggleAt = this.tick + Math.round((0.11 + this.diff.error * 0.3 + this.rng.range(0, 0.08)) / DT);
      }
      return out;
    }
    this.struggleAt = -1;
    if (c.act === 'hold') {
      this.script.length = 0;
      if (c.phase === 'wind' && c.grapMove === null) {
        if (this.holdAt < 0) this.holdAt = this.tick + Math.round((this.diff.reaction * 0.7 + this.rng.range(0.05, 0.3)) / DT);
        if (this.tick >= this.holdAt) { out.buttons |= this.holdMove(target); this.holdAt = -1; }
      }
      return out;
    }
    this.holdAt = -1;
    if (c.act === 'grab') return out;
    if (this.archery(target, out, dist, yawTo)) return out;
    // vê o agarrão vindo: recua (golpe também serve, mas recuar é o seguro)
    if (s.act === 'grab' && s.phase === 'wind' && dist < 1.6) {
      if (!this.grabSeen) { this.grabSeen = true; this.grabDodge = c.act === 'none' && this.rng.chance((1 - this.diff.error) * 0.8); }
      if (this.grabDodge) { this.move(out, dist, 2.2, yawTo, 0); out.moveZ = -1; return out; }
    } else this.grabSeen = false;

    // roteiro em curso (finta, golpe carregado)
    if (this.runScript(out)) {
      if (!(ATTACKS.has(c.act) && c.phase !== 'recover')) this.move(out, dist, this.wantDist, yawTo);
      else if (c.act === 'thrust' && this.aimTech) { out.lockTarget = -1; out.yaw = this.aimYaw(target, this.aimTech); }
      return out;
    }
    if (this.chargeUntil > this.tick && c.act !== 'none' && c.phase === 'wind') {
      out.buttons |= this.chargeBtn;
      return out;
    }

    // bandagem em curso: fica longe e deixa terminar
    if (c.act === 'bandage') { this.move(out, dist, 99, yawTo, 0.2); return out; }

    // ---------------- defesa
    const theirReach = this.theirReach(target);
    const threat = ATTACKS.has(s.act) && s.phase !== 'recover' && dist < theirReach + 0.55;
    const kickThreat = s.act === 'kick' && dist < 1.7;
    if (threat || kickThreat) {
      const key = s.id * 100000 + s.swingId * 10 + (s.act === 'cut' ? 1 : s.act === 'thrust' ? 2 : s.act === 'mord' ? 3 : 4);
      if (key !== this.threatKey) {
        this.threatKey = key;
        // ritmo: quando o outro começou cada golpe (janela de ~3 s)
        if (!kickThreat) { this.spamTicks.push(this.tick); while (this.spamTicks.length && this.tick - this.spamTicks[0] > 180) this.spamTicks.shift(); }
        this.chooseDefense(s, dist, theirReach, kickThreat, c.act !== 'none');
      }
      if (this.defend(out, s, dist, theirReach, yawTo)) return out;
    } else if (this.defense !== 'none') {
      this.defense = 'none'; this.pressTick = -1;
    }

    // ---------------- a pé contra quem está montado
    // as técnicas (calibradas a 1,2–1,8 m de quem está a pé) nunca cabiam com o cavalo no meio: o bot rodeava um cavalo
    // andando devagar sem golpear nunca. Chega colado ao flanco e golpeia alto (cavaleiro ou cavalo, o que vier na frente).
    if (target.mount >= 0 && k.mount < 0 && !c.ranged) {
      out.pitch = 0.35;
      const w = k.eq.weapon;
      const myReach = w ? 0.75 + WEAPONS[w.type].bladeLength * 0.95 : 1.1;
      if (c.act === 'none' && dist < myReach + 0.8 && k.stamina > 14 && this.tick >= this.mountedAt) {
        out.buttons |= BTN.ATTACK;
        this.mountedAt = this.tick + Math.round(this.rng.range(0.45, 1.1) * (0.7 + this.diff.error) * (this.diff.pace ?? 1) / DT);
      }
      this.move(out, dist, 1.2, yawTo, 0.1);
      return out;
    }

    // ---------------- ataque
    // contra-ataque logo depois do parry
    if (c.riposte > 0 && c.act === 'none') {
      const t = this.pickTech(target, s, dist, scale, true);
      if (t && Math.abs(dist - t.dist * scale) < t.tol * 2.5 + 0.2) { this.strike(out, t, false); this.move(out, dist, t.dist * scale, yawTo, 0); return out; }
    }
    // emenda (combo) na recuperação do golpe
    const comboOk = c.act !== 'none' && c.phase === 'recover' && c.t > c.dur * 0.3 && (c.act === 'cut' || c.act === 'thrust');
    const pace = this.diff.pace ?? 1;
    if (comboOk && this.rng.chance(0.06 * this.style.aggression / pace) && k.stamina > 30 && dist < 1.7 * scale) {
      const t = this.pickTech(target, s, dist, scale, false);
      if (t && t.kind === 'cut' && Math.abs(dist - t.dist * scale) < t.tol + 0.15) this.strike(out, t, false);
    }
    const ready = c.act === 'none';
    const lowStamina = k.stamina < 26;
    // sangrando forte: recua e enfaixa quando tiver espaço
    const wantsBandage = k.bleed > 1.2 && k.eq.bandages > 0 && k.hp > 12;
    // de frente para um arco (besta, cajado) carregado, recuar só dá mais tiros: enfaixa depois, agora vai para cima
    if (wantsBandage && ready && !this.shooter) {
      const safe = dist > theirReach + 1.0 && !ATTACKS.has(s.act);
      if (safe) { out.buttons |= BTN.BANDAGE; this.plan = null; this.mode = 'watch'; return out; }
      this.move(out, dist, theirReach + 2.2, yawTo, 0.7);
      return out;
    }
    const oppBusy = ATTACKS.has(s.act) && s.phase !== 'recover';
    const opening = this.opening(s), punish = this.diff.punish ?? 1;
    // pune na hora: inimigo aberto e alguma técnica já ao alcance
    if (ready && opening >= 0.85 && !lowStamina && this.rng.chance((0.3 - this.diff.error * 0.15) * punish / pace)) {
      const t = this.pickTech(target, s, dist, scale, false);
      if (t && t.kind !== 'mord' && Math.abs(dist - t.dist * scale) < t.tol + 0.12) {
        this.strike(out, t, this.chargeWanted(s));
        this.afterAttack();
        this.move(out, dist, t.dist * scale, yawTo, 0);
        return out;
      }
    }
    // espreita -> pressão: o bot decide entrar quando vê abertura ou quando perde a paciência
    if (this.mode === 'watch' && ready && !lowStamina && !oppBusy && ((opening >= 0.7 && punish >= 1) || this.tick >= this.pressAt)) {
      this.plan = this.pickTech(target, s, dist, scale, false);
      this.aimErr = this.rng.gauss() * this.diff.error * 0.12;
      if (this.plan) { this.mode = 'press'; this.planUntil = this.tick + Math.round(this.rng.range(1.0, 2.0) / DT); this.commitAt = this.tick + Math.round(this.rng.range(0.05, 0.45) / DT); }
    }
    if (this.mode === 'press' && (this.tick > this.planUntil || lowStamina || !this.plan)) { this.mode = 'watch'; this.plan = null; this.schedulePress(); }
    let want = (theirReach + 0.3) + (lowStamina ? 1.1 : 0) + this.wobbleOff();
    // durante o próprio golpe: segura a distância do golpe (entra um pouco no armado) e acompanha o alvo com a ponta
    if (ATTACKS.has(c.act) && c.phase !== 'recover') {
      want = this.attackDist;
      if (c.act === 'thrust' && this.aimTech) { out.lockTarget = -1; out.yaw = this.aimYaw(target, this.aimTech); }
    }
    else if (c.act === 'kick') want = 0.9;
    if (this.mode === 'press' && this.plan && ready) {
      const p = this.plan;
      want = p.dist * scale;
      // empunhadura para a técnica
      const needGrip = p.kind === 'mord' ? 'mordschlag' : 'normal';
      if (c.grip !== needGrip) {
        if (this.gripCd <= 0) { out.buttons |= BTN.GRIP; this.gripCd = 0.12; }
      } else if (!oppBusy || this.rng.chance(0.04 * (1 - this.diff.error))) {
        const err = Math.abs(dist - want);
        // mira: perto da distância, encara o ponto previsto do alvo (cabeça, pescoço, virilha) em vez do centro
        let aimYaw = yawTo;
        if (err < p.tol + 0.3 && p.kind === 'thrust') { aimYaw = this.aimYaw(target, p); out.lockTarget = -1; out.yaw = aimYaw; }
        const aim = Math.abs(wrapAngle(aimYaw - k.yaw));
        if (err < p.tol && aim < (p.kind === 'thrust' ? 0.06 + this.diff.error * 0.08 : 0.2) && k.stamina > 12 && this.tick >= this.commitAt && this.rng.chance(0.4)) {
          const feint = p.kind !== 'kick' && p.kind !== 'grab' && s.guard && this.rng.chance(0.2 * this.style.feint * (1 - this.diff.error * 0.5));
          if (feint) this.feint(out, p);
          else this.strike(out, p, this.chargeWanted(s));
          this.afterAttack();
        }
      }
    } else if (c.act === 'none' && c.grip !== 'normal' && this.gripCd <= 0 && (!this.plan || this.plan.kind !== 'mord')) {
      out.buttons |= BTN.GRIP; this.gripCd = 0.12;
    }
    this.wantDist = want;
    this.move(out, dist, want, yawTo);
    // golpeando: pés plantados (andar gira o tronco e tira a ponta da linha)
    if (ATTACKS.has(c.act) && c.phase !== 'recover' && !(out.buttons & (BTN.ATTACK | BTN.THRUST))) { out.moveX = 0; out.moveZ = 0; }
    // guarda enquanto espera, se o inimigo estiver perto: decisão que dura um tempo (não pisca)
    if (this.tick >= this.guardDecideAt) {
      const near = dist < theirReach + 0.3;
      this.idleGuard = near && this.rng.chance(0.45 + (1 - this.diff.error) * 0.35);
      this.guardDecideAt = this.tick + Math.round(this.rng.range(0.4, 1.4) / DT);
    }
    if (this.idleGuard && this.mode === 'watch' && c.act === 'none' && !(out.buttons & ~(BTN.SPRINT | BTN.GUARD)) && dist < theirReach + 0.5) out.buttons |= BTN.GUARD;
    // golpe atrás de golpe (3+ em ~3 s; quem só aperta R): entra de guarda erguida e só larga para golpear. Antes o bot
    // ia para o ataque de guarda baixa e levava a ponta no braço a cada passo (apertar R sem parar vencia o Campeão)
    while (this.spamTicks.length && this.tick - this.spamTicks[0] > 180) this.spamTicks.shift();
    if (this.spamTicks.length >= 3 && c.act === 'none' && !(out.buttons & ~(BTN.SPRINT | BTN.GUARD | BTN.JOG)) && dist < theirReach + 0.6
      && s.phase !== 'recover' && this.diff.error < 0.5) out.buttons |= BTN.GUARD;
    return out;
  }

  // ------------------------------------------------------------------ arco
  /**
   * Arqueiro: mantém distância e atira (mira com antecipação do movimento e compensação da queda, mais o erro da
   * dificuldade); perto demais troca para a adaga e volta ao arco quando abre espaço. true = o quadro já está decidido.
   */
  private archery(target: Knight, out: InputFrame, dist: number, yawTo: number): boolean {
    const k = this.k, c = k.combat, e = k.eq;
    // sem a mão direita não troca de arma (a troca falharia e o bot ficaria parado pedindo)
    const swap = !k.severed[B.HandR] && !this.keepWeapon;
    // arco ou besta (com munição; a besta armada conta)
    this.shootCd = Math.max(0, this.shootCd - DT);
    // cajado: perto, repulsão; sem essência ou perto sem ela, vira bordão (o corpo a corpo comum)
    if (c.staff) {
      if (dist < 3.4 && c.act === 'none' && e.essence >= SPELL.wave.cost && this.shootCd <= 0 && !target.dead) {
        out.yaw = yawTo; out.lockTarget = target.id;
        out.buttons |= BTN.THRUST;
        this.shootCd = this.rng.range(1.2, 2.6) * (0.6 + this.diff.error);
        return true;
      }
      if (c.act === 'wave') { out.yaw = yawTo; return true; }
      if (c.act !== 'draw' && (dist < 3.6 || e.essence < SPELL.ember.cost)) {
        // com uma arma de verdade no outro slot, larga o bordão por ela
        const ms = swap ? meleeSlot(e, false) : -1;
        if (ms >= 0 && c.act === 'none') { out.slot = ms; return true; }
        return false;
      }
    }
    const bowSlot = c.ranged && ammoOf(e, e.weapon) > 0 ? e.active : rangedSlot(e);
    if (bowSlot < 0) {
      // arco/besta sem munição: a melhor arma de corpo a corpo (espada do outro slot, senão a adaga)
      if (c.ranged && !c.staff && c.act === 'none' && swap) { const ms = meleeSlot(e, true); if (ms >= 0) { out.slot = ms; return true; } }
      return false;
    }
    const holding = c.ranged;
    const xbow = c.xbow, staff = c.staff;
    const close = dist < 3.6;
    const ammo = ammoOf(e, e.weapon);
    if (holding && !staff && (close || ammo <= 0) && c.act === 'none') {
      // perto (ou sem munição): a espada do outro slot, senão a adaga
      const ms = swap ? meleeSlot(e, true) : -1;
      if (ms >= 0) out.slot = ms;
      return ms >= 0;
    }
    if (!holding) {
      const pick = rangedPick(e);
      if (dist > 6.5 && c.act === 'none' && pick >= 0 && e.active !== pick && swap) { out.slot = pick; this.move(out, dist, dist + 1, yawTo, 0.2); return true; }
      return false;
    }
    const R = k.host.world.radius;
    const want = clamp(R * 0.85, 6, 14);
    out.lockTarget = -1;
    // besta: recarregando, recua devagar; descarregada e com espaço, recarrega
    if (c.act === 'reload') { this.move(out, dist, want + 2, yawTo, 0); return true; }
    if (xbow && !c.loaded) {
      if (c.act === 'none' && dist > 5) out.buttons |= BTN.ATTACK;
      this.move(out, dist, want + 2, yawTo, 0.1);
      return true;
    }
    // tensionando (ou erguendo a besta): mira e solta na tensão sorteada
    if (c.act === 'draw' && c.phase === 'wind') {
      const v = staff ? SPELL.ember.speed : xbow ? BOLT.speed : ARROW.speedMin + (ARROW.speedMax - ARROW.speedMin) * Math.max(c.draw, 0.5);
      const m = bowMuzzle(k, yawTo, _m);
      const ch = target.body.pos[B.Chest];
      // antecipa: onde o alvo estará quando a flecha chegar
      const tf = dist / v;
      const lead = 1 - this.diff.error * 0.6;
      const tx = ch.x + target.vel.x * tf * lead, tz = ch.z + target.vel.z * tf * lead;
      const hx = DM.hypot(tx - m.x, tz - m.z), hy = ch.y - 0.08 - m.y;
      out.yaw = DM.atan2(tx - k.pos.x, tz - k.pos.z) + this.shotErr.yaw;
      // a brasa vai reta (sem queda)
      out.pitch = (staff ? DM.atan2(hy, hx) : ballistic(v, hx, hy)) + this.shotErr.pitch;
      // a besta: firma a mira um instante depois de erguida e dispara; o cajado solta assim que a brasa está pronta
      const keep = staff ? c.draw < 1 : xbow ? c.draw < 1 || c.drawHold < this.loosAt * 0.3 : c.draw < this.loosAt || c.draw < ARROW.minDraw;
      if (keep) out.buttons |= BTN.ATTACK;
      else this.shootCd = this.rng.range(0.4, 1.4) * (0.6 + this.diff.error);
      // passo curto de lado enquanto mira
      this.move(out, dist, want, yawTo, 0.15);
      return true;
    }
    this.move(out, dist, want, yawTo, 0.55);
    // linha livre até o alvo (parede, morro): só então começa a puxar
    const m = bowMuzzle(k, yawTo, _m);
    const ch = target.body.pos[B.Chest];
    _d.x = ch.x - m.x; _d.y = ch.y - m.y; _d.z = ch.z - m.z;
    const clear = k.host.phys.rayStatic(m, _d) < 0;
    if (c.act === 'none' && this.shootCd <= 0 && k.stamina > 18 && dist < (xbow ? 40 : staff ? 32 : 34) && clear) {
      out.buttons |= BTN.ATTACK;
      this.loosAt = clamp(this.rng.range(0.75, 1.05), 0.6, 1);
      const er = this.diff.error;
      this.shotErr.yaw = this.rng.gauss() * er * 0.035;
      this.shotErr.pitch = this.rng.gauss() * er * 0.03;
    }
    return true;
  }

  // ------------------------------------------------------------------ defesa
  private theirReach(t: Knight): number {
    const w = t.eq.weapon;
    return w ? 0.75 + WEAPONS[w.type].bladeLength * 0.95 : 1.1;
  }

  private chooseDefense(s: Snap, dist: number, reach: number, kick: boolean, busy: boolean) {
    const r = this.rng, e = this.diff.error, k = this.k;
    this.pressTick = -1;
    if (r.chance(e * 0.3)) { this.defense = 'ignore'; return; }
    if (kick) { this.defense = k.stamina > 30 && r.chance(0.5) ? 'step' : 'ignore'; return; }
    if (busy) {
      const c = k.combat;
      const canCancel = c.phase === 'wind' && c.act !== 'kick' && c.act !== 'exec';
      if (!canCancel || !r.chance((1 - e) * 0.65)) { this.defense = 'ignore'; return; }
    }
    const early = s.phase === 'wind' && s.t < s.dur * 0.6;
    const charged = s.charge > 0.12;
    const wty = this.k.host.knights[s.id]?.eq.weapon?.type ?? '';
    const heavy = wty === 'montante' || wty === 'axe';
    const roll = (charged || heavy ? 0.28 : 0.1) * (k.stamina > 40 ? 1 : 0);
    const step = early && dist > reach - 0.45 ? 0.3 : 0;
    const parry = (1 - e) * 0.62;
    const x = r.next();
    if (x < roll) this.defense = 'roll';
    else if (x < roll + step) this.defense = 'step';
    // estocada encadeada (sem armado) chega antes da conta do aparo: o bot soltava a guarda para apertar no tempo e
    // levava a ponta no braço parado. Contra estocada que já está saindo, segura a guarda (bloqueio).
    else if (s.act === 'thrust' && s.phase !== 'wind') this.defense = 'block';
    else if (r.chance(parry)) {
      this.defense = 'parry';
      // quando o golpe chega (tempo real): impacto ≈ fim do armado + parte do golpe
      const strikeDur = s.act === 'cut' ? s.dur * (0.36 / 0.34) : s.act === 'thrust' ? s.dur * (0.17 / 0.28) : s.dur * (0.3 / 0.4);
      // fração do golpe até a lâmina chegar (a mesma de Combat.impactEta)
      const frac = s.act === 'thrust' ? 0.8 : s.act === 'mord' ? 0.55 : 0.62;
      let toImpact: number;
      if (s.phase === 'wind') toImpact = Math.max(0, s.dur - s.t) + strikeDur * frac + (s.charge > 0 ? 0.2 : 0);
      else toImpact = Math.max(0, s.dur * frac - s.t);
      const delay = this.delayTicks;
      const impactTick = this.tick - delay + Math.round(toImpact / DT);
      // aperta perto do contato: os bons buscam o aparo perfeito (< DMG.parry.perfect), os fracos apertam cedo ou tarde
      const jitter = r.gauss() * e * 0.12;
      this.pressTick = impactTick - Math.round((0.065 + e * 0.12 + jitter) / DT);
    } else this.defense = 'block';
  }

  /** Devolve true se a defesa decidiu o quadro. */
  private defend(out: InputFrame, s: Snap, dist: number, reach: number, yawTo: number): boolean {
    const k = this.k, c = k.combat;
    switch (this.defense) {
      case 'ignore':
        return false;
      case 'step':
        this.move(out, dist, reach + 0.6, yawTo, 0);
        out.moveZ = -1;
        return true;
      case 'roll': {
        if (c.act === 'none' && k.stamina > 20) {
          out.buttons |= BTN.ROLL;
          out.moveZ = -0.6; out.moveX = this.circleDir;
          this.defense = 'block';
        }
        return true;
      }
      case 'parry': {
        this.move(out, dist, this.wantDist, yawTo);
        if (this.tick < this.pressTick) {
          // solta a guarda para poder apertar no tempo
          return true;
        }
        if (c.act !== 'none' && c.phase === 'wind' && c.act !== 'exec') out.buttons |= BTN.GUARD; // finta defensiva
        out.buttons |= BTN.GUARD;
        return true;
      }
      case 'block':
        this.move(out, dist, this.wantDist, yawTo);
        if (c.act === 'none' || (c.phase === 'wind' && c.act !== 'exec')) out.buttons |= BTN.GUARD;
        return true;
    }
    return false;
  }

  // ------------------------------------------------------------------ ataque
  /** Dano esperado através das camadas da região (com a fresta, se a técnica mira nela). */
  private through(t: Knight, region: Region, kind: 'cut' | 'thrust' | 'blunt', gap: GapId | null): { rem: number; plate: boolean; hasGap: boolean } {
    const layers = t.eq.layersAt(region);
    let rem = 1, plate = false, hasGap = false, first = true;
    for (const L of layers) {
      if (L.item && gap && L.gaps.includes(gap) && (kind === 'thrust' || !GAPS[gap].point)) { hasGap = true; continue; }
      const absorb = (LAYERS[L.layer] as unknown as Record<string, number>)[kind] ?? 0;
      const cov = L.item ? L.coverage : 1;
      rem *= 1 - absorb * cov;
      if (first && L.item) { plate = L.layer === 'plate'; first = false; }
    }
    return { rem, plate, hasGap };
  }

  private pickTech(t: Knight, s: Snap, dist: number, scale: number, riposte: boolean): Tech | null {
    const k = this.k;
    const w = k.eq.weapon;
    if (!w) return null;
    const wt = WEAPONS[w.type];
    const e = this.diff.error;
    // abertura: o quanto o inimigo pode se defender agora (como o bot o vê)
    let open = this.opening(s);
    if (riposte) open = Math.max(open, 0.85);
    let best: Tech | null = null, bv = -1;
    for (const tech of TECHS) {
      if (w.type === 'dagger' && tech.kind !== 'thrust' && tech.kind !== 'kick' && tech.kind !== 'grab') continue;
      if (tech.kind === 'grab' && (riposte || k.severed[B.HandL])) continue;
      // mordschlag é só de espada: com maça, machado, lança ou cajado o F não troca a pegada e o bot ficava apertando F
      // sem golpear até o plano vencer
      if (tech.kind === 'mord' && (w.type === 'dagger' || wt.head || riposte)) continue;
      if (tech.gap && !t.eq.layersAt(tech.region).some((L) => L.gaps.includes(tech.gap!))) continue;
      let v: number;
      if (tech.kind === 'kick') {
        v = s.guard && dist < 2.2 ? 26 * this.style.kick : 5;
        if (k.stamina < 40) v *= 0.4;
      } else if (tech.kind === 'grab') {
        // contra quem se fecha na guarda, ou quem ficou aberto perto; pesado agarra melhor
        v = (s.guard ? 22 : 6 + open * 14) * this.style.grab * (this.diff.grab ?? 1) * (1 + (k.weight - t.weight) * 0.5);
        if (k.stamina < 35 || t.combat.holdId >= 0) v *= 0.3;
      } else {
        // maça (e cajado, arco, besta): o golpe do clique é pancada, não corte (antes valia zero e a maça só cutucava)
        const blow = tech.kind === 'cut' && (wt.head === 'mace' || wt.head === 'staff' || wt.head === 'bow' || wt.head === 'crossbow');
        const kind = tech.kind === 'mord' || blow ? 'blunt' : tech.kind;
        const base = blow ? 24 * wt.blunt * 1.45 : kind === 'cut' ? 30 * wt.cut * 1.45 : kind === 'thrust' ? 40 * wt.thrust * 1.35 : 24 * wt.blunt * DMG.mordschlag.mul * 1.5;
        const th = this.through(t, tech.region, kind, tech.gap);
        const regionMul = (DMG.regions as Record<string, number>)[tech.region] ?? 1;
        v = base * th.rem * regionMul;
        // frestas pequenas: a mira erra com o erro do bot
        if (tech.gap) v *= th.hasGap ? 1.2 - e * 0.9 : 0.3;
        // corte na placa resvala e dá recuo: ruim
        if (kind === 'cut' && th.plate) v *= 0.35;
        if (kind === 'blunt') v += t.eq.helmetClosed() ? 16 : 10; // atordoa
        if (kind === 'thrust') v *= this.style.thrust;
        // técnica lenta (mordschlag precisa trocar a empunhadura)
        if (tech.kind === 'mord' && k.combat.grip !== 'mordschlag') v *= 0.65;
        v *= tech.kind === 'mord' ? 0.85 : 1;
      }
      // abertura do inimigo (o chute ignora a guarda)
      v *= tech.kind === 'kick' || tech.kind === 'grab' ? 1 : open;
      // distância: preferir o que já está ao alcance
      v *= 1 / (1 + Math.abs(dist - tech.dist * scale) * 0.8);
      // variedade (não repete a mesma coisa)
      const rep = this.recent.filter((r) => r === tech.id).length;
      v *= 1 - rep * 0.22;
      // ruído de decisão
      v *= 1 + this.rng.gauss() * (0.15 + e * 0.45);
      if (v > bv) { bv = v; best = tech; }
    }
    return best;
  }

  /** Yaw que alinha a estocada com a parte visada, com antecipação do movimento do alvo e erro de mira. */
  private aimYaw(t: Knight, tech: Tech): number {
    const k = this.k;
    const bone = tech.region === 'head' ? B.Head : tech.region === 'neck' ? B.Neck : tech.region === 'groin' ? B.Pelvis : B.Chest;
    const p = t.body.pos[bone];
    const lead = 0.3 * (1 - this.diff.error * 0.6);
    const x = p.x + t.vel.x * lead - k.pos.x, z = p.z + t.vel.z * lead - k.pos.z;
    return DM.atan2(x, z) + this.aimErr;
  }

  /** Quanto o inimigo (como o bot o vê) está aberto: 0 = guarda firme, 1 = indefeso. */
  private opening(s: Snap): number {
    if (s.state !== 'stand') return 1;
    if (s.stun > 0 || s.guardBreak > 0 || s.act === 'parried' || s.act === 'recoil') return 1;
    if (ATTACKS.has(s.act) && s.phase === 'recover') return 0.9;
    if (s.act === 'kick') return 0.85;
    if (s.act === 'grab') return s.phase === 'recover' ? 1 : 0.85;
    if (s.stamina < 15) return 0.75;
    if (s.guard) return 0.2;
    return 0.45;
  }

  /** Segurando: escolhe a técnica pela chance e pelo que ela rende (derrubar e o pomo abrem a execução). */
  private holdMove(t: Knight): number {
    const k = this.k, e = this.diff.error;
    const opts: [HoldMove, number, number][] = [
      ['throw', BTN.ATTACK, 1.0], ['pommel', BTN.THRUST, k.eq.weapon || k.eq.dagger ? 0.95 : 0.5],
      ['disarm', BTN.GUARD, t.eq.weapon && t.eq.weapon.type !== 'dagger' ? 0.8 : 0.1], ['shove', BTN.KICK, 0.35],
    ];
    let best = BTN.ATTACK, bv = -1;
    for (const [m, btn, val] of opts) {
      const v = grappleChance(k, t, m) * val * (1 + this.rng.gauss() * (0.15 + e * 0.5));
      if (v > bv) { bv = v; best = btn; }
    }
    return best;
  }

  private afterAttack() {
    this.plan = null;
    this.mode = 'watch';
    this.schedulePress();
  }

  private schedulePress() {
    const a = this.style.aggression;
    this.pressAt = this.tick + Math.round(this.rng.range(0.9, 3.4) * (1.4 - a) * (this.diff.pace ?? 1) / DT);
  }

  /** Lança: o clique estoca e o R varre; os golpes do bot pedem estocada/corte, então os botões trocam. */
  private spearBtn(btn: number): number {
    const w = this.k.eq.weapon;
    if (!w || WEAPONS[w.type].head !== 'spear') return btn;
    return btn === BTN.THRUST ? BTN.ATTACK : btn === BTN.ATTACK ? BTN.THRUST : btn;
  }

  private chargeWanted(s: Snap): boolean {
    return s.state !== 'stand' || s.stun > 0.4 || s.guardBreak > 0.3;
  }

  private strike(out: InputFrame, t: Tech, charge: boolean) {
    const e = this.diff.error;
    const pitch = t.pitch + this.rng.gauss() * e * (t.gap ? 0.26 : 0.3);
    const side = this.rng.chance(0.5) ? 1 : -1;
    let btn = 0;
    switch (t.kind) {
      case 'cut': btn = BTN.ATTACK; out.moveX = side; break;
      case 'thrust': btn = BTN.THRUST; break;
      case 'mord': btn = BTN.ATTACK; break;
      case 'kick': btn = BTN.KICK; break;
      case 'grab': btn = BTN.GRAB; break;
    }
    btn = this.spearBtn(btn);
    out.buttons = (out.buttons & ~BTN.GUARD) | btn;
    out.pitch = pitch;
    this.attackDist = t.dist * this.reachScale();
    this.aimTech = t;
    if (charge && t.kind !== 'kick' && t.kind !== 'grab') { this.chargeUntil = this.tick + Math.round(this.rng.range(0.15, 0.5) / DT); this.chargeBtn = btn; }
    else this.chargeUntil = -1;
    // o roteiro mantém a altura do golpe durante o armado
    this.script.push({ tick: this.tick + 1, buttons: charge ? btn : 0, pitch, moveX: 0 });
    this.recent.push(t.id);
    if (this.recent.length > 3) this.recent.shift();
    this.lastTech = t.id;
  }

  /** Finta: arma um corte, cancela com a guarda e emenda outro golpe. */
  private feint(out: InputFrame, real: Tech) {
    const e = this.diff.error;
    const fakePitch = real.pitch > 0.2 ? -0.35 : 0.45;
    out.buttons = BTN.ATTACK;
    out.pitch = fakePitch;
    out.moveX = this.rng.sign();
    const t0 = this.tick;
    const cancel = t0 + Math.round(this.rng.range(0.1, 0.16) / DT);
    for (let i = t0 + 1; i < cancel; i++) this.script.push({ tick: i, buttons: 0, pitch: fakePitch, moveX: 0 });
    this.script.push({ tick: cancel, buttons: BTN.GUARD, pitch: fakePitch, moveX: 0 });
    const pitch = real.pitch + this.rng.gauss() * e * 0.12;
    const btn = this.spearBtn(real.kind === 'thrust' ? BTN.THRUST : BTN.ATTACK);
    this.script.push({ tick: cancel + 1, buttons: 0, pitch, moveX: 0 });
    this.script.push({ tick: cancel + 2, buttons: btn, pitch, moveX: real.kind === 'cut' ? -out.moveX : 0 });
    this.script.push({ tick: cancel + 3, buttons: 0, pitch, moveX: 0 });
    this.recent.push(real.id);
    if (this.recent.length > 3) this.recent.shift();
    this.lastTech = 'finta+' + real.id;
    this.attackDist = real.dist * this.reachScale();
    this.aimTech = real;
  }

  private runScript(out: InputFrame): boolean {
    if (!this.script.length) return false;
    while (this.script.length && this.script[0].tick < this.tick) this.script.shift();
    const st = this.script[0];
    if (!st || st.tick !== this.tick) return this.script.length > 0 && this.script[0].tick - this.tick < 30 && this.k.combat.act !== 'none';
    this.script.shift();
    out.buttons = st.buttons;
    out.pitch = st.pitch;
    if (st.moveX) out.moveX = st.moveX;
    return true;
  }

  // ------------------------------------------------------------------ movimento
  private wobbleOff(): number {
    this.wobble += DT * (0.6 + this.style.aggression * 0.5);
    return DM.sin(this.wobble * 2.1) * 0.18 + DM.sin(this.wobble * 0.73) * 0.12;
  }

  /** Vai para a distância pedida, rodeando o inimigo; puxa para o centro perto das paredes. */
  private move(out: InputFrame, dist: number, want: number, yawTo: number, circle = 0.42) {
    const k = this.k;
    if (this.tick >= this.circleUntil) {
      this.circleUntil = this.tick + Math.round(this.rng.range(1.2, 3.5) / DT);
      if (this.rng.chance(0.55)) this.circleDir = this.circleDir === 1 ? -1 : 1;
    }
    const err = dist - want;
    let mz = Math.abs(err) < 0.06 ? 0 : clamp(err * 3, -1, 1);
    let mx = Math.abs(err) < 0.35 ? circle * this.circleDir : circle * 0.4 * this.circleDir;
    // limites da arena: vetor para o centro no referencial do olhar
    const R = k.host.world.radius;
    const r = DM.hypot(k.pos.x, k.pos.z);
    if (r > R * 0.7) {
      const pull = clamp((r - R * 0.7) / (R * 0.2), 0, 1);
      const wx = -k.pos.x / r, wz = -k.pos.z / r;
      const cy = DM.cos(yawTo), sy = DM.sin(yawTo);
      mz += (wx * sy + wz * cy) * pull;
      mx += (-wx * cy + wz * sy) * pull;
    }
    out.moveZ = clamp(mz, -1, 1);
    out.moveX = out.moveX || clamp(mx, -1, 1);
    if ((dist > 7 || (this.shooter && dist > 2.6 && !this.k.combat.ranged)) && err > 0 && !this.diff.walk) out.buttons |= BTN.SPRINT;
  }
}

const _m = v3(), _d = v3();
/** Melhor arma de corpo a corpo à mão: a espada (machado, maça, lança...) de maior nível num slot, senão a adaga
 *  (se `dagger`); -1 = nenhuma. Arco, besta e cajado não contam. */
export function meleeSlot(e: Equipment, dagger: boolean): number {
  let best = -1, bt = -1;
  for (let i = 0; i < 2; i++) {
    const w = e.swords[i];
    if (w && !isRanged(w.type) && WEAPONS[w.type].tier > bt) { bt = WEAPONS[w.type].tier; best = i; }
  }
  return best >= 0 ? best : dagger && e.dagger ? 2 : -1;
}
/** Slot da arma de tiro que vale (re)empunhar: com munição; o cajado, se não está na mão, só com essência para três
 *  brasas (senão o bot troca para ele, lança uma, volta para a espada e repete a cada dois segundos). -1 = nenhuma. */
export function rangedPick(e: Equipment): number {
  for (let i = 0; i < 2; i++) {
    const w = e.swords[i];
    if (!w || !isRanged(w.type) || ammoOf(e, w) <= 0) continue;
    if (w.type === 'staff' && i !== e.active && e.essence < SPELL.ember.cost * 3) continue;
    return i;
  }
  return -1;
}
/** Ângulo de tiro (rad) para acertar um ponto a `x` m na horizontal e `y` m acima com velocidade `v` (trajetória baixa). */
export function ballistic(v: number, x: number, y: number): number {
  const g = ARROW.gravity, v2 = v * v;
  const disc = v2 * v2 - g * (g * x * x + 2 * y * v2);
  if (disc < 0 || x < 1e-3) return Math.PI / 4;
  return DM.atan((v2 - Math.sqrt(disc)) / (g * x));
}
