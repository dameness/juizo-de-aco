// Dica de antecipação à distância (arco, besta, brasa): onde pôr a mira para o projétil encontrar quem anda.
// Contas puras (sem three.js): a UI desenha a marca e os testes miram nela. Só lê o estado; não muda a sim.
// O projétil não herda o movimento de quem atira (arrows.ts): a galope, conta só o movimento do alvo.
import { B } from '../skeleton.ts';
import { SPELL } from '../data.ts';
import { DM } from '../dmath.ts';
import { DT } from '../constants.ts';
import { v3 } from '../math.ts';
import type { Knight } from '../knight/knight.ts';
import { bowMuzzle, lobHeight, lobPitch, shotBallistics, type Ballistics } from './arrows.ts';

export interface LeadAim {
  /** onde pôr o centro da mira (mundo) */
  x: number; y: number; z: number;
  /** tempo de voo até lá (s) */
  t: number;
  /** quanto esse ponto sai do peito do alvo (m): antecipação + queda além do zero */
  off: number;
  /** o projétil se desfaz antes de chegar (brasa além do alcance) */
  far: boolean;
}
export const leadAim0 = (): LeadAim => ({ x: 0, y: 0, z: 0, t: 0, off: 0, far: false });
/** Do clique solto até o projétil andar: o passo que lê o botão solto (o projétil nasce e anda nele). */
export const LEAD_LAG = DT;

/**
 * Ponto de mira para um projétil saindo de (mx, my, mz) encontrar um alvo em (tx, ty, tz) andando a (vx, vz) m/s
 * (no plano; a altura do alvo fica). A mira compensa a queda até `b.zero` (o projétil passa no ponto mirado); além do
 * zero, o ponto sobe o que falta da queda (a mesma conta do passo da sim, como em bowAimAt). `life` > 0: alcance em
 * tempo (brasa). O alvo anda também durante LEAD_LAG (soltar o clique até o projétil sair). Itera: tempo de voo até o ponto → onde o alvo estará → novo ponto.
 */
export function solveLead(
  mx: number, my: number, mz: number, tx: number, ty: number, tz: number, vx: number, vz: number,
  b: Ballistics, out: LeadAim, life = 0,
): LeadAim {
  let px = tx, pz = tz, py = ty, t = 0;
  for (let i = 0; i < 6; i++) {
    const hx = Math.max(1e-3, DM.hypot(px - mx, pz - mz));
    // elevação do tiro para o ponto (px, py, pz), como bowAimAt
    let p: number;
    if (b.gravity > 0 && hx > 0.5) { const zz = Math.min(hx, b.zero); p = lobPitch(b.speed, b.gravity, zz, (py - my) * zz / hx); }
    else p = DM.atan2(py - my, hx);
    t = hx / Math.max(1, b.speed * DM.cos(p));
    px = tx + vx * (t + LEAD_LAG); pz = tz + vz * (t + LEAD_LAG); py = ty;
    // além do zero o projétil cai abaixo do ponto mirado: sobe a mira o que falta (quase linear: 3 voltas bastam)
    const hx2 = DM.hypot(px - mx, pz - mz);
    if (b.gravity > 0 && hx2 > b.zero) {
      for (let j = 0; j < 3; j++) {
        const pp = lobPitch(b.speed, b.gravity, b.zero, (py - my) * b.zero / hx2);
        py += ty - (my + lobHeight(b.speed, b.gravity, pp, hx2));
      }
    }
  }
  out.x = px; out.y = py; out.z = pz; out.t = t;
  out.off = DM.hypot(px - tx, py - ty, pz - tz);
  out.far = life > 0 && t > life;
  return out;
}

const _m = v3();
const _b: Ballistics = { speed: 0, gravity: 0, zero: 0 };
/**
 * Onde `k` deve mirar (o centro da tela) para acertar o peito de `target` com a arma na mão e a tensão `draw`
 * (0..1), dado o movimento atual do alvo. A boca da arma depende do yaw: duas passadas.
 */
export function leadAim(k: Knight, target: Knight, draw: number, out: LeadAim): LeadAim {
  const b = shotBallistics(k, draw, _b);
  const ch = target.body.pos[B.Chest], kc = k.body.pos[B.Chest];
  const life = k.combat.staff ? SPELL.ember.life : 0;
  let m = bowMuzzle(k, DM.atan2(ch.x - kc.x, ch.z - kc.z), _m);
  solveLead(m.x, m.y, m.z, ch.x, ch.y, ch.z, target.vel.x, target.vel.z, b, out, life);
  m = bowMuzzle(k, DM.atan2(out.x - kc.x, out.z - kc.z), _m);
  return solveLead(m.x, m.y, m.z, ch.x, ch.y, ch.z, target.vel.x, target.vel.z, b, out, life);
}

/**
 * Profundidade da mira (m ao longo do raio da câmera) quando o raio passa pelo ponto de antecipação: a flecha converge
 * nele (e não no fundo do mapa, onde a paralaxe do ombro a desviaria). `castT` é o que o raio achou (aimCast). Fora do
 * ponto (mais longe que `r` m ou ~2,5°), devolve `castT`.
 */
export function leadDepth(
  fx: number, fy: number, fz: number, dx: number, dy: number, dz: number, p: { x: number; y: number; z: number }, castT: number,
): number {
  const cx = p.x - fx, cy = p.y - fy, cz = p.z - fz;
  const along = cx * dx + cy * dy + cz * dz;
  if (along <= 1 || along > castT + 2) return castT;
  const ex = cx - dx * along, ey = cy - dy * along, ez = cz - dz * along;
  const perp = Math.sqrt(ex * ex + ey * ey + ez * ez);
  return perp < Math.max(0.6, along * 0.045) ? along : castT;
}
