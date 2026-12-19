// Painel de saque/inventário do battle royale (estilo PUBG): à esquerda o baú/corpo aberto e o que está no chão ao
// alcance ("Proximidades"); no meio a bolsa, a munição e as bandagens; à direita o que você veste e empunha.
// Arrastar entre as colunas (ou duplo clique / botão direito) vira uma ação de inventário na entrada do jogador: a sim
// valida e aplica no passo seguinte. O painel só lê a sim; aberto ou fechado é o que a sim diz.
import { itemIcon, stackIcon } from './itemicons.ts';
import type { Sim } from '../sim/sim.ts';
import type { Knight } from '../sim/knight/knight.ts';
import type { ArmorItem, Item, WeaponItem } from '../sim/knight/equipment.ts';
import { ARROW, BOLT, LOOT, PIECES, QUALITIES, SLOTS, SLOT_NAMES, WEAPONS } from '../sim/data.ts';
import { armorScore, integrityFrac, itemName, weaponScore, weaponSlot } from '../sim/br/loot.ts';
import { BattleRoyale } from '../sim/br/br.ts';
import { ARMOR_LOC, BAG_SIZE, L_ARROWS, L_AUTO, L_BAG, L_BANDAGE, L_BOLTS, L_CONT, L_DAGGER, L_GROUND, L_SWORD0, OP_MOVE, isOwnLoc } from '../sim/br/inv.ts';

const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const LAYER_NAME: Record<string, string> = { gambeson: 'acolchoado', mail: 'malha', plate: 'placa' };
const SLOT_TITLE: Record<string, string> = { helmet: 'Elmo', chest: 'Peitoral', arms: 'Braços', gauntlets: 'Manoplas', legs: 'Pernas' };

/** Quanto a arma ainda aguenta (0..1). */
function weaponFrac(w: WeaponItem): number {
  return Math.max(0, Math.min(1, w.integrity / (WEAPONS[w.type].durability * QUALITIES[w.quality].durability)));
}

/** Melhor (1), pior (-1) ou igual (0) ao que você usa no lugar onde ele entraria. */
export function compareItem(me: Knight, it: Item): number {
  const e = me.eq;
  if (it.kind === 'armor') {
    const d = armorScore(it) - armorScore(e.armor[PIECES[it.piece].slot]);
    return d > 8 ? 1 : d < -8 ? -1 : 0;
  }
  if (it.kind !== 'weapon') return 0;
  if (it.type === 'dagger') { const d = weaponScore(it) - weaponScore(e.dagger); return d > 10 ? 1 : d < -10 ? -1 : 0; }
  if (!e.swords[0] || !e.swords[1]) return 1;
  const d = weaponScore(it) - weaponScore(e.swords[weaponSlot(e, it)]);
  return d > 10 ? 1 : d < -10 ? -1 : 0;
}

interface Drag { src: number; uid: number; el: HTMLElement; x: number; y: number; ghost: HTMLElement | null; item: Item }

export class InvPanel {
  readonly root: HTMLDivElement;
  /** ação pedida pelo jogador (o main põe na entrada do próximo passo) */
  onAction: (op: number, src: number, dst: number, uid: number) => void = () => {};
  /** pediu para fechar (botão, Esc, Tab, I) */
  onClose: () => void = () => {};
  private sig = '';
  private t = 0;
  private shown = false;
  private drag: Drag | null = null;
  /** itens do último desenho, por "src:uid" (para o arrasto saber o que leva) */
  private items = new Map<string, Item>();
  private me: Knight | null = null;
  private readonly cols: { left: HTMLElement; bag: HTMLElement; gear: HTMLElement; title: HTMLElement };

  constructor() {
    const r = document.createElement('div');
    r.id = 'invpanel';
    r.className = 'hidden';
    r.innerHTML = `
      <div class="inv-box">
        <div class="inv-head"><h2>Saque</h2><span class="inv-help">arraste entre as colunas · duplo clique ou botão direito: pegar / vestir / guardar · arraste para a esquerda: largar</span>
          <button class="inv-x" title="Fechar (E / Esc / I)">Fechar <kbd>E</kbd></button></div>
        <div class="inv-cols">
          <section class="inv-col inv-left" data-drop="${L_GROUND}"><h3 class="inv-title">Proximidades</h3><div class="inv-scroll"></div></section>
          <section class="inv-col inv-mid"><h3>Bolsa</h3><div class="inv-bag"></div></section>
          <section class="inv-col inv-gear"><h3>Equipamento</h3><div class="inv-body"></div></section>
        </div>
      </div>`;
    document.getElementById('ui')!.appendChild(r);
    this.root = r;
    this.cols = { left: r.querySelector('.inv-scroll')!, bag: r.querySelector('.inv-bag')!, gear: r.querySelector('.inv-body')!, title: r.querySelector('.inv-title')! };
    r.querySelector('.inv-x')!.addEventListener('click', () => this.onClose());
    r.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const el = (e.target as HTMLElement).closest<HTMLElement>('[data-src]');
      if (el) this.auto(el);
    });
    r.addEventListener('dblclick', (e) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>('[data-src]');
      if (el) this.auto(el);
    });
    r.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const el = (e.target as HTMLElement).closest<HTMLElement>('[data-src]');
      if (!el) return;
      const it = this.items.get(`${el.dataset.src}:${el.dataset.uid}`);
      if (!it) return;
      e.preventDefault();
      this.drag = { src: Number(el.dataset.src), uid: Number(el.dataset.uid), el, x: e.clientX, y: e.clientY, ghost: null, item: it };
    });
    window.addEventListener('pointermove', (e) => this.dragMove(e));
    window.addEventListener('pointerup', (e) => this.dragEnd(e));
    window.addEventListener('blur', () => this.cancelDrag());
  }

  get visible() { return this.shown; }

  show(v: boolean) {
    if (v === this.shown) return;
    this.shown = v;
    this.root.classList.toggle('hidden', !v);
    document.body.classList.toggle('inv-on', v);
    if (!v) { this.cancelDrag(); this.sig = ''; }
  }

  /** Duplo clique / botão direito: destino automático (pegar e vestir, guardar na bolsa, equipar da bolsa). */
  private auto(el: HTMLElement) {
    const src = Number(el.dataset.src), uid = Number(el.dataset.uid);
    if (!this.items.has(`${src}:${uid}`)) return;
    this.send(el, src, L_AUTO, uid);
  }

  private send(el: HTMLElement, src: number, dst: number, uid: number) {
    el.classList.add('pending');
    this.onAction(OP_MOVE, src, dst, uid);
    // redesenha daqui a pouco de qualquer jeito (a sim pode ter recusado: o item volta ao normal)
    this.t = 0.3; this.sig = '';
  }

  private dragMove(e: PointerEvent) {
    const d = this.drag;
    if (!d) return;
    if (!d.ghost) {
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) return;
      const g = d.el.cloneNode(true) as HTMLElement;
      g.classList.add('inv-ghost');
      g.style.width = `${d.el.offsetWidth}px`;
      document.body.appendChild(g);
      d.ghost = g;
      d.el.classList.add('dragging');
      // onde dá para soltar
      for (const t of this.root.querySelectorAll<HTMLElement>('[data-drop]')) {
        const loc = Number(t.dataset.drop);
        t.classList.toggle('ok', this.canDrop(d, loc));
      }
      this.root.classList.add('dragging');
    }
    d.ghost.style.left = `${e.clientX + 12}px`;
    d.ghost.style.top = `${e.clientY + 8}px`;
    for (const t of this.root.querySelectorAll<HTMLElement>('.over')) t.classList.remove('over');
    this.dropAt(e.clientX, e.clientY)?.classList.add('over');
  }

  private canDrop(d: Drag, loc: number): boolean {
    if (loc === d.src) return false;
    if (loc === L_CONT || loc === L_GROUND) return isOwnLoc(d.src);
    return BattleRoyale.fits(d.item, loc);
  }

  private dropAt(x: number, y: number): HTMLElement | null {
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    const t = el?.closest<HTMLElement>('[data-drop]');
    return t && this.root.contains(t) && t.classList.contains('ok') ? t : null;
  }

  private dragEnd(e: PointerEvent) {
    const d = this.drag;
    if (!d) return;
    if (d.ghost) {
      const t = this.dropAt(e.clientX, e.clientY);
      if (t) this.send(d.el, d.src, Number(t.dataset.drop), d.uid);
    }
    this.cancelDrag();
  }

  private cancelDrag() {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    d.ghost?.remove();
    d.el.classList.remove('dragging');
    this.root.classList.remove('dragging');
    for (const t of this.root.querySelectorAll<HTMLElement>('.ok, .over')) t.classList.remove('ok', 'over');
    this.sig = ''; // redesenha (o que mudou durante o arrasto)
  }

  /** Chame todo quadro. Mostra o painel quando a sim diz que ele está aberto para `me`. */
  update(dt: number, sim: Sim, me: Knight | null) {
    const br = sim.br;
    const pan = br && me && !me.dead ? br.panel(me) : null;
    this.show(!!pan);
    if (!pan || !br || !me) return;
    this.t -= dt;
    if (this.t > 0 || this.drag) return;
    this.t = 0.1;
    this.me = me;
    const c = pan.container >= 0 ? br.containers[pan.container] : null;
    const inC = c ? br.contents(c) : [];
    const near = br.nearGround(me);
    const e = me.eq;
    const sigItem = (it: Item | null) => (!it ? '-' : it.kind === 'armor' ? `${it.uid}:${Math.round(integrityFrac(it) * 20)}` : it.kind === 'weapon' ? `${it.uid}:${Math.round(weaponFrac(it) * 20)}` : `${it.uid}:${it.kind === 'arrows' || it.kind === 'bolts' ? it.n : 1}`);
    const sig = [pan.container, inC.map(sigItem).join(','), near.map((g) => sigItem(g.item)).join(','), SLOTS.map((s) => sigItem(e.armor[s])).join(','),
      e.swords.map(sigItem).join(','), sigItem(e.dagger), e.active, e.bag.map(sigItem).join(','), e.arrows, e.bolts, e.bandages].join('|');
    if (sig === this.sig) return;
    this.sig = sig;
    this.items.clear();
    // esquerda: baú/corpo e o chão
    let left = '';
    if (c) {
      const title = c.knight >= 0 ? `Corpo de ${sim.knights[c.knight].name}` : LOOT.kinds[c.kind]?.name ?? 'Baú';
      left += `<div class="inv-sec" data-drop="${L_CONT}"><h4>${esc(title)}</h4>${inC.length ? inC.map((it) => this.card(it, L_CONT, me)).join('') : '<p class="inv-empty">vazio</p>'}</div>`;
    }
    left += `<div class="inv-sec inv-ground"><h4>No chão</h4>${near.length ? near.map((g) => this.card(g.item, L_GROUND, me)).join('') : '<p class="inv-empty">nada ao alcance</p>'}</div>`;
    this.cols.left.innerHTML = left;
    this.cols.title.textContent = c ? 'Proximidades' : 'Proximidades';
    // meio: bolsa + munição + bandagens
    let mid = '<div class="inv-bagslots">';
    for (let i = 0; i < BAG_SIZE; i++) mid += this.slot(L_BAG + i, e.bag[i], '', me);
    mid += '</div><h3>Munição e cura</h3>';
    mid += this.stack(L_ARROWS, 'Flechas', e.arrows, ARROW.max, 'arrows');
    mid += this.stack(L_BOLTS, 'Virotes', e.bolts, BOLT.max, 'bolts');
    mid += this.stack(L_BANDAGE, 'Bandagens', e.bandages, LOOT.maxBandages, 'bandage');
    this.cols.bag.innerHTML = mid;
    // direita: armadura (na forma do corpo) e armas
    let gear = '<div class="inv-armor">';
    for (const s of SLOTS) gear += this.slot(ARMOR_LOC[s], e.armor[s], s, me);
    gear += '</div><div class="inv-weapons">';
    gear += this.slot(L_SWORD0, e.swords[0], 'w0', me, e.active === 0);
    gear += this.slot(L_SWORD0 + 1, e.swords[1], 'w1', me, e.active === 1);
    gear += this.slot(L_DAGGER, e.dagger, 'dagger', me, e.active === 2);
    gear += '</div>';
    this.cols.gear.innerHTML = gear;
  }

  /** Cartão de um item (arrastável). */
  private card(it: Item, src: number, me: Knight, cls = ''): string {
    this.items.set(`${src}:${it.uid}`, it);
    const own = isOwnLoc(src);
    let sub = '', bar = -1, q = '';
    if (it.kind === 'armor') {
      const def = PIECES[it.piece];
      sub = `${SLOT_NAMES[def.slot]} · nível ${def.level} · ${LAYER_NAME[def.layer] ?? def.layer}`;
      bar = integrityFrac(it);
    } else if (it.kind === 'weapon') {
      const wt = WEAPONS[it.type];
      q = it.quality;
      sub = `${QUALITIES[it.quality].name} · ${wt.hands > 1 ? 'duas mãos' : 'uma mão'}${it.type === 'crossbow' && it.loaded ? ' · armada' : ''}`;
      bar = weaponFrac(it);
    } else if (it.kind === 'bandage') sub = 'estanca o sangue';
    else sub = it.kind === 'arrows' ? 'para o arco' : 'para a besta';
    const cmp = own && !(src >= L_BAG) ? 0 : compareItem(me, it);
    const arrow = cmp > 0 ? '<b class="cmp up" title="Melhor que o seu">▲</b>' : cmp < 0 ? '<b class="cmp down" title="Pior que o seu">▼</b>' : '';
    const name = it.kind === 'arrows' ? `Flechas (${it.n})` : it.kind === 'bolts' ? `Virotes (${it.n})` : itemName(it);
    return `<div class="it ${it.kind} ${q} ${cls}" data-src="${src}" data-uid="${it.uid}">${itemIcon(it)}<div class="it-t">`
      + `<span class="it-n">${esc(name)}${arrow}</span><span class="it-s">${esc(sub)}</span>`
      + (bar >= 0 ? `<i class="it-bar"><i style="width:${Math.round(bar * 100)}%"></i></i>` : '') + '</div></div>';
  }

  /** Vaga do equipamento ou da bolsa (alvo de soltar; com item, arrastável). */
  private slot(loc: number, it: WeaponItem | ArmorItem | null, area: string, me: Knight, active = false): string {
    const label = area in SLOT_TITLE ? SLOT_TITLE[area] : area === 'w0' ? 'Arma 1' : area === 'w1' ? 'Arma 2' : area === 'dagger' ? 'Adaga' : '';
    return `<div class="slot${area ? ` s-${area}` : ''}${active ? ' on' : ''}${it ? '' : ' empty'}" data-drop="${loc}">`
      + (label ? `<em>${label}${active ? '<i>na mão</i>' : ''}</em>` : '')
      + (it ? this.card(it, loc, me) : '<span class="slot-e">—</span>') + '</div>';
  }

  private stack(loc: number, name: string, n: number, max: number, kind: string): string {
    if (n > 0) this.items.set(`${loc}:0`, kind === 'bandage' ? { kind: 'bandage', uid: 0 } : { kind: kind as 'arrows', uid: 0, n });
    return `<div class="slot stack${n ? '' : ' empty'}" data-drop="${loc}">`
      + `<div class="it ${kind}" ${n ? `data-src="${loc}" data-uid="0"` : ''}>${stackIcon(kind)}<span class="it-n">${name}</span><span class="it-c">${n}/${max}</span></div></div>`;
  }

  /** Para os prints e testes: o painel tem o que a sim tem. */
  get signature() { return this.sig; }
  get owner() { return this.me; }
}
