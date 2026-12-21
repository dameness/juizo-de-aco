// Equipamento: 5 slots de armadura, 2 espadas + adaga, bandagens, elixires. Camadas por região para o dano.
import { ARROW, BOLT, LAYERS, SPELL, LOADOUTS, PIECES, QUALITIES, SHIELDS, SLOTS, WEAPONS, type ArmorPiece, type ShieldTypeId, type GapId, type LayerId, type QualityId, type Slot, type WeaponTypeId } from '../data.ts';
import { BONES, BONE_COUNT, REGIONS, type Region } from '../skeleton.ts';
import { widenNumbers } from '../shapes.ts';

let uidCounter = 1;
export function resetUids(n = 1) { uidCounter = n; }

export interface WeaponItem { kind: 'weapon'; uid: number; type: WeaponTypeId; quality: QualityId; integrity: number; /** besta armada com um virote */ loaded?: boolean }
export interface ArmorItem {
  kind: 'armor'; uid: number; piece: string;
  /** Integridade por região coberta. <= 0 = quebrada naquela região (caiu do corpo). */
  integrity: Partial<Record<Region, number>>;
  /** Amassado visível 0..1 por região. */
  dent: Partial<Record<Region, number>>;
}
export type Item = WeaponItem | ArmorItem | ShieldItem | { kind: 'bandage'; uid: number } | { kind: 'elixir'; uid: number } | { kind: 'arrows'; uid: number; n: number } | { kind: 'bolts'; uid: number; n: number };

/** Escudo no braço esquerdo. look: variação do visual (data/shields.json, looks). */
export interface ShieldItem { kind: 'shield'; uid: number; type: ShieldTypeId; look: number; integrity: number }
export function makeShield(type: ShieldTypeId, look = 0): ShieldItem {
  return { kind: 'shield', uid: uidCounter++, type, look, integrity: SHIELDS[type].integrity };
}

export function makeWeapon(type: WeaponTypeId, quality: QualityId = 'common'): WeaponItem {
  // loaded sempre presente e integrity já como número real: todas as armas com a mesma forma para o JIT (ver shapes.ts)
  const w: WeaponItem = { kind: 'weapon', uid: uidCounter++, type, quality, integrity: WEAPONS[type].durability * QUALITIES[quality].durability, loaded: false };
  widenNumbers(w, WEAPON_REAL);
  return w;
}
const WEAPON_REAL = ['integrity'] as const;
export function makeArmor(piece: string): ArmorItem {
  const def = PIECES[piece];
  if (!def) throw new Error(`peça desconhecida: ${piece}`);
  const integrity: Partial<Record<Region, number>> = {};
  const dent: Partial<Record<Region, number>> = {};
  for (const r of Object.keys(def.covers) as Region[]) { integrity[r] = def.integrity; dent[r] = 0; }
  return { kind: 'armor', uid: uidCounter++, piece, integrity, dent };
}

export interface LayerHit { layer: LayerId; item: ArmorItem | null; def: ArmorPiece | null; coverage: number; gaps: GapId[] }

export class Equipment {
  readonly armor: Record<Slot, ArmorItem | null> = { helmet: null, chest: null, arms: null, gauntlets: null, legs: null };
  readonly swords: (WeaponItem | null)[] = [null, null];
  dagger: WeaponItem | null = null;
  /** escudo no braço esquerdo (null = sem escudo) */
  shield: ShieldItem | null = null;
  /** bolsa do battle royale: armas e peças de armadura sobressalentes (não protegem; pesam em parte, LOOT.bagLoad) */
  readonly bag: (WeaponItem | ArmorItem | ShieldItem | null)[] = [null, null, null, null, null, null];
  /** 0, 1 = espadas; 2 = adaga; -1 = desarmado */
  active = 2;
  bandages = 0;
  /** elixires de ervas (H: fôlego e vigor) */
  elixirs = 0;
  /** flechas na aljava (só servem com arco) */
  arrows = 0;
  /** virotes na bolsa (só servem com besta) */
  bolts = 0;
  /** essência do feiticeiro (volta sozinha; só serve com cajado) */
  essence: number = SPELL.start;
  /** segundos até a essência voltar a subir (depois de conjurar) */
  essenceDelay = 0;

  static fromLoadout(name: string): Equipment {
    const lo = LOADOUTS[name] ?? LOADOUTS.gambeson;
    const e = new Equipment();
    for (const p of lo.pieces) { const a = makeArmor(p); e.armor[PIECES[p].slot] = a; }
    e.dagger = makeWeapon('dagger', 'common');
    if (lo.weapon !== 'dagger') { e.swords[0] = makeWeapon(lo.weapon, lo.quality); e.active = 0; }
    e.bandages = 2;
    if (lo.shield) e.shield = makeShield(lo.shield, lo.shieldLook ?? 0);
    if (lo.weapon === 'bow') e.arrows = ARROW.start;
    if (lo.weapon === 'crossbow') { e.bolts = BOLT.start; e.swords[0]!.loaded = true; }
    return e;
  }

  get weapon(): WeaponItem | null {
    if (this.active === 2) return this.dagger;
    if (this.active < 0) return null;
    return this.swords[this.active] ?? null;
  }

  /** Camadas na região, de fora para dentro. O gibão está sempre por baixo. */
  layersAt(region: Region): LayerHit[] {
    const out: LayerHit[] = [];
    for (const s of SLOTS) {
      const it = this.armor[s];
      if (!it) continue;
      const def = PIECES[it.piece];
      const cov = def.covers[region];
      if (!cov) continue;
      if ((it.integrity[region] ?? 0) <= 0) continue;
      out.push({ layer: def.layer, item: it, def, coverage: cov.coverage, gaps: cov.gaps as GapId[] });
    }
    out.sort((a, b) => (a.layer === 'plate' ? 0 : a.layer === 'mail' ? 1 : 2) - (b.layer === 'plate' ? 0 : b.layer === 'mail' ? 1 : 2));
    out.push({ layer: 'gambeson', item: null, def: null, coverage: 1, gaps: [] });
    return out;
  }

  /** Massa de armadura por osso (kg), para a física. */
  massPerBone(): number[] {
    const m = new Array(BONE_COUNT).fill(0);
    for (const s of SLOTS) {
      const it = this.armor[s];
      if (!it) continue;
      const def = PIECES[it.piece];
      const regions = (Object.keys(def.covers) as Region[]).filter((r) => (it.integrity[r] ?? 0) > 0);
      if (!regions.length) continue;
      const bones = BONES.map((b, i) => (regions.includes(b.region) ? i : -1)).filter((i) => i >= 0);
      for (const b of bones) m[b] += def.mass / bones.length;
    }
    return m;
  }

  armorMass(): number { return this.massPerBone().reduce((a, b) => a + b, 0); }

  /** Massa do que vai na bolsa (kg, peso de tabela). */
  bagMass(): number {
    let m = 0;
    for (const it of this.bag) if (it) m += itemMass(it);
    return m;
  }

  /** Tudo o que o cavaleiro carrega (kg): armadura vestida, armas do cinto, adaga e bolsa (painel de saque). */
  carriedMass(): number {
    let m = this.armorMass() + this.bagMass();
    for (const w of this.swords) if (w) m += itemMass(w);
    if (this.dagger) m += itemMass(this.dagger);
    if (this.shield) m += itemMass(this.shield);
    return m;
  }

  /** Elmo fechado (abafa a voz). */
  helmetClosed(): boolean {
    const h = this.armor.helmet;
    return !!h && !!PIECES[h.piece].closed && (h.integrity.head ?? 0) > 0;
  }

  /** Nível médio da armadura (0..4), para a IA e o HUD. */
  armorLevel(): number {
    let s = 0;
    for (const sl of SLOTS) { const a = this.armor[sl]; if (a) s += PIECES[a.piece].level; }
    return s / SLOTS.length;
  }

  regionLayerName(region: Region): LayerId {
    return this.layersAt(region)[0].layer;
  }
}

export { REGIONS, LAYERS };

/** Tem arco no cinto (slot de arma, empunhado ou não). */
export function hasBow(e: Equipment): boolean { return e.swords.some((w) => w?.type === 'bow'); }
/** Tem besta no cinto. */
export function hasCrossbow(e: Equipment): boolean { return e.swords.some((w) => w?.type === 'crossbow'); }
/** Tem com o que atirar essa munição, no cinto ou na bolsa? (Sem a arma, a munição ainda pode ser levada à mão, mas o
 *  pegar automático pula.) */
export function ammoUsable(e: Equipment, kind: 'arrows' | 'bolts'): boolean {
  const t = kind === 'arrows' ? 'bow' : 'crossbow';
  return e.swords.some((w) => w?.type === t) || e.bag.some((w) => w?.kind === 'weapon' && w.type === t);
}
/** Massa de tabela do item (kg). Munição, bandagens e elixires quase não pesam. */
export function itemMass(it: Item): number {
  if (it.kind === 'armor') return PIECES[it.piece].mass;
  if (it.kind === 'weapon') return WEAPONS[it.type].mass;
  if (it.kind === 'shield') return SHIELDS[it.type].mass;
  return 0;
}
/** Tem cajado no cinto. */
export function hasStaff(e: Equipment): boolean { return e.swords.some((w) => w?.type === 'staff'); }
/** Arma de longe (arco, besta ou cajado). */
export const isRanged = (type: string | undefined) => type === 'bow' || type === 'crossbow' || type === 'staff';
/** Munição da arma de longe (flechas do arco; virotes da besta, contando o armado; brasas que a essência paga no cajado). */
export function ammoOf(e: Equipment, w: WeaponItem | null): number {
  return w?.type === 'bow' ? e.arrows : w?.type === 'crossbow' ? e.bolts + (w.loaded ? 1 : 0) : w?.type === 'staff' ? Math.floor(e.essence / SPELL.ember.cost) : 0;
}
/** Slot da arma de tiro com munição (-1 = nenhuma). */
export function rangedSlot(e: Equipment): number {
  return e.swords.findIndex((w) => isRanged(w?.type) && ammoOf(e, w) > 0);
}
