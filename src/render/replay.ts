// Replay da morte: anel com as poses desenhadas nos últimos segundos (ossos de cada cavaleiro por quadro).
// Só guarda o que o render já mostrou; não lê nem altera a sim. Sem three.js aqui (testável em Node).

/** Floats por osso: posição (3) + quaternion (4). */
export const BONE_F = 7;

interface Frame { t: number; ids: number[]; data: Float32Array[] }

export class ReplayBuffer {
  /** segundos guardados */
  readonly span: number;
  private readonly frames: Frame[] = [];
  private readonly pool: Float32Array[] = [];
  private readonly bones: number;

  constructor(bones: number, span = 5) { this.bones = bones; this.span = span; }

  get length() { return this.frames.length; }
  get first() { return this.frames.length ? this.frames[0].t : 0; }
  get last() { return this.frames.length ? this.frames[this.frames.length - 1].t : 0; }

  clear() { while (this.frames.length) this.recycle(this.frames.pop()!); }

  /** Um quadro (tempo da sim do que foi desenhado); `fill(id, out)` copia os ossos do cavaleiro `id`. */
  push(t: number, ids: readonly number[], fill: (id: number, out: Float32Array) => boolean) {
    const last = this.frames[this.frames.length - 1];
    if (last && t <= last.t + 1e-4) return;
    const f: Frame = { t, ids: [], data: [] };
    for (const id of ids) {
      const buf = this.pool.pop() ?? new Float32Array(this.bones * BONE_F);
      if (fill(id, buf)) { f.ids.push(id); f.data.push(buf); } else this.pool.push(buf);
    }
    this.frames.push(f);
    while (this.frames.length > 2 && this.frames[0].t < t - this.span) this.recycle(this.frames.shift()!);
  }

  private recycle(f: Frame) { for (const d of f.data) this.pool.push(d); }

  /** Pose do cavaleiro `id` no tempo `t` (interpola entre os dois quadros vizinhos). false se não há registro. */
  sample(id: number, t: number, out: Float32Array): boolean {
    const F = this.frames;
    if (!F.length) return false;
    let lo = 0, hi = F.length - 1;
    if (t <= F[0].t) hi = 0;
    else if (t >= F[hi].t) lo = hi;
    else {
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (F[m].t <= t) lo = m; else hi = m; }
    }
    const fa = F[lo], fb = F[hi];
    const ia = fa.ids.indexOf(id), ib = fb.ids.indexOf(id);
    if (ia < 0 && ib < 0) return false;
    // cavaleiro só num dos dois quadros (entrou ou saiu do registro): usa esse quadro inteiro. Antes o índice de um
    // quadro era usado no outro e lia fora (o replay quebrava e a tela de fim nunca vinha)
    const a = ia >= 0 ? fa.data[ia] : fb.data[ib], b = ib >= 0 ? fb.data[ib] : fa.data[ia];
    const u = fb.t > fa.t ? Math.min(1, Math.max(0, (t - fa.t) / (fb.t - fa.t))) : 0;
    for (let i = 0; i < this.bones; i++) {
      const o = i * BONE_F;
      for (let j = 0; j < 3; j++) out[o + j] = a[o + j] + (b[o + j] - a[o + j]) * u;
      // quaternion: nlerp pelo caminho curto (quadros a 60 Hz: diferença pequena)
      let ax = a[o + 3], ay = a[o + 4], az = a[o + 5], aw = a[o + 6];
      const bx = b[o + 3], by = b[o + 4], bz = b[o + 5], bw = b[o + 6];
      if (ax * bx + ay * by + az * bz + aw * bw < 0) { ax = -ax; ay = -ay; az = -az; aw = -aw; }
      const x = ax + (bx - ax) * u, y = ay + (by - ay) * u, z = az + (bz - az) * u, w = aw + (bw - aw) * u;
      const l = Math.hypot(x, y, z, w) || 1;
      out[o + 3] = x / l; out[o + 4] = y / l; out[o + 5] = z / l; out[o + 6] = w / l;
    }
    return true;
  }
}
