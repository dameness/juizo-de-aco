// Bot montado: investe a galope e passa o alvo pela esquerda, a ~1 m (os corpos dos cavalos não se tocam e a arma
// alcança), golpeia no tempo da passagem (tempo até o ponto mais próximo, contado com a velocidade dos dois), segue
// reto um pouco, tira para o trote para virar curto e investe de novo. Contra quem está a pé passa do mesmo jeito,
// golpeando baixo. Sem cavalo, o DuelBot de sempre assume (match.ts).
// Percepção com atraso (como o DuelBot): o bot vê o alvo como ele estava há `reaction` segundos e projeta para a frente;
// o erro de tempo do golpe cresce com a dificuldade menor.
import { DT } from '../constants.ts';
import { BTN, type InputFrame } from '../input.ts';
import { clamp, wrapAngle } from '../math.ts';
import { WEAPONS } from '../data.ts';
import { Rng } from '../rng.ts';
import type { Knight } from '../knight/knight.ts';
import type { Horse } from '../horse.ts';
import { DM } from '../dmath.ts';

type Phase = 'charge' | 'extend';

/** Afastamento lateral da passagem (m, centro a centro): os cavalos passam sem se tocar e a arma ainda alcança. */
export const PASS_LANE = 1.0;
/** Histórico de posições do alvo (passos): cobre o atraso de percepção mais o intervalo da velocidade. */
const HIST = 48;
const VEL_SPAN = 6;

export class RiderBot {
  readonly k: Knight;
  private phase: Phase = 'charge';
  /** investindo (não no trecho reto depois da passagem) */
  get charging(): boolean { return this.phase === 'charge'; }
  private swingT = 0;
  /** lado do corte neste golpe (1: o alvo à esquerda; -1: à direita) */
  private swingSide = 1;
  /** linha da investida (fixa quando perto, para atravessar em vez de rodear o alvo) */
  private cdx = 0; private cdz = 1;
  private phaseT = 0;
  /** menor distância ao alvo nesta investida */
  private minDist = 1e9;
  /** passos seguidos quase parado colado no alvo */
  private slowT = 0;
  /** erro de tempo deste golpe (s), sorteado a cada passagem */
  private jitter = 0;
  private readonly rng: Rng;
  /** meia-largura e meia-profundidade do campo (para não galopar para a cerca) e o centro dele */
  private readonly hx: number; private readonly hz: number;
  private readonly cx: number; private readonly cz: number;
  /** 0..1: quão certeiro é o tempo do golpe */
  private readonly skill: number;
  /** atraso da percepção (passos) */
  private readonly delay: number;
  private readonly hx_: Float64Array = new Float64Array(HIST);
  private readonly hz_: Float64Array = new Float64Array(HIST);
  private hn = 0;
  private histId = -1;
  /** depuração (testes): golpes lançados */
  swings = 0;

  /** ritmo e erro da dificuldade (os do DuelBot): o Escudeiro golpeia menos */
  private readonly pace: number;
  private readonly error: number;
  /** nesta passagem golpeia (o Escudeiro às vezes só passa) */
  private strikeThis = true;
  /** de perto e devagar: próximo golpe a partir deste passo */
  private slowAt = 0;
  private tick = 0;

  constructor(k: Knight, seed: number, skill = 0.6, hx = 50, hz = 24, reaction = 0.28, pace = 1, error = 0.3, cx = 0, cz = 0) {
    this.k = k;
    this.rng = new Rng((seed ^ Math.imul(k.id + 11, 0x85ebca6b)) >>> 0);
    this.skill = skill;
    this.hx = hx; this.hz = hz; this.cx = cx; this.cz = cz;
    this.delay = clamp(Math.round(reaction / DT), 0, HIST - VEL_SPAN - 1);
    this.pace = pace; this.error = error;
    this.newPass();
  }

  private newPass() {
    // o Escudeiro (erro alto) erra o tempo de propósito: a cavalo um golpe certo derruba de uma vez
    this.jitter = this.rng.range(-1, 1) * (0.02 + 0.11 * (1 - this.skill) + 0.45 * Math.max(0, this.error - 0.4));
    // variar a linha do golpe: o alto de sempre batia lâmina com lâmina no golpe igual do outro a cada passagem
    this.low = this.rng.chance(0.35);
    this.strikeThis = this.rng.chance(this.pace >= 2 ? 1 / this.pace : 1 / Math.sqrt(Math.max(1, this.pace)));
  }
  /** nesta passagem: corte baixo de revés (sai ~0,1 s mais tarde que o alto) */
  private low = false;

  /** Posição e velocidade do alvo como o bot as percebe (atrasadas e projetadas para agora). */
  private perceive(t: Knight, o: { x: number; z: number; vx: number; vz: number }) {
    if (t.id !== this.histId) { this.histId = t.id; this.hn = 0; }
    const i = this.hn % HIST;
    this.hx_[i] = t.pos.x; this.hz_[i] = t.pos.z;
    this.hn++;
    const n = this.hn;
    const d = Math.min(this.delay, n - 1), a = (n - 1 - d) % HIST;
    const s = Math.min(VEL_SPAN, n - 1 - d), b = (n - 1 - d - s + HIST) % HIST;
    o.vx = s > 0 ? (this.hx_[a] - this.hx_[b]) / (s * DT) : 0;
    o.vz = s > 0 ? (this.hz_[a] - this.hz_[b]) / (s * DT) : 0;
    o.x = this.hx_[a] + o.vx * d * DT;
    o.z = this.hz_[a] + o.vz * d * DT;
  }
  private readonly seen = { x: 0, z: 0, vx: 0, vz: 0 };

  /** Tempo (s) do aperto até a arma chegar, mais o trecho que ela alcança à frente do ponto mais próximo. */
  private swingLead(closing: number): number {
    const c = this.k.combat, w = this.k.eq.weapon;
    const head = w ? WEAPONS[w.type].head : undefined;
    const sp = Math.max(0.4, c.speed);
    if (head === 'spear') return (0.28 + 0.17 * 0.8) / sp + 3.0 / Math.max(3, closing);
    const wind = this.k.anim.sprint ? 0.28 : 0.34;
    return (wind + 0.36 * 0.62) / sp + (head === 'mace' ? 1.3 : 1.2) / Math.max(3, closing);
  }

  think(h: Horse, target: Knight | null, out: InputFrame): InputFrame {
    const k = this.k;
    this.tick++;
    out.buttons = 0; out.moveX = 0; out.moveZ = 0; out.lockTarget = -1; out.slot = -1;
    if (!target || target.dead) { out.yaw = k.yaw; out.pitch = 0; return out; }
    const t = this.seen;
    this.perceive(target, t);
    const dx = t.x - k.pos.x, dz = t.z - k.pos.z;
    const dist = DM.hypot(dx, dz) || 1e-3;
    const tx = dx / dist, tz = dz / dist;
    const hf = { x: DM.sin(h.yaw), z: DM.cos(h.yaw) };
    const ahead = hf.x * tx + hf.z * tz;
    const foot = target.mount < 0;
    let sprint = true;
    this.phaseT++;
    if (this.phase === 'charge' && dist > 12) { this.cdx = tx; this.cdz = tz; }
    // emperrado colado no alvo (cavalo quase parado a menos de 5 m): sai de lado e dá a volta para investir de novo
    this.slowT = dist < 5 && Math.abs(h.speed) < 1.5 ? this.slowT + 1 : 0;
    const ox = k.pos.x - this.cx, oz = k.pos.z - this.cz;
    const nearFence = Math.abs(ox) > this.hx - 7 || Math.abs(oz) > this.hz - 5;
    if (this.phase === 'charge') this.minDist = Math.min(this.minDist, dist);
    // passou (chegou perto e o alvo ficou para trás); longe com o alvo atrás é só virar, não "passou"
    if (this.phase === 'charge' && (this.slowT > 40 || (ahead < -0.2 && dist > 2.5 && this.minDist < 7) || this.phaseT > 60 * 12)) {
      // passou (ou emperrou): segue em frente para ganhar distância antes de virar
      this.phase = 'extend'; this.phaseT = 0; this.slowT = 0;
    } else if (this.phase === 'extend' && (dist > 9 + 3 * this.skill || this.phaseT > 60 * 1.6 || (nearFence && this.phaseT > 20))) {
      this.phase = 'charge'; this.phaseT = 0; this.cdx = tx; this.cdz = tz; this.newPass();
    }
    if (this.phase === 'extend') this.minDist = 1e9;
    let wx: number, wz: number;
    if (this.phase === 'extend') {
      // reto (para dentro do campo se a cerca está perto)
      wx = hf.x; wz = hf.z;
      if (nearFence) { wx -= clamp(ox / this.hx, -1, 1) * 0.8; wz -= clamp(oz / this.hz, -1, 1) * 0.8; }
    } else {
      // corredor da passagem: a reta na direção da investida que passa ao lado do alvo, à esquerda de quem vem (as
      // duas IAs concordam: passam esquerda com esquerda, sem se trombar); segue a reta mirando 8 m à frente do pé
      // da perpendicular (mais longe quando longe: sem zigue-zague; mirar num ponto além do alvo deixava a passagem a meio caminho: ~0,5 m, os cavalos batiam)
      const lane = foot ? PASS_LANE * 0.95 : PASS_LANE;
      const qx = t.x - this.cdz * lane, qz = t.z + this.cdx * lane;
      const sAlong = (k.pos.x - qx) * this.cdx + (k.pos.z - qz) * this.cdz;
      const look = clamp(dist * 0.6, 6, 14);
      let gx = qx + this.cdx * (sAlong + look), gz = qz + this.cdz * (sAlong + look);
      gx = clamp(gx, this.cx - this.hx - 6, this.cx + this.hx + 6); gz = clamp(gz, this.cz - this.hz - 6, this.cz + this.hz + 6);
      wx = gx - k.pos.x; wz = gz - k.pos.z;
    }
    const wl = DM.hypot(wx, wz) || 1e-3;
    wx /= wl; wz /= wl;
    // curva fechada: trota para virar curto (a galope o raio é de ~8 m)
    let dyaw = wrapAngle(DM.atan2(wx, wz) - h.yaw);
    const turn = Math.abs(dyaw);
    // rumo quase atrás: o cavalo entenderia ré (S com a câmera atrás); pede o giro de um lado só, andando
    if (turn > 1.2) { dyaw = Math.sign(dyaw) * 1.2; wx = DM.sin(h.yaw + dyaw); wz = DM.cos(h.yaw + dyaw); }
    if (turn > 0.6 || h.stamina < 10) sprint = false;
    // o olhar (e o golpe) vai para o alvo; o movimento é decomposto no referencial do olhar
    const a = DM.atan2(tx, tz);
    out.yaw = a;
    const fx = DM.sin(a), fz = DM.cos(a), rx = -DM.cos(a), rz = DM.sin(a);
    out.moveZ = wx * fx + wz * fz;
    out.moveX = wx * rx + wz * rz;
    out.buttons |= BTN.JOG;
    if (sprint) out.buttons |= BTN.SPRINT;
    // golpe na passagem: mira mais baixo em quem está a pé
    const spear = this.k.eq.weapon?.type === 'spear';
    out.pitch = foot ? -0.15 : spear ? 0 : this.low ? -0.25 : 0.4;
    if (this.swingT > 0) {
      this.swingT--;
      if (this.swingT > 9) out.buttons |= BTN.ATTACK;
      // o lado do corte sai do A/D no primeiro aperto
      if (this.swingT === 15) out.moveX = -this.swingSide;
    } else if (k.combat.act === 'none' && this.phase === 'charge' && this.wantSwing(h, dist)) {
      this.swingT = 16; this.swings++;
    }
    return out;
  }

  /** Hora de golpear: o alvo passa ao alcance daqui a o tempo que o golpe leva para chegar. */
  private wantSwing(h: Horse, dist: number): boolean {
    const k = this.k, t = this.seen;
    if (dist > 16) return false;
    const rx = t.x - k.pos.x, rz = t.z - k.pos.z;
    const vx = t.vx - h.vel.x, vz = t.vz - h.vel.z;
    const vv = vx * vx + vz * vz;
    const w = k.eq.weapon;
    const len = w ? WEAPONS[w.type].bladeLength : 0.5;
    // lado do alvo em relação ao cavalo (direita = -cos, sen do rumo)
    const lat = rx * -DM.cos(h.yaw) + rz * DM.sin(h.yaw);
    this.swingSide = lat > 0 ? -1 : 1;
    const low = this.low && t !== null && this.k.eq.weapon?.type !== 'spear';
    if (low) this.swingSide = -this.swingSide;
    if (vv < 9) {
      // devagar (os dois quase parados ou lado a lado): golpe quando está ao alcance, de frente ou de lado
      const fwd = rx * DM.sin(k.yaw) + rz * DM.cos(k.yaw);
      if (dist > 1.4 + len || fwd <= 0 || this.tick < this.slowAt) return false;
      // como o bot a pé contra quem está montado: um golpe, uma pausa que cresce com o erro e o ritmo
      this.slowAt = this.tick + Math.round(this.rng.range(0.45, 1.1) * (0.7 + this.error) * this.pace / DT);
      return true;
    }
    const tca = -(rx * vx + rz * vz) / vv;
    if (tca < 0 || !this.strikeThis) return false;
    const mx = rx + vx * tca, mz = rz + vz * tca;
    const miss = DM.hypot(mx, mz);
    if (miss > 1.6 + len) return false;
    return tca <= this.swingLead(Math.sqrt(vv)) + this.jitter + (low ? 0.1 : 0);
  }
}
