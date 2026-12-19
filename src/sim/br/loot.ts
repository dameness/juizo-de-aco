// Saque: recipientes (casas, carroças, baús, armeiros, acampamentos), cadáveres e armas soltas no chão.
// Quem saqueia leva o que melhora o equipamento; o que trocou fica no lugar (outro pode pegar).
import { ARROW, BOLT, LOOT, PIECES, QUALITIES, WEAPONS, type QualityId, type WeaponTypeId } from '../data.ts';
import { ammoUsable, isRanged, makeArmor, makeWeapon, type ArmorItem, type Equipment, type Item, type WeaponItem } from '../knight/equipment.ts';
import type { Knight } from '../knight/knight.ts';
import type { Rng } from '../rng.ts';
import { B } from '../skeleton.ts';
import type { V3 } from '../math.ts';
import type { LootSpot } from '../world/types.ts';
import { ARMOR_LOC, BAG_SIZE, L_ARROWS, L_BAG, L_BANDAGE, L_BOLTS, L_DAGGER, L_SWORD0, R_ARROWS_FULL, R_BAG_FULL, R_BANDAGES_FULL, R_BOLTS_FULL, R_FIT,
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

export function itemName(it: Item): string {
  if (it.kind === 'bandage') return BANDAGE_NAME;
  if (it.kind === 'armor') return PIECES[it.piece].name;
  if (it.kind === 'arrows') return `Aljava (${it.n} flechas)`;
  if (it.kind === 'bolts') return `Virotes (${it.n})`;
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
  }
  return out;
}

export function makeContainers(spots: LootSpot[], rng: Rng): Container[] {
  return spots.map((s, i) => ({ id: i, kind: s.kind, pos: { ...s.pos }, yaw: s.yaw, reach: { ...s.reach }, items: rollLoot(s.kind, rng), opened: false, knight: -1, version: 0 }));
}

// ---------------------------------------------------------------- valor dos itens
// A IA avalia o saque de tudo à volta várias vezes por segundo: as contas abaixo não criam listas nem objetos por
// chamada (listas e o plano de rascunho são do módulo). A ordem dos itens e das somas é a mesma de antes.
/** Object.keys(def.covers) de cada peça, guardado (mesma ordem) */
const coverKeys = new Map<string, string[]>();
export function integrityFrac(a: ArmorItem): number {
  const def = PIECES[a.piece];
  let keys = coverKeys.get(a.piece);
  if (!keys) coverKeys.set(a.piece, (keys = Object.keys(def.covers)));
  let s = 0, n = 0;
  for (const r of keys) { s += Math.max(0, (a.integrity as Record<string, number>)[r] ?? 0) / def.integrity; n++; }
  return n ? s / n : 0;
}
export function armorScore(a: ArmorItem | null): number {
  if (!a) return 0;
  const f = integrityFrac(a);
  return f <= 0.02 ? 0 : (PIECES[a.piece].level * 100 + 20) * (0.35 + 0.65 * f);
}
export function weaponScore(w: WeaponItem | null): number {
  if (!w) return 0;
  const wt = WEAPONS[w.type];
  const q = w.quality === 'fine' ? 45 : w.quality === 'rusty' ? -35 : 0;
  return wt.tier * 100 + 60 + q + 20 * Math.min(1, w.integrity / (wt.durability * QUALITIES[w.quality].durability));
}

/** O que o morto ainda carrega no corpo: armadura que ainda presta, armas e a bolsa. Bandagens e munição vão para o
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
  for (const b of e.bag) if (b) out.push(b);
  return out;
}

export interface TakePlan { items: Item[]; armor: number; weapons: number; bandages: number; arrows: number; bolts: number }

/** A arma de tiro ainda tem com o que atirar (flechas, virotes; o cajado não gasta munição)? */
function rangedLoaded(e: Equipment, w: WeaponItem | null): boolean {
  return w?.type === 'bow' ? e.arrows > 0 : w?.type === 'crossbow' ? e.bolts > 0 || !!w.loaded : w?.type === 'staff';
}

/** Em qual vaga do cinto entra a arma (mesma regra do planTake): vaga livre; a de tiro troca a do mesmo tipo;
 *  a de corpo a corpo troca a pior, mas não a de tiro que ainda tem munição se houver outra arma. */
export function weaponSlot(e: Equipment, w: WeaponItem): 0 | 1 {
  const s = e.swords;
  if (!s[0]) return 0;
  if (!s[1]) return 1;
  if (isRanged(w.type)) { const r = s.findIndex((x) => isRanged(x?.type)); if (r === 0 || r === 1) return r; }
  let worst: 0 | 1 = weaponScore(s[0]) <= weaponScore(s[1]) ? 0 : 1;
  if (!isRanged(w.type) && isRanged(s[worst]?.type) && rangedLoaded(e, s[worst])) worst = worst === 0 ? 1 : 0;
  return worst;
}

/** O que o cavaleiro levaria desta lista (melhora o equipamento). */
export function planTake(k: Knight, items: Item[]): TakePlan {
  return planInto(k, items, { items: [], armor: 0, weapons: 0, bandages: 0, arrows: 0, bolts: 0 });
}

// rascunhos do planInto (nada aqui sobrevive à chamada)
const _slotK: string[] = [], _slotI: ArmorItem[] = [], _swords: WeaponItem[] = [], _have: number[] = [], _bowAt: boolean[] = [];
const byScoreDesc = (a: WeaponItem, b: WeaponItem) => weaponScore(b) - weaponScore(a);

/** planTake escrevendo em plan (zerado antes). */
function planInto(k: Knight, items: Item[], plan: TakePlan): TakePlan {
  const e = k.eq;
  plan.items.length = 0; plan.armor = 0; plan.weapons = 0; plan.bandages = 0; plan.arrows = 0; plan.bolts = 0;
  // armadura: a melhor peça por slot, se for melhor que a vestida (slots na ordem em que aparecem)
  _slotK.length = 0; _slotI.length = 0;
  for (const it of items) {
    if (it.kind !== 'armor') continue;
    const slot = PIECES[it.piece].slot;
    const j = _slotK.indexOf(slot);
    if (j < 0) { _slotK.push(slot); _slotI.push(it); } else if (armorScore(it) > armorScore(_slotI[j])) _slotI[j] = it;
  }
  for (let j = 0; j < _slotK.length; j++) {
    const it = _slotI[j];
    if (armorScore(it) > armorScore(e.armor[_slotK[j] as keyof typeof e.armor]) + 8) { plan.items.push(it); plan.armor++; }
  }
  // armas: as duas melhores espadas entre as atuais e as achadas; adaga se não tiver
  _swords.length = 0;
  for (const it of items) if (it.kind === 'weapon' && it.type !== 'dagger') _swords.push(it);
  if (_swords.length > 1) _swords.sort(byScoreDesc);
  const have = _have, bowAt = _bowAt;
  have.length = 0; bowAt.length = 0;
  for (const w of e.swords) { have.push(weaponScore(w)); bowAt.push(isRanged(w?.type)); }
  // arco, besta ou cajado: uma arma de tiro só
  for (const w of _swords) {
    const isBow = isRanged(w.type);
    let worst = have[0] <= have[1] ? 0 : 1;
    if (isBow) {
      // a de tiro que já tem só dá lugar a uma melhor do mesmo tipo (a munição continua servindo)
      const r = bowAt.indexOf(true);
      if (r >= 0) {
        if (e.swords[r]?.type !== w.type) continue;
        worst = r;
      } else if (have[0] > 0 && have[1] > 0) continue; // nunca no lugar da única arma de corpo a corpo
      else worst = have[0] === 0 ? 0 : 1;
    } else if (bowAt[worst] && have[1 - worst] > 0 && rangedLoaded(e, e.swords[worst])) worst = 1 - worst;
    if ((weaponScore(w) > have[worst] + 10 || (isBow && have[worst] === 0)) && !k.severed[B.HandR]) { plan.items.push(w); plan.weapons++; have[worst] = weaponScore(w); bowAt[worst] = isBow; }
  }
  if (!e.dagger && !k.severed[B.HandR]) {
    let d: WeaponItem | null = null;
    for (const it of items) if (it.kind === 'weapon' && it.type === 'dagger') { d = it; break; }
    if (d) { plan.items.push(d); plan.weapons++; }
  }
  // bandagens até o máximo
  let room = LOOT.maxBandages - e.bandages;
  for (const it of items) if (it.kind === 'bandage' && room > 0) { plan.items.push(it); plan.bandages++; room--; }
  // flechas: só com arco (no cinto, na bolsa ou o que vai levar), até encher a aljava
  const bow = ammoUsable(e, 'arrows') || planHas(plan, 'bow');
  let quiver = ARROW.max - e.arrows;
  for (const it of items) if (it.kind === 'arrows' && bow && quiver > 0) { plan.items.push(it); plan.arrows++; quiver -= it.n; }
  // virotes: só com besta
  const xbow = ammoUsable(e, 'bolts') || planHas(plan, 'crossbow');
  let pouch = BOLT.max - e.bolts;
  for (const it of items) if (it.kind === 'bolts' && xbow && pouch > 0) { plan.items.push(it); plan.bolts++; pouch -= it.n; }
  return plan;
}
function planHas(plan: TakePlan, type: WeaponTypeId): boolean {
  for (const it of plan.items) if (it.kind === 'weapon' && it.type === type) return true;
  return false;
}

const _plan: TakePlan = { items: [], armor: 0, weapons: 0, bandages: 0, arrows: 0, bolts: 0 };
/** Valor de uma lista para quem procura (IA): soma do quanto melhoraria. */
export function lootValue(k: Knight, items: Item[]): number {
  const p = planInto(k, items, _plan);
  let v = 0;
  for (const it of p.items) {
    if (it.kind === 'bandage') v += 25 * Math.max(0, 1 - k.eq.bandages / 3);
    else if (it.kind === 'arrows') v += Math.min(it.n, ARROW.max - k.eq.arrows) * 4;
    else if (it.kind === 'bolts') v += Math.min(it.n, BOLT.max - k.eq.bolts) * 7;
    else if (it.kind === 'armor') v += armorScore(it) - armorScore(k.eq.armor[PIECES[it.piece].slot]);
    else v += Math.max(0, weaponScore(it) - Math.min(weaponScore(k.eq.swords[0]), weaponScore(k.eq.swords[1]))) * 0.9;
  }
  p.items.length = 0;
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
 * Do chão ou de um baú: munição e bandagens enchem o que falta (munição só com a arma dela, no cinto ou na bolsa: sem
 * ela, só arrastando); armadura e arma vestem/empunham se a vaga está livre ou se for melhor (a velha volta para onde a
 * nova estava); pior vai para a bolsa; bolsa cheia troca mesmo assim.
 * Da bolsa: veste/empunha (a de antes volta para a bolsa). Do corpo: guarda na bolsa.
 */
export function autoDest(k: Knight, it: Item, src: number): number {
  const e = k.eq;
  if (it.kind === 'bandage') return isOwnLoc(src) ? -R_FIT : e.bandages >= LOOT.maxBandages ? -R_BANDAGES_FULL : L_BANDAGE;
  if (it.kind === 'arrows') return isOwnLoc(src) ? -R_FIT : !ammoUsable(e, 'arrows') ? -R_NO_BOW : e.arrows >= ARROW.max ? -R_ARROWS_FULL : L_ARROWS;
  if (it.kind === 'bolts') return isOwnLoc(src) ? -R_FIT : !ammoUsable(e, 'bolts') ? -R_NO_XBOW : e.bolts >= BOLT.max ? -R_BOLTS_FULL : L_BOLTS;
  const bag = freeBag(e);
  if (isOwnLoc(src) && !isBagLoc(src)) return bag >= 0 ? bag : -R_BAG_FULL; // tirar do corpo: para a bolsa
  const fromBag = isBagLoc(src);
  if (it.kind === 'armor') {
    const slot = PIECES[it.piece].slot, loc = ARMOR_LOC[slot], cur = e.armor[slot];
    if (fromBag || !cur || armorScore(it) > armorScore(cur) + 8) return loc;
    return bag >= 0 ? bag : loc;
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
  if (fromBag || weaponScore(it) > weaponScore(e.swords[i]) + 10) return L_SWORD0 + i;
  return bag >= 0 ? bag : L_SWORD0 + i;
}
