// Flechas: projéteis da sim (determinísticos). Voam com gravidade, acertam os ossos dos cavaleiros (cápsulas, como a
// lâmina), o cavalo (tronco e pescoço) e o mundo estático (raio do Jolt). O dano usa a tabela de estocada: frestas e
// carne sofrem, placa resvala. Flecha no chão pode ser recolhida por quem tem arco. A lança arremessada é um
// projétil daqui também: acerta mais forte, não quebra e volta para a mão de quem passar com vaga de arma.
import { DT } from '../constants.ts';
import { clamp, qConj, qRot, segSegDistSq, v3, vCopy, vSet, type Q4, type V3 } from '../math.ts';
import { B, BONES, BONE_COUNT } from '../skeleton.ts';
import { ARROW, BOLT, SHIELDS, SPEAR_THROW, SPELL, WEAPONS } from '../data.ts';
import { segmentInShield, shieldSound } from '../knight/shield.ts';
import { hasBow, hasCrossbow, type WeaponItem } from '../knight/equipment.ts';
import type { Knight } from '../knight/knight.ts';
import type { Horse } from '../horse.ts';
import type { Rng } from '../rng.ts';
import type { RayHit } from '../physics/jolt.ts';
import { computeStrike } from './damage.ts';
import { applyStrike, PAD, regionT, type HitHost } from './hits.ts';
import { emberStrike } from './spells.ts';
import { DM } from '../dmath.ts';

export type ArrowState = 'fly' | 'ground' | 'body' | 'gone';

export interface Arrow {
  id: number;
  owner: number;
  state: ArrowState;
  /** posição da ponta e do passo anterior (render interpola) */
  pos: V3; prev: V3;
  vel: V3;
  /** direção da haste (para cravada) */
  dir: V3;
  t: number;
  /** cravada num cavaleiro: osso e ponto/direção no referencial do osso; num cavalo: id do cavalo (knight = -1) */
  knight: number; horse: number; bone: number;
  local: V3; localDir: V3;
  /** quem não pode mais ser atingido por ela (resvalou nele) */
  skip: number;
  /** virote de besta (mais rápido, fura placa; só a besta recolhe) */
  bolt: boolean;
  /** brasa do cajado: voa reta, estoura no que tocar e apaga sozinha */
  ember: boolean;
  /** lança arremessada (a arma que voa; `pos` é a ponta) */
  spear?: WeaponItem;
}

export interface ArrowHost extends HitHost {
  time: number;
  phys: { rayStatic(from: V3, dir: V3, out?: RayHit): number };
}

/** Ponta da flecha encaixada no arco erguido (mundo), virado para `yaw`: frente do peito, na altura dos ombros. */
export function bowMuzzle(k: Knight, yaw: number, out: V3): V3 {
  const ch = k.body.pos[B.Chest];
  const fx = DM.sin(yaw), fz = DM.cos(yaw);
  const w = k.eq.weapon;
  // besta no ombro direito: o virote sai da frente do arco de aço, à direita do centro, na altura do rosto
  // cajado erguido: a brasa nasce entre o peito e o cristal, à direita do centro
  // lança acima do ombro direito: sai pela ponta, à frente e à direita da cabeça
  if (w && WEAPONS[w.type].head === 'spear') return vSet(out, ch.x + fx * 0.6 - fz * 0.22, ch.y + 0.3, ch.z + fz * 0.6 + fx * 0.22);
  if (w && WEAPONS[w.type].head === 'staff') return vSet(out, ch.x + fx * 0.5 - fz * 0.08, ch.y + 0.4, ch.z + fz * 0.5 + fx * 0.08);
  if (w && WEAPONS[w.type].head === 'crossbow') return vSet(out, ch.x + fx * 0.78 - fz * 0.07, ch.y + 0.26, ch.z + fz * 0.78 + fx * 0.07);
  return vSet(out, ch.x + fx * 0.62 + fz * 0.05, ch.y + 0.2, ch.z + fz * 0.62 - fx * 0.05); // arco na mão esquerda: flecha à esquerda
}

/** O que a mira do arco vê: cavaleiros (ossos com o acolchoado da camada), cavalos e o mundo estático. */
export interface AimWorld {
  knights: readonly Knight[];
  horses?: readonly Horse[];
  phys: { rayStatic(from: V3, dir: V3, out?: RayHit): number };
}
export interface AimHit {
  /** distância até o primeiro obstáculo no raio (max se nada) */
  t: number;
  /** cavaleiro sob a mira (ou null) */
  knight: Knight | null;
  /** alguém sob a mira ou passando rente a ele (até 1 m do peito): a flecha converge na profundidade dele (também
   *  mirando um pouco mais longe dele, até ~4°, com `knight` preenchido e onTarget false) */
  onTarget: boolean;
}
const _ah = v3(), _ae = v3(), _aq = v3();
/** ângulo (rad) do raio da mira até o peito de um inimigo para a mira convergir na profundidade dele */
const NEAR_ANG = 0.07;
/**
 * Raio da mira (da câmera pelo centro da tela) contra o que a flecha acertaria. Quem atira, os aliados e o próprio
 * cavalo não contam. Passando rente a um inimigo sem tocar, a distância vira a dele: de perto, a câmera sobre o
 * ombro e a flecha saindo do arco divergem muito, e mirar "na beira" dele precisa cair na profundidade dele.
 */
export function aimCast(w: AimWorld, shooter: Knight, from: V3, dir: V3, max: number, out: AimHit): AimHit {
  out.t = max; out.knight = null; out.onTarget = false;
  vSet(_ae, from.x + dir.x * max, from.y + dir.y * max, from.z + dir.z * max);
  vSet(_seg, dir.x * max, dir.y * max, dir.z * max);
  const f = w.phys.rayStatic(from, _seg, _ray);
  const wall = f >= 0 ? f * max : max;
  // rente: o inimigo mais alinhado com o raio (até 1 m do peito, ou ~4° de longe: mirando acima pela queda ou à frente
  // de quem anda) dá a profundidade; sem isso o raio seguiria até o fundo e a flecha, saindo do arco e não da câmera,
  // passaria de lado (paralaxe do ombro)
  let best = wall, near: Knight | null = null, nearA = Infinity, nearPerp = 0, nearT = max;
  for (const k of w.knights) {
    if (k === shooter || k.dead || shooter.isAlly(k)) continue;
    const ch = k.body.pos[B.Chest];
    const cx = ch.x - from.x, cy = ch.y - from.y, cz = ch.z - from.z;
    const along = cx * dir.x + cy * dir.y + cz * dir.z;
    if (along <= 0 || along > best + 2) continue;
    for (let bn = 0; bn < BONE_COUNT; bn++) {
      if (k.severed[bn]) continue;
      const bd = BONES[bn], bp = k.body.pos[bn], br = k.body.rot[bn];
      qRot(_a, br, bd.capA); _a.x += bp.x; _a.y += bp.y; _a.z += bp.z;
      qRot(_d, br, bd.capB); _d.x += bp.x; _d.y += bp.y; _d.z += bp.z;
      const r = bd.radius + PAD[k.eq.regionLayerName(bd.region)];
      const d2 = segSegDistSq(from, _ae, _a, _d, _ss);
      if (d2 < r * r && _ss.s * max < best) { best = _ss.s * max; out.knight = k; }
    }
    // rente: distância do peito ao raio
    vSet(_aq, cx - dir.x * along, cy - dir.y * along, cz - dir.z * along);
    const perp = DM.hypot(_aq.x, _aq.y, _aq.z);
    const ang = perp / along;
    if ((perp < 1 || ang < NEAR_ANG) && ang < nearA && along < wall) { nearA = ang; nearPerp = perp; near = k; nearT = along; }
  }
  for (const h of w.horses ?? []) {
    if (h.state === 'dead' || h.rider === shooter.id) continue;
    if (h.rider >= 0 && w.knights[h.rider]?.isAlly(shooter)) continue; // a flecha passa pelo cavalo do aliado
    const fx = DM.sin(h.yaw), fz = DM.cos(h.yaw), y = h.pos.y + h.rear * 0.4;
    vSet(_a, h.pos.x - fx * 0.8, y + 1.12, h.pos.z - fz * 0.8); vSet(_d, h.pos.x + fx * 0.55, y + 1.2 + h.rear * 0.3, h.pos.z + fz * 0.55);
    if (segSegDistSq(from, _ae, _a, _d, _ss) < 0.36 * 0.36 && _ss.s * max < best) { best = _ss.s * max; out.knight = null; }
  }
  if (out.knight) { out.t = best; out.onTarget = true; }
  else if (near && nearT < best) { out.t = nearT; out.knight = near; out.onTarget = nearPerp < 1; }
  else out.t = best;
  return out;
}

/** Balística do tiro da arma na mão de `k` com tensão `draw` (0..1): velocidade de saída, gravidade e distância (m) até
 *  onde a mira compensa a queda. Cajado: reto (gravidade 0). */
export interface Ballistics { speed: number; gravity: number; zero: number }
export function shotBallistics(k: Knight, draw: number, out: Ballistics): Ballistics {
  const w = k.eq.weapon, head = w ? WEAPONS[w.type].head : '';
  if (head === 'spear') { out.speed = SPEAR_THROW.speed; out.gravity = SPEAR_THROW.gravity; out.zero = SPEAR_THROW.zero; }
  else if (head === 'staff') { out.speed = SPELL.ember.speed; out.gravity = 0; out.zero = 0; }
  else if (head === 'crossbow') { out.speed = BOLT.speed; out.gravity = BOLT.gravity; out.zero = BOLT.zero; }
  else {
    const d = clamp(draw, ARROW.minDraw, 1);
    out.speed = ARROW.speedMin + (ARROW.speedMax - ARROW.speedMin) * d; out.gravity = ARROW.gravity; out.zero = ARROW.zero;
  }
  return out;
}

/**
 * Elevação (rad) para um projétil a `v` m/s com gravidade `g` passar `y` m acima depois de `x` m na horizontal
 * (trajetória baixa). Conta a queda do passo discreto da sim (a velocidade cai antes de andar: g·t·(t+DT)/2).
 */
export function lobPitch(v: number, g: number, x: number, y: number): number {
  let p = DM.atan2(y, Math.max(1e-3, x));
  if (g <= 0 || x < 1e-3) return p;
  for (let i = 0; i < 6; i++) {
    const vx = v * DM.cos(p);
    if (vx < 1) return Math.PI / 4;
    const t = x / vx;
    p = DM.atan2(y + g * t * (t + DT) * 0.5, x);
  }
  return p;
}

/** Altura (m) do projétil sobre a saída depois de `x` m na horizontal, saindo com elevação `p` (mesmo passo da sim). */
export function lobHeight(v: number, g: number, p: number, x: number): number {
  const vx = v * DM.cos(p);
  if (vx < 1e-3) return -1e3;
  const t = x / vx;
  return DM.sin(p) * v * t - g * t * (t + DT) * 0.5;
}

const _bl: Ballistics = { speed: 0, gravity: 0, zero: 0 };
/**
 * Ângulos de tiro para a flecha (saindo de `bowMuzzle`) passar pelo ponto (tx, ty, tz): a boca do arco depende do
 * yaw, então itera. Com `draw` (>= 0), compensa a queda até a distância de zero da arma (flecha e virote passam no
 * ponto da mira até lá); mais longe, a compensação para no zero e o projétil cai abaixo da mira. Sem `draw`: reto.
 */
export function bowAimAt(k: Knight, tx: number, ty: number, tz: number, out: { yaw: number; pitch: number }, draw = -1) {
  const ch = k.body.pos[B.Chest];
  let yaw = DM.atan2(tx - ch.x, tz - ch.z);
  let m = bowMuzzle(k, yaw, _ah);
  if (DM.hypot(tx - ch.x, tz - ch.z) > 0.9) {
    for (let i = 0; i < 5; i++) { yaw = DM.atan2(tx - m.x, tz - m.z); m = bowMuzzle(k, yaw, _ah); }
  }
  out.yaw = yaw;
  const hx = DM.hypot(tx - m.x, tz - m.z), hy = ty - m.y;
  out.pitch = DM.atan2(hy, hx);
  if (draw >= 0) {
    const b = shotBallistics(k, draw, _bl);
    if (b.gravity > 0 && hx > 0.5) {
      const z = Math.min(hx, b.zero);
      out.pitch = lobPitch(b.speed, b.gravity, z, hy * z / hx);
    }
  }
  return out;
}

/** Flechas guardadas ao mesmo tempo (as mais velhas paradas somem primeiro). */
const MAX_ARROWS = 160;
const _a = v3(), _b = v3(), _d = v3(), _p = v3(), _l = v3(), _n = v3(), _seg = v3();
const _ss = { s: 0, t: 0 };
const _iq: Q4 = { x: 0, y: 0, z: 0, w: 1 };
const _ray: RayHit = { fraction: 0, bodyId: 0, point: v3() };

export class ArrowSystem {
  readonly list: Arrow[] = [];
  private nextId = 1;
  private readonly host: ArrowHost;

  constructor(host: ArrowHost) { this.host = host; }

  /** Solta uma flecha de `from` na direção (yaw, pitch) com tensão 0..1. */
  shoot(k: Knight, from: V3, yaw: number, pitch: number, draw: number, bolt = false, ember = false): Arrow {
    const sp = ember ? SPELL.ember.speed : bolt ? BOLT.speed : ARROW.speedMin + (ARROW.speedMax - ARROW.speedMin) * draw;
    const a = this.spawn(k, from, yaw, pitch, sp, bolt, ember);
    this.host.emit({ type: 'arrowShot', knight: k.id, arrow: a.id, pos: vCopy(v3(), a.pos), power: draw, bolt, ember: ember || undefined });
    return a;
  }

  private spawn(k: Knight, from: V3, yaw: number, pitch: number, sp: number, bolt: boolean, ember: boolean): Arrow {
    const cp = DM.cos(pitch);
    // encostado numa parede, a boca da arma (meio metro na frente do peito) pode cair dentro dela ou do outro lado:
    // o tiro nasce no ponto em que o caminho do peito até a boca bate na parede, e para nela no primeiro passo
    const ch = k.body.pos[B.Chest];
    vSet(_seg, from.x - ch.x, from.y - ch.y, from.z - ch.z);
    const wf = this.host.phys.rayStatic(ch, _seg);
    if (wf >= 0) {
      const back = Math.max(0, wf - 0.05 / Math.max(0.05, DM.hypot(_seg.x, _seg.y, _seg.z)));
      from = vSet(v3(), ch.x + _seg.x * back, ch.y + _seg.y * back, ch.z + _seg.z * back);
    }
    const a: Arrow = {
      id: this.nextId++, owner: k.id, state: 'fly', pos: vCopy(v3(), from), prev: vCopy(v3(), from),
      vel: v3(DM.sin(yaw) * cp * sp, DM.sin(pitch) * sp, DM.cos(yaw) * cp * sp), dir: v3(DM.sin(yaw) * cp, DM.sin(pitch), DM.cos(yaw) * cp),
      t: 0, knight: -1, horse: -1, bone: -1, local: v3(), localDir: v3(), skip: -1, bolt, ember,
    };
    // não herda o movimento de quem atira: andando ou a galope, a flecha vai para onde a mira aponta
    this.list.push(a);
    if (this.list.length > MAX_ARROWS) {
      const i = this.list.findIndex((x) => x.state !== 'fly' && !x.spear);
      this.list.splice(i >= 0 ? i : 0, 1);
    }
    return a;
  }

  /** Arremessa a lança `item` de `from` na direção (yaw, pitch). */
  throwSpear(k: Knight, from: V3, yaw: number, pitch: number, item: WeaponItem): Arrow {
    const a = this.spawn(k, from, yaw, pitch, SPEAR_THROW.speed, false, false);
    a.spear = item;
    return a;
  }

  step() {
    for (const a of this.list) {
      a.t += DT;
      if (a.state === 'fly') {
        if (a.ember && a.t > SPELL.ember.life) { this.burst(a, a.pos, 'air'); continue; }
        this.fly(a);
      }
      else if (a.state === 'ground') this.pickup(a);
      else if (a.state === 'body') {
        // a lança não fica espetada: cai pouco depois e dá para recolher
        if (a.spear && a.t > 1.2) this.drop(a, a.knight); else this.follow(a);
      }
      if (a.state !== 'fly' && a.t > (a.spear ? SPEAR_THROW.life : a.bolt ? BOLT.life : ARROW.life)) a.state = 'gone';
    }
    for (let i = this.list.length - 1; i >= 0; i--) if (this.list[i].state === 'gone') this.list.splice(i, 1);
  }

  private fly(a: Arrow) {
    vCopy(a.prev, a.pos);
    if (!a.ember) a.vel.y -= (a.spear ? SPEAR_THROW.gravity : a.bolt ? BOLT.gravity : ARROW.gravity) * DT;
    vSet(_seg, a.vel.x * DT, a.vel.y * DT, a.vel.z * DT);
    vSet(_b, a.pos.x + _seg.x, a.pos.y + _seg.y, a.pos.z + _seg.z);
    const sp = DM.hypot(a.vel.x, a.vel.y, a.vel.z);
    if (sp > 1e-3) vSet(a.dir, a.vel.x / sp, a.vel.y / sp, a.vel.z / sp);
    // mundo estático
    let best = 2, what: 'world' | 'knight' | 'horse' | 'shield' = 'world', bk: Knight | null = null, bb = -1, bh: Horse | null = null;
    const f = this.host.phys.rayStatic(a.pos, _seg, _ray);
    if (f >= 0) best = f;
    const owner = this.host.knights[a.owner];
    // cavaleiros (a lança já sem força só cai: não fere ninguém)
    const spent = !!a.spear && sp < 8;
    for (const k of spent ? [] : this.host.knights) {
      if (k.id === a.owner && a.t < 0.4) continue;
      if (k.id === a.skip) continue;
      const cx = k.pos.x - a.pos.x, cz = k.pos.z - a.pos.z;
      { const rr = DM.hypot(_seg.x, _seg.z) + 2.2; if (cx * cx + cz * cz > rr * rr) continue; }
      for (let bn = 0; bn < BONE_COUNT; bn++) {
        if (k.severed[bn]) continue;
        const bd = BONES[bn], bp = k.body.pos[bn], br = k.body.rot[bn];
        qRot(_a, br, bd.capA); _a.x += bp.x; _a.y += bp.y; _a.z += bp.z;
        qRot(_d, br, bd.capB); _d.x += bp.x; _d.y += bp.y; _d.z += bp.z;
        const r = bd.radius + PAD[k.eq.regionLayerName(bd.region)];
        const d2 = segSegDistSq(a.pos, _b, _a, _d, _ss);
        if (d2 < r * r && _ss.s < best) { best = _ss.s; what = 'knight'; bk = k; bb = bn; }
      }
      // escudo no braço: para a flecha/virote que chega pela face
      const sh = k.shieldUp();
      if (sh) {
        const steps = Math.max(4, Math.ceil(DM.hypot(_seg.x, _seg.y, _seg.z) / 0.04));
        const t = segmentInShield(sh.type, k.body.pos[B.HandL], k.body.rot[B.HandL], a.pos, _b, 0.005, steps);
        if (t >= 0 && t < best) { best = t; what = 'shield'; bk = k; }
      }
    }
    // cavalos (tronco e pescoço)
    for (const h of spent ? [] : this.host.horses ?? []) {
      if (h.state === 'dead' || (h.rider === a.owner && a.t < 0.4)) continue;
      // cavalo montado por um aliado: a flecha passa (como passa pelo aliado)
      if (h.rider >= 0 && h.rider !== a.owner && owner && this.host.knights[h.rider]?.isAlly(owner)) continue;
      const fx = DM.sin(h.yaw), fz = DM.cos(h.yaw), y = h.pos.y + h.rear * 0.4;
      vSet(_a, h.pos.x - fx * 0.8, y + 1.12, h.pos.z - fz * 0.8); vSet(_d, h.pos.x + fx * 0.55, y + 1.2 + h.rear * 0.3, h.pos.z + fz * 0.55);
      let d2 = segSegDistSq(a.pos, _b, _a, _d, _ss);
      if (d2 < 0.36 * 0.36 && _ss.s < best) { best = _ss.s; what = 'horse'; bh = h; }
      vSet(_a, h.pos.x + fx * 0.6, y + 1.35 + h.rear * 0.4, h.pos.z + fz * 0.6); vSet(_d, h.pos.x + fx * 1.05, y + 1.65 + h.rear * 0.5, h.pos.z + fz * 1.05);
      d2 = segSegDistSq(a.pos, _b, _a, _d, _ss);
      if (d2 < 0.18 * 0.18 && _ss.s < best) { best = _ss.s; what = 'horse'; bh = h; }
    }
    if (best > 1) { vCopy(a.pos, _b); if (a.pos.y < -50) a.state = 'gone'; return; }
    vSet(_p, a.pos.x + _seg.x * best, a.pos.y + _seg.y * best, a.pos.z + _seg.z * best);
    if (what === 'knight') this.hitKnight(a, bk!, bb, sp);
    else if (what === 'shield') this.hitShield(a, bk!, sp);
    else if (what === 'horse') this.hitHorse(a, bh!, sp);
    else this.hitWorld(a, sp);
  }

  /** A brasa estoura e some. */
  private burst(a: Arrow, at: V3, what: 'knight' | 'horse' | 'world' | 'air') {
    vCopy(a.pos, at);
    a.state = 'gone';
    this.host.emit({ type: 'emberBurst', arrow: a.id, pos: vCopy(v3(), at), what });
  }

  private hitWorld(a: Arrow, sp: number) {
    if (a.ember) { this.burst(a, _p, 'world'); return; }
    if (a.spear) {
      // rasante ou parede: bate e cai; de cima: crava
      if (a.dir.y > -0.15 && sp > 4) {
        vSet(a.pos, _p.x - a.dir.x * 0.08, _p.y - a.dir.y * 0.08, _p.z - a.dir.z * 0.08);
        vSet(a.vel, -a.vel.x * 0.12, 0, -a.vel.z * 0.12);
        this.host.emit({ type: 'arrowStick', arrow: a.id, pos: vCopy(v3(), _p), what: 'glance' });
        return;
      }
      a.state = 'ground'; a.t = 0;
      vSet(a.pos, _p.x + a.dir.x * 0.22, _p.y + a.dir.y * 0.22, _p.z + a.dir.z * 0.22);
      vCopy(a.prev, a.pos);
      this.host.emit({ type: 'arrowStick', arrow: a.id, pos: vCopy(v3(), _p), what: 'ground' });
      return;
    }
    vCopy(a.pos, _p);
    const rng = this.host.rng;
    // chão (raio mais vertical que a parede): crava; pedra/parede às vezes quebra
    const ground = a.dir.y < -0.35;
    if (rng.next() < (a.bolt ? BOLT.breakChance : ARROW.breakChance) * (ground ? 0.35 : 1.5) || sp < 6) {
      a.state = 'gone';
      this.host.emit({ type: 'arrowStick', arrow: a.id, pos: vCopy(v3(), _p), what: 'break' });
      return;
    }
    a.state = 'ground'; a.t = 0;
    // a ponta entra um pouco
    a.pos.x += a.dir.x * 0.06; a.pos.y += a.dir.y * 0.06; a.pos.z += a.dir.z * 0.06;
    this.host.emit({ type: 'arrowStick', arrow: a.id, pos: vCopy(v3(), _p), what: ground ? 'ground' : 'wall' });
  }

  private hitHorse(a: Arrow, h: Horse, sp: number) {
    const att = this.host.knights[a.owner];
    if (a.ember) {
      // o cavalo sente o fogo inteiro (não tem placa no corpo)
      this.host.emit({ type: 'horseHit', horse: h.id, attacker: att ? att.id : -1, pos: vCopy(v3(), _p), dir: vCopy(v3(), a.dir), damage: SPELL.ember.damage, kind: 'blunt' });
      h.hurt(SPELL.ember.damage, this.host.rng);
      this.burst(a, _p, 'horse');
      return;
    }
    const P = a.spear ? SPEAR_THROW : a.bolt ? BOLT : ARROW;
    const dmg = 26 * P.power / ARROW.power * clamp(DM.pow((sp * P.speedScale) / 7, 1.4), 0.2, 3);
    vCopy(a.pos, _p);
    if (a.spear) {
      // no cavalo a lança não fica: fere e cai
      this.host.emit({ type: 'horseHit', horse: h.id, attacker: att ? att.id : -1, pos: vCopy(v3(), _p), dir: vCopy(v3(), a.dir), damage: dmg, kind: 'thrust' });
      h.hurt(dmg, this.host.rng);
      vSet(a.vel, -a.vel.x * 0.08, 0, -a.vel.z * 0.08);
      return;
    }
    a.state = 'body'; a.horse = h.id; a.knight = -1; a.t = 0;
    // guarda o ponto no referencial do cavalo (yaw)
    const c = DM.cos(h.yaw), s = DM.sin(h.yaw), dx = _p.x - h.pos.x, dz = _p.z - h.pos.z;
    vSet(a.local, dx * c - dz * s, _p.y - h.pos.y, dx * s + dz * c);
    vSet(a.localDir, a.dir.x * c - a.dir.z * s, a.dir.y, a.dir.x * s + a.dir.z * c);
    this.host.emit({ type: 'horseHit', horse: h.id, attacker: att ? att.id : -1, pos: vCopy(v3(), _p), dir: vCopy(v3(), a.dir), damage: dmg, kind: 'thrust' });
    this.host.emit({ type: 'arrowStick', arrow: a.id, pos: vCopy(v3(), _p), what: 'horse' });
    h.hurt(dmg, this.host.rng);
  }

  private hitKnight(a: Arrow, v: Knight, bone: number, sp: number) {
    const att = this.host.knights[a.owner];
    const bd = BONES[bone], bp = v.body.pos[bone], br = v.body.rot[bone];
    // ponto na superfície: o mais perto do eixo do osso, empurrado até o raio
    qRot(_a, br, bd.capA); _a.x += bp.x; _a.y += bp.y; _a.z += bp.z;
    qRot(_d, br, bd.capB); _d.x += bp.x; _d.y += bp.y; _d.z += bp.z;
    segSegDistSq(_p, _p, _a, _d, _ss);
    vSet(_l, _a.x + (_d.x - _a.x) * _ss.t, _a.y + (_d.y - _a.y) * _ss.t, _a.z + (_d.z - _a.z) * _ss.t);
    vSet(_n, _p.x - _l.x, _p.y - _l.y, _p.z - _l.z);
    const nl = DM.hypot(_n.x, _n.y, _n.z);
    if (nl < 1e-4) vSet(_n, -a.dir.x, -a.dir.y, -a.dir.z); else { _n.x /= nl; _n.y /= nl; _n.z /= nl; }
    const region = bd.region;
    // ponto no referencial do osso (região, fresta)
    vSet(_l, _p.x - bp.x, _p.y - bp.y, _p.z - bp.z);
    qRot(_l, qConj(_iq, br), _l);
    const t = regionT(bone, _l);
    const angle = (DM.atan2(_l.x, _l.z) * 180) / Math.PI;
    const rng = this.host.rng;
    // rolando (quadros invulneráveis): passa por cima
    if (v.invulnerable || (att && v.isAlly(att))) { a.skip = v.id; vCopy(a.pos, _p); return; }
    if (a.ember) {
      if (!v.dead && att) emberStrike(this.host, att, v, bone, region, _p, a.dir, _n);
      this.burst(a, _p, 'knight');
      return;
    }
    if (a.spear) { this.spearHit(a, v, bone, t, angle, sp); return; }
    const P = a.bolt ? BOLT : ARROW;
    const res = computeStrike({
      kind: 'thrust', speed: sp * P.speedScale, weapon: null, quality: 'common', power: P.power, grip: 'normal',
      bone, region, t, angle, edge: 1, layers: v.eq.layersAt(region), roll: rng.next(), roll2: rng.next(),
      victimWeight: v.weight, closedHelmet: v.eq.helmetClosed(), pierce: a.bolt ? BOLT.pierce : 0,
    });
    // flecha não derruba nem empurra como uma lança
    // a ponta leve gasta a armadura bem menos que uma estocada de espada (sem isso 4 flechas que resvalam racham a couraça)
    for (const pc of res.pieces) pc.amount *= P.wear;
    res.balance *= a.bolt ? 0.6 : 0.35; res.stagger = false; res.impulse *= a.bolt ? 0.5 : 0.3; res.disarm = false; res.sever = false;
    // uma flecha não decepa nem mata de uma vez só (salvo na cabeça)
    if (region !== 'head') res.damage = Math.min(res.damage, P.maxDamage);
    else if (a.bolt && !res.gap && res.layer === 'plate') { res.damage = Math.min(res.damage, BOLT.headMax); res.critical = false; }
    const glance = !res.gap && res.layer === 'plate' && res.damage < 6;
    if (!v.dead && att && res.hit) applyStrike(this.host, att, v, bone, region, vCopy(v3(), _p), vCopy(v3(), a.dir), vCopy(v3(), _n), sp * P.speedScale, 'thrust', res, true, a.bolt ? 'bolt' : 'arrow');
    if (glance || !res.hit) {
      // resvala na placa: perde força e sai torta
      a.skip = v.id;
      vCopy(a.pos, _p);
      const vn = a.vel.x * _n.x + a.vel.y * _n.y + a.vel.z * _n.z;
      a.vel.x = (a.vel.x - 2 * vn * _n.x) * 0.25 + (rng.next() - 0.5) * 2;
      a.vel.y = (a.vel.y - 2 * vn * _n.y) * 0.25 + rng.next() * 1.5;
      a.vel.z = (a.vel.z - 2 * vn * _n.z) * 0.25 + (rng.next() - 0.5) * 2;
      this.host.emit({ type: 'arrowStick', arrow: a.id, pos: vCopy(v3(), _p), what: 'glance' });
      return;
    }
    // cravou: fica presa no osso
    a.state = 'body'; a.knight = v.id; a.bone = bone; a.t = 0;
    const depth = clamp(0.04 + res.damage * 0.003, 0.03, 0.14);
    vSet(_p, _p.x + a.dir.x * depth, _p.y + a.dir.y * depth, _p.z + a.dir.z * depth);
    vSet(_l, _p.x - bp.x, _p.y - bp.y, _p.z - bp.z);
    qRot(a.local, qConj(_iq, br), _l);
    qRot(a.localDir, _iq, a.dir);
    vCopy(a.pos, _p);
    this.host.emit({ type: 'arrowStick', arrow: a.id, pos: vCopy(v3(), _p), what: 'body' });
  }

  /** A lança arremessada acerta como uma estocada forte; placa boa ainda a desvia. */
  private spearHit(a: Arrow, v: Knight, bone: number, t: number, angle: number, sp: number) {
    const att = this.host.knights[a.owner], rng = this.host.rng, region = BONES[bone].region;
    const P = SPEAR_THROW;
    const res = computeStrike({
      kind: 'thrust', speed: sp * P.speedScale, weapon: 'spear', quality: a.spear!.quality, power: P.power, grip: 'normal',
      bone, region, t, angle, edge: 1, layers: v.eq.layersAt(region), roll: rng.next(), roll2: rng.next(),
      victimWeight: v.weight, closedHelmet: v.eq.helmetClosed(),
    });
    res.sever = false; res.disarm = false;
    if (!v.dead && att && res.hit) applyStrike(this.host, att, v, bone, region, vCopy(v3(), _p), vCopy(v3(), a.dir), vCopy(v3(), _n), sp * P.speedScale, 'thrust', res, true);
    vCopy(a.pos, _p);
    if (!res.hit || (!res.gap && res.layer === 'plate' && res.damage < 6)) {
      a.skip = v.id;
      vSet(a.vel, -a.vel.x * 0.1 + (rng.next() - 0.5) * 2, rng.next() * 1.5, -a.vel.z * 0.1 + (rng.next() - 0.5) * 2);
      this.host.emit({ type: 'arrowStick', arrow: a.id, pos: vCopy(v3(), _p), what: 'glance' });
      return;
    }
    a.state = 'body'; a.knight = v.id; a.bone = bone; a.t = 0;
    const bp = v.body.pos[bone], br = v.body.rot[bone];
    const depth = clamp(0.06 + res.damage * 0.003, 0.06, 0.2);
    vSet(_l, _p.x + a.dir.x * depth - bp.x, _p.y + a.dir.y * depth - bp.y, _p.z + a.dir.z * depth - bp.z);
    qRot(a.local, qConj(_iq, br), _l);
    qRot(a.localDir, _iq, a.dir);
    this.host.emit({ type: 'arrowStick', arrow: a.id, pos: vCopy(v3(), _p), what: 'body' });
  }

  /** A lança que estava espetada solta-se e cai. */
  private drop(a: Arrow, from: number) {
    a.state = 'fly'; a.t = 1; a.skip = from; a.knight = -1; a.bone = -1;
    // a ponta sai do corpo para não bater nele de novo na queda
    vSet(a.pos, a.pos.x - a.dir.x * 0.25, a.pos.y - a.dir.y * 0.25, a.pos.z - a.dir.z * 0.25);
    vSet(a.vel, -a.dir.x * 0.8, 0, -a.dir.z * 0.8);
  }

  /** Parou no escudo: crava na madeira/couro (fica presa à mão esquerda) ou resvala no aço; o escudo gasta. */
  private hitShield(a: Arrow, v: Knight, sp: number) {
    const sh = v.eq.shield!;
    const sd = SHIELDS[sh.type];
    const att = this.host.knights[a.owner];
    if (att && v.isAlly(att)) { a.skip = v.id; vCopy(a.pos, _p); return; }
    const pos = vCopy(v3(), _p);
    const broke = v.wearShield(a.spear ? SPEAR_THROW.shieldWear : a.ember ? sd.ember : a.bolt ? sd.bolt : sd.arrow, pos);
    this.host.emit({ type: 'clash', a: a.owner, b: v.id, pos: vCopy(v3(), pos), speed: sp * 0.3, parry: false, blocker: v.id, shield: shieldSound(sh) });
    if (a.ember) { this.burst(a, _p, 'knight'); return; }
    if (a.spear) { a.skip = v.id; vCopy(a.pos, _p); vSet(a.vel, -a.vel.x * 0.1, 1, -a.vel.z * 0.1); return; }
    if (broke || (sh.type === 'buckler' && sh.look === 0)) {
      // aço (ou o escudo que rachou): resvala e cai torta
      const rng = this.host.rng;
      a.skip = v.id; vCopy(a.pos, _p);
      a.vel.x = -a.vel.x * 0.15 + (rng.next() - 0.5) * 2; a.vel.y = rng.next() * 2; a.vel.z = -a.vel.z * 0.15 + (rng.next() - 0.5) * 2;
      this.host.emit({ type: 'arrowStick', arrow: a.id, pos, what: 'glance' });
      return;
    }
    // cravou no escudo: segue a mão esquerda
    const bp = v.body.pos[B.HandL], br = v.body.rot[B.HandL];
    a.state = 'body'; a.knight = v.id; a.bone = B.HandL; a.t = 0;
    vSet(_p, _p.x + a.dir.x * 0.05, _p.y + a.dir.y * 0.05, _p.z + a.dir.z * 0.05);
    vSet(_l, _p.x - bp.x, _p.y - bp.y, _p.z - bp.z);
    qRot(a.local, qConj(_iq, br), _l);
    qRot(a.localDir, qConj(_iq, br), a.dir);
    vCopy(a.pos, _p);
    this.host.emit({ type: 'arrowStick', arrow: a.id, pos, what: 'shield' });
  }

  /** Cravada: acompanha o osso (ou o cavalo); some se o osso foi decepado com ela. */
  private follow(a: Arrow) {
    if (a.knight >= 0) {
      const k = this.host.knights[a.knight];
      if (!k) { a.state = 'gone'; return; }
      const bp = k.body.pos[a.bone], br = k.body.rot[a.bone];
      vCopy(a.prev, a.pos);
      qRot(_l, br, a.local); vSet(a.pos, bp.x + _l.x, bp.y + _l.y, bp.z + _l.z);
      qRot(a.dir, br, a.localDir);
    } else if (a.horse >= 0) {
      const h = (this.host.horses ?? []).find((x) => x.id === a.horse);
      if (!h) { a.state = 'gone'; return; }
      const c = DM.cos(h.yaw), s = DM.sin(h.yaw);
      vCopy(a.prev, a.pos);
      vSet(a.pos, h.pos.x + a.local.x * c + a.local.z * s, h.pos.y + a.local.y, h.pos.z - a.local.x * s + a.local.z * c);
      vSet(a.dir, a.localDir.x * c + a.localDir.z * s, a.localDir.y, -a.localDir.x * s + a.localDir.z * c);
    }
  }

  /** No chão: quem tem arco (flecha) ou besta (virote) e passa por cima recolhe. */
  private pickup(a: Arrow) {
    vCopy(a.prev, a.pos);
    if (a.t < 0.5) return;
    if (a.spear) { this.pickupSpear(a); return; }
    const P = a.bolt ? BOLT : ARROW;
    for (const k of this.host.knights) {
      if (k.dead || k.state !== 'stand') continue;
      if (a.bolt ? k.eq.bolts >= BOLT.max || !hasCrossbow(k.eq) : k.eq.arrows >= ARROW.max || !hasBow(k.eq)) continue;
      const dx = k.pos.x - a.pos.x, dz = k.pos.z - a.pos.z;
      if (dx * dx + dz * dz > P.pickup * P.pickup || Math.abs(k.pos.y - a.pos.y) > 1.6) continue;
      if (a.bolt) k.eq.bolts++; else k.eq.arrows++;
      a.state = 'gone';
      this.host.emit({ type: 'arrowPickup', knight: k.id, n: 1 });
      return;
    }
  }

  /** Lança no chão: volta para quem a arremessou (morto o dono, fica com quem passar desarmado). Senão o alvo a
   *  embolsava assim que ela caía aos pés dele. */
  private pickupSpear(a: Arrow) {
    const r = SPEAR_THROW.pickup;
    const owner = this.host.knights[a.owner];
    for (const k of this.host.knights) {
      if (k.dead || k.state !== 'stand') continue;
      if (k.id !== a.owner && !(owner?.dead && k.eq.active < 0)) continue;
      const slot = k.eq.swords.indexOf(null);
      if (slot < 0) continue;
      const dx = k.pos.x - a.pos.x, dz = k.pos.z - a.pos.z;
      if (dx * dx + dz * dz > r * r || Math.abs(k.pos.y - a.pos.y) > 2.6) continue;
      k.eq.swords[slot] = a.spear!;
      if (k.combat.act === 'none' || k.eq.active < 0) { if (!k.selectWeapon(slot)) k.gearVersion++; }
      else k.gearVersion++;
      a.state = 'gone';
      this.host.emit({ type: 'pickup', knight: k.id, item: WEAPONS[a.spear!.type].name });
      return;
    }
  }
}

