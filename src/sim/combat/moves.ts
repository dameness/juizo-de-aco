// Golpes como trajetórias da espada no referencial do peito (x = esquerda, y = cima, z = frente).
// Cada corte tem 3 chaves: armado (s), impacto (m) e fim (f). A direção da lâmina interpola por slerp, as mãos por
// curva suave; o gume aponta para onde a lâmina se move.
import { clamp, lerp, qFromTo, qRot, qSlerp, q4, smoothstep, v3, vNorm, vSet, vSub, type V3 } from '../math.ts';
import { lerpSword, swordPose, type SwordPose } from '../anim/animator.ts';
import { DM } from '../dmath.ts';

export type CutDir = 'hr' | 'hl' | 'mr' | 'ml' | 'lr' | 'll' | 'v';

interface Key { p: V3; d: V3 }
interface CutDef {
  s: Key; m: Key; f: Key;
  /** torção do tronco (graus) no armado e no fim */
  twist: [number, number];
  /** inclinação do tronco */
  pitch: [number, number];
  height: 'high' | 'mid' | 'low';
  side: -1 | 1 | 0;
}

const K = (px: number, py: number, pz: number, dx: number, dy: number, dz: number): Key => ({ p: v3(px, py, pz), d: vNorm(v3(), v3(dx, dy, dz)) });

export const CUTS: Record<CutDir, CutDef> = {
  // alto pela direita (descendente diagonal, do ombro direito: vom Tag)
  hr: { s: K(-0.24, 0.28, 0.0, -0.35, 0.85, -0.1), m: K(-0.08, 0.1, 0.42, 0.25, 0.2, 0.95), f: K(0.12, -0.18, 0.32, 0.6, -0.55, 0.55), twist: [-28, 20], pitch: [-6, 10], height: 'high', side: -1 },
  hl: { s: K(0.14, 0.28, 0.0, 0.4, 0.85, -0.1), m: K(0.02, 0.1, 0.42, -0.25, 0.2, 0.95), f: K(-0.2, -0.16, 0.3, -0.6, -0.55, 0.55), twist: [26, -20], pitch: [-6, 10], height: 'high', side: 1 },
  // meio (horizontal)
  mr: { s: K(-0.28, 0.06, 0.02, -0.8, 0.35, 0.3), m: K(-0.06, 0.0, 0.42, 0.12, 0.06, 1), f: K(0.2, -0.02, 0.3, 0.8, -0.05, 0.55), twist: [-32, 24], pitch: [0, 4], height: 'mid', side: -1 },
  ml: { s: K(0.18, 0.06, 0.04, 0.8, 0.35, 0.3), m: K(0.0, 0.0, 0.42, -0.12, 0.06, 1), f: K(-0.26, -0.02, 0.3, -0.8, -0.05, 0.55), twist: [30, -24], pitch: [0, 4], height: 'mid', side: 1 },
  // baixo (ascendente)
  lr: { s: K(-0.26, -0.24, 0.04, -0.6, -0.6, 0.2), m: K(-0.06, -0.22, 0.4, 0.15, -0.3, 0.95), f: K(0.12, 0.18, 0.32, 0.5, 0.7, 0.4), twist: [-26, 20], pitch: [10, -4], height: 'low', side: -1 },
  ll: { s: K(0.16, -0.24, 0.04, 0.6, -0.6, 0.2), m: K(0.0, -0.22, 0.4, -0.15, -0.3, 0.95), f: K(-0.22, 0.18, 0.32, -0.5, 0.7, 0.4), twist: [24, -20], pitch: [10, -4], height: 'low', side: 1 },
  // vertical por cima da cabeça
  v: { s: K(-0.05, 0.34, 0.0, -0.05, 0.95, -0.2), m: K(-0.03, 0.14, 0.42, 0.0, 0.3, 0.95), f: K(-0.03, -0.26, 0.38, 0.0, -0.75, 0.66), twist: [-8, 6], pitch: [-10, 16], height: 'high', side: 0 },
};

/** Escolhe o corte pela inclinação da câmera e pelo lado. */
export function pickCut(pitch: number, side: -1 | 1): CutDir {
  if (pitch > 0.55) return 'v';
  if (pitch > 0.18) return side < 0 ? 'hr' : 'hl';
  if (pitch < -0.22) return side < 0 ? 'lr' : 'll';
  return side < 0 ? 'mr' : 'ml';
}

const _a = v3(), _b = v3(), _q = q4(), _q2 = q4(), _q3 = q4(), _up = v3(0, 0, 1);

function slerpDir(out: V3, a: V3, b: V3, t: number): V3 {
  qFromTo(_q, _up, a); qFromTo(_q2, _up, b);
  qSlerp(_q3, _q, _q2, t);
  return qRot(out, _q3, _up);
}

/** Direção da lâmina ao longo do corte, u em 0..1 (0 = armado, 0.5 = impacto, 1 = fim). */
function cutDir(out: V3, c: CutDef, u: number): V3 {
  return u < 0.5 ? slerpDir(out, c.s.d, c.m.d, u * 2) : slerpDir(out, c.m.d, c.f.d, (u - 0.5) * 2);
}
function cutPos(out: V3, c: CutDef, u: number): V3 {
  // Bézier quadrática passando por m em u = 0.5
  const ctrl = _b;
  vSet(ctrl, 2 * c.m.p.x - 0.5 * (c.s.p.x + c.f.p.x), 2 * c.m.p.y - 0.5 * (c.s.p.y + c.f.p.y), 2 * c.m.p.z - 0.5 * (c.s.p.z + c.f.p.z));
  const a = (1 - u) * (1 - u), b = 2 * u * (1 - u), cc = u * u;
  return vSet(out, a * c.s.p.x + b * ctrl.x + cc * c.f.p.x, a * c.s.p.y + b * ctrl.y + cc * c.f.p.y, a * c.s.p.z + b * ctrl.z + cc * c.f.p.z);
}

/** Pose da espada no corte em u. O gume aponta para a direção do movimento da lâmina. */
export function cutPose(out: SwordPose, c: CutDir, u: number): SwordPose {
  const def = CUTS[c];
  cutPos(out.p, def, u);
  cutDir(out.d, def, u);
  const du = 0.02;
  const u0 = clamp(u - du, 0, 1), u1 = clamp(u + du, 0, 1);
  cutDir(_a, def, u1);
  cutDir(_b, def, u0);
  vSub(out.e, _a, _b);
  // tira a componente ao longo da lâmina
  const k = out.e.x * out.d.x + out.e.y * out.d.y + out.e.z * out.d.z;
  vSet(out.e, out.e.x - out.d.x * k, out.e.y - out.d.y * k, out.e.z - out.d.z * k);
  const l = DM.hypot(out.e.x, out.e.y, out.e.z);
  if (l < 1e-5) vSet(out.e, 0, -1, 0); else vSet(out.e, out.e.x / l, out.e.y / l, out.e.z / l);
  return out;
}

/**
 * Giro do tronco no corte. Com o tempo cru do golpe (lead), o tronco abre primeiro e termina aos 70% do golpe, antes
 * da lâmina (que segue a curva lenta-rápida-lenta de cutPose): o peito puxa o braço. Sem lead é o tempo antigo,
 * usado para desenhar a espada (ver swingYaw em Combat).
 */
export function cutTwist(c: CutDir, s: number, lead = -1) {
  const d = CUTS[c];
  const t = lead >= 0 ? smoothstep(0, 0.7, lead) : smoothstep(0.2, 0.85, s);
  return { yaw: lerp(d.twist[0], d.twist[1], t), pitch: lerp(d.pitch[0], d.pitch[1], t) };
}

/** Distância da mão à ponta da espada longa (m): até aqui o armado da estocada é o mesmo. */
export const THRUST_LEN = 1.05;
/**
 * Lâmina mais longa que a espada longa (montante), por metro a mais: mãos mais recolhidas no armado (back) e a ponta
 * mais para dentro (aim). A lâmina comprida, armada na mesma linha, só chegava ao centro depois de passar do alvo: a
 * ~1,4 m a ponta corria pelo lado de fora, no braço esquerdo de quem está à frente.
 */
export const THRUST_LONG = { back: 0.5, aim: 0.3 };
/**
 * Armado saindo da guarda baixa: até `keys[0]` recolhe as mãos (a ponta recua das pernas de quem está à frente), até
 * `keys[1]` leva a ponta para a linha do centro já subindo (`rise` do caminho até a inclinação do armado), depois
 * termina de erguê-la.
 */
export const THRUST_WIND = { keys: [0.15, 0.5] as const, rise: 0.7 };

/** Estocada: recolhe e estende na altura dada (-1 baixo, 0 meio, 1 alto). u: 0 armado, 1 extensão máxima.
 *  len: da mão à ponta (m), muda só o armado das lâminas mais longas que a espada longa. */
export function thrustPose(out: SwordPose, height: number, u: number, half: boolean, len = THRUST_LEN): SwordPose {
  const y = clamp(height, -1, 1);
  const ty = y > 0 ? 0.2 * y + 0.02 : 0.24 * y;
  const s = smoothstep(0, 1, u);
  const x = clamp(len - THRUST_LEN, 0, 0.5);
  // a mão já sobe no armado: a ponta viaja quase reta na altura do alvo (estocada alta não sobe raspando o queixo)
  vSet(out.p, lerp(-0.12, -0.04, s), lerp(-0.06 + ty * 0.75, ty, s), lerp(0.02 - x * THRUST_LONG.back, half ? 0.5 : 0.66, s));
  // o peito inclina para a frente na estocada: a direção compensa para a ponta subir até o peito do alvo
  vSet(out.d, lerp(0.1 + x * THRUST_LONG.aim, 0.13, s), lerp(0.12, 0.3 + y * 0.28, s), 1);
  vNorm(out.d, out.d);
  vSet(out.e, 0, -1, 0);
  return out;
}

const _ch = newSwordPose(), _back = newSwordPose(), _mid = newSwordPose();
/**
 * Armado da estocada saindo de `from` (u 0..1, termina no armado de thrustPose). Da guarda de repouso (ponta baixa, para
 * fora): recolhe, traz a ponta para o centro subindo e então a ergue de vez. Subindo direto pelo lado de fora, a ponta de
 * uma espada longa a ~1,4 m entrava por baixo da mão esquerda do outro (que fica bem ali), ficava presa e a estocada só
 * raspava o antebraço.
 */
export function thrustWindPose(out: SwordPose, from: SwordPose, height: number, u: number, half: boolean, len = THRUST_LEN): SwordPose {
  const ch = thrustPose(_ch, height, 0, half, len);
  const f = from.d;
  // ponta já na altura do armado (meia-espada, guarda alta, combo): caminho direto
  if (f.y > ch.d.y - 0.15) return lerpSword(out, from, ch, smoothstep(0, 1, u));
  // recolhido: as mãos para trás, a direção de `from`
  lerpSword(_back, from, from, 0);
  _back.p.z = ch.p.z - 0.04;
  // no centro: a direção do armado no plano, subindo parte do caminho
  const cl = Math.sqrt(ch.d.x * ch.d.x + ch.d.z * ch.d.z) || 1;
  const my = lerp(f.y, ch.d.y, THRUST_WIND.rise), mh = Math.sqrt(Math.max(0, 1 - my * my));
  vSet(_mid.d, (ch.d.x / cl) * mh, my, (ch.d.z / cl) * mh);
  vSet(_mid.p, lerp(from.p.x, ch.p.x, 0.8), from.p.y, _back.p.z);
  vNorm(_mid.e, vSet(_mid.e, from.e.x + ch.e.x, from.e.y + ch.e.y, from.e.z + ch.e.z));
  const [k0, k1] = THRUST_WIND.keys;
  if (u < k0) return lerpSword(out, from, _back, smoothstep(0, 1, u / k0));
  if (u < k1) return lerpSword(out, _back, _mid, smoothstep(0, 1, (u - k0) / (k1 - k0)));
  return lerpSword(out, _mid, ch, smoothstep(0, 1, (u - k1) / (1 - k1)));
}

/** Guarda: alta (cobre cabeça), média, baixa; lado -1 direita, 1 esquerda (para onde vem o golpe).
 *  thrust: contra estocada a lâmina fecha a linha central (cruza na frente do rosto, do peito ou da virilha). */
export function guardPose(out: SwordPose, height: 'high' | 'mid' | 'low', side: number, thrust = false): SwordPose {
  if (thrust) {
    if (height === 'low') { vSet(out.p, -0.04, -0.24, 0.32); vSet(out.d, 0.22, -0.8, 0.5); vSet(out.e, 1, 0, 0.1); }
    else if (height === 'high') { vSet(out.p, -0.06, 0.02, 0.32); vSet(out.d, 0.3, 0.9, 0.3); vSet(out.e, 1, -0.2, 0); }
    else { vSet(out.p, -0.06, -0.14, 0.34); vSet(out.d, 0.26, 0.92, 0.28); vSet(out.e, 1, -0.2, 0); }
  } else if (height === 'high' && side === 0) {
    // golpe vertical: lâmina atravessada acima da testa, ponta para a esquerda
    vSet(out.p, -0.1, 0.42, 0.26); vSet(out.d, 0.95, 0.2, 0.15); vSet(out.e, 0, 1, 0.2);
  } else if (height === 'high') {
    // diagonal alto: mãos na altura do ombro do lado ameaçado, lâmina para cima e para fora (cobre cabeça e ombro)
    vSet(out.p, side * 0.18 - 0.04, 0.1, 0.3); vSet(out.d, side * 0.55, 0.8, 0.15); vSet(out.e, side, 0.2, 0.3);
  } else if (height === 'low') {
    // mãos baixas, ponta para baixo e para fora do lado ameaçado
    vSet(out.p, side * 0.1 - 0.04, -0.24, 0.3); vSet(out.d, side * 0.45, -0.6, 0.65); vSet(out.e, side, -0.3, 0);
  } else {
    // mãos na cintura do lado ameaçado, lâmina em pé um pouco para fora: cobre do quadril à cabeça
    vSet(out.p, side * 0.16 - 0.04, -0.25, 0.3); vSet(out.d, side * 0.35, 0.92, 0.12); vSet(out.e, side, 0, 0.35);
  }
  vNorm(out.d, out.d);
  // gume perpendicular à lâmina
  const k = out.e.x * out.d.x + out.e.y * out.d.y + out.e.z * out.d.z;
  vSet(out.e, out.e.x - out.d.x * k, out.e.y - out.d.y * k, out.e.z - out.d.z * k);
  vNorm(out.e, out.e);
  return out;
}

/** Mordschlag: segura pela lâmina; a cruz desce como martelo. d = da mão para a guarda. */
export function mordPose(out: SwordPose, u: number): SwordPose {
  // armado alto atrás; as mãos sobem e avançam até a altura da cabeça (impacto em u = 0,5 com a cruz à frente,
  // na altura do elmo do outro) e depois descem com a cruz cravada para baixo
  const h = u < 0.5 ? smoothstep(0, 1, u * 2) : 1;
  const l = u < 0.5 ? 0 : smoothstep(0, 1, (u - 0.5) * 2);
  const a = u < 0.5 ? lerp(-2.3, 0.08, h) : lerp(0.08, 1.0, l); // ângulo no plano sagital (0 = para a frente)
  vSet(out.d, 0.16, -DM.sin(a), DM.cos(a));
  vNorm(out.d, out.d);
  vSet(out.p, 0.02, u < 0.5 ? lerp(0.38, 0.26, h) : lerp(0.26, -0.02, l), u < 0.5 ? lerp(0.0, 0.44, h) : lerp(0.44, 0.38, l));
  vSet(out.e, 0, 0, 1);
  const k = out.e.x * out.d.x + out.e.y * out.d.y + out.e.z * out.d.z;
  vSet(out.e, out.e.x - out.d.x * k, out.e.y - out.d.y * k, out.e.z - out.d.z * k);
  if (DM.hypot(out.e.x, out.e.y, out.e.z) < 1e-4) vSet(out.e, 0, -1, 0);
  vNorm(out.e, out.e);
  return out;
}

export function newSwordPose(): SwordPose { return swordPose(v3(0, 0, 0.3), v3(0, 0, 1), v3(0, -1, 0)); }
