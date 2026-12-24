// Painel de teclas à direita: todas as ações da situação, fixas e agrupadas; acende o que serve agora. Só lê o estado da sim.
import type { Knight } from '../sim/knight/knight.ts';
import { findExecVictim } from '../sim/combat/execution.ts';
import type { InteractHint } from '../sim/br/br.ts';
import type { ThreatView } from './hud.ts';
import { ELIXIR, SPELL, WEAPONS } from '../sim/data.ts';
import { CLIMB } from '../sim/knight/climb.ts';

/** Alcance do Tab com arco, besta ou cajado (m). */
export const BOW_TAB_RANGE = 60;
/** Inimigo mais perto que isto (m): antes de enfaixar, afaste-se (painel de teclas e aviso no meio da tela). */
export const BLEED_NEAR = 4;
/** Alcance do Tab montado (m): a galope o alvo está longe quase sempre (a pé são 14 m). */
export const MOUNT_TAB_RANGE = 45;

export interface Row { k: string; t: string; hot?: boolean; /** apagada: existe, mas não serve agora */ off?: boolean; /** grupo (título no painel) */ g?: string }

export interface HintCtx {
  me: Knight | null;
  /** alvo travado (ou o inimigo mais perto), se houver */
  foe: Knight | null;
  threat: ThreatView | null;
  loot: InteractHint | null;
  guardDir: boolean;
  locked: boolean;
  /** câmera livre: mostra o recuo com corte e o travar como modo duelo */
  freeCam?: boolean;
  /** arco: Tab está seguindo um alvo */
  bowTrack?: boolean;
  /** cavalo livre ao alcance de E */
  horseNear?: boolean;
  /** montado: andamento e fôlego do cavalo (0..100); slow = devagar o bastante para desmontar */
  ride?: { gallop: boolean; stamina: number; slow: boolean } | null;
  /** battle royale: I abre o inventário */
  inv?: boolean;
  /** painel curto (ver shortRows) */
  short?: boolean;
  /** treino guiado: id da lição em curso (o painel curto mostra também a tecla que ela ensina) */
  lesson?: string;
}

/** Opção do painel de teclas. 'auto': curto até concluir todas as lições do treino, depois completo. */
export type KeysMode = 'auto' | 'full' | 'off';

/** Lê a opção salva: 'off' continua desligado; 'on' (o padrão antigo) e o que não se reconhece viram 'auto'. */
export function keysMode(saved: unknown): KeysMode {
  return saved === 'off' || saved === 'full' ? saved : 'auto';
}

/** Teclas que cada lição ensina: entram no painel curto mesmo sem estarem no essencial (ou apagadas). */
export const LESSON_KEYS: Record<string, string[]> = {
  passos: ['Tab', 'Esq'], guarda: ['Dir'], aparo: ['Dir'], perfeito: ['Dir'], resposta: ['Dir', 'Esq', 'R'], fresta: ['R'],
  chute: ['Q'], mordschlag: ['F', 'Esq'], agarrar: ['C', 'Esq'], execucao: ['C', 'Esq', 'E'], bandagem: ['B'],
};

/** Ações em que keyRows já devolve uma lista própria e curta: passam inteiras. */
const SPECIAL_ACTS = new Set(['held', 'hold', 'exec', 'loot', 'bandage', 'drink']);

/**
 * Painel curto: filtra as linhas de keyRows sem mudar a ordem nem os grupos. Fica o essencial da arma na mão, o urgente,
 * o B quando há o que enfaixar, E e I no battle royale e a tecla da lição em curso.
 */
export function shortRows(rows: Row[], c: HintCtx): Row[] {
  const me = c.me;
  if (!me || SPECIAL_ACTS.has(me.combat.act)) return rows;
  const head = me.eq.weapon ? WEAPONS[me.eq.weapon.type]?.head : undefined;
  const ranged = head === 'bow' || head === 'crossbow' || head === 'staff';
  const core = new Set(me.mount >= 0 && c.ride ? ['Esq', 'Dir', 'Shift', 'E', 'Tab']
    : ranged ? ['Esq', 'Soltar Esq', 'Dir', 'Tab']
    : ['Esq', 'R', 'Dir', 'Espaço', 'Tab', 'Q']);
  if (c.inv) { core.add('E'); core.add('I'); }
  if (me.eq.bandages > 0 && me.bleed > 0.05) core.add('B');
  for (const k of (c.lesson && LESSON_KEYS[c.lesson]) || []) core.add(k);
  // o 'Mouse' da defesa é a própria guarda (direcional); o do movimento é detalhe
  return rows.filter((r) => r.hot || core.has(r.k) || (r.k === 'Mouse' && r.g === 'Defesa'));
}

/** O que o painel mostra: todas as linhas da situação, ou só o essencial. */
export function panelRows(c: HintCtx): Row[] {
  return c.short ? shortRows(keyRows(c), c) : keyRows(c);
}

/**
 * Painel fixo: todas as ações da situação (a pé, com arco, montado), sempre na mesma ordem e em grupos
 * (ataque, defesa, movimento, itens). O que não serve agora fica apagado; o urgente (aparar, contra-golpe,
 * executar, galope) acende. Só momentos que trocam todos os controles (agarrado, segurando, enfaixando,
 * revistando, caído) mostram uma lista própria. Exportada para teste.
 */
export function keyRows(c: HintCtx): Row[] {
  const me = c.me;
  if (!me || me.dead) return [];
  const cb = me.combat;
  const rows: Row[] = [];
  let g = '';
  const add = (k: string, t: string, on = true, hot = false) => rows.push({ k, t, hot: on && hot, off: !on, g });

  if (cb.act === 'held') { g = 'Agarrado'; add('Esq / Dir / Espaço', 'aperte sem parar para se soltar (gasta fôlego)', true, true); return rows; }
  if (cb.act === 'hold') {
    const ex = !!findExecVictim(me);
    g = 'Segurando';
    // a técnica só se escolhe enquanto segura (armado); depois dela, só resta executar quem caiu
    if (cb.phase === 'wind') { add('Esq', 'derrubar'); add('Dir', 'desarmar'); add('R', 'pomo no rosto'); add('Q', 'empurrar'); }
    add('E', 'executar', ex, ex);
    return rows;
  }
  if (cb.act === 'exec') return rows;
  if (cb.act === 'loot' || cb.act === 'bandage' || cb.act === 'drink') {
    g = cb.act === 'loot' ? 'Revistando' : cb.act === 'drink' ? 'Bebendo' : 'Enfaixando';
    const stop = cb.act === 'loot' ? 'parar de revistar' : cb.act === 'drink' ? 'parar de beber' : 'parar de enfaixar';
    add('Q', `chutar (${stop})`, me.stamina >= 4); add('Espaço', `rolar (${stop})`, me.stamina > 12);
    return rows;
  }
  if (me.state !== 'stand' && me.state !== 'roll') return rows; // caído: nada a apertar

  const armed = !!me.eq.weapon;
  const wt = me.eq.weapon ? WEAPONS[me.eq.weapon.type] : undefined;
  const head = wt?.head;
  // pegada (F): só espadas, não a adaga; a de uma mão pula a meia-espada
  const canGrip = !!wt && !head && me.eq.weapon!.type !== 'dagger';
  const grip = canGrip ? cb.grip : 'normal';
  const nextGrip = grip === 'normal' ? (wt!.hands > 1 ? 'meia-espada' : 'mordschlag') : grip === 'half' ? 'mordschlag' : 'empunhadura normal';
  const fd = c.foe && !c.foe.dead ? me.distanceTo(c.foe) : Infinity;
  const near = fd < 5;
  const free = act(me);
  const exec = !!findExecVictim(me);
  const rip = cb.riposte > 0 && armed;
  const rollCut = (me.state === 'roll' || cb.rollT > 0) && armed;
  const threat = c.threat;
  const n = me.eq.bandages, bleeding = me.bleed > 0.05;
  const tabText = c.locked ? 'soltar a trava' : fd < 14 ? (c.freeCam ? 'travar (modo duelo)' : 'travar no alvo') : 'virar para trás';
  // arma de tiro: Tab segue um inimigo até BOW_TAB_RANGE (o main usa o mesmo alcance)
  const bowTab = c.bowTrack ? 'soltar o alvo' : fd < BOW_TAB_RANGE ? 'seguir o alvo do centro' : 'seguir alvo (ninguém: virar)';
  const eRow = () => {
    // E faz uma coisa por vez: executar > saquear > montar
    if (exec) add('E', 'executar', true, true);
    else if (c.loot) add('E', c.loot.label, true, c.loot.useful);
    else if (c.horseNear) add('E', 'montar no cavalo', true, fd > 12);
    // fora do battle royale não há o que saquear
    else add('E', c.inv ? 'executar / saquear / montar' : 'executar / montar', false);
    if (c.inv) add('I', 'inventário e bolsa');
  };
  // de perto, com arma de tiro na mão: chute e agarrão valem igual
  const closeRows = () => { add('Q', 'chute', near, !!c.foe && fd < 2.2); add('C', 'agarrar', fd < 1.8); };
  // elixir (só aparece com frasco na bolsa ou o vigor ainda correndo)
  const nx = me.eq.elixirs;
  const hRow = () => {
    if (me.vigor > 0) add('H', `revigorado (${Math.ceil(me.vigor)} s)${nx > 0 ? `, ${nx} elixi${nx > 1 ? 'res' : 'r'}` : ''}`, false);
    else if (nx <= 0) return;
    else if (me.stamina >= ELIXIR.minStamina && me.hp >= ELIXIR.minHp) add('H', `elixir (${nx}): fôlego e vida cheios`, false);
    else add('H', `beber o elixir: fôlego e vigor (${nx})`, free, (me.stamina < 30 || me.hp < 50) && !near);
  };
  // sangrando forte a linha fica acesa sempre (B no meio de um golpe ou da rolagem é guardado); de perto, manda se afastar
  const bRow = () => add('B', n > 0 ? (bleeding ? (fd < BLEED_NEAR ? `afaste-se e enfaixe (${n})` : `enfaixar: estanca o sangue (${n})`) : `bandagem (${n}): use sangrando`) : 'sem bandagens',
    n > 0 && bleeding && (free || me.bleed > 1), me.bleed > 1);

  if (me.mount >= 0 && c.ride) {
    const r = c.ride;
    g = 'Ataque';
    const ranged = head === 'bow' || head === 'crossbow' || head === 'staff';
    add('Esq', !armed ? 'sem arma'
      : head === 'bow' ? (me.eq.arrows > 0 ? `segurar: tensionar (${me.eq.arrows} flechas)` : 'sem flechas: pancada com o arco')
      : head === 'crossbow' ? (me.eq.weapon!.loaded ? 'segurar: mirar, soltar: disparar' : me.eq.bolts > 0 ? (r.gallop ? 'recarregar (só fora do galope)' : 'recarregar (devagar)') : 'sem virotes: pancada com a besta')
      : head === 'staff' ? (me.eq.essence >= SPELL.ember.cost ? 'segurar: brasa' : 'sem essência: bordão')
      : r.gallop ? 'golpe a galope (mais forte)' : head === 'spear' ? 'estocar do cavalo' : 'golpe montado', armed, !ranged && r.gallop && fd < 8);
    if (armed && grip !== 'mordschlag') add('R', head === 'staff' ? (me.eq.essence >= SPELL.wave.cost ? 'repulsão' : 'estocada com o cajado') : head === 'spear' ? 'varrer com a ponta'
      : head === 'bow' || head === 'crossbow' ? pokeText(head) : 'estocada');
    if (head === 'spear') add('T', tossText(cb), free || cb.tossing, cb.tossing);
    add('Espaço', 'empinar e pisotear', true, fd < 3);
    g = 'Defesa';
    add('Dir', 'guarda', armed, false);
    g = 'Cavalo';
    // a sim galopa com o fôlego do cavalo acima de 4
    add('Shift', r.stamina <= 4 ? 'cavalo sem fôlego' : r.stamina < 20 ? 'galopar (cavalo cansando)' : 'galopar (atropela)', r.stamina > 4, r.gallop && fd < 12);
    // de cara com o outro montado as cabeças dos cavalos ficam no meio: ninguém se alcança, recue e passe ao lado
    add('S', 'recuar o cavalo', true, r.slow && fd < 3.5);
    // sangrando forte, só a pé se enfaixa: a linha acende
    add('E', r.slow ? 'desmontar' : 'desmontar (pare antes)', r.slow, me.bleed > 1 && n > 0);
    add('Tab', ranged ? bowTab : c.locked ? 'soltar a trava' : fd < MOUNT_TAB_RANGE ? 'travar no alvo' : 'virar para trás');
    return rows;
  }

  if (head === 'crossbow') {
    const bolts = me.eq.bolts, loaded = !!me.eq.weapon!.loaded, aiming = cb.act === 'draw' && cb.phase === 'wind';
    g = 'Besta';
    if (cb.act === 'reload') add('Esq', `recarregando… (${bolts} virotes na bolsa)`, false);
    else if (aiming) add('Soltar Esq', cb.draw >= 1 ? 'disparar' : 'disparar (erguendo)', true, cb.draw >= 1);
    else if (loaded) add('Esq', `segurar: mirar, soltar: disparar (+${bolts} virotes)`, free, fd < 40 && fd > 4);
    else add('Esq', bolts > 0 ? `recarregar, 2,6 s (${bolts} virotes)` : 'sem virotes: pancada com a besta', free, bolts > 0 && fd > 6);
    add('Dir', 'guarda');
    add('R', pokeText('crossbow'), free, fd < 1.8);
    add('3', me.eq.dagger ? 'sacar a adaga' : 'sem adaga', !!me.eq.dagger && free, fd < 3.5);
    closeRows();
    g = 'Movimento';
    add('Shift', 'correr'); spaceRow(add, me); add('Tab', bowTab, true, !!c.bowTrack);
    if (c.bowTrack) add('Mouse', 'mira em volta do alvo (queda, adiantar)');
    if (c.freeCam) add('Alt', 'olhar em volta');
    g = 'Itens';
    eRow(); bRow(); hRow();
    return rows;
  }

  if (head === 'staff') {
    const ess = Math.floor(me.eq.essence), casting = cb.act === 'draw' && cb.phase === 'wind';
    const E = SPELL.ember.cost, W = SPELL.wave.cost;
    g = 'Cajado';
    if (casting) add('Soltar Esq', cb.draw >= 1 ? 'lançar a brasa' : 'lançar (concentrando)', true, cb.draw >= 1);
    else add('Esq', ess >= E ? `segurar: brasa (gasta ${E} de essência)` : 'sem essência: bordão', free, ess >= E && fd < 30 && fd > 3);
    add('R', ess >= W ? `repulsão: empurra quem está na frente (gasta ${W})` : 'sem essência: estocada com o cajado', free, ess >= W && fd < 3.5);
    add('Dir', casting ? 'desistir' : 'guarda');
    add('3', me.eq.dagger ? 'sacar a adaga' : 'sem adaga', !!me.eq.dagger && free, ess < E && fd < 3.5);
    closeRows();
    g = 'Movimento';
    add('Shift', 'correr'); spaceRow(add, me); add('Tab', bowTab, true, !!c.bowTrack);
    if (c.freeCam) add('Alt', 'olhar em volta');
    g = 'Itens';
    eRow(); bRow(); hRow();
    return rows;
  }

  if (head === 'bow') {
    const arrows = me.eq.arrows, drawing = cb.act === 'draw' && cb.phase === 'wind';
    g = 'Arco';
    if (drawing) add('Soltar Esq', cb.draw >= 0.95 ? 'atirar (tensão máxima)' : 'atirar', true, cb.draw >= 0.95);
    else add('Esq', arrows > 0 ? `segurar: tensionar (${arrows} flechas)` : 'sem flechas: pancada com o arco', free, arrows > 0 && fd < 30 && fd > 4);
    add('Dir', drawing ? 'desistir do tiro' : 'guarda');
    add('R', pokeText('bow'), free && !drawing, fd < 1.8);
    add('3', me.eq.dagger ? 'sacar a adaga' : 'sem adaga', !!me.eq.dagger && free, fd < 3.5);
    closeRows();
    g = 'Movimento';
    add('Shift', 'correr'); spaceRow(add, me); add('Tab', bowTab, true, !!c.bowTrack);
    if (c.bowTrack) add('Mouse', 'mira em volta do alvo (queda, adiantar)');
    if (c.freeCam) add('Alt', 'olhar em volta');
    g = 'Itens';
    eRow(); bRow(); hRow();
    return rows;
  }

  g = 'Ataque';
  const combo = (cb.act === 'cut' || cb.act === 'thrust' || cb.act === 'mord') && cb.phase === 'recover' && armed;
  const fin = combo && (head === 'axe' ? cb.chain % 3 === 1 : head === 'mace' ? cb.chain % 2 === 0 : head === 'spear' ? cb.chain % 3 === 1 : false);
  if (rip) add('Esq', 'contra-golpe', true, true);
  else if (rollCut) add('Esq', 'golpe saindo do rolamento', true, true);
  else if (threat?.grab) add('Esq', 'golpe vence o agarrão', armed, true);
  else if (fin) add('Esq', head === 'axe' ? 'machadada de cima' : head === 'mace' ? 'pancada de cima' : 'estocada longa', true, true);
  else if (combo) add('Esq', 'encadear');
  else add('Esq', !armed ? 'sem arma' : head === 'spear' ? 'estocar (3ª seguida vai longe)' : head === 'axe' ? 'machadada (A/D o lado)' : head === 'mace' ? 'pancada (amassa a placa)'
    : grip === 'half' ? 'estocada de meia-espada' : grip === 'mordschlag' ? 'mordschlag: o punho martela'
    : c.guardDir && c.locked ? 'cortar do lado da guarda' : 'cortar (A/D escolhe o lado)', armed);
  const mord = grip === 'mordschlag';
  add('R', mord ? 'sem estocada no mordschlag' : rip ? 'contra-golpe de ponta' : rollCut ? 'estocada saindo do rolamento' : head === 'spear' ? 'varrer com a ponta' : head ? 'estocada curta' : 'estocada',
    armed && !mord, !mord && (rip || rollCut));
  add('Shift+Esq', 'investida (correndo)', armed && (me.anim.sprint || (fd > 2.4 && fd < 8)));
  // o recuo solta o golpe do esquerdo da arma: corte nas espadas, pancada na maça, machadada, estocada na lança
  if (c.freeCam) add('S+Esq', `recuo com ${head === 'mace' ? 'pancada' : head === 'axe' ? 'machadada' : head === 'spear' ? 'estocada' : 'corte'}`, armed && !c.locked && near);
  if (head === 'spear') add('T', tossText(cb), free || cb.tossing, cb.tossing || (fd > 5 && fd < 20));
  else if (me.anim.shield > 0) add('T', 'golpe de escudo: empurra e quebra a guarda', me.stamina >= 4, !!c.foe && c.foe.combat.guard && fd < 1.6);
  add('Q', 'chute quebra a guarda', near, !!c.foe && c.foe.combat.guard && fd < 2.6);
  add('C', 'agarrar', fd < 1.8);
  // segurar meio segundo (um toque sem querer não vira a espada na mão)
  if (canGrip) add('F', `segure: ${nextGrip}`, free);
  g = 'Defesa';
  const shield = me.anim.shield > 0;
  if (threat && !threat.grab) add('Dir', shield ? 'escudo: aparar no tempo' : 'aparar no tempo', true, true);
  else if (c.guardDir && c.locked && !shield) add('Mouse', 'puxe ↑ ← → para pôr a guarda');
  else add('Dir', shield ? 'erguer o escudo (no tempo: aparar)' : 'guarda (no tempo: aparar)');
  spaceRow(add, me);
  g = 'Movimento';
  add('Shift', 'correr');
  add('Tab', tabText);
  if (c.locked && !c.guardDir) add('Mouse', '↑ ↓ altura · puxão ← → troca');
  if (c.freeCam && !c.locked) { add('Alt', 'olhar em volta'); add('V', 'trocar ombro'); }
  g = 'Itens';
  eRow(); bRow(); hRow();
  return rows;
}

/** Espaço: escalar/pular por cima olhando para um obstáculo baixo (a sim diz em climbHint), senão rolar. */
function spaceRow(add: (k: string, t: string, on?: boolean, hot?: boolean) => void, me: Knight) {
  if (me.climbHint) add('Espaço', me.climbHint === 2 ? 'pular por cima' : 'escalar', me.stamina >= CLIMB.minStamina, true);
  else add('Espaço', 'rolar');
}

/** T com a lança. */
function tossText(cb: Knight['combat']) { return cb.tossing ? 'solte T: arremessar' : 'segurar: mirar o arremesso'; }

/** Livre para começar algo (sem golpe, sem tiro em andamento). */
/** R com arco ou besta: estocada curta com a arma de tiro (a pé e a cavalo, o mesmo texto). */
function pokeText(head: 'bow' | 'crossbow') { return head === 'bow' ? 'estocada com o arco' : 'estocada com a besta'; }

function act(me: Knight) { return me.combat.act === 'none'; }

export class KeyHints {
  readonly root: HTMLDivElement;
  private key = '';
  private t = 0;
  enabled = true;

  constructor() {
    const r = document.createElement('div');
    r.id = 'keyhints';
    r.className = 'hidden';
    document.getElementById('ui')!.appendChild(r);
    this.root = r;
    // janela mudou de tamanho: mede de novo na próxima atualização
    addEventListener('resize', () => { this.key = ''; this.t = 0; });
  }

  hide() { this.key = ''; this.t = 0; this.root.classList.add('hidden'); this.root.innerHTML = ''; }

  /** Chame todo quadro; o DOM só muda quando a lista muda (e no máximo 10 vezes por segundo). */
  update(dt: number, ctx: HintCtx | null) {
    this.t -= dt;
    if (this.t > 0) return;
    this.t = 0.1;
    const rows = this.enabled && ctx ? panelRows(ctx) : [];
    const key = rows.map((r) => `${r.g}|${r.k}|${r.t}|${r.hot ? 1 : r.off ? 2 : 0}`).join(';');
    if (key === this.key) return;
    this.key = key;
    this.root.classList.toggle('hidden', !rows.length);
    let html = '', grp = '';
    for (const r of rows) {
      if (r.g && r.g !== grp) { grp = r.g; html += `<div class="kg">${esc(grp)}</div>`; }
      html += `<div class="kh${r.hot ? ' hot' : r.off ? ' off' : ''}"><span>${esc(r.t)}</span><b class="keys">${keyHtml(r.k)}</b></div>`;
    }
    this.root.innerHTML = html;
    this.fit();
  }

  /** Janela baixa (ex.: 1024×576): encolhe o painel inteiro para caber, em vez de cortar as últimas linhas. */
  private fit() {
    const r = this.root;
    r.style.maxHeight = '';
    r.style.removeProperty('--khs');
    if (r.classList.contains('hidden')) return;
    const avail = parseFloat(getComputedStyle(r).maxHeight);
    const s = fitScale(r.scrollHeight, avail);
    if (s >= 1) return;
    r.style.maxHeight = 'none';
    r.style.setProperty('--khs', s.toFixed(3));
  }
}

/** Escala do painel de teclas: 1 se a altura natural cabe no espaço, senão encolhe até caber (não abaixo de 0,6). */
export function fitScale(natural: number, avail: number): number {
  if (!(natural > 0) || !(avail > 0) || natural <= avail) return 1;
  return Math.max(0.6, avail / natural);
}

/** Ícone de mouse com o botão aceso (esquerdo, direito ou só o corpo). */
export function mouseIcon(btn: 'l' | 'r' | 'm'): string {
  const on = (b: string) => (btn === b ? ' class="on"' : '');
  return `<svg class="mouse" viewBox="0 0 20 28" aria-label="${btn === 'l' ? 'botão esquerdo' : btn === 'r' ? 'botão direito' : 'mouse'}">`
    + `<path${on('l')} d="M9.3 1.2C4.8 1.6 2 4.6 2 9v2.2h7.3z"/><path${on('r')} d="M10.7 1.2c4.5.4 7.3 3.4 7.3 7.8v2.2h-7.3z"/>`
    + `<path class="body" d="M2 12.6h16V19c0 4.6-3.6 7.8-8 7.8S2 23.6 2 19z"/></svg>`;
}

/** Tecla do painel em HTML: 'Esq' e 'Dir' viram o mouse; 'A / B' e 'A+B' viram teclas separadas; 'Soltar X', a palavra e a tecla. */
export function keyHtml(k: string): string {
  const one = (t: string): string => (t.startsWith('Soltar ') ? `<i>soltar</i>${one(t.slice(7))}` : t === 'Esq' ? mouseIcon('l') : t === 'Dir' ? mouseIcon('r') : t === 'Mouse' ? mouseIcon('m') : `<kbd>${esc(t)}</kbd>`);
  return k.split(' / ').map((alt) => alt.split('+').map(one).join('<i>+</i>')).join('<i>/</i>');
}

function esc(s: string) { return s.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;')); }
