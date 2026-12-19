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
export function integrityFrac(a: ArmorItem): number {
  const def = PIECES[a.piece];
  let s = 0, n = 0;
  for (const r of Object.keys(def.covers)) { s += Math.max(0, (a.integrity as Record<string, number>)[r] ?? 0) / def.integrity; n++; }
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
  const out: Item[] = [];
  const e = dead.eq;
  for (const s of Object.keys(e.armor) as (keyof typeof e.armor)[]) { const a = e.armor[s]; if (a && armorScore(a) > 0) out.push(a); }
  for (const w of e.swords) if (w) out.push(w);
  if (e.dagger) out.push(e.dagger);
  for (const b of e.bag) if (b) out.push(b);
  return out;
}

export interface TakePlan { items: Item[]; armor: number; weapons: number; bandages: number; arrows: number; bolts: number }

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
  const e = k.eq;
  const plan: TakePlan = { items: [], armor: 0, weapons: 0, bandages: 0, arrows: 0, bolts: 0 };
  // armadura: a melhor peça por slot, se for melhor que a vestida
  const bestBySlot = new Map<string, ArmorItem>();
  for (const it of items) {
    if (it.kind !== 'armor') continue;
    const slot = PIECES[it.piece].slot;
    const cur = bestBySlot.get(slot);
    if (!cur || armorScore(it) > armorScore(cur)) bestBySlot.set(slot, it);
  }
  for (const [slot, it] of bestBySlot) {
    if (armorScore(it) > armorScore(e.armor[slot as keyof typeof e.armor]) + 8) { plan.items.push(it); plan.armor++; }
  }
  // armas: as duas melhores espadas entre as atuais e as achadas; adaga se não tiver
  const swords = items.filter((it): it is WeaponItem => it.kind === 'weapon' && it.type !== 'dagger').sort((a, b) => weaponScore(b) - weaponScore(a));
  // arco ou besta sem munição (nem consigo nem aqui) vale zero: a arma de corpo a corpo toma o lugar dele
  const have = e.swords.map((w) => beltScore(e, w, items));
  // arco, besta ou cajado: uma arma de tiro só
  const bowAt = e.swords.map((w) => isRanged(w?.type));
  for (const w of swords) {
    const isBow = isRanged(w.type);
    let worst = have[0] <= have[1] ? 0 : 1;
    if (isBow) {
      // sem munição para ela, a arma de tiro nem entra no cinto
      if (!rangedLoaded(e, w, items)) continue;
      // a de tiro que já tem só dá lugar a uma melhor do mesmo tipo (a munição continua servindo); a vazia, a qualquer uma
      const r = bowAt.indexOf(true);
      if (r >= 0) {
        if (e.swords[r]?.type !== w.type && have[r] > 0) continue;
        worst = r;
      } else if (have[0] > 0 && have[1] > 0) continue; // nunca no lugar da única arma de corpo a corpo
      else worst = have[0] === 0 ? 0 : 1;
    } else if (bowAt[worst] && have[1 - worst] > 0 && rangedLoaded(e, e.swords[worst], items)) worst = 1 - worst;
    if ((weaponScore(w) > have[worst] + 10 || (isBow && have[worst] === 0)) && !k.severed[B.HandR]) { plan.items.push(w); plan.weapons++; have[worst] = weaponScore(w); bowAt[worst] = isBow; }
  }
  if (!e.dagger && !k.severed[B.HandR]) {
    const d = items.find((it): it is WeaponItem => it.kind === 'weapon' && it.type === 'dagger');
    if (d) { plan.items.push(d); plan.weapons++; }
  }
  // bandagens até o máximo
  let room = LOOT.maxBandages - e.bandages;
  for (const it of items) if (it.kind === 'bandage' && room > 0) { plan.items.push(it); plan.bandages++; room--; }
  // flechas: só com arco (no cinto, na bolsa ou o que vai levar), até encher a aljava
  const bow = ammoUsable(e, 'arrows') || plan.items.some((it) => it.kind === 'weapon' && it.type === 'bow');
  let quiver = ARROW.max - e.arrows;
  for (const it of items) if (it.kind === 'arrows' && bow && quiver > 0) { plan.items.push(it); plan.arrows++; quiver -= it.n; }
  // virotes: só com besta
  const xbow = ammoUsable(e, 'bolts') || plan.items.some((it) => it.kind === 'weapon' && it.type === 'crossbow');
  let pouch = BOLT.max - e.bolts;
  for (const it of items) if (it.kind === 'bolts' && xbow && pouch > 0) { plan.items.push(it); plan.bolts++; pouch -= it.n; }
  return plan;
}

/** Valor de uma lista para quem procura (IA): soma do quanto melhoraria. */
export function lootValue(k: Knight, items: Item[]): number {
  const p = planTake(k, items);
  let v = 0;
  for (const it of p.items) {
    if (it.kind === 'bandage') v += 25 * Math.max(0, 1 - k.eq.bandages / 3);
    else if (it.kind === 'arrows') v += Math.min(it.n, ARROW.max - k.eq.arrows) * 4;
    else if (it.kind === 'bolts') v += Math.min(it.n, BOLT.max - k.eq.bolts) * 7;
    else if (it.kind === 'armor') v += armorScore(it) - armorScore(k.eq.armor[PIECES[it.piece].slot]);
    else v += Math.max(0, weaponScore(it) - Math.min(beltScore(k.eq, k.eq.swords[0], items), beltScore(k.eq, k.eq.swords[1], items))) * 0.9;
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
  if (fromBag || weaponScore(it) > beltScore(e, e.swords[i]) + 10) return L_SWORD0 + i;
  return bag >= 0 ? bag : L_SWORD0 + i;
}
