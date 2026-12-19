// Regras do battle royale na sim: muralha de fogo, saque, cadáveres, colocação, abates e fim da partida.
// Determinístico pela seed; render/UI só leem (zone, containers, placements, kills, winner).
import { DT } from '../constants.ts';
import { ARROW, BOLT, LOOT, PIECES } from '../data.ts';
import { v3, vCopy } from '../math.ts';
import { Rng } from '../rng.ts';
import { B, type Region } from '../skeleton.ts';
import type { Item, WeaponItem } from '../knight/equipment.ts';
import type { Knight } from '../knight/knight.ts';
import type { Prop, Sim } from '../sim.ts';
import { Zone } from './zone.ts';
import { corpseItems, itemName, lootDuration, makeContainers, planTake, weaponScore, weaponSlot, type Container } from './loot.ts';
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

type LootTarget = { kind: 'container'; id: number } | { kind: 'prop'; id: number };

/** O que o cavaleiro pode fazer com E agora (HUD). */
export interface InteractHint { kind: 'container' | 'corpse' | 'prop'; id: number; label: string; useful: boolean }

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
  private readonly looting = new Map<number, LootTarget>();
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
        this.containers.push({ id: this.containers.length, kind: 'corpse', pos: vCopy(v3(), dk.body.pos[B.Pelvis]), yaw: dk.yaw, reach: { x: dk.pos.x, z: dk.pos.z }, items: [], opened: false, knight: dk.id, version: 0 });
        this.looting.delete(e.knight);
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

  // ---------------------------------------------------------------- saque
  private itemsOf(c: Container): Item[] {
    return c.knight >= 0 ? [...corpseItems(this.sim.knights[c.knight]), ...c.items] : c.items;
  }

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

  /** O que está ao alcance de E (o mais perto) e à vista do peito: nada de saquear através de parede ou cerca. */
  private findTarget(k: Knight): { t: LootTarget; d: number } | null {
    let best: { t: LootTarget; d: number } | null = null;
    for (const c of this.containers) {
      const dy = Math.abs(c.pos.y - k.pos.y);
      if (dy > 1.8) continue;
      const d = DM.hypot(c.pos.x - k.pos.x, c.pos.z - k.pos.z);
      const dr = DM.hypot(c.reach.x - k.pos.x, c.reach.z - k.pos.z);
      const dd = Math.min(d, dr + 0.6);
      if (dd > (c.knight >= 0 ? 2.0 : 1.9)) continue;
      if (c.knight >= 0 && !this.sim.knights[c.knight].dead) continue;
      if (best && dd >= best.d) continue;
      if (!reachClear(k, c.pos.x, this.topOf(c), c.pos.z, LOS_Y)) continue;
      best = { t: { kind: 'container', id: c.id }, d: dd };
    }
    for (const p of this.sim.props) {
      if (p.kind !== 'weapon' || !p.item) continue;
      const d = DM.hypot(p.pos.x - k.pos.x, p.pos.z - k.pos.z);
      if (d > 1.6 || Math.abs(p.pos.y - k.pos.y) > 1.6) continue;
      if (best && d >= best.d) continue;
      if (!reachClear(k, p.pos.x, p.pos.y + 0.3, p.pos.z, LOS_Y)) continue;
      best = { t: { kind: 'prop', id: p.id }, d };
    }
    return best;
  }

  private propOf(id: number): Prop | undefined { return this.sim.props.find((p) => p.id === id); }

  hint(k: Knight): InteractHint | null {
    if (k.dead) return null;
    const f = this.findTarget(k);
    if (!f) return null;
    if (f.t.kind === 'prop') {
      const p = this.propOf(f.t.id)!;
      const it = p.item as WeaponItem;
      return { kind: 'prop', id: p.id, label: `Pegar ${itemName(it)}`, useful: planTake(k, [it]).items.length > 0 };
    }
    const c = this.containers[f.t.id];
    const items = this.itemsOf(c);
    const plan = planTake(k, items);
    const name = c.knight >= 0 ? `Saquear ${this.sim.knights[c.knight].name}` : `Revistar ${LOOT.kinds[c.kind]?.name ?? c.kind}`;
    return { kind: c.knight >= 0 ? 'corpse' : 'container', id: c.id, label: c.opened && !items.length ? `${name} (vazio)` : name, useful: plan.items.length > 0 || !c.opened };
  }

  interact(k: Knight): boolean {
    if (this.looting.has(k.id) || k.dead) return false;
    const f = this.findTarget(k);
    if (!f) return false;
    let dur: number;
    let kind: string;
    let at: { x: number; y: number; z: number };
    let stand: { x: number; z: number } | undefined;
    if (f.t.kind === 'prop') {
      const p = this.propOf(f.t.id)!;
      const plan = planTake(k, [p.item!]);
      if (!plan.items.length) return false;
      dur = 0.55; kind = 'weapon'; at = p.pos;
    } else {
      const c = this.containers[f.t.id];
      const plan = planTake(k, this.itemsOf(c));
      if (!plan.items.length && c.opened) return false;
      dur = lootDuration(plan) + (c.opened ? 0 : 0.3);
      kind = c.knight >= 0 ? 'corpse' : c.kind;
      c.opened = true; c.version++;
      at = c.pos; stand = c.reach;
    }
    this.looting.set(k.id, f.t);
    k.combat.startLoot(dur, at, stand);
    this.sim.emit({ type: 'loot', knight: k.id, kind, dur });
    return true;
  }

  cancelLoot(k: Knight) { this.looting.delete(k.id); }

  finishLoot(k: Knight) {
    const t = this.looting.get(k.id);
    this.looting.delete(k.id);
    if (!t || k.dead) return;
    if (t.kind === 'prop') {
      const p = this.propOf(t.id);
      if (!p || !p.item) return;
      const plan = planTake(k, [p.item]);
      if (!plan.items.length) return;
      const old = this.giveWeapon(k, p.item);
      this.sim.removeProp(p.id);
      if (old) k.host.dropItem(old, k.body.pos[B.HandR], k.body.rot[B.HandR], { x: 0, y: 0.5, z: 0 });
      this.sim.emit({ type: 'pickup', knight: k.id, item: itemName(p.item) });
      return;
    }
    const c = this.containers[t.id];
    const dead = c.knight >= 0 ? this.sim.knights[c.knight] : null;
    const plan = planTake(k, this.itemsOf(c));
    let armor = false;
    for (const it of plan.items) {
      this.removeFrom(c, dead, it);
      if (it.kind === 'bandage') k.eq.bandages++;
      else if (it.kind === 'arrows') {
        // o que não cabe na aljava fica no lugar
        const take = Math.min(it.n, ARROW.max - k.eq.arrows);
        k.eq.arrows += take;
        if (take < it.n) c.items.push({ kind: 'arrows', uid: 0, n: it.n - take });
      } else if (it.kind === 'bolts') {
        const take = Math.min(it.n, BOLT.max - k.eq.bolts);
        k.eq.bolts += take;
        if (take < it.n) c.items.push({ kind: 'bolts', uid: 0, n: it.n - take });
      } else if (it.kind === 'armor') {
        const slot = PIECES[it.piece].slot;
        const old = k.eq.armor[slot];
        k.eq.armor[slot] = it;
        if (old) c.items.push(old);
        armor = true;
      } else {
        const old = this.giveWeapon(k, it);
        if (old) c.items.push(old);
      }
      this.sim.emit({ type: 'pickup', knight: k.id, item: itemName(it) });
    }
    if (armor) k.onArmorChanged();
    if (dead) dead.gearVersion++;
    c.version++;
  }

  /** Tira o item da origem (cadáver ou recipiente). */
  private removeFrom(c: Container, dead: Knight | null, it: Item) {
    if (dead) {
      const e = dead.eq;
      if (it.kind === 'bandage' && e.bandages > 0) { e.bandages--; return; }
      if (it.kind === 'arrows' && e.arrows > 0) { e.arrows = 0; return; }
      if (it.kind === 'bolts' && e.bolts > 0) { e.bolts = 0; return; }
      if (it.kind === 'armor') { const s = PIECES[it.piece].slot; if (e.armor[s] === it) { e.armor[s] = null; return; } }
      if (it.kind === 'weapon') {
        if (e.dagger === it) { e.dagger = null; if (e.active === 2) e.active = -1; return; }
        const i = e.swords.indexOf(it);
        if (i >= 0) { e.swords[i] = null; if (e.active === i) e.active = -1; return; }
      }
    }
    const i = it.kind === 'bandage' ? c.items.findIndex((x) => x.kind === 'bandage') : c.items.indexOf(it);
    if (i >= 0) c.items.splice(i, 1);
  }

  /** Coloca a arma no cinto (vaga ou no lugar da pior) e empunha a melhor espada. Devolve a que saiu. */
  private giveWeapon(k: Knight, w: WeaponItem): WeaponItem | null {
    const e = k.eq;
    let old: WeaponItem | null = null;
    if (w.type === 'dagger') { old = e.dagger; e.dagger = w; }
    else {
      // a mesma vaga que o planTake escolheu (antes trocava sempre a de menor valor: um arco com flechas ia embora)
      const i = weaponSlot(e, w);
      old = e.swords[i];
      e.swords[i] = w;
    }
    // empunha a melhor espada
    const best = weaponScore(e.swords[0]) >= weaponScore(e.swords[1]) ? 0 : 1;
    // sem a mão direita não empunha nada (a arma fica no cinto)
    const next = k.severed[B.HandR] ? -1 : e.swords[best] ? best : e.dagger ? 2 : -1;
    if (next !== e.active || old) { e.active = next; k.onWeaponChanged(); }
    return old;
  }
}
