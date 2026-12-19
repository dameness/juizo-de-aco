// Bot montado: investe a galope passando o alvo pela direita (lado da espada), golpeia na passagem, segue reto,
// dá a volta e investe de novo. Sem cavalo, o DuelBot de sempre assume (match.ts).
import { BTN, type InputFrame } from '../input.ts';
import { clamp, wrapAngle } from '../math.ts';
import { Rng } from '../rng.ts';
import type { Knight } from '../knight/knight.ts';
import type { Horse } from '../horse.ts';
import { DM } from '../dmath.ts';

type Phase = 'charge' | 'wheel';

export class RiderBot {
  readonly k: Knight;
  private phase: Phase = 'charge';
  private wheelX = 0; private wheelZ = 0;
  private swingT = 0;
  private side = 1;
  /** linha da investida (fixa quando perto, para atravessar em vez de rodear o alvo) */
  private cdx = 0; private cdz = 1;
  private phaseT = 0;
  /** passos seguidos quase parado colado no alvo */
  private slowT = 0;
  private readonly rng: Rng;
  /** meia-largura e meia-profundidade do campo (para não galopar para a cerca) */
  private readonly hx: number; private readonly hz: number;
  /** 0..1: quão cedo e certeiro golpeia */
  private readonly skill: number;

  constructor(k: Knight, seed: number, skill = 0.6, hx = 50, hz = 24) {
    this.k = k;
    this.rng = new Rng((seed ^ Math.imul(k.id + 11, 0x85ebca6b)) >>> 0);
    this.skill = skill;
    this.hx = hx; this.hz = hz;
    this.side = this.rng.next() < 0.75 ? 1 : -1;
  }

  think(h: Horse, target: Knight | null, out: InputFrame): InputFrame {
    const k = this.k;
    out.buttons = 0; out.moveX = 0; out.moveZ = 0; out.lockTarget = -1; out.slot = -1;
    if (!target || target.dead) { out.yaw = k.yaw; out.pitch = 0; return out; }
    const dx = target.pos.x - k.pos.x, dz = target.pos.z - k.pos.z;
    const dist = DM.hypot(dx, dz) || 1e-3;
    const tx = dx / dist, tz = dz / dist;
    const hf = { x: DM.sin(h.yaw), z: DM.cos(h.yaw) };
    const ahead = hf.x * tx + hf.z * tz;
    let sprint = true;
    this.phaseT++;
    if (this.phase === 'charge' && dist > 12) { this.cdx = tx; this.cdz = tz; }
    // emperrado colado no alvo (cavalo quase parado a menos de 5 m): sai de lado e dá a volta para investir de novo
    this.slowT = dist < 5 && Math.abs(h.speed) < 1.5 ? this.slowT + 1 : 0;
    if (this.phase === 'charge' && this.slowT > 40) {
      this.phase = 'wheel'; this.phaseT = 0; this.slowT = 0;
      const rx = -hf.z * this.side, rz = hf.x * this.side;
      this.wheelX = clamp(k.pos.x + rx * 14 - hf.x * 4, -this.hx, this.hx);
      this.wheelZ = clamp(k.pos.z + rz * 14 - hf.z * 4, -this.hz, this.hz);
    } else if (this.phase === 'charge' && ((ahead < -0.2 && dist > 3) || this.phaseT > 60 * 9)) {
      // passou: segue em frente e escolhe onde dar a volta (dentro do campo)
      this.phase = 'wheel'; this.phaseT = 0;
      this.wheelX = clamp(k.pos.x + hf.x * 16, -this.hx, this.hx);
      this.wheelZ = clamp(k.pos.z + hf.z * 16, -this.hz, this.hz);
      if (this.rng.next() < 0.3) this.side = -this.side;
    } else if (this.phase === 'wheel' && (DM.hypot(this.wheelX - k.pos.x, this.wheelZ - k.pos.z) < 6 || dist > 30 || this.phaseT > 60 * 7)) { this.phase = 'charge'; this.phaseT = 0; this.cdx = tx; this.cdz = tz; }
    let gx = this.wheelX, gz = this.wheelZ;
    if (this.phase === 'charge') {
      // ponto de passagem: ao lado do alvo, do lado da espada (direita de quem vem), e 12 m além dele na linha da investida
      const off = 1.5 + (1 - this.skill) * 0.8;
      gx = target.pos.x + this.cdz * off * this.side + this.cdx * 12;
      gz = target.pos.z - this.cdx * off * this.side + this.cdz * 12;
      gx = clamp(gx, -this.hx - 6, this.hx + 6); gz = clamp(gz, -this.hz - 6, this.hz + 6);
    }
    let wx = gx - k.pos.x, wz = gz - k.pos.z;
    const wl = DM.hypot(wx, wz) || 1e-3;
    wx /= wl; wz /= wl;
    // curva fechada: tira do galope para virar mais rápido
    const turn = Math.abs(wrapAngle(DM.atan2(wx, wz) - h.yaw));
    if (turn > 0.9 || h.stamina < 10) sprint = false;
    // o olhar (e o golpe) vai para o alvo; o movimento é decomposto no referencial do olhar
    const a = DM.atan2(tx, tz);
    out.yaw = a;
    const fx = DM.sin(a), fz = DM.cos(a), rx = -DM.cos(a), rz = DM.sin(a);
    out.moveZ = wx * fx + wz * fz;
    out.moveX = wx * rx + wz * rz;
    out.buttons |= BTN.JOG;
    if (sprint) out.buttons |= BTN.SPRINT;
    // golpe na passagem: mira mais baixo em quem está a pé
    out.pitch = target.mount >= 0 ? 0.4 : -0.15;
    // o armado e o começo do golpe levam ~0,4 s, e a galope isso é 3–4 m: arma antes, senão o golpe sai quando o
    // alvo já ficou para trás; o corte vem do lado por onde o alvo passa (A/D no primeiro aperto)
    const reach = 2.6 + this.skill * 0.8 + Math.max(0, h.speed) * (0.18 + 0.15 * this.skill);
    if (this.swingT > 0) {
      this.swingT--;
      if (this.swingT > 8) out.buttons |= BTN.ATTACK;
      if (this.swingT === 15) out.moveX = -this.side;
    } else if (dist < reach && ahead > 0.1 && k.combat.act === 'none') this.swingT = 16;
    return out;
  }
}
