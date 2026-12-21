// Saque: recipientes (casas, carroças, baús, armeiros, acampamentos), cadáveres e armas soltas no chão.
// Quem saqueia leva o que melhora o equipamento; o que trocou fica no lugar (outro pode pegar).
import { ARROW, BOLT, LOOT, PIECES, QUALITIES, SHIELDS, SHIELD_LOOKS, WEAPONS, type QualityId, type ShieldTypeId, type WeaponTypeId } from '../data.ts';
import { ammoUsable, isRanged, makeArmor, makeShield, makeWeapon, type ArmorItem, type Equipment, type Item, type ShieldItem, type WeaponItem } from '../knight/equipment.ts';
import type { Knight } from '../knight/knight.ts';
import type { Rng } from '../rng.ts';
import { B } from '../skeleton.ts';
import type { V3 } from '../math.ts';
import type { LootSpot } from '../world/types.ts';
import { ARMOR_LOC, BAG_SIZE, L_ARROWS, L_BAG, L_BANDAGE, L_BOLTS, L_DAGGER, L_ELIXIR, L_SHIELD, L_SWORD0, R_ARROWS_FULL, R_BAG_FULL, R_BANDAGES_FULL, R_BOLTS_FULL, R_ELIXIRS_FULL, R_FIT,
  R_NO_BOW, R_NO_XBOW, isBagLoc, isOwnLoc } from './inv.ts';

export interface Container {
  id: number;
  kind: string;
  pos: V3;
  yaw: number;
  reach: { x: number; z: number };
  items: Item[];
  /** já foi aberto por alguém (tampa aberta) */
  opened: boolean;
  /** cadáver: id do cavaleiro morto (os itens dele contam), senão -1 */
  knight: number;
  /** muda quando o conteúdo muda (render) */
  version: number;
}

export const BANDAGE_NAME = 'Bandagem';
export const ELIXIR_NAME = 'Elixir de ervas';

export function itemName(it: Item): string {
  if (it.kind === 'bandage') return BANDAGE_NAME;
  if (it.kind === 'elixir') return ELIXIR_NAME;
  if (it.kind === 'armor') return PIECES[it.piece].name;
  if (it.kind === 'arrows') return `Aljava (${it.n} flechas)`;
  if (it.kind === 'bolts') return `Virotes (${it.n})`;
  if (it.kind === 'shield') return SHIELDS[it.type].name;
  const q = it.quality === 'common' ? '' : ` ${QUALITIES[it.quality].name}`;
  return `${WEAPONS[it.type].name}${q}`;
}

function pickWeighted<T>(rng: Rng, list: [T, number][]): T {
  let tot = 0;
  for (const [, w] of list) tot += w;
  let r = rng.next() * tot;
  for (const [v, w] of list) { r -= w; if (r <= 0) return v; }
  return list[list.length - 1][0];
}

export function rollLoot(kind: string, rng: Rng): Item[] {
  const def = LOOT.kinds[kind];
  if (!def) return [];
  const n = def.rolls[0] + rng.int(def.rolls[1] - def.rolls[0] + 1);
  const out: Item[] = [];
  const qual = Object.entries(def.quality) as [QualityId, number][];
  for (let i = 0; i < n; i++) {
    const s = pickWeighted(rng, def.items);
    if (s === 'nothing') continue;
    if (s === 'bandage') { out.push({ kind: 'bandage', uid: 0 }); continue; }
    if (s === 'arrows') { out.push({ kind: 'arrows', uid: 0, n: ARROW.quiver[0] + rng.int(ARROW.quiver[1] - ARROW.quiver[0] + 1) }); continue; }
    if (s === 'bolts') { out.push({ kind: 'bolts', uid: 0, n: BOLT.quiver[0] + rng.int(BOLT.quiver[1] - BOLT.quiver[0] + 1) }); continue; }
    const [k, id] = s.split(':');
    if (k === 'armor') out.push(makeArmor(id));
    else if (k === 'weapon') out.push(makeWeapon(id as WeaponTypeId, pickWeighted(rng, qual)));
    else if (k === 'shield') out.push(makeShield(id as ShieldTypeId, rng.int(SHIELD_LOOKS[id as ShieldTypeId].length)));
  }
  // armas de corpo a corpo +20% (pedido do dono) sem mexer no resto: uma arma de mão a mais com a chance que soma 20%
  // à média de armas de mão deste tipo de baú (o resto continua com a mesma média)
  const extra = meleeExtraChance(def);
  if (extra > 0 && rng.next() < extra) {
    const id = pickWeighted(rng, meleeList(def)).split(':')[1] as WeaponTypeId;
    out.push(makeWeapon(id, pickWeighted(rng, qual)));
  }
  // elixir: sorteio à parte (não tira a vez de nenhum item da tabela)
  if (def.elixir && rng.next() < def.elixir) out.push({ kind: 'elixir', uid: 0 });
  return out;
}

const MELEE_BONUS = 0.2;
const isMeleeEntry = (s: string) => s.startsWith('weapon:') && !isRanged(s.slice(7) as WeaponTypeId);
const _meleeLists = new Map<object, [string, number][]>();
function meleeList(def: { items: [string, number][] }): [string, number][] {
  let l = _meleeLists.get(def);
  if (!l) { l = def.items.filter(([s]) => isMeleeEntry(s)); _meleeLists.set(def, l); }
  return l;
}
/** Chance da arma de mão extra: 20% da média de armas de mão por baú desse tipo (média de sorteios × fatia das de mão). */
export function meleeExtraChance(def: { rolls: number[]; items: [string, number][] }): number {
  let tot = 0, melee = 0;
  for (const [s, w] of def.items) { tot += w; if (isMeleeEntry(s)) melee += w; }
  if (!tot || !melee) return 0;
  return Math.min(1, MELEE_BONUS * ((def.rolls[0] + def.rolls[1]) / 2) * (melee / tot));
}

export function makeContainers(spots: LootSpot[], rng: Rng): Container[] {
  return spots.map((s, i) => ({ id: i, kind: s.kind, pos: { ...s.pos }, yaw: s.yaw, reach: { ...s.reach }, items: rollLoot(s.kind, rng), opened: false, knight: -1, version: 0 }));
}

// ---------------------------------------------------------------- valor dos itens
// A IA avalia o saque de tudo à volta várias vezes por segundo: as contas abaixo não criam listas nem objetos por
// chamada (listas e o plano de rascunho são do módulo, reaproveitados sem encolher) e as notas (armorScore,
// weaponScore) saem num campo fixo (sc) em vez de número devolvido, que vira objeto no heap quando o V8 não embute a
// função. A ordem dos itens e das somas é a mesma de antes, número a número.
/** Object.keys(def.covers) de cada peça, guardado (mesma ordem) */
const coverKeys = new Map<string, string[]>();
/** saídas das contas de valor: f = integrityFrac, v = nota */
const sc = { f: 0, v: 0 };
function integrityFracIO(a: ArmorItem): void {
  const def = PIECES[a.piece];
  let keys = coverKeys.get(a.piece);
  if (!keys) coverKeys.set(a.piece, (keys = Object.keys(def.covers)));
  let s = 0, n = 0;
  for (const r of keys) { s += Math.max(0, (a.integrity as Record<string, number>)[r] ?? 0) / def.integrity; n++; }
  sc.f = n ? s / n : 0;
}
export function integrityFrac(a: ArmorItem): number { integrityFracIO(a); return sc.f; }
function armorScoreIO(a: ArmorItem | null): void {
  if (!a) { sc.v = 0; return; }
  integrityFracIO(a);
  const f = sc.f;
  sc.v = f <= 0.02 ? 0 : (PIECES[a.piece].level * 100 + 20) * (0.35 + 0.65 * f);
}
export function armorScore(a: ArmorItem | null): number { armorScoreIO(a); return sc.v; }
function weaponScoreIO(w: WeaponItem | null): void {
  if (!w) { sc.v = 0; return; }
  const wt = WEAPONS[w.type];
  const q = w.quality === 'fine' ? 45 : w.quality === 'rusty' ? -35 : 0;
  sc.v = wt.tier * 100 + 60 + q + 20 * Math.min(1, w.integrity / (wt.durability * QUALITIES[w.quality].durability));
}
export function weaponScore(w: WeaponItem | null): number { weaponScoreIO(w); return sc.v; }
/** Valor do escudo: o grande protege mais; gasto, vale menos. */
export function shieldScore(sh: ShieldItem | null): number {
  if (!sh) return 0;
  const d = SHIELDS[sh.type];
  return (sh.type === 'heater' ? 120 : 90) * (0.3 + 0.7 * Math.max(0, sh.integrity) / d.integrity);
}

/** O que o morto ainda carrega no corpo: armadura que ainda presta, armas, escudo e a bolsa. Bandagens, elixires e munição vão para o
 *  recipiente do cadáver na hora da morte (viram itens com uid). */
export function corpseItems(dead: Knight): Item[] {
  return corpseItemsInto(dead, []);
}
/** Vagas da armadura na ordem de Object.keys(e.armor) (a mesma em todo Equipment) */
let armorKeys: (keyof Equipment['armor'])[] | null = null;
/** corpseItems acrescentando em out (sem lista nova) */
export function corpseItemsInto(dead: Knight, out: Item[]): Item[] {
  const e = dead.eq;
  const keys = armorKeys ?? (armorKeys = Object.keys(e.armor) as (keyof typeof e.armor)[]);
  for (const s of keys) { const a = e.armor[s]; if (a && armorScore(a) > 0) out.push(a); }
  for (const w of e.swords) if (w) out.push(w);
  if (e.dagger) out.push(e.dagger);
  if (e.shield) out.push(e.shield);
  for (const b of e.bag) if (b) out.push(b);
  return out;
}

export interface TakePlan { items: Item[]; armor: number; weapons: number; bandages: number; elixirs: number; arrows: number; bolts: number }

/** A arma de tiro ainda tem com o que atirar (flechas, virotes; o cajado não gasta munição)? Com `items`, a munição
 *  achada junto (no mesmo baú ou cadáver) também conta. */
function rangedLoaded(e: Equipment, w: WeaponItem | null, items?: readonly Item[]): boolean {
  if (w?.type === 'bow') return e.arrows > 0 || !!items?.some((it) => it.kind === 'arrows');
  if (w?.type === 'crossbow') return e.bolts > 0 || !!w.loaded || !!items?.some((it) => it.kind === 'bolts');
  return w?.type === 'staff';
}

/** Valor da arma na vaga do cinto: arco ou besta sem munição é só um porrete ruim e vale zero (qualquer arma de corpo a
 *  corpo toma o lugar dela; os bots andavam com o arco vazio no lugar da segunda espada). */
export function beltScore(e: Equipment, w: WeaponItem | null, items?: readonly Item[]): number {
  if (!w) return 0;
  return isRanged(w.type) && !rangedLoaded(e, w, items) ? 0 : weaponScore(w);
}

/** Em qual vaga do cinto entra a arma (mesma regra do planTake): vaga livre; a de tiro troca a do mesmo tipo;
 *  a de corpo a corpo troca a pior, mas não a de tiro que ainda tem munição se houver outra arma. */
export function weaponSlot(e: Equipment, w: WeaponItem): 0 | 1 {
  const s = e.swords;
  if (!s[0]) return 0;
  if (!s[1]) return 1;
  if (isRanged(w.type)) { const r = s.findIndex((x) => isRanged(x?.type)); if (r === 0 || r === 1) return r; }
  let worst: 0 | 1 = beltScore(e, s[0]) <= beltScore(e, s[1]) ? 0 : 1;
  if (!isRanged(w.type) && isRanged(s[worst]?.type) && rangedLoaded(e, s[worst])) worst = worst === 0 ? 1 : 0;
  return worst;
}

/** O que o cavaleiro levaria desta lista (melhora o equipamento). */
export function planTake(k: Knight, items: Item[]): TakePlan {
  const buf: PlanBuf = { items: [], n: 0, armor: 0, weapons: 0, bandages: 0, elixirs: 0, arrows: 0, bolts: 0 };
  planInto(k, items, buf);
  return { items: buf.items, armor: buf.armor, weapons: buf.weapons, bandages: buf.bandages, elixirs: buf.elixirs, arrows: buf.arrows, bolts: buf.bolts };
}

/** Plano em construção: items[0..n) valem (o resto da lista é sobra de uma chamada anterior). */
interface PlanBuf { items: Item[]; n: number; armor: number; weapons: number; bandages: number; elixirs: number; arrows: number; bolts: number }
// rascunhos do planInto (nada aqui sobrevive à chamada; as listas não encolhem, para não realocar)
const _slotK: string[] = [], _slotI: ArmorItem[] = [], _swords: WeaponItem[] = [];
let _swScore = new Float64Array(8);
const _have = new Float64Array(2), _bowAt: boolean[] = [false, false];

/**
 * O mesmo que lista.sort((a, b) => weaponScore(b) - weaponScore(a)) em _swords[0..n), com as notas já calculadas em
 * _swScore: a ordenação do V8 para listas curtas (menos de 64), passo a passo (sequência inicial, invertida se
 * descendente, e inserção binária; comparação NaN vale 0), para dar exatamente a mesma ordem sem alocar.
 */
function sortSwords(n: number): void {
  const a = _swords, s = _swScore;
  if (n < 2) return;
  // cmp(x, y) = nota(y) - nota(x)
  let order = s[0] - s[1];
  if (order !== order) order = 0;
  const desc = order < 0;
  let run = 2;
  for (let i = 2; i < n; i++) {
    order = s[i - 1] - s[i];
    if (order !== order) order = 0;
    if (desc ? order >= 0 : order < 0) break;
    run++;
  }
  if (desc) for (let i = 0, j = run - 1; i < j; i++, j--) { const t = a[i]; a[i] = a[j]; a[j] = t; const u = s[i]; s[i] = s[j]; s[j] = u; }
  for (let start = run; start < n; start++) {
    const pivot = a[start], ps = s[start];
    let left = 0, right = start;
    while (left < right) {
      const mid = left + ((right - left) >> 1);
      let o = s[mid] - ps;
      if (o !== o) o = 0;
      if (o < 0) right = mid; else left = mid + 1;
    }
    for (let p = start; p > left; p--) { a[p] = a[p - 1]; s[p] = s[p - 1]; }
    a[left] = pivot; s[left] = ps;
  }
}

function push(plan: PlanBuf, it: Item) { plan.items[plan.n++] = it; }

/** planTake escrevendo em plan (zerado antes). */
function planInto(k: Knight, items: Item[], plan: PlanBuf): void {
  const e = k.eq;
  plan.n = 0; plan.armor = 0; plan.weapons = 0; plan.bandages = 0; plan.elixirs = 0; plan.arrows = 0; plan.bolts = 0;
  // armadura: a melhor peça por slot, se for melhor que a vestida (slots na ordem em que aparecem)
  let nSlot = 0;
  for (const it of items) {
    if (it.kind !== 'armor') continue;
    const slot = PIECES[it.piece].slot;
    let j = 0;
    while (j < nSlot && _slotK[j] !== slot) j++;
    if (j === nSlot) { _slotK[nSlot] = slot; _slotI[nSlot] = it; nSlot++; continue; }
    armorScoreIO(it); const a = sc.v;
    armorScoreIO(_slotI[j]);
    if (a > sc.v) _slotI[j] = it;
  }
  for (let j = 0; j < nSlot; j++) {
    const it = _slotI[j];
    armorScoreIO(it); const a = sc.v;
    armorScoreIO(e.armor[_slotK[j] as keyof typeof e.armor]);
    if (a > sc.v + 8) { push(plan, it); plan.armor++; }
  }
  // armas: as duas melhores espadas entre as atuais e as achadas; adaga se não tiver
  let nSw = 0;
  for (const it of items) if (it.kind === 'weapon' && it.type !== 'dagger') {
    if (nSw >= _swScore.length) { const t = new Float64Array(_swScore.length * 2); t.set(_swScore); _swScore = t; }
    weaponScoreIO(it); _swScore[nSw] = sc.v; _swords[nSw++] = it;
  }
  if (nSw >= 64) { // (nunca numa lista de saque; aqui só para a ordem continuar a do sort do motor)
    const l = _swords.slice(0, nSw).sort((a, b) => weaponScore(b) - weaponScore(a));
    for (let i = 0; i < nSw; i++) { _swords[i] = l[i]; weaponScoreIO(l[i]); _swScore[i] = sc.v; }
  } else sortSwords(nSw);
  // arco ou besta sem munição (nem consigo nem aqui) vale zero: a arma de corpo a corpo toma o lugar dele
  const have = _have, bowAt = _bowAt;
  have[0] = beltScore(e, e.swords[0], items); bowAt[0] = isRanged(e.swords[0]?.type);
  have[1] = beltScore(e, e.swords[1], items); bowAt[1] = isRanged(e.swords[1]?.type);
  // arco, besta ou cajado: uma arma de tiro só
  for (let i = 0; i < nSw; i++) {
    const w = _swords[i], ws = _swScore[i];
    const isBow = isRanged(w.type);
    let worst = have[0] <= have[1] ? 0 : 1;
    if (isBow) {
      // sem munição para ela, a arma de tiro nem entra no cinto
      if (!rangedLoaded(e, w, items)) continue;
      // a de tiro que já tem só dá lugar a uma melhor do mesmo tipo (a munição continua servindo); a vazia, a qualquer uma
      const r = bowAt[0] ? 0 : bowAt[1] ? 1 : -1;
      if (r >= 0) {
        if (e.swords[r]?.type !== w.type && have[r] > 0) continue;
        worst = r;
      } else if (have[0] > 0 && have[1] > 0) continue; // nunca no lugar da única arma de corpo a corpo
      else worst = have[0] === 0 ? 0 : 1;
    } else if (bowAt[worst] && have[1 - worst] > 0 && rangedLoaded(e, e.swords[worst], items)) worst = 1 - worst;
    if ((ws > have[worst] + 10 || (isBow && have[worst] === 0)) && !k.severed[B.HandR]) { push(plan, w); plan.weapons++; have[worst] = ws; bowAt[worst] = isBow; }
  }
  if (!e.dagger && !k.severed[B.HandR]) {
    let d: WeaponItem | null = null;
    for (const it of items) if (it.kind === 'weapon' && it.type === 'dagger') { d = it; break; }
    if (d) { push(plan, d); plan.weapons++; }
  }
  // escudo: o melhor achado, se for melhor que o do braço
  let bestSh: ShieldItem | null = null;
  for (const it of items) if (it.kind === 'shield' && shieldScore(it) > shieldScore(bestSh)) bestSh = it;
  if (bestSh && shieldScore(bestSh) > shieldScore(e.shield) + 15 && !k.severed[B.HandL]) { push(plan, bestSh); plan.armor++; }
  // bandagens até o máximo
  let room = LOOT.maxBandages - e.bandages;
  for (const it of items) if (it.kind === 'bandage' && room > 0) { push(plan, it); plan.bandages++; room--; }
  // elixires até o máximo
  room = LOOT.maxElixirs - e.elixirs;
  for (const it of items) if (it.kind === 'elixir' && room > 0) { push(plan, it); plan.elixirs++; room--; }
  // flechas: só com arco (no cinto, na bolsa ou o que vai levar), até encher a aljava
  const bow = ammoUsable(e, 'arrows') || planHas(plan, 'bow');
  let quiver = ARROW.max - e.arrows;
  for (const it of items) if (it.kind === 'arrows' && bow && quiver > 0) { push(plan, it); plan.arrows++; quiver -= it.n; }
  // virotes: só com besta
  const xbow = ammoUsable(e, 'bolts') || planHas(plan, 'crossbow');
  let pouch = BOLT.max - e.bolts;
  for (const it of items) if (it.kind === 'bolts' && xbow && pouch > 0) { push(plan, it); plan.bolts++; pouch -= it.n; }
}
function planHas(plan: PlanBuf, type: WeaponTypeId): boolean {
  for (let i = 0; i < plan.n; i++) { const it = plan.items[i]; if (it.kind === 'weapon' && it.type === type) return true; }
  return false;
}

const _plan: PlanBuf = { items: [], n: 0, armor: 0, weapons: 0, bandages: 0, elixirs: 0, arrows: 0, bolts: 0 };
/** Valor de uma lista para quem procura (IA): soma do quanto melhoraria. */
export function lootValue(k: Knight, items: Item[]): number {
  const p = _plan;
  planInto(k, items, p);
  let v = 0;
  for (let i = 0; i < p.n; i++) {
    const it = p.items[i];
    if (it.kind === 'bandage') v += 25 * Math.max(0, 1 - k.eq.bandages / 3);
    else if (it.kind === 'elixir') v += 20 * Math.max(0, 1 - k.eq.elixirs / 2);
    else if (it.kind === 'arrows') v += Math.min(it.n, ARROW.max - k.eq.arrows) * 4;
    else if (it.kind === 'bolts') v += Math.min(it.n, BOLT.max - k.eq.bolts) * 7;
    else if (it.kind === 'armor') { armorScoreIO(it); const a = sc.v; armorScoreIO(k.eq.armor[PIECES[it.piece].slot]); v += a - sc.v; }
    else if (it.kind === 'shield') v += shieldScore(it) - shieldScore(k.eq.shield);
    else {
      weaponScoreIO(it); const w = sc.v;
      v += Math.max(0, w - Math.min(beltScore(k.eq, k.eq.swords[0], items), beltScore(k.eq, k.eq.swords[1], items))) * 0.9;
    }
  }
  return v;
}

/** Primeira vaga livre da bolsa (lugar L_BAG+i) ou -1. */
export function freeBag(e: Equipment): number {
  for (let i = 0; i < BAG_SIZE; i++) if (!e.bag[i]) return L_BAG + i;
  return -1;
}

/**
 * Para onde vai o item com o destino automático (duplo clique, botão direito, E no chão, bots). Negativo = não vai, e o
 * valor é o motivo (-R_*, de inv.ts).
 * Do chão ou de um baú: munição, bandagens e elixires enchem o que falta (munição mesmo sem a arma dela); armadura e arma vestem/empunham se a vaga está livre ou se for melhor (a velha volta para onde a
 * nova estava); pior vai para a bolsa; bolsa cheia troca mesmo assim.
 * Da bolsa: veste/empunha (a de antes volta para a bolsa). Do corpo: guarda na bolsa.
 */
export function autoDest(k: Knight, it: Item, src: number): number {
  const e = k.eq;
  if (it.kind === 'bandage') return isOwnLoc(src) ? -R_FIT : e.bandages >= LOOT.maxBandages ? -R_BANDAGES_FULL : L_BANDAGE;
  if (it.kind === 'elixir') return isOwnLoc(src) ? -R_FIT : e.elixirs >= LOOT.maxElixirs ? -R_ELIXIRS_FULL : L_ELIXIR;
  // munição sem a arma dela também vai (o jogador pediu: pegar com o botão direito/E/duplo clique); os bots não a
  // escolhem (planTake só leva munição com a arma)
  if (it.kind === 'arrows') return isOwnLoc(src) ? -R_FIT : e.arrows >= ARROW.max ? -R_ARROWS_FULL : L_ARROWS;
  if (it.kind === 'bolts') return isOwnLoc(src) ? -R_FIT : e.bolts >= BOLT.max ? -R_BOLTS_FULL : L_BOLTS;
  const bag = freeBag(e);
  if (isOwnLoc(src) && !isBagLoc(src)) return bag >= 0 ? bag : -R_BAG_FULL; // tirar do corpo: para a bolsa
  const fromBag = isBagLoc(src);
  if (it.kind === 'armor') {
    const slot = PIECES[it.piece].slot, loc = ARMOR_LOC[slot], cur = e.armor[slot];
    if (fromBag || !cur || armorScore(it) > armorScore(cur) + 8) return loc;
    return bag >= 0 ? bag : loc;
  }
  if (it.kind === 'shield') {
    if (fromBag || !e.shield || shieldScore(it) > shieldScore(e.shield) + 15) return L_SHIELD;
    return bag >= 0 ? bag : L_SHIELD;
  }
  // sem a mão direita a arma não serve na mão: vai para a bolsa se der
  if (k.severed[B.HandR] && !fromBag && bag >= 0) return bag;
  if (it.type === 'dagger') {
    if (fromBag || !e.dagger || weaponScore(it) > weaponScore(e.dagger) + 10) return L_DAGGER;
    return bag >= 0 ? bag : L_DAGGER;
  }
  if (!e.swords[0]) return L_SWORD0;
  if (!e.swords[1]) return L_SWORD0 + 1;
  const i = weaponSlot(e, it);
  if (fromBag || weaponScore(it) > beltScore(e, e.swords[i]) + 10) return L_SWORD0 + i;
  return bag >= 0 ? bag : L_SWORD0 + i;
}
