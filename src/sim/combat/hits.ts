// Contato da espada, resolvido depois do passo físico (a física já faz a lâmina bater e resvalar de verdade):
// 1) lâmina contra lâmina (bloqueio, parry, choque), 2) lâmina contra corpo (dano por região e camada),
// 3) chute. A velocidade do golpe é a do ponto da lâmina relativo ao osso atingido, medida pelo movimento real.
import { DT } from '../constants.ts';
import { clamp, qConj, qRot, segSegDistSq, v3, vCopy, vDot, vLen, vNorm, vSet, type V3 } from '../math.ts';
import { B, BONES, BONE_COUNT, GRIP_LOCAL, REGIONS, type Region } from '../skeleton.ts';
import { BASH, SHIELDS, WEAPONS } from '../data.ts';
import { segmentInShield, shieldSound } from '../knight/shield.ts';
import type { ShieldItem } from '../knight/equipment.ts';
import { BLADE_START, GUARD_Z } from '../knight/ragdoll.ts';
import type { Knight } from '../knight/knight.ts';
import type { Horse } from '../horse.ts';
import type { SimEvent, StrikeKind } from '../events.ts';
import type { Rng } from '../rng.ts';
import { computeStrike, DMG, type StrikeResult } from './damage.ts';
import { DM } from '../dmath.ts';

/** Pontos de amostragem da lâmina (ao longo do gume) + guarda + pomo. */
const N_BLADE = 8;
/** Ids de cavalo na lista de vítimas do golpe (não colidem com ids de cavaleiro). */
const HORSE_ID0 = 10000;
const _hA = v3(), _hB = v3(), _hC = v3(), _hD = v3();
/** Golpe que pega com o cabo de uma arma de haste (fração da força). */
export const HAFT_POWER = 0.35;
/** folga (m) somada ao raio do corpo nos cortes de verdade (a estocada fica precisa: é ela que acha as frestas) */
export const HIT_SLACK = 0.05;
/** folga da estocada e do mordschlag: a física (contato especulativo, ~2 cm) para a ponta um pouco antes da carne,
 *  e sem isto a estocada que encosta de verdade num alvo sem placa não contava. Pequena: o ponto de contato (e as
 *  frestas) continua sendo o da superfície. */
export const THRUST_SLACK = 0.025;
const N_PTS = N_BLADE + 2;
const IDX_GUARD = N_BLADE, IDX_POMMEL = N_BLADE + 1;

interface Blade {
  ok: boolean;
  /** pontos em mundo, agora e no passo anterior */
  cur: V3[]; prev: V3[];
  /** velocidade de cada ponto no passo anterior (antes de a física frear no contato) */
  spd: Float32Array; lastSpd: Float32Array;
  maxSpd: number;
  dir: V3; edge: V3;
  reversed: boolean;
}

export interface HitHost {
  knights: Knight[];
  horses?: Horse[];
  rng: Rng;
  emit(e: SimEvent): void;
}

const newBlade = (): Blade => ({
  ok: false, cur: Array.from({ length: N_PTS }, () => v3()), prev: Array.from({ length: N_PTS }, () => v3()),
  spd: new Float32Array(N_PTS), lastSpd: new Float32Array(N_PTS), maxSpd: 0, dir: v3(), edge: v3(), reversed: false,
});

const _ss = { s: 0, t: 0 };
const _a = v3(), _b = v3(), _p = v3(), _q = v3(), _v = v3(), _n = v3(), _l = v3(), _vb = v3(), _ax = v3();
const _iq = { x: 0, y: 0, z: 0, w: 1 };
const _pa = v3(), _pb = v3(), _qa = v3(), _qb = v3();

/** z de cada ponto da lâmina no osso da mão, por arma (calculado uma vez). Lido de um Float64Array: com as
 *  constantes importadas (GUARD_Z) misturadas às contas no laço, o V8 guardava z como objeto a cada ponto. */
const zsCache = new Map<object, Float64Array>();
function bladeZs(wt: (typeof WEAPONS)[keyof typeof WEAPONS]): Float64Array {
  let zs = zsCache.get(wt);
  if (!zs) {
    zs = new Float64Array(N_PTS);
    for (let i = 0; i < N_PTS; i++) zs[i] = i < N_BLADE ? BLADE_START + (wt.bladeLength * (i + 1)) / N_BLADE : i === IDX_GUARD ? GUARD_Z : -wt.gripLength + 0.02;
    zsCache.set(wt, zs);
  }
  return zs;
}
/** Pontos da lâmina (agora e no passo anterior) a partir da mão H. */
function bladePoints(bl: Blade, k: Knight, H: number, wt: (typeof WEAPONS)[keyof typeof WEAPONS], rev: boolean) {
  const S = wt.bladeLength - 0.13;
  // besta: girada 180° em X na mão (ver handSwordShape)
  const flip = wt.head === 'crossbow';
  const rc = k.body.rot[H], pc = k.body.pos[H], rp = k.prevBody.rot[H], pp = k.prevBody.pos[H];
  const zs = bladeZs(wt);
  for (let i = 0; i < N_PTS; i++) {
    const z = zs[i];
    _l.x = GRIP_LOCAL.x; _l.y = GRIP_LOCAL.y; _l.z = GRIP_LOCAL.z + (rev ? S - z : flip ? -z : z);
    qRot(_p, rc, _l);
    const c = bl.cur[i]; c.x = _p.x + pc.x; c.y = _p.y + pc.y; c.z = _p.z + pc.z;
    qRot(_p, rp, _l);
    const q = bl.prev[i]; q.x = _p.x + pp.x; q.y = _p.y + pp.y; q.z = _p.z + pp.z;
  }
}
/** Velocidade de cada ponto (o mesmo que DM.hypot / DT) e a maior, com a do passo anterior. */
function bladeSpeeds(bl: Blade, wasOk: boolean) {
  let mx = 0;
  for (let i = 0; i < N_PTS; i++) {
    const c = bl.cur[i], p = bl.prev[i];
    const dx = c.x - p.x, dy = c.y - p.y, dz = c.z - p.z;
    const s = wasOk ? Math.sqrt(dx * dx + dy * dy + dz * dz) / DT : 0;
    bl.spd[i] = s;
    if (s > mx) mx = s;
    if (bl.lastSpd[i] > mx) mx = bl.lastSpd[i];
  }
  bl.maxSpd = mx;
}

/** Distância extra da armadura sobre a cápsula de carne. */
export const PAD = { plate: 0.035, mail: 0.022, gambeson: 0.016 } as const;

/** Posição normalizada (t) ao longo da região, a partir do ponto local do osso. Mesma convenção das frestas em armor.json. */
export function regionT(bone: number, l: V3): number {
  switch (bone) {
    case B.Pelvis: return clamp((l.y + 0.15) / 0.27, 0, 1);
    case B.Abdomen: return clamp((l.y + 0.02) / 0.24, 0, 1) * 0.45;
    case B.Chest: return 0.45 + clamp(l.y / 0.25, 0, 1) * 0.55;
    case B.Neck: return clamp(l.y / 0.13, 0, 1);
    case B.Head: return clamp((l.y + 0.03) / 0.27, 0, 1);
    case B.FootR: case B.FootL: return clamp((l.z + 0.075) / 0.25, 0, 1);
    default: {
      const b = BONES[bone];
      return clamp(-l.y / (Math.abs(b.capB.y) + b.radius), 0, 1);
    }
  }
}

export class HitSystem {
  private readonly host: HitHost;
  private blades: Blade[] = [];
  private pads: { ver: number; pad: Float32Array }[] = [];
  /** cooldown de choque por par de cavaleiros */
  private clashCd = new Map<number, number>();
  /** Golpes do passo: aplicados juntos depois de todos os contatos (golpes simultâneos valem para os dois lados). */
  private pending: Parameters<typeof applyStrike>[] = [];
  /** Depuração: chamado a cada contato lâmina-corpo com a geometria (calibração da IA e testes). */
  debug: ((info: { attacker: number; victim: number; bone: number; t: number; angle: number; kind: StrikeKind; speed: number }) => void) | null = null;

  constructor(host: HitHost) { this.host = host; }

  /** Lâmina de um cavaleiro (para render/IA/testes). */
  blade(id: number): Blade | undefined { return this.blades[id]; }

  step() {
    const ks = this.host.knights;
    while (this.blades.length < ks.length) this.blades.push(newBlade());
    for (const [k, c] of this.clashCd) { if (c <= DT) this.clashCd.delete(k); else this.clashCd.set(k, c - DT); }
    for (const k of ks) this.updateBlade(k);
    // 1) lâmina contra lâmina
    for (let i = 0; i < ks.length; i++) for (let j = i + 1; j < ks.length; j++) this.clash(ks[i], ks[j]);
    // 2) lâmina contra corpo, 3) chute
    for (const a of ks) {
      if (a.dead) continue;
      for (const v of ks) {
        if (v === a || v.dead || v.invulnerable || a.isAlly(v)) continue;
        if (a.distanceTo(v) > 3.4) continue;
        this.bladeHit(a, v);
        this.kickHit(a, v);
      }
      // 4) lâmina contra cavalo
      if (this.host.horses) for (const h of this.host.horses) if (!h.dead && h.id !== a.mount) this.horseHit(a, h);
    }
    for (const args of this.pending) if (!args[2].dead) applyStrike(...args);
    this.pending.length = 0;
    for (const b of this.blades) b.lastSpd.set(b.spd);
  }

  // ---------------------------------------------------------------- lâmina
  private updateBlade(k: Knight) {
    const bl = this.blades[k.id];
    const w = k.eq.weapon;
    if (!w || k.dead || k.severed[B.HandR]) { bl.ok = false; bl.maxSpd = 0; bl.spd.fill(0); return; }
    const wt = WEAPONS[w.type];
    // arco: na mão esquerda (ver animator, bowLeft)
    const H = k.anim.bowLeft ? B.HandL : B.HandR;
    const rev = k.combat.grip === 'mordschlag';
    const wasOk = bl.ok;
    // (em partes: esta função roda 16 vezes por passo e, inteira, passava do quanto o V8 embute; números soltos
    // entre funções não embutidas viram objetos no heap)
    bladePoints(bl, k, H, wt, rev);
    bladeSpeeds(bl, wasOk);
    qRot(bl.dir, k.body.rot[H], vSet(_l, 0, 0, rev ? -1 : 1));
    qRot(bl.edge, k.body.rot[H], vSet(_l, 0, -1, 0));
    bl.reversed = rev;
    bl.ok = true;
  }


  // ---------------------------------------------------------------- choque de lâminas
  private clash(a: Knight, b: Knight) {
    const A = this.blades[a.id], Bb = this.blades[b.id];
    if (!A.ok || !Bb.ok || a.dead || b.dead || a.isAlly(b)) return;
    if (a.distanceTo(b) > 3.2) return;
    if (A.maxSpd < 2 && Bb.maxSpd < 2) return;
    const key = a.id * 256 + b.id;
    if (this.clashCd.has(key)) return;
    // segmento guarda→ponta, agora e no meio do passo
    let hit = false, sa = 0, sb = 0;
    for (const f of [1, 0.5]) {
      lerpP(_pa, A.prev[IDX_GUARD], A.cur[IDX_GUARD], f); lerpP(_pb, A.prev[N_BLADE - 1], A.cur[N_BLADE - 1], f);
      lerpP(_qa, Bb.prev[IDX_GUARD], Bb.cur[IDX_GUARD], f); lerpP(_qb, Bb.prev[N_BLADE - 1], Bb.cur[N_BLADE - 1], f);
      const d2 = segSegDistSq(_pa, _pb, _qa, _qb, _ss);
      if (d2 < 0.045 * 0.045) { hit = true; sa = _ss.s; sb = _ss.t; break; }
    }
    if (!hit) return;
    // velocidade de cada lâmina no ponto de contato
    const va = bladeSpeedAt(A, sa), vb = bladeSpeedAt(Bb, sb);
    if (Math.max(va, vb) < 2.5) return;
    this.clashCd.set(key, 0.25);
    lerpP(_p, _pa, _pb, sa);
    const pos = vCopy(v3(), _p);
    const ca = a.combat, cb = b.combat;
    const aStrike = ca.striking, bStrike = cb.striking;
    const emit = (e: SimEvent) => this.host.emit(e);
    // o golpe que bateu na lâmina não acerta o corpo no mesmo instante
    ca.pairCooldown.set(b.id, 0.35); cb.pairCooldown.set(a.id, 0.35);
    if (aStrike) ca.hitVictims.add(b.id);
    if (bStrike) cb.hitVictims.add(a.id);
    if (aStrike && bStrike) {
      // os dois golpes se encontram: amarram e voltam
      ca.recoil(0.3); cb.recoil(0.3);
      ca.hitstop = cb.hitstop = 0.06;
      a.useStamina(5); b.useStamina(5);
      emit({ type: 'clash', a: a.id, b: b.id, pos, speed: va + vb, parry: false, blocker: -1 });
      return;
    }
    if (!aStrike && !bStrike) {
      // lâminas se tocando (guarda contra guarda)
      if (va + vb > 4) emit({ type: 'clash', a: a.id, b: b.id, pos, speed: va + vb, parry: false, blocker: -1 });
      return;
    }
    const att = aStrike ? a : b, def = aStrike ? b : a;
    this.defend(att, def, pos, aStrike ? va : vb);
  }

  /** O golpe de `att` parou na lâmina (ou no escudo `sh`) de `def`: parry (guarda apertada em cima da hora) ou bloqueio. */
  private defend(att: Knight, def: Knight, pos: V3, sAtt: number, sh: ShieldItem | null = null) {
    const emit = (e: SimEvent) => this.host.emit(e);
    const ca = att.combat, cd = def.combat;
    const src = dirTo(_v, def, att);
    const sd = sh ? SHIELDS[sh.type] : null, snd = sh ? shieldSound(sh) : undefined;
    // o escudo gasta com o golpe (velocidade x massa da arma); rachando, o que sobrou do golpe não entra (o braço cede)
    if (sh && sd) def.wearShield(sAtt * WEAPONS[att.eq.weapon!.type].mass * sd.wear * ca.power, pos);
    if (cd.guard && cd.guardT < DMG.parry.window * (sd ? sd.parryMul : 1)) {
      // parry: o golpe é desviado e quem defendeu ganha a janela de contra-ataque. Em cima da hora = perfeito:
      // o atacante fica mais tempo aberto, perde vigor e equilíbrio, e o contra-golpe sai mais forte.
      const perfect = cd.guardT < DMG.parry.perfect;
      ca.parried(perfect);
      cd.riposte = perfect ? DMG.parry.ripostePerfect : DMG.parry.riposte;
      cd.ripPower = perfect ? DMG.parry.ripostePowerPerfect : DMG.parry.ripostePower;
      def.useStamina(3);
      ca.hitstop = cd.hitstop = perfect ? 0.13 : 0.09;
      if (perfect) {
        att.useStamina(DMG.parry.perfectStamina);
        att.balance -= DMG.parry.perfectBalance;
        att.hitReact(vSet(_vb, -src.x, 0, -src.z), 0.7);
      }
      emit({ type: 'parry', knight: def.id, victim: att.id, pos, perfect });
      emit({ type: 'clash', a: att.id, b: def.id, pos, speed: sAtt, parry: true, blocker: def.id, shield: snd });
      return;
    }
    // bloqueio: custa vigor proporcional à força do golpe; sem vigor a guarda quebra
    const wt = WEAPONS[att.eq.weapon!.type];
    const cost = (DMG.block.base + sAtt * wt.mass * DMG.block.perImpulse * ca.power * (cd.guard ? 1 : 1.4)) * (sd ? sd.blockStamina : 1);
    ca.recoil(DMG.block.recoil);
    ca.hitstop = 0.06; cd.hitstop = 0.05;
    def.useStamina(cost);
    def.hitReact(src, 0.35);
    if (def.stamina <= 0.5) {
      def.stagger(0.9, src);
      def.balance -= 35;
      cd.guardBreak = 0.8;
    } else if (!cd.guard) def.balance -= 8;
    emit({ type: 'clash', a: att.id, b: def.id, pos, speed: sAtt, parry: false, blocker: def.id, shield: snd });
  }

  /** A lâmina de `a` passou pelo escudo de `v` neste passo? (pontos da lâmina, do quadro anterior ao atual) */
  private shieldContact(a: Knight, v: Knight): ShieldItem | null {
    const sh = v.shieldUp();
    if (!sh) return null;
    const bl = this.blades[a.id];
    const hp = v.body.pos[B.HandL], hr = v.body.rot[B.HandL];
    for (let i = 0; i <= IDX_GUARD; i++) {
      if (bl.reversed && i < N_BLADE) continue;
      const t = segmentInShield(sh.type, hp, hr, bl.prev[i], bl.cur[i], 0.03, 4);
      if (t >= 0) { lerpP(_p, bl.prev[i], bl.cur[i], t); return sh; }
    }
    return null;
  }

  /** O golpe de `a` parou no escudo de `v` (o ponto de contato está em _p). */
  private shieldBlock(a: Knight, v: Knight, sh: ShieldItem) {
    const c = a.combat, bl = this.blades[a.id];
    c.hitVictims.add(v.id);
    c.pairCooldown.set(v.id, 0.35); v.combat.pairCooldown.set(a.id, 0.35);
    this.clashCd.set(Math.min(a.id, v.id) * 256 + Math.max(a.id, v.id), 0.25);
    this.defend(a, v, vCopy(v3(), _p), Math.max(bl.maxSpd, 3), sh);
  }

  /** A guarda que leu o golpe apanha a lâmina antes do corpo (o fantasma da guarda já está na linha; a física às
   *  vezes deixa a lâmina passar por centímetros). Devolve true se o golpe parou na guarda. */
  private intercept(a: Knight, v: Knight): boolean {
    const ab = this.blades[a.id], vb = this.blades[v.id];
    if (!vb.ok || !v.combat.covers(a)) return false;
    // ponto de contato: o mais perto entre as duas lâminas
    segSegDistSq(ab.cur[IDX_GUARD], ab.cur[N_BLADE - 1], vb.cur[IDX_GUARD], vb.cur[N_BLADE - 1], _ss);
    lerpP(_pa, ab.cur[IDX_GUARD], ab.cur[N_BLADE - 1], _ss.s);
    lerpP(_pb, vb.cur[IDX_GUARD], vb.cur[N_BLADE - 1], _ss.t);
    const pos = v3((_pa.x + _pb.x) / 2, (_pa.y + _pb.y) / 2, (_pa.z + _pb.z) / 2);
    const c = a.combat;
    c.hitVictims.add(v.id);
    c.pairCooldown.set(v.id, 0.35); v.combat.pairCooldown.set(a.id, 0.35);
    this.clashCd.set(Math.min(a.id, v.id) * 256 + Math.max(a.id, v.id), 0.25);
    this.defend(a, v, pos, Math.max(bladeSpeedAt(ab, _ss.s), 3));
    return true;
  }

  // ---------------------------------------------------------------- lâmina contra corpo
  private bladeHit(a: Knight, v: Knight) {
    const bl = this.blades[a.id];
    if (!bl.ok || bl.maxSpd < 2.5) return;
    const c = a.combat;
    // agarrados: a lâmina de um encostada no outro não conta (o pomo do agarrão é resolvido em grapple.ts)
    if (c.holdId === v.id || (c.act === 'hold' && c.phase !== 'wind' && v.state === 'stand' && a.distanceTo(v) < 1.2)) return;
    const striking = c.striking || (c.act === 'thrust' && c.phase === 'recover' && c.t < 0.05);
    if (striking && c.hitVictims.has(v.id)) return;
    if (!striking && (c.pairCooldown.has(v.id) || bl.maxSpd < DMG.incidental.minSpeed || c.phase === 'wind' || c.act === 'parried')) return;
    // a volta do mesmo golpe não acerta de novo quem ele já acertou (ou quem o aparou)
    if (!striking && c.phase === 'recover' && (c.act === 'cut' || c.act === 'thrust' || c.act === 'mord') && c.hitVictims.has(v.id)) return;
    // escudo: a lâmina que passa pela face do escudo para ali (golpe bloqueado; encostar sem golpe não fere)
    const sh = this.shieldContact(a, v);
    if (sh) { if (striking) this.shieldBlock(a, v, sh); return; }
    const pads = this.padsFor(v);
    let best = -1, bestBone = -1, bestScore = 0, bestS = 0, bestT = 0;
    for (let b = 0; b < BONE_COUNT; b++) {
      if (v.severed[b]) continue;
      const bd = BONES[b];
      const bp = v.body.pos[b], br = v.body.rot[b];
      qRot(_a, br, bd.capA); _a.x += bp.x; _a.y += bp.y; _a.z += bp.z;
      qRot(_b, br, bd.capB); _b.x += bp.x; _b.y += bp.y; _b.z += bp.z;
      // golpe de verdade (não o encostar da lâmina): um pouco de folga para o acerto não depender de milímetros
      const r = bd.radius + pads[b] + (striking ? (c.act === 'cut' ? HIT_SLACK : THRUST_SLACK) : 0);
      for (let i = 0; i < N_PTS; i++) {
        // mordschlag: só guarda e pomo batem; no normal o pomo só bate se a lâmina estiver parada
        if (bl.reversed && i < N_BLADE) continue;
        const d2 = segSegDistSq(bl.prev[i], bl.cur[i], _a, _b, _ss);
        if (d2 > r * r) continue;
        const sp = Math.max(bl.spd[i], bl.lastSpd[i] * 0.9);
        // ponta prefere estocada; entre pontos parecidos, o mais rápido
        const score = sp * (i === N_BLADE - 1 && c.act === 'thrust' ? 1.25 : 1);
        if (score > bestScore) { bestScore = score; best = i; bestBone = b; bestS = _ss.s; bestT = _ss.t; }
      }
    }
    if (best < 0) return;
    if (striking && this.intercept(a, v)) return;
    const b = bestBone, bd = BONES[b];
    // geometria do contato
    const bp = v.body.pos[b], br = v.body.rot[b];
    qRot(_a, br, bd.capA); _a.x += bp.x; _a.y += bp.y; _a.z += bp.z;
    qRot(_b, br, bd.capB); _b.x += bp.x; _b.y += bp.y; _b.z += bp.z;
    lerpP(_ax, _a, _b, bestT);
    lerpP(_p, bl.prev[best], bl.cur[best], bestS);
    // velocidade relativa ao osso atingido
    vSet(_v, (bl.cur[best].x - bl.prev[best].x) / DT, (bl.cur[best].y - bl.prev[best].y) / DT, (bl.cur[best].z - bl.prev[best].z) / DT);
    vSet(_vb, (v.body.pos[b].x - v.prevBody.pos[b].x) / DT, (v.body.pos[b].y - v.prevBody.pos[b].y) / DT, (v.body.pos[b].z - v.prevBody.pos[b].z) / DT);
    _v.x -= _vb.x; _v.y -= _vb.y; _v.z -= _vb.z;
    let speed = vLen(_v);
    const prevS = bl.lastSpd[best] * 0.9;
    if (prevS > speed) { if (speed > 1e-4) { const f = prevS / speed; _v.x *= f; _v.y *= f; _v.z *= f; } speed = prevS; }
    if (speed < 1e-3) return;
    const vd = vNorm(v3(), _v);
    // normal e ponto na superfície
    vSet(_n, _p.x - _ax.x, _p.y - _ax.y, _p.z - _ax.z);
    if (vLen(_n) < 1e-4) vSet(_n, -vd.x, -vd.y, -vd.z);
    vNorm(_n, _n);
    const r = bd.radius + pads[b];
    const pos = v3(_ax.x + _n.x * r, _ax.y + _n.y * r, _ax.z + _n.z * r);
    // tipo de golpe
    let kind: StrikeKind;
    if (best === IDX_GUARD || best === IDX_POMMEL) kind = 'blunt';
    else if (best >= N_BLADE - 2 && vDot(vd, bl.dir) > 0.6) kind = 'thrust';
    else kind = 'cut';
    // armas de haste: o cabo é pau (pancada fraca); a cabeça da maça só amassa
    const wt0 = WEAPONS[a.eq.weapon!.type];
    let powerMul = 1;
    if (wt0.head && best < N_BLADE) {
      if ((best + 1) / N_BLADE < (wt0.headFrom ?? 0.8)) { kind = 'blunt'; powerMul = HAFT_POWER; }
      else if (wt0.head === 'mace' || wt0.head === 'bow' || wt0.head === 'crossbow' || wt0.head === 'staff') kind = 'blunt';
    }
    // gume: componente do movimento perpendicular à lâmina alinhada ao fio
    const along = vDot(vd, bl.dir);
    vSet(_q, vd.x - bl.dir.x * along, vd.y - bl.dir.y * along, vd.z - bl.dir.z * along);
    const ql = vLen(_q);
    let edge = ql > 1e-4 ? Math.abs(vDot(_q, bl.edge)) / ql : 0;
    // golpe intencional: o pulso corrige o gume (a trajetória física diverge um pouco do fantasma no pico)
    if (striking && c.act === 'cut') edge = Math.max(edge, DMG.edge.strikeMin);
    // ponto no referencial do osso
    vSet(_l, pos.x - bp.x, pos.y - bp.y, pos.z - bp.z);
    qRot(_l, qConj(_iq, br), _l);
    const t = regionT(b, _l);
    const angle = (DM.atan2(_l.x, _l.z) * 180) / Math.PI;
    const region = bd.region;
    const w = a.eq.weapon!;
    const rng = this.host.rng;
    this.debug?.({ attacker: a.id, victim: v.id, bone: b, t, angle, kind, speed });
    const res = computeStrike({
      kind, speed, weapon: w.type, quality: w.quality, power: (striking ? c.power : DMG.incidental.power) * powerMul, grip: c.grip,
      bone: b, region, t, angle, edge, layers: v.eq.layersAt(region), roll: rng.next(), roll2: rng.next(),
      victimWeight: v.weight, closedHelmet: v.eq.helmetClosed(),
    });
    if (!res.hit) return;
    if (striking) c.hitVictims.add(v.id);
    c.pairCooldown.set(v.id, 0.4);
    const finalKind: StrikeKind = kind === 'cut' && edge < 0.45 ? 'blunt' : kind;
    this.pending.push([this.host, a, v, b, region, pos, vd, vCopy(v3(), _n), speed, finalKind, res]);
  }

  // ---------------------------------------------------------------- cavalo
  /** Corpo (tronco) e pescoço do cavalo como cápsulas; só golpes intencionais ferem o cavalo. */
  private horseHit(a: Knight, h: Horse) {
    const bl = this.blades[a.id];
    const c = a.combat;
    if (!bl.ok || !c.striking || bl.maxSpd < 4 || c.hitVictims.has(HORSE_ID0 + h.id)) return;
    // o cavalo de um aliado não é alvo (como a flecha, que passa por ele)
    if (h.rider >= 0 && this.host.knights[h.rider]?.isAlly(a)) return;
    const dx = h.pos.x - a.pos.x, dz = h.pos.z - a.pos.z;
    if (dx * dx + dz * dz > 4.5 * 4.5) return;
    const fx = DM.sin(h.yaw), fz = DM.cos(h.yaw), y = h.pos.y + h.rear * 0.4;
    // tronco (de trás para a frente) e pescoço com a cabeça
    vSet(_hA, h.pos.x - fx * 0.8, y + 1.12, h.pos.z - fz * 0.8); vSet(_hB, h.pos.x + fx * 0.55, y + 1.2 + h.rear * 0.3, h.pos.z + fz * 0.55);
    vSet(_hC, h.pos.x + fx * 0.6, y + 1.35 + h.rear * 0.4, h.pos.z + fz * 0.6); vSet(_hD, h.pos.x + fx * 1.05, y + 1.65 + h.rear * 0.5, h.pos.z + fz * 1.05);
    let best = -1, bestSp = 0, bs = 0, neck = false;
    for (let i = 0; i < N_PTS; i++) {
      const sp = bl.spd[i];
      if (sp < 3) continue;
      const d1 = segSegDistSq(bl.prev[i], bl.cur[i], _hA, _hB, _ss);
      const s1 = _ss.s;
      if (d1 < 0.4 * 0.4 && sp > bestSp) { best = i; bestSp = sp; bs = s1; neck = false; }
      const d2 = segSegDistSq(bl.prev[i], bl.cur[i], _hC, _hD, _ss);
      if (d2 < 0.2 * 0.2 && sp > bestSp) { best = i; bestSp = sp; bs = _ss.s; neck = true; }
    }
    if (best < 0) return;
    const wt = WEAPONS[a.eq.weapon!.type];
    lerpP(_p, bl.prev[best], bl.cur[best], bs);
    vSet(_v, bl.cur[best].x - bl.prev[best].x, bl.cur[best].y - bl.prev[best].y, bl.cur[best].z - bl.prev[best].z);
    const vd = vNorm(v3(), _v);
    let kind: StrikeKind = best >= N_BLADE ? 'blunt' : best >= N_BLADE - 2 && vDot(vd, bl.dir) > 0.6 ? 'thrust' : 'cut';
    let mul = kind === 'cut' ? wt.cut : kind === 'thrust' ? wt.thrust : wt.blunt;
    if (wt.head && best < N_BLADE) {
      if ((best + 1) / N_BLADE < (wt.headFrom ?? 0.8)) { kind = 'blunt'; mul = wt.blunt * HAFT_POWER; }
      else if (wt.head === 'mace' || wt.head === 'bow' || wt.head === 'crossbow' || wt.head === 'staff') { kind = 'blunt'; mul = wt.blunt; }
    }
    const base = kind === 'thrust' ? 30 : kind === 'cut' ? 26 : 18;
    const dmg = base * Math.max(0.2, mul) * clamp(DM.pow(bestSp / 11, 1.3), 0.25, 2.6) * c.power * (neck ? 1.35 : 1);
    c.hitVictims.add(HORSE_ID0 + h.id);
    c.hitstop = Math.max(c.hitstop, clamp(0.035 + dmg * 0.002, 0.035, 0.1));
    this.host.emit({ type: 'horseHit', horse: h.id, attacker: a.id, pos: vCopy(v3(), _p), dir: vd, damage: dmg, kind });
    h.hurt(dmg, this.host.rng);
  }

  // ---------------------------------------------------------------- golpe de escudo
  /** O escudo bate em quem está mais perto à frente: pancada que empurra, desequilibra e quebra a guarda. */
  shieldBash(a: Knight) {
    const sh = a.eq.shield;
    if (!sh) return;
    const fx = DM.sin(a.yaw), fz = DM.cos(a.yaw);
    let v: Knight | null = null, bd = BASH.reach;
    for (const o of this.host.knights) {
      if (o === a || o.dead || o.invulnerable || a.isAlly(o) || Math.abs(o.pos.y - a.pos.y) > 1.2) continue;
      const d = a.distanceTo(o);
      if (d > bd || ((o.pos.x - a.pos.x) * fx + (o.pos.z - a.pos.z) * fz) < BASH.front * d) continue;
      v = o; bd = d;
    }
    if (!v) return;
    const cfg = BASH[sh.type], bone = B.Chest, region = BONES[bone].region;
    const res = computeStrike({
      kind: 'kick', speed: cfg.speed, weapon: null, quality: 'common', power: cfg.power, grip: 'normal', bone, region, t: 0.5, angle: 0, edge: 1,
      layers: v.eq.layersAt(region), roll: this.host.rng.next(), roll2: this.host.rng.next(), victimWeight: v.weight, closedHelmet: false,
    });
    if (!res.hit) return;
    // escudo contra escudo erguido: o outro aguenta metade
    const braced = v.combat.guard && v.shieldUp() ? 0.5 : 1;
    res.balance = cfg.balance * braced;
    res.stagger = true;
    if (v.combat.guard && braced === 1) v.combat.guardBreak = DMG.kick.guardBreak;
    v.push.x += fx * cfg.push * braced; v.push.z += fz * cfg.push * braced;
    const c = v.body.pos[bone], pos = v3(c.x - fx * 0.2, c.y, c.z - fz * 0.2);
    this.host.emit({ type: 'clash', a: a.id, b: v.id, pos, speed: cfg.speed, parry: false, blocker: -1, shield: shieldSound(sh) });
    this.pending.push([this.host, a, v, bone, region, vCopy(v3(), pos), v3(fx, 0, fz), v3(-fx, 0, -fz), cfg.speed, 'kick', res]);
  }

  // ---------------------------------------------------------------- chute
  private kickHit(a: Knight, v: Knight) {
    const c = a.combat;
    if (c.act !== 'kick' || c.kickHit || c.kick < 0.28 || c.kick > 0.66 || a.severed[B.FootR]) return;
    const fb = BONES[B.FootR];
    // ponta do pé (agora e antes)
    qRot(_p, a.body.rot[B.FootR], fb.capB); _p.x += a.body.pos[B.FootR].x; _p.y += a.body.pos[B.FootR].y; _p.z += a.body.pos[B.FootR].z;
    qRot(_q, a.prevBody.rot[B.FootR], fb.capB); _q.x += a.prevBody.pos[B.FootR].x; _q.y += a.prevBody.pos[B.FootR].y; _q.z += a.prevBody.pos[B.FootR].z;
    const pads = this.padsFor(v);
    let bestBone = -1, bestD = 1e9;
    for (const b of [B.Pelvis, B.Abdomen, B.Chest, B.ThighR, B.ThighL]) {
      if (v.severed[b]) continue;
      const bd = BONES[b];
      const bp = v.body.pos[b], br = v.body.rot[b];
      qRot(_a, br, bd.capA); _a.x += bp.x; _a.y += bp.y; _a.z += bp.z;
      qRot(_b, br, bd.capB); _b.x += bp.x; _b.y += bp.y; _b.z += bp.z;
      const r = bd.radius + pads[b] + fb.radius + 0.03;
      const d2 = segSegDistSq(_q, _p, _a, _b, _ss);
      if (d2 < r * r && d2 < bestD) { bestD = d2; bestBone = b; }
    }
    if (bestBone < 0) return;
    c.kickHit = true;
    const fwd = vSet(v3(), DM.sin(a.yaw), 0, DM.cos(a.yaw));
    const footSpeed = DM.hypot(_p.x - _q.x, _p.y - _q.y, _p.z - _q.z) / DT;
    const speed = Math.max(DMG.kick.minSpeed, footSpeed);
    const region = BONES[bestBone].region;
    const res = computeStrike({
      kind: 'kick', speed, weapon: null, quality: 'common', power: 1, grip: 'normal', bone: bestBone, region, t: 0.5, angle: 0, edge: 1,
      layers: v.eq.layersAt(region), roll: this.host.rng.next(), roll2: this.host.rng.next(), victimWeight: v.weight, closedHelmet: false,
    });
    if (!res.hit) return;
    // chute quebra a guarda
    if (v.combat.guard) { res.balance *= DMG.kick.guardMul; v.combat.guardBreak = DMG.kick.guardBreak; }
    res.stagger = true;
    v.push.x += fwd.x * DMG.kick.push; v.push.z += fwd.z * DMG.kick.push;
    this.host.emit({ type: 'kick', knight: a.id, victim: v.id, pos: vCopy(v3(), _p) });
    vSet(_n, -fwd.x, 0, -fwd.z);
    this.pending.push([this.host, a, v, bestBone, region, vCopy(v3(), _p), fwd, vCopy(v3(), _n), speed, 'kick', res]);
  }

  private padsFor(v: Knight): Float32Array {
    let e = this.pads[v.id];
    if (!e) e = this.pads[v.id] = { ver: -1, pad: new Float32Array(BONE_COUNT) };
    if (e.ver !== v.gearVersion) {
      e.ver = v.gearVersion;
      for (let b = 0; b < BONE_COUNT; b++) e.pad[b] = PAD[v.eq.layersAt(BONES[b].region)[0].layer];
    }
    return e.pad;
  }
}

function lerpP(o: V3, a: V3, b: V3, t: number): V3 { o.x = a.x + (b.x - a.x) * t; o.y = a.y + (b.y - a.y) * t; o.z = a.z + (b.z - a.z) * t; return o; }

/** Velocidade da lâmina no parâmetro s (0 = guarda, 1 = ponta). */
function bladeSpeedAt(b: Blade, s: number): number {
  const i = Math.round(clamp(s, 0, 1) * (N_BLADE - 1));
  return Math.max(b.spd[i], b.lastSpd[i] * 0.9);
}

/** Direção horizontal da vítima para o atacante (de onde veio). */
function dirTo(o: V3, v: Knight, a: Knight): V3 {
  vSet(o, a.pos.x - v.pos.x, 0, a.pos.z - v.pos.z);
  const l = DM.hypot(o.x, o.z) || 1;
  o.x /= l; o.z /= l;
  return o;
}

const _src = v3(), _imp = v3();

/** Aplica o resultado do golpe na vítima e no atacante, e emite os eventos. */
/** cause: projétil, feitiço ou cavalo que matou (a frase da morte diz flechada/virote/brasa/atropelado, não estocada/pancada/chute) */
export function applyStrike(host: HitHost, a: Knight, v: Knight, bone: number, region: Region, pos: V3, dir: V3, normal: V3,
  speed: number, kind: StrikeKind, res: StrikeResult, ranged = false, cause?: 'arrow' | 'bolt' | 'ember' | 'wave' | 'horse') {
  const emit = (e: SimEvent) => host.emit(e);
  dirTo(_src, v, a);
  // armadura: integridade e amassado
  let broken = false;
  for (const p of res.pieces) {
    const before = p.item.integrity[p.region] ?? 0;
    const after = before - p.amount;
    p.item.integrity[p.region] = after;
    if (before > 0 && after <= 0) broken = true;
  }
  if (res.pieces.length && res.dent > 0) {
    const it = res.pieces[0].item;
    it.dent[region] = Math.min(1, (it.dent[region] ?? 0) + res.dent);
  }
  if (broken) { v.refreshWeight(); v.gearVersion++; }
  const cutMark = (kind === 'cut' || kind === 'thrust') && !res.deflected ? Math.min(1, res.damage / 25) : res.spark ? 0.15 : 0;
  v.addMark(bone, pos, normal, res.dent, cutMark, res.bleed > 0 ? Math.min(1, res.bleed / 2 + 0.2) : 0);
  // vida
  v.killer = a.id;
  v.hurtT = v.host.time;
  v.hp -= res.damage;
  v.wounds[REGIONS.indexOf(region)] += res.damage;
  // golpe que fere interrompe a bandagem e o elixir
  const va = v.combat.act;
  // golpe que encosta no armado do agarrão o corta (mesmo resvalando na placa)
  if ((res.damage > 2 && (va === 'bandage' || va === 'drink' || va === 'loot' || va === 'reload' || va === 'grab' || va === 'hold' || va === 'held')) || (va === 'grab' && v.combat.phase === 'wind')) v.combat.interrupt();
  v.bleed = Math.min(DMG.bleed.max * 2, v.bleed + res.bleed);
  // escalando, qualquer golpe que pega derruba (pendurado não se defende)
  if (v.state === 'climb' && !v.dead) v.fall(0.3);
  // empurrão físico no osso
  if (v.rag && res.impulse > 0) {
    _imp.x = dir.x * res.impulse; _imp.y = dir.y * res.impulse * 0.5; _imp.z = dir.z * res.impulse;
    v.rag.impulse(bone, pos, _imp);
  }
  // atordoamento
  if (res.stun > 0) {
    v.stun = Math.max(v.stun, res.stun);
    v.combat.interrupt();
    if (res.stun > 0.4) emit({ type: 'stun', knight: v.id, seconds: res.stun });
  }
  v.ring = Math.max(v.ring, res.ring);
  // equilíbrio
  v.balance -= res.balance;
  if (res.stagger) v.stagger(clamp(res.balance / 40, 0.3, 1.2), _src);
  else if (res.damage > 2 || res.deflected) v.hitReact(_src, clamp(res.raw / 40, 0.15, 0.6));
  // pernas
  if (res.limp > 0) {
    if (region.endsWith('R') && /^(thigh|shin|foot)/.test(region)) v.anim.limpR = Math.min(1, v.anim.limpR + res.limp);
    else if (/^(thigh|shin|foot)/.test(region)) v.anim.limpL = Math.min(1, v.anim.limpL + res.limp);
  }
  const heavy = res.damage >= 25 || res.sever || res.critical || broken;
  emit({
    type: 'hit', attacker: a.id, victim: v.id, pos: vCopy(v3(), pos), dir: vCopy(v3(), dir), region, kind, speed,
    damage: res.damage, deflected: res.deflected, gap: !!res.gap, spark: res.spark, dent: res.dent, armorLayer: res.layer,
    bleed: res.bleed, heavy, pieceBroken: broken, arrow: ranged || undefined, riposte: a.combat.rip && (a.combat.striking || (a.combat.phase === 'recover' && a.combat.t < 0.06)),
  });
  // atacante: resvalo e pausa de impacto (flecha: quem atirou está longe, nada volta para ele)
  const ac = a.combat;
  if (!ranged && (res.deflected || (kind === 'thrust' && res.layer === 'plate' && !res.gap && res.damage < 4))) ac.recoil(DMG.deflect.recoil);
  if (!ranged) ac.hitstop = Math.max(ac.hitstop, res.sever ? 0.14 : clamp(0.035 + res.damage * 0.0025, 0.035, 0.12));
  // desarme, decepar, morte
  if (res.disarm && !res.sever) v.dropWeapon(dir, a.id);
  if (v.training) v.hp = Math.max(1, v.hp);
  else {
    if (res.sever && !v.dead) v.sever(bone, a.id, dir, pos, speed);
    if (!v.dead && (res.critical || v.hp <= 0)) v.die(a.id, cause ?? kind, region);
  }
  if (!v.dead) {
    if (res.damage > 20) emit({ type: 'voice', knight: v.id, cat: 'painHeavy', intensity: clamp(res.damage / 50, 0.4, 1) });
    else if (res.damage > 4) emit({ type: 'voice', knight: v.id, cat: 'painLight', intensity: clamp(res.damage / 20, 0.2, 0.8) });
  }
}
