// Escalar e pular obstáculos: Espaço olhando para um obstáculo baixo (até 2 m) sobe nele, ou passa por cima se ele
// for fino (cerca, mureta). Em campo livre o Espaço continua sendo a cambalhota. Decidido na sim a partir do mesmo
// InputFrame (online fica determinístico): raios e a cápsula do cavaleiro contra as caixas estáticas do mapa.
import climbJson from '../../../data/climb.json' with { type: 'json' };
import { DEG } from '../math.ts';
import { DM } from '../dmath.ts';
import { newRayQ, type PhysicsWorld } from '../physics/jolt.ts';
import { widenNumbers } from '../shapes.ts';
import type { InputFrame } from '../input.ts';
import type { Knight } from './knight.ts';

export const CLIMB = climbJson;
const COS_FACE = DM.cos(CLIMB.facingDeg * DEG);
/** raio da cápsula do cavaleiro (knight.ts) */
const R = 0.3;
/** altura do raio da canela: logo abaixo da altura mínima (o degrau até 0,38 m a cápsula sobe andando) */
const KNEE = CLIMB.minHeight - 0.02;
/** folga da cápsula acima do chão nas consultas (encostada no chão contaria como colisão) */
const LIFT = 0.04;

/** O que a sondagem achou e o caminho do movimento (mundo). */
export interface ClimbPlan {
  /** passa por cima (obstáculo fino) em vez de subir e ficar em cima */
  vault: boolean;
  /** altura do obstáculo acima dos pés, duração (s) e fôlego */
  h: number; dur: number; cost: number;
  /** encostado ao obstáculo (de onde sobe) */
  sx: number; sy: number; sz: number;
  /** borda onde as mãos apoiam (y = topo) */
  ex: number; ey: number; ez: number;
  /** onde os pés chegam */
  lx: number; ly: number; lz: number;
  /** rumo de frente para o obstáculo */
  yaw: number;
}

export function newClimbPlan(): ClimbPlan {
  const p: ClimbPlan = { vault: false, h: 0, dur: 0, cost: 0, sx: 0, sy: 0, sz: 0, ex: 0, ey: 0, ez: 0, lx: 0, ly: 0, lz: 0, yaw: 0 };
  widenNumbers(p);
  return p;
}

/** Altura máxima com esse peso: sobrecarregado (bolsa cheia sobre a placa) não sobe muro alto. */
export function climbMax(weight: number): number {
  return CLIMB.maxHeight - Math.max(0, weight - CLIMB.overloadFrom) * CLIMB.overloadCut;
}

/** Espaço vira escalada só sem direção ou andando para a frente (rolar para o lado/para trás continua rolando). */
export function climbWanted(k: Knight, input: InputFrame): boolean {
  const mx = input.moveX, mz = input.moveZ, l = DM.hypot(mx, mz);
  if (l < 0.2) return true;
  const cy = DM.cos(input.yaw), sy = DM.sin(input.yaw);
  const wx = sy * mz - cy * mx, wz = cy * mz + sy * mx;
  return (wx * DM.sin(k.yaw) + wz * DM.cos(k.yaw)) / l > 0.4;
}

const _r = newRayQ();
const _fit = { x: 0, y: 0, z: 0 };
widenNumbers(_r); widenNumbers(_fit);

function cast(ph: PhysicsWorld, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): boolean {
  _r.ox = ox; _r.oy = oy; _r.oz = oz; _r.dx = dx; _r.dy = dy; _r.dz = dz;
  return ph.castStatic(_r);
}

function fits(k: Knight, x: number, y: number, z: number): boolean {
  _fit.x = x; _fit.y = y + LIFT; _fit.z = z;
  return k.host.phys.fitsStatic(k.char.GetShape(), _fit);
}

/**
 * Há o que escalar à frente de k (rumo do corpo)? Preenche `out` e devolve true. Só caixas estáticas do mapa
 * (paredes, carroças, caixotes, cercas, poço), nunca o terreno nem troncos; até ~1 m à frente, de frente (35°),
 * com o topo entre 0,42 m e 2 m acima dos pés, espaço em cima (ou atrás, para pular), sem teto e dentro da área de jogo.
 */
export function probeClimb(k: Knight, out: ClimbPlan): boolean {
  const ph = k.host.phys, p = k.pos;
  const fx = DM.sin(k.yaw), fz = DM.cos(k.yaw);
  const rx = fz, rz = -fx;
  const y0 = p.y + KNEE, L = CLIMB.reach;
  // 1. canela: alguma caixa do mapa logo à frente?
  if (!cast(ph, p.x, y0, p.z, fx * L, 0, fz * L) || !ph.staticBoxes.has(_r.body)) return false;
  const cx = p.x + fx * L * _r.f, cz = p.z + fz * L * _r.f;
  // 2. a face (dois raios ao lado): rumo de frente para ela
  const L2 = L + 0.35;
  let ax = 0, az = 0, bx = 0, bz = 0;
  const hitA = cast(ph, p.x - rx * 0.2, y0, p.z - rz * 0.2, fx * L2, 0, fz * L2);
  if (hitA) { ax = p.x - rx * 0.2 + fx * L2 * _r.f; az = p.z - rz * 0.2 + fz * L2 * _r.f; }
  const hitB = cast(ph, p.x + rx * 0.2, y0, p.z + rz * 0.2, fx * L2, 0, fz * L2);
  if (hitB) { bx = p.x + rx * 0.2 + fx * L2 * _r.f; bz = p.z + rz * 0.2 + fz * L2 * _r.f; }
  let tx: number, tz: number;
  if (hitA && hitB) { tx = bx - ax; tz = bz - az; } else if (hitA) { tx = cx - ax; tz = cz - az; } else if (hitB) { tx = bx - cx; tz = bz - cz; } else return false;
  const tl = DM.hypot(tx, tz);
  if (tl < 1e-3) return false;
  // normal da face apontando para o cavaleiro; u = para dentro do obstáculo
  let nx = -tz / tl, nz = tx / tl;
  if (nx * fx + nz * fz > 0) { nx = -nx; nz = -nz; }
  if (-(nx * fx + nz * fz) < COS_FACE) return false;
  const ux = -nx, uz = -nz;
  // 3. topo junto à borda (o raio que nasce dentro de uma caixa acerta já no começo: alto demais)
  const hMax = climbMax(k.weight);
  if (hMax < CLIMB.minHeight) return false;
  const yTop0 = p.y + hMax + 0.35, down = yTop0 - (y0 - 0.05);
  if (!cast(ph, cx + ux * 0.12, yTop0, cz + uz * 0.12, 0, -down, 0) || _r.f < 1e-4) return false;
  const top = yTop0 - down * _r.f, h = top - p.y;
  if (h < CLIMB.minHeight || h > hMax) return false;
  // 4. cabe em cima (fundo bastante) ou é fino: passa por cima
  const deep = cast(ph, cx + ux * CLIMB.ledgeDepth, top + 0.3, cz + uz * CLIMB.ledgeDepth, 0, -0.6, 0) && Math.abs(top + 0.3 - 0.6 * _r.f - top) < 0.2;
  let lx: number, lz: number, ly: number, th = 0;
  if (deep) {
    lx = cx + ux * (R + 0.12); lz = cz + uz * (R + 0.12);
    ly = cast(ph, lx, top + 0.3, lz, 0, -0.6, 0) ? top + 0.3 - 0.6 * _r.f : top;
  } else {
    // espessura: de trás para a frente, logo abaixo do topo
    const back = 1.4;
    if (!cast(ph, cx + ux * back, top - 0.12, cz + uz * back, -ux * back, 0, -uz * back)) return false;
    th = back * (1 - _r.f);
    if (th < 0.02 || th > CLIMB.vaultMaxThick) return false;
    lx = cx + ux * (th + R + 0.15); lz = cz + uz * (th + R + 0.15);
    const fall = top + 0.3 - (p.y - CLIMB.vaultDrop);
    if (!cast(ph, lx, top + 0.3, lz, 0, -fall, 0)) return false;
    ly = top + 0.3 - fall * _r.f;
  }
  // 5. não sai da área de jogo (muralha do pátio, cerca da liça, fogo do battle royale)
  if (k.host.climbOk && !k.host.climbOk(k, lx, lz)) return false;
  // 6. a cápsula passa: encostada ao subir (sem teto), por cima e onde chega
  const sx = cx - ux * (R + 0.06), sz = cz - uz * (R + 0.06);
  if (!fits(k, sx, top, sz)) return false;
  if (deep) { if (!fits(k, lx, ly, lz)) return false; }
  else if (!fits(k, cx + ux * th * 0.5, top, cz + uz * th * 0.5) || !fits(k, lx, top, lz) || !fits(k, lx, ly, lz)) return false;
  const w = k.weight, T = deep ? CLIMB.climbTime : CLIMB.vaultTime, S = CLIMB.stamina;
  out.vault = !deep; out.h = h;
  out.dur = T[0] + T[1] * h + T[2] * w;
  out.cost = S[0] + S[1] * h + S[2] * w;
  out.sx = sx; out.sy = p.y; out.sz = sz;
  out.ex = cx; out.ey = top; out.ez = cz;
  out.lx = lx; out.ly = ly; out.lz = lz;
  out.yaw = DM.atan2(ux, uz);
  return true;
}
