// Ficha da classe no menu: os quatro números saem dos dados do jogo (data/*.json), nunca escritos à mão, e usam o que a
// sim usa para montar as camadas e calcular o golpe. Módulo puro (sem DOM): tests/ficha.test.ts.
import { ARROW, BOLT, LOADOUTS, PIECES, QUALITIES, SHIELDS, SPELL, WEAPONS } from '../sim/data.ts';
import { Equipment } from '../sim/knight/equipment.ts';
import { computeStrike, DMG, type StrikeInput } from '../sim/combat/damage.ts';
import { BONES, REGIONS, type Region } from '../sim/skeleton.ts';

export interface SheetLine {
  /** número de verdade (%, m, kg ou pontos de vida) */
  value: number;
  /** o número como aparece na ficha */
  text: string;
  /** 1 a 5 losangos, por faixa fixa */
  pips: number;
  /** explicação ao passar o mouse */
  help: string;
}
export interface ClassSheet { protection: SheetLine; reach: SheetLine; agility: SheetLine; power: SheetLine; tip: string }

/** Jeito de lutar de cada classe (a parte escrita à mão: os números não). */
const TIPS: Record<string, string> = {
  gambeson: 'Leve e rápido, mas cada golpe que entra machuca.',
  mail: 'A malha segura cortes; estocadas e pancadas passam.',
  duelist: 'Equilibrado: apare e estoque nas frestas da placa.',
  fullplate: 'Cortes resvalam na placa. Tema maças e frestas.',
  brute: 'Montante de golpes largos e pesados, lento para voltar.',
  axeman: 'Corta fundo e decepa o que não tem placa.',
  maceman: 'Amassa a placa e atordoa; precisa chegar perto.',
  spearman: 'Segura o inimigo na ponta da lança e estoca.',
  archer: 'Segure para tensionar; a flecha cai com a distância e resvala na placa.',
  crossbowman: 'Um tiro que fura a placa, depois 2,6 s girando a manivela. Escolha bem a hora.',
  sorcerer: 'Segure para concentrar a brasa; R empurra quem chega perto. A essência volta sozinha.',
  buckler: 'O broquel alarga o tempo do aparo: apare e contra-ataque. T empurra, desequilibra e quebra a guarda.',
  shieldbearer: 'O escudo para golpe e flecha de frente (chute e agarrão passam), mas o aparo fica mais apertado. T empurra.',
};

/** Número com vírgula decimal. */
export const decimal = (v: number, places = 1) => v.toFixed(places).replace('.', ',');

/** Losangos: 1 mais um para cada limite alcançado (`limits` crescente, 4 valores). */
const pipsFor = (v: number, limits: readonly number[]) => 1 + limits.filter((l) => v >= l).length;

/** Superfície das cápsulas de cada região (m²): quanto do corpo ela é. */
function regionAreas(): Partial<Record<Region, number>> {
  const a: Partial<Record<Region, number>> = {};
  for (const b of BONES) {
    const len = Math.hypot(b.capB.x - b.capA.x, b.capB.y - b.capA.y, b.capB.z - b.capA.z);
    a[b.region] = (a[b.region] ?? 0) + 2 * Math.PI * b.radius * (len + 2 * b.radius);
  }
  return a;
}

/** Amostras em volta do osso (altura t, ângulo em graus) para as frestas entrarem na conta. */
const SPOTS_T = [0.05, 0.15, 0.25, 0.35, 0.45, 0.55, 0.65, 0.75, 0.85, 0.95];
const SPOTS_ANGLE = Array.from({ length: 24 }, (_, i) => -172.5 + i * 15);

/**
 * Fração (0..1) do dano que a armadura vestida segura, gibão de baixo incluído: a conta de golpe da sim (computeStrike)
 * em corte, estocada e pancada na velocidade de referência, em todos os pontos de cada região, sorteando a cobertura
 * de cada peça. Cada região pesa a sua superfície vezes o multiplicador de dano dela.
 */
export function protectionOf(lo: string): number {
  const eq = Equipment.fromLoadout(lo), areas = regionAreas();
  let held = 0, total = 0;
  for (const region of REGIONS) {
    const layers = eq.layersAt(region), bone = BONES.findIndex((b) => b.region === region);
    const weight = (areas[region] ?? 0) * (DMG.regions as Record<string, number>)[region];
    // o sorteio da cobertura é um só por golpe: basta um ponto no meio de cada faixa entre as coberturas
    const cuts = [...new Set([0, 1, ...layers.map((l) => l.coverage)])].sort((a, b) => a - b);
    let taken = 0;
    for (const kind of ['cut', 'thrust', 'blunt'] as const) {
      const s: StrikeInput = {
        kind, speed: DMG.kinds[kind].vRef, weapon: null, quality: 'common', power: 1, grip: 'normal', bone, region,
        t: 0, angle: 0, edge: 1, layers, roll: 0, roll2: 1, victimWeight: 0, closedHelmet: false,
      };
      const bare = computeStrike({ ...s, layers: [] }).damage;
      for (let i = 1; i < cuts.length; i++) {
        s.roll = (cuts[i - 1] + cuts[i]) / 2;
        let sum = 0;
        for (const t of SPOTS_T) for (const angle of SPOTS_ANGLE) { s.t = t; s.angle = angle; sum += computeStrike(s).damage; }
        taken += (cuts[i] - cuts[i - 1]) * sum / (SPOTS_T.length * SPOTS_ANGLE.length) / bare / 3;
      }
    }
    held += weight * (1 - taken);
    total += weight;
  }
  return held / total;
}

/** Até onde a arma chega (m): o `reach` dela; arco e besta, até onde a mira compensa a queda; cajado, a vida da brasa. */
export function reachOf(lo: string): number {
  const w = LOADOUTS[lo].weapon;
  return w === 'bow' ? ARROW.zero : w === 'crossbow' ? BOLT.zero : w === 'staff' ? SPELL.ember.speed * SPELL.ember.life : WEAPONS[w].reach;
}

/** Peso de armadura, arma e escudo (kg). A adaga reserva do cinto fica de fora. */
export function massOf(lo: string): number {
  const d = LOADOUTS[lo];
  return d.pieces.reduce((m, p) => m + PIECES[p].mass, 0) + WEAPONS[d.weapon].mass + (d.shield ? SHIELDS[d.shield].mass : 0);
}

/** Dano do golpe principal no peito sem armadura: o do clique (lança estoca, maça bate, o resto corta) ou o do tiro. */
export function powerOf(lo: string): number {
  const d = LOADOUTS[lo], w = d.weapon;
  if (w === 'staff') return SPELL.ember.damage;
  const shot = w === 'bow' ? ARROW : w === 'crossbow' ? BOLT : null;
  const kind = shot || w === 'spear' ? 'thrust' : w === 'mace' ? 'blunt' : 'cut';
  const bone = BONES.findIndex((b) => b.region === 'torso');
  const r = computeStrike({
    kind, speed: shot ? (w === 'bow' ? ARROW.speedMax : BOLT.speed) * shot.speedScale : DMG.kinds[kind].vRef,
    weapon: shot ? null : w, quality: shot ? 'common' : d.quality, power: shot ? shot.power : 1, grip: 'normal',
    bone, region: 'torso', t: 0.5, angle: 0, edge: 1, layers: [], roll: 0, roll2: 1, victimWeight: 0, closedHelmet: false,
  });
  return shot ? Math.min(r.damage, shot.maxDamage) : r.damage;
}

/** Faixas fixas dos losangos. */
const PROTECTION_PIPS = [0.35, 0.5, 0.65, 0.75];
/** golpe parado (m): adaga · maça · espadas, machado · montante · lança e tiro */
const REACH_PIPS = [1.1, 1.3, 1.9, 2.1];
/** kg dividido pela velocidade da arma: quanto menor, mais ágil */
const AGILITY_LIMITS = [3, 18, 27, 40];
const POWER_PIPS = [22, 29, 36, 40];

const cache = new Map<string, ClassSheet>();

export function classSheet(lo: string): ClassSheet {
  let s = cache.get(lo);
  if (s) return s;
  const d = LOADOUTS[lo], w = WEAPONS[d.weapon];
  const prot = protectionOf(lo), reach = reachOf(lo), mass = massOf(lo), power = powerOf(lo);
  const load = mass / (w.speed * QUALITIES[d.quality].speed);
  const ranged = d.weapon === 'bow' || d.weapon === 'crossbow';
  s = {
    protection: {
      value: prot * 100, text: `${Math.round(prot * 100)}%`, pips: pipsFor(prot, PROTECTION_PIPS),
      help: `Quanto a armadura segura de um golpe, em média no corpo todo (gibão incluído)${d.shield ? '; o escudo é à parte' : ''}.`,
    },
    reach: {
      value: reach, text: `${reach >= 10 ? Math.round(reach) : decimal(reach)} m`, pips: pipsFor(reach, REACH_PIPS),
      help: ranged ? 'Até essa distância a mira compensa a queda; a adaga é para perto.'
        : d.weapon === 'staff' ? 'Até onde a brasa voa antes de apagar.' : 'A que distância o golpe parado acerta.',
    },
    agility: {
      value: mass, text: `${decimal(mass)} kg`, pips: 5 - AGILITY_LIMITS.filter((l) => load > l).length,
      help: 'Peso de armadura, arma e escudo. Os losangos contam também a velocidade da arma.',
    },
    power: {
      value: power, text: String(Math.round(power)), pips: pipsFor(power, POWER_PIPS),
      help: `Vida (de ${DMG.hp}) que ${ranged ? 'um tiro' : d.weapon === 'staff' ? 'uma brasa' : 'o golpe principal'} tira de um peito sem armadura.`,
    },
    tip: TIPS[lo] ?? '',
  };
  cache.set(lo, s);
  return s;
}

