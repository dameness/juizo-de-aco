// Blocos de DSP puros (sem Web Audio): rodam no browser e no Node (prévias WAV e testes).

/** PRNG determinístico (variações reprodutíveis). */
export function rng(seed: number) {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export type Rand = ReturnType<typeof rng>;

/** Biquad (RBJ). */
export class Biquad {
  private b0 = 1; private b1 = 0; private b2 = 0; private a1 = 0; private a2 = 0;
  private x1 = 0; private x2 = 0; private y1 = 0; private y2 = 0;
  readonly sr: number;
  constructor(sr: number) { this.sr = sr; }
  set(type: 'lp' | 'hp' | 'bp' | 'peak' | 'notch', f: number, q: number, gainDb = 0): this {
    const w = (2 * Math.PI * Math.min(f, this.sr * 0.45)) / this.sr;
    const cw = Math.cos(w), sw = Math.sin(w), al = sw / (2 * q);
    let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
    switch (type) {
      case 'lp': b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = b0; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; break;
      case 'hp': b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = b0; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; break;
      case 'bp': b0 = al; b1 = 0; b2 = -al; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; break;
      case 'notch': b0 = 1; b1 = -2 * cw; b2 = 1; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; break;
      default: {
        const A = Math.pow(10, gainDb / 40);
        b0 = 1 + al * A; b1 = -2 * cw; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cw; a2 = 1 - al / A;
      }
    }
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = a1 / a0; this.a2 = a2 / a0;
    return this;
  }
  run(x: number): number {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
    return y;
  }
}

/** Passa-baixa de um polo. */
export class OnePole {
  private y = 0; private k = 0;
  readonly sr: number;
  constructor(sr: number, f = 1000) { this.sr = sr; this.setF(f); }
  setF(f: number) { this.k = 1 - Math.exp((-2 * Math.PI * f) / this.sr); return this; }
  run(x: number) { this.y += this.k * (x - this.y); return this.y; }
}

/** Senoide amortecida por recorrência (barata): modo de vibração de metal, sino, corpo. */
export function addMode(out: Float32Array, sr: number, start: number, f: number, amp: number, decay: number, phase = 0) {
  if (f >= sr * 0.48) return;
  const w = (2 * Math.PI * f) / sr;
  const r = Math.exp(-1 / (decay * sr));
  const c = 2 * Math.cos(w) * r, r2 = r * r;
  let y1 = Math.sin(phase) * amp, y2 = Math.sin(phase - w) * amp / r;
  const n = Math.min(out.length, start + Math.ceil(decay * sr * 7));
  for (let i = start; i < n; i++) {
    const y = c * y1 - r2 * y2;
    out[i] += y1;
    y2 = y1; y1 = y;
  }
}

/** Ruído filtrado em faixa com envelope (ataque, queda exponencial). */
export function addNoiseBurst(out: Float32Array, sr: number, start: number, dur: number, f: number, q: number, amp: number, R: Rand, attack = 0.002, type: 'bp' | 'lp' | 'hp' = 'bp') {
  const bq = new Biquad(sr).set(type, f, q);
  const n = Math.min(out.length - start, Math.ceil(dur * sr));
  const na = Math.max(1, attack * sr);
  const k = Math.exp(-5 / Math.max(1, n));
  let e = 1;
  for (let i = 0; i < n; i++) {
    const a = i < na ? i / na : (e *= k);
    out[start + i] += bq.run(R() * 2 - 1) * amp * a;
  }
}

/** Normaliza o pico. */
export function normalize(x: Float32Array, peak = 0.9): Float32Array {
  let m = 0;
  for (let i = 0; i < x.length; i++) m = Math.max(m, Math.abs(x[i]));
  if (m > 1e-9) { const g = peak / m; for (let i = 0; i < x.length; i++) x[i] *= g; }
  return x;
}

/** Saturação suave. */
export function softClip(x: Float32Array, drive: number) {
  const k = Math.tanh(drive);
  for (let i = 0; i < x.length; i++) x[i] = Math.tanh(x[i] * drive) / k;
}

/** Fade nas pontas (sem estalo). */
export function fadeEdges(x: Float32Array, sr: number, inS = 0.002, outS = 0.02) {
  const a = Math.min(x.length, Math.round(inS * sr)), b = Math.min(x.length, Math.round(outS * sr));
  for (let i = 0; i < a; i++) x[i] *= i / a;
  for (let i = 0; i < b; i++) x[x.length - 1 - i] *= i / b;
}

/** Interpolação por pontos [t, v] (t em 0..1). */
export function curve(pts: [number, number][], t: number): number {
  if (t <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (t <= pts[i][0]) {
      // sem desestruturar: roda por amostra e o iterador alocava (centenas de MB por minuto de luta)
      const a = pts[i - 1], b = pts[i], t0 = a[0], v0 = a[1], t1 = b[0], v1 = b[1];
      const u = (t - t0) / (t1 - t0);
      const s = u * u * (3 - 2 * u);
      return v0 + (v1 - v0) * s;
    }
  }
  return pts[pts.length - 1][1];
}

/** Escreve WAV PCM 16-bit mono (prévias). */
export function wav(x: Float32Array, sr: number): Uint8Array {
  const n = x.length, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const s = (o: number, t: string) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  s(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); s(8, 'WAVE'); s(12, 'fmt '); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x[i])) * 32767, true);
  return new Uint8Array(buf);
}
