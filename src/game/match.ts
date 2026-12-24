// Uma partida: a sim, os cavaleiros, quem dirige cada um (jogador, bot de duelo, boneco) e o resultado.
// Não desenha nada: main.ts lê o estado e os eventos.
import { Sim } from '../sim/sim.ts';
import { BTN, neutralInput, type InputFrame } from '../sim/input.ts';
import { courtyardWorld, sandboxWorld, tiltyardWorld } from '../sim/world/arenas.ts';
import { RiderBot } from '../sim/ai/rider.ts';
import { TeamRider, nearestEnemyDist, type Field } from '../sim/ai/cavalry.ts';
import { B } from '../sim/skeleton.ts';
import { valleyWorld } from '../sim/world/valley.ts';
import { LOADOUTS } from '../sim/data.ts';
import { DIFFICULTIES, DuelBot, type Difficulty } from '../sim/ai/duelist.ts';
import { BrBot } from '../sim/ai/brbot.ts';
import { Rng } from '../sim/rng.ts';
import { LOOT } from '../sim/data.ts';
import { dummyInput, type DummyMode } from '../sim/ai/dummy.ts';
import type { Knight } from '../sim/knight/knight.ts';
import type { SimEvent } from '../sim/events.ts';
import type { WorldDef } from '../sim/world/types.ts';
import { heightAt } from '../sim/world/terrain.ts';
import { VALLEY } from '../sim/world/valley.ts';
import { LessonRun, lessonById } from './lessons.ts';
import { championById, championDiff, championName } from './tourney.ts';
import { DM } from '../sim/dmath.ts';

const DIFF_SKILL: Record<string, number> = { escudeiro: 0.3, cavaleiro: 0.55, campeao: 0.8, carrasco: 0.95 };

export type MatchMode = 'duel' | 'sandbox' | 'menu' | 'bench' | 'lineup' | 'explore' | 'br' | 'lesson' | 'team';

export interface MatchCfg {
  mode: MatchMode;
  seed: number;
  loadout: string;
  foe: string;
  foe2?: string | null;
  difficulty: Difficulty;
  /** sandbox: comportamento do boneco ('bot' = IA de duelo) */
  ai: DummyMode | 'bot';
  /** cavaleiros colados (prints de impacto/execução, demos) */
  near?: boolean;
  testProps?: number;
  /** mapa (o padrão vem do modo): bench no pátio mede a cena do duelo */
  map?: 'courtyard' | 'sandbox' | 'valley' | 'tiltyard';
  /** nome do adversário (a revanche mantém o mesmo) */
  foeName?: string;
  /** BR: todos são bots (teste headless, demonstração) */
  allBots?: boolean;
  /** BR: quantos cavaleiros (padrão 16) */
  count?: number;
  /** LOD de física: ragdolls completos além dos obrigatórios (BR: 4) */
  ragBudget?: number;
  /** BR: escala do tempo da zona (testes) */
  zoneScale?: number;
  /** treino guiado: id da lição (modo 'lesson') */
  lesson?: string;
  /** batalha em times: cavaleiros por time (4 a 8) */
  teamSize?: number;
  /** torneio: id do campeão (duelo; manda na armadura, no nome, na dificuldade e no estilo do adversário) */
  champion?: string;
  /** online: os humanos da sala, na ordem dos assentos (o resto das vagas vira bot) */
  seats?: Seat[];
  /** online: qual assento é você (-1 = servidor, só assiste) */
  me?: number;
  /** cavalos soltos no mapa (duelo, treino livre, BR, times, explorar). Online e prints ficam sem. */
  horses?: boolean;
  /** duelo/treino a cavalo: os dois começam montados, na liça (arena grande) */
  mounted?: boolean;
}

/** Um humano numa partida online. team: times (0/1); nos outros modos é ignorado. */
export interface Seat { name: string; loadout: string; team: number }

export interface KnightStats { kills: number; hits: number; damage: number; gaps: number; parries: number; perfect: number; ripostes: number; ringen: number; blocks: number; severs: number;
  /** dano sofrido: golpes, sangria e fogo (bled e burned são as partes da sangria e do fogo) */
  taken: number; bled: number; burned: number }
export interface MatchResult { winner: number; loser: number; cause: string; region: string; at: number; /** times: o time que venceu (-1 = ninguém) */ team?: number }

/** Nome legível de cada conjunto (menu, HUD). */
export const LOADOUT_INFO: Record<string, { name: string; desc: string }> = {
  duelist: { name: 'Duelista', desc: 'bacinete de visor, couraça, espada longa' },
  fullplate: { name: 'Placa completa', desc: 'elmo fechado, couraça gótica, espada longa fina' },
  mail: { name: 'Cota de malha', desc: 'capelo e loriga, espada de armas' },
  brute: { name: 'Bruto', desc: 'chapéu de ferro, brigantina, montante' },
  axeman: { name: 'Machadeiro', desc: 'malha e manoplas, machado dinamarquês: corta fundo, decepa' },
  maceman: { name: 'Maceiro', desc: 'couraça, maça flangeada: amassa a placa e atordoa' },
  spearman: { name: 'Lanceiro', desc: 'brigantina, lança: estoca de longe' },
  archer: { name: 'Arqueiro', desc: 'chapéu de ferro, arco longo: atira de longe, adaga de perto' },
  crossbowman: { name: 'Besteiro', desc: 'brigantina, besta: virote que fura a placa, recarga lenta' },
  sorcerer: { name: 'Feiticeiro', desc: 'capuz e manto, cajado: brasa que atravessa a armadura, repulsão' },
  buckler: { name: 'Espada e broquel', desc: 'capelo e loriga, espada de armas e broquel: apara mais fácil' },
  shieldbearer: { name: 'Espada e escudo', desc: 'chapéu de ferro, loriga, espada e escudo grande: para golpe e flecha de frente' },
  gambeson: { name: 'Gibão', desc: 'só o gibão acolchoado e a adaga' },
};

/** Liça a cavalo (treino): o boneco fica a esta distância à sua frente (m), dentro da névoa do fim de tarde. */
export const TILT_DUMMY_DIST = 26;

/** Liça a cavalo (treino): a classe do menu, se a arma dela serve para o golpe a galope; arco, besta, cajado e adaga não
 *  (o treino é de investida e golpe na passagem): aí vai de Duelista, espada longa. */
export function saddleLoadout(lo: string): string {
  const w = LOADOUTS[lo]?.weapon;
  return !w || w === 'dagger' || w === 'bow' || w === 'crossbow' || w === 'staff' ? 'duelist' : lo;
}

/** Distância de início do duelo (m) para quem luta de longe (arco, besta, cajado): 13 m; as outras classes ficam no ponto do mapa.
 *  Antes o arqueiro nascia a 4–6 m e morria antes do segundo tiro. */
export const RANGED_DUEL_DIST = 13;
export function isRangedLoadout(lo: string): boolean {
  const w = LOADOUTS[lo]?.weapon;
  return w === 'bow' || w === 'crossbow' || w === 'staff';
}

/** Adversário de "Qualquer um" no duelo, pela seed. No Escudeiro não saem arqueiro nem besteiro (de longe não há golpe
 *  para ver e aparar, e eram os que mais matavam iniciante); escolhidos à mão continuam valendo. */
export function randomFoe(difficulty: Difficulty, seed: number): string {
  const names = Object.keys(LOADOUT_INFO).filter((n) => n !== 'gambeson' && !(difficulty === 'escudeiro' && (n === 'archer' || n === 'crossbowman')));
  // passo sem divisor comum com o tamanho da lista: seeds seguidas passam por todas as classes
  return names[(seed * (names.length % 5 ? 5 : 7) + 1) % names.length];
}

export const DIFFICULTY_ORDER: Difficulty[] = ['escudeiro', 'cavaleiro', 'campeao', 'carrasco'];

const BOT_NAMES = ['Sir Aldric', 'Dom Ermengol', 'Sir Godric', 'Dom Vasco', 'Sir Ulfric', 'Dom Rodrigo', 'Sir Bertrand', 'Dom Fernão'];
/** Batalha em times: a esplanada ao sul do castelo (centro e meias-medidas, m); a cavalaria não sai dela. */
export const TEAM_FIELD: Field = { cx: VALLEY.castle.x, cz: VALLEY.castle.z - 42, hx: 40, hz: 24 };
/** Times: o cavalo mais perto de cada humano fica esperando por ele até este tempo (s); depois um bot pode pegar. */
const HORSE_HOLD = 12;

/** Nomes do battle royale (15 bots + você). */
const BR_NAMES = [...BOT_NAMES, 'Sir Osric', 'Dom Gonçalo', 'Sir Hugo', 'Dom Afonso', 'Sir Wulfstan', 'Dom Mendo', 'Sir Tancredo', 'Dom Sancho', 'Sir Roland'];

export class Match {
  readonly cfg: MatchCfg;
  readonly sim: Sim;
  player: Knight | null = null;
  /** IA por cavaleiro (null = jogador ou boneco) */
  readonly bots: (DuelBot | null)[] = [];
  /** IA de battle royale por cavaleiro */
  readonly brBots: (BrBot | null)[] = [];
  /** BR: quem a câmera segue depois que o jogador morre */
  spectate = -1;
  readonly inputs: InputFrame[] = [];
  lockTarget = -1;
  simT = 0;
  /** eventos acumulados desde o último quadro desenhado */
  readonly pending: SimEvent[] = [];
  /** bots montados (duelo a cavalo), por id */
  private readonly riders: (RiderBot | null)[] = [];
  /** times: cavalaria (bot que pegou um cavalo), por id */
  private readonly cav: (TeamRider | null)[] = [];
  /** times: cavalo guardado para um humano até este tempo da sim (s) */
  private readonly horseHold: number[] = [];
  readonly stats: KnightStats[] = [];
  result: MatchResult | null = null;
  /** treino guiado em curso */
  lesson: LessonRun | null = null;
  /** online: cavaleiro de cada assento (índice = assento) */
  readonly seatKnights: Knight[] = [];
  /** online: foco do LOD de física fixo (os humanos), igual no servidor e em todos os clientes */
  netFocus: number[] | null = null;

  private constructor(cfg: MatchCfg, sim: Sim) {
    this.cfg = cfg;
    this.sim = sim;
  }

  static worldFor(mode: MatchMode, map?: MatchCfg['map'], seed = 1): WorldDef {
    if (map) return map === 'courtyard' ? courtyardWorld() : map === 'valley' ? valleyWorld(seed) : map === 'tiltyard' ? tiltyardWorld() : sandboxWorld();
    if (mode === 'explore' || mode === 'br' || mode === 'team') return valleyWorld(seed);
    return mode === 'duel' || mode === 'menu' || mode === 'lesson' ? courtyardWorld() : sandboxWorld();
  }

  /** `step`: chamado ao começar cada etapa ('cavaleiros' depois do mapa e da física); a tela de carregamento cede ao navegador aí. */
  static async create(cfg: MatchCfg, step?: (id: 'cavaleiros') => Promise<void>): Promise<Match> {
    const world = Match.worldFor(cfg.mode, cfg.map, cfg.seed);
    const testProps = cfg.testProps ?? (cfg.mode === 'bench' ? 30 : cfg.mode === 'sandbox' && !cfg.near ? 8 : 0);
    const br = cfg.mode === 'br';
    const sim = await Sim.create({
      seed: cfg.seed, mode: br ? 'br' : cfg.mode === 'duel' || cfg.mode === 'menu' ? 'duel' : 'sandbox', world, testProps: br ? 0 : testProps,
      br: br ? { zoneScale: cfg.zoneScale } : undefined, ragBudget: cfg.ragBudget ?? (br || cfg.mode === 'team' ? 4 : undefined),
    });
    await step?.('cavaleiros');
    const m = new Match(cfg, sim);
    m.spawn();
    return m;
  }

  private spawn() {
    const { cfg, sim } = this;
    const sp = sim.world.duelSpawns ?? sim.world.spawns;
    const lo = (n: string) => (n in LOADOUTS ? n : 'duelist');
    const botName = cfg.foeName ?? BOT_NAMES[(cfg.seed * 7 + 3) % BOT_NAMES.length];
    if (cfg.mode === 'br') {
      // 16 na borda do vale, cada um num lugar sorteado; o jogador é um deles
      const r = new Rng(cfg.seed * 977 + 3);
      const n = Math.min(cfg.count ?? 16, sim.world.spawns.length);
      const order = sim.world.spawns.map((_, i) => i);
      for (let i = order.length - 1; i > 0; i--) { const j = r.int(i + 1); [order[i], order[j]] = [order[j], order[i]]; }
      const names = [...BR_NAMES];
      for (let i = names.length - 1; i > 0; i--) { const j = r.int(i + 1); [names[i], names[j]] = [names[j], names[i]]; }
      const di = Math.max(0, DIFFICULTY_ORDER.indexOf(cfg.difficulty));
      const seats = cfg.seats;
      for (let i = 0; i < n; i++) {
        const s0 = sim.world.spawns[order[i]];
        const seat = seats?.[i];
        const isPlayer = seats ? i === cfg.me : i === 0 && !cfg.allBots;
        const k = sim.addKnight(s0.pos, s0.yaw, LOOT.start.loadout, seat ? seat.name : isPlayer ? 'Você' : names[i % names.length]);
        if (seat) this.seatKnights[i] = k;
        if (isPlayer) this.player = k;
        if (!seat && !isPlayer) {
          const d = DIFFICULTY_ORDER[Math.max(0, Math.min(3, di + r.int(3) - 1))];
          this.brBots[k.id] = new BrBot(k, d, cfg.seed * 31 + i);
        }
      }
      sim.br!.setup();
      if (this.player) sim.lod!.focus = [this.player.id];
    } else if (cfg.mode === 'team') {
      // esplanada ao sul do castelo (plana, sem árvores): duas linhas a 22 m, você no meio do time vermelho
      const n = Math.max(2, Math.min(8, cfg.teamSize ?? 4));
      const r = new Rng(cfg.seed * 613 + 5);
      const C = VALLEY.castle, cz = C.z - 42, t = sim.world.terrain!;
      const names = [...BR_NAMES];
      for (let i = names.length - 1; i > 0; i--) { const j = r.int(i + 1); [names[i], names[j]] = [names[j], names[i]]; }
      const pool = ['duelist', 'mail', 'fullplate', 'brute', 'shieldbearer', 'buckler', 'duelist', 'mail'];
      let ni = 0;
      // online: os humanos de cada time ocupam as primeiras vagas dele
      const bySide = [0, 1].map((tm) => (cfg.seats ?? []).map((st, si) => ({ st, si })).filter((x) => x.st.team === tm));
      for (const team of [0, 1]) {
        const z = cz + (team === 0 ? -11 : 11), yaw = team === 0 ? 0 : Math.PI;
        for (let i = 0; i < n; i++) {
          // você no meio da linha da frente; os outros alternam para os lados, a segunda fila um pouco atrás
          const slot = i === 0 ? 0 : (i % 2 ? 1 : -1) * Math.ceil(i / 2);
          const x = C.x + slot * 2.4 + r.range(-0.3, 0.3), zz = z + (team === 0 ? -1 : 1) * (Math.abs(slot) % 2) * 0.8;
          const hs = cfg.seats ? bySide[team][i] : undefined;
          const isPlayer = cfg.seats ? !!hs && hs.si === cfg.me : team === 0 && i === 0 && !cfg.allBots;
          const lo2 = hs ? lo(hs.st.loadout) : isPlayer ? lo(cfg.loadout) : pool[r.int(pool.length)];
          const k = sim.addKnight({ x, y: heightAt(t, x, zz) + 0.1, z: zz }, yaw, lo2, hs ? hs.st.name : isPlayer ? 'Você' : names[ni++ % names.length]);
          k.team = team;
          if (hs) this.seatKnights[hs.si] = k;
          if (isPlayer) this.player = k;
          if (!hs && !isPlayer) this.bots[k.id] = new DuelBot(k, cfg.difficulty, cfg.seed * 37 + k.id * 3);
        }
      }
      if (sim.lod) sim.lod.focus = this.player ? [this.player.id] : [];
    } else if (cfg.mode === 'lesson') {
      // treino guiado: os dois no meio do pátio, a `dist` m; golpe não mata (vida mínima 1) e o sangramento é limitado a 2,5 (nunca "sangrando muito"); só a execução mata
      const def = lessonById(cfg.lesson ?? '') ?? lessonById('guarda')!;
      const h = def.dist / 2;
      const me = sim.addKnight({ x: 0, y: 0, z: -h }, 0, lo(def.loadout), 'Você');
      const foe = sim.addKnight({ x: 0, y: 0, z: h }, Math.PI, lo(def.foe), 'Boneco');
      me.training = foe.training = true;
      if (def.foeUnarmed) { foe.eq.active = -1; foe.onWeaponChanged(); }
      this.player = me;
      this.lesson = new LessonRun(def, me, foe);
    } else if (cfg.mode === 'lineup') {
      const names = Object.keys(LOADOUTS);
      names.forEach((n, i) => sim.addKnight({ x: (i - (names.length - 1) / 2) * 1.25, y: 0, z: 0 }, 0, n, n));
      this.player = sim.knights[0];
    } else if (cfg.mode === 'bench') {
      const names = Object.keys(LOADOUTS);
      // no vale, os 16 ficam na praça da vila (o caminho da câmera passa por ali)
      const c = sim.world.name === 'valley' ? { x: 200, z: -40 } : { x: 0, z: 0 };
      const t = sim.world.terrain;
      for (let i = 0; i < 16; i++) {
        const x = c.x + (i % 4) * 3 - 4.5, z = c.z + Math.floor(i / 4) * 3 - 4.5;
        sim.addKnight({ x, y: t ? heightAt(t, x, z) + 0.1 : 0, z }, (i * 0.7) % 6.28, names[i % names.length], `K${i}`);
      }
      this.player = sim.knights[0];
    } else if (cfg.mode === 'explore') {
      // vale vazio para olhar: um cavaleiro parado no pátio do castelo como escala
      const s0 = sp[0];
      this.player = sim.addKnight(s0.pos, s0.yaw, lo(cfg.loadout), 'Você');
    } else if (cfg.mode === 'menu') {
      // dois bots duelando ao fundo do menu
      const a = sim.addKnight(sp[0].pos, sp[0].yaw, lo(cfg.loadout), BOT_NAMES[cfg.seed % BOT_NAMES.length]);
      const b = sim.addKnight(sp[1].pos, sp[1].yaw, lo(cfg.foe), botName);
      // treino: ninguém morre nem perde membro, então o fundo não recarrega a cada fim de luta (o recarregar dava tranco)
      a.training = b.training = a.spar = b.spar = true;
      this.bots[a.id] = new DuelBot(a, 'campeao', cfg.seed * 2 + 1);
      this.bots[b.id] = new DuelBot(b, 'campeao', cfg.seed * 2 + 2);
      // a prévia mostra a arma da classe: o bot não troca para a adaga/espada quando o outro chega perto
      this.bots[a.id]!.keepWeapon = this.bots[b.id]!.keepWeapon = true;
    } else if (cfg.seats) {
      // duelo online: um ou dois humanos; faltando um, o bot da dificuldade da sala
      const [a, b] = cfg.seats;
      const ka = sim.addKnight(sp[0].pos, sp[0].yaw, lo(a.loadout), a.name);
      const kb = sim.addKnight(sp[1].pos, sp[1].yaw, lo(b?.loadout ?? cfg.foe), b ? b.name : botName);
      this.seatKnights[0] = ka;
      if (b) this.seatKnights[1] = kb; else this.bots[kb.id] = new DuelBot(kb, cfg.difficulty, cfg.seed * 2 + 2);
      this.player = cfg.me === 0 ? ka : cfg.me === 1 && b ? kb : null;
    } else {
      const near = !!cfg.near;
      const oy = near ? (sp[0].pos.y + sp[1].pos.y) / 2 : 0;
      const nc = near ? { x: (sp[0].pos.x + sp[1].pos.x) / 2, z: (sp[0].pos.z + sp[1].pos.z) / 2 } : { x: 0, z: 0 };
      // treino na liça: o boneco à sua frente, perto o bastante para se ver da sela (no outro lado da liça, a 88 m,
      // sumia na névoa), com a sua classe se ela luta a cavalo
      const tilt = cfg.mode === 'sandbox' && !!cfg.mounted && !near;
      let p0 = sp[0].pos;
      let p1 = sp[1].pos;
      // classe de distância (a sua ou a do adversário): afasta os dois ao longo do eixo do duelo, simétricos em torno do meio
      const champ0 = cfg.mode === 'duel' && cfg.champion ? championById(cfg.champion) : undefined;
      if (cfg.mode === 'duel' && !near && !tilt && (isRangedLoadout(lo(cfg.loadout)) || isRangedLoadout(lo(champ0?.loadout ?? cfg.foe)))) {
        const dx = p1.x - p0.x, dz = p1.z - p0.z, len = DM.hypot(dx, dz) || 1, h = RANGED_DUEL_DIST / 2;
        const mx = (p0.x + p1.x) / 2, mz = (p0.z + p1.z) / 2, my = (p0.y + p1.y) / 2;
        p0 = { x: mx - (dx / len) * h, y: my, z: mz - (dz / len) * h };
        p1 = { x: mx + (dx / len) * h, y: my, z: mz + (dz / len) * h };
      }
      const f0 = { x: DM.sin(sp[0].yaw), z: DM.cos(sp[0].yaw) };
      this.player = sim.addKnight(near ? { x: nc.x, y: oy, z: nc.z - 0.8 } : p0, near ? 0 : sp[0].yaw, lo(tilt ? saddleLoadout(cfg.loadout) : cfg.loadout), 'Você');
      const champ = cfg.mode === 'duel' && cfg.champion ? championById(cfg.champion) : undefined;
      const fp = near ? { x: nc.x, y: oy, z: nc.z + 0.85 } : tilt ? { x: p0.x + f0.x * TILT_DUMMY_DIST, y: p0.y, z: p0.z + f0.z * TILT_DUMMY_DIST } : p1;
      const foe = sim.addKnight(fp, near ? Math.PI : tilt ? sp[0].yaw + Math.PI : sp[1].yaw, lo(champ?.loadout ?? cfg.foe),
        champ ? championName(champ) : cfg.mode === 'duel' ? botName : 'Boneco');
      if (champ) this.bots[foe.id] = new DuelBot(foe, championDiff(champ), cfg.seed * 2 + 2, champ.style);
      else if (cfg.mode === 'duel' || cfg.ai === 'bot') this.bots[foe.id] = new DuelBot(foe, cfg.difficulty, cfg.seed * 2 + 2);
      if (cfg.foe2) sim.addKnight({ x: 2.2, y: 0, z: 1.2 }, -2.2, lo(cfg.foe2), 'Boneco 2');
    }
    for (const k of sim.knights) {
      this.brBots[k.id] ??= null;
      this.inputs[k.id] = neutralInput(k.yaw);
      this.stats[k.id] = { kills: 0, hits: 0, damage: 0, gaps: 0, parries: 0, perfect: 0, ripostes: 0, ringen: 0, blocks: 0, severs: 0, taken: 0, bled: 0, burned: 0 };
      this.bots[k.id] ??= null;
      // golpe mais lento do Escudeiro: sai da cfg da partida, igual no servidor e em todo cliente (bot criado depois, para
      // quem caiu ou no piloto automático, não mexe nisso: o cavaleiro de um humano fica sempre em 1)
      k.combat.swing = (this.bots[k.id]?.diff ?? this.brBots[k.id]?.duel.diff)?.swing ?? 1;
    }
    if (cfg.seats) this.netFocus = this.seatKnights.filter(Boolean).map((k) => k.id);
    if (this.netFocus && sim.lod) sim.lod.focus = this.netFocus;
    // online: os cavalos vêm da sala (o servidor põe `horses` na cfg de todos), nunca da opção de cada um
    if (cfg.mounted && !cfg.seats) this.mountAll();
    else if (cfg.horses) this.spawnHorses();
  }

  /** Duelo/treino a cavalo: um cavalo sob cada um dos dois; o bot montado investe a galope. */
  private mountAll() {
    const { sim } = this;
    for (const k of sim.knights) {
      const fx = DM.sin(k.yaw), fz = DM.cos(k.yaw);
      const h = sim.addHorse({ x: k.pos.x - fz * 1.2, y: k.pos.y, z: k.pos.z + fx * 1.2 }, k.yaw);
      sim.mountHorse(k, h);
      if (this.bots[k.id]) this.riders[k.id] = this.riderFor(k, this.cfg.difficulty);
    }
  }

  /** IA montada com a habilidade e o tempo de reação da dificuldade (os mesmos do bot a pé). */
  private riderFor(k: Knight, diff: Difficulty, f?: Field): RiderBot {
    const d = DIFFICULTIES[diff] ?? DIFFICULTIES.cavaleiro;
    return f ? new RiderBot(k, this.cfg.seed * 3 + k.id, DIFF_SKILL[diff] ?? 0.6, f.hx, f.hz, d.reaction, d.pace ?? 1, d.error, f.cx, f.cz)
      : new RiderBot(k, this.cfg.seed * 3 + k.id, DIFF_SKILL[diff] ?? 0.6, 50, 24, d.reaction, d.pace ?? 1, d.error);
  }

  /**
   * Times: cavalo livre vai para o bot mais perto dele que não esteja lutando (nenhum inimigo perto dele nem a 6 m do
   * cavalo). No começo são os da linha mais perto dos cavalos de trás; depois, quem perdeu o cavalo ou ficou
   * sem luta perto de um cavalo solto. Bot que pegou um cavalo vira cavalaria (TeamRider) para o resto da partida.
   */
  private teamHorses() {
    const { sim } = this;
    if ((sim.tick + 3) % 15 !== 0) return;
    for (const h of sim.horses) {
      if (!h.free || (this.horseHold[h.id] ?? 0) > sim.time) continue;
      let taken = false;
      for (const c of this.cav) if (c && c.horseId === h.id) { taken = true; break; }
      if (taken) continue;
      // depois da largada: cavalo mais perto, inimigo mais longe e vida para isso (senão o último a pé montava ferido e o
      // fim virava uma liça de minutos)
      const open = sim.time < 4;
      let best: Knight | null = null, bd = open ? 15 : 10;
      for (const k of sim.knights) {
        const c = this.cav[k.id];
        if (!this.bots[k.id] || k.dead || k.mount >= 0 || k.state !== 'stand' || k.severed[B.HandR] || (c && (c.horseId >= 0 || c.noMountUntil > sim.time))) continue;
        if (!open && k.hp < 40) continue;
        const d = DM.hypot(h.pos.x - k.pos.x, h.pos.z - k.pos.z);
        if (d >= bd || nearestEnemyDist(sim, k.team, k.pos.x, k.pos.z) < (open ? 10 : 16) || nearestEnemyDist(sim, k.team, h.pos.x, h.pos.z) < 6) continue;
        bd = d; best = k;
      }
      if (!best) continue;
      const c = (this.cav[best.id] ??= new TeamRider(best, this.riderFor(best, this.cfg.difficulty, TEAM_FIELD), TEAM_FIELD, this.cav));
      c.claim(h);
    }
  }

  /** Cavalos soltos: no BR, à beira das estradas do vale; nos outros, um ao lado do jogador (times: dois atrás de cada linha). */
  private spawnHorses() {
    const { cfg, sim } = this;
    const t = sim.world.terrain;
    const put = (x: number, z: number, yaw: number, y = 0) => sim.addHorse({ x, y: t ? heightAt(t, x, z) + 0.05 : y, z }, yaw);
    if (cfg.mode === 'br') {
      const pts: { x: number; z: number; yaw: number }[] = [];
      for (const line of sim.world.roads ?? []) {
        for (let i = 0; i < line.length; i++) {
          const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)];
          const yaw = DM.atan2(b.x - a.x, b.z - a.z);
          // 3,5 m para o lado da estrada, virado ao longo dela
          pts.push({ x: line[i].x + DM.cos(yaw) * 3.5, z: line[i].z - DM.sin(yaw) * 3.5, yaw });
        }
      }
      const r = new Rng(cfg.seed * 389 + 11);
      for (let i = pts.length - 1; i > 0; i--) { const j = r.int(i + 1); [pts[i], pts[j]] = [pts[j], pts[i]]; }
      for (const p of pts.slice(0, 9)) put(p.x, p.z, p.yaw);
    } else if (cfg.mode === 'team') {
      const C = VALLEY.castle, cz = C.z - 42;
      for (const team of [0, 1]) {
        const z = cz + (team === 0 ? -17 : 17), yaw = team === 0 ? 0 : Math.PI;
        put(C.x - 6, z, yaw); put(C.x + 6, z, yaw);
      }
      // o cavalo mais perto de cada humano espera por ele um pouco (senão a cavalaria do time leva os dois)
      for (const k of sim.knights) {
        if (this.bots[k.id] || k.team < 0) continue;
        let bh = -1, bd = 1e9;
        for (const h of sim.horses) {
          const d = DM.hypot(h.pos.x - k.pos.x, h.pos.z - k.pos.z);
          if (d < bd && !(this.horseHold[h.id] > 0)) { bd = d; bh = h.id; }
        }
        if (bh >= 0) this.horseHold[bh] = HORSE_HOLD;
      }
    } else if (cfg.mode === 'duel' || cfg.mode === 'sandbox' || cfg.mode === 'explore') {
      // online: perto do assento 0 (o mesmo em todo lugar; `player` muda de um cliente para o outro e o servidor não tem)
      const p = cfg.seats ? this.seatKnights[0] : this.player;
      // torneio: luta a pé contra o campeão, sem cavalo no pátio
      if (!p || cfg.near || cfg.champion) return;
      // duelo: atrás e à esquerda do jogador, fora do caminho da luta e da câmera (antes ficava a 2 m, no meio da cena);
      // treino: ao lado, no alcance de E
      const duel = cfg.mode === 'duel';
      const side = duel ? 4.5 : 2, back = duel ? 3.5 : 0;
      const x = p.pos.x + DM.cos(p.yaw) * side - DM.sin(p.yaw) * back, z = p.pos.z - DM.sin(p.yaw) * side - DM.cos(p.yaw) * back;
      put(x, z, p.yaw, p.pos.y);
    }
  }

  /** O jogador passa a ser dirigido por um bot (vídeos, prints, modo demonstração). */
  autopilot(diff: Difficulty = 'campeao') {
    const p = this.player;
    if (!p) return;
    if (this.cfg.mode === 'br') this.brBots[p.id] ??= new BrBot(p, diff, this.cfg.seed * 2 + 1);
    else if (!this.bots[p.id]) {
      this.bots[p.id] = new DuelBot(p, diff, this.cfg.seed * 2 + 1);
      // montado (duelo a cavalo): o piloto automático também investe a galope
      if (p.mount >= 0) this.riders[p.id] = this.riderFor(p, diff);
    }
  }
  get autopiloted() { return !!(this.player && (this.bots[this.player.id] || this.brBots[this.player.id])); }

  /** O adversário do jogador no duelo (ou o primeiro outro cavaleiro). */
  get foe(): Knight | null {
    const p = this.player;
    return this.sim.knights.find((k) => k !== p && !(p && p.isAlly(k))) ?? null;
  }

  /** Um passo da sim. playerFrame = entrada do jogador já amostrada (ou null). */
  step(playerFrame: InputFrame | null, override?: (m: Match) => void) {
    const { sim } = this;
    if (this.player && playerFrame) this.inputs[this.player.id] = playerFrame;
    if (this.cfg.mode === 'team' && sim.horses.length) this.teamHorses();
    for (const k of sim.knights) {
      const brb = this.brBots[k.id];
      if (brb) { brb.think(sim, this.inputs[k.id]); continue; }
      const bot = this.bots[k.id];
      const cav = this.cav[k.id];
      if (cav && bot) {
        // times: montado investe; a pé indo ao cavalo; senão luta a pé como os outros
        if (k.mount >= 0) cav.thinkMounted(sim, sim.horses[k.mount], this.inputs[k.id]);
        else if (!cav.thinkToHorse(sim, this.inputs[k.id])) bot.think(this.targetFor(k), this.inputs[k.id]);
        continue;
      }
      const rider = this.riders[k.id];
      if (rider && k.mount >= 0) {
        rider.think(sim.horses[k.mount], this.targetFor(k), this.inputs[k.id]);
      } else if (bot) {
        const target = this.targetFor(k);
        bot.think(target, this.inputs[k.id]);
        // sem cavalo, longe do alvo e com um cavalo livre perto: monta de novo
        if (rider && !k.dead && sim.tick % 20 === 0 && sim.nearHorse(k) && (!target || target.distanceTo(k) > 6)) this.inputs[k.id].buttons |= BTN.INTERACT;
      } else if (this.lesson && k === this.lesson.foe) {
        this.lesson.drive(this.inputs[k.id]);
      } else if (k !== this.player && this.cfg.mode === 'sandbox') {
        dummyInput(this.cfg.ai as DummyMode, k, this.player, sim.tick, this.inputs[k.id]);
      }
    }
    override?.(this);
    this.advance();
  }

  /** Online (cliente): um passo com as entradas que o servidor usou (todas, bots incluídos). Não pensa nenhum bot. */
  stepNet(frames: InputFrame[]) {
    for (let i = 0; i < this.inputs.length; i++) if (frames[i]) Object.assign(this.inputs[i], frames[i]);
    this.advance();
  }

  private advance() {
    const { sim } = this;
    sim.step(this.inputs);
    this.simT += 1 / 60;
    for (const e of sim.events) { this.pending.push(e); this.tally(e); }
    // sangria e fogo também são dano sofrido (antes só os golpes contavam: quem sangrava até a morte via 58 de dano)
    for (const k of sim.knights) {
      const st = this.stats[k.id];
      if (!st) continue;
      st.taken += k.bled - st.bled + k.burned - st.burned;
      st.bled = k.bled; st.burned = k.burned;
    }
    this.lesson?.onEvents(sim.events, this.player ? this.inputs[this.player.id] : null);
    if (this.cfg.mode === 'br') this.brUpdate();
    if (this.cfg.mode === 'team') this.teamUpdate();
    if (!this.result && (this.cfg.mode === 'duel' || this.cfg.mode === 'menu')) {
      const alive = sim.knights.filter((k) => !k.dead);
      if (alive.length <= 1 && sim.knights.length >= 2) {
        const loser = sim.knights.find((k) => k.dead)!;
        const winner = alive[0]?.id ?? -1;
        this.result = { winner, loser: loser.id, cause: this.deathCause, region: this.deathRegion, at: this.simT };
      }
    }
  }

  /** BR: espectar (quem te matou, senão o líder) e foco do LOD de física. */
  private brUpdate() {
    const sim = this.sim, br = sim.br!;
    const p = this.player;
    if (p && p.dead && (this.spectate < 0 || sim.knights[this.spectate].dead) && !br.over) {
      const killer = this.spectate < 0 && p.killer >= 0 && !sim.knights[p.killer].dead ? p.killer : -1;
      this.spectate = killer >= 0 ? killer : this.leader();
    }
    if (!p && (this.spectate < 0 || sim.knights[this.spectate].dead)) this.spectate = this.leader();
    if (br.over && br.winner >= 0 && (!p || p.dead)) this.spectate = br.winner;
    const f = p && !p.dead ? p.id : this.spectate;
    if (sim.lod && !this.netFocus) sim.lod.focus = f >= 0 ? [f] : [];
  }

  /** Vivos de um time. */
  teamAlive(team: number): number { let n = 0; for (const k of this.sim.knights) if (k.team === team && !k.dead) n++; return n; }

  /** Times: resultado quando um lado acaba; morto, a câmera segue um aliado vivo (senão quem sobrou). */
  private teamUpdate() {
    const sim = this.sim, p = this.player;
    if (!this.result) {
      const a = this.teamAlive(0), b = this.teamAlive(1);
      if (a === 0 || b === 0) {
        const team = a > 0 ? 0 : b > 0 ? 1 : -1;
        const w = sim.knights.find((k) => k.team === team && !k.dead);
        const pid = p?.id ?? -1;
        this.result = { winner: w?.id ?? -1, loser: pid, cause: this.deathCause, region: this.deathRegion, at: this.simT, team };
      }
    }
    if (p && p.dead && (this.spectate < 0 || sim.knights[this.spectate].dead)) {
      let best = -1, bd = 1e9;
      for (const k of sim.knights) {
        if (k.dead || k === p) continue;
        const d = k.distanceTo(p) + (k.team === p.team ? 0 : 1000);
        if (d < bd) { bd = d; best = k.id; }
      }
      this.spectate = best;
    }
    const f = p && !p.dead ? p.id : this.spectate;
    if (sim.lod && !this.netFocus) sim.lod.focus = f >= 0 ? [f] : [];
  }

  /** Vivo com mais abates (desempate: mais vida). */
  leader(): number {
    const sim = this.sim, br = sim.br;
    let best = -1, bs = -1e9;
    for (const k of sim.knights) {
      if (k.dead) continue;
      const s = (br?.kills[k.id] ?? 0) * 1000 + k.hp;
      if (s > bs) { bs = s; best = k.id; }
    }
    return best;
  }

  /** Próximo vivo para espectar (Espaço). */
  nextSpectate() {
    const ks = this.sim.knights;
    for (let i = 1; i <= ks.length; i++) {
      const k = ks[(Math.max(0, this.spectate) + i) % ks.length];
      if (!k.dead && k !== this.player) { this.spectate = k.id; return; }
    }
  }

  private deathCause = '';
  private deathRegion = '';

  /** Times: alvo atual de cada bot (fica com ele; troca para quem o feriu ou para um inimigo bem mais perto/livre). */
  private readonly teamTgt: number[] = [];

  private teamTarget(k: Knight): Knight | null {
    const sim = this.sim;
    const cur = this.teamTgt[k.id] >= 0 ? sim.knights[this.teamTgt[k.id]] : undefined;
    const keep = cur && !cur.dead;
    if (keep && (sim.tick + k.id * 7) % 30 !== 0) return cur;
    // quantos aliados já miram cada inimigo (espalha o time: dois em cima de um, o resto procura outro)
    const on = new Map<number, number>();
    for (const o of sim.knights) if (o !== k && !o.dead && k.isAlly(o) && this.teamTgt[o.id] >= 0) on.set(this.teamTgt[o.id], (on.get(this.teamTgt[o.id]) ?? 0) + 1);
    let best: Knight | null = null, bs = 1e9;
    const hurt = sim.time - k.hurtT < 2 && k.killer >= 0 ? k.killer : -1;
    for (const o of sim.knights) {
      if (o === k || o.dead || o.team === k.team) continue;
      let sc = k.distanceTo(o) + Math.max(0, (on.get(o.id) ?? 0) - 1) * 4;
      if (o === cur) sc -= 2.5;
      if (o.id === hurt) sc -= 4;
      if (sc < bs) { bs = sc; best = o; }
    }
    this.teamTgt[k.id] = best?.id ?? -1;
    return best ?? cur ?? null;
  }

  private targetFor(k: Knight): Knight | null {
    if (this.cfg.mode === 'team') return this.teamTarget(k);
    let best: Knight | null = null, bd = 1e9;
    for (const o of this.sim.knights) {
      if (o === k || o.dead) continue;
      const d = k.distanceTo(o);
      if (d < bd) { bd = d; best = o; }
    }
    return best ?? this.sim.knights.find((o) => o !== k) ?? null;
  }

  private tally(e: SimEvent) {
    const s = this.stats;
    // times: a cavalaria que acerta da sela continua montada
    if ((e.type === 'hit' && e.damage > 1) || e.type === 'horseHit') this.cav[e.attacker]?.landed(this.sim.time);
    if (e.type === 'hit' && e.damage > 1) {
      s[e.attacker].hits++; s[e.attacker].damage += e.damage; s[e.victim].taken += e.damage;
      if (e.gap) s[e.attacker].gaps++;
      if (e.riposte) s[e.attacker].ripostes++;
    }
    else if (e.type === 'parry') { s[e.knight].parries++; if (e.perfect) s[e.knight].perfect++; }
    else if (e.type === 'clash' && !e.parry && e.blocker >= 0) s[e.blocker].blocks++;
    else if (e.type === 'grapple' && e.ok && e.move !== 'release' && e.move !== 'break' && s[e.knight]) s[e.knight].ringen++;
    else if (e.type === 'sever' && e.attacker >= 0 && s[e.attacker]) s[e.attacker].severs++;
    else if (e.type === 'death') {
      if (e.killer >= 0 && e.killer !== e.knight && s[e.killer]) s[e.killer].kills++;
      // causa: a do jogador (times: pode morrer antes do fim); senão a primeira morte
      if (!this.deathCause || (this.player && e.knight === this.player.id)) { this.deathCause = e.cause; this.deathRegion = e.region; }
    }
  }

  dispose() { this.sim.dispose(); }
}

/** Frase da causa da morte (tela de fim). */
export function deathText(cause: string, region: string): string {
  if (cause === 'decap') return 'decapitado';
  if (cause === 'execution') return 'executado no chão';
  if (cause === 'bleed') return 'sangrou até a morte';
  if (cause === 'horse') return 'pisoteado pelo cavalo';
  const where: Record<string, string> = {
    head: 'na cabeça', neck: 'na garganta', torso: 'no peito', groin: 'na virilha', armR: 'no braço', armL: 'no braço',
    forearmR: 'no antebraço', forearmL: 'no antebraço', handR: 'na mão', handL: 'na mão', thighR: 'na coxa', thighL: 'na coxa',
    shinR: 'na perna', shinL: 'na perna', footR: 'no pé', footL: 'no pé',
  };
  const how: Record<string, string> = { thrust: 'estocada', cut: 'corte', blunt: 'pancada', kick: 'chute', arrow: 'flechada', bolt: 'virote', ember: 'brasa', wave: 'repulsão' };
  return `${how[cause] ?? cause} ${where[region] ?? ''}`.trim();
}
