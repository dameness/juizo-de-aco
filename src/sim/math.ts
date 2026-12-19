// Matemática mínima da simulação (sem three.js). Objetos simples para poder serializar e rodar em Node.
import { DM } from './dmath.ts';
export interface V3 { x: number; y: number; z: number }
export interface Q4 { x: number; y: number; z: number; w: number }

export const v3 = (x = 0, y = 0, z = 0): V3 => ({ x, y, z });
export const q4 = (x = 0, y = 0, z = 0, w = 1): Q4 => ({ x, y, z, w });

export const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
export const DEG = Math.PI / 180;
export const wrapAngle = (a: number) => {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
};
export const approach = (v: number, target: number, maxDelta: number) =>
  v < target ? Math.min(v + maxDelta, target) : Math.max(v - maxDelta, target);

// ---------- V3 ----------
export function vSet(o: V3, x: number, y: number, z: number): V3 { o.x = x; o.y = y; o.z = z; return o; }
export function vCopy(o: V3, a: V3): V3 { o.x = a.x; o.y = a.y; o.z = a.z; return o; }
export function vClone(a: V3): V3 { return { x: a.x, y: a.y, z: a.z }; }
export function vAdd(o: V3, a: V3, b: V3): V3 { o.x = a.x + b.x; o.y = a.y + b.y; o.z = a.z + b.z; return o; }
export function vSub(o: V3, a: V3, b: V3): V3 { o.x = a.x - b.x; o.y = a.y - b.y; o.z = a.z - b.z; return o; }
export function vScale(o: V3, a: V3, s: number): V3 { o.x = a.x * s; o.y = a.y * s; o.z = a.z * s; return o; }
export function vAddScaled(o: V3, a: V3, b: V3, s: number): V3 { o.x = a.x + b.x * s; o.y = a.y + b.y * s; o.z = a.z + b.z * s; return o; }
export function vDot(a: V3, b: V3): number { return a.x * b.x + a.y * b.y + a.z * b.z; }
export function vCross(o: V3, a: V3, b: V3): V3 {
  const x = a.y * b.z - a.z * b.y, y = a.z * b.x - a.x * b.z, z = a.x * b.y - a.y * b.x;
  o.x = x; o.y = y; o.z = z; return o;
}
export function vLen(a: V3): number { return Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z); }
export function vLenSq(a: V3): number { return a.x * a.x + a.y * a.y + a.z * a.z; }
export function vDist(a: V3, b: V3): number { const dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z; return Math.sqrt(dx * dx + dy * dy + dz * dz); }
export function vDistXZ(a: V3, b: V3): number { const dx = a.x - b.x, dz = a.z - b.z; return Math.sqrt(dx * dx + dz * dz); }
export function vNorm(o: V3, a: V3): V3 {
  const l = Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z);
  if (l < 1e-9) { o.x = 0; o.y = 0; o.z = 0; return o; }
  o.x = a.x / l; o.y = a.y / l; o.z = a.z / l; return o;
}
export function vLerp(o: V3, a: V3, b: V3, t: number): V3 {
  o.x = a.x + (b.x - a.x) * t; o.y = a.y + (b.y - a.y) * t; o.z = a.z + (b.z - a.z) * t; return o;
}
export function vIsFinite(a: V3): boolean { return Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.z); }

// ---------- Quat ----------
export function qSet(o: Q4, x: number, y: number, z: number, w: number): Q4 { o.x = x; o.y = y; o.z = z; o.w = w; return o; }
export function qCopy(o: Q4, a: Q4): Q4 { o.x = a.x; o.y = a.y; o.z = a.z; o.w = a.w; return o; }
export function qClone(a: Q4): Q4 { return { x: a.x, y: a.y, z: a.z, w: a.w }; }
export function qIdentity(o: Q4): Q4 { o.x = 0; o.y = 0; o.z = 0; o.w = 1; return o; }
export function qMul(o: Q4, a: Q4, b: Q4): Q4 {
  const x = a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y;
  const y = a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x;
  const z = a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w;
  const w = a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z;
  o.x = x; o.y = y; o.z = z; o.w = w; return o;
}
export function qConj(o: Q4, a: Q4): Q4 { o.x = -a.x; o.y = -a.y; o.z = -a.z; o.w = a.w; return o; }
export function qNorm(o: Q4, a: Q4): Q4 {
  const l = Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z + a.w * a.w);
  if (l < 1e-12) return qIdentity(o);
  o.x = a.x / l; o.y = a.y / l; o.z = a.z / l; o.w = a.w / l; return o;
}
export function qDot(a: Q4, b: Q4): number { return a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w; }
/** Rotaciona v por q. */
export function qRot(o: V3, q: Q4, v: V3): V3 {
  const x = v.x, y = v.y, z = v.z;
  const qx = q.x, qy = q.y, qz = q.z, qw = q.w;
  const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
  o.x = x + qw * tx + qy * tz - qz * ty;
  o.y = y + qw * ty + qz * tx - qx * tz;
  o.z = z + qw * tz + qx * ty - qy * tx;
  return o;
}
export function qFromAxisAngle(o: Q4, ax: number, ay: number, az: number, angle: number): Q4 {
  const h = angle * 0.5, s = DM.sin(h);
  o.x = ax * s; o.y = ay * s; o.z = az * s; o.w = DM.cos(h); return o;
}
export function qFromYaw(o: Q4, yaw: number): Q4 { return qFromAxisAngle(o, 0, 1, 0, yaw); }
/** Euler em radianos, ordem Y (yaw) * X (pitch) * Z (roll) aplicada como q = qy*qx*qz. */
export function qFromEulerYXZ(o: Q4, x: number, y: number, z: number): Q4 {
  const cx = DM.cos(x / 2), sx = DM.sin(x / 2);
  const cy = DM.cos(y / 2), sy = DM.sin(y / 2);
  const cz = DM.cos(z / 2), sz = DM.sin(z / 2);
  o.x = sx * cy * cz + cx * sy * sz;
  o.y = cx * sy * cz - sx * cy * sz;
  o.z = cx * cy * sz - sx * sy * cz;
  o.w = cx * cy * cz + sx * sy * sz;
  return o;
}
export function qSlerp(o: Q4, a: Q4, b: Q4, t: number): Q4 {
  let bx = b.x, by = b.y, bz = b.z, bw = b.w;
  let cos = a.x * bx + a.y * by + a.z * bz + a.w * bw;
  if (cos < 0) { cos = -cos; bx = -bx; by = -by; bz = -bz; bw = -bw; }
  let k0: number, k1: number;
  if (cos > 0.9995) { k0 = 1 - t; k1 = t; }
  else {
    const th = DM.acos(cos), s = DM.sin(th);
    k0 = DM.sin((1 - t) * th) / s; k1 = DM.sin(t * th) / s;
  }
  o.x = a.x * k0 + bx * k1; o.y = a.y * k0 + by * k1; o.z = a.z * k0 + bz * k1; o.w = a.w * k0 + bw * k1;
  return qNorm(o, o);
}
/** Rotação mínima que leva o vetor unitário a ao vetor unitário b. */
export function qFromTo(o: Q4, a: V3, b: V3): Q4 {
  const d = a.x * b.x + a.y * b.y + a.z * b.z;
  if (d < -0.999999) {
    // 180 graus: eixo qualquer perpendicular
    let ax = 0, ay = -a.z, az = a.y;
    if (ay * ay + az * az < 1e-6) { ax = a.z; ay = 0; az = -a.x; }
    const l = Math.sqrt(ax * ax + ay * ay + az * az);
    o.x = ax / l; o.y = ay / l; o.z = az / l; o.w = 0; return o;
  }
  o.x = a.y * b.z - a.z * b.y; o.y = a.z * b.x - a.x * b.z; o.z = a.x * b.y - a.y * b.x; o.w = 1 + d;
  return qNorm(o, o);
}
/** Base ortonormal (x,y,z colunas) para quaternion. */
export function qFromBasis(o: Q4, xx: number, xy: number, xz: number, yx: number, yy: number, yz: number, zx: number, zy: number, zz: number): Q4 {
  // matriz com colunas X=(xx,xy,xz), Y=(yx,yy,yz), Z=(zx,zy,zz)
  const m00 = xx, m10 = xy, m20 = xz, m01 = yx, m11 = yy, m21 = yz, m02 = zx, m12 = zy, m22 = zz;
  const tr = m00 + m11 + m22;
  if (tr > 0) {
    const s = 0.5 / Math.sqrt(tr + 1);
    o.w = 0.25 / s; o.x = (m21 - m12) * s; o.y = (m02 - m20) * s; o.z = (m10 - m01) * s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    o.w = (m21 - m12) / s; o.x = 0.25 * s; o.y = (m01 + m10) / s; o.z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    o.w = (m02 - m20) / s; o.x = (m01 + m10) / s; o.y = 0.25 * s; o.z = (m12 + m21) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    o.w = (m10 - m01) / s; o.x = (m02 + m20) / s; o.y = (m12 + m21) / s; o.z = 0.25 * s;
  }
  return qNorm(o, o);
}
/**
 * O mesmo que qFromBasis, com as colunas como vetores. Nove números passados a uma função que o V8 não embute viram nove
 * objetos no heap por chamada (a IK chama isto ~10 vezes por cavaleiro por passo): era a maior fonte de lixo da animação.
 * A conta é a mesma, número a número.
 */
export function qFromBasisV(o: Q4, X: V3, Y: V3, Z: V3): Q4 {
  const m00 = X.x, m10 = X.y, m20 = X.z, m01 = Y.x, m11 = Y.y, m21 = Y.z, m02 = Z.x, m12 = Z.y, m22 = Z.z;
  const tr = m00 + m11 + m22;
  if (tr > 0) {
    const s = 0.5 / Math.sqrt(tr + 1);
    o.w = 0.25 / s; o.x = (m21 - m12) * s; o.y = (m02 - m20) * s; o.z = (m10 - m01) * s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    o.w = (m21 - m12) / s; o.x = 0.25 * s; o.y = (m01 + m10) / s; o.z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    o.w = (m02 - m20) / s; o.x = (m01 + m10) / s; o.y = 0.25 * s; o.z = (m12 + m21) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    o.w = (m10 - m01) / s; o.x = (m02 + m20) / s; o.y = (m12 + m21) / s; o.z = 0.25 * s;
  }
  return qNorm(o, o);
}
const _lx = v3(), _ly = v3(), _lz = v3();
/** Quaternion cujo +Z local aponta para `fwd` e cujo +Y local fica o mais perto possível de `up`. */
export function qLook(o: Q4, fwd: V3, up: V3): Q4 {
  vNorm(_lz, fwd);
  vCross(_lx, up, _lz);
  if (vLenSq(_lx) < 1e-8) { vCross(_lx, Math.abs(_lz.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 }, _lz); }
  vNorm(_lx, _lx);
  vCross(_ly, _lz, _lx);
  return qFromBasisV(o, _lx, _ly, _lz);
}
/** Vetor de rotação (eixo * ângulo) de q, com o menor ângulo. */
export function qToRotVec(o: V3, q: Q4): V3 {
  let x = q.x, y = q.y, z = q.z, w = q.w;
  if (w < 0) { x = -x; y = -y; z = -z; w = -w; }
  const s = Math.sqrt(x * x + y * y + z * z);
  if (s < 1e-9) { o.x = 2 * x; o.y = 2 * y; o.z = 2 * z; return o; }
  const ang = 2 * DM.atan2(s, w);
  o.x = (x / s) * ang; o.y = (y / s) * ang; o.z = (z / s) * ang; return o;
}
export function qAngle(a: Q4, b: Q4): number {
  const d = Math.abs(qDot(a, b));
  return 2 * DM.acos(Math.min(1, d));
}
/** Twist de q em torno do eixo unitário (decomposição swing-twist). Retorna o ângulo de twist. */
export function qTwistAngle(q: Q4, axis: V3): number {
  const p = q.x * axis.x + q.y * axis.y + q.z * axis.z;
  let ang = 2 * DM.atan2(p, q.w);
  return wrapAngle(ang);
}
export function qIsFinite(q: Q4): boolean { return Number.isFinite(q.x) && Number.isFinite(q.y) && Number.isFinite(q.z) && Number.isFinite(q.w); }
/** Yaw (em torno de Y) do vetor +Z rotacionado por q. */
const _yf = v3(), _z1: V3 = { x: 0, y: 0, z: 1 };
export function qYaw(q: Q4): number {
  const f = qRot(_yf, q, _z1);
  return DM.atan2(f.x, f.z);
}
export function yawDir(o: V3, yaw: number): V3 { o.x = DM.sin(yaw); o.y = 0; o.z = DM.cos(yaw); return o; }

// ---------- Geometria ----------
/** Distância ao quadrado entre segmentos [p1,q1] e [p2,q2]; retorna s,t em out. */
export function segSegDistSq(p1: V3, q1: V3, p2: V3, q2: V3, out: { s: number; t: number }): number {
  const d1x = q1.x - p1.x, d1y = q1.y - p1.y, d1z = q1.z - p1.z;
  const d2x = q2.x - p2.x, d2y = q2.y - p2.y, d2z = q2.z - p2.z;
  const rx = p1.x - p2.x, ry = p1.y - p2.y, rz = p1.z - p2.z;
  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;
  let s: number, t: number;
  if (a <= 1e-12 && e <= 1e-12) { s = 0; t = 0; }
  else if (a <= 1e-12) { s = 0; t = clamp(f / e, 0, 1); }
  else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= 1e-12) { t = 0; s = clamp(-c / a, 0, 1); }
    else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const den = a * e - b * b;
      s = den !== 0 ? clamp((b * f - c * e) / den, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = clamp(-c / a, 0, 1); }
      else if (t > 1) { t = 1; s = clamp((b - c) / a, 0, 1); }
    }
  }
  out.s = s; out.t = t;
  const cx = p1.x + d1x * s - (p2.x + d2x * t);
  const cy = p1.y + d1y * s - (p2.y + d2y * t);
  const cz = p1.z + d1z * s - (p2.z + d2z * t);
  return cx * cx + cy * cy + cz * cz;
}
/** Ponto mais próximo no segmento [a,b] de p; retorna o parâmetro t. */
export function closestOnSegT(p: V3, a: V3, b: V3): number {
  const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
  const l = abx * abx + aby * aby + abz * abz;
  if (l < 1e-12) return 0;
  return clamp(((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / l, 0, 1);
}
