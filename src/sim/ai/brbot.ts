// IA de battle royale por utilidade: saquear, ir para a zona, caçar, fugir com pouca vida, enfaixar e entrar na briga
// dos outros. Perto de um inimigo, quem luta é o DuelBot (mesma IA do duelo). Só produz InputFrames.
import { DT } from '../constants.ts';
import { BTN, type InputFrame } from '../input.ts';
import { clamp, wrapAngle } from '../math.ts';
import { ELIXIR, WEAPONS } from '../data.ts';
import { Rng } from '../rng.ts';
import { DIFFICULTIES, DuelBot, rangedPick, type Difficulty } from './duelist.ts';
import { RiderBot } from './rider.ts';
import { B } from '../skeleton.ts';
import { executable } from '../combat/execution.ts';
import { lootValue, planTake, weaponScore } from '../br/loot.ts';
import { L_AUTO, L_CONT, OP_CLOSE, OP_MOVE, packInv } from '../br/inv.ts';
import { isRanged } from '../knight/equipment.ts';
import { LOOT } from '../data.ts';
import { Obstacles } from '../world/obstacles.ts';
import type { Knight } from '../knight/knight.ts';
import type { Horse } from '../horse.ts';
import type { Sim } from '../sim.ts';
import type { Enclosure } from '../world/types.ts';
import type { Item } from '../knight/equipment.ts';
import { DM } from '../dmath.ts';

/** Fração do calendário da zona em que os bots começam a caçar (0,4 ≈ 4,4 min) e em quanto ela leva para chegar ao máximo. */
const HUNT_FROM = 0.4, HUNT_RAMP = 0.4;
/** Só os bots mais briguentos (agressividade acima disto) puxam briga cedo, a poucos metros */
const EAGER_AGGR = 0.9;

export type BrGoal = 'wander' | 'loot' | 'zone' | 'hunt' | 'flee' | 'fight' | 'bandage' | 'drink' | 'mount';

const obstacleCache = new WeakMap<object, Obstacles>();
function obstaclesFor(sim: Sim): Obstacles {
  let o = obstacleCache.get(sim.world);
  if (!o) obstacleCache.set(sim.world, (o = new Obstacles(sim.world)));
  return o;
}

// Lixo de memória: número passado a (ou devolvido por) uma função que o V8 não embute vira um objeto no heap. As
// consultas daqui rodam várias vezes por bot por passo, então recebem pontos ({x,z}) em vez de coordenadas soltas e
// devolvem resultados em objetos fixos do módulo. A conta é a mesma, número a número.

/** cos/sin do giro de cada cercado (os mesmos DM.cos/DM.sin de antes, calculados uma vez) */
const encTrig = new WeakMap<Enclosure, { c: number; s: number }>();
function trigOf(e: Enclosure): { c: number; s: number } {
  let t = encTrig.get(e);
  if (!t) encTrig.set(e, (t = { c: DM.cos(e.yaw), s: DM.sin(e.yaw) }));
  return t;
}

function inEnclosure(e: Enclosure, p: { x: number; z: number }, pad: number): boolean {
  const t = trigOf(e);
  const dx = p.x - e.x, dz = p.z - e.z, c = t.c, s = t.s;
  const lx = dx * c - dz * s, lz = dx * s + dz * c;
  return Math.abs(lx) < e.hx + pad && Math.abs(lz) < e.hz + pad;
}

/** Ponto de consulta dos obstáculos (preenchido antes de cada Obstacles.blockedAt) */
const _q = { x: 0, z: 0, y: 0 };

/** Algum obstáculo na linha reta até (x,z)? (amostras a cada 0,6 m) */
function wallBetween(sim: Sim, k: Knight, x: number, z: number, d: number): boolean {
  const obs = obstaclesFor(sim), n = Math.floor(d / 0.6);
  for (let i = 1; i < n; i++) {
    const f = i / n;
    _q.x = k.pos.x + (x - k.pos.x) * f; _q.z = k.pos.z + (z - k.pos.z) * f; _q.y = k.pos.y;
    if (obs.blockedAt(_q, 0.1)) return true;
  }
  return false;
}

/** O segmento a→b cruza o retângulo do cercado (com folga)? (sem arrays: rodava várias vezes por bot por passo) */
function segHitsEnclosure(e: Enclosure, a: { x: number; z: number }, b: { x: number; z: number }, pad: number): boolean {
  const t = trigOf(e);
  const c = t.c, s = t.s;
  const dax = a.x - e.x, daz = a.z - e.z, dbx = b.x - e.x, dbz = b.z - e.z;
  const x0 = dax * c - daz * s, z0 = dax * s + daz * c, x1 = dbx * c - dbz * s, z1 = dbx * s + dbz * c;
  _sl.p = x0; _sl.d = x1 - x0; _sl.h = e.hx + pad; _sl.t0 = 0; _sl.t1 = 1;
  if (slab(_sl) < 0) return false;
  _sl.p = z0; _sl.d = z1 - z0; _sl.h = e.hz + pad;
  return slab(_sl) >= 0;
}
/** Entrada e saída do teste de lâminas: [t0, t1] entra e sai estreitado */
const _sl = { p: 0, d: 0, h: 0, t0: 0, t1: 1 };
/** Um eixo do teste de lâminas (slab): estreita [t0, t1]; -1 = o segmento não cruza. */
function slab(q: { p: number; d: number; h: number; t0: number; t1: number }): number {
  const p = q.p, d = q.d, h = q.h;
  if (Math.abs(d) < 1e-9) return Math.abs(p) > h ? -1 : 0;
  let ta = (-h - p) / d, tb = (h - p) / d;
  if (ta > tb) { const x = ta; ta = tb; tb = x; }
  const t0 = Math.max(q.t0, ta), t1 = Math.min(q.t1, tb);
  q.t0 = t0; q.t1 = t1;
  return t0 > t1 ? -1 : 0;
}

const _corner = { x: 0, z: 0 };
/** melhor saque do bestLoot até agora */
const _lb = { u: 6, found: false, kind: 'container' as 'container' | 'prop' | 'ground', id: 0, x: 0, z: 0 };
/** listas de rascunho do bestLoot (lista de um item, conteúdo de cadáver) */
const _one: Item[] = [null as unknown as Item], _items: Item[] = [];
/** chaves de searched/unreachable ("container12"), guardadas: a mesma string sem montar uma nova a cada consulta */
const lootKeys = { container: new Map<number, string>(), prop: new Map<number, string>(), ground: new Map<number, string>() };
function lootKey(kind: 'container' | 'prop' | 'ground', id: number): string {
  const l = lootKeys[kind];
  let key = l.get(id);
  if (key === undefined) l.set(id, (key = `${kind}${id}`));
  return key;
}
const _sc = { s: 0, c: 0 };
const CORNERS = [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const;
/** Rumos das sondas à frente (multiplicados pelo lado preferido) */
const PROBE_OFFS = [0, 0.45, -0.45, 0.9, -0.9, 1.35, -1.35, 1.9, -1.9, 2.5, -2.5];
/** Canto (afastado) do cercado que leva de a até b pelo caminho mais curto sem atravessar. */
const _w = { x: 0, z: 0 };
function aroundCorner(e: Enclosure, a: { x: number; z: number }, bx: number, bz: number): { x: number; z: number } | null {
  const t = trigOf(e);
  const c = t.c, s = t.s, ax = a.x, az = a.z;
  let best = Infinity, found = false;
  for (const [sx, sz] of CORNERS) {
    const lx = sx * (e.hx + 2.2), lz = sz * (e.hz + 2.2);
    const wx = e.x + lx * c + lz * s, wz = e.z - lx * s + lz * c;
    _w.x = wx; _w.z = wz;
    if (DM.hypot(wx - ax, wz - az) < 1.2 || segHitsEnclosure(e, a, _w, 0.6)) continue;
    const L = DM.hypot(wx - ax, wz - az) + DM.hypot(bx - wx, bz - wz);
    if (L < best) { best = L; _corner.x = wx; _corner.z = wz; found = true; }
  }
  return found ? _corner : null;
}

/** Posição relativa ao portão: t ao longo de fora(0)→dentro(1) e distância lateral à linha (em _gl). */
const _gl = { t: 0, perp: 0 };
function gateLine(e: Enclosure, p: { x: number; z: number }): void {
  const ax = e.gateIn.x - e.gateOut.x, az = e.gateIn.z - e.gateOut.z, L = DM.hypot(ax, az) || 1;
  const dx = p.x - e.gateOut.x, dz = p.z - e.gateOut.z;
  _gl.t = (dx * ax + dz * az) / (L * L); _gl.perp = Math.abs(dx * az - dz * ax) / L;
}

export class BrBot {
  readonly k: Knight;
  readonly duel: DuelBot;
  private readonly rng: Rng;
  goal: BrGoal = 'wander';
  readonly dest = { x: 0, z: 0 };
  private targetId = -1;
  private lootTarget: { kind: 'container' | 'prop' | 'ground'; id: number } | null = null;
  private readonly searched = new Set<string>();
  private readonly unreachable = new Set<string>();
  private tick = 0;
  private nextDecide = 0;
  private readonly lastPos = { x: 0, z: 0 };
  private stuck = 0;
  private detourUntil = 0;
  private detourYaw = 0;
  private side: 1 | -1 = 1;
  private pressed = false;
  private lootStarted = false;
  private waitT = 0;
  /** painel aberto: tempo até a próxima ação (um humano leva um instante por item), ações feitas, sequência */
  private invT = 0;
  private invN = 0;
  private invSeq = 0;
  private lastTake = -1;
  private sprinting = true;
  /** quem me feriu por último (também de longe: flecha, virote, brasa) e até quando isso pesa na decisão */
  private threatId = -1;
  private threatUntil = 0;
  private lastHurt = -1e9;
  readonly aggression: number;
  readonly greed: number;
  /** cavalo livre escolhido para montar (goal 'mount') */
  private horseId = -1;
  /** luta montada: a mesma IA do duelo a cavalo (criada na primeira vez que monta) */
  private rider: RiderBot | null = null;
  private readonly diffName: Difficulty;
  private readonly seed: number;

  constructor(k: Knight, diff: Difficulty, seed: number) {
    this.k = k;
    this.diffName = diff; this.seed = seed;
    this.duel = new DuelBot(k, diff, seed);
    this.rng = new Rng((seed * 2654435761 + k.id * 97) >>> 0);
    this.aggression = this.rng.range(0.3, 1);
    this.greed = this.rng.range(0.6, 1.25);
    this.side = this.rng.chance(0.5) ? 1 : -1;
    this.lastPos.x = k.pos.x; this.lastPos.z = k.pos.z;
    this.nextDecide = k.id % 7;
  }

  /** depuração (HUD F3, testes) */
  get targetKnight() { return this.targetId; }

  think(sim: Sim, out: InputFrame): InputFrame {
    const k = this.k;
    this.tick++;
    out.moveX = 0; out.moveZ = 0; out.buttons = 0; out.slot = -1; out.lockTarget = -1; out.pitch = 0; out.inv = 0; out.invItem = 0;
    if (k.dead || !sim.br) return out;
    const c = k.combat;
    // painel de saque aberto fora do saque (a luta chamou): fecha antes de tudo
    if (sim.br.panel(k) && this.goal !== 'loot') { this.invAct(out, OP_CLOSE); }
    // ferido agora: lembra de quem foi por uns segundos e decide já (um tiro de longe não pode passar batido)
    if (k.hurtT > this.lastHurt) {
      this.lastHurt = k.hurtT;
      if (k.killer >= 0 && k.killer !== k.id) {
        if (this.threatId !== k.killer || sim.time > this.threatUntil) this.nextDecide = Math.min(this.nextDecide, this.tick + 6);
        this.threatId = k.killer; this.threatUntil = sim.time + 7;
      }
    }
    // bandagem ou elixir em curso: espera (se apanhar, a ação é interrompida e a luta assume)
    if (c.act === 'bandage' || c.act === 'drink') { out.yaw = k.yaw; return out; }
    if (this.tick >= this.nextDecide) { this.decide(sim); this.nextDecide = this.tick + 18 + (k.id % 5); }
    if (k.mount >= 0) { this.thinkMounted(sim, out); this.pickWeapon(out); return out; }
    switch (this.goal) {
      case 'fight': {
        const t = sim.knights[this.targetId];
        if (!t || t.dead) { this.nextDecide = 0; break; }
        // muro ou cerca entre os dois: dá a volta em vez de ficar encarando a parede
        const fd = DM.hypot(t.pos.x - k.pos.x, t.pos.z - k.pos.z);
        if (fd > 2.2 && wallBetween(sim, k, t.pos.x, t.pos.z, fd)) {
          this.dest.x = t.pos.x; this.dest.z = t.pos.z;
          this.steer(sim, out, true);
          return out;
        }
        this.duel.think(t, out);
        return out;
      }
      case 'bandage':
        out.yaw = k.yaw;
        if (k.bleed < 0.05 || k.eq.bandages <= 0) { this.nextDecide = 0; break; }
        if (!this.pressed && c.act === 'none') { out.buttons |= BTN.BANDAGE; this.pressed = true; } else this.pressed = false;
        return out;
      case 'drink':
        out.yaw = k.yaw;
        if (!wantsElixir(k) || k.mount >= 0) { this.nextDecide = 0; break; }
        if (!this.pressed && c.act === 'none') { out.buttons |= BTN.DRINK; this.pressed = true; } else this.pressed = false;
        return out;
      case 'loot': this.doLoot(sim, out); break;
      case 'mount': {
        const h = sim.horses[this.horseId];
        if (!h || !h.free) { this.horseId = -1; this.nextDecide = 0; break; }
        this.dest.x = h.pos.x; this.dest.z = h.pos.z;
        const d = DM.hypot(h.pos.x - k.pos.x, h.pos.z - k.pos.z);
        if (d < 1.9 && sim.nearHorse(k) === h) {
          // de frente para o cavalo (E escolhe o que está na mira: baú ao lado não ganha)
          out.yaw = DM.atan2(h.pos.x - k.pos.x, h.pos.z - k.pos.z);
          if (!this.pressed && k.combat.act === 'none') { out.buttons |= BTN.INTERACT; this.pressed = true; } else this.pressed = false;
          return out;
        }
        this.steer(sim, out, d > 8);
        if (this.stuck >= 3) { this.unreachable.add(`horse${this.horseId}`); this.horseId = -1; this.nextDecide = 0; }
        break;
      }
      case 'flee': case 'zone': case 'hunt': case 'wander':
        this.steer(sim, out, this.goal !== 'wander' || DM.hypot(this.dest.x - k.pos.x, this.dest.z - k.pos.z) > 40);
        if (this.goal === 'wander' && DM.hypot(this.dest.x - k.pos.x, this.dest.z - k.pos.z) < 4) this.nextDecide = 0;
        break;
    }
    this.pickWeapon(out);
    return out;
  }

  /** Fora da luta: empunha a melhor arma (montado, a de corpo a corpo: o golpe na passagem não usa arco). */
  private pickWeapon(out: InputFrame) {
    const k = this.k, c = k.combat;
    if (c.act === 'none' && this.tick % 30 === 0) {
      const e = k.eq;
      // arco com flechas abre a luta de longe; senão a melhor arma de corpo a corpo
      // o cajado sem essência é só um bordão: abaixo de qualquer espada (o nível 3 dele é o da magia)
      const melee = (i: number) => {
        const ty = e.swords[i]?.type;
        return ty === 'staff' ? weaponScore(e.swords[i]) - 260 : isRanged(ty) ? -1 : weaponScore(e.swords[i]);
      };
      const bow = k.mount >= 0 ? -1 : rangedPick(e);
      const best = melee(0) >= melee(1) ? 0 : 1;
      const want = bow >= 0 ? bow : e.swords[best] && melee(best) >= 0 ? best : e.dagger ? 2 : -1;
      if (want >= 0 && want !== e.active) out.slot = want;
    }
  }

  // ---------------------------------------------------------------- a cavalo
  /** Quem luta de perto e vai longe monta num cavalo livre que esteja no caminho (perto), sem inimigo por perto. */
  private horseFor(sim: Sim, fd: number): number {
    const k = this.k;
    if (k.mount >= 0 || fd < 25 || rangedPick(k.eq) >= 0 || k.hp < 35 || k.severed[B.HandR]) return -1;
    const dd = DM.hypot(this.dest.x - k.pos.x, this.dest.z - k.pos.z);
    if (dd < 45) return -1;
    let best = -1, bs = 1e9;
    for (const h of sim.horses) {
      if (!h.free || Math.abs(h.pos.y - k.pos.y) > 3) continue;
      const d = DM.hypot(h.pos.x - k.pos.x, h.pos.z - k.pos.z);
      // perto e sem desviar muito do destino
      const detour = d + DM.hypot(this.dest.x - h.pos.x, this.dest.z - h.pos.z) - dd;
      if (d > 20 || detour > 14 || this.unreachable.has(`horse${h.id}`)) continue;
      if (d + detour < bs) { bs = d + detour; best = h.id; }
    }
    return best;
  }

  private thinkMounted(sim: Sim, out: InputFrame) {
    const k = this.k, h = sim.horses[k.mount];
    out.yaw = k.yaw;
    if (!h || k.mountDir !== 0) return;
    const stop = () => {
      // para e desce (só devagar: o E a galope não faz nada)
      out.moveX = 0; out.moveZ = 0; out.yaw = k.yaw;
      if (Math.abs(h.speed) < 2.5 && !this.pressed) { out.buttons |= BTN.INTERACT; this.pressed = true; } else this.pressed = false;
    };
    if (this.goal === 'fight') {
      const t = sim.knights[this.targetId];
      if (!t || t.dead) { this.nextDecide = 0; return; }
      const fd = DM.hypot(t.pos.x - k.pos.x, t.pos.z - k.pos.z);
      // muro ou cerca no meio: contorna como a pé; arco com flechas na mão: desce e atira
      if (fd > 6 && wallBetween(sim, k, t.pos.x, t.pos.z, fd)) { this.dest.x = t.pos.x; this.dest.z = t.pos.z; this.ride(sim, out, h, fd); return; }
      if (!this.rider) {
        const d = DIFFICULTIES[this.diffName];
        this.rider = new RiderBot(k, this.seed * 5 + 3, clamp(1 - d.error, 0.2, 0.95), 1e4, 1e4, d.reaction, d.pace ?? 1, d.error);
      }
      this.rider.think(h, t, out);
      this.avoidMounted(sim, out, h);
      return;
    }
    if (this.goal === 'bandage') { stop(); return; }
    if (this.goal === 'loot') {
      // o saque é a pé: chega devagar e desce perto
      const d = DM.hypot(this.dest.x - k.pos.x, this.dest.z - k.pos.z);
      if (d < 6) { stop(); return; }
      this.ride(sim, out, h, d);
      return;
    }
    this.ride(sim, out, h, DM.hypot(this.dest.x - k.pos.x, this.dest.z - k.pos.z));
  }

  /** Cavalga até dest: trote perto, galope longe (com fôlego do cavalo), devagar chegando para descer. */
  private ride(sim: Sim, out: InputFrame, h: Horse, d: number) {
    this.steer(sim, out, false);
    out.buttons &= ~BTN.SPRINT;
    if (d > 10) out.buttons |= BTN.JOG;
    if (d > 30 && h.stamina > 20) out.buttons |= BTN.SPRINT;
    this.avoidMounted(sim, out, h);
  }

  /** Livre na frente do cavalo até a distância de parar? (o desvio a pé olha só 2 m: a galope o cavalo batia no muro) */
  private horseClear(sim: Sim, h: Horse, yaw: number): boolean {
    const obs = obstaclesFor(sim), reach = 2 + Math.max(0, h.speed) * 0.7;
    const s = DM.sin(yaw), c = DM.cos(yaw);
    for (let d = 1.6; d <= reach; d += 1.6) if (obs.blocked(h.pos.x + s * d, h.pos.z + c * d, h.pos.y, 0.7)) return false;
    return true;
  }

  /** Montado: se o rumo pedido bate num muro/árvore, tira do galope e procura o rumo livre mais perto; rumo quase atrás
   *  vira giro de um lado só (o cavalo entenderia ré e recuava parado no lugar). */
  private avoidMounted(sim: Sim, out: InputFrame, h: Horse) {
    if (out.moveX === 0 && out.moveZ === 0) return;
    const cy = DM.cos(out.yaw), sy = DM.sin(out.yaw);
    const wx = sy * out.moveZ - cy * out.moveX, wz = cy * out.moveZ + sy * out.moveX;
    const want = DM.atan2(wx, wz);
    let a = want;
    if (!this.horseClear(sim, h, want)) {
      out.buttons &= ~BTN.SPRINT;
      let found = false;
      for (const o of PROBE_OFFS) {
        if (this.horseClear(sim, h, want + o * this.side)) { a = want + o * this.side; found = true; break; }
      }
      // cercado: devagar
      if (!found) out.buttons &= ~BTN.JOG;
    }
    const dy = wrapAngle(a - h.yaw);
    if (Math.abs(dy) > 1.2) { a = h.yaw + Math.sign(dy) * 1.2; out.buttons &= ~BTN.SPRINT; }
    if (a === want) return;
    // decomposto no referencial do olhar (o golpe continua mirando o alvo)
    const fx = DM.sin(a), fz = DM.cos(a);
    out.moveZ = fx * sy + fz * cy; out.moveX = -fx * cy + fz * sy;
  }

  // ---------------------------------------------------------------- decisão
  private decide(sim: Sim) {
    const k = this.k, br = sim.br!, z = br.zone;
    const prevGoal = this.goal;
    // inimigos
    let foe: Knight | null = null, fd = 1e9;
    for (const o of sim.knights) {
      if (o === k || o.dead) continue;
      const d = k.distanceTo(o);
      if (d < fd) { fd = d; foe = o; }
    }
    const inside = z.inside(k.pos.x, k.pos.z);
    const insideNext = z.inside(k.pos.x, k.pos.z, z.next);
    const hpF = k.hp / 100;
    const gear = k.eq.armorLevel();
    const tier = Math.max(k.eq.swords[0] ? WEAPONS[k.eq.swords[0].type].tier : 0, k.eq.swords[1] ? WEAPONS[k.eq.swords[1].type].tier : 0);
    // quem me feriu agora há pouco
    const attacker = sim.time - k.hurtT < 2.5 && k.killer >= 0 ? sim.knights[k.killer] : null;
    // quem anda me ferindo (de perto ou de longe) e ainda está por perto
    const threatK = this.threatId >= 0 && sim.time < this.threatUntil ? sim.knights[this.threatId] : null;
    const threat = threatK && !threatK.dead && threatK !== k && k.distanceTo(threatK) < 45 ? threatK : null;
    const td = threat ? k.distanceTo(threat) : 1e9;
    const set0 = (g: BrGoal) => { if (g !== prevGoal) { this.stuck = 0; this.detourUntil = 0; this.lootStarted = false; this.pressed = false; } this.goal = g; };
    // viagem longa a pé com um cavalo livre ali perto: vai até ele e monta (o destino volta a valer depois)
    const set = (g: BrGoal) => {
      if (g === 'zone' || g === 'hunt' || g === 'wander' || g === 'loot') {
        if (prevGoal === 'mount' && this.horseId >= 0 && sim.horses[this.horseId]?.free) { set0('mount'); return; }
        const hid = this.horseFor(sim, fd);
        if (hid >= 0) { this.horseId = hid; set0('mount'); return; }
      }
      set0(g);
    };

    // fugir: pouca vida e inimigo mais inteiro perto (ou quem me alveja de longe)
    const danger = foe && fd < 16 ? foe : threat;
    const dd = danger === foe ? fd : td;
    // no mano a mano final, ou com o fogo quase fechado, não há para onde correr: luta
    const cornered = br.aliveCount <= 2 || z.next.r < 20;
    if (danger && !cornered && hpF < 0.3 && dd < (danger === foe ? 16 : 45) && dd > 2.2 && danger.hp > k.hp * 1.25 && !executable(danger)) {
      const dx = k.pos.x - danger.pos.x, dz = k.pos.z - danger.pos.z, d = DM.hypot(dx, dz) || 1;
      // longe do inimigo, mas puxando para dentro do fogo
      const cx = z.cur.x - k.pos.x, cz = z.cur.z - k.pos.z, cd = DM.hypot(cx, cz) || 1;
      const pull = inside < 25 ? 1.2 : 0.3;
      this.dest.x = k.pos.x + (dx / d + (cx / cd) * pull) * 25; this.dest.z = k.pos.z + (dz / d + (cz / cd) * pull) * 25;
      set('flee'); return;
    }
    // lutar: inimigo colado, alguém me atacando, ou alvo executável perto
    // arqueiro com flechas luta de longe (com linha livre)
    const ranged = rangedPick(k.eq) >= 0;
    // agressividade pelo relógio da partida: nos primeiros minutos o bot saqueia e anda (não sai atrás de ninguém e só
    // briga por provocação ou quase encostado, salvo os mais briguentos); o apetite de caça cresce quando a zona começa
    // a fechar e no fim não há limite de alcance (docs/DECISOES.md, "Ritmo do BR")
    const heat = clamp((z.progress - HUNT_FROM) / HUNT_RAMP, 0, 1);
    const eager = heat > 0.75 || this.aggression > EAGER_AGGR;
    const fightR = !eager ? 3.2 : k.mount >= 0 ? 28 : ranged && foe && fd < 22 && !wallBetween(sim, k, foe.pos.x, foe.pos.z, fd) ? 22 : 5.5;
    if (foe && (fd < fightR || (foe && executable(foe) && fd < 9)) && !(inside < -4 && fd > 2.5)) { this.targetId = foe.id; set('fight'); return; }
    if (attacker && !attacker.dead && k.distanceTo(attacker) < 9) { this.targetId = attacker.id; set('fight'); return; }
    if (threat && td < 9) { this.targetId = threat.id; set('fight'); return; }
    // enfaixar longe de todos (e não debaixo de flechas)
    if (k.bleed > 0.6 && k.eq.bandages > 0 && fd > 13 && !threat) { set('bandage'); return; }
    // elixir: sem fôlego ou ferido, longe de todos (bebe parado)
    if (k.mount < 0 && wantsElixir(k) && (k.stamina < 45 || hpF < 0.65) && fd > 13 && !threat) { set('drink'); return; }
    // fogo: fora do anel ou do próximo quando ele está para fechar
    const travel = Math.max(0, -insideNext) / 2.6;
    if (inside < 6 || (insideNext < 0 && (z.phase === 'shrink' || z.remaining < travel * 1.6 + 12))) {
      const tgt = inside < 6 ? z.cur : z.next;
      const dx = tgt.x - k.pos.x, dz = tgt.z - k.pos.z, d = DM.hypot(dx, dz) || 1;
      const go = Math.max(0, d - tgt.r * 0.55);
      this.dest.x = k.pos.x + (dx / d) * go; this.dest.z = k.pos.z + (dz / d) * go;
      set('zone'); return;
    }
    // alvejado de longe: o arqueiro responde ao tiro; quem luta de perto vai para cima dele
    if (threat && z.inside(threat.pos.x, threat.pos.z) > 0) {
      this.targetId = threat.id;
      if (ranged && td < 22 && !wallBetween(sim, k, threat.pos.x, threat.pos.z, td)) { set('fight'); return; }
      this.dest.x = threat.pos.x; this.dest.z = threat.pos.z;
      set('hunt'); return;
    }
    // caçar: bem armado e inteiro, ou no fim (poucos vivos, fogo fechando); prefere quem já está brigando
    const late = br.aliveCount <= 3 || z.stage >= 4;
    if (foe && ((heat > 0 && hpF > 0.55 && (tier >= 2 || gear >= 1.6)) || (late && hpF > 0.3) || (br.aliveCount <= 2))) {
      let best: Knight | null = null, bs = -1e9;
      for (const o of sim.knights) {
        if (o === k || o.dead) continue;
        const d = k.distanceTo(o);
        if (d > (late ? 400 : (35 + 45 * this.aggression) * heat)) continue;
        let busy = false;
        for (const p of sim.knights) if (p !== o && p !== k && !p.dead && o.distanceTo(p) < 4) busy = true;
        const s = -d + (busy ? 25 : 0) + (o.hp < 50 ? 10 : 0) - o.eq.armorLevel() * 4;
        if (s > bs) { bs = s; best = o; }
      }
      if (best && z.inside(best.pos.x, best.pos.z) > 0) {
        this.targetId = best.id;
        this.dest.x = best.pos.x; this.dest.z = best.pos.z;
        if (k.distanceTo(best) < 7) { set('fight'); return; }
        set('hunt'); return;
      }
    }
    // saqueando de painel aberto: termina este antes de escolher outro
    if (prevGoal === 'loot' && this.lootTarget && br.panel(k)) { set('loot'); return; }
    // saquear: o melhor recipiente/cadáver/arma pelo valor e distância
    const pick = this.bestLoot(sim, gear, tier);
    if (pick) {
      if (!this.lootTarget || this.lootTarget.kind !== pick.kind || this.lootTarget.id !== pick.id) { this.lootStarted = false; this.pressed = false; this.waitT = 0; }
      this.lootTarget = { kind: pick.kind, id: pick.id };
      this.dest.x = pick.x; this.dest.z = pick.z;
      set('loot'); return;
    }
    // vagar: um ponto dentro do próximo anel
    if (prevGoal !== 'wander' || DM.hypot(this.dest.x - k.pos.x, this.dest.z - k.pos.z) < 4) {
      const a = this.rng.range(0, Math.PI * 2), r = Math.sqrt(this.rng.next()) * z.next.r * 0.5;
      this.dest.x = z.next.x + DM.cos(a) * r; this.dest.z = z.next.z + DM.sin(a) * r;
    }
    set('wander');
  }

  private bestLoot(sim: Sim, gear: number, tier: number): { kind: 'container' | 'prop' | 'ground'; id: number; x: number; z: number } | null {
    const k = this.k, br = sim.br!;
    const need = clamp((4 - gear) / 4 * 0.7 + (tier < 2 ? 0.45 : tier < 3 ? 0.15 : 0) + (k.eq.bandages < 2 ? 0.2 : 0), 0, 1.4) * this.greed;
    // o melhor até agora fica em _lb (sem objeto por candidato nem fechamento por chamada)
    _lb.u = 6; _lb.found = false;
    for (const c of br.containers) {
      let v: number;
      if (c.knight >= 0) {
        _items.length = 0;
        v = lootValue(k, br.contentsInto(c, _items));
        _items.length = 0;
        if (v > 0) this.searched.delete(lootKey('container', c.id));
      } else if (c.opened) v = lootValue(k, c.items);
      else v = (LOOT.kinds[c.kind]?.value ?? 1) * 55 * need;
      if (v <= 0) continue;
      this.considerLoot(sim, 'container', c.id, c.knight >= 0 ? c.pos : c.reach, v);
    }
    for (const p of sim.props) {
      if (p.kind !== 'weapon' || !p.item) continue;
      _one[0] = p.item;
      const v = lootValue(k, _one);
      if (v > 0) this.considerLoot(sim, 'prop', p.id, p.pos, v);
    }
    for (const g of br.ground) {
      _one[0] = g.item;
      const v = lootValue(k, _one);
      if (v > 0) this.considerLoot(sim, 'ground', g.uid, g.pos, v);
    }
    return _lb.found ? { kind: _lb.kind, id: _lb.id, x: _lb.x, z: _lb.z } : null;
  }

  /** Candidato do bestLoot no ponto at (x,z) com valor value: fica em _lb se for o melhor. */
  private considerLoot(sim: Sim, kind: 'container' | 'prop' | 'ground', id: number, at: { x: number; z: number }, value: number) {
    const k = this.k, z = sim.br!.zone;
    const key = lootKey(kind, id);
    if (this.unreachable.has(key) || this.searched.has(key)) return;
    const x = at.x, zz = at.z;
    // dá tempo de saquear e voltar para dentro do próximo anel?
    const inNext = z.inside(x, zz, z.next);
    if (inNext < 4 && (z.phase !== 'wait' || -inNext > z.remaining * 1.3)) return;
    const d = DM.hypot(x - k.pos.x, zz - k.pos.z);
    if (d > 260) return;
    let u = value * DM.exp(-d / 85);
    // cedo na partida evita o recipiente que outro já está mais perto de alcançar (cada um saqueia o seu lado do vale;
    // era onde os primeiros duelos aconteciam, dois bots no mesmo acampamento)
    if (kind === 'container' && z.progress < HUNT_FROM + HUNT_RAMP) {
      for (const o of sim.knights) {
        if (o === k || o.dead) continue;
        const od = DM.hypot(x - o.pos.x, zz - o.pos.z);
        if (od < 30 && od < d) { u *= 0.15; break; }
      }
    }
    if (u > _lb.u) { _lb.u = u; _lb.found = true; _lb.kind = kind; _lb.id = id; _lb.x = x; _lb.z = zz; }
  }

  // ---------------------------------------------------------------- saque
  /** Ação de inventário neste passo (vale um passo; a sim só conta quando muda). */
  private invAct(out: InputFrame, op: number, src = 0, dst = 0, uid = 0) {
    out.inv = packInv(op, src, dst, this.invSeq++);
    out.invItem = uid;
  }

  private lootDone(key: string) { this.searched.add(key); this.lootStarted = false; this.lootTarget = null; this.nextDecide = 0; this.waitT = 0; }

  private doLoot(sim: Sim, out: InputFrame) {
    const k = this.k, t = this.lootTarget, br = sim.br!;
    if (!t) { this.nextDecide = 0; return; }
    let key = lootKey(t.kind, t.id);
    const pan = br.panel(k);
    // E abriu outro recipiente (o mais perto): saqueia esse
    if (pan && pan.container >= 0 && (t.kind !== 'container' || pan.container !== t.id) && !this.lootStarted) { t.kind = 'container'; t.id = pan.container; key = lootKey('container', t.id); }
    if (t.kind === 'container' && pan && pan.container === t.id) {
      // painel aberto no alvo: uma peça por vez, com a pausa de quem arrasta; nada mais que preste, fecha
      this.lootStarted = true;
      out.yaw = k.yaw;
      this.invT -= DT;
      if (this.invT > 0) return;
      const c = br.containers[t.id];
      const want = planTake(k, br.contents(c)).items[0];
      if (!want || this.invN >= 14 || want.uid === this.lastTake) { this.invAct(out, OP_CLOSE); this.lootDone(key); return; }
      this.invAct(out, OP_MOVE, L_CONT, L_AUTO, want.uid);
      this.lastTake = want.uid;
      this.invN++;
      this.invT = this.rng.range(0.35, 0.6);
      return;
    }
    // pegou do chão (o item sumiu) ou o painel fechou: terminou
    if (this.lootStarted) { if (pan) this.invAct(out, OP_CLOSE); this.lootDone(key); return; }
    let px: number, pz: number;
    if (t.kind === 'prop') {
      let p: (typeof sim.props)[number] | undefined;
      for (const q of sim.props) if (q.id === t.id) { p = q; break; }
      if (!p) { this.lootTarget = null; this.nextDecide = 0; return; }
      px = p.pos.x; pz = p.pos.z; this.dest.x = px; this.dest.z = pz;
    } else if (t.kind === 'ground') {
      let g: (typeof br.ground)[number] | undefined;
      for (const q of br.ground) if (q.uid === t.id) { g = q; break; }
      if (!g) { this.lootTarget = null; this.nextDecide = 0; return; }
      px = g.pos.x; pz = g.pos.z; this.dest.x = px; this.dest.z = pz;
    } else {
      const c = br.containers[t.id];
      px = c.pos.x; pz = c.pos.z;
      if (c.knight >= 0) { this.dest.x = px; this.dest.z = pz; }
    }
    const dReach = DM.hypot(this.dest.x - k.pos.x, this.dest.z - k.pos.z);
    const dObj = DM.hypot(px - k.pos.x, pz - k.pos.z);
    if (dReach < 0.7 || dObj < (t.kind === 'container' ? 1.5 : 1.2)) {
      out.yaw = DM.atan2(px - k.pos.x, pz - k.pos.z);
      this.waitT += DT;
      if (!this.pressed && k.combat.act === 'none') {
        out.buttons |= BTN.INTERACT; this.pressed = true;
        this.invT = this.rng.range(0.3, 0.55); this.invN = 0; this.lastTake = -1;
      } else this.pressed = false;
      // item do chão: E pega na hora
      if (t.kind !== 'container' && this.waitT > 0.1 && (t.kind === 'prop' ? !sim.props.some((q) => q.id === t.id) : !br.ground.some((q) => q.uid === t.id))) { this.lootDone(key); return; }
      // apertou e nada abriu (longe demais, nada a pegar): desiste deste
      if (this.waitT > 0.6) this.lootDone(key);
      return;
    }
    this.waitT = 0;
    this.steer(sim, out, dReach > 14);
    if (this.stuck >= 4) { this.unreachable.add(key); this.lootTarget = null; this.nextDecide = 0; }
  }

  // ---------------------------------------------------------------- andar
  private steer(sim: Sim, out: InputFrame, sprint: boolean) {
    const k = this.k;
    let tx = this.dest.x, tz = this.dest.z;
    // cercados (pátio do castelo, igreja): entra e sai pelo portão
    // (até sair deste laço, tx/tz são o destino: quem muda tx/tz sai com break)
    const encs = sim.world.enclosures;
    if (encs) for (const e of encs) {
      const dIn = inEnclosure(e, this.dest, 0), meIn = inEnclosure(e, k.pos, -0.5);
      if (dIn === meIn) {
        // os dois do lado de fora com o cercado no meio: contorna por um canto (senão a sonda acha o portão e entra)
        if (!dIn && segHitsEnclosure(e, k.pos, this.dest, 0.6)) {
          const c = aroundCorner(e, k.pos, tx, tz);
          if (c) { tx = c.x; tz = c.z; break; }
        }
        continue;
      }
      // no corredor do portão (linha fora→dentro) segue reto; fora dele vai primeiro à boca do lado em que está
      gateLine(e, k.pos);
      const t = _gl.t, perp = _gl.perp;
      const inLane = perp < 1 && t > -0.3 && t < 1.3;
      const g = dIn ? (inLane ? e.gateIn : e.gateOut) : (inLane ? e.gateOut : e.gateIn);
      tx = g.x; tz = g.z;
      break;
    }
    const want = DM.atan2(tx - k.pos.x, tz - k.pos.z);
    let yaw = want;
    if (this.tick < this.detourUntil) yaw = this.detourYaw;
    else {
      // sondas à frente: primeiro rumo livre perto do desejado (prefere um lado)
      const obs = obstaclesFor(sim);
      for (const o of PROBE_OFFS) {
        const a = want + o * this.side;
        DM.sincos(a, _sc);
        const s = _sc.s, c = _sc.c;
        _q.x = k.pos.x + s * 0.9; _q.z = k.pos.z + c * 0.9; _q.y = k.pos.y;
        if (obs.blockedAt(_q, 0.45)) continue;
        _q.x = k.pos.x + s * 1.9; _q.z = k.pos.z + c * 1.9; _q.y = k.pos.y;
        if (!obs.blockedAt(_q, 0.45)) { yaw = a; break; }
      }
    }
    out.yaw = wrapAngle(yaw);
    out.moveZ = 1;
    // corre em rajadas: até o vigor cair, anda até recuperar
    if (this.sprinting && k.stamina < 22) this.sprinting = false;
    else if (!this.sprinting && k.stamina > 68) this.sprinting = true;
    if (sprint && this.sprinting) out.buttons |= BTN.SPRINT;
    // preso: anda de lado um pouco, troca o lado preferido
    if (this.tick % 45 === 0) {
      const moved = DM.hypot(k.pos.x - this.lastPos.x, k.pos.z - this.lastPos.z);
      this.lastPos.x = k.pos.x; this.lastPos.z = k.pos.z;
      // preso contra um obstáculo baixo no caminho (mureta, cerca, carroça) e com fôlego: escala por cima
      if (moved < 0.7 && k.state === 'stand' && k.climbHint > 0 && k.stamina > 45 && DM.hypot(tx - k.pos.x, tz - k.pos.z) > 3) {
        out.buttons |= BTN.ROLL;
        out.moveX = 0;
      } else if (moved < 0.7 && k.state === 'stand') {
        this.stuck++;
        // mantém o lado por duas tentativas (contorna o obstáculo em vez de oscilar) e insiste mais a cada falha
        if (this.stuck % 2 === 1) this.side = this.side === 1 ? -1 : 1;
        this.detourYaw = want + this.side * this.rng.range(1.2, 1.9);
        this.detourUntil = this.tick + 40 + this.rng.int(40) + Math.min(this.stuck, 5) * 20;
      } else if (moved > 2) this.stuck = Math.max(0, this.stuck - 1);
    }
  }
}

/** Tem elixir e ele serviria agora (vigor acabou, fôlego ou vida abaixo do que a sim aceita). */
function wantsElixir(k: Knight): boolean {
  return k.eq.elixirs > 0 && k.vigor <= 0 && (k.stamina < ELIXIR.minStamina || k.hp < ELIXIR.minHp);
}
