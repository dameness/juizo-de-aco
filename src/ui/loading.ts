// Tela de carregamento em DOM: título, barra e o nome da etapa em curso (mapa, texturas, shaders…). O progresso é real:
// cada etapa tem um peso (proporcional ao tempo que leva) e dentro da etapa o código pode informar a fração já feita.
// Entre uma etapa e outra o carregamento cede ao navegador (`nextPaint`) para a barra desenhar e a página nunca parecer travada.
// Só lê/escreve DOM; não conhece a sim nem o render.

export interface LoadStep { id: string; label: string; weight: number }

/** Cede ao navegador até depois do próximo desenho (rAF + timeout). Aba em segundo plano: o rAF não roda, o timeout cobre. */
export function nextPaint(): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const fin = () => { if (!done) { done = true; resolve(); } };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(fin, 0));
    setTimeout(fin, 100);
  });
}

/** Progresso global (0..1) dado o peso das etapas, a etapa em curso e a fração dela. Pura (testada). */
export function overallProgress(steps: readonly LoadStep[], index: number, frac: number): number {
  const total = steps.reduce((s, x) => s + x.weight, 0);
  if (total <= 0) return 0;
  if (index >= steps.length) return 1;
  let before = 0;
  for (let i = 0; i < index; i++) before += steps[i].weight;
  const f = Math.max(0, Math.min(1, frac));
  return Math.min(1, (before + steps[Math.max(0, index)].weight * f) / total);
}

/** Que tipos de partida já compilaram tudo neste preset: a próxima igual só mostra a tela se passar de `delayMs`. Pura (testada). */
export class WarmModes {
  private done = new Set<string>();
  private pending: string | null = null;
  readonly delayMs: number;
  constructor(delayMs = 450) { this.delayMs = delayMs; }
  /** Começou a carregar `key`: atraso (ms) da tela; 0 = é a primeira vez, mostra já. */
  begin(key: string): number { this.pending = key; return this.done.has(key) ? this.delayMs : 0; }
  /** O aquecimento da carga em curso terminou (chamado também depois de trocar o preset, quando não há carga: não conta). */
  finish() { if (this.pending !== null) this.done.add(this.pending); this.pending = null; }
  /** O preset mudou: os shaders são outros. */
  reset() { this.done.clear(); this.pending = null; }
}

export class LoadingScreen {
  readonly el: HTMLDivElement;
  private bar: HTMLElement;
  private label: HTMLElement;
  private pct: HTMLElement;
  private steps: LoadStep[] = [];
  private index = 0;
  private startedAt = 0;
  private delayMs = 0;
  /** há uma carga em andamento (mesmo que a tela ainda não tenha aparecido: ver o atraso de `begin`) */
  active = false;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  private revealTimer: ReturnType<typeof setTimeout> | null = null;
  /** tempo (ms) de cada etapa da última carga: scripts de medida e o F3 leem daqui */
  readonly log: { id: string; ms: number; at: number }[] = [];
  private stepStart = 0;

  constructor(parent: HTMLElement = document.body) {
    // a página já nasce com #boot (index.html): a tela do primeiro carregamento é a mesma, só ganha vida aqui
    const pre = document.getElementById('boot') as HTMLDivElement | null;
    this.el = pre ?? document.createElement('div');
    if (!pre) {
      this.el.id = 'boot';
      this.el.innerHTML = '<div class="ld-box"><h1 class="ld-title">Juízo<br>de Aço</h1><div class="ld-label" role="status" aria-live="polite">Carregando…</div>' +
        '<div class="ld-track"><i class="ld-bar"></i></div><div class="ld-pct"></div></div>';
      parent.appendChild(this.el);
    }
    this.bar = this.el.querySelector('.ld-bar') as HTMLElement;
    this.label = this.el.querySelector('.ld-label') as HTMLElement;
    this.pct = this.el.querySelector('.ld-pct') as HTMLElement;
  }

  get visible() { return !this.el.classList.contains('hidden') && !this.el.classList.contains('ld-out'); }
  /** some de vez (passou o esmaecer de `done`): o que está atrás já aparece inteiro */
  get gone() { return this.el.classList.contains('hidden') && !this.active; }

  /** Abre a tela com a lista de etapas desta carga (a barra volta a zero). `delayMs` > 0: só aparece se a carga passar disso
   *  (uma partida que reaproveita os shaders costuma ser rápida e a tela piscaria à toa: ver `WarmModes`). */
  begin(steps: LoadStep[], title = 'Carregando', delayMs = 0) {
    if (this.hideTimer) { clearTimeout(this.hideTimer); this.hideTimer = null; }
    this.stopReveal();
    this.steps = steps; this.index = -1; this.log.length = 0;
    this.startedAt = this.stepStart = performance.now();
    this.active = true; this.delayMs = delayMs;
    this.set(0, title + '…');
    if (delayMs <= 0) { this.reveal(); return; }
    if (!this.visible) this.el.classList.add('hidden');
    // o relógio cobre a espera sem etapa nem progresso novos (ex.: a placa de vídeo terminando)
    this.revealTimer = setTimeout(() => { this.revealTimer = null; if (this.active && this.delayMs > 0) this.reveal(); }, delayMs);
  }

  private stopReveal() { if (this.revealTimer) { clearTimeout(this.revealTimer); this.revealTimer = null; } }
  private reveal() { this.stopReveal(); this.el.classList.remove('hidden', 'ld-out'); this.delayMs = 0; }
  private maybeReveal() { if (this.delayMs > 0 && performance.now() - this.startedAt >= this.delayMs) this.reveal(); }

  /** Começa a etapa `id`: fecha a anterior (tempo no log) e mostra o nome. Cede ao navegador para a barra desenhar. */
  async enter(id: string, detail = ''): Promise<void> {
    const now = performance.now();
    if (this.index >= 0 && this.index < this.steps.length) this.log.push({ id: this.steps[this.index].id, ms: now - this.stepStart, at: this.stepStart });
    const i = this.steps.findIndex((s) => s.id === id);
    this.index = i < 0 ? this.index + 1 : i;
    this.stepStart = now;
    const st = this.steps[Math.min(this.index, this.steps.length - 1)];
    this.set(overallProgress(this.steps, this.index, 0), st ? st.label + (detail ? ` ${detail}` : '') : '');
    this.maybeReveal();
    // tela ainda escondida (carga curta): nem cede ao navegador, para não atrasar à toa
    if (this.delayMs > 0) return;
    await nextPaint();
    // o tempo de pintar a barra não conta para a etapa
    this.stepStart = performance.now();
  }

  /** Fração (0..1) já feita da etapa em curso (ex.: shaders compilados de um total). */
  progress(frac: number, detail = '') {
    const st = this.steps[this.index];
    if (!st) return;
    this.set(overallProgress(this.steps, this.index, frac), st.label + (detail ? ` ${detail}` : ''));
    this.maybeReveal();
  }

  private set(p: number, text: string) {
    const v = Math.max(0, Math.min(1, p));
    this.bar.style.transform = `scaleX(${v.toFixed(3)})`;
    this.pct.textContent = `${Math.round(v * 100)}%`;
    if (text) this.label.textContent = text;
  }

  /** Fecha a etapa final e some (com um fade curto). */
  async done() {
    const now = performance.now();
    if (this.index >= 0 && this.index < this.steps.length) this.log.push({ id: this.steps[this.index].id, ms: now - this.stepStart, at: this.stepStart });
    this.index = this.steps.length;
    this.active = false;
    this.stopReveal();
    if (this.delayMs > 0) { this.delayMs = 0; this.el.classList.add('hidden'); return; } // nunca apareceu
    this.set(1, 'Pronto');
    await nextPaint();
    this.el.classList.add('ld-out');
    this.hideTimer = setTimeout(() => { this.el.classList.add('hidden'); this.el.classList.remove('ld-out'); this.hideTimer = null; }, 260);
  }

  /** Tempo total desde o `begin` (ms). */
  get elapsed() { return performance.now() - this.startedAt; }
}
