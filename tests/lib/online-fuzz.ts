// Ferramentas da caça de dessincronia do online (testes e scripts/online-desync.ts):
// entradas aleatórias por cima do bot de um assento humano (o que um jogador de verdade faz e o bot não: arrastar itens
// para qualquer lugar, largar, trocar de arma, montar e desmontar, amassar botões) e um retrato campo a campo da sim
// para achar o que divergiu.
import type { Match } from '../../src/game/match.ts';
import type { Knight } from '../../src/sim/knight/knight.ts';
import type { InputFrame } from '../../src/sim/input.ts';
import { BTN } from '../../src/sim/input.ts';
import type { Rng } from '../../src/sim/rng.ts';
import {
  packInv, OP_MOVE, OP_OPEN, OP_CLOSE, L_ARMOR, L_SWORD0, L_SWORD1, L_DAGGER, L_ARROWS, L_BOLTS, L_BANDAGE, L_BAG, BAG_SIZE, L_CONT, L_GROUND, L_AUTO,
} from '../../src/sim/br/inv.ts';

const LOCS = [L_ARMOR, L_ARMOR + 1, L_ARMOR + 2, L_ARMOR + 3, L_ARMOR + 4, L_SWORD0, L_SWORD1, L_DAGGER, L_ARROWS, L_BOLTS, L_BANDAGE,
  ...Array.from({ length: BAG_SIZE }, (_, i) => L_BAG + i), L_CONT, L_GROUND, L_AUTO];
interface SeatState { mode: 'bot' | 'inv' | 'horse'; until: number; seq: number; ePrev: boolean; inv: number; item: number }
const seats = new WeakMap<Match, SeatState[]>();

/** Bagunça a entrada que o bot do assento montou (determinístico pelo rng do teste: o servidor decide, os clientes só recebem).
 *  Em trechos de alguns segundos o assento larga o bot e faz coisa de gente: mexe no inventário com o painel aberto
 *  (arrasta para qualquer lugar, larga no chão, pega do corpo) ou vai até um cavalo, monta, galopa e desmonta. */
export function fuzzSeat(m: Match, k: Knight, f: InputFrame, r: Rng, seat: number) {
  const sim = m.sim, br = sim.br;
  if (k.dead) return;
  let all = seats.get(m);
  if (!all) seats.set(m, (all = []));
  const st = (all[seat] ??= { mode: 'bot', until: 0, seq: 0, ePrev: false, inv: 0, item: 0 });
  const tick = sim.tick;
  const press = (b: number) => { f.buttons |= b; };
  /** E só na borda (apertar e soltar) */
  const tapE = () => { if (!st.ePrev) press(BTN.INTERACT); st.ePrev = !st.ePrev; };
  if (tick >= st.until) {
    const roll = r.next();
    st.mode = roll < 0.45 ? 'bot' : roll < 0.75 && br ? 'inv' : sim.horses.length ? 'horse' : 'bot';
    st.until = tick + (st.mode === 'horse' ? 900 + r.int(1200) : 120 + r.int(360));
  }
  if (st.mode === 'inv' && br) {
    f.moveX = 0; f.moveZ = r.chance(0.2) ? 1 : 0; f.buttons &= ~(BTN.ATTACK | BTN.THRUST | BTN.GUARD);
    // a ação vale quando muda: entre uma e outra repete a última (senão a do bot, que fecha o painel, entraria)
    const act = (inv: number, item: number) => { st.inv = f.inv = inv; st.item = f.invItem = item; };
    f.inv = st.inv; f.invItem = st.item;
    if (tick % 8 === 0) {
      const pan = br.panel(k);
      if (!pan || r.chance(0.04)) { act(packInv(pan ? OP_CLOSE : OP_OPEN, 0, 0, ++st.seq), 0); return; }
      const e = k.eq, own: { uid: number; loc: number }[] = [];
      (Object.values(e.armor) as ({ uid: number } | null)[]).forEach((a, i) => { if (a) own.push({ uid: a.uid, loc: L_ARMOR + i }); });
      e.swords.forEach((s2, i) => { if (s2) own.push({ uid: s2.uid, loc: i ? L_SWORD1 : L_SWORD0 }); });
      if (e.dagger) own.push({ uid: e.dagger.uid, loc: L_DAGGER });
      e.bag.forEach((b, i) => { if (b) own.push({ uid: b.uid, loc: L_BAG + i }); });
      if (pan.container >= 0) for (const it of br.contents(br.containers[pan.container])) own.push({ uid: it.uid, loc: L_CONT });
      for (const g of br.nearGround(k)) own.push({ uid: g.uid, loc: L_GROUND });
      if (!own.length) return;
      const pick = own[r.int(own.length)];
      const dst = r.chance(0.3) ? L_GROUND : r.chance(0.3) ? L_AUTO : LOCS[r.int(LOCS.length)];
      act(packInv(OP_MOVE, r.chance(0.92) ? pick.loc : LOCS[r.int(LOCS.length)], dst, ++st.seq), r.chance(0.95) ? pick.uid : r.int(400));
    }
    return;
  }
  if (st.mode !== 'inv') { st.inv = f.inv; st.item = f.invItem; }
  if (st.mode === 'horse') {
    f.buttons &= ~(BTN.INTERACT | BTN.ATTACK | BTN.THRUST);
    if (k.mount < 0) {
      let best = -1, bd = 1e9;
      for (const h of sim.horses) {
        if (!h.free || h.hp <= 0) continue;
        const d = Math.hypot(h.pos.x - k.pos.x, h.pos.z - k.pos.z);
        if (d < bd) { bd = d; best = h.id; }
      }
      if (best < 0 || bd > 200) { st.until = tick; return; }
      const h = sim.horses[best];
      f.yaw = Math.atan2(h.pos.x - k.pos.x, h.pos.z - k.pos.z); f.moveX = 0; f.moveZ = bd > 1.6 ? 1 : 0;
      if (bd > 8) press(BTN.SPRINT);
      if (bd < 2.2) tapE();
      return;
    }
    // montado: galopa para o inimigo mais perto (atropela), golpeia de vez em quando, empina, desmonta no fim
    let tgt: Knight | null = null, td = 1e9;
    for (const o of sim.knights) if (o !== k && !o.dead && !k.isAlly(o)) { const d = o.distanceTo(k); if (d < td) { td = d; tgt = o; } }
    if (tgt) f.yaw = Math.atan2(tgt.pos.x - k.pos.x, tgt.pos.z - k.pos.z) + (r.next() - 0.5) * 0.4;
    f.moveX = 0;
    const ending = st.until - tick < 90;
    f.moveZ = ending ? 0 : 1;
    if (!ending && r.chance(0.7)) press(BTN.SPRINT);
    if (r.chance(0.02)) press(BTN.ATTACK);
    if (r.chance(0.003)) press(BTN.ROLL);
    if (ending) tapE();
    return;
  }
  // botões que o bot quase não usa: E, largar, trocar de arma, bandagem, agarrar, rolar
  if (r.chance(0.01)) f.buttons |= BTN.INTERACT;
  if (r.chance(0.002)) f.buttons |= BTN.DROP;
  if (r.chance(0.006)) f.slot = r.int(3);
  if (r.chance(0.004)) f.buttons |= BTN.BANDAGE;
  if (r.chance(0.004)) f.buttons |= BTN.GRAB;
  if (r.chance(0.004)) f.buttons |= BTN.ROLL;
  if (r.chance(0.003)) f.lockTarget = r.int(sim.knights.length + 2) - 1;
}

type Digest = Map<string, number | string | boolean>;

/** Retrato campo a campo (números, textos, booleanos) dos cavaleiros, cavalos, flechas, saque e zona. */
export function simDigest(m: Match): Digest {
  const out: Digest = new Map();
  const seen = new WeakSet<object>();
  const walk = (o: unknown, path: string, depth: number) => {
    if (o === null || o === undefined) { out.set(path, String(o)); return; }
    const t = typeof o;
    if (t === 'number' || t === 'string' || t === 'boolean') { out.set(path, o as number); return; }
    if (t !== 'object' || depth > 5) return;
    if (seen.has(o as object)) return;
    seen.add(o as object);
    if ('ptr' in (o as object)) return; // objeto do Jolt
    if (ArrayBuffer.isView(o)) { Array.from(o as unknown as ArrayLike<number>).forEach((v, i) => out.set(`${path}[${i}]`, v)); return; }
    for (const [key, v] of o instanceof Map ? o.entries() : Object.entries(o as object)) {
      if (key === 'sim' || key === 'phys' || key === 'world' || key === 'k' || key === 'knight' && typeof v === 'object') continue;
      walk(v, `${path}.${String(key)}`, depth + 1);
    }
  };
  const sim = m.sim;
  sim.knights.forEach((k, i) => walk(k, `k${i}`, 0));
  sim.horses.forEach((h, i) => walk(h, `h${i}`, 0));
  walk(sim.arrows.list, 'arrows', 0);
  if (sim.br) { walk(sim.br.ground, 'ground', 0); walk(sim.br.containers, 'cont', 0); walk(sim.br.zone, 'zone', 0); walk(sim.br.kills, 'kills', 0); }
  out.set('rng', sim.rng.state().join(','));
  out.set('tick', sim.tick);
  return out;
}

export function diffDigest(a: Digest, b: Digest): string[] {
  const out: string[] = [];
  for (const [k, v] of a) {
    const w = b.get(k);
    if (w !== v && !(Number.isNaN(v) && Number.isNaN(w))) out.push(`${k}: ${String(v)} ≠ ${String(w)}`);
  }
  for (const k of b.keys()) if (!a.has(k)) out.push(`${k}: (falta) ≠ ${String(b.get(k))}`);
  return out;
}
