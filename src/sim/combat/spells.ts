// Feitiços do cajado (feiticeiro): o dano da brasa e a repulsão. Determinísticos; a brasa voa no sistema de flechas.
import { clamp, v3, vCopy, vSet, type V3 } from '../math.ts';
import { SPELL } from '../data.ts';
import { B, type Region } from '../skeleton.ts';
import type { Knight } from '../knight/knight.ts';
import { applyStrike, type HitHost } from './hits.ts';
import type { StrikeResult } from './damage.ts';
import { DM } from '../dmath.ts';

const E = SPELL.ember, W = SPELL.wave;

/**
 * Brasa no osso: o fogo passa pela armadura (a camada de fora só abafa um pouco), cabeça um pouco mais, nunca mata de
 * uma vez (sem crítico). Empurra o equilíbrio e atordoa um instante: corta a recarga, a bandagem e o feitiço do outro.
 */
export function emberStrike(host: HitHost, att: Knight, v: Knight, bone: number, region: Region, pos: V3, dir: V3, normal: V3) {
  const layer = v.eq.layersAt(region)[0].layer;
  const head = region === 'head' || region === 'neck';
  const damage = E.damage * E.layer[layer] * (head ? E.headMul : 1);
  const res: StrikeResult = {
    hit: true, damage, raw: E.damage, deflected: false, spark: false, layer, gap: null, dent: 0, bleed: 0, sever: false,
    stun: E.stun, ring: head && layer === 'plate' ? 0.4 : 0, balance: E.balance, stagger: false, impulse: E.impulse, pieces: [],
    disarm: false, limp: 0, critical: false,
  };
  applyStrike(host, att, v, bone, region, vCopy(v3(), pos), vCopy(v3(), dir), vCopy(v3(), normal), E.speed, 'blunt', res, true, 'ember');
  return res;
}

const _src = v3();

/**
 * Repulsão: um sopro em cone na frente de quem conjura. Quem está dentro perde o equilíbrio, é empurrado para trás e
 * cambaleia (larga o golpe armado); o dano é pequeno. Montados só sentem o dano; cavalos não. Devolve quantos pegou.
 */
export function castWave(host: HitHost & { phys: { rayStatic(from: V3, dir: V3): number } }, k: Knight): number {
  const ch = k.body.pos[B.Chest];
  const fx = DM.sin(k.yaw), fz = DM.cos(k.yaw);
  const cosHalf = DM.cos((W.cone / 2) * Math.PI / 180);
  let n = 0;
  host.emit({ type: 'wave', knight: k.id, pos: vSet(v3(), ch.x + fx * 0.6, k.pos.y + 0.05, ch.z + fz * 0.6), yaw: k.yaw });
  for (const v of host.knights) {
    if (v === k || v.dead || v.invulnerable || k.isAlly(v)) continue;
    const dx = v.pos.x - k.pos.x, dz = v.pos.z - k.pos.z;
    const d = DM.hypot(dx, dz);
    if (d > W.radius || Math.abs(v.pos.y - k.pos.y) > 1.6) continue;
    if (d > 0.3 && (dx * fx + dz * fz) / d < cosHalf) continue;
    // linha livre (parede no meio segura o sopro)
    const vc = v.body.pos[B.Chest];
    vSet(_src, vc.x - ch.x, vc.y - ch.y, vc.z - ch.z);
    if (host.phys.rayStatic(ch, _src) >= 0) continue;
    n++;
    // mais forte perto
    const f = clamp(1.25 - d / W.radius, 0.45, 1);
    const ux = d > 1e-3 ? dx / d : fx, uz = d > 1e-3 ? dz / d : fz;
    const res: StrikeResult = {
      hit: true, damage: W.damage * f, raw: W.damage, deflected: false, spark: false, layer: v.eq.layersAt('torso')[0].layer, gap: null,
      dent: 0, bleed: 0, sever: false, stun: 0, ring: 0, balance: v.mount >= 0 ? 0 : W.balance * f, stagger: false, impulse: 0,
      pieces: [], disarm: false, limp: 0, critical: false,
    };
    applyStrike(host, k, v, B.Chest, 'torso', vCopy(v3(), vc), vSet(v3(), ux, 0, uz), vSet(v3(), -ux, 0, -uz), 6, 'blunt', res, true, 'wave');
    if (v.dead || v.mount >= 0) continue;
    // empurrão para longe de quem conjurou e o cambaleio (corta o golpe armado)
    vSet(_src, -ux, 0, -uz);
    v.stagger(W.stagger * f, _src);
    v.vel.x += ux * W.push * f; v.vel.z += uz * W.push * f;
    v.push.x += ux * W.push * f; v.push.z += uz * W.push * f;
  }
  return n;
}
