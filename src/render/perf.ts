// Autoajuste: na 1ª execução começa no Baixo, mede 10 s e sobe se sobrar folga (ou desce para o Mínimo se faltar).
// Depois, resolução dinâmica segura os 60 fps; se mesmo na resolução mínima ficar abaixo de ~30 fps por 10 s, desce um preset.
import { PRESET_ORDER, savePreset, savedPreset, type PresetName } from './presets.ts';
import type { Gfx } from './gfx.ts';

const BUDGET = 1000 / 60;

export class PerfTuner {
  private samples: number[] = [];
  private t = 0;
  private tuning: boolean;
  private lastScaleChange = 0;
  private smoothed = BUDGET;
  /** tempo seguido (ms) bem lento já na resolução mínima */
  private slowFor = 0;
  onPresetChange?: (p: PresetName) => void;
  private gfx: Gfx;
  constructor(gfx: Gfx, firstRun = savedPreset() === null) {
    this.gfx = gfx;
    this.tuning = firstRun;
  }
  get isTuning() { return this.tuning; }
  /** O jogador escolheu o preset no menu: para de medir. */
  cancel() { this.tuning = false; }
  frame(frameMs: number, now: number) {
    this.smoothed = this.smoothed * 0.95 + Math.min(frameMs, 100) * 0.05;
    if (this.tuning) {
      this.t += frameMs;
      if (this.t > 1500) this.samples.push(frameMs); // ignora o aquecimento
      // muito lento (menos de ~25 fps já nos primeiros segundos): desce na hora em vez de esperar os 10 s
      if (this.t > 5000 && this.samples.length > 20) {
        const s = [...this.samples].sort((a, b) => a - b);
        const cur = PRESET_ORDER.indexOf(this.gfx.preset.name);
        if (s[s.length >> 1] > BUDGET * 2.4 && cur > 0) {
          const down = PRESET_ORDER[cur - 1];
          this.gfx.setPreset(down); this.onPresetChange?.(down);
          this.samples = []; this.t = 0;
          if (cur - 1 === 0) { this.tuning = false; savePreset(down); }
          return;
        }
      }
      if (this.t > 11500) {
        const s = [...this.samples].sort((a, b) => a - b);
        const p95 = s[Math.floor(s.length * 0.95)] ?? 99;
        const cur = PRESET_ORDER.indexOf(this.gfx.preset.name);
        // começa no Baixo e só desce se estiver lento: subir para Médio/Alto fica para quem escolher em Opções
        {
          if (p95 > BUDGET * 1.15 && cur > 0) { this.gfx.setPreset(PRESET_ORDER[cur - 1]); this.onPresetChange?.(PRESET_ORDER[cur - 1]); }
          this.tuning = false;
          savePreset(this.gfx.preset.name);
        }
      }
      return;
    }
    // vigia: já na resolução mínima e ainda abaixo de ~30 fps por 10 s seguidos → um preset abaixo
    const atMin = this.gfx.renderScale <= this.gfx.preset.minRenderScale + 0.01;
    this.slowFor = atMin && this.smoothed > BUDGET * 2 ? this.slowFor + frameMs : 0;
    if (this.slowFor > 10000) {
      this.slowFor = 0;
      const cur = PRESET_ORDER.indexOf(this.gfx.preset.name);
      if (cur > 0) {
        const down = PRESET_ORDER[cur - 1];
        this.gfx.setPreset(down); savePreset(down); this.onPresetChange?.(down);
        this.smoothed = BUDGET; this.lastScaleChange = now;
        return;
      }
    }
    // resolução dinâmica
    if (now - this.lastScaleChange < 2000) return;
    if (this.smoothed > BUDGET * 1.08) { this.gfx.setRenderScale(this.gfx.renderScale - 0.05); this.lastScaleChange = now; }
    else if (this.smoothed < BUDGET * 0.8) { this.gfx.setRenderScale(this.gfx.renderScale + 0.05); this.lastScaleChange = now; }
  }
}
