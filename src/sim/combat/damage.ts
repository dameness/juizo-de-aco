// Função de dano pura: golpe (tipo, velocidade, arma, região, ponto) contra as camadas de armadura da região.
// Não toca no estado: devolve o resultado e quem aplica é o combate. Coberta por tests/dano.test.ts.
import damageJson from '../../../data/damage.json' with { type: 'json' };
import { GAPS, LAYERS, QUALITIES, WEAPONS, type GapId, type LayerId, type QualityId, type WeaponTypeId } from '../data.ts';
import { BONES, type Region } from '../skeleton.ts';
import type { ArmorItem, LayerHit } from '../knight/equipment.ts';
import type { StrikeKind } from '../events.ts';
import type { GripMode } from '../anim/animator.ts';
import { DM } from '../dmath.ts';
import { clamp } from '../math.ts';

export const DMG = damageJson;

export interface StrikeInput {
  kind: StrikeKind;
  /** velocidade do ponto de contato (m/s) */
  speed: number;
  weapon: WeaponTypeId | null;
  quality: QualityId;
  /** multiplicador de carga do golpe (1 = normal) */
  power: number;
  grip: GripMode;
  bone: number;
  region: Region;
  /** posição normalizada ao longo da cápsula do osso (0 = base, 1 = ponta) */
  t: number;
  /** ângulo em volta do osso, graus (0 = frente do corpo, ±90 = lados, 180 = trás) */
  angle: number;
  /** alinhamento do gume com o movimento (0..1). Corte de chapa (lado da lâmina) é fraco. */
  edge: number;
  layers: LayerHit[];
  /** números 0..1 determinísticos (cobertura, resvalo) */
  roll: number; roll2: number;
  victimWeight: number;
  closedHelmet: boolean;
  /** fração da absorção da malha e da placa que o projétil vence (virote de besta); 0 = nada */
  pierce?: number;
}

export interface PieceHit { item: ArmorItem; region: Region; amount: number }

export interface StrikeResult {
  hit: boolean;
  damage: number;
  /** dano bruto antes da armadura e da região (para atordoamento) */
  raw: number;
  deflected: boolean;
  spark: boolean;
  /** camada que recebeu o golpe primeiro */
  layer: LayerId;
  gap: GapId | null;
  /** amassado causado (0..1) na peça externa */
  dent: number;
  bleed: number;
  sever: boolean;
  stun: number;
  ring: number;
  balance: number;
  stagger: boolean;
  /** impulso (N·s) a aplicar no osso */
  impulse: number;
  pieces: PieceHit[];
  disarm: boolean;
  limp: number;
  critical: boolean;
}

function emptyResult(): StrikeResult {
  return {
    hit: false, damage: 0, raw: 0, deflected: false, spark: false, layer: 'gambeson', gap: null, dent: 0, bleed: 0, sever: false,
    stun: 0, ring: 0, balance: 0, stagger: false, impulse: 0, pieces: [], disarm: false, limp: 0, critical: false,
  };
}

const inRange = (a: number, r: [number, number]) => (a >= r[0] && a <= r[1]) || (Math.abs(a) >= r[0] && Math.abs(a) <= r[1]) || (a + 360 >= r[0] && a + 360 <= r[1]);

/** O ponto (t, ângulo) cai numa fresta da peça? */
export function gapAt(gaps: GapId[], region: Region, t: number, angle: number): GapId | null {
  const base = region.replace(/[RL]$/, '');
  for (const g of gaps) {
    const d = GAPS[g];
    if (!d || d.region !== base) continue;
    if (t >= d.t[0] && t <= d.t[1] && inRange(angle, d.angle)) return g;
  }
  return null;
}

export function computeStrike(s: StrikeInput): StrikeResult {
  const r = emptyResult();
  const kd = DMG.kinds[s.kind];
  if (s.speed < kd.minSpeed) return r;
  r.hit = true;
  const E = Math.min(4, DM.pow(s.speed / kd.vRef, kd.expo));
  const w = s.weapon ? WEAPONS[s.weapon] : null;
  let wmul = 1;
  if (w) wmul = s.kind === 'cut' ? w.cut : s.kind === 'thrust' ? w.thrust : s.kind === 'blunt' ? w.blunt : 1;
  if (s.grip === 'mordschlag' && s.kind === 'blunt') wmul *= DMG.mordschlag.mul;
  if (s.grip === 'half' && s.kind === 'cut') wmul *= DMG.halfsword.cutMul;
  // corte com a chapa vira pancada fraca
  let kind = s.kind;
  if (kind === 'cut' && s.edge < 0.45) { kind = 'blunt'; wmul *= 0.35; }
  const sharp = kind === 'cut' || kind === 'thrust' ? QUALITIES[s.quality].sharp : 1;
  const raw = DMG.kinds[s.kind].base * wmul * sharp * E * s.power;
  r.raw = raw;

  // camadas de fora para dentro
  let remaining = 1;
  let first = true;
  const absorbKind = kind === 'kick' ? 'blunt' : kind;
  for (const L of s.layers) {
    const gap = L.item ? gapAt(L.gaps, s.region, s.t, s.angle) : null;
    if (gap && (kind === 'thrust' || !GAPS[gap].point)) { r.gap ??= gap; continue; }
    if (L.item && s.roll > L.coverage) continue; // ponto que a peça não cobre
    const layer = LAYERS[L.layer];
    if (first) {
      r.layer = L.layer;
      first = false;
      if (layer.spark && kind !== 'kick' && L.layer !== 'gambeson') r.spark = true;
      if (kind === 'cut' && s.roll2 < layer.deflectCut) r.deflected = true;
      const dl = L.layer === 'plate' ? DMG.dent.plate : L.layer === 'mail' ? DMG.dent.mail : 0;
      r.dent = Math.min(1, dl * (DMG.dent as Record<string, number>)[kind] * E * s.power * 0.35);
    }
    if (L.item) {
      const integ = (DMG.integrity as Record<string, number>)[kind] ?? 0.5;
      r.pieces.push({ item: L.item, region: s.region, amount: raw * remaining * integ });
    }
    let a = (layer as unknown as Record<string, number>)[absorbKind] ?? 0;
    if (s.pierce && L.layer !== 'gambeson') a *= 1 - s.pierce;
    remaining *= 1 - a;
  }
  const regionMul = (DMG.regions as Record<string, number>)[s.region] ?? 1;
  let dmg = raw * remaining * regionMul;
  if (r.gap && s.grip === 'half' && kind === 'thrust') dmg *= DMG.halfsword.thrustGapMul;
  r.damage = dmg;

  // sangramento
  const bl = (DMG.bleed as Record<string, number>)[kind] ?? 0;
  if (bl > 0 && remaining > 0.25) {
    let b = dmg * bl;
    if (r.gap) b *= DMG.bleed.gapMul;
    if (s.region === 'neck') b *= DMG.bleed.neckMul;
    r.bleed = Math.min(DMG.bleed.max, b);
  }
  // decepar
  const bone = BONES[s.bone];
  if (kind === 'cut' && bone.severSpeed > 0 && remaining >= DMG.sever.remaining) {
    let need = bone.severSpeed;
    if (s.region === 'neck' && !(w?.decap)) need += DMG.sever.neckExtraSpeed;
    if (s.speed * Math.sqrt(s.power) >= need) r.sever = true;
  }
  // atordoamento: pancada na cabeça (o elmo transmite o choque)
  if (s.region === 'head') {
    if (kind === 'blunt' || kind === 'kick' || s.grip === 'mordschlag') {
      // toque fraco (cutucada, chapa de raspão) não atordoa: o atordoamento cresce de minRaw a fullRaw de dano bruto
      // (antes qualquer toque na cabeça dava ~1 s e abria a execução em pé)
      const ramp = clamp((raw - DMG.stun.minRaw) / (DMG.stun.fullRaw - DMG.stun.minRaw), 0, 1);
      let st = (DMG.stun.headBlunt + raw * DMG.stun.perDamage) * ramp;
      if (s.closedHelmet) st *= DMG.stun.closedHelmetMul;
      r.stun = Math.min(DMG.stun.max, st);
      r.ring = raw * DMG.stun.ringPerDamage;
    } else if (r.deflected) r.ring = Math.min(1.5, raw * 0.02);
  }
  // equilíbrio e cambaleio
  r.balance = kd.balance * E * 14 * s.power * (1 - Math.min(0.3, s.victimWeight * 0.2));
  r.stagger = r.balance >= DMG.stagger.balanceToStagger;
  r.impulse = kd.impulse * E * (w ? w.mass : 3) * 5 * s.power;
  // desarme
  if (s.region === 'handR' && (dmg >= DMG.disarm.handDamage || r.sever)) r.disarm = true;
  if (s.region === 'forearmR' && (dmg >= DMG.disarm.forearmDamage || r.sever)) r.disarm = true;
  // mancar
  if (/^(thigh|shin|foot)/.test(s.region)) r.limp = dmg * DMG.limp.perDamage;
  // crítico
  if ((s.region === 'head' && dmg >= DMG.critical.head) || (s.region === 'neck' && (dmg >= DMG.critical.neck || r.sever))) r.critical = true;
  return r;
}
