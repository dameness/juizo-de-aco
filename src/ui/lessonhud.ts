// Painel do treino guiado (canto superior esquerdo): lição, objetivo, teclas, progresso e a dica do último erro.
// Só lê o andamento da lição (LessonRun).
import { LESSONS } from '../game/lessons.ts';
import type { LessonRun } from '../game/lessons.ts';

export class LessonHud {
  readonly root: HTMLDivElement;
  private readonly el: Record<'n' | 'title' | 'goal' | 'keys' | 'pips' | 'tip' | 'done', HTMLElement>;
  private last = '';

  constructor() {
    const r = document.createElement('div');
    r.id = 'lesson';
    r.className = 'hidden';
    r.innerHTML = `<div class="ls-n"></div><div class="ls-title"></div><div class="ls-goal"></div><div class="ls-keys"></div>
      <div class="ls-pips"></div><div class="ls-tip"></div><div class="ls-done"></div>`;
    document.getElementById('ui')!.appendChild(r);
    this.root = r;
    const q = (c: string) => r.querySelector<HTMLElement>(`.ls-${c}`)!;
    this.el = { n: q('n'), title: q('title'), goal: q('goal'), keys: q('keys'), pips: q('pips'), tip: q('tip'), done: q('done') };
  }

  show(v: boolean) { this.root.classList.toggle('hidden', !v); document.body.classList.toggle('in-lesson', v); if (!v) { this.mark(null); this.last = ''; } }

  /** Painel fixo de orientação (liça a cavalo): o mesmo canto e o mesmo visual da lição, sem passos. null esconde. */
  guide(g: { head: string; title: string; goal: string; keys: string; tip: string; done: string } | null) {
    if (!g) { if (this.last.startsWith('guide|')) { this.last = ''; this.show(false); } return; }
    const key = `guide|${g.head}|${g.goal}|${g.tip}|${g.done}`;
    if (key === this.last) return;
    this.last = key;
    this.root.classList.remove('hidden', 'done', 'scored');
    document.body.classList.add('in-lesson');
    this.el.n.textContent = g.head;
    this.el.title.textContent = g.title;
    this.el.goal.textContent = g.goal;
    this.el.keys.textContent = g.keys;
    this.el.pips.innerHTML = '';
    this.el.tip.textContent = g.tip;
    this.el.done.textContent = g.done;
  }

  private markEl: HTMLElement | null = null;
  /** Marca sobre o alvo do treino (losango dourado e a distância); null esconde. */
  mark(at: { x: number; y: number; dist: number } | null) {
    if (!at) { this.markEl?.classList.add('hidden'); return; }
    if (!this.markEl) {
      this.markEl = document.createElement('div');
      this.markEl.className = 'ls-mark';
      this.markEl.innerHTML = '<i></i><span></span>';
      document.getElementById('ui')!.appendChild(this.markEl);
    }
    const el = this.markEl;
    el.classList.remove('hidden');
    el.style.transform = `translate(${at.x.toFixed(0)}px, ${at.y.toFixed(0)}px)`;
    el.querySelector('span')!.textContent = `${Math.round(at.dist)} m`;
  }

  /** `next`: segundos até a próxima lição (depois de concluída), -1 se não há próxima. */
  update(run: LessonRun | null, next: number, dist = -1) {
    if (!run) { this.show(false); return; }
    const d = run.def, i = LESSONS.indexOf(d);
    const tipOn = run.tip && run.t - run.tipAt < 4.5;
    const showD = !!d.showDist && !run.done && dist >= 0;
    const key = `${d.id}|${run.count}|${run.done}|${tipOn ? run.tip : ''}|${Math.ceil(next)}|${showD ? Math.round(dist * 10) : ''}`;
    if (key === this.last) return;
    this.last = key;
    this.el.n.textContent = `Lição ${i + 1} de ${LESSONS.length}`;
    this.el.title.textContent = d.title;
    this.el.goal.textContent = run.goal;
    this.el.keys.textContent = run.keys + (showD ? ` · distância ${dist.toFixed(1).replace('.', ',')} m` : '');
    this.el.pips.innerHTML = Array.from({ length: d.need }, (_, k) => `<i class="${k < run.count ? 'on' : ''}"></i>`).join('') + `<span>${run.count}/${d.need}</span>`;
    this.el.tip.textContent = tipOn ? run.tip! : '';
    this.el.done.textContent = run.done ? (next >= 0 ? `Lição concluída. Próxima em ${Math.max(1, Math.ceil(next))}…` : 'Treino completo. Agora é com você.') : '';
    this.root.classList.toggle('done', run.done);
    this.root.classList.remove('scored');
    if (run.t - run.scoredAt < 0.05) { void this.root.offsetWidth; this.root.classList.add('scored'); }
  }
}
