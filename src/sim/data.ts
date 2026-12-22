// Conteúdo de jogo (data/*.json) com tipos.
import weaponsJson from '../../data/weapons.json' with { type: 'json' };
import armorJson from '../../data/armor.json' with { type: 'json' };
import loadoutsJson from '../../data/loadouts.json' with { type: 'json' };
import lootJson from '../../data/loot.json' with { type: 'json' };
import damageJson from '../../data/damage.json' with { type: 'json' };
import shieldsJson from '../../data/shields.json' with { type: 'json' };
import type { Region } from './skeleton.ts';

export type WeaponTypeId = 'dagger' | 'arming' | 'bastard' | 'longsword' | 'montante' | 'axe' | 'mace' | 'spear' | 'bow' | 'crossbow' | 'staff';
/** Armas de haste: a cabeça (machado, maça, ponta de lança) fica de headFrom (fração do comprimento) até a ponta. */
/** 'bow': arco (atira flechas; corpo a corpo só bate com a madeira). */
export type WeaponHead = 'axe' | 'mace' | 'spear' | 'bow' | 'crossbow' | 'staff';
export type QualityId = 'rusty' | 'common' | 'fine';
export type LayerId = 'gambeson' | 'mail' | 'plate';
export type Slot = 'helmet' | 'chest' | 'arms' | 'gauntlets' | 'legs';
export type GapId = 'visor' | 'face' | 'throat' | 'armpit' | 'groin' | 'elbow' | 'kneeBack';

export interface WeaponType {
  /** distância (centro a centro) até onde o golpe parado acerta um corpo, medida no teste de alcance */
  reach: number;
  name: string; hands: number; bladeLength: number; bladeWidth: number; gripLength: number; guardWidth: number; mass: number;
  speed: number; cut: number; thrust: number; blunt: number; decap: boolean; stamina: number; durability: number; tier: number;
  head?: WeaponHead; headFrom?: number;
  /** quanto o passo para dentro soma ao alcance do golpe principal na mira dourada (m); padrão STEP_IN.extra */
  stepIn?: number;
}
export interface Quality { name: string; sharp: number; durability: number; speed: number; weight: number }
export interface Layer { name: string; cut: number; thrust: number; blunt: number; deflectCut: number; spark: boolean; severMul: number }
export interface ArmorPiece {
  name: string; slot: Slot; level: number; layer: LayerId; mass: number; integrity: number; closed?: boolean;
  covers: Partial<Record<Region, { coverage: number; gaps: GapId[] }>>;
}
/** point: fenda estreita (visor) onde só a ponta entra; corte bate na placa. */
export interface GapDef { name: string; region: string; t: [number, number]; angle: [number, number]; side: string; point?: boolean }
export interface Loadout { pieces: string[]; weapon: WeaponTypeId; quality: QualityId; /** escudo no braço esquerdo (só com arma de uma mão) */ shield?: ShieldTypeId; shieldLook?: number }

/** Escudos (data/shields.json): broquel na mão esquerda, escudo grande preso no antebraço. */
export type ShieldTypeId = 'buckler' | 'heater';
export interface ShieldType { name: string; desc: string; mass: number; radius?: number; width?: number; height?: number; blockStamina: number; parryMul: number; integrity: number; wear: number; arrow: number; bolt: number; ember: number }
export const SHIELDS = shieldsJson.types as Record<ShieldTypeId, ShieldType>;
export const SHIELD_LOOKS = shieldsJson.looks as Record<ShieldTypeId, string[]>;

export const WEAPONS = weaponsJson.types as Record<WeaponTypeId, WeaponType>;
export const QUALITIES = weaponsJson.qualities as Record<QualityId, Quality>;
export const LAYERS = armorJson.layers as Record<LayerId, Layer>;
export const PIECES = armorJson.pieces as unknown as Record<string, ArmorPiece>;
export const GAPS = armorJson.gaps as unknown as Record<GapId, GapDef>;
export const SLOTS = armorJson.slots as Slot[];
export const SLOT_NAMES = armorJson.slotNames as Record<Slot, string>;
export const LOADOUTS = loadoutsJson as Record<string, Loadout>;

/** Saque: tabela por tipo de recipiente. Item: 'bandage', 'armor:<peça>', 'weapon:<tipo>' ou 'nothing'. `elixir`: chance de
 *  um elixir a mais no recipiente, sorteado à parte (não tira a vez de nenhum outro item). */
export interface LootKindDef { name: string; value: number; rolls: [number, number]; quality: Partial<Record<QualityId, number>>; items: [string, number][]; elixir?: number }
export interface LootDef { maxBandages: number; maxElixirs: number; /** fração da massa da bolsa que conta no peso do cavaleiro (não vestida) */ bagLoad: number; start: { loadout: string; bandages: number }; kinds: Record<string, LootKindDef> }
export const LOOT = lootJson as unknown as LootDef;

/** Arremesso de lança e golpe de escudo (data/damage.json). */
export const SPEAR_THROW = damageJson.spearThrow;
export const BASH = damageJson.shieldBash;
/** Arco e flechas (data/damage.json, "arrow"). */
export const ARROW = damageJson.arrow;
/** Besta e virotes (data/damage.json, "bolt"). */
export const BOLT = damageJson.bolt;
export const SPELL = damageJson.spell;
/** Elixir de ervas (data/damage.json, "elixir"). */
export const ELIXIR = damageJson.elixir;
