// Trigonometria e exponenciais determinísticas para a sim.
// Math.sin/cos/atan2/exp/pow/hypot são "aproximados pela implementação" no JavaScript: Chrome (V8), Firefox
// (SpiderMonkey) e o Node do servidor podem discordar no último bit, e num ragdoll esse bit vira outra luta
// em segundos (o online dessincroniza). Aqui só entram + - * / sqrt floor round, que são exatos (IEEE 754) em
// qualquer motor. Polinômios do fdlibm (os mesmos que os navegadores usam), erro de ~1e-16.
// Regra (teste em fundacao.test.ts): src/sim e src/game usam DM.sin etc., nunca Math.sin.

const PIO2_1 = 1.57079632673412561417e+00; // primeiros 33 bits de pi/2
const PIO2_1T = 6.07710050650619224932e-11; // pi/2 - PIO2_1
const INV_PIO2 = 6.36619772367581382433e-01;
const PI = 3.141592653589793;

// Lixo de memória: no V8, um número passado a (ou devolvido por) uma função que ele não embute no chamador vira um
// objeto no heap. sin/cos/atan2 são chamados centenas de vezes por passo de funções enormes, que esgotam o orçamento
// de embutir: antes, sin embutido levava kSin/kCos/reduce como chamadas de verdade (um objeto por número em cada uma).
// Agora cada uma é uma casca pequena e o corpo (xxxIO) não chama nada com números soltos: lê e devolve em campos de um
// objeto fixo. As contas são as mesmas, na mesma ordem (bit a bit).
const sio = { x: 0, r: 0 }, cio = { x: 0, r: 0 }, aio = { x: 0, r: 0 }, a2io = { y: 0, x: 0, r: 0 };

/** sio.r = sin(sio.x). kSin/kCos do fdlibm escritos no lugar: quadrante 0 sin, 1 cos, 2 -sin, 3 -cos. */
function sinIO(): void {
  const x = sio.x;
  if (x !== x || x === Infinity || x === -Infinity) { sio.r = NaN; return; }
  let r = x, q = 0;
  if (!(x > -0.7853981633974483 && x < 0.7853981633974483)) {
    const k = Math.round(x * INV_PIO2);
    q = ((k % 4) + 4) % 4;
    r = x - k * PIO2_1 - k * PIO2_1T;
  }
  const z = r * r;
  let v: number;
  if (q === 0 || q === 2) {
    v = r + r * z * (-1.66666666666666324348e-01 + z * (8.33333333332248946124e-03 + z * (-1.98412698298579493134e-04
      + z * (2.75573137070700676789e-06 + z * (-2.50507602534068634195e-08 + z * 1.58969099521155010221e-10)))));
  } else {
    v = 1 - 0.5 * z + z * z * (4.16666666666666019037e-02 + z * (-1.38888888888741095749e-03 + z * (2.48015872894767294178e-05
      + z * (-2.75573143513906633035e-07 + z * (2.08757232129817482790e-09 + z * -1.13596475577881948265e-11)))));
  }
  sio.r = q >= 2 ? -v : v;
}
/** cio.r = cos(cio.x): quadrante 0 cos, 1 -sin, 2 -cos, 3 sin. */
function cosIO(): void {
  const x = cio.x;
  if (x !== x || x === Infinity || x === -Infinity) { cio.r = NaN; return; }
  let r = x, q = 0;
  if (!(x > -0.7853981633974483 && x < 0.7853981633974483)) {
    const k = Math.round(x * INV_PIO2);
    q = ((k % 4) + 4) % 4;
    r = x - k * PIO2_1 - k * PIO2_1T;
  }
  const z = r * r;
  let v: number;
  if (q === 0 || q === 2) {
    v = 1 - 0.5 * z + z * z * (4.16666666666666019037e-02 + z * (-1.38888888888741095749e-03 + z * (2.48015872894767294178e-05
      + z * (-2.75573143513906633035e-07 + z * (2.08757232129817482790e-09 + z * -1.13596475577881948265e-11)))));
  } else {
    v = r + r * z * (-1.66666666666666324348e-01 + z * (8.33333333332248946124e-03 + z * (-1.98412698298579493134e-04
      + z * (2.75573137070700676789e-06 + z * (-2.50507602534068634195e-08 + z * 1.58969099521155010221e-10)))));
  }
  cio.r = q === 1 || q === 2 ? -v : v;
}

export function sin(x: number): number { sio.x = x; sinIO(); return sio.r; }
export function cos(x: number): number { cio.x = x; cosIO(); return cio.r; }

/** sin e cos de x de uma vez, em o (mesmas contas de sin e cos): devolver dois números num objeto fixo não aloca. */
export function sincos(x: number, o: { s: number; c: number }): void {
  o.s = sin(x); o.c = cos(x);
}
/** sincos com o ângulo também no objeto (o.a): nenhum número solto passa pela chamada. */
export function sinCosOf(o: { a: number; s: number; c: number }): void {
  const x = o.a;
  o.s = sin(x); o.c = cos(x);
}

const ATANHI = [4.63647609000806093515e-01, 7.85398163397448278999e-01, 9.82793723247329054082e-01, 1.57079632679489655800e+00];
const ATANLO = [2.26987774529616870924e-17, 3.06161699786838301793e-17, 1.39033110312309984516e-17, 6.12323399573676603587e-17];
const AT = [3.33333333333329318027e-01, -1.99999999998764832476e-01, 1.42857142725034663711e-01, -1.11111104054623557880e-01,
  9.09088713343650656196e-02, -7.69187620504482999495e-02, 6.66107313738753120669e-02, -5.83357013379057348645e-02,
  4.97687799461593236017e-02, -3.65315727442169155270e-02, 1.62858201153657823623e-02];

export function atan(x: number): number { aio.x = x; atanIO(); return aio.r; }
/** aio.r = atan(aio.x) */
function atanIO(): void {
  const x0 = aio.x;
  if (x0 !== x0) { aio.r = NaN; return; }
  const neg = x0 < 0;
  let x = neg ? -x0 : x0;
  if (x >= 7.378697629483821e19) { aio.r = neg ? -ATANHI[3] - ATANLO[3] : ATANHI[3] + ATANLO[3]; return; }
  let id = -1;
  if (x >= 0.4375) {
    if (x < 1.1875) {
      if (x < 0.6875) { id = 0; x = (2 * x - 1) / (2 + x); } else { id = 1; x = (x - 1) / (x + 1); }
    } else if (x < 2.4375) { id = 2; x = (x - 1.5) / (1 + 1.5 * x); } else { id = 3; x = -1 / x; }
  }
  const z = x * x, w = z * z;
  const s1 = z * (AT[0] + w * (AT[2] + w * (AT[4] + w * (AT[6] + w * (AT[8] + w * AT[10])))));
  const s2 = w * (AT[1] + w * (AT[3] + w * (AT[5] + w * (AT[7] + w * AT[9]))));
  let r: number;
  if (id < 0) r = x - x * (s1 + s2);
  else r = ATANHI[id] - ((x * (s1 + s2) - ATANLO[id]) - x);
  aio.r = neg ? -r : r;
}

export function atan2(y: number, x: number): number { a2io.y = y; a2io.x = x; atan2IO(); return a2io.r; }
/** a2io.r = atan2(a2io.y, a2io.x) */
function atan2IO(): void {
  const y = a2io.y, x = a2io.x;
  let r: number;
  if (x !== x || y !== y) r = NaN;
  else if (x === 0) r = y > 0 ? PI / 2 : y < 0 ? -PI / 2 : 0;
  else if (x === Infinity) r = y === Infinity ? PI / 4 : y === -Infinity ? -PI / 4 : (y < 0 ? -0 : 0);
  else if (x === -Infinity) r = y === Infinity ? 3 * PI / 4 : y === -Infinity ? -3 * PI / 4 : (y < 0 ? -PI : PI);
  else if (y === Infinity) r = PI / 2;
  else if (y === -Infinity) r = -PI / 2;
  else {
    aio.x = y / x; atanIO();
    const a = aio.r;
    r = x > 0 ? a : y < 0 ? a - PI : a + PI;
  }
  a2io.r = r;
}

export function asin(x: number): number { return atan2(x, Math.sqrt((1 - x) * (1 + x))); }
export function acos(x: number): number { return atan2(Math.sqrt((1 - x) * (1 + x)), x); }

// ---- exp / log / pow ----
const F64 = new Float64Array(1);
const U32 = new Uint32Array(F64.buffer);
const HI = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1 ? 1 : 0; // palavra alta (little-endian = 1)

/** 2^k exato (k inteiro) */
function pow2(k: number): number {
  if (k > 1023) return pow2(1023) * pow2(k - 1023);
  if (k < -1022) return pow2(-1022) * pow2(k + 1022);
  U32[HI] = (k + 1023) << 20; U32[1 - HI] = 0;
  return F64[0];
}

const LN2_HI = 6.93147180369123816490e-01, LN2_LO = 1.90821492927058770002e-10, INV_LN2 = 1.44269504088896338700e+00;

export function exp(x: number): number {
  if (x !== x) return NaN;
  if (x > 709.782712893384) return Infinity;
  if (x < -745.1332191019411) return 0;
  const k = Math.round(x * INV_LN2);
  const hi = x - k * LN2_HI, lo = k * LN2_LO, r = hi - lo;
  const t = r * r;
  const c = r - t * (1.66666666666666019037e-01 + t * (-2.77777777770155933842e-03 + t * (6.61375632143793436117e-05
    + t * (-1.65339022054652515390e-06 + t * 4.13813679705723846039e-08))));
  const y = 1 - ((lo - (r * c) / (2 - c)) - hi);
  return y * pow2(k);
}

export function log(x: number): number {
  if (x !== x || x < 0) return NaN;
  if (x === 0) return -Infinity;
  if (x === Infinity) return Infinity;
  let k = 0;
  if (x < 2.2250738585072014e-308) { x *= 18014398509481984; k = -54; } // subnormal: 2^54
  F64[0] = x;
  const hx = U32[HI];
  k += ((hx >>> 20) & 0x7ff) - 1023;
  U32[HI] = (hx & 0x000fffff) | 0x3ff00000; // mantissa em [1, 2)
  let m = F64[0];
  if (m > 1.4142135623730951) { m *= 0.5; k++; }
  const f = m - 1;
  const s = f / (2 + f), z = s * s, w = z * z;
  const t1 = w * (3.999999999940941908e-01 + w * (2.222219843214978396e-01 + w * 1.531383769920937332e-01));
  const t2 = z * (6.666666666666735130e-01 + w * (2.857142874366239149e-01 + w * (1.818357216161805012e-01 + w * 1.479819860511658591e-01)));
  const R = t1 + t2, hfsq = 0.5 * f * f;
  return k * LN2_HI - ((hfsq - (s * (hfsq + R) + k * LN2_LO)) - f);
}

export function pow(x: number, y: number): number {
  if (y === 0) return 1;
  if (y === 1) return x;
  if (y === 2) return x * x;
  if (y === 0.5 && x >= 0) return Math.sqrt(x);
  if (x !== x || y !== y) return NaN;
  if (x === 0) return y > 0 ? 0 : Infinity;
  if (x < 0) {
    if (Math.floor(y) !== y) return NaN;
    const v = exp(y * log(-x));
    return Math.floor(y / 2) * 2 === y ? v : -v;
  }
  return exp(y * log(x));
}

export function hypot(a: number, b: number, c = 0): number { return Math.sqrt(a * a + b * b + c * c); }

/** Tudo junto, para trocar Math.x por DM.x. */
export const DM = { sin, cos, sincos, sinCosOf, atan, atan2, asin, acos, exp, log, pow, hypot } as const;
