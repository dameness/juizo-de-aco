// Regras do battle royale na sim: muralha de fogo, saque, cadáveres, colocação, abates e fim da partida.
// Determinístico pela seed; render/UI só leem (zone, containers, placements, kills, winner).
import { DT } from '../constants.ts';
import { ARROW, BOLT, LOOT, PIECES, SLOTS } from '../data.ts';
import { v3, vCopy, type V3 } from '../math.ts';
import { BTN, STANCE_SHIFT, type InputFrame } from '../input.ts';
import { Rng } from '../rng.ts';
import { B, type Region } from '../skeleton.ts';
import { ammoUsable, type ArmorItem, type Item, type ShieldItem, type WeaponItem } from '../knight/equipment.ts';
import type { Knight } from '../knight/knight.ts';
import type { Prop, Sim } from '../sim.ts';
import { Zone } from './zone.ts';
import { autoDest, corpseItems, corpseItemsInto, freeBag, itemName, makeContainers, planTake, type Container } from './loot.ts';
import { ARMOR_LOC, INV_REACH, L_ARMOR, L_ARROWS, L_AUTO, L_BAG, L_BANDAGE, L_BOLTS, L_CONT, L_DAGGER, L_ELIXIR, L_GROUND, L_SHIELD, L_SWORD0, OP_CLOSE, OP_MOVE, OP_OPEN,
  R_ARROWS_FULL, R_BAG_FULL, R_BANDAGES_FULL, R_BOLTS_FULL, R_BUSY, R_ELIXIRS_FULL, R_FAR, R_FIT, R_GONE, R_NO_BOW, R_NO_XBOW, isArmorLoc, isBagLoc, isOwnLoc, isSwordLoc, unpackInv } from './inv.ts';
import { DM } from '../dmath.ts';
import { reachClear } from '../combat/grapple.ts';

export interface Placement {
  /** 1 = vencedor */
  place: number;
  killer: number;
  cause: string;
  region: Region | 'bleed' | 'fire' | 'none';
  time: number;
}

export interface BrOpts {
  /** multiplica os tempos da zona (testes) */
  zoneScale?: number;
}

/** Altura do peito acima dos pés: de onde se vê o que vai saquear. */
const LOS_Y = 1.3;

type LootTarget = { kind: 'container'; id: number } | { kind: 'prop'; id: number } | { kind: 'ground'; id: number };

/** O que o cavaleiro pode fazer com E agora (HUD). */
export interface InteractHint { kind: 'container' | 'corpse' | 'prop' | 'ground'; id: number; label: string; useful: boolean }

/** Painel de saque aberto: baú/cadáver (-1 = só as proximidades) e quando abriu. */
export interface Panel { container: number; t: number }
/** Item largado no chão que não é arma (arma solta é objeto físico em sim.props): peça de armadura, aljava, bandagem, elixir. */
export interface GroundItem { uid: number; item: Item; pos: V3; yaw: number; born: number }
/** Item solto ao alcance (Proximidades): arma física (prop = id do objeto) ou item largado (prop = -1). */
export interface GroundRef { uid: number; item: Item; d: number; prop: number }

/** Com o painel aberto o cavaleiro anda a esta fração do passo. */
const PANEL_WALK = 0.5;
/** Gesto de revistar/pegar (só pose; não segura nada). */
const RUMMAGE = 0.5;
/** Itens largados no chão (não armas): os mais velhos somem além disto. */
const MAX_GROUND = 48;
/** Uids da partida começam aqui (longe do contador global, que só serve ao render). */
const UID_BASE = 1 << 24;
/** Onde largar no chão: (frente, lado) em m, do primeiro lugar livre em diante. */
const SPOTS: [number, number][] = [[0.6, 0], [0.6, 0.35], [0.6, -0.35], [0.9, 0.15], [0.9, -0.2], [0.35, 0.45], [0.35, -0.45], [1.1, 0.4], [1.1, -0.4], [0.3, 0]];
/** Verbo do prompt por tipo de recipiente. */
const OPEN_VERB: Record<string, string> = { barrel: 'Revistar', house: 'Abrir', cart: 'Revistar', camp: 'Revistar', chest: 'Abrir', rack: 'Ver', keep: 'Abrir' };

export class BattleRoyale {
  readonly sim: Sim;
  readonly zone: Zone;
  readonly containers: Container[];
  readonly kills: number[] = [];
  readonly placements: (Placement | null)[] = [];
  /** regiões que cada um acertou (dano por região, tela de resultado) */
  readonly regionsHit: Record<string, number>[] = [];
  winner = -1;
  over = false;
  endTime = 0;
  /** Itens largados no chão (armas soltas ficam em sim.props) e a versão (render). */
  readonly ground: GroundItem[] = [];
  groundVersion = 0;
  private readonly panels: (Panel | null)[] = [];
  private readonly lastInv: number[] = [];
  private readonly rawPrev: number[] = [];
  private readonly swallow: number[] = [];
  private readonly masked: InputFrame[] = [];
  private nextUid = UID_BASE;
  private readonly burnVoice: number[] = [];
  private readonly rng: Rng;
  private started = false;

  constructor(sim: Sim, opts: BrOpts = {}) {
    this.sim = sim;
    this.rng = new Rng((sim.cfg.seed * 7919 + 17) >>> 0);
    const w = sim.world;
    this.zone = new Zone(w.zoneEnd ?? { x: 0, z: 0 }, this.rng.fork(1), opts.zoneScale ?? 1);
    this.containers = makeContainers(w.loot ?? [], this.rng.fork(2));
    sim.weather.driven = true;
    sim.weather.setProgress(0);
  }

  /** Prepara os cavaleiros (gibão, adaga, bandagem) — chamado depois de adicionar todos. */
  setup() {
    // uids da partida (iguais no servidor e nos clientes; o contador global depende do que o processo já criou)
    const re = (it: Item | null) => { if (it) it.uid = this.newUid(); };
    for (const c of this.containers) c.items.forEach(re);
    for (const k of this.sim.knights) {
      const e = k.eq;
      for (const s of SLOTS) re(e.armor[s]);
      e.swords.forEach(re); re(e.dagger); e.bag.forEach(re);
    }
    for (const k of this.sim.knights) {
      k.eq.bandages = LOOT.start.bandages;
      this.kills[k.id] = 0;
      this.placements[k.id] = null;
      this.regionsHit[k.id] = {};
      this.burnVoice[k.id] = 0;
    }
  }

  get aliveCount(): number { let n = 0; for (const k of this.sim.knights) if (!k.dead) n++; return n; }

  step() {
    const sim = this.sim;
    if (!this.started) {
      this.started = true;
      sim.emit({ type: 'zone', stage: 0, radius: this.zone.cur.r, nextRadius: this.zone.next.r, time: this.zone.remaining });
      sim.emit({ type: 'announce', text: `${sim.knights.length} cavaleiros no vale` });
    }
    this.zone.step(DT, (e) => sim.emit(e));
    sim.weather.setProgress(this.zone.progress);
    // fogo: fora do anel queima (a armadura não protege). Acabada a partida ele não fere mais: o vencedor
    // não morre queimado na comemoração quando o anel já fechou de vez.
    const dps = this.zone.dps;
    for (const k of sim.knights) {
      if (k.dead) { k.burning = Math.max(0, k.burning - DT); continue; }
      const d = this.zone.inside(k.pos.x, k.pos.z);
      if (d < 0 && !this.over) {
        k.burning += DT;
        const burn = dps * DT * (1 + Math.min(1, -d / 40));
        k.burned += Math.min(burn, Math.max(0, k.hp));
        k.hp -= burn;
        this.burnVoice[k.id] -= DT;
        if (this.burnVoice[k.id] <= 0) {
          this.burnVoice[k.id] = this.rng.range(1.4, 2.6);
          sim.emit({ type: 'voice', knight: k.id, cat: 'burn', intensity: Math.min(1, 0.5 + k.burning / 10) });
        }
        if (k.hp <= 0) {
          // quem feriu por último leva o abate se foi há pouco (empurrou para o fogo)
          const credit = sim.time - k.hurtT < 20 ? k.killer : -1;
          k.die(credit, 'fire', 'fire', 'burn');
        }
      } else k.burning = Math.max(0, k.burning - DT * 2);
    }
    // eventos do passo: abates, colocação, cadáveres, regiões acertadas
    let deaths = 0;
    for (const e of sim.events) {
      if (e.type === 'hit' && e.damage > 1 && this.regionsHit[e.attacker]) {
        const r = this.regionsHit[e.attacker];
        r[e.region] = (r[e.region] ?? 0) + e.damage;
      } else if (e.type === 'death' && !this.placements[e.knight]) {
        deaths++;
        const alive = this.aliveCount;
        this.placements[e.knight] = { place: alive + deaths, killer: e.killer, cause: e.cause, region: e.region, time: sim.time };
        if (e.killer >= 0 && e.killer !== e.knight) this.kills[e.killer]++;
        const dk = sim.knights[e.knight];
        // o corpo vira um baú: a armadura e as armas continuam nele (visíveis) até alguém tirar; bandagens e munição
        // viram itens do recipiente
        const items: Item[] = [];
        const de = dk.eq;
        for (let i = 0; i < de.bandages; i++) items.push({ kind: 'bandage', uid: this.newUid() });
        for (let i = 0; i < de.elixirs; i++) items.push({ kind: 'elixir', uid: this.newUid() });
        if (de.arrows > 0) items.push({ kind: 'arrows', uid: this.newUid(), n: de.arrows });
        if (de.bolts > 0) items.push({ kind: 'bolts', uid: this.newUid(), n: de.bolts });
        de.bandages = 0; de.elixirs = 0; de.arrows = 0; de.bolts = 0;
        this.containers.push({ id: this.containers.length, kind: 'corpse', pos: vCopy(v3(), dk.body.pos[B.Pelvis]), yaw: dk.yaw, reach: { x: dk.pos.x, z: dk.pos.z }, items, opened: false, knight: dk.id, version: 0 });
        this.panels[e.knight] = null;
      }
    }
    for (const c of this.containers) {
      if (c.knight < 0) continue;
      const dk = sim.knights[c.knight];
      if (!dk.frozen) vCopy(c.pos, dk.body.pos[B.Pelvis]);
    }
    // fim: um de pé (ou todos mortos no mesmo passo: o que tinha mais vida)
    if (!this.over && sim.knights.length > 1) {
      const alive = sim.knights.filter((k) => !k.dead);
      if (alive.length <= 1) {
        let w = alive[0];
        if (!w) {
          // os que caíram juntos no último passo dividem as primeiras colocações por quem tinha mais vida
          // (antes o vencedor herdava o 1º e o 1º de antes também ficava: dois primeiros, nenhum segundo)
          const last = sim.knights.filter((k) => this.placements[k.id]?.time === sim.time).sort((a, b) => b.hp - a.hp || a.id - b.id);
          w = last[0];
          last.forEach((k, i) => { this.placements[k.id]!.place = i + 1; });
        }
        this.over = true;
        this.endTime = sim.time;
        this.winner = w ? w.id : -1;
        if (w) {
          this.placements[w.id] = { place: 1, killer: -1, cause: '', region: 'none', time: sim.time };
          sim.emit({ type: 'announce', text: `${w.name} é o último de pé` });
        }
      }
    }
  }

  // ---------------------------------------------------------------- saque (inventário estilo PUBG)
  /** Tudo o que o recipiente tem: o cadáver ainda veste a armadura e segura as armas até alguém tirar. */
  contents(c: Container): Item[] {
    return c.knight >= 0 ? [...corpseItems(this.sim.knights[c.knight]), ...c.items] : c.items;
  }
  /** contents acrescentando em out (a mesma lista, na mesma ordem, sem criar outra) */
  contentsInto(c: Container, out: Item[]): Item[] {
    if (c.knight < 0) { for (const it of c.items) out.push(it); return out; }
    corpseItemsInto(this.sim.knights[c.knight], out);
    for (const it of c.items) out.push(it);
    return out;
  }

  /** Painel aberto do cavaleiro (null = fechado). */
  panel(k: Knight): Panel | null { return this.panels[k.id] ?? null; }

  /** Uid novo, da partida (o contador global do equipamento difere entre servidor e cliente). */
  newUid(): number { return this.nextUid++; }

  /** Altura do tampo de cada recipiente (raio de cima para baixo no centro dele; cadáver: -1, usa a pelve). */
  private readonly tops: number[] = [];
  private topOf(c: Container): number {
    if (c.knight >= 0) return c.pos.y + 0.3;
    let t = this.tops[c.id];
    if (t === undefined) {
      t = this.sim.phys.groundHeight(c.pos.x, c.pos.z, c.pos.y + 3, c.pos.y);
      this.tops[c.id] = t;
    }
    return t + 0.2;
  }

  /** Distância até onde se alcança o recipiente (o centro dele ou o ponto de onde se revista). */
  private reachDist(k: Knight, c: Container): number {
    const d = DM.hypot(c.pos.x - k.pos.x, c.pos.z - k.pos.z);
    const dr = DM.hypot(c.reach.x - k.pos.x, c.reach.z - k.pos.z);
    return Math.min(d, dr + 0.6);
  }

  /** O que está ao alcance de E (o mais perto) e à vista do peito: nada de saquear através de parede ou cerca. */
  private findTarget(k: Knight, onlyContainers = false): { t: LootTarget; d: number; cost: number } | null {
    // o que está na frente (para onde o cavaleiro olha, que é o centro da tela) vence o que só está mais perto
    let best: { t: LootTarget; d: number; cost: number } | null = null;
    const consider = (t: LootTarget, d: number, x: number, z: number) => {
      const cost = d + aimCost(k, x, z);
      if (!best || cost < best.cost) best = { t, d, cost };
    };
    for (const c of this.containers) {
      const dy = Math.abs(c.pos.y - k.pos.y);
      if (dy > 1.8) continue;
      const dd = this.reachDist(k, c);
      if (dd > (c.knight >= 0 ? 2.0 : 1.9)) continue;
      if (c.knight >= 0 && !this.sim.knights[c.knight].dead) continue;
      if (best && dd + aimCost(k, c.pos.x, c.pos.z) >= (best as { cost: number }).cost) continue;
      if (!reachClear(k, c.pos.x, this.topOf(c), c.pos.z, LOS_Y)) continue;
      consider({ kind: 'container', id: c.id }, dd, c.pos.x, c.pos.z);
    }
    if (onlyContainers) return best;
    for (const p of this.sim.props) {
      if (p.kind !== 'weapon' || !p.item) continue;
      const d = DM.hypot(p.pos.x - k.pos.x, p.pos.z - k.pos.z);
      if (d > 1.6 || Math.abs(p.pos.y - k.pos.y) > 1.6) continue;
      if (best && d + aimCost(k, p.pos.x, p.pos.z) >= (best as { cost: number }).cost) continue;
      if (!reachClear(k, p.pos.x, p.pos.y + 0.3, p.pos.z, LOS_Y)) continue;
      consider({ kind: 'prop', id: p.id }, d, p.pos.x, p.pos.z);
    }
    for (const g of this.ground) {
      const d = DM.hypot(g.pos.x - k.pos.x, g.pos.z - k.pos.z);
      if (d > 1.6 || Math.abs(g.pos.y - k.pos.y) > 1.6) continue;
      if (best && d + aimCost(k, g.pos.x, g.pos.z) >= (best as { cost: number }).cost) continue;
      if (!reachClear(k, g.pos.x, g.pos.y + 0.25, g.pos.z, LOS_Y)) continue;
      consider({ kind: 'ground', id: g.uid }, d, g.pos.x, g.pos.z);
    }
    return best;
  }

  /** Custo do melhor alvo de E (baú, cadáver ou item) para comparar com o cavalo: distância + quanto fora da mira. */
  interactCost(k: Knight): number | null {
    if (k.dead || this.panels[k.id]) return null;
    return this.findTarget(k)?.cost ?? null;
  }

  private propOf(id: number): Prop | undefined { return this.sim.props.find((p) => p.id === id); }

  /** Itens soltos no chão ao alcance da mão e à vista (armas físicas e as outras coisas largadas): "Proximidades". */
  nearGround(k: Knight, reach = INV_REACH): GroundRef[] {
    const out: GroundRef[] = [];
    for (const p of this.sim.props) {
      if (p.kind !== 'weapon' || !p.item) continue;
      const d = DM.hypot(p.pos.x - k.pos.x, p.pos.z - k.pos.z);
      if (d > reach || Math.abs(p.pos.y - k.pos.y) > 1.8) continue;
      if (!reachClear(k, p.pos.x, p.pos.y + 0.3, p.pos.z, LOS_Y)) continue;
      out.push({ uid: p.item.uid, item: p.item, d, prop: p.id });
    }
    for (const g of this.ground) {
      const d = DM.hypot(g.pos.x - k.pos.x, g.pos.z - k.pos.z);
      if (d > reach || Math.abs(g.pos.y - k.pos.y) > 1.8) continue;
      if (!reachClear(k, g.pos.x, g.pos.y + 0.25, g.pos.z, LOS_Y)) continue;
      out.push({ uid: g.uid, item: g.item, d, prop: -1 });
    }
    out.sort((a, b) => a.d - b.d || a.uid - b.uid);
    return out;
  }

  /** O que E faria agora (HUD). */
  hint(k: Knight): InteractHint | null {
    if (k.dead || this.panels[k.id]) return null;
    const f = this.findTarget(k);
    if (!f) return null;
    if (f.t.kind === 'container') {
      const c = this.containers[f.t.id];
      const items = this.contents(c);
      const name = c.knight >= 0 ? `Revistar ${this.sim.knights[c.knight].name}` : `${OPEN_VERB[c.kind] ?? 'Abrir'} ${(LOOT.kinds[c.kind]?.name ?? c.kind).toLowerCase()}`;
      return { kind: c.knight >= 0 ? 'corpse' : 'container', id: c.id, label: c.opened && !items.length ? `${name} (vazio)` : name, useful: !c.opened || items.length > 0 };
    }
    const g = f.t.kind === 'prop' ? this.propOf(f.t.id)?.item : this.ground.find((x) => x.uid === f.t.id)?.item;
    if (!g) return null;
    const dst = autoDest(k, g, L_GROUND);
    let label = `Pegar ${itemName(g)}`;
    const old = dst >= 0 ? this.ownAt(k, dst) : null;
    if (dst < 0) label += ' (cheio)';
    else if (g.kind === 'arrows' && !ammoUsable(k.eq, 'arrows')) label += ' (sem arco)';
    else if (g.kind === 'bolts' && !ammoUsable(k.eq, 'bolts')) label += ' (sem besta)';
    else if (isBagLoc(dst)) label += ' (bolsa)';
    else if (old) label += ` (larga ${itemName(old)})`;
    return { kind: f.t.kind === 'prop' ? 'prop' : 'ground', id: f.t.id, label, useful: dst >= 0 && (g.kind === 'arrows' || g.kind === 'bolts' || planTake(k, [g]).items.length > 0) };
  }

  /** E sem execução: abre o baú/cadáver no painel, ou pega direto o item do chão. */
  interact(k: Knight): boolean {
    if (k.dead || this.panels[k.id]) return false;
    const f = this.findTarget(k);
    if (!f) return false;
    if (f.t.kind === 'container') return this.open(k, f.t.id);
    const uid = f.t.kind === 'prop' ? this.propOf(f.t.id)?.item?.uid : f.t.id;
    const it = f.t.kind === 'prop' ? this.propOf(f.t.id)?.item : this.ground.find((x) => x.uid === f.t.id)?.item;
    if (uid === undefined || !it) return false;
    return this.move(k, L_GROUND, L_AUTO, uid, false);
  }

  /** Antigo fim do saque com tempo: o saque agora é pelo painel (a ação 'loot' do combate só anima o gesto). */
  finishLoot(_k: Knight) {}
  cancelLoot(_k: Knight) {}

  /**
   * Antes do passo do cavaleiro: aplica a ação de inventário da entrada, fecha o painel quando precisa (E, golpe, longe
   * do baú, caído, montado) e devolve a entrada que o cavaleiro usa: com o painel aberto ele só anda devagar.
   */
  preInput(k: Knight, input: InputFrame): InputFrame {
    const id = k.id;
    const raw = input.buttons, edge = raw & ~(this.rawPrev[id] ?? 0);
    this.rawPrev[id] = raw;
    if ((input.inv | 0) !== (this.lastInv[id] ?? 0)) {
      this.lastInv[id] = input.inv | 0;
      if (input.inv) this.action(k, input.inv, input.invItem);
    }
    const p = this.panels[id];
    if (p && (edge & BTN.INTERACT || this.mustClose(k, p))) this.close(k, raw);
    const open = !!this.panels[id];
    const sw = this.swallow[id] ?? 0;
    if (!open && !sw) return input;
    const m = (this.masked[id] ??= { ...input });
    Object.assign(m, input);
    if (open) {
      // painel aberto: anda devagar, sem golpe, guarda, corrida, rolamento, troca de arma
      m.buttons = raw & (3 << STANCE_SHIFT);
      m.moveX *= PANEL_WALK; m.moveZ *= PANEL_WALK;
      m.slot = -1;
    } else {
      // botões que estavam apertados ao fechar só voltam a valer depois de soltos (E que fechou não reabre nem executa)
      m.buttons = raw & ~sw;
      this.swallow[id] = sw & raw;
    }
    return m;
  }

  private mustClose(k: Knight, p: Panel): boolean {
    if (k.dead || k.state !== 'stand' || k.mount >= 0) return true;
    const a = k.combat.act;
    if (a === 'held' || a === 'hold' || a === 'exec' || a === 'grab') return true;
    if (k.hurtT > p.t) return true; // apanhou: larga o saque e se defende
    if (p.container >= 0) {
      const c = this.containers[p.container];
      if (!c || this.reachDist(k, c) > INV_REACH + 0.3 || Math.abs(c.pos.y - k.pos.y) > 2) return true;
    }
    return false;
  }

  private close(k: Knight, held: number) {
    if (!this.panels[k.id]) return;
    this.panels[k.id] = null;
    this.swallow[k.id] = held & ~(3 << STANCE_SHIFT);
  }

  /** Abre o painel: no recipiente `cid` (-2 = o que estiver ao alcance; -1 = só as proximidades). */
  open(k: Knight, cid: number): boolean {
    if (k.dead || k.state !== 'stand' || k.mount >= 0) return false;
    const a = k.combat.act;
    if (a !== 'none' && a !== 'loot' && a !== 'parried' && a !== 'recoil') return false;
    if (cid === -2) cid = this.findTarget(k, true)?.t.id ?? -1;
    const c = cid >= 0 ? this.containers[cid] : null;
    if (c && (c.knight >= 0 && !this.sim.knights[c.knight].dead)) return false;
    this.panels[k.id] = { container: c ? c.id : -1, t: this.sim.time };
    if (c) {
      c.opened = true; c.version++;
      this.sim.emit({ type: 'loot', knight: k.id, kind: c.knight >= 0 ? 'corpse' : c.kind, dur: RUMMAGE });
      this.rummage(k, c.pos);
    }
    return true;
  }

  /** Gesto de mexer no baú/cadáver/chão (só a pose: o item já mudou de lugar). */
  private rummage(k: Knight, at: V3) {
    if (k.combat.act === 'none') k.combat.startLoot(RUMMAGE, at);
  }

  /** Aplica uma ação de inventário (já desempacotada da entrada). true se mudou algo. */
  action(k: Knight, packed: number, uid: number): boolean {
    const a = unpackInv(packed);
    if (k.dead) return false;
    if (a.op === OP_OPEN) return !this.panels[k.id] && this.open(k, -2);
    if (a.op === OP_CLOSE) { this.close(k, this.rawPrev[k.id] ?? 0); return true; }
    if (a.op === OP_MOVE) return this.move(k, a.src, a.dst, uid, true);
    return false;
  }

  /** Item na vaga do próprio cavaleiro (armadura, arma, bolsa). Munição, bandagens e elixires não são vagas de item. */
  ownAt(k: Knight, loc: number): WeaponItem | ArmorItem | ShieldItem | null {
    const e = k.eq;
    if (loc === L_SHIELD) return e.shield;
    if (isArmorLoc(loc)) return e.armor[SLOTS[loc - L_ARMOR]];
    if (isSwordLoc(loc)) return e.swords[loc - L_SWORD0];
    if (loc === L_DAGGER) return e.dagger;
    if (isBagLoc(loc)) return e.bag[loc - L_BAG];
    return null;
  }

  private setOwn(k: Knight, loc: number, it: WeaponItem | ArmorItem | ShieldItem | null) {
    const e = k.eq;
    if (loc === L_SHIELD) e.shield = it as ShieldItem | null;
    else if (isArmorLoc(loc)) e.armor[SLOTS[loc - L_ARMOR]] = it as ArmorItem | null;
    else if (isSwordLoc(loc)) e.swords[loc - L_SWORD0] = it as WeaponItem | null;
    else if (loc === L_DAGGER) e.dagger = it as WeaponItem | null;
    else if (isBagLoc(loc)) e.bag[loc - L_BAG] = it;
  }

  /** O item cabe nessa vaga? */
  static fits(it: Item, loc: number): boolean {
    if (isArmorLoc(loc)) return it.kind === 'armor' && ARMOR_LOC[PIECES[it.piece].slot] === loc;
    if (isSwordLoc(loc)) return it.kind === 'weapon' && it.type !== 'dagger';
    if (loc === L_DAGGER) return it.kind === 'weapon' && it.type === 'dagger';
    if (isBagLoc(loc)) return it.kind === 'weapon' || it.kind === 'armor' || it.kind === 'shield';
    if (loc === L_SHIELD) return it.kind === 'shield';
    if (loc === L_ARROWS) return it.kind === 'arrows';
    if (loc === L_BOLTS) return it.kind === 'bolts';
    if (loc === L_BANDAGE) return it.kind === 'bandage';
    if (loc === L_ELIXIR) return it.kind === 'elixir';
    return false;
  }

  /** Item `uid` no lugar de fora (baú aberto ou chão ao alcance). */
  private worldItem(k: Knight, src: number, uid: number): Item | null {
    if (src === L_CONT) {
      const p = this.panels[k.id];
      const c = p && p.container >= 0 ? this.containers[p.container] : null;
      return c ? this.contents(c).find((it) => it.uid === uid) ?? null : null;
    }
    if (src === L_GROUND) return this.nearGround(k).find((g) => g.uid === uid)?.item ?? null;
    return null;
  }

  /** Tira o item do lugar de fora. */
  private takeFromWorld(k: Knight, src: number, it: Item) {
    if (src === L_CONT) {
      const c = this.containers[this.panels[k.id]!.container];
      const dead = c.knight >= 0 ? this.sim.knights[c.knight] : null;
      const i = c.items.indexOf(it);
      if (i >= 0) c.items.splice(i, 1);
      else if (dead) {
        const e = dead.eq;
        for (const s of SLOTS) if (e.armor[s] === it) e.armor[s] = null;
        for (let j = 0; j < 2; j++) if (e.swords[j] === it) { e.swords[j] = null; if (e.active === j) e.active = -1; }
        if (e.dagger === it) { e.dagger = null; if (e.active === 2) e.active = -1; }
        if (e.shield === it) e.shield = null;
        for (let j = 0; j < e.bag.length; j++) if (e.bag[j] === it) e.bag[j] = null;
        dead.gearVersion++;
      }
      c.version++;
      this.rummage(k, c.pos);
      return;
    }
    const g = this.ground.findIndex((x) => x.item === it);
    if (g >= 0) { this.rummage(k, this.ground[g].pos); this.ground.splice(g, 1); this.groundVersion++; return; }
    const p = this.sim.props.find((x) => x.item === it);
    if (p) { this.rummage(k, p.pos); this.sim.removeProp(p.id); }
  }

  /** Põe o item no baú aberto ou no chão perto do cavaleiro. */
  private putWorld(k: Knight, dst: number, it: Item) {
    if (dst === L_CONT) {
      const c = this.containers[this.panels[k.id]!.container];
      c.items.push(it); c.version++;
      this.rummage(k, c.pos);
      return;
    }
    if (it.kind === 'weapon') {
      // arma: objeto físico, como a que se larga com G
      const hp = k.body.pos[B.HandR], hr = k.body.rot[B.HandR];
      this.sim.dropItem(it, hp, hr, { x: DM.sin(k.yaw) * 0.8, y: 0.4, z: DM.cos(k.yaw) * 0.8 });
      return;
    }
    const pos = this.groundSpot(k);
    this.ground.push({ uid: it.uid, item: it, pos, yaw: wrap(k.yaw + (it.uid % 7) * 0.9), born: this.sim.time });
    while (this.ground.length > MAX_GROUND) this.ground.shift();
    this.groundVersion++;
    this.rummage(k, pos);
  }

  /** Lugar no chão à frente do cavaleiro, longe dos outros itens largados ali (sem atravessar parede). */
  private groundSpot(k: Knight): V3 {
    const fx = DM.sin(k.yaw), fz = DM.cos(k.yaw);
    const rx = fz, rz = -fx;
    for (let i = 0; i < SPOTS.length; i++) {
      const [f, r] = SPOTS[i];
      const x = k.pos.x + fx * f + rx * r, z = k.pos.z + fz * f + rz * r;
      if (this.ground.some((g) => DM.hypot(g.pos.x - x, g.pos.z - z) < 0.32)) continue;
      const y = this.sim.phys.groundHeight(x, z, k.pos.y + 1.2, k.pos.y);
      if (Math.abs(y - k.pos.y) > 0.8) continue;
      if (!reachClear(k, x, y + 0.2, z, LOS_Y)) continue;
      return v3(x, y, z);
    }
    return v3(k.pos.x, this.sim.phys.groundHeight(k.pos.x, k.pos.z, k.pos.y + 1.2, k.pos.y), k.pos.z);
  }

  /**
   * Move o item `uid` de `src` para `dst` (validado aqui: alcance, item ainda lá, vaga certa). A peça que estava na vaga
   * volta para onde a nova estava (baú, chão, bolsa); munição e bandagens enchem até o máximo e o resto fica.
   * Recusada, avisa a interface de quem agiu com o motivo (evento 'invFail').
   */
  move(k: Knight, src: number, dst: number, uid: number, needPanel: boolean): boolean {
    const r = this.tryMove(k, src, dst, uid, needPanel);
    if (r.why) this.sim.emit({ type: 'invFail', knight: k.id, reason: r.why, src, dst: r.dst, uid });
    return !r.why;
  }

  /** Por que o item `uid` não está ao alcance em `src`: saiu do alcance ou não existe mais. */
  private missing(k: Knight, src: number, uid: number): number {
    if (src === L_GROUND && (this.ground.some((g) => g.uid === uid) || this.sim.props.some((p) => p.item?.uid === uid))) return R_FAR;
    return R_GONE;
  }

  private tryMove(k: Knight, src: number, dst: number, uid: number, needPanel: boolean): { why: number; dst: number } {
    const no = (why: number) => ({ why, dst });
    if (k.dead || k.state !== 'stand' || k.mount >= 0) return no(R_BUSY);
    if (needPanel && !this.panels[k.id]) return no(R_BUSY);
    const e = k.eq;
    const own = isOwnLoc(src);
    // origem
    let it: Item | null;
    if (src === L_ARROWS || src === L_BOLTS || src === L_BANDAGE || src === L_ELIXIR) {
      const n = src === L_ARROWS ? e.arrows : src === L_BOLTS ? e.bolts : src === L_BANDAGE ? e.bandages : e.elixirs;
      if (n <= 0) return no(R_GONE);
      it = src === L_ARROWS ? { kind: 'arrows', uid: 0, n } : src === L_BOLTS ? { kind: 'bolts', uid: 0, n } : src === L_BANDAGE ? { kind: 'bandage', uid: 0 } : { kind: 'elixir', uid: 0 };
    } else if (own) {
      it = this.ownAt(k, src);
      if (!it || it.uid !== uid) return no(R_GONE);
    } else if (src === L_CONT || src === L_GROUND) it = this.worldItem(k, src, uid);
    else return no(R_FIT);
    if (!it) return no(this.missing(k, src, uid));
    if (dst === L_AUTO) {
      dst = autoDest(k, it, src);
      if (dst < 0) return { why: -dst, dst: -1 };
    }
    if (dst === src) return no(R_FIT);
    const before = this.gearKey(k);
    // para fora: larga no chão ou guarda no baú aberto
    if (dst === L_CONT || dst === L_GROUND) {
      if (!own) return no(R_FIT);
      if (dst === L_CONT && (!this.panels[k.id] || this.panels[k.id]!.container < 0)) return no(R_FIT);
      if (it.kind === 'arrows') { e.arrows = 0; it.uid = this.newUid(); }
      else if (it.kind === 'bolts') { e.bolts = 0; it.uid = this.newUid(); }
      else if (it.kind === 'bandage') { e.bandages--; it.uid = this.newUid(); }
      else if (it.kind === 'elixir') { e.elixirs--; it.uid = this.newUid(); }
      else this.setOwn(k, src, null);
      this.putWorld(k, dst, it);
      this.afterChange(k, before);
      return no(0);
    }
    if (!BattleRoyale.fits(it, dst)) return no(R_FIT);
    // munição, bandagens e elixires: enchem o que falta (arrastar leva mesmo sem a arma; o automático pula)
    if (it.kind === 'arrows' || it.kind === 'bolts' || it.kind === 'bandage' || it.kind === 'elixir') {
      if (own) return no(R_FIT);
      if (it.kind === 'bandage') {
        if (e.bandages >= LOOT.maxBandages) return no(R_BANDAGES_FULL);
        this.takeFromWorld(k, src, it);
        e.bandages++;
      } else if (it.kind === 'elixir') {
        if (e.elixirs >= LOOT.maxElixirs) return no(R_ELIXIRS_FULL);
        this.takeFromWorld(k, src, it);
        e.elixirs++;
      } else {
        const max = it.kind === 'arrows' ? ARROW.max : BOLT.max, cur = it.kind === 'arrows' ? e.arrows : e.bolts;
        const take = Math.min(it.n, max - cur);
        if (take <= 0) return no(it.kind === 'arrows' ? R_ARROWS_FULL : R_BOLTS_FULL);
        if (take >= it.n) this.takeFromWorld(k, src, it);
        else { it.n -= take; this.touch(k, src); }
        if (it.kind === 'arrows') e.arrows += take; else e.bolts += take;
      }
      this.sim.emit({ type: 'pickup', knight: k.id, item: itemName(it) });
      return no(0);
    }
    const gear = it as WeaponItem | ArmorItem | ShieldItem;
    // vaga ocupada: a de antes vai para onde a nova estava (na bolsa, se não couber lá)
    const old = this.ownAt(k, dst);
    let oldTo = -1;
    if (old) {
      if (!own) oldTo = src;
      else if (BattleRoyale.fits(old, src)) oldTo = src;
      else { oldTo = freeBag(e); if (oldTo < 0) return no(R_BAG_FULL); }
    }
    if (own) this.setOwn(k, src, null); else this.takeFromWorld(k, src, gear);
    this.setOwn(k, dst, gear);
    if (old) {
      if (isOwnLoc(oldTo)) this.setOwn(k, oldTo, old);
      else this.putWorld(k, oldTo, old);
    }
    if (!own) this.sim.emit({ type: 'pickup', knight: k.id, item: itemName(gear) });
    this.afterChange(k, before, gear);
    return no(0);
  }

  /** O item do lugar de fora mudou sem sair (munição que sobrou): avisa o render. */
  private touch(k: Knight, src: number) {
    if (src === L_CONT) { const p = this.panels[k.id]; if (p && p.container >= 0) this.containers[p.container].version++; }
    else this.groundVersion++;
  }

  /** Assinatura do que o cavaleiro veste e empunha (para saber o que refazer). */
  private gearKey(k: Knight): { armor: (ArmorItem | null)[]; wield: WeaponItem | null; shield: ShieldItem | null } {
    return { armor: SLOTS.map((s) => k.eq.armor[s]), wield: k.eq.weapon, shield: k.eq.shield };
  }

  /** Depois de mexer no equipamento: armadura mudou (peso, ragdoll), arma da mão (a de antes, a nova, ou a melhor que sobrou). */
  private afterChange(k: Knight, before: { armor: (ArmorItem | null)[]; wield: WeaponItem | null; shield: ShieldItem | null }, placed?: WeaponItem | ArmorItem | ShieldItem) {
    const e = k.eq;
    if (SLOTS.some((s, i) => e.armor[s] !== before.armor[i])) k.onArmorChanged();
    else if (e.shield !== before.shield) k.onShieldChanged();
    else k.refreshWeight(); // a bolsa também pesa
    const prevW = before.wield;
    const idx = (w: WeaponItem | null) => (!w ? -1 : e.swords[0] === w ? 0 : e.swords[1] === w ? 1 : e.dagger === w ? 2 : -1);
    let next: number;
    if (k.severed[B.HandR]) next = -1;
    else if (placed && placed.kind === 'weapon' && placed.type !== 'dagger' && idx(placed) >= 0 && (!prevW || prevW.type === 'dagger' || idx(prevW) < 0)) next = idx(placed);
    else if (prevW && idx(prevW) >= 0) next = idx(prevW);
    else next = e.swords[0] ? 0 : e.swords[1] ? 1 : e.dagger ? 2 : -1;
    const nowW = next === 2 ? e.dagger : next >= 0 ? e.swords[next] : null;
    if (nowW !== prevW) {
      e.active = next;
      if (k.combat.act !== 'none' && k.combat.act !== 'loot') k.combat.interrupt();
      k.onWeaponChanged();
    } else if (next !== e.active) { e.active = next; k.gearVersion++; }
    else k.gearVersion++;
  }
}

const wrap = (a: number) => DM.atan2(DM.sin(a), DM.cos(a));

/** Quanto um alvo de E fica fora da frente do cavaleiro, em metros equivalentes (1,2 m por radiano). */
export function aimCost(k: Knight, x: number, z: number): number {
  let a = DM.atan2(x - k.pos.x, z - k.pos.z) - k.yaw;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return Math.abs(a) * 1.2;
}
