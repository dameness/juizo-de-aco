// Execuções (E perto de inimigo caído ou atordoado): adaga pela fresta do visor ou da axila, ou decapitação com o
// montante. Coreografia curta (< 2 s): a mão vai a um alvo no mundo (osso da vítima) por IK; o golpe final é roteirizado
// (a morte não depende da física acertar a fresta), mas a lâmina física faz o caminho e o sangue sai do ponto real.
import { WEAPONS } from '../data.ts';
import { clamp, lerp, qRot, smoothstep, v3, vCopy, vNorm, vSet, type V3 } from '../math.ts';
import { B } from '../skeleton.ts';
import type { SwordPose } from '../anim/animator.ts';
import type { Knight } from '../knight/knight.ts';
import { DM } from '../dmath.ts';
import { reachClear } from './grapple.ts';

export type ExecKind = 'visor' | 'armpit' | 'decap';

export interface ExecState {
  victim: Knight;
  kind: ExecKind;
  dur: number;
  /** fração do tempo em que a lâmina entra */
  climax: number;
  done: boolean;
  /** arma que estava na mão antes de sacar a adaga (-2 = não trocou) */
  prevSlot: number;
  blade: number;
  /** lado da axila (-1 direita da vítima, +1 esquerda) */
  side: number;
  /** direção horizontal (mundo) do alvo até onde o executor fica: ao lado do corpo, nunca em cima dele */
  stance: V3;
}

export const EXEC = {
  range: 1.9,
  dagger: { dur: 1.5, climax: 0.6 },
  decap: { dur: 1.75, climax: 0.58 },
  /** em pé, só com atordoamento de verdade restando (s): antes 0,15 deixava executar no fim de um tranco curto */
  standStun: 0.3,
};

/** A vítima pode ser executada? (no chão, rastejando ou atordoada; viva e não sendo executada) */
export function executable(v: Knight): boolean {
  if (v.dead || v.execBy >= 0 || v.spar) return false;
  if (v.state === 'down' || v.state === 'crawl') return true;
  // atordoado em pé (na sela não: do chão não se alcança)
  return v.state === 'stand' && v.stun > EXEC.standStun && v.mount < 0;
}

/** Melhor vítima à frente e ao alcance. */
export function findExecVictim(k: Knight): Knight | null {
  let best: Knight | null = null, bd = EXEC.range;
  const fx = DM.sin(k.yaw), fz = DM.cos(k.yaw);
  for (const o of k.host.knights) {
    if (o === k || k.isAlly(o) || !executable(o)) continue;
    // distância até o ponto mais próximo do corpo (pelve ou cabeça: caído, o corpo é comprido)
    let d = Infinity;
    for (const b of [B.Pelvis, B.Chest, B.Head]) {
      const p = o.body.pos[b];
      const dx = p.x - k.pos.x, dz = p.z - k.pos.z;
      const l = DM.hypot(dx, dz);
      if (l > 1e-3 && (dx * fx + dz * fz) / l < -0.2) continue; // atrás de mim
      if (l < d && !reachClear(k, p.x, Math.max(p.y, k.pos.y) + 0.6, p.z)) continue; // parede ou cerca no meio
      d = Math.min(d, l);
    }
    if (d < bd) { bd = d; best = o; }
  }
  return best;
}

/** Escolhe o tipo: montante decapita; adaga no visor (de costas no chão) ou na axila (de bruços ou em pé). */
export function chooseKind(k: Knight, v: Knight): ExecKind {
  const w = k.eq.weapon;
  if (w && WEAPONS[w.type].decap && !v.severed[B.Neck]) return 'decap';
  const chestF = qRot(_v, v.body.rot[B.Chest], { x: 0, y: 0, z: 1 });
  if (v.state === 'stand' || chestF.y < -0.3 || v.severed[B.Head]) return 'armpit';
  return 'visor';
}

const _v = v3(), _w = v3();

/** Ponto do golpe no mundo (osso real da vítima). */
export function execTarget(e: ExecState, out: V3): V3 {
  const v = e.victim;
  if (e.kind === 'visor') {
    const r = v.body.rot[B.Head];
    qRot(_v, r, { x: 0, y: 0.1, z: 0.1 });
    const p = v.body.pos[B.Head];
    return vSet(out, p.x + _v.x, p.y + _v.y, p.z + _v.z);
  }
  if (e.kind === 'armpit') {
    const sh = e.side < 0 ? B.UpperArmR : B.UpperArmL;
    const r = v.body.rot[B.Chest];
    qRot(_v, r, { x: e.side * -0.03, y: -0.07, z: 0 });
    const p = v.body.pos[sh];
    return vSet(out, p.x + _v.x, p.y + _v.y, p.z + _v.z);
  }
  const r = v.body.rot[B.Neck];
  qRot(_v, r, { x: 0, y: 0.04, z: 0 });
  const p = v.body.pos[B.Neck];
  return vSet(out, p.x + _v.x, p.y + _v.y, p.z + _v.z);
}

/** Lado da axila mais perto do executor. */
export function armpitSide(k: Knight, v: Knight): number {
  const r = v.body.pos[B.UpperArmR], l = v.body.pos[B.UpperArmL];
  const dr = DM.hypot(r.x - k.pos.x, r.z - k.pos.z), dl = DM.hypot(l.x - k.pos.x, l.z - k.pos.z);
  return dr <= dl ? -1 : 1;
}

/**
 * De que lado do corpo caído o executor fica: além da cabeça (visor) ou ao lado (axila, pescoço), o mais perto dele.
 * Pisar no corpo empurraria o ragdoll e o alvo fugiria.
 */
export function stanceDir(k: Knight, v: Knight, kind: ExecKind, side: number, target: V3): V3 {
  const pel = v.body.pos[B.Pelvis], neck = v.body.pos[B.Neck];
  let ax = neck.x - pel.x, az = neck.z - pel.z;
  const al = DM.hypot(ax, az);
  if (v.state === 'stand' || al < 0.15) {
    // em pé: do lado de onde o executor está
    const dx = k.pos.x - target.x, dz = k.pos.z - target.z, l = DM.hypot(dx, dz) || 1;
    return v3(dx / l, 0, dz / l);
  }
  ax /= al; az /= al;
  // perpendicular: lado esquerdo da vítima no chão depende de estar de costas ou de bruços; usa o osso do ombro
  const sh = v.body.pos[B.UpperArmL];
  let px = -az, pz = ax;
  if ((sh.x - neck.x) * px + (sh.z - neck.z) * pz < 0) { px = -px; pz = -pz; } // (px,pz) aponta para o ombro esquerdo
  const cands: V3[] = [];
  if (kind === 'armpit') cands.push(v3(px * side, 0, pz * side));
  else {
    cands.push(v3(px, 0, pz), v3(-px, 0, -pz));
    if (kind === 'visor') cands.push(v3(ax, 0, az));
  }
  let best = cands[0], bd = Infinity;
  for (const c of cands) {
    const d = DM.hypot(target.x + c.x * 0.6 - k.pos.x, target.z + c.z * 0.6 - k.pos.z);
    if (d < bd) { bd = d; best = c; }
  }
  return best;
}

/** Distância horizontal ideal do executor até o alvo. */
export function execStandoff(e: ExecState): number {
  if (e.kind === 'decap') return clamp(0.55 + e.blade * 0.42, 0.8, 1.25);
  return clamp(0.42 + e.blade * 0.3, 0.5, 0.85);
}

/** x̂ × d: direção do gume para um golpe que gira para a frente/baixo. */
function edgeFor(out: V3, d: V3): V3 {
  return vNorm(out, vSet(out, 0, -d.z, d.y));
}

/**
 * Pose da arma (referencial de yaw: x esquerda, y cima, z frente; origem na base da cápsula) para o instante u (0..1).
 * tl = alvo no referencial de yaw. Escreve agachamento e inclinação do tronco em `body`.
 */
export function execPose(e: ExecState, u: number, tl: V3, out: SwordPose, body: { crouch: number; pitch: number; yaw: number }) {
  const L = e.blade;
  const c = e.climax;
  if (e.kind === 'decap') {
    // montante: ergue por cima do ombro, desce num arco vertical sobre o pescoço
    const low = tl.y < 0.8;
    body.crouch = low ? 0.2 * smoothstep(c - 0.15, c, u) * (1 - smoothstep(0.8, 1, u)) : 0;
    body.pitch = lerp(-12, 30, smoothstep(c - 0.14, c, u)) * (1 - smoothstep(0.82, 1, u));
    body.yaw = lerp(-18, 4, smoothstep(c - 0.14, c, u)) * (1 - smoothstep(0.82, 1, u));
    // mão no fim do golpe: à frente e baixa; a lâmina passa pelo alvo
    const hEnd = vSet(_w, tl.x * 0.25, clamp(tl.y + 0.62, 0.62, 1.15), clamp(tl.z * 0.35, 0.25, 0.5));
    const dEnd = vNorm(v3(), vSet(v3(), tl.x - hEnd.x, tl.y - hEnd.y, tl.z - hEnd.z));
    const s = u < c - 0.13 ? 0 : u < c ? (u - (c - 0.13)) / 0.13 : 1;
    const raise = smoothstep(0, c - 0.13, u);
    if (u < c - 0.13) {
      // armado: espada sobe para trás da cabeça
      vSet(out.p, lerp(-0.12, -0.02, raise), lerp(1.0, 1.72, raise), lerp(0.25, 0.02, raise));
      vNorm(out.d, vSet(out.d, lerp(-0.4, 0.05, raise), lerp(-0.4, 0.55, raise), lerp(0.8, -0.85, raise)));
      edgeFor(out.e, out.d);
      if (raise < 0.5) vNorm(out.e, vSet(out.e, lerp(0.2, out.e.x, raise * 2), lerp(-0.75, out.e.y, raise * 2), lerp(-0.45, out.e.z, raise * 2)));
    } else if (s < 1) {
      // golpe: arco de trás-cima para frente-baixo passando pela vertical (ease-in)
      const a = s * s;
      const ang0 = DM.atan2(-0.85, 0.55), ang1 = DM.atan2(dEnd.z, dEnd.y);
      const ang = lerp(ang0, ang1, a);
      vSet(out.d, 0, DM.cos(ang), DM.sin(ang));
      out.d.x = lerp(0.05, dEnd.x, a);
      vNorm(out.d, out.d);
      vSet(out.p, lerp(-0.02, hEnd.x, a), lerp(1.72, hEnd.y, a), lerp(0.02, hEnd.z, a));
      edgeFor(out.e, out.d);
    } else {
      // segue no chão e volta
      const back = smoothstep(0.8, 1, u);
      vSet(out.p, lerp(hEnd.x, -0.12, back), lerp(hEnd.y - 0.05, 1.0, back), lerp(hEnd.z, 0.25, back));
      vNorm(out.d, vSet(out.d, lerp(dEnd.x, -0.42, back), lerp(dEnd.y, -0.55, back), lerp(dEnd.z, 0.72, back)));
      edgeFor(out.e, out.d);
    }
    return;
  }
  // adaga: ergue acima do alvo com a ponta para baixo, crava, torce, puxa
  const low = tl.y < 0.9;
  const crouchMax = low ? clamp(0.62 - tl.y * 0.55, 0.2, 0.5) : 0;
  body.crouch = crouchMax * smoothstep(0, 0.35, u) * (1 - smoothstep(0.85, 1, u));
  body.pitch = (low ? 32 : 8) * smoothstep(0, 0.35, u) * (1 - smoothstep(0.85, 1, u));
  body.yaw = 0;
  const lift = 0.2 + L * 0.65;
  // direção da lâmina: de cima e um pouco do lado do executor para o alvo
  const dl = DM.hypot(tl.x, tl.z) || 1;
  const toward = vSet(_w, tl.x / dl, 0, tl.z / dl);
  const d = vNorm(v3(), vSet(v3(), toward.x * 0.35, -1, toward.z * 0.35));
  if (e.kind === 'armpit' && !low) vNorm(d, vSet(d, toward.x * 0.75, -0.55, toward.z * 0.75));
  const h1 = v3(tl.x - d.x * (lift + L), tl.y - d.y * (lift + L), tl.z - d.z * (lift + L));
  const h2 = v3(tl.x - d.x * L * 0.72, tl.y - d.y * L * 0.72, tl.z - d.z * L * 0.72);
  const w0 = c - 0.12;
  if (u < w0) {
    const s = smoothstep(0, w0, u);
    // de guarda baixa para o alto, virando a ponta para baixo
    vSet(out.p, lerp(-0.12, h1.x, s), lerp(1.05, h1.y, s), lerp(0.3, h1.z, s));
    vNorm(out.d, vSet(out.d, lerp(-0.4, d.x, s), lerp(0.2, d.y, s), lerp(0.9, d.z, s)));
  } else if (u < c) {
    const s = (u - w0) / 0.12;
    const a = s * s;
    vSet(out.p, lerp(h1.x, h2.x, a), lerp(h1.y, h2.y, a), lerp(h1.z, h2.z, a));
    vCopy(out.d, d);
  } else if (u < 0.84) {
    // cravada: torce
    const tw = DM.sin((u - c) * 40) * 0.025;
    vSet(out.p, h2.x + tw, h2.y, h2.z - tw);
    vCopy(out.d, d);
  } else {
    const s = smoothstep(0.84, 1, u);
    vSet(out.p, lerp(h2.x, -0.12, s), lerp(h2.y + 0.25 * DM.sin(Math.PI * s), 1.05, s), lerp(h2.z, 0.3, s));
    vNorm(out.d, vSet(out.d, lerp(d.x, -0.42, s), lerp(d.y, -0.55, s), lerp(d.z, 0.72, s)));
  }
  // gume: perpendicular à lâmina, para o lado
  vNorm(out.e, vSet(out.e, out.d.z, 0, -out.d.x));
  if (DM.hypot(out.e.x, out.e.z) < 0.2) vSet(out.e, 1, 0, 0);
}

/** Golpe final: a lâmina entra. Morte garantida (roteirizada), com o sangue e os eventos no ponto real. */
export function execKill(k: Knight, e: ExecState, pos: V3, dir: V3) {
  const v = e.victim;
  e.done = true;
  if (v.dead) return;
  const host = k.host;
  const region = e.kind === 'visor' ? 'head' : e.kind === 'armpit' ? 'torso' : 'neck';
  const bone = e.kind === 'visor' ? B.Head : e.kind === 'armpit' ? B.Chest : B.Neck;
  const n = v3(-dir.x, -dir.y, -dir.z);
  host.emit({
    type: 'hit', attacker: k.id, victim: v.id, pos: vCopy(v3(), pos), dir: vCopy(v3(), dir), region, kind: e.kind === 'decap' ? 'cut' : 'thrust',
    speed: e.kind === 'decap' ? 16 : 7, damage: 200, deflected: false, gap: e.kind !== 'decap', spark: e.kind === 'decap' && !!v.eq.armor.helmet,
    dent: 0, armorLayer: 'gambeson', bleed: 14, heavy: true, pieceBroken: false,
  });
  v.addMark(bone, pos, n, 0, 1, 1);
  v.killer = k.id;
  if (e.kind === 'decap') {
    v.sever(B.Neck, k.id, dir, pos, 16);
  } else {
    v.bleed = 14;
    v.hp = 0;
    v.die(k.id, 'execution', region, 'choke');
  }
  k.combat.hitstop = 0.1;
}
