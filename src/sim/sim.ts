// A simulação: passo fixo de 60 Hz, determinística por seed, sem three.js. Roda no browser e no Node.
import { castWave } from './combat/spells.ts';
import { DT } from './constants.ts';
import type { SimEvent } from './events.ts';
import { neutralInput, type InputFrame } from './input.ts';
import { q4, qCopy, qRot, v3, vCopy, vSet, type Q4, type V3 } from './math.ts';
const _dp = v3();
import { loadJolt, L_DEBRIS, PhysicsWorld, type JBody } from './physics/jolt.ts';
import { handSwordShape } from './knight/ragdoll.ts';
import { WEAPONS } from './data.ts';
import type { WeaponItem } from './knight/equipment.ts';
import { HitSystem } from './combat/hits.ts';
import { widenNumbers } from './shapes.ts';
import { ArrowSystem } from './combat/arrows.ts';
import { Rng } from './rng.ts';
import type { WorldDef } from './world/types.ts';
import { sandboxWorld } from './world/arenas.ts';
import { Knight } from './knight/knight.ts';
import { SimWeather } from './world/weather.ts';
import type JoltNS from 'jolt-physics/wasm-compat';
import { BattleRoyale, aimCost, type BrOpts } from './br/br.ts';
import { PhysLod } from './knight/lod.ts';
import { Horse, HORSE } from './horse.ts';
import { applyStrike } from './combat/hits.ts';
import { computeStrike } from './combat/damage.ts';
import { B, BONES, GRIP_LOCAL } from './skeleton.ts';
import { DM } from './dmath.ts';

const NEUTRAL = neutralInput();

export type SimMode = 'sandbox' | 'duel' | 'br';

export interface SimConfig {
  seed: number;
  mode: SimMode;
  world?: WorldDef;
  /** Quantidade de caixas soltas para teste de física (F0). */
  testProps?: number;
  /** Battle royale: opções da zona. */
  br?: BrOpts;
  /** LOD de física: ragdolls completos além dos obrigatórios (sem isso: todos têm ragdoll). */
  ragBudget?: number;
}

/** Objeto físico solto (caixa, destroço). */
export interface Prop {
  id: number; body: JBody; half: V3; kind: string;
  pos: V3; rot: Q4; prevPos: V3; prevRot: Q4;
  /** arma solta (kind 'weapon'): origem do corpo = referencial da mão */
  item?: WeaponItem;
}

export class Sim {
  readonly cfg: SimConfig;
  readonly rng: Rng;
  readonly phys: PhysicsWorld;
  readonly world: WorldDef;
  tick = 0;
  time = 0;
  readonly props: Prop[] = [];
  /** Eventos do último passo. O consumidor deve ler logo após step(). */
  events: SimEvent[] = [];
  /** Log de inputs por passo (para reproduzir bugs com seed + log). */
  readonly inputLog: InputFrame[][] = [];
  recordInputs = false;
  readonly knights: Knight[] = [];
  /** Cavalos (montaria). */
  readonly horses: Horse[] = [];
  readonly horseVsHorse: JoltNS.CharacterVsCharacterCollisionSimple;
  readonly charVsChar: JoltNS.CharacterVsCharacterCollisionSimple;
  readonly hits: HitSystem;
  /** Flechas em voo, cravadas e no chão. */
  readonly arrows: ArrowSystem;
  readonly weather: SimWeather;
  /** Regras do battle royale (modo 'br'). */
  readonly br: BattleRoyale | null = null;
  readonly lod: PhysLod | null = null;
  private nextId = 1;

  static async create(cfg: SimConfig): Promise<Sim> {
    await loadJolt();
    return new Sim(cfg);
  }

  private constructor(cfg: SimConfig) {
    this.cfg = cfg;
    this.rng = new Rng(cfg.seed);
    this.phys = new PhysicsWorld();
    this.world = cfg.world ?? sandboxWorld();
    this.charVsChar = new this.phys.J.CharacterVsCharacterCollisionSimple();
    this.horseVsHorse = new this.phys.J.CharacterVsCharacterCollisionSimple();
    this.hits = new HitSystem(this);
    this.arrows = new ArrowSystem(this);
    this.weather = new SimWeather(this.world, this.rng.fork(77));
    this.world.statics.forEach((s, i) => {
      if (!s.noCollide) this.phys.staticBoxes.set(this.phys.addStaticBox(s.pos, s.half, s.rot).GetID().GetIndexAndSequenceNumber(), i);
    });
    if (this.world.terrain) this.phys.addHeightfield(this.world.terrain);
    for (const t of this.world.trees ?? []) {
      const hh = Math.round((t.kind === 2 ? 3 : 2.2) * t.s * 10) / 10, r = Math.round((t.kind === 2 ? 0.22 : 0.18) * t.s * 20) / 20;
      this.phys.addStaticCylinder({ x: t.x, y: t.y - 0.3, z: t.z }, hh, r);
    }
    this.phys.system.OptimizeBroadPhase();
    if (cfg.ragBudget !== undefined) this.lod = new PhysLod(cfg.ragBudget);
    if (cfg.mode === 'br') this.br = new BattleRoyale(this, cfg.br);
    // caixas soltas: já no chão, empilhadas num canto à direita de quem nasce (antes nasciam no ar, entre os dois, e
    // caíam na frente do jogador; vista de baixo, a que ainda caía era um quadrado preto no alto da tela)
    for (let i = 0; i < (cfg.testProps ?? 0); i++) {
      const r = this.rng;
      const half = v3(r.range(0.15, 0.4), r.range(0.15, 0.4), r.range(0.15, 0.4));
      const x = -3 - (i % 3) * 0.9 + r.range(-0.08, 0.08), z = -1.4 + (Math.floor(i / 3) % 4) * 0.9 + r.range(-0.08, 0.08);
      const layer = Math.floor(i / 12);
      this.addProp(v3(x, this.phys.groundHeight(x, z, 50, 0) + half.y + 0.01 + layer * 0.82, z), half);
    }
    widenNumbers(this); // ver shapes.ts
  }

  addProp(pos: V3, half: V3, kind = 'crate'): Prop {
    const J = this.phys.J;
    const ss = new J.BoxShapeSettings(this.phys.vec(half.x, half.y, half.z), 0.02);
    const shape = ss.Create().Get();
    const cs = new J.BodyCreationSettings(shape, this.phys.rvec(pos.x, pos.y, pos.z), this.phys.quat(q4()), J.EMotionType_Dynamic, L_DEBRIS);
    cs.mFriction = 0.7;
    const body = this.phys.bi.CreateBody(cs);
    J.destroy(cs); J.destroy(ss);
    this.phys.bi.AddBody(body.GetID(), J.EActivation_Activate);
    const p: Prop = { id: this.nextId++, body, half, kind, pos: v3(pos.x, pos.y, pos.z), rot: q4(), prevPos: v3(pos.x, pos.y, pos.z), prevRot: q4() };
    this.props.push(p);
    return p;
  }

  emit(e: SimEvent) { this.events.push(e); }

  // ganchos do cavaleiro (cavalo, saque do battle royale)
  interact(k: Knight): boolean {
    if (k.mount >= 0) { this.dismount(k); return true; }
    const c = this.interactChoice(k);
    if (c === 'horse') { this.mountHorse(k, this.nearHorse(k)!); return true; }
    return c === 'loot' ? this.br!.interact(k) : false;
  }

  /**
   * O que E faz agora (a pé): montar no cavalo ou abrir/pegar o saque. Vence o que está mais na frente do cavaleiro
   * (o centro da tela), depois o mais perto: um baú na mira ganha do cavalo do lado. O HUD usa a mesma escolha.
   */
  interactChoice(k: Knight): 'horse' | 'loot' | null {
    const h = this.nearHorse(k);
    const lc = this.br?.interactCost(k) ?? null;
    if (!h) return lc !== null ? 'loot' : null;
    if (lc === null) return 'horse';
    const hd = Math.max(0, DM.hypot(h.pos.x - k.pos.x, h.pos.z - k.pos.z) - 0.6);
    return hd + aimCost(k, h.pos.x, h.pos.z) < lc ? 'horse' : 'loot';
  }

  addHorse(pos: V3, yaw: number): Horse {
    const h = new Horse(this, this.horses.length, pos, yaw, this.rng.int(16));
    this.horses.push(h);
    return h;
  }

  /** Cavalo livre ao alcance de E. */
  nearHorse(k: Knight): Horse | null {
    if (k.state !== 'stand' || k.dead || k.mount >= 0) return null;
    let best: Horse | null = null, bd = HORSE.mountRange;
    for (const h of this.horses) {
      if (!h.free) continue;
      const d = DM.hypot(h.pos.x - k.pos.x, h.pos.z - k.pos.z);
      if (d < bd && Math.abs(h.pos.y - k.pos.y) < 1.2) { bd = d; best = h; }
    }
    return best;
  }

  mountHorse(k: Knight, h: Horse) {
    if (!h.free || k.mount >= 0) return;
    h.rider = k.id;
    k.mount = h.id; k.mountT = 0; k.mountDir = 1;
    vCopy(k.mountFrom, k.pos);
    k.combat.interrupt();
    this.emit({ type: 'mount', knight: k.id, horse: h.id, on: true, thrown: false });
  }

  /** Desce pelo lado esquerdo (só devagar). */
  dismount(k: Knight) {
    const h = this.horses[k.mount];
    if (!h || k.mountDir !== 0 || Math.abs(h.speed) > 3 || h.state !== 'stand') return;
    // espremido entre muros: fica na sela (descer ali enfiaria o cavaleiro na parede)
    if (!h.sideGround(k.mountFrom)) return;
    // o cavalo continua "ocupado" até o pé tocar o chão (senão outro sobe enquanto este ainda desce)
    k.mountDir = -1;
  }

  finishDismount(k: Knight) {
    const h = this.horses[k.mount];
    if (h && h.rider === k.id) h.rider = -1;
    k.mount = -1; k.mountDir = 0; k.mountT = 0; k.anim.mount = 0;
    k.teleportCapsule(k.pos.x, k.pos.y, k.pos.z);
    if (h) this.emit({ type: 'mount', knight: k.id, horse: h.id, on: false, thrown: false });
  }

  /** Derrubado ou morto na sela: solta-se do cavalo (o corpo cai com a velocidade que tinha). */
  unseat(k: Knight) {
    const h = this.horses[k.mount];
    if (h && h.rider === k.id) h.rider = -1;
    k.mount = -1; k.mountDir = 0; k.mountT = 0; k.anim.mount = 0;
    k.onGround = false;
    if (h) this.emit({ type: 'mount', knight: k.id, horse: h.id, on: false, thrown: true });
  }

  /** Coice ou atropelo: pancada no tronco de quem foi pego (o atacante é quem monta). */
  horseStrike(h: Horse, v: Knight, speed: number, dir: V3, power: number) {
    const a = h.rider >= 0 ? this.knights[h.rider] : null;
    if (!a || v.invulnerable) return;
    const bone = B.Chest, region = BONES[bone].region;
    const res = computeStrike({
      kind: 'kick', speed, weapon: null, quality: 'common', power, grip: 'normal', bone, region, t: 0.5, angle: 0, edge: 1,
      layers: v.eq.layersAt(region), roll: this.rng.next(), roll2: this.rng.next(), victimWeight: v.weight, closedHelmet: false,
    });
    if (!res.hit) return;
    res.stagger = true;
    const p = v.body.pos[bone];
    applyStrike(this, a, v, bone, region, v3(p.x, p.y, p.z), v3(dir.x, dir.y, dir.z), v3(-dir.x, 0, -dir.z), speed, 'kick', res, false, 'horse');
  }
  finishLoot(k: Knight) { this.br?.finishLoot(k); }

  /**
   * Escalar/pular para (x,z) não tira ninguém da área de jogo: dentro do retângulo do mapa (pátio, liça) ou do raio
   * jogável, e nunca mais para dentro do fogo do battle royale do que já está.
   */
  climbOk(k: Knight, x: number, z: number): boolean {
    const w = this.world, a = w.climbArea;
    if (a) { if (x < a.x0 || x > a.x1 || z < a.z0 || z > a.z1) return false; } else if (x * x + z * z > w.radius * w.radius) return false;
    const c = this.br?.zone.cur;
    if (c) {
      const d2 = (x - c.x) * (x - c.x) + (z - c.z) * (z - c.z);
      if (d2 > c.r * c.r && d2 > (k.pos.x - c.x) * (k.pos.x - c.x) + (k.pos.z - c.z) * (k.pos.z - c.z)) return false;
    }
    return true;
  }
  cancelLoot(k: Knight) { this.br?.cancelLoot(k); }

  removeProp(id: number) {
    const i = this.props.findIndex((p) => p.id === id);
    if (i < 0) return;
    this.phys.removeBody(this.props[i].body);
    this.props.splice(i, 1);
  }

  /** Arma solta no mundo (desarme, morte). */
  shootArrow(k: Knight, from: V3, yaw: number, pitch: number, draw: number, bolt = false, ember = false) {
    this.arrows.shoot(k, from, yaw, pitch, draw, bolt, ember);
  }

  castWave(k: Knight) { castWave(this, k); }
  shootSpear(k: Knight, from: V3, yaw: number, pitch: number, item: WeaponItem) { this.arrows.throwSpear(k, from, yaw, pitch, item); }
  shieldBash(k: Knight) { this.hits.shieldBash(k); }

  dropItem(item: WeaponItem, pos: V3, rot: Q4, vel: V3): number {
    const J = this.phys.J;
    const wt = WEAPONS[item.type];
    if (wt.head === 'crossbow') {
      // na mão a besta vai girada 180° em X em volta da empunhadura (ver handSwordShape): solta, volta ao normal
      qRot(_dp, rot, vSet(_dp, 0, 2 * GRIP_LOCAL.y, 0));
      pos = v3(pos.x + _dp.x, pos.y + _dp.y, pos.z + _dp.z);
      rot = q4(rot.w, rot.z, -rot.y, -rot.x);
    }
    const ss = handSwordShape(J, { bladeLength: wt.bladeLength, bladeWidth: wt.bladeWidth, gripLength: wt.gripLength, guardWidth: wt.guardWidth, mass: wt.mass }, false, false);
    const shape = ss.Create().Get();
    const cs = new J.BodyCreationSettings(shape, this.phys.rvec(pos.x, pos.y, pos.z), this.phys.quat(rot), J.EMotionType_Dynamic, L_DEBRIS);
    cs.mOverrideMassProperties = J.EOverrideMassProperties_CalculateInertia;
    cs.mMassPropertiesOverride.mMass = wt.mass;
    cs.mFriction = 0.5; cs.mRestitution = 0.2;
    cs.mMotionQuality = J.EMotionQuality_LinearCast;
    cs.mLinearVelocity = this.phys.vec(vel.x, vel.y, vel.z);
    cs.mAngularVelocity = this.phys.vec(this.rng.range(-8, 8), this.rng.range(-4, 4), this.rng.range(-8, 8));
    const body = this.phys.bi.CreateBody(cs);
    J.destroy(cs); J.destroy(ss);
    this.phys.bi.AddBody(body.GetID(), J.EActivation_Activate);
    const p: Prop = { id: this.nextId++, body, half: v3(0.02, 0.02, wt.bladeLength / 2), kind: 'weapon', item,
      pos: v3(pos.x, pos.y, pos.z), rot: q4(rot.x, rot.y, rot.z, rot.w), prevPos: v3(pos.x, pos.y, pos.z), prevRot: q4(rot.x, rot.y, rot.z, rot.w) };
    this.props.push(p);
    return p.id;
  }

  addKnight(spawn: V3, yaw: number, loadout: string, name: string): Knight {
    const k = new Knight(this, this.knights.length, spawn, yaw, loadout, name);
    this.knights.push(k);
    return k;
  }

  step(inputs: InputFrame[] = []) {
    this.events = [];
    if (this.recordInputs) this.inputLog.push(inputs.map((i) => ({ ...i })));
    for (const h of this.horses) {
      const r = h.rider >= 0 ? this.knights[h.rider] : null;
      h.step(r && !r.dead && r.mountT >= 1 && r.mountDir === 0 ? inputs[r.id] ?? NEUTRAL : null, r);
    }
    for (let i = 0; i < this.knights.length; i++) {
      const k = this.knights[i], inp = inputs[i] ?? NEUTRAL;
      // battle royale: a ação de inventário da entrada e o painel de saque aberto (só anda devagar) vêm antes do passo
      k.preStep(this.br ? this.br.preInput(k, inp) : inp);
    }
    this.phys.step(DT);
    for (const k of this.knights) k.postStep();
    this.hits.step();
    this.arrows.step();
    for (const p of this.props) {
      vCopy(p.prevPos, p.pos); qCopy(p.prevRot, p.rot);
      const bp = p.body.GetPosition(), br = p.body.GetRotation();
      p.pos.x = bp.GetX(); p.pos.y = bp.GetY(); p.pos.z = bp.GetZ();
      p.rot.x = br.GetX(); p.rot.y = br.GetY(); p.rot.z = br.GetZ(); p.rot.w = br.GetW();
    }
    this.weather.step(DT, (e) => this.emit(e));
    this.br?.step();
    this.lod?.update(this.knights, this.time);
    this.tick++;
    this.time += DT;
  }

  /** Hash do estado físico (para testes de determinismo). */
  stateHash(): number {
    let h = 2166136261;
    const mix = (v: number) => { const i = Math.round(v * 1e5) | 0; h ^= i; h = Math.imul(h, 16777619); };
    for (const p of this.props) { mix(p.pos.x); mix(p.pos.y); mix(p.pos.z); mix(p.rot.x); mix(p.rot.w); }
    for (const k of this.knights) {
      mix(k.pos.x); mix(k.pos.z); mix(k.yaw); mix(k.hp); mix(k.stamina);
      for (const p of k.body.pos) { mix(p.x); mix(p.y); mix(p.z); }
    }
    for (const h of this.horses) { mix(h.pos.x); mix(h.pos.y); mix(h.pos.z); mix(h.yaw); mix(h.hp); mix(h.speed); }
    return h >>> 0;
  }

  neutralInputs(n: number): InputFrame[] { return Array.from({ length: n }, () => neutralInput()); }

  dispose() {
    for (const k of this.knights) k.dispose();
    for (const h of this.horses) h.dispose();
    this.phys.J.destroy(this.horseVsHorse);
    this.phys.J.destroy(this.charVsChar);
    this.phys.dispose();
  }
}
