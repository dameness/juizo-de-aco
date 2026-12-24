// HUD do duelo: silhueta do corpo com as regiões feridas, vigor, vida, sangramento; adversário no topo; mira do alvo;
// avisos curtos; tela de fim com revanche; pausa. Só lê o estado da sim.
import { HORSE } from '../sim/horse.ts';
import { BLEED_NEAR, keyHtml, mouseIcon } from './keyhints.ts';
import { REGIONS, type Region } from '../sim/skeleton.ts';
import { PIECES, SLOTS, SPELL, WEAPONS } from '../sim/data.ts';
import { DIFFICULTIES, type Difficulty } from '../sim/ai/duelist.ts';
import type { Knight } from '../sim/knight/knight.ts';
import type { InputFrame } from '../sim/input.ts';
import type { GrappleMove, SimEvent } from '../sim/events.ts';
import { breakAt, grappleChance, type HoldMove } from '../sim/combat/grapple.ts';
import { clamp } from '../sim/math.ts';
import { PRESETS, type PresetName } from '../render/presets.ts';

/** Avisos do agarrão: [quem segurou e deu certo, deu errado, quem foi seguro e deu certo, deu errado]. */
const GRAPPLE_TOAST: Record<GrappleMove, [string, string, string, string]> = {
  throw: ['Derrubou!', 'Ele firmou os pés', 'Derrubado!', 'Firmou os pés'],
  // o desarme troca "a espada" pela arma que estava na mão (grappleToast)
  disarm: ['Arrancou a espada dele!', 'Ele não largou a espada', 'Torceram a espada da sua mão', 'Segurou a espada'],
  pommel: ['Pomo no rosto!', 'Ele desviou o rosto', 'Pomo no rosto', 'Desviou do pomo'],
  shove: ['Empurrou!', 'Ele não saiu do lugar', 'Empurrado', 'Aguentou o empurrão'],
  break: ['Ele se soltou', 'Ele se soltou', 'Se soltou!', 'Se soltou!'],
  release: ['', '', '', ''],
};
/** A arma com o artigo, para os avisos ("a lança", "o cajado"). */
export function weaponNoun(t: string | undefined): string {
  return ({ dagger: 'a adaga', montante: 'o montante', axe: 'o machado', mace: 'a maça', spear: 'a lança', bow: 'o arco', crossbow: 'a besta', staff: 'o cajado' } as Record<string, string>)[t ?? ''] ?? 'a espada';
}

/** Aviso do agarrão (i: 0 você fez e deu certo, 1 deu errado, 2 fizeram em você e deu certo, 3 deu errado). */
export function grappleToast(move: GrappleMove, i: number, weapon?: string): string {
  const t = GRAPPLE_TOAST[move][i];
  return move === 'disarm' ? t.replace('a espada', weaponNoun(weapon)) : t;
}
import { deathText, type KnightStats, type MatchResult } from '../game/match.ts';
import { DMG } from '../sim/combat/damage.ts';
import { BANDAGE, nextCut } from '../sim/combat/combat.ts';
import { BTN } from '../sim/input.ts';

/** Golpe vindo na direção do jogador, como o HUD o mostra (posição de tela do atacante, linha e tempo até chegar). */
/** Colunas da grade de números da tela de fim: 3 ou 4, a que fecha as linhas ou ao menos não deixa um número sozinho
 * na última (7 → 4+3, 8 → 4+4, 9 → 3×3, 10 → 4+4+2). */
export function statCols(n: number): number {
  if (n <= 4) return Math.max(1, n);
  const bad = (c: number) => (n % c === 0 ? 0 : n % c === 1 ? 2 : 1);
  return bad(4) < bad(3) ? 4 : 3;
}

/** Pinta a parte cheia da régua (o Chrome não tem ::range-progress). */
export const fillRange = (i: HTMLInputElement) => i.style.setProperty('--p', `${((Number(i.value) - Number(i.min)) / (Number(i.max) - Number(i.min) || 1)) * 100}%`);

export interface ThreatView { x: number; y: number; h: 'high' | 'mid' | 'low'; side: number; thrust: boolean; eta: number; grab?: boolean }
export type WarnMode = 'full' | 'dir' | 'off';

/** Seta do lado do corte: de onde o golpe vem na tela e se o lado foi escolhido (acesa) ou só vai alternar. */
export interface CutMark { from: 'left' | 'right' | 'top'; on: boolean }

/**
 * A seta para este cavaleiro com a última entrada dele na sim: o golpe em curso, ou o que sairia do próximo clique.
 * null quando o clique não é um corte (sem arma, arma de longe, lança, meia-espada, mordschlag, agarrado, montado).
 */
export function cutMark(me: Knight, input: InputFrame): CutMark | null {
  const c = me.combat, w = me.eq.weapon;
  if (me.dead || (me.state !== 'stand' && me.state !== 'roll') || me.mount >= 0 || !w || c.grip !== 'normal') return null;
  if (c.act === 'hold' || c.act === 'held' || c.act === 'exec') return null;
  const head = WEAPONS[w.type].head;
  if (head === 'bow' || head === 'crossbow' || head === 'staff' || head === 'spear') return null;
  const n = c.act === 'cut' ? { side: c.side, cut: c.cut, chosen: c.cutChosen } : nextCut(c, head, input);
  // por cima não alterna: acesa
  if (n.cut === 'v') return { from: 'top', on: true };
  return { from: n.side > 0 ? 'left' : 'right', on: n.chosen };
}

/**
 * A tecla que a sim recusa por falta de fôlego (golpe, estocada e chute abaixo de 4; rolar até 12), com o cavaleiro
 * livre para agir: antes nada acontecia e parecia que o botão tinha falhado. `edge` = botões que acabaram de descer.
 */
export function staminaRefused(edge: number, stamina: number, idle: boolean, mounted: boolean): boolean {
  if (!idle) return false;
  if (edge & (BTN.ATTACK | BTN.THRUST | BTN.KICK) && stamina < 4) return true;
  return !mounted && (edge & BTN.ROLL) !== 0 && stamina <= 12;
}

/**
 * Online o clique chega à sim com o atraso da rede (`delayMs`: ida e volta + fila): o anel mostrava o tempo da tela e
 * quem apertava no "AGORA" aparava tarde ou levava o golpe. O tempo até o contato que o anel mostra desconta esse
 * atraso (até 0,25 s); offline o atraso é 0.
 */
export function threatLead(eta: number, delayMs: number): number {
  const lead = delayMs > 0 ? Math.min(0.25, delayMs / 1000) : 0;
  return Math.max(0, eta - lead);
}

/** Sangria (vida por segundo) a partir da qual o meio da tela avisa, e a partir da qual é "muito". */
export const BLEED_WARN = 0.5, BLEED_HEAVY = 2;

/**
 * Aviso de sangramento no meio da tela (`[B]` vira a tecla desenhada); null = nada (pouca sangria, ou sem bandagem:
 * o canto já diz). `foeDist` = inimigo vivo mais perto, m (Infinity se nenhum).
 */
export function bleedWarning(bleed: number, bandages: number, foeDist: number, mounted = false): { text: string; heavy: boolean } | null {
  if (bleed < BLEED_WARN || bandages <= 0) return null;
  const heavy = bleed >= BLEED_HEAVY;
  const what = mounted ? `Pare e desmonte [E] para enfaixar (${bandages})` : foeDist < BLEED_NEAR ? `Afaste-se e aperte [B] (${bandages})` : `[B] enfaixa (${bandages})`;
  return { text: `${heavy ? 'Sangrando muito' : 'Sangrando'}! ${what}`, heavy };
}

/** Linha da tela de morte para quem morreu com bandagem sobrando depois de sangrar bastante; '' se não é o caso. */
export function deathReminder(bandages: number, bled: number, mounted = false): string {
  if (bandages <= 0 || Math.round(bled) < 15) return '';
  const left = bandages > 1 ? `Sobraram ${bandages} bandagens` : 'Sobrou 1 bandagem';
  return `${left}. Sangrando, ${mounted ? 'desmonte' : 'afaste-se'} e aperte B: em ${String(BANDAGE.dur).replace('.', ',')} s o sangue para.`;
}

/** Formas da silhueta (vista de frente; a direita do cavaleiro fica à esquerda de quem olha). viewBox 0 0 100 212. */
const SHAPES: Record<Region, string> = {
  head: '<ellipse cx="50" cy="17" rx="11.5" ry="13.5"/>',
  neck: '<rect x="44.5" y="30" width="11" height="9" rx="2"/>',
  torso: '<path d="M31 41 Q50 36 69 41 L67 70 Q66 84 64 88 L36 88 Q34 84 33 70 Z"/>',
  groin: '<path d="M36 90 L64 90 L61 106 Q50 110 39 106 Z"/>',
  armR: '<path d="M29 42 L20 46 L17 79 L26 80 Z"/>',
  forearmR: '<path d="M17 82 L26 82 L24 113 L15 112 Z"/>',
  handR: '<ellipse cx="19" cy="121" rx="5.5" ry="7"/>',
  armL: '<path d="M71 42 L80 46 L83 79 L74 80 Z"/>',
  forearmL: '<path d="M83 82 L74 82 L76 113 L85 112 Z"/>',
  handL: '<ellipse cx="81" cy="121" rx="5.5" ry="7"/>',
  thighR: '<path d="M37 108 L49 110 L48 150 L37 150 Z"/>',
  shinR: '<path d="M37.5 153 L47.5 153 L46.5 193 L38.5 193 Z"/>',
  footR: '<path d="M37 196 L47 196 L47 204 L31 204 Q32 198 37 196 Z"/>',
  thighL: '<path d="M63 108 L51 110 L52 150 L63 150 Z"/>',
  shinL: '<path d="M62.5 153 L52.5 153 L53.5 193 L61.5 193 Z"/>',
  footL: '<path d="M63 196 L53 196 L53 204 L69 204 Q68 198 63 196 Z"/>',
};

const LAYER_COL: Record<string, [number, number, number]> = { plate: [150, 158, 168], mail: [112, 118, 124], gambeson: [120, 98, 74] };
const BLOOD: [number, number, number] = [150, 18, 14];
const DARK: [number, number, number] = [52, 6, 6];

function mixC(a: [number, number, number], b: [number, number, number], t: number): string {
  const u = Math.max(0, Math.min(1, t));
  return `rgb(${Math.round(a[0] + (b[0] - a[0]) * u)},${Math.round(a[1] + (b[1] - a[1]) * u)},${Math.round(a[2] + (b[2] - a[2]) * u)})`;
}

/** Escreve no DOM só quando muda (largura de barra em 0,1%, texto): o HUD roda a cada quadro. */
const _dom = new WeakMap<Element, string>();
function setW(el: HTMLElement, pct: number) {
  const v = `${Math.max(0, pct).toFixed(1)}%`;
  if (_dom.get(el) !== v) { _dom.set(el, v); el.style.width = v; }
}
function setText(el: HTMLElement, v: string) {
  if (_dom.get(el) !== v) { _dom.set(el, v); el.textContent = v; }
}

/** Silhueta em SVG: uma forma por região, cor pela camada de fora e pelo ferimento. */
class Silhouette {
  readonly el: SVGSVGElement;
  private parts = new Map<Region, SVGElement>();
  constructor(cls: string) {
    const ns = 'http://www.w3.org/2000/svg';
    this.el = document.createElementNS(ns, 'svg');
    this.el.setAttribute('viewBox', '0 0 100 212');
    this.el.classList.add('silhouette', cls);
    this.el.innerHTML = REGIONS.map((r) => `<g data-r="${r}">${SHAPES[r]}</g>`).join('');
    for (const g of this.el.querySelectorAll('g')) this.parts.set(g.dataset.r as Region, g as unknown as SVGElement);
  }
  /** Só escreve no SVG o que mudou: antes eram ~40 setAttribute por silhueta a cada quadro (recalcula estilo). */
  private cols = new Map<Region, string>();
  private clss = new Map<Region, string>();
  update(k: Knight) {
    for (let i = 0; i < REGIONS.length; i++) {
      const r = REGIONS[i];
      const alive = k.regionAlive(r);
      const L = k.eq.layersAt(r)[0];
      const t = k.wounds[i] / 30;
      const col = !alive ? 'rgb(20,4,4)' : t > 1 ? mixC(BLOOD, DARK, (t - 1) / 1.5) : mixC(LAYER_COL[L.layer], BLOOD, t);
      const cls = alive ? (L.layer === 'plate' ? 'plate' : '') : 'severed';
      const g = this.parts.get(r)!;
      if (this.cols.get(r) !== col) { this.cols.set(r, col); g.setAttribute('fill', col); }
      if (this.clss.get(r) !== cls) { this.clss.set(r, cls); g.setAttribute('class', cls); }
    }
  }
}

/** Aviso ao trocar a pegada (F segurado). */
const GRIP_TOAST: Record<string, string> = {
  normal: 'Pegada normal',
  half: 'Meia-espada: mão esquerda na lâmina',
  mordschlag: 'Mordschlag: segura pela lâmina, bate com o punho',
};

export class Hud {
  readonly root: HTMLDivElement;
  private self = new Silhouette('me');
  private foeSil = new Silhouette('foe');
  private els: Record<string, HTMLElement> = {};
  private toastT = 0;
  private lastGrip = 'normal';
  private gripWeapon = '';
  private rgKey = '';
  private visibleState = false;
  onRematch: () => void = () => {};
  onMenu: () => void = () => {};
  onResume: () => void = () => {};
  onPreset: (p: PresetName) => void = () => {};
  onSkip: () => void = () => {};
  /** Sensibilidade mudada na pausa. */
  onSens: (v: number) => void = () => {};
  onVolume: (v: number) => void = () => {};
  private endShown = false;
  private paused = false;

  constructor() {
    const r = document.createElement('div');
    r.id = 'hud';
    r.className = 'hidden';
    r.innerHTML = `
      <div class="hud-me">
        <div class="sil-wrap"></div>
        <div class="bars">
          <div class="bar hp"><i></i><b>vida</b></div>
          <div class="bar st"><i></i><b>fôlego</b></div>
          <div class="bar hhp hidden"><i></i><b>vida do cavalo</b></div>
          <div class="bar hst hidden"><i></i><b>fôlego do cavalo</b></div>
          <div class="bar ess hidden"><i></i><b>essência</b></div>
          <div class="hud-line"><span class="bleed"></span></div>
          <div class="hud-line small"><span class="weapon"></span><span class="band"></span></div>
        </div>
      </div>
      <div class="hud-foe hidden">
        <div class="foe-name"></div>
        <div class="bar hp foe-hp"><i></i></div>
        <div class="foe-sil"></div>
      </div>
      <div class="lock hidden"></div>
      <div class="cutside hidden"><i></i></div>
      <div class="stance hidden"><i class="s-left"></i><i class="s-top"></i><i class="s-right"></i></div>
      <div class="aim"><i class="aim-dot"></i><span class="aim-label"></span></div>
      <div class="xhair hidden"><svg class="xh-st hidden" viewBox="-20 -20 40 40"><circle r="17" class="xh-st-bg"/><circle r="17" class="xh-st-fill"/></svg><svg class="xh-ticks" viewBox="-18 -18 36 36"><path class="bg" d="M0-16v4M0 12v4M-16 0h4M12 0h4"/><path class="fg" d="M0-16v4M0 12v4M-16 0h4M12 0h4"/></svg><i class="xh-ring"></i><i class="xh-dot"></i><i class="xh-hit"></i><span class="xh-label"></span><div class="xh-drop hidden"></div></div>
      <div class="climb-prompt hidden"><kbd>Espaço</kbd><span></span></div>
      <div class="softmark hidden"></div>
      <div class="leadmark hidden"><i></i></div>
      <div class="threat hidden"><i class="th-target"></i><i class="th-ring"></i><i class="th-arc"></i><b class="th-lbl"></b></div>
      <div class="parry-flash"></div>
      <div class="ringen hidden"><b class="rg-title"></b><div class="rg-opts"></div><div class="rg-bar"><i></i></div></div>
      <div class="toast"></div>
      <div class="bleed-mid hidden"></div>
      <div class="act-bar hidden"><span></span><div><i></i></div></div>
      <div class="end hidden">
        <h1></h1><h2></h2><p class="end-tip hidden"></p>
        <div class="end-stats"></div>
        <div class="end-buttons"><button data-a="rematch">Revanche <kbd>R</kbd></button><button data-a="menu">Menu <kbd>Esc</kbd></button></div>
      </div>
      <div class="pause hidden">
        <div class="pause-box">
        <h1>Pausa</h1>
        <div class="end-buttons col"><button data-a="resume">Continuar</button><button data-a="rematch">Recomeçar o duelo</button><button data-a="skip" class="hidden">Pular lição</button><button data-a="menu">Menu principal</button></div>
        <div class="pause-lbl">Gráficos</div>
        <div class="pause-presets">${(Object.keys(PRESETS) as PresetName[]).map((n) => `<button data-p="${n}">${PRESETS[n].label}</button>`).join('')}</div>
        <label class="pause-sens ps-sens">Sensibilidade do mouse <input type="range" min="0.3" max="2.5" step="0.05"> <output></output></label>
        <label class="pause-sens ps-vol">Volume <input type="range" min="0" max="1" step="0.05"> <output></output></label>
        <p class="hint">Clique fora do quadro para voltar a lutar.</p>
        </div>
      </div>`;
    document.getElementById('ui')!.appendChild(r);
    this.root = r;
    for (const k of ['hp', 'st', 'hhp', 'hst', 'ess', 'bleed', 'band', 'weapon', 'toast', 'end', 'pause', 'lock', 'cutside', 'aim', 'aim-dot', 'aim-label', 'threat', 'th-ring', 'th-arc', 'th-lbl', 'parry-flash', 'ringen', 'rg-title', 'rg-opts', 'stance', 's-left', 's-top', 's-right', 'xhair', 'xh-label', 'xh-st', 'xh-st-fill', 'xh-hit', 'xh-drop', 'xh-ticks', 'softmark', 'leadmark', 'climb-prompt', 'bleed-mid', 'act-bar', 'end-tip']) this.els[k] = r.querySelector(`.${k}`) as HTMLElement;
    this.els.hpFill = r.querySelector('.hud-me .hp i') as HTMLElement;
    this.els.stFill = r.querySelector('.hud-me .st i') as HTMLElement;
    this.els.hstFill = r.querySelector('.hud-me .hst i') as HTMLElement;
    this.els.hhpFill = r.querySelector('.hud-me .hhp i') as HTMLElement;
    this.els.essFill = r.querySelector('.hud-me .ess i') as HTMLElement;
    this.els.rgFill = r.querySelector('.rg-bar i') as HTMLElement;
    this.els.foe = r.querySelector('.hud-foe') as HTMLElement;
    this.els.foeName = r.querySelector('.foe-name') as HTMLElement;
    this.els.foeHp = r.querySelector('.foe-hp i') as HTMLElement;
    r.querySelector('.sil-wrap')!.appendChild(this.self.el);
    r.querySelector('.foe-sil')!.appendChild(this.foeSil.el);
    r.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('button');
      const a = btn?.dataset.a;
      if (btn?.dataset.p) { this.onPreset(btn.dataset.p as PresetName); this.setPreset(btn.dataset.p as PresetName); return; }
      if (a === 'skip') this.onSkip();
      else if (a === 'rematch') this.onRematch();
      else if (a === 'menu') this.onMenu();
      else if (a === 'resume' || (e.target as HTMLElement).classList.contains('pause')) this.onResume();
    });
    const sr = r.querySelector('.ps-sens input') as HTMLInputElement;
    sr.addEventListener('input', () => { this.onSens(Number(sr.value)); this.setSens(Number(sr.value)); });
    // volume também na pausa (antes só no menu: para baixar o som no meio da luta era preciso sair da partida)
    const vr = r.querySelector('.ps-vol input') as HTMLInputElement;
    vr.addEventListener('input', () => { this.onVolume(Number(vr.value)); this.setVolume(Number(vr.value)); });
  }

  show(v: boolean) { this.visibleState = v; this.root.classList.toggle('hidden', !v); if (!v) { this.hideEnd(); this.setPaused(false); } }
  get visible() { return this.visibleState; }
  get endVisible() { return this.endShown; }

  /** Atualiza barras e silhuetas (todo quadro; o DOM só muda quando o valor muda). */
  update(dt: number, me: Knight | null, foe: Knight | null, diff: string | null) {
    if (!this.visibleState) return;
    if (me) {
      this.self.update(me);
      setW(this.els.hpFill, me.hp);
      setW(this.els.stFill, me.stamina);
      this.els.st.classList.toggle('low', me.stamina < 22 || me.combat.guardBreak > 0);
      this.els.st.classList.toggle('vigor', me.vigor > 0 && !me.dead);
      this.els.hp.classList.toggle('low', me.hp < 35 && !me.dead);
      // fôlego do cavalo, embaixo do do cavaleiro, só montado
      const horse = me.mount >= 0 ? me.host.horses?.[me.mount] : undefined;
      this.els.hst.classList.toggle('hidden', !horse);
      this.els.hhp.classList.toggle('hidden', !horse);
      if (horse) {
        const f = Math.max(0, horse.hp) / HORSE.hp;
        setW(this.els.hhpFill, f * 100);
        this.els.hhp.classList.toggle('low', f < 0.3);
      }
      if (horse) {
        setW(this.els.hstFill, horse.stamina);
        this.els.hst.classList.toggle('low', horse.stamina < 22);
      }
      // essência do cajado, só com um cajado no inventário
      const staff = me.eq.swords.some((x) => x?.type === 'staff');
      this.els.ess.classList.toggle('hidden', !staff);
      if (staff) {
        setW(this.els.essFill, (me.eq.essence / SPELL.max) * 100);
        this.els.ess.classList.toggle('low', me.eq.essence < SPELL.ember.cost);
      }
      const b = me.dead ? 0 : me.bleed; // morto: o corpo ainda "sangra" na sim, mas o aviso não serve mais
      setText(this.els.bleed, b > 0.05 ? (b > 3 ? 'sangrando muito' : b > 1 ? 'sangrando' : 'sangramento leve') : '');
      this.els.bleed.classList.toggle('pulse', b > 1);
      const nx = me.eq.elixirs;
      setText(this.els.band, (me.eq.bandages > 0 ? `${me.eq.bandages} bandage${me.eq.bandages > 1 ? 'ns' : 'm'} (B${b > 0.05 ? ' enfaixa' : ' se sangrar'})` : 'sem bandagens')
        + (nx > 0 ? ` · ${nx} elixi${nx > 1 ? 'res' : 'r'} (H)` : ''));
      const w = me.eq.weapon;
      const grip = me.combat.grip === 'half' ? ' · meia-espada' : me.combat.grip === 'mordschlag' ? ' · mordschlag' : '';
      // a pegada mudou com a mesma arma na mão: aviso no meio da tela
      const gk = `${w?.uid ?? -1}`;
      if (gk === this.gripWeapon && me.combat.grip !== this.lastGrip && !me.dead) this.toast(GRIP_TOAST[me.combat.grip], 1.6);
      this.gripWeapon = gk; this.lastGrip = me.combat.grip;
      const bow = me.eq.swords.some((x) => x?.type === 'bow');
      const xb = me.eq.swords.find((x) => x?.type === 'crossbow');
      const quiver = (bow ? ` · ${me.eq.arrows} flecha${me.eq.arrows === 1 ? '' : 's'}` : '')
        + (xb ? ` · ${me.eq.bolts} virote${me.eq.bolts === 1 ? '' : 's'}${xb.loaded ? ' (+1 armado)' : ''}` : '');
      setText(this.els.weapon, (w ? `${weaponName(w.type)}${grip}` : 'desarmado') + quiver);
    }
    this.els.foe.classList.toggle('hidden', !foe);
    if (foe) {
      this.foeSil.update(foe);
      setText(this.els.foeName, diff ? `${foe.name} · ${diff}` : foe.name);
      setW(this.els.foeHp, foe.hp);
    }
    this.ringen(me);
    if (this.toastT > 0) { this.toastT -= dt; if (this.toastT <= 0) this.els.toast.classList.remove('on'); }
  }

  private careKey = '';
  /** o aviso de sangramento ou a barra está na tela (o rótulo do aparo fica acima) */
  private careOn = false;
  /** do jogador, para a tela de fim: bandagens enquanto vivo e se morreu */
  private bandsLeft = 0;
  /** estava a cavalo da última vez que foi visto vivo */
  private rode = false;
  private died = false;
  /**
   * Cuidados do jogador, na parte de baixo do meio: o aviso de sangramento e a barra da bandagem ou do elixir.
   * `show` = há o que mostrar (vivo, sem replay, câmera de execução nem fim); `warn` = o aviso vale (nas lições, só na
   * de bandagem). Chamado todo quadro, mesmo escondido: guarda as bandagens para a tela de fim.
   */
  care(p: Knight | null, show: boolean, warn: boolean) {
    this.died = !!p?.dead;
    if (p && !p.dead) { this.bandsLeft = p.eq.bandages; this.rode = p.mount >= 0; }
    const me = show && p && !p.dead ? p : null;
    const act = me?.combat.act;
    const busy = act === 'bandage' || act === 'drink';
    const bar = this.els['act-bar'];
    bar.classList.toggle('hidden', !busy);
    if (busy) {
      setText(bar.querySelector('span') as HTMLElement, act === 'bandage' ? 'Enfaixando' : 'Bebendo');
      setW(bar.querySelector('i') as HTMLElement, clamp(me!.combat.t / me!.combat.dur, 0, 1) * 100);
    }
    let w: ReturnType<typeof bleedWarning> = null;
    // agarrado ou no chão o B não sai: ali o que vale é se soltar e levantar
    if (me && warn && !busy && act !== 'held' && me.state !== 'down' && me.state !== 'crawl') {
      let near = Infinity;
      for (const o of me.host.knights) if (o !== me && !o.dead && !me.isAlly(o)) near = Math.min(near, me.distanceTo(o));
      w = bleedWarning(me.bleed, me.eq.bandages, near, me.mount >= 0);
    }
    this.careOn = busy || !!w;
    const key = w ? `${w.text}|${w.heavy}` : '';
    if (key === this.careKey) return;
    this.careKey = key;
    const el = this.els['bleed-mid'];
    el.classList.toggle('hidden', !w);
    el.classList.toggle('heavy', !!w?.heavy);
    if (w) el.innerHTML = w.text.replace(/\[(\w)\]/, (_, key: string) => keyHtml(key));
  }

  /** Marcador do alvo travado (coordenadas de tela) ou null. */
  lockAt(x: number | null, y = 0) {
    const l = this.els.lock;
    if (x === null) { l.classList.add('hidden'); return; }
    l.classList.remove('hidden');
    l.style.transform = `translate(${x.toFixed(0)}px, ${y.toFixed(0)}px)`;
  }

  /** Mostra o valor atual no controle da pausa. */
  setSens(v: number) {
    const sr = this.root.querySelector('.ps-sens input') as HTMLInputElement;
    sr.value = String(v);
    fillRange(sr);
    (this.root.querySelector('.ps-sens output') as HTMLElement).textContent = `${Math.round(v * 100)}%`;
  }

  /** Volume (0..1) no controle da pausa. */
  setVolume(v: number) {
    const vr = this.root.querySelector('.ps-vol input') as HTMLInputElement;
    vr.value = String(v);
    fillRange(vr);
    (this.root.querySelector('.ps-vol output') as HTMLElement).textContent = `${Math.round(v * 100)}%`;
  }

  private lastX = '';
  /** Mira no centro da tela (câmera livre): acende no inimigo, dourada ao alcance, com a parte do corpo e o golpe. */
  crosshair(x: { label: string; on: boolean; reach: boolean } | null) {
    const key = x ? `${x.label}|${x.on}|${x.reach}` : '';
    if (key === this.lastX) return;
    this.lastX = key;
    const el = this.els.xhair;
    el.classList.toggle('hidden', !x);
    if (!x) return;
    el.classList.toggle('on', x.on);
    el.classList.toggle('reach', x.reach);
    this.els['xh-label'].textContent = x.label;
  }

  private climbKey = '';
  /** "Espaço Escalar / Pular por cima" abaixo da mira, olhando para um obstáculo baixo; apagado sem fôlego. null esconde. */
  climbPrompt(text: string | null, dim = false) {
    const key = text ? `${text}|${dim}` : '';
    if (key === this.climbKey) return;
    this.climbKey = key;
    const el = this.els['climb-prompt'];
    el.classList.toggle('hidden', !text);
    el.classList.toggle('dim', dim);
    if (text) (el.querySelector('span') as HTMLElement).textContent = text;
  }

  private xhAt = '';
  /** Mira fora do centro (arco travado: no peito do alvo). null volta ao centro. */
  crosshairAt(x: number | null, y = 0) {
    const v = x === null ? '' : `${x.toFixed(0)}px|${y.toFixed(0)}px`;
    if (v === this.xhAt) return;
    this.xhAt = v;
    const el = this.els.xhair;
    if (x === null) { el.style.left = ''; el.style.top = ''; } else { el.style.left = `${x.toFixed(0)}px`; el.style.top = `${y.toFixed(0)}px`; }
  }

  private dropKey = '';
  /**
   * Régua de queda (arco e besta tensionados, mirando longe): onde o projétil passa a cada distância além do zero, em
   * px a partir do centro da mira (o centro acerta até o zero da arma). null esconde.
   */
  crosshairDrop(ticks: readonly { x: number; y: number; d: number }[] | null) {
    const el = this.els['xh-drop'];
    let key = '';
    if (ticks) for (const t of ticks) key += `${Math.round(t.x)},${Math.round(t.y)},${t.d}|`;
    if (key === this.dropKey) return;
    this.dropKey = key;
    el.classList.toggle('hidden', !ticks || !ticks.length);
    this.els.xhair.classList.toggle('ladder', !!ticks && ticks.length > 0);
    if (!ticks) return;
    while (el.children.length < ticks.length) el.appendChild(document.createElement('i'));
    for (let i = 0; i < el.children.length; i++) {
      const c = el.children[i] as HTMLElement, t = ticks[i];
      c.style.display = t ? '' : 'none';
      if (!t) continue;
      c.style.transform = `translate(${t.x.toFixed(0)}px, ${t.y.toFixed(0)}px)`;
      c.textContent = String(t.d);
    }
  }

  private thru = false;
  /** Mira translúcida (o próprio projétil voando por trás do centro dela). */
  crosshairThru(on: boolean) {
    if (on === this.thru) return;
    this.thru = on;
    this.els.xhair.classList.toggle('thru', on);
  }

  private shakeQ = -1;
  /** Mira do arco tremendo (0..1+): as marcas se abrem do centro quanto mais o braço cansa. */
  crosshairShake(v: number) {
    const q = Math.round(Math.min(1.6, Math.max(0, v)) * 20);
    if (q === this.shakeQ) return;
    this.shakeQ = q;
    this.els['xh-ticks'].style.transform = q ? `scale(${(1 + q / 20 * 0.8).toFixed(2)})` : '';
    this.els.xhair.classList.toggle('shaky', q >= 10);
  }

  /** Marca discreta no inimigo que a mira magnética escolheu (o golpe vai nele). */
  softAt(x: number | null, y = 0) {
    const l = this.els.softmark;
    if (x === null) { if (!l.classList.contains('hidden')) l.classList.add('hidden'); return; }
    l.classList.remove('hidden');
    l.style.transform = `translate(${x.toFixed(0)}px, ${y.toFixed(0)}px)`;
  }

  private leadKey = '';
  /**
   * Marca de antecipação (arco, besta, cajado tensionados): onde pôr a mira para o projétil encontrar quem anda.
   * Losango pequeno e discreto; `a` (0..1) é o quanto aparece; `on`, a mira já está nela. null esconde.
   */
  leadAt(x: number | null, y = 0, a = 1, on = false) {
    const l = this.els.leadmark;
    const key = x === null ? '' : `${x.toFixed(0)}|${y.toFixed(0)}|${(a * 20).toFixed(0)}|${on ? 1 : 0}`;
    if (key === this.leadKey) return;
    this.leadKey = key;
    if (x === null) { l.classList.add('hidden'); return; }
    l.classList.remove('hidden');
    l.classList.toggle('on', on);
    l.style.transform = `translate(${x.toFixed(0)}px, ${y.toFixed(0)}px)`;
    l.style.opacity = (Math.round(a * 20) / 20).toFixed(2);
  }

  private lastSt = -1;
  /** Fôlego como arco em volta da mira (some cheio; pulsa vermelho quando baixo): sem tirar o olho do centro. */
  xhStamina(v: number | null) {
    const q = v === null || v > 0.985 ? -1 : Math.round(v * 100);
    if (q === this.lastSt) return;
    this.lastSt = q;
    this.els['xh-st'].classList.toggle('hidden', q < 0);
    if (q < 0) return;
    const len = 2 * Math.PI * 17;
    this.els['xh-st-fill'].style.strokeDasharray = `${(len * q / 100).toFixed(1)} ${len.toFixed(1)}`;
    this.els['xh-st'].classList.toggle('low', q < 22);
  }

  /** Marcador de acerto na mira: branco no acerto, maior no forte, cinza quando a armadura/arma desviou. */
  hitMark(kind: 'hit' | 'big' | 'def') {
    const el = this.els['xh-hit'];
    el.className = 'xh-hit';
    void el.offsetWidth; // reinicia a animação
    el.classList.add(kind);
  }

  private lastStance = '';
  /** Guarda direcional: cunha acesa no lado escolhido (1 esquerda, 2 cima, 3 direita) e vermelha no lado do golpe que vem.
   * mine null esconde; x/y põem as cunhas em volta do alvo travado (senão no centro). */
  stance(mine: number | null, t: ThreatView | null, x?: number, y?: number) {
    const el = this.els.stance;
    if (mine === null) { if (this.lastStance) { el.classList.add('hidden'); this.lastStance = ''; } return; }
    // lado do golpe na tela: alto = cima; senão o lado +1 do defensor (esquerda dele) é a esquerda da tela
    const foe = !t || t.grab ? 0 : t.h === 'high' && t.side === 0 ? 2 : t.side > 0 ? 1 : t.side < 0 ? 3 : 2;
    const px = x ?? window.innerWidth / 2, py = y ?? window.innerHeight / 2;
    const key = `${mine},${foe},${px.toFixed(0)},${py.toFixed(0)}`;
    if (key === this.lastStance) return;
    this.lastStance = key;
    el.classList.remove('hidden');
    el.style.left = `${px.toFixed(0)}px`; el.style.top = `${py.toFixed(0)}px`;
    for (const [n, c] of [[1, 's-left'], [2, 's-top'], [3, 's-right']] as const) {
      this.els[c].classList.toggle('on', mine === n);
      this.els[c].classList.toggle('foe', foe === n);
    }
  }

  private lastCut = '';
  /** Lado do próximo corte: em volta da barra de altura (`bar`) ou da mira da câmera livre. null esconde. */
  cutSide(m: CutMark | null, bar = false) {
    const key = m ? `${m.from}|${m.on}|${bar}` : '';
    if (key === this.lastCut) return;
    this.lastCut = key;
    this.els.cutside.className = m ? `cutside ${m.from}${m.on ? ' on' : ''}${bar ? ' bar' : ''}` : 'cutside hidden';
  }

  private lastAim = '';
  /** Altura do golpe pela inclinação da câmera: corte (alto/meio/baixo/vertical) e alvo da estocada. null esconde. */
  aim(pitch: number | null) {
    const a = this.els.aim;
    if (pitch === null) { a.classList.add('hidden'); return; }
    a.classList.remove('hidden');
    const cut = pitch > 0.55 ? 'vertical' : pitch > 0.18 ? 'alto' : pitch < -0.22 ? 'baixo' : 'meio';
    const th = pitch > 0.31 ? 'rosto' : pitch > 0.12 ? 'garganta' : pitch > -0.15 ? 'peito' : 'virilha';
    const y = (1 - (Math.max(-0.8, Math.min(0.9, pitch)) + 0.8) / 1.7) * 100;
    const key = `${cut}${th}${y.toFixed(0)}`;
    if (key === this.lastAim) return;
    this.lastAim = key;
    this.els['aim-dot'].style.top = `${y.toFixed(1)}%`;
    this.els['aim-label'].textContent = `${cut} · ${th}`;
    this.els['aim-label'].style.top = `${y.toFixed(1)}%`;
  }

  private lastThreat = '';
  /** Aviso do golpe vindo: seta na direção da linha e anel que fecha até o contato (janela do parry acesa). */
  threat(t: ThreatView | null, mode: WarnMode) {
    const el = this.els.threat;
    if (!t || mode === 'off') { if (this.lastThreat) { el.classList.add('hidden'); this.lastThreat = ''; } return; }
    // ângulo da seta na tela: 0 = direita, -90 = em cima (o lado +1 do cavaleiro é a esquerda dele = esquerda da tela)
    const ang = t.thrust ? 0 : t.h === 'high' ? (t.side === 0 ? -90 : t.side > 0 ? -140 : -40) : t.h === 'low' ? (t.side > 0 ? 140 : 40) : t.side > 0 ? 180 : 0;
    const win = t.eta <= DMG.parry.window, perfect = t.eta <= DMG.parry.perfect;
    const scale = 1 + Math.min(2.4, (t.eta / DMG.parry.window) * 1.15);
    const state = t.grab ? 'grab' : perfect ? 'perfect' : win ? 'win' : 'wind';
    const key = `${t.x.toFixed(0)},${t.y.toFixed(0)},${ang},${state},${t.thrust ? 1 : 0},${t.h},${mode},${scale.toFixed(2)}`;
    if (key === this.lastThreat) return;
    this.lastThreat = key;
    el.classList.remove('hidden');
    el.className = `threat ${state}${t.thrust ? ' thrust' : ''} th-${t.h}${mode === 'dir' ? ' dir' : ''}`;
    el.style.transform = `translate(${t.x.toFixed(0)}px, ${t.y.toFixed(0)}px)`;
    this.els['th-arc'].style.transform = `rotate(${ang}deg)`;
    this.els['th-ring'].style.transform = `translate(-50%, -50%) scale(${scale.toFixed(3)})`;
    const lbl = this.els['th-lbl'];
    // parado abaixo do anel no tamanho máximo (~100 px de raio): o anel não passa por cima e o texto não anda enquanto
    // se lê; sobe o quanto precisar para caber acima do pé da tela, ou do aviso de sangramento e da barra (CSS .bleed-mid)
    const floor = this.careOn ? Math.min(innerHeight * 0.76, innerHeight - 134) - 4 : innerHeight - 8;
    lbl.style.top = `${Math.round(Math.max(36, Math.min(108, floor - t.y - 40)))}px`;
    // um texto só do começo ao fim do golpe (quem muda é a cor, o tamanho e o brilho, pelo CSS do estado)
    const kind = t.grab ? 'grab' : 'parry';
    if (lbl.dataset.kind !== kind) {
      lbl.dataset.kind = kind;
      lbl.innerHTML = t.grab ? `${mouseIcon('l')}<span>Golpeie!</span>` : `${mouseIcon('r')}<span>Aparar</span>`;
    }
  }

  /** Clarão no centro da tela quando o jogador apara (mais forte no perfeito). */
  parryFlash(perfect: boolean) {
    const f = this.els['parry-flash'];
    f.classList.remove('on', 'perfect'); void f.offsetWidth;
    f.classList.add('on'); if (perfect) f.classList.add('perfect');
  }

  /** Fôlego recusou a ação: aviso curto e a barra pisca (no máximo uma vez a cada 1,2 s). */
  private tiredT = 0;
  tired(now: number) {
    if (now - this.tiredT < 1.2) return;
    this.tiredT = now;
    this.toast('Sem fôlego', 0.8);
    const b = this.els.st;
    b.classList.remove('refused'); void b.offsetWidth; b.classList.add('refused');
  }

  toast(text: string, sec = 1.1) {
    const t = this.els.toast;
    t.textContent = text;
    // a animação do CSS dura o tempo pedido (antes ficava sempre em 1,15 s e os avisos longos sumiam cedo)
    t.style.animationDuration = `${Math.max(0.6, sec + 0.05).toFixed(2)}s`;
    t.classList.remove('on'); void t.offsetWidth; t.classList.add('on');
    this.toastT = sec;
  }

  private clearToast() { this.toastT = 0; this.els.toast.classList.remove('on'); }

  /** Painel do agarrão: segurando, as técnicas com a chance de cada uma e o tempo; preso, a luta para se soltar. */
  private ringen(me: Knight | null) {
    const c = me?.combat;
    const p = c?.holdPartner() ?? null;
    let key = '', html = '', title = '', fill = 0, cls = '';
    if (me && c && p && c.act === 'hold' && c.phase === 'wind') {
      const opt = (k: string, name: string, m: HoldMove) => {
        const ch = Math.round(grappleChance(me, p, m) * 100);
        return `<span class="${ch < 35 ? 'bad' : ch > 70 ? 'good' : ''}">${keyHtml(k)}${name} <em>${ch}%</em></span>`;
      };
      html = opt('Esq', 'derrubar', 'throw') + opt('Dir', 'desarmar', 'disarm') + opt('R', 'pomo', 'pommel') + opt('Q', 'empurrar', 'shove');
      // o que pesa na chance (as mesmas parcelas de grappleChance): vigor, peso, equilíbrio do outro, se foi pego aberto
      const dw = me.weight - p.weight;
      const why = [`vigor ${Math.round(me.stamina)} × ${Math.round(p.stamina)}`, dw > 0.05 ? 'você pesa mais' : dw < -0.05 ? 'ele pesa mais' : 'peso igual',
        p.balance < 40 ? 'ele está desequilibrado' : `equilíbrio dele ${Math.round(p.balance)}`, ...(p.combat.grabOpened ? ['pego aberto'] : [])].join(' · ');
      html += `<small class="rg-why">${why}</small>`;
      title = 'Segurando'; key = 'h' + html; fill = 1 - c.t / c.dur; cls = 'hold';
    } else if (me && c && p && c.act === 'held') {
      title = 'Agarrado! Lute para se soltar'; key = 'v'; fill = c.struggle / breakAt(p, me); cls = 'held';
    }
    const el = this.els.ringen;
    el.classList.toggle('hidden', !key);
    if (!key) { this.rgKey = ''; return; }
    if (key !== this.rgKey) {
      this.rgKey = key;
      this.els['rg-title'].textContent = title;
      this.els['rg-opts'].innerHTML = html;
      el.classList.toggle('held', cls === 'held');
    }
    this.els.rgFill.style.width = `${Math.round(clamp(fill, 0, 1) * 100)}%`;
  }

  /** Avisos do jogador: parry, guarda quebrada, fresta, desarme, agarrão. */
  onEvents(events: SimEvent[], player: number, me: Knight | null = null) {
    if (!this.visibleState || player < 0) return;
    for (const e of events) {
      if (e.type === 'parry' && e.knight === player) { this.toast(e.perfect ? 'Aparo perfeito!' : 'Aparado!'); this.parryFlash(e.perfect); }
      else if (e.type === 'parry' && e.victim === player) this.toast(e.perfect ? 'Aparou em cima da hora: você está aberto' : 'Aparou o seu golpe');
      else if (e.type === 'hit' && e.attacker === player && e.riposte && e.damage > 4) this.toast(e.gap ? 'Resposta na fresta!' : 'Resposta!');
      else if (e.type === 'hit' && e.victim === player && e.riposte && e.damage > 4) this.toast('Levou a resposta');
      else if (e.type === 'hit' && e.attacker === player && e.gap && e.damage > 8) this.toast('Na fresta!');
      else if (e.type === 'grab' && e.knight === player && !e.ok) this.toast('Agarrou o vento: aberto');
      else if (e.type === 'grapple' && e.knight === player && e.move !== 'release') this.toast(grappleToast(e.move, e.ok ? 0 : 1, e.weapon), 1.3);
      else if (e.type === 'grapple' && e.victim === player && e.move !== 'release') this.toast(grappleToast(e.move, e.ok ? 2 : 3, e.weapon), 1.3);
      else if (e.type === 'stagger' && e.knight === player && e.strength > 0.85) this.toast('Guarda quebrada');
      else if (e.type === 'disarm' && e.knight === player) this.toast(me?.eq.weapon?.type === 'dagger' ? 'Desarmado: adaga' : 'Desarmado');
      else if (e.type === 'disarm' && e.by === player) this.toast('Desarmou!');
      else if (e.type === 'bandage' && e.knight === player) {
        // começando, a barra diz: o aviso anterior (interrompido...) sai da tela
        if (e.phase === 'start') this.clearToast();
        else if (e.phase === 'done') this.toast('Ferida enfaixada');
        else if (e.phase === 'cut') { if (!me?.dead) this.toast('Interrompido: afaste-se e aperte B de novo', 2.4); }
        else if (e.phase === 'clean') this.toast('Sem ferida aberta', 1.2);
        else if (e.phase === 'mounted') this.toast('Desmonte para enfaixar', 1.6);
        else this.toast('Sem bandagens', 1.2);
      }
      else if (e.type === 'drink' && e.knight === player) {
        if (e.phase === 'start') this.clearToast();
        else if (e.phase === 'done') this.toast('Revigorado');
        else if (e.phase === 'vigor') this.toast('Ainda revigorado', 1.2);
        else if (e.phase === 'full') this.toast('Fôlego e vida cheios', 1.2);
      }
    }
  }

  showEnd(res: MatchResult, player: number, stats: KnightStats[], seconds: number) {
    const won = res.winner === player;
    const e = this.els.end;
    e.classList.toggle('won', won);
    e.classList.remove('champion');
    e.querySelector('h1')!.textContent = won ? 'Vitória' : res.winner < 0 ? 'Ninguém sai andando' : 'Morto';
    e.querySelector('h2')!.textContent = won ? `O adversário: ${deathText(res.cause, res.region)}` : `Você: ${deathText(res.cause, res.region)}`;
    // batalha só de bots (allbots): sem jogador, fica só a duração
    const s: KnightStats | undefined = stats[player];
    const mm = Math.floor(seconds / 60), ss = Math.floor(seconds % 60);
    e.querySelector('.end-stats')!.innerHTML = `${s && stats.length > 2 ? `
      <div><b>${s.kills}</b><span>abates</span></div>` : ''}
      <div><b>${mm}:${String(ss).padStart(2, '0')}</b><span>duração</span></div>${!s ? '' : `
      <div><b>${s.hits}</b><span>golpes que entraram</span></div>
      <div><b>${s.gaps}</b><span>nas frestas</span></div>
      <div><b>${s.parries}${s.perfect ? ` <small>(${s.perfect} perf.)</small>` : ''}</b><span>aparos</span></div>
      <div><b>${s.ripostes}</b><span>respostas que entraram</span></div>${s.ringen ? `
      <div><b>${s.ringen}</b><span>agarrões que deram certo</span></div>` : ''}
      <div><b>${Math.round(s.damage)}</b><span>dano feito</span></div>
      <div><b>${Math.round(s.taken)}</b><span>dano sofrido${takenParts(s)}</span></div>`}`;
    const grid = e.querySelector('.end-stats') as HTMLElement;
    grid.style.setProperty('--cols', String(statCols(grid.children.length)));
    e.querySelector('.end-buttons [data-a="rematch"]')!.innerHTML = 'Revanche <kbd>R</kbd>';
    const tip = this.died && s ? deathReminder(this.bandsLeft, s.bled, this.rode) : '';
    this.els['end-tip'].textContent = tip;
    this.els['end-tip'].classList.toggle('hidden', !tip);
    e.classList.remove('hidden');
    this.endShown = true;
    document.body.classList.add('hud-end');
  }

  /** Torneio e times: troca o título, a linha de baixo e o botão principal da tela de fim. */
  endTexts(title: string, sub: string, next: string, champion = false) {
    const e = this.els.end;
    e.querySelector('h1')!.textContent = title;
    if (sub) e.querySelector('h2')!.textContent = sub;
    e.querySelector('.end-buttons [data-a="rematch"]')!.innerHTML = `${next} <kbd>R</kbd>`;
    e.classList.toggle('champion', champion);
  }

  hideEnd() { this.els.end.classList.add('hidden'); this.endShown = false; document.body.classList.remove('hud-end'); }

  /** Botão de recomeçar da pausa: o texto do modo, ou null para escondê-lo (online e torneio não recomeçam no meio). */
  setRestart(label: string | null) {
    const b = this.els.pause.querySelector('[data-a="rematch"]') as HTMLElement;
    b.classList.toggle('hidden', label === null);
    if (label !== null) b.textContent = label;
  }

  /** "Pular lição" da pausa: só no treino guiado. */
  setSkip(show: boolean) { this.els.pause.querySelector('[data-a="skip"]')!.classList.toggle('hidden', !show); }
  /** Marca o preset gráfico atual nos botões da pausa. */
  setPreset(p: PresetName) { this.els.pause.querySelectorAll<HTMLElement>('[data-p]').forEach((b) => b.classList.toggle('on', b.dataset.p === p)); }

  setPaused(p: boolean) { this.paused = p; this.els.pause.classList.toggle('hidden', !p); document.body.classList.toggle('paused', p); }
  get isPaused() { return this.paused; }
}

/** Quanto do dano sofrido foi sangria e fogo (linha miúda sob o número). */
export function takenParts(s: KnightStats): string {
  const parts: string[] = [];
  if (s.bled >= 1) parts.push(`${Math.round(s.bled)} sangrando`);
  if (s.burned >= 1) parts.push(`${Math.round(s.burned)} no fogo`);
  return parts.length ? `<small>${parts.join(', ')}</small>` : '';
}

function weaponName(t: string): string {
  return ({ dagger: 'Adaga', arming: 'Espada de armas', bastard: 'Espada de mão e meia', longsword: 'Espada longa', montante: 'Montante', axe: 'Machado dinamarquês', mace: 'Maça flangeada', spear: 'Lança', bow: 'Arco longo', crossbow: 'Besta', staff: 'Cajado' } as Record<string, string>)[t] ?? t;
}

/** Nível médio da armadura em texto (menu). */
export function armorSummary(pieces: string[]): string {
  return SLOTS.map((s) => pieces.map((p) => PIECES[p]).find((d) => d?.slot === s)?.name).filter(Boolean).join(', ') || 'só o gibão';
}
