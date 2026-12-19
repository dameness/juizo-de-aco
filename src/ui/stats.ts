// Medidor F3: FPS, ms por quadro (média e p95), ms da sim, draw calls, preset e backend.
export class StatsOverlay {
  readonly el: HTMLDivElement;
  private frames: number[] = [];
  visible = false;
  private acc = 0;
  constructor() {
    this.el = document.createElement('div');
    this.el.id = 'stats';
    this.el.style.display = 'none';
    document.body.appendChild(this.el);
    window.addEventListener('keydown', (e) => {
      if (e.code === 'F3') { e.preventDefault(); this.toggle(); }
    });
  }
  toggle(v = !this.visible) { this.visible = v; this.el.style.display = v ? 'block' : 'none'; }
  /** frameMs: intervalo entre quadros. */
  push(frameMs: number) {
    this.frames.push(frameMs);
    if (this.frames.length > 240) this.frames.shift();
  }
  stats() {
    const f = [...this.frames].sort((a, b) => a - b);
    const avg = f.reduce((s, v) => s + v, 0) / Math.max(1, f.length);
    const p95 = f[Math.floor(f.length * 0.95)] ?? 0;
    const p50 = f[Math.floor(f.length * 0.5)] ?? 0;
    return { avg, p50, p95, fps: avg > 0 ? 1000 / avg : 0 };
  }
  /** info: função, chamada só com o painel aberto e na hora de redesenhar (montar o texto todo quadro custava). */
  update(dt: number, info: () => Record<string, string | number>) {
    if (!this.visible) return;
    this.acc += dt;
    if (this.acc < 0.25) return;
    this.acc = 0;
    const s = this.stats();
    const lines = [
      `<b>${s.fps.toFixed(0)} fps</b>  ${s.avg.toFixed(1)} ms  p95 ${s.p95.toFixed(1)} ms`,
      ...Object.entries(info()).map(([k, v]) => `${k}: ${typeof v === 'number' ? (Number.isInteger(v) ? v : v.toFixed(2)) : v}`),
    ];
    this.el.innerHTML = lines.join('<br>');
  }
}
