// Escudo no braço esquerdo: onde ele fica no referencial da mão esquerda e o teste de "este ponto está dentro do
// escudo" (sim e render usam a mesma geometria: o que se vê bloqueando é o que bloqueia).
// Referencial do escudo: X = frente (para fora da face), Y = largura, Z = altura. Broquel: origem no centro do disco.
// Escudo grande: origem no meio do topo (a face desce até z = -H, curva em volta do eixo vertical).
import { SHIELDS, type ShieldTypeId } from '../data.ts';
import { GRIP_LOCAL } from '../skeleton.ts';
import { q4, qConj, qFromAxisAngle, qMul, qRot, v3, vAdd, vSet, type Q4, type V3 } from '../math.ts';

export const HEATER_RC = 0.7;
export const HEATER_T = 0.022;
/** Inclinação do escudo grande (rad) em volta do antebraço: a ponta de baixo vai para a frente e não entra na coxa. */
export const HEATER_TILT = 0.42;

export interface ShieldMount { origin: V3; rot: Q4 }

function basis(x: V3, y: V3, z: V3): Q4 {
  // quaternion da matriz de colunas (x, y, z)
  const m00 = x.x, m10 = x.y, m20 = x.z, m01 = y.x, m11 = y.y, m21 = y.z, m02 = z.x, m12 = z.y, m22 = z.z;
  const tr = m00 + m11 + m22, q = q4();
  if (tr > 0) { const s = 0.5 / Math.sqrt(tr + 1); q.w = 0.25 / s; q.x = (m21 - m12) * s; q.y = (m02 - m20) * s; q.z = (m10 - m01) * s; }
  else if (m00 > m11 && m00 > m22) { const s = 2 * Math.sqrt(1 + m00 - m11 - m22); q.w = (m21 - m12) / s; q.x = 0.25 * s; q.y = (m01 + m10) / s; q.z = (m02 + m20) / s; }
  else if (m11 > m22) { const s = 2 * Math.sqrt(1 + m11 - m00 - m22); q.w = (m02 - m20) / s; q.x = (m01 + m10) / s; q.y = 0.25 * s; q.z = (m12 + m21) / s; }
  else { const s = 2 * Math.sqrt(1 + m22 - m00 - m11); q.w = (m10 - m01) / s; q.x = (m02 + m20) / s; q.y = (m12 + m21) / s; q.z = 0.25 * s; }
  return q;
}

/** Broquel: diante do punho (dedos em -Y da mão), a face para -Y; a alça atravessa o punho (Z da mão). */
const BUCKLER_MOUNT: ShieldMount = { origin: v3(0, GRIP_LOCAL.y - 0.05, 0), rot: basis(v3(0, -1, 0), v3(0, 0, 1), v3(-1, 0, 0)) };
/** Escudo grande: a face no dorso do antebraço (+X da mão), a largura ao longo do antebraço (+Y), o topo para cima
 *  (+Z, a alça na mão é vertical). O antebraço fica a 30 cm do topo; inclinado em volta dele (HEATER_TILT). */
const HEATER_MOUNT: ShieldMount = (() => {
  const rot = qFromAxisAngle(q4(), 0, 1, 0, -HEATER_TILT);
  // ponto do escudo que encosta no antebraço (atrás da face, a 30 cm do topo) fica no mesmo lugar com a inclinação
  const arm = v3(-HEATER_T - 0.035, 0, -0.3), at = v3(0.075 - HEATER_T - 0.035, 0.07, 0);
  const r = qRot(v3(), rot, arm);
  return { origin: v3(at.x - r.x, at.y - r.y, at.z - r.z), rot };
})();

/** Som/efeito do escudo nos eventos: 1 = broquel de aço, 2 = broquel de couro, 3 = escudo grande (madeira). */
export function shieldSound(sh: { type: ShieldTypeId; look: number }): number { return sh.type === 'heater' ? 3 : sh.look === 1 ? 2 : 1; }

export function shieldMount(type: ShieldTypeId): ShieldMount { return type === 'buckler' ? BUCKLER_MOUNT : HEATER_MOUNT; }

/** meia largura do escudo grande a `d` metros abaixo do topo: reto em cima, dois arcos de raio W que se encontram na ponta */
export function heaterHalfWidth(W: number, H: number, d: number): number {
  const curve = W * Math.sqrt(3) / 2, top = H - curve;
  if (d <= top) return W / 2;
  const dy = Math.min(curve, d - top);
  return Math.max(0, Math.sqrt(W * W - dy * dy) - W / 2);
}

const _p = v3(), _q = q4(), _w = q4();
/** Ponto do mundo no referencial do escudo, dada a pose da mão esquerda. */
export function toShield(out: V3, type: ShieldTypeId, handPos: V3, handRot: Q4, p: V3): V3 {
  const m = shieldMount(type);
  qMul(_w, handRot, m.rot);
  vSet(_p, p.x - handPos.x, p.y - handPos.y, p.z - handPos.z);
  qRot(_p, qConj(_q, handRot), _p);
  vSet(_p, _p.x - m.origin.x, _p.y - m.origin.y, _p.z - m.origin.z);
  return qRot(out, qConj(_q, m.rot), _p);
}

/** Ponto do referencial do escudo no mundo. */
export function fromShield(out: V3, type: ShieldTypeId, handPos: V3, handRot: Q4, p: V3): V3 {
  const m = shieldMount(type);
  qRot(out, m.rot, p);
  vAdd(out, out, m.origin);
  qRot(out, handRot, out);
  return vAdd(out, out, handPos);
}

const _l = v3();
/** O ponto (mundo) está dentro do escudo, com `slack` m de folga? */
export function insideShield(type: ShieldTypeId, handPos: V3, handRot: Q4, p: V3, slack: number): boolean {
  toShield(_l, type, handPos, handRot, p);
  const def = SHIELDS[type];
  if (type === 'buckler') {
    const R = def.radius ?? 0.18;
    if (_l.x < -0.04 - slack || _l.x > 0.08 + slack) return false;
    return _l.y * _l.y + _l.z * _l.z <= (R + slack) * (R + slack);
  }
  const W = def.width ?? 0.62, H = def.height ?? 0.94, d = -_l.z;
  if (d < -slack || d > H + slack) return false;
  if (Math.abs(_l.y) > heaterHalfWidth(W, H, Math.min(H, Math.max(0, d))) + slack) return false;
  const face = -(_l.y * _l.y) / (2 * HEATER_RC);
  return _l.x <= face + slack && _l.x >= face - HEATER_T - 0.04 - slack;
}

const _s = v3();
/** O segmento a→b passa pelo escudo? Devolve a fração (0..1) do primeiro ponto dentro, ou -1. */
export function segmentInShield(type: ShieldTypeId, handPos: V3, handRot: Q4, a: V3, b: V3, slack: number, steps = 6): number {
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    vSet(_s, a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t);
    if (insideShield(type, handPos, handRot, _s, slack)) return t;
  }
  return -1;
}
