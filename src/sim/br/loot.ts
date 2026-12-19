// Saque: recipientes (casas, carroças, baús, armeiros, acampamentos), cadáveres e armas soltas no chão.
// Quem saqueia leva o que melhora o equipamento; o que trocou fica no lugar (outro pode pegar).
import { ARROW, BOLT, LOOT, PIECES, QUALITIES, WEAPONS, type QualityId, type WeaponTypeId } from '../data.ts';
import { hasBow, hasCrossbow, isRanged, makeArmor, makeWeapon, type ArmorItem, type Equipment, type Item, type WeaponItem } from '../knight/equipment.ts';
import type { Knight } from '../knight/knight.ts';
import type { Rng } from '../rng.ts';
import { B } from '../skeleton.ts';
import type { V3 } from '../math.ts';
import type { LootSpot } from '../world/types.ts';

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
function integrityFrac(a: ArmorItem): number {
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

/** Itens de um cadáver (o que ele ainda tem) + o que outros largaram ali. */
export function corpseItems(dead: Knight): Item[] {
  const out: Item[] = [];
  const e = dead.eq;
  for (const s of Object.keys(e.armor) as (keyof typeof e.armor)[]) { const a = e.armor[s]; if (a && armorScore(a) > 0) out.push(a); }
  for (const w of e.swords) if (w) out.push(w);
  if (e.dagger) out.push(e.dagger);
  for (let i = 0; i < e.bandages; i++) out.push({ kind: 'bandage', uid: 0 });
  if (e.arrows > 0) out.push({ kind: 'arrows', uid: 0, n: e.arrows });
  if (e.bolts > 0) out.push({ kind: 'bolts', uid: 0, n: e.bolts });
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
  const have = e.swords.map((w) => weaponScore(w));
  // arco, besta ou cajado: uma arma de tiro só
  const bowAt = e.swords.map((w) => isRanged(w?.type));
  for (const w of swords) {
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
    const d = items.find((it): it is WeaponItem => it.kind === 'weapon' && it.type === 'dagger');
    if (d) { plan.items.push(d); plan.weapons++; }
  }
  // bandagens até o máximo
  let room = LOOT.maxBandages - e.bandages;
  for (const it of items) if (it.kind === 'bandage' && room > 0) { plan.items.push(it); plan.bandages++; room--; }
  // flechas: só com arco (o que já tem ou o que vai levar), até encher a aljava
  const bow = hasBow(e) || plan.items.some((it) => it.kind === 'weapon' && it.type === 'bow');
  let quiver = ARROW.max - e.arrows;
  for (const it of items) if (it.kind === 'arrows' && bow && quiver > 0) { plan.items.push(it); plan.arrows++; quiver -= it.n; }
  // virotes: só com besta
  const xbow = hasCrossbow(e) || plan.items.some((it) => it.kind === 'weapon' && it.type === 'crossbow');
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
    else v += Math.max(0, weaponScore(it) - Math.min(weaponScore(k.eq.swords[0]), weaponScore(k.eq.swords[1]))) * 0.9;
  }
  return v;
}

/** Tempo de saque: procurar + vestir cada peça. */
export function lootDuration(p: TakePlan): number {
  return 0.7 + p.armor * 0.55 + p.weapons * 0.2 + p.bandages * 0.05 + p.arrows * 0.1 + p.bolts * 0.1;
}
