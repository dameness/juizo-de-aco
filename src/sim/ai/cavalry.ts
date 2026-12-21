// Cavalaria da batalha em times: o bot de duelo que pegou um cavalo vira cavaleiro. Vai a pé até o cavalo e monta;
// montado, investe com a IA da liça (RiderBot) contra o inimigo mais isolado (quem não está trocando golpes com um
// aliado), desvia dos aliados a pé, dos cavalos do próprio time e do que há no campo, e não sai da esplanada.
// Quem distribui os cavalos (e decide quem monta de novo) é a partida (match.ts). Só produz InputFrames.
import { BTN, type InputFrame } from '../input.ts';
import { wrapAngle } from '../math.ts';
import { Obstacles } from '../world/obstacles.ts';
import { RiderBot } from './rider.ts';
import type { Knight } from '../knight/knight.ts';
import type { Horse } from '../horse.ts';
import type { Sim } from '../sim.ts';
import { DM } from '../dmath.ts';

/** Campo da batalha (centro e meias-medidas, m). */
export interface Field { cx: number; cz: number; hx: number; hz: number }

const obstacleCache = new WeakMap<object, Obstacles>();
function obstaclesFor(sim: Sim): Obstacles {
  let o = obstacleCache.get(sim.world);
  if (!o) obstacleCache.set(sim.world, (o = new Obstacles(sim.world)));
  return o;
}

/** Rumos tentados ao desviar (rad, alternando lados a partir do lado preferido do bot). */
const PROBE_OFFS = [0.35, -0.35, 0.7, -0.7, 1.05, -1.05, 1.4, -1.4];
/** Aliado a pé a menos disto do alvo está trocando golpes com ele (m). */
const ENGAGED = 2.4;
/** Desiste de ir até o cavalo depois disto (passos). */
const WALK_MAX = 60 * 9;
/** Montado sem acertar ninguém (nem cavalo) por isto (s): desce e luta a pé (dois Escudeiros a cavalo passavam um pelo
 *  outro minutos a fio sem se acertar, e a batalha não acabava). */
const PATIENCE = 20;
/** Depois de descer por isso, fica a pé por este tempo (s). */
const AFOOT = 40;

/** Distância (m) do inimigo vivo (de outro time que `team`) mais perto de (x,z), ou 1e9. */
export function nearestEnemyDist(sim: Sim, team: number, x: number, z: number): number {
  let bd = 1e9;
  for (const o of sim.knights) {
    if (o.dead || o.team === team) continue;
    const d = DM.hypot(o.pos.x - x, o.pos.z - z);
    if (d < bd) bd = d;
  }
  return bd;
}

export class TeamRider {
  readonly k: Knight;
  readonly rider: RiderBot;
  private readonly field: Field;
  /** cavalo livre para onde está indo a pé (-1: nenhum) */
  horseId = -1;
  private walkT = 0;
  private pressed = false;
  /** alvo montado atual */
  tgt = -1;
  /** a cavalaria da partida (por id): dois cavaleiros do time não investem no mesmo inimigo */
  private readonly mates: readonly (TeamRider | null)[];
  /** passos com o cavalo parado querendo andar; passos de ré para se soltar */
  private stuckT = 0; private backT = 0;
  /** último acerto da sela (tempo da sim; -1: ainda a pé) */
  private usefulT = -1;
  /** descendo de vez (sem acertar ninguém) */
  private leaving = false;
  /** não pega cavalo antes deste tempo da sim */
  noMountUntil = 0;
  /** lado preferido para desviar */
  private readonly side: number;
  private tick = 0;

  constructor(k: Knight, rider: RiderBot, field: Field, mates: readonly (TeamRider | null)[]) {
    this.k = k; this.rider = rider; this.field = field; this.mates = mates;
    this.side = k.id % 2 ? 1 : -1;
  }

  /** Acertou alguém (ou um cavalo) da sela agora (a partida avisa pelos eventos). */
  landed(t: number) { this.usefulT = t; }

  /** Começa a ir até o cavalo h. */
  claim(h: Horse) { this.horseId = h.id; this.walkT = 0; this.pressed = false; }

  /** A pé, indo montar: true enquanto cuida disso (senão o bot de duelo assume). */
  thinkToHorse(sim: Sim, out: InputFrame): boolean {
    const k = this.k;
    if (this.leaving) { this.leaving = false; this.noMountUntil = sim.time + AFOOT; }
    this.usefulT = -1;
    if (this.horseId < 0) return false;
    const h = sim.horses[this.horseId];
    // cavalo tomado ou morto, demorou demais, caído, ou inimigo em cima: luta a pé
    if (!h || !h.free || k.dead || k.mount >= 0 || k.state !== 'stand' || ++this.walkT > WALK_MAX || nearestEnemyDist(sim, k.team, k.pos.x, k.pos.z) < 4.5) {
      this.horseId = -1;
      return false;
    }
    out.buttons = 0; out.moveX = 0; out.moveZ = 0; out.slot = -1; out.lockTarget = -1; out.pitch = 0;
    const dx = h.pos.x - k.pos.x, dz = h.pos.z - k.pos.z;
    const d = DM.hypot(dx, dz);
    out.yaw = DM.atan2(dx, dz);
    if (d < 1.9 && sim.nearHorse(k) === h) {
      // ao lado do cavalo: E (solta e aperta de novo, a sim pega a borda)
      if (!this.pressed && k.combat.act === 'none') { out.buttons |= BTN.INTERACT; this.pressed = true; } else this.pressed = false;
      return true;
    }
    out.moveZ = 1;
    if (d > 3) out.buttons |= BTN.JOG;
    return true;
  }

  /** Montado: investe no inimigo escolhido e desvia de aliados e obstáculos. */
  thinkMounted(sim: Sim, h: Horse, out: InputFrame): InputFrame {
    const k = this.k;
    this.tick++;
    this.horseId = -1;
    if (k.mountDir !== 0) {
      // subindo ou descendo da sela: parado
      out.buttons = 0; out.moveX = 0; out.moveZ = 0; out.slot = -1; out.lockTarget = -1; out.yaw = k.yaw; out.pitch = 0;
      return out;
    }
    if (this.usefulT < 0) this.usefulT = sim.time;
    if (!this.leaving && sim.time - this.usefulT > PATIENCE) this.leaving = true;
    if (this.leaving) {
      // para e desce (o E a galope não faz nada)
      out.buttons = 0; out.moveX = 0; out.moveZ = 0; out.slot = -1; out.lockTarget = -1; out.yaw = k.yaw; out.pitch = 0;
      if (Math.abs(h.speed) < 2.5 && !this.pressed) { out.buttons |= BTN.INTERACT; this.pressed = true; } else this.pressed = false;
      return out;
    }
    const t = this.pickTarget(sim);
    this.rider.think(h, t, out);
    this.steerClear(sim, h, out);
    // preso (cavalo morto, outro cavalo, gente na frente): dá ré um pouco e a investida recomeça de lá
    const wants = out.moveX !== 0 || out.moveZ !== 0;
    if (this.backT > 0) {
      this.backT--;
      const cy = DM.cos(out.yaw), sy = DM.sin(out.yaw), bx = -DM.sin(h.yaw), bz = -DM.cos(h.yaw);
      out.moveZ = bx * sy + bz * cy; out.moveX = -bx * cy + bz * sy;
      out.buttons &= ~(BTN.SPRINT | BTN.JOG);
    } else if (wants && Math.abs(h.speed) < 0.5 && h.state === 'stand') {
      if (++this.stuckT > 45) { this.backT = 50; this.stuckT = 0; }
    } else this.stuckT = 0;
    return out;
  }

  /**
   * Alvo da cavalaria: o inimigo mais isolado e livre. Quem já troca golpes com um aliado a pé fica para a infantaria
   * (a investida passaria por cima do aliado); quem está no meio dos amigos dele vale menos que o da ponta da linha;
   * quem está fora do campo também (a perseguição levaria o cavalo para o morro). Troca só fora da investida.
   */
  private pickTarget(sim: Sim): Knight | null {
    const k = this.k, f = this.field;
    const cur = this.tgt >= 0 ? sim.knights[this.tgt] : undefined;
    const keep = cur && !cur.dead;
    if (keep && (this.rider.charging && cur.distanceTo(k) < 20 || (this.tick + k.id * 5) % 30 !== 0)) return cur;
    let best: Knight | null = null, bs = 1e9;
    for (const o of sim.knights) {
      if (o.dead || o === k || o.team === k.team) continue;
      let sc = k.distanceTo(o);
      if (o.mount < 0) {
        for (const a of sim.knights) {
          if (a.dead || a === o || a === k) continue;
          const d = DM.hypot(a.pos.x - o.pos.x, a.pos.z - o.pos.z);
          if (a.team === k.team) { if (a.mount < 0 && d < ENGAGED) sc += 12; }
          else if (d < 5) sc += 3;
        }
      }
      if (Math.abs(o.pos.x - f.cx) > f.hx - 4 || Math.abs(o.pos.z - f.cz) > f.hz - 3) sc += 15;
      for (const m of this.mates) if (m && m !== this && m.tgt === o.id && m.k.mount >= 0 && !m.k.dead) sc += 8;
      if (o === cur) sc -= 5;
      if (sc < bs) { bs = sc; best = o; }
    }
    this.tgt = best ? best.id : -1;
    return best;
  }

  /** Livre na frente do cavalo no rumo yaw até a distância de parar: sem obstáculo, aliado a pé ou cavalo aliado. */
  private clear(sim: Sim, h: Horse, yaw: number): boolean {
    const k = this.k;
    const reach = 2 + Math.max(0, h.speed) * 0.7;
    const s = DM.sin(yaw), c = DM.cos(yaw);
    const obs = obstaclesFor(sim);
    for (let d = 1.6; d <= reach; d += 1.6) if (obs.blocked(h.pos.x + s * d, h.pos.z + c * d, h.pos.y, 0.7)) return false;
    // aliado a pé: só a trote ou galope (devagar o cavalo só o afasta, e é assim que se luta colado)
    if (h.speed > 2.5) {
      for (const a of sim.knights) {
        if (a === k || a.dead || a.team !== k.team || a.mount >= 0) continue;
        const dx = a.pos.x - h.pos.x, dz = a.pos.z - h.pos.z;
        const al = dx * s + dz * c;
        if (al < 0.3 || al > reach + 1.2) continue;
        if (Math.abs(dx * c - dz * s) < 1.15) return false;
      }
    }
    // outros cavalos (mortos no chão, soltos ou de aliados): corredor de dois corpos; o do inimigo a passagem já evita
    for (const o of sim.horses) {
      if (o === h || (!o.dead && o.rider >= 0 && !sim.knights[o.rider].isAlly(k))) continue;
      const dx = o.pos.x - h.pos.x, dz = o.pos.z - h.pos.z;
      const al = dx * s + dz * c;
      if (al < 0.3 || al > reach + 2) continue;
      if (Math.abs(dx * c - dz * s) < 1.6) return false;
    }
    return true;
  }

  /** Rumo pedido bloqueado: tira do galope e procura o rumo livre mais perto; cercado, só anda. Rumo quase atrás vira
   *  giro de um lado só (o cavalo entenderia ré). O olhar (e o golpe) continua no alvo. */
  private steerClear(sim: Sim, h: Horse, out: InputFrame) {
    if (out.moveX === 0 && out.moveZ === 0) return;
    const cy = DM.cos(out.yaw), sy = DM.sin(out.yaw);
    const wx = sy * out.moveZ - cy * out.moveX, wz = cy * out.moveZ + sy * out.moveX;
    const want = DM.atan2(wx, wz);
    let a = want;
    if (!this.clear(sim, h, want)) {
      out.buttons &= ~BTN.SPRINT;
      let found = false;
      for (const o of PROBE_OFFS) {
        if (this.clear(sim, h, want + o * this.side)) { a = want + o * this.side; found = true; break; }
      }
      if (!found) out.buttons &= ~BTN.JOG;
    }
    const dy = wrapAngle(a - h.yaw);
    if (Math.abs(dy) > 1.2) { a = h.yaw + Math.sign(dy) * 1.2; out.buttons &= ~BTN.SPRINT; }
    if (a === want) return;
    const fx = DM.sin(a), fz = DM.cos(a);
    out.moveZ = fx * sy + fz * cy; out.moveX = -fx * cy + fz * sy;
  }
}
