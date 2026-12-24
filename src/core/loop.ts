// Loop de passo fixo: a sim roda a 60 Hz; o render interpola com alpha.
import { DT } from '../sim/constants.ts';

export class FixedLoop {
  private acc = 0;
  private last = 0;
  private running = false;
  /** Escala de tempo local (câmera lenta). Só usada offline. */
  timeScale = 1;
  /** Pausa a sim (menus). */
  paused = false;
  maxStepsPerFrame = 5;
  simMs = 0;
  /** Tempo de CPU do quadro todo (sim + render JS), suavizado; e passos de sim no último quadro. */
  cpuMs = 0;
  steps = 0;
  /**
   * Quanto do tempo real a sim acompanha (1 = tempo real), média de ~1 s. Abaixo de ~12 fps o limite de passos por quadro
   * descarta o resto do acumulador e a sim anda mais devagar que o relógio; o F3 mostra isso como "câmera lenta".
   */
  realtime = 1;
  private wantAcc = 0;
  private gotAcc = 0;
  private readonly stepFn: () => void;
  private readonly renderFn: (alpha: number, frameDt: number, rawMs: number) => void;
  constructor(stepFn: () => void, renderFn: (alpha: number, frameDt: number, rawMs: number) => void) {
    this.stepFn = stepFn; this.renderFn = renderFn;
  }
  start() {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    const frame = (now: number) => {
      if (!this.running) return;
      // depois de uma carga longa o quadro pode vir marcado com hora anterior à do start. Tempo para trás deixava a sim
      // devendo passos e fazia crescer o que só devia apagar (o clarão do aparo pintava a tela toda de branco)
      const rawMs = Math.max(0, now - this.last);
      const dt = Math.min(0.1, rawMs / 1000);
      this.last = Math.max(this.last, now);
      const c0 = performance.now();
      this.steps = 0;
      if (!this.paused) {
        this.acc += dt * this.timeScale;
        let n = 0;
        const t0 = performance.now();
        while (this.acc >= DT && n < this.maxStepsPerFrame) { this.stepFn(); this.acc -= DT; n++; }
        const want = dt * this.timeScale;
        if (n === this.maxStepsPerFrame) this.acc = 0;
        // a sim andou n·DT de `want` pedidos (o que sobrou no acumulador conta como andado: o quadro seguinte o usa)
        if (this.timeScale > 0 && want > 0) {
          this.wantAcc += want; this.gotAcc += n === this.maxStepsPerFrame ? n * DT : want;
          if (this.wantAcc >= 1) { this.realtime = Math.min(1, this.gotAcc / this.wantAcc); this.wantAcc = 0; this.gotAcc = 0; }
        }
        this.simMs = performance.now() - t0;
        this.steps = n;
      }
      this.renderFn(this.acc / DT, dt, rawMs);
      this.cpuMs += (performance.now() - c0 - this.cpuMs) * 0.1;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }
  stop() { this.running = false; }
}
