// Autoajuste: na 1ª execução começa no Baixo, mede 10 s e desce para o Mínimo se faltar folga (grava como automático).
// Depois, resolução dinâmica segura os 60 fps; se mesmo na resolução mínima a média ficar abaixo de ~50 fps com os piores
// quadros (p95) acima de 25 ms por 10 s, desce um preset (com aviso na tela). A escolha que o jogador fez em Opções nunca é sobrescrita: a descida vale só para a sessão.
import { PRESET_ORDER, autoSavePreset, savedPreset, type PresetName, type PresetStore } from './presets.ts';
import type { Gfx } from './gfx.ts';

const BUDGET = 1000 / 60;
/** quadro médio acima disto (~18 fps) já é perto demais do limite de 12 fps em que a sim vira câmera lenta */
const CRAWL_MS = 1000 / 18;

type Tuned = Pick<Gfx, 'preset' | 'renderScale' | 'setPreset' | 'setRenderScale'> & Partial<Pick<Gfx, 'setLean' | 'dropSamples'>>;

export class PerfTuner {
  private samples: number[] = [];
  private t = 0;
  private tuning: boolean;
  private lastScaleChange = 0;
  private smoothed = BUDGET;
  /** média curta (~6 quadros) que decide a descida da resolução */
  private fast = BUDGET;
  /** até quando a resolução não mexe (logo depois de carregar) */
  private settleUntil = 0;
  /** tempo seguido (ms) a 60 fps sem folga medível; a espera antes de tentar subir um degrau, e quando tentou */
  private okFor = 0;
  private probeAt = -1;
  /** tempo seguido (ms) acima do orçamento; o degrau de resolução que já falhou e quanto esperar para tentar de novo */
  private overFor = 0;
  private failScale = Infinity;
  private failWait = 5000;
  /** quadros da janela atual (5 s) já na resolução mínima, e quantas janelas lentas seguidas */
  private win: number[] = [];
  private winT = 0;
  private slowWins = 0;
  /** média (ms) da última janela */
  private lastMean = 0;
  /** tempo seguido (ms) num ritmo tão baixo (< ~18 fps) que a sim está perto de ficar em câmera lenta (o loop limita 5 passos por quadro: abaixo de 12 fps ela atrasa) */
  private crawlFor = 0;
  onPresetChange?: (p: PresetName) => void;
  /** último recurso no Mínimo: imagem seca (sem reflexo, brilho e ampliação); só fica se o quadro melhorar (se quem segura
   *  é o processador, ela não ajuda e volta o desenho cheio). 0 = não está em teste; senão, a média de antes (ms) */
  private leanFrom = 0;
  private leanTried = false;
  private gfx: Tuned;
  /** onde grava (padrão: localStorage; os testes passam um mapa) */
  private store?: PresetStore | null;
  constructor(gfx: Tuned, firstRun = savedPreset() === null, store?: PresetStore | null) {
    this.gfx = gfx;
    this.tuning = firstRun;
    this.store = store;
  }
  private save(p: PresetName) { if (this.store === undefined) autoSavePreset(p); else autoSavePreset(p, this.store); }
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
          if (cur - 1 === 0) { this.tuning = false; this.save(down); }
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
          this.save(this.gfx.preset.name);
        }
      }
      return;
    }
    // vigia: já na resolução mínima, janelas de 5 s; lenta se a média passa de 20 ms (menos de 50 fps) e os piores
    // quadros (p95) de 25 ms. Duas seguidas (10 s) → um preset abaixo. Antes só descia abaixo de ~30 fps de média, e no
    // PC fraco o Baixo ficava em 35–45 fps com trancos sem nunca chegar ao Mínimo.
    const atMin = this.gfx.renderScale <= this.gfx.preset.minRenderScale + 0.01;
    if (!atMin) { this.win.length = 0; this.winT = 0; this.slowWins = 0; }
    else {
      this.win.push(frameMs); this.winT += frameMs;
      if (this.winT >= 5000) {
        const w = this.win;
        w.sort((a, b) => a - b);
        let sum = 0;
        for (let i = 0; i < w.length; i++) sum += w[i];
        const mean = sum / w.length, slow = mean > BUDGET * 1.2 && w[Math.floor(w.length * 0.95)] > BUDGET * 1.5;
        if (this.leanFrom > 0) { if (mean > this.leanFrom * 0.93) this.gfx.setLean?.(false); this.leanFrom = 0; }
        this.lastMean = mean;
        this.slowWins = slow ? this.slowWins + 1 : 0;
        w.length = 0; this.winT = 0;
      }
    }
    // emergência: ritmo de slideshow na resolução mínima. Não espera os 10 s das janelas: desce um preset em ~2 s,
    // antes de chegar nos 12 fps em que a sim deixa de acompanhar o relógio.
    this.crawlFor = atMin && this.smoothed > CRAWL_MS ? this.crawlFor + frameMs : 0;
    if (this.crawlFor >= 2000) { this.crawlFor = 0; this.slowWins = 2; }
    if (this.slowWins >= 2) {
      this.slowWins = 0;
      const cur = PRESET_ORDER.indexOf(this.gfx.preset.name);
      if (cur > 0) {
        const down = PRESET_ORDER[cur - 1];
        // só nesta sessão se o preset foi escolhido pelo jogador (o aviso diz que desceu; Opções mostra o atual)
        this.gfx.setPreset(down); this.save(down); this.onPresetChange?.(down);
        this.smoothed = BUDGET; this.fast = BUDGET; this.lastScaleChange = now;
        return;
      }
      if (!this.leanTried && this.gfx.setLean) { this.leanTried = true; this.leanFrom = this.lastMean || this.smoothed; this.gfx.setLean(true); }
    }
    this.dynScale(frameMs, now);
  }

  /**
   * Resolução dinâmica: desce rápido (quadro acima do orçamento por ~1/4 s; 2 degraus de uma vez se está bem lento) e
   * sobe devagar. Com o vsync o quadro fica em ~16,7 ms mesmo com folga, então não dá para medir a folga: depois de
   * alguns segundos estável ele tenta um degrau acima; se o degrau derruba o quadro, volta um degrau e só tenta esse
   * degrau de novo depois do dobro do tempo (até 1 min). Um pico isolado (carga, GC) não mexe em nada.
   */
  private dynScale(frameMs: number, now: number) {
    // cada quadro pesa no máximo como 2 orçamentos: um tranco sozinho não parece lentidão
    this.fast = this.fast * 0.85 + Math.min(frameMs, BUDGET * 2) * 0.15;
    if (now < this.settleUntil) return;
    const g = this.gfx, since = now - this.lastScaleChange;
    if (this.fast > BUDGET * 1.12) {
      this.okFor = 0;
      this.overFor += frameMs;
      if (this.overFor < 250 || since < 400 || g.renderScale <= g.preset.minRenderScale + 0.01) return;
      this.overFor = 0;
      let step = this.fast > BUDGET * 1.5 ? 0.1 : 0.05;
      if (this.probeAt >= 0 && now - this.probeAt < 3000) {
        // a tentativa de subir não aguentou: volta só ela e espera o dobro antes de tentar esse degrau de novo
        this.failScale = g.renderScale; this.failWait = Math.min(60000, this.failWait * 2); step = 0.05;
      }
      this.probeAt = -1;
      // já borrou um pouco e ainda falta: sai o antisserrilhado da cena antes do próximo degrau
      if (g.renderScale < g.preset.renderScale * 0.88 && g.dropSamples?.()) { this.lastScaleChange = now; return; }
      g.setRenderScale(g.renderScale - step);
      this.lastScaleChange = now;
      return;
    }
    this.overFor = 0;
    if (this.probeAt >= 0 && now - this.probeAt > 3000) {
      // aguentou: esse degrau já não é teto
      if (g.renderScale >= this.failScale - 0.01) { this.failScale = Infinity; this.failWait = 5000; }
      this.probeAt = -1;
    }
    if (g.renderScale >= g.preset.renderScale - 0.01) { this.okFor = 0; return; }
    this.okFor = this.fast < BUDGET * 1.06 ? this.okFor + frameMs : 0;
    // folga de verdade (tela de mais de 60 Hz ou sem vsync): sobe a cada 1,5 s; no limite do vsync, a tentativa espaçada
    const roomy = this.smoothed < BUDGET * 0.8 && since > 1500;
    const wait = g.renderScale + 0.05 >= this.failScale - 0.01 ? this.failWait : 5000;
    if (roomy || (this.okFor > wait && since > 2000)) {
      g.setRenderScale(g.renderScale + 0.05);
      this.lastScaleChange = now; this.okFor = 0;
      this.probeAt = now;
    }
  }

  /** Partida nova (o quadro de pré-aquecimento é longo): as médias recomeçam e a resolução fica 1 s sem mexer. */
  settle(now: number) {
    this.smoothed = BUDGET; this.fast = BUDGET; this.okFor = 0; this.overFor = 0; this.win.length = 0; this.winT = 0; this.slowWins = 0;
    this.settleUntil = now + 1000;
  }
}
