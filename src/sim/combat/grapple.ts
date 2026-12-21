// Luta de armadura (agarrar): quem está ao alcance da mão, a chance de cada técnica e o desfecho dela.
// Agarrar ignora a guarda (como o chute); golpe que entra durante o armado do agarrão o interrompe.
// Preso, o outro luta apertando qualquer botão: cada aperto custa vigor e tira chance da técnica; apertos suficientes soltam.
import { clamp, v3, vSet, type V3 } from '../math.ts';
import { B } from '../skeleton.ts';
import { DMG, computeStrike } from './damage.ts';
import { applyStrike } from './hits.ts';
import type { Knight } from '../knight/knight.ts';
import type { GrappleMove } from '../events.ts';
import { DM } from '../dmath.ts';

export const GRAP = DMG.grapple;
export type HoldMove = 'throw' | 'disarm' | 'pommel' | 'shove';

const _ro = v3(), _rd = v3();
/** Nada do mundo (parede, cerca, portão) entre a altura `fromY` acima dos pés de k e o ponto (x,y,z). */
export function reachClear(k: Knight, x: number, y: number, z: number, fromY = 1.0): boolean {
  vSet(_ro, k.pos.x, k.pos.y + fromY, k.pos.z);
  vSet(_rd, x - _ro.x, y - _ro.y, z - _ro.z);
  return k.host.phys.rayStatic(_ro, _rd) < 0;
}

/** Quem está ao alcance da mão esquerda: à frente, em pé, a pé, livre (não agarrando nem agarrado), sem parede no meio. */
export function grabTarget(k: Knight, reach: number = GRAP.reach): Knight | null {
  if (k.mount >= 0) return null;
  let best: Knight | null = null, bd = reach;
  const fx = DM.sin(k.yaw), fz = DM.cos(k.yaw);
  for (const o of k.host.knights) {
    if (o === k || o.dead || o.state !== 'stand' || o.invulnerable || o.execBy >= 0 || o.combat.holdId >= 0 || o.mount >= 0) continue;
    if (k.team >= 0 && o.team === k.team) continue;
    const dx = o.pos.x - k.pos.x, dz = o.pos.z - k.pos.z, d = DM.hypot(dx, dz);
    if (d > bd || d < 1e-3 || Math.abs(o.pos.y - k.pos.y) > 0.6) continue;
    if ((dx * fx + dz * fz) / d < GRAP.cone) continue;
    if (!reachClear(k, o.pos.x, o.pos.y + 1.0, o.pos.z)) continue;
    bd = d; best = o;
  }
  return best;
}

/** Chance de a técnica funcionar: vigor, peso, equilíbrio, se o outro estava aberto quando foi pego e quanto lutou. */
export function grappleChance(a: Knight, v: Knight, move: HoldMove): number {
  const g = GRAP;
  if (move === 'disarm' && !v.eq.weapon) return 0;
  let p = g.base[move] + (a.stamina - v.stamina) * g.perStamina + (a.weight - v.weight) * g.perWeight - v.combat.struggle * g.perStruggle;
  if (v.balance < 40) p += g.lowBalance;
  if (v.combat.grabOpened) p += g.opened;
  return clamp(p, move === 'shove' ? 0.9 : 0.12, 0.96);
}

/** Apertos que soltam quem está preso (menos se quem segura está cansado). */
export function breakAt(a: Knight, v: Knight): number {
  return GRAP.breakAt + clamp(Math.round((a.stamina - v.stamina) / 35), -1, 2) + (a.weight > v.weight + 0.3 ? 1 : 0);
}

const _f = v3(), _s = v3();

/** Direção horizontal de a para v. */
function dirTo(o: V3, a: Knight, v: Knight): V3 {
  vSet(o, v.pos.x - a.pos.x, 0, v.pos.z - a.pos.z);
  const l = DM.hypot(o.x, o.z) || 1;
  o.x /= l; o.z /= l;
  return o;
}

/** Desfecho da técnica no instante do golpe da animação. Solta o preso antes (queda e atordoamento interrompem o combate dele). */
export function resolveHoldMove(a: Knight, v: Knight | null, move: HoldMove) {
  const host = a.host;
  if (!v || v.dead || v.combat.holdId !== a.id) return;
  const ok = host.rng.next() < grappleChance(a, v, move);
  v.combat.freeFromHold();
  const fwd = dirTo(_f, a, v);
  const ch = v.body.pos[B.Chest], ah = a.body.pos[B.Chest];
  const pos = v3((ch.x + ah.x) / 2, (ch.y + ah.y) / 2, (ch.z + ah.z) / 2);
  const weapon = v.eq.weapon?.type;
  const emit = (m: GrappleMove, good: boolean) => host.emit({ type: 'grapple', knight: a.id, victim: v.id, move: m, ok: good, pos, weapon });
  if (!ok) {
    // escapou: os dois se separam, quem segurava perde o prumo
    a.stagger(0.45, fwd);
    v.push.x += fwd.x * 1.6; v.push.z += fwd.z * 1.6;
    emit(move, false);
    return;
  }
  // quem sofre a técnica conta como ferido por quem fez (abate se morrer no fogo logo depois)
  v.killer = a.id; v.hurtT = host.time;
  switch (move) {
    case 'throw': {
      // pelo quadril: o outro passa por cima da perna e cai para o lado direito de quem segura
      vSet(_s, -DM.cos(a.yaw), 0, DM.sin(a.yaw));
      const dx = fwd.x * 0.55 + _s.x * 0.85, dz = fwd.z * 0.55 + _s.z * 0.85, l = DM.hypot(dx, dz) || 1;
      v.thrown(v3(dx / l, 0, dz / l), GRAP.throwSpeed);
      host.emit({ type: 'voice', knight: v.id, cat: 'painLight', intensity: 0.6 });
      break;
    }
    case 'disarm': {
      // torce o braço da espada: ela voa para o lado esquerdo de quem segura
      vSet(_s, DM.cos(a.yaw), 0, -DM.sin(a.yaw));
      v.dropWeapon(v3(_s.x * 0.7 + fwd.x * 0.3, 0, _s.z * 0.7 + fwd.z * 0.3), a.id);
      v.stun = Math.max(v.stun, 0.12);
      break;
    }
    case 'pommel': {
      // pomo no rosto: pancada na cabeça (o elmo fechado segura o dano, mas zune e atordoa)
      const w = a.eq.weapon;
      const head = v.body.pos[B.Head];
      const hp = v3(head.x - fwd.x * 0.1, head.y, head.z - fwd.z * 0.1);
      const res = computeStrike({
        kind: 'blunt', speed: GRAP.pommelSpeed, weapon: w?.type ?? null, quality: w?.quality ?? 'common', power: GRAP.pommelPower, grip: 'normal',
        bone: B.Head, region: 'head', t: 0.55, angle: 0, edge: 1, layers: v.eq.layersAt('head'), roll: host.rng.next(), roll2: host.rng.next(),
        victimWeight: v.weight, closedHelmet: v.eq.helmetClosed(),
      });
      if (res.hit) applyStrike(host, a, v, B.Head, 'head', hp, v3(fwd.x, 0, fwd.z), v3(-fwd.x, 0, -fwd.z), GRAP.pommelSpeed, 'blunt', res);
      if (!v.dead) { v.stun = Math.max(v.stun, GRAP.pommelStun); v.combat.interrupt(); }
      break;
    }
    case 'shove': {
      // empurrão com o corpo: longe e sem prumo (no battle royale, para dentro do fogo)
      v.push.x += fwd.x * GRAP.shovePush; v.push.z += fwd.z * GRAP.shovePush;
      v.vel.x += fwd.x * GRAP.shovePush * 0.6; v.vel.z += fwd.z * GRAP.shovePush * 0.6;
      v.balance -= GRAP.shoveBalance;
      v.stagger(0.9, v3(-fwd.x, 0, -fwd.z));
      break;
    }
  }
  emit(move, true);
}
