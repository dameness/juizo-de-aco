// Batalha em times: placar no alto (vivos de cada lado), marca sobre a cabeça dos aliados e quem você assiste.
import type { Match } from '../game/match.ts';

export const TEAM_NAMES = ['Vermelhos', 'Azuis'];

/** Posição de tela (px) da cabeça de um cavaleiro, ou null se fora da tela/atrás da câmera. */
export type HeadOnScreen = (id: number) => { x: number; y: number; dist: number } | null;

/** Margem das bordas e faixa de baixo (vida, fôlego, arma) onde a marca não entra: ali só taparia o HUD. */
const EDGE = 12, HUD_BOTTOM = 150;

/** A marca de um aliado nesse ponto da tela deve aparecer? (dentro da tela e fora da faixa do HUD de baixo) */
export function markVisible(x: number, y: number, w: number, h: number): boolean {
  return Number.isFinite(x) && Number.isFinite(y) && x >= EDGE && x <= w - EDGE && y >= EDGE && y <= h - HUD_BOTTOM;
}

export class TeamHud {
  readonly root: HTMLDivElement;
  private readonly score: HTMLDivElement;
  private readonly watch: HTMLDivElement;
  private readonly marks: HTMLElement[] = [];
  private last = '';

  constructor() {
    const r = document.createElement('div');
    r.id = 'teamhud';
    r.className = 'hidden';
    r.innerHTML = '<div class="tm-score"></div><div class="tm-watch hidden"></div>';
    document.getElementById('ui')!.appendChild(r);
    this.root = r;
    this.score = r.querySelector('.tm-score')!;
    this.watch = r.querySelector('.tm-watch')!;
  }

  show(v: boolean) { this.root.classList.toggle('hidden', !v); document.body.classList.toggle('team-on', v); }

  update(m: Match, watching: number, head: HeadOnScreen) {
    const a = m.teamAlive(0), b = m.teamAlive(1);
    const key = `${a}:${b}`;
    if (key !== this.last) {
      this.last = key;
      this.score.innerHTML = `<span class="t0">${TEAM_NAMES[0]} <b>${a}</b></span><i>×</i><span class="t1"><b>${b}</b> ${TEAM_NAMES[1]}</span>`;
    }
    const p = m.player;
    // marca nos aliados vivos (losango na cor do time), mais apagada longe
    let n = 0;
    if (p) for (const k of m.sim.knights) {
      if (k === p || k.dead || k.team !== p.team) continue;
      const s = head(k.id);
      if (!s || s.dist > 45 || !markVisible(s.x, s.y - 26, innerWidth, innerHeight)) continue;
      const el = this.marks[n] ?? this.mark();
      // o losango gira DEPOIS de ir para o lugar (com a propriedade `rotate` do CSS o deslocamento girava junto
      // e as marcas iam parar no canto de baixo à esquerda, em cima do HUD)
      el.style.transform = `translate(${s.x.toFixed(0)}px, ${(s.y - 26).toFixed(0)}px) rotate(45deg)`;
      el.style.opacity = String(Math.max(0.35, 1 - s.dist / 50));
      el.classList.remove('hidden');
      n++;
    }
    for (let i = n; i < this.marks.length; i++) this.marks[i].classList.add('hidden');
    const w = watching >= 0 ? m.sim.knights[watching] : null;
    this.watch.classList.toggle('hidden', !w);
    if (w) this.watch.textContent = `Assistindo ${w.name}${w.team === p?.team ? ' (aliado)' : ''} · Espaço troca`;
  }

  private mark(): HTMLElement {
    const el = document.createElement('i');
    el.className = 'tm-ally';
    this.root.appendChild(el);
    this.marks.push(el);
    return el;
  }
}
