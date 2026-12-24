// Fuzz da sim: muitas partidas com seed, entradas aleatórias (mas com seed) para todas as classes, a pé e montado,
// em sandbox, duelo, liça e BR; confere invariantes a cada passo e o determinismo (mesma seed + entradas → mesmo hash).
// Uso: node scripts/fuzz-sim.ts [--runs=20] [--seconds=20] [--from=1] [--only=sandbox|duel|joust|br|team] [--det]
import { Match, type MatchCfg } from '../src/game/match.ts';
import { BTN, withStance, type InputFrame } from '../src/sim/input.ts';
import { Rng } from '../src/sim/rng.ts';
import { ARROW, BOLT, LOADOUTS, LOOT, SPELL, WEAPONS } from '../src/sim/data.ts';
import { heightAt } from '../src/sim/world/terrain.ts';
import { DT } from '../src/sim/constants.ts';
import { jolt } from '../src/sim/physics/jolt.ts';
import { DMG } from '../src/sim/combat/damage.ts';
import type { Knight } from '../src/sim/knight/knight.ts';
import type { Sim } from '../src/sim/sim.ts';
import { B, BONE_COUNT } from '../src/sim/skeleton.ts';

const args = process.argv.slice(2);
const arg = (k: string, d: string) => args.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const RUNS = Number(arg('runs', '20')), SECONDS = Number(arg('seconds', '20')), FROM = Number(arg('from', '1'));
const TRACE = arg('trace', '')
const ONLY = arg('only', ''), DET = args.includes('--det'), VERBOSE = args.includes('--v');
const CLASSES = Object.keys(LOADOUTS);
const CHAOS = Number(arg('chaos', '0.004'));
const LIMBS = [B.HandR, B.HandR, B.ForearmR, B.HandL, B.ForearmL, B.UpperArmL, B.ShinR, B.FootL];
type Kind = 'sandbox' | 'duel' | 'joust' | 'br' | 'team';
const KINDS: Kind[] = ['sandbox', 'duel', 'joust', 'br', 'team'];

const BUTTONS = [BTN.ATTACK, BTN.THRUST, BTN.GUARD, BTN.ROLL, BTN.SPRINT, BTN.KICK, BTN.GRIP, BTN.INTERACT, BTN.BANDAGE, BTN.DRINK, BTN.DROP, BTN.GRAB, BTN.JOG];
/** chance por passo de começar a segurar cada botão, e quanto segura (s) */
const P_PRESS = [0.03, 0.02, 0.02, 0.006, 0.01, 0.006, 0.002, 0.01, 0.004, 0.0005, 0.006, 0.01];

class Fuzzer {
  private held = new Float64Array(BUTTONS.length);
  private mx = 0; private mz = 0; private yawOff = 0; private pitch = 0; private stance = 0; private lock = false;
  private r: Rng; private k: Knight;
  constructor(r: Rng, k: Knight) { this.r = r; this.k = k; }
  private goal = 0;
  /** amassa botões: cada passo um conjunto aleatório (combos no mesmo quadro) */
  mash = false;
  frame(sim: Sim, out: InputFrame) {
    const knights = sim.knights;
    const r = this.r, k = this.k;
    let b = 0;
    for (let i = 0; i < BUTTONS.length; i++) {
      if (this.held[i] > 0) { this.held[i] -= DT; b |= BUTTONS[i]; }
      else if (r.chance(P_PRESS[i])) this.held[i] = r.chance(0.5) ? DT : r.range(0.05, 1.6);
    }
    if (this.mash && r.chance(0.3)) { b = 0; for (const x of BUTTONS) if (r.chance(x === BTN.DROP ? 0.003 : 0.12)) b |= x; }
    if (r.chance(0.02)) { this.mx = r.chance(0.3) ? 0 : r.range(-1, 1); this.mz = r.chance(0.2) ? 0 : r.range(-0.5, 1); }
    if (r.chance(0.01)) this.yawOff = r.chance(0.6) ? r.range(-0.3, 0.3) : r.range(-Math.PI, Math.PI);
    if (r.chance(0.02)) this.pitch = r.range(-1.2, 1.3);
    if (r.chance(0.003)) this.stance = r.int(4);
    if (r.chance(0.005)) this.lock = !this.lock;
    // olha para o inimigo mais perto (com desvio) para as lutas acontecerem; às vezes vai a um baú, cadáver, arma
    // solta ou cavalo (saque, montaria)
    let best: Knight | null = null, bd = 1e9;
    for (const o of knights) if (o !== k && !o.dead && !k.isAlly(o)) { const d = k.distanceTo(o); if (d < bd) { bd = d; best = o; } }
    if (r.chance(0.004)) this.goal = r.int(4);
    let gx = best?.pos.x ?? k.pos.x + Math.sin(k.yaw), gz = best?.pos.z ?? k.pos.z + Math.cos(k.yaw);
    const near = (pts: { x: number; z: number }[]) => {
      let b = -1, bd2 = 1e18;
      pts.forEach((p, i) => { const d = (p.x - k.pos.x) ** 2 + (p.z - k.pos.z) ** 2; if (d < bd2) { bd2 = d; b = i; } });
      if (b >= 0) { gx = pts[b].x; gz = pts[b].z; this.mz = Math.max(this.mz, bd2 > 2 ? 0.8 : 0); }
    };
    if (this.goal === 1 && sim.br) near(sim.br.containers.map((c) => c.reach));
    else if (this.goal === 2) near(sim.props.filter((p) => p.kind === 'weapon').map((p) => p.pos));
    else if (this.goal === 3) near(sim.horses.filter((h) => h.free).map((h) => h.pos));
    const yaw = Math.atan2(gx - k.pos.x, gz - k.pos.z);
    if (this.goal > 0) { this.mx = 0; this.yawOff = 0; }
    out.moveX = this.mx; out.moveZ = this.mz;
    out.yaw = yaw + this.yawOff;
    out.pitch = this.pitch;
    out.buttons = withStance(b, this.stance);
    out.lockTarget = this.lock && best ? best.id : r.chance(0.0005) ? r.int(knights.length + 2) - 1 : -1;
    out.slot = r.chance(0.006) ? r.int(4) - 1 : -1;
  }
}

interface Bad { kind: string; msg: string; seed: number; scen: string; tick: number }
const evCount = new Map<string, number>();
const bads = new Map<string, Bad & { n: number }>();
function bad(kind: string, msg: string, seed: number, scen: string, tick: number) {
  const b = bads.get(kind);
  if (b) { b.n++; return; }
  bads.set(kind, { kind, msg, seed, scen, tick, n: 1 });
  console.log(`  ! ${kind} [${scen} seed ${seed} t=${(tick * DT).toFixed(2)}s] ${msg}`);
}

const fin = (v: { x: number; y: number; z: number }) => Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);

function cfgFor(kind: Kind, seed: number, r: Rng): MatchCfg {
  const pick = () => r.pick(CLASSES);
  const base = { seed, loadout: pick(), foe: pick(), difficulty: r.pick(['escudeiro', 'cavaleiro', 'campeao', 'carrasco'] as const) };
  switch (kind) {
    case 'sandbox': return { ...base, mode: 'sandbox', ai: 'bot', near: r.chance(0.5), foe2: pick(), horses: true };
    case 'duel': return { ...base, mode: 'duel', ai: 'bot', horses: r.chance(0.6) };
    case 'joust': return { ...base, mode: 'duel', ai: 'bot', map: 'tiltyard', mounted: true };
    case 'br': return { ...base, mode: 'br', ai: 'idle', allBots: true, count: 6, horses: true, zoneScale: 0.12 };
    case 'team': return { ...base, mode: 'team', ai: 'bot', allBots: true, teamSize: 3, horses: true };
  }
}

async function run(kind: Kind, seed: number, seconds: number, check = true): Promise<number[]> {
  const r = new Rng(seed * 7 + KINDS.indexOf(kind));
  const cfg = cfgFor(kind, seed, r);
  const m = await Match.create(cfg);
  const sim = m.sim;
  const scen = `${kind} ${cfg.loadout}/${cfg.foe}`;
  // BR/times: cada um com uma classe sorteada (o BR começa todo mundo de gibão)
  if (kind === 'br' || kind === 'team') for (const k of sim.knights) if (r.chance(0.8)) k.reequip(r.pick(CLASSES));
  // BR: metade das vezes todo mundo junto (perto de um baú), para lutar e saquear logo
  if (kind === 'br' && r.chance(0.6)) {
    const c = sim.br!.containers[r.int(sim.br!.containers.length)];
    for (const k of sim.knights) {
      const x = c.reach.x + r.range(-5, 5), z = c.reach.z + r.range(-5, 5);
      k.teleport(x, heightAt(sim.world.terrain!, x, z) + 0.1, z);
    }
  }
  // quem é dirigido pelo fuzz (o resto fica com a IA)
  const fz: (Fuzzer | null)[] = sim.knights.map((k) => (k === m.player || r.chance(kind === 'br' || kind === 'team' ? 0.5 : 0.35) ? new Fuzzer(r.fork(k.id), k) : null));
  if (kind === 'sandbox' && !m.player) fz[0] = new Fuzzer(r.fork(99), sim.knights[0]);
  for (const f of fz) if (f && r.chance(0.3)) f.mash = true;
  const n = sim.knights.length;
  const actSince = new Int32Array(n), actKey: string[] = new Array(n).fill('');
  const deadSince = new Int32Array(n).fill(-1), zeroHp = new Int32Array(n), odd = new Int32Array(n * 8);
  const hashes: number[] = [];
  const steps = Math.round(seconds * 60);
  const t = sim.world.terrain;
  for (let s = 0; s < steps; s++) {
    // caos: de vez em quando decepa um braço/perna, derruba, atordoa, cambaleia alguém ou fere um cavalo (no meio do que
    // estiver fazendo: tensionando, recarregando, conjurando, agarrando, enfaixando, saqueando, montando...)
    if (r.chance(CHAOS)) {
      const k = sim.knights[r.int(n)];
      const what = r.int(6);
      try {
        if (TRACE && k.name === TRACE) console.log('caos', what);
        if (!k.dead) {
          if (what === 0) k.sever(r.pick(LIMBS), -1, { x: 1, y: 0, z: 0 }, k.body.pos[B.Chest], 4);
          else if (what === 1) k.fall(r.range(0, 2));
          else if (what === 2) { k.stun = Math.max(k.stun, r.range(0.2, 1.5)); k.combat.interrupt(); }
          else if (what === 3) k.stagger(r.range(0.2, 1.2), { x: r.range(-1, 1), y: 0, z: r.range(-1, 1) });
          else if (what === 4 && sim.horses.length) sim.horses[r.int(sim.horses.length)].hurt(r.range(10, 120), sim.rng);
          else k.bleed = Math.max(k.bleed, r.range(0.5, 3));
        }
      } catch (err) { bad(`excecao-caos:${String((err as Error).stack).split('\n')[1]?.trim()}`, String(err), seed, scen, sim.tick); }
    }
    try { m.step(null, (mm) => { for (let i = 0; i < n; i++) fz[i]?.frame(sim, mm.inputs[i]); }); }
    catch (err) { bad(`excecao:${String((err as Error).stack).split('\n')[1]?.trim()}`, String(err), seed, scen, sim.tick); break; }
    if (s % 60 === 59) hashes.push(sim.stateHash());
    if (sim.br?.over) break;
    if (!check) continue;
    const tick = sim.tick;
    for (const e of sim.events) {
      evCount.set(e.type, (evCount.get(e.type) ?? 0) + 1);
      if (e.type === 'mount') evCount.set(e.on ? 'monta' : e.thrown ? 'derrubado' : 'desmonta', (evCount.get(e.on ? 'monta' : e.thrown ? 'derrubado' : 'desmonta') ?? 0) + 1);
      const ids: number[] = [];
      const ee = e as Record<string, unknown>;
      for (const f of ['knight', 'attacker', 'victim', 'killer', 'blocker', 'a', 'b'] as const) if (typeof ee[f] === 'number') ids.push(ee[f] as number);
      for (const id of ids) if (id >= n || id < -1) bad('evento-id', `${e.type}: id ${id} fora (n=${n})`, seed, scen, tick);
      if (typeof ee.horse === 'number' && ((ee.horse as number) < 0 || (ee.horse as number) >= sim.horses.length)) bad('evento-cavalo', `${e.type}: cavalo ${ee.horse}`, seed, scen, tick);
      const kn = typeof ee.knight === 'number' ? sim.knights[ee.knight as number] : null;
      if (kn && deadSince[kn.id] >= 0 && tick - deadSince[kn.id] > 2 && ['swing', 'arrowShot', 'kick', 'roll', 'cast', 'bandage', 'drink', 'reload', 'loot', 'grab', 'parry', 'riposte', 'pickup', 'execution'].includes(e.type))
        bad(`morto-age:${e.type}`, `${kn.name} morto há ${tick - deadSince[kn.id]} passos emitiu ${e.type}`, seed, scen, tick);
      if (e.type === 'pickup' || e.type === 'loot') if (kn && kn.mount >= 0) bad(`montado:${e.type}`, `${kn.name} ${e.type} montado`, seed, scen, tick);
      if (e.type === 'bandage' && kn && kn.mount >= 0 && e.phase === 'start') bad('montado:bandagem', `${kn.name} enfaixa montado`, seed, scen, tick);
      if (e.type === 'drink' && kn && kn.mount >= 0 && e.phase === 'start') bad('montado:elixir', `${kn.name} bebe montado`, seed, scen, tick);
    }
    for (const k of sim.knights) {
      const c = k.combat;
      if (TRACE && k.name === TRACE) console.log(`t=${(tick * DT).toFixed(2)} ${k.state} st=${k.stateT.toFixed(2)} pos=${k.pos.x.toFixed(2)},${k.pos.y.toFixed(2)},${k.pos.z.toFixed(2)} pel.y=${k.body.pos[B.Pelvis].y.toFixed(2)} ground=${(t ? heightAt(t, k.pos.x, k.pos.z) : 0).toFixed(2)} onG=${k.onGround} act=${c.act}/${c.phase} t=${c.t.toFixed(2)} ch=${c.charge.toFixed(2)} hs=${c.hitstop.toFixed(2)} stun=${k.stun.toFixed(2)} btn=${k.input?.buttons} rag=${!!k.rag} pel=${k.body.pos[B.Pelvis].x.toFixed(2)},${k.body.pos[B.Pelvis].z.toFixed(2)} gh=${k.ghost.pos[B.Pelvis].x.toFixed(2)},${k.ghost.pos[B.Pelvis].z.toFixed(2)} push=${k.push.x.toFixed(2)},${k.push.z.toFixed(2)} vel=${k.vel.x.toFixed(2)},${k.vel.z.toFixed(2)}`);
      if (!fin(k.pos) || !fin(k.vel)) bad('nan-pos', `${k.name} pos/vel não finito`, seed, scen, tick);
      for (let b = 0; b < BONE_COUNT; b++) if (!fin(k.body.pos[b])) { bad('nan-osso', `${k.name} osso ${b} não finito`, seed, scen, tick); break; }
      if (!Number.isFinite(k.hp) || k.hp > 100.001) bad('hp', `${k.name} hp ${k.hp}`, seed, scen, tick);
      if (!(k.stamina >= 0 && k.stamina <= 100)) bad('folego', `${k.name} fôlego ${k.stamina}`, seed, scen, tick);
      if (!(k.balance <= 100) || !Number.isFinite(k.balance)) bad('equilibrio', `${k.name} equilíbrio ${k.balance}`, seed, scen, tick);
      const e = k.eq;
      if (!(e.essence >= 0 && e.essence <= SPELL.max)) bad('essencia', `${k.name} essência ${e.essence}`, seed, scen, tick);
      if (!(e.arrows >= 0 && e.arrows <= ARROW.max && Number.isInteger(e.arrows))) bad('flechas', `${k.name} flechas ${e.arrows}`, seed, scen, tick);
      if (!(e.bolts >= 0 && e.bolts <= BOLT.max && Number.isInteger(e.bolts))) bad('virotes', `${k.name} virotes ${e.bolts}`, seed, scen, tick);
      if (!(e.bandages >= 0 && Number.isInteger(e.bandages))) bad('bandagens', `${k.name} bandagens ${e.bandages}`, seed, scen, tick);
      if (!(e.elixirs >= 0 && e.elixirs <= LOOT.maxElixirs && Number.isInteger(e.elixirs))) bad('elixires', `${k.name} elixires ${e.elixirs}`, seed, scen, tick);
      if (e.weapon && k.severed[B.HandR]) bad('arma-sem-mao', `${k.name} empunha ${e.weapon.type} sem a mão direita`, seed, scen, tick);
      if (e.active >= 0 && !e.weapon) bad('slot-vazio', `${k.name} slot ativo ${e.active} sem arma`, seed, scen, tick);
      if (e.swords[0] && e.swords[0] === e.swords[1]) bad('arma-dupla', `${k.name} mesma arma nos dois slots`, seed, scen, tick);
      if (!Number.isFinite(c.t) || !Number.isFinite(c.dur) || c.dur < 0) bad('combate-t', `${k.name} t=${c.t} dur=${c.dur}`, seed, scen, tick);
      if (!Number.isFinite(k.yaw)) bad('yaw', `${k.name} yaw`, seed, scen, tick);
      // chão e mapa
      const ground = t ? heightAt(t, k.pos.x, k.pos.z) : 0;
      if (!k.dead && k.mount < 0 && k.pos.y < ground - 0.6) bad('abaixo-do-chao', `${k.name} y=${k.pos.y.toFixed(2)} chão ${ground.toFixed(2)} (${k.state})`, seed, scen, tick);
      if (Math.hypot(k.pos.x, k.pos.z) > (t ? t.size : 80)) bad('fora-do-mapa', `${k.name} em ${k.pos.x.toFixed(1)},${k.pos.z.toFixed(1)}`, seed, scen, tick);
      // morte
      if (k.dead) {
        if (deadSince[k.id] < 0) deadSince[k.id] = tick;
        if (tick - deadSince[k.id] > 2 && c.act !== 'none') bad(`morto-em-acao:${c.act}`, `${k.name} morto com act ${c.act}/${c.phase}`, seed, scen, tick);
        if (k.mount >= 0) bad('morto-montado', `${k.name} morto na sela`, seed, scen, tick);
        if (k.state !== 'dead') bad('morto-estado', `${k.name} morto em ${k.state}`, seed, scen, tick);
        if (c.guard && tick - deadSince[k.id] > 2) bad('morto-guarda', `${k.name} morto guardando`, seed, scen, tick);
      } else {
        if (k.hp <= 0) { if (++zeroHp[k.id] > 2) bad('vivo-sem-vida', `${k.name} vivo com hp ${k.hp.toFixed(1)}`, seed, scen, tick); } else zeroHp[k.id] = 0;
        if (k.state === 'dead') bad('estado-dead-vivo', `${k.name}`, seed, scen, tick);
      }
      // montaria
      if (k.mount >= 0) {
        const h = sim.horses[k.mount];
        if (!h) bad('montaria-id', `${k.name} mount ${k.mount}`, seed, scen, tick);
        else if (h.rider !== k.id) bad('montaria-elo', `${k.name} no cavalo ${h.id} cujo cavaleiro é ${h.rider}`, seed, scen, tick);
        if (k.state !== 'stand') bad(`montado-${k.state}`, `${k.name} montado em ${k.state}`, seed, scen, tick);
        if (h?.dead && k.mountT >= 1) bad('montado-cavalo-morto', `${k.name}`, seed, scen, tick);
        if (['roll', 'bandage', 'drink', 'grab', 'hold', 'held', 'loot', 'kick', 'exec'].includes(c.act)) bad(`montado-act:${c.act}`, `${k.name} montado faz ${c.act}`, seed, scen, tick);
      }
      if (k.execBy >= 0) {
        const ex = sim.knights[k.execBy];
        if (!ex || ex.combat.act !== 'exec' || ex.combat.exec?.victim !== k) bad('exec-elo', `${k.name} execBy ${k.execBy} sem execução (${ex?.combat.act})`, seed, scen, tick);
      }
      if (c.act === 'exec' && (!c.exec || c.exec.victim.execBy !== k.id) && !c.exec?.done) bad('exec-vitima', `${k.name} executando sem elo`, seed, scen, tick);
      if ((c.act === 'hold' || c.act === 'held') && c.holdId >= 0 && !c.holdPartner()) { if (++odd[k.id * 8 + 4] > 2) bad(`agarrao-orfao:${c.act}`, `${k.name} ${c.act} holdId ${c.holdId} sem parceiro`, seed, scen, tick); } else odd[k.id * 8 + 4] = 0;
      // estados que só fazem sentido dentro de uma ação
      const looting = (sim.br as unknown as { looting?: Map<number, unknown> } | null)?.looting;
      if (looting?.has(k.id) && c.act !== 'loot') { if (++odd[k.id * 8 + 0] > 2) bad('saque-orfao', `${k.name} na lista de saque com act ${c.act} (nunca mais saqueia)`, seed, scen, tick); } else odd[k.id * 8 + 0] = 0;
      if (c.crouch !== 0 && !['loot', 'reload', 'wave', 'exec'].includes(c.act)) { if (++odd[k.id * 8 + 1] > 30) bad(`agachado-preso:${c.act}`, `${k.name} crouch ${c.crouch.toFixed(2)} com act ${c.act}`, seed, scen, tick); } else odd[k.id * 8 + 1] = 0;
      if (c.holdId >= 0 && c.act !== 'hold' && c.act !== 'held') bad(`holdId-solto:${c.act}`, `${k.name} holdId ${c.holdId} com act ${c.act} (ninguém mais o agarra)`, seed, scen, tick);
      if (c.swordInYaw && c.act !== 'exec') bad('swordInYaw', `${k.name} act ${c.act}`, seed, scen, tick);
      if (c.draw > 0 && c.act !== 'draw' && !k.dead) bad(`corda-presa:${c.act}`, `${k.name} draw ${c.draw.toFixed(2)} com act ${c.act}`, seed, scen, tick);
      const head = e.weapon ? (WEAPONS[e.weapon.type].head ?? '') : '';
      if ((c.act === 'draw' && !['bow', 'crossbow', 'staff'].includes(head)) || (c.act === 'reload' && head !== 'crossbow') || (c.act === 'wave' && head !== 'staff'))
        bad(`acao-arma:${c.act}`, `${k.name} ${c.act} com ${e.weapon?.type ?? 'nada'}`, seed, scen, tick);
      if (k.invulnerable && k.state !== 'roll' && !(k.dead && tick - deadSince[k.id] <= 2)) bad('invulneravel', `${k.name} em ${k.state}`, seed, scen, tick);
      if (k.anim.mount > 0 && k.mount < 0) bad('anim-montado', `${k.name} anim.mount ${k.anim.mount}`, seed, scen, tick);
      if (k.mountDir !== 0) { if (++odd[k.id * 8 + 2] > 1.5 / DT) bad('montando-preso', `${k.name} mountDir ${k.mountDir} mountT ${k.mountT.toFixed(2)}`, seed, scen, tick); } else odd[k.id * 8 + 2] = 0;
      if (c.charge > DMG.charge.maxSec + 0.05) bad('carga', `${k.name} carga ${c.charge}`, seed, scen, tick);
      if (c.grabAmt > 0.05 && c.act === 'none' && k.state === 'stand') { if (++odd[k.id * 8 + 3] > 60) bad('mao-esticada', `${k.name} grabAmt ${c.grabAmt.toFixed(2)}`, seed, scen, tick); } else odd[k.id * 8 + 3] = 0;
      if (k.strengthMul < 0 || k.strengthMul > 1) bad('forca', `${k.name} strengthMul ${k.strengthMul}`, seed, scen, tick);
      // ação presa: mesma (act, phase) por muito mais que a duração
      const key = `${c.act}/${c.phase}/${c.swingId}`;
      if (key !== actKey[k.id]) { actKey[k.id] = key; actSince[k.id] = 0; } else actSince[k.id]++;
      if (c.act !== 'none') {
        const held = !!(k.input && k.input.buttons & BTN.ATTACK);
        const exempt = (c.act === 'draw' && c.phase === 'wind' && held) || c.act === 'held' || k.stun > 0 || (c.act === 'hold' && c.phase === 'wind');
        const lim = (c.dur + DMG.charge.maxSec + 1.5) / DT;
        if (!exempt && actSince[k.id] > lim) bad(`acao-presa:${c.act}/${c.phase}`, `${k.name} ${c.act}/${c.phase} há ${(actSince[k.id] * DT).toFixed(1)}s (dur ${c.dur.toFixed(2)}, t ${c.t.toFixed(2)}, state ${k.state}, mount ${k.mount})`, seed, scen, tick);
        if (c.act === 'held' && actSince[k.id] > 8 / DT) bad('preso-demais', `${k.name} preso ${(actSince[k.id] * DT).toFixed(1)}s`, seed, scen, tick);
      }
    }
    for (const h of sim.horses) {
      if (!fin(h.pos) || !Number.isFinite(h.speed) || !Number.isFinite(h.yaw)) bad('nan-cavalo', `cavalo ${h.id}`, seed, scen, tick);
      if (!(h.stamina >= 0 && h.stamina <= 100)) bad('folego-cavalo', `cavalo ${h.id} fôlego ${h.stamina}`, seed, scen, tick);
      if (h.rider >= 0) {
        const k = sim.knights[h.rider];
        if (!k || k.mount !== h.id) bad('cavalo-elo', `cavalo ${h.id} rider ${h.rider} cujo mount é ${k?.mount}`, seed, scen, tick);
        if (k?.dead) bad('cavalo-cavaleiro-morto', `cavalo ${h.id} com morto`, seed, scen, tick);
      }
      const g = t ? heightAt(t, h.pos.x, h.pos.z) : 0;
      if (!h.dead && h.pos.y < g - 0.6) bad('cavalo-abaixo', `cavalo ${h.id} y ${h.pos.y.toFixed(2)} chão ${g.toFixed(2)}`, seed, scen, tick);
    }
    for (const a of sim.arrows.list) {
      if (!fin(a.pos)) bad('nan-flecha', `flecha ${a.id}`, seed, scen, tick);
      if (a.state === 'fly' && a.t > (a.ember ? SPELL.ember.life + 0.2 : 25)) bad('flecha-voa-demais', `flecha ${a.id} voa ${a.t.toFixed(1)}s ember=${a.ember}`, seed, scen, tick);
      if (a.state === 'gone') bad('flecha-gone-na-lista', `flecha ${a.id}`, seed, scen, tick);
      if (a.state === 'body' && a.knight >= 0 && !sim.knights[a.knight]) bad('flecha-corpo', `flecha ${a.id} em ${a.knight}`, seed, scen, tick);
      if (a.ember && a.state !== 'fly') bad('brasa-parada', `brasa ${a.id} em ${a.state}`, seed, scen, tick);
    }
    if (s % 30 === 0) {
      // nenhuma arma em dois lugares ao mesmo tempo (cintos, chão, baús)
      const seen = new Map<number, string>();
      const see = (uid: number | undefined, where: string) => {
        if (uid === undefined || uid === 0) return;
        const o = seen.get(uid);
        if (o) bad('item-duplicado', `uid ${uid} em ${o} e ${where}`, seed, scen, tick); else seen.set(uid, where);
      };
      for (const k of sim.knights) { see(k.eq.swords[0]?.uid, k.name); see(k.eq.swords[1]?.uid, k.name); see(k.eq.dagger?.uid, k.name); for (const a of Object.values(k.eq.armor)) see(a?.uid, k.name); }
      for (const p of sim.props) see(p.item?.uid, `chão ${p.id}`);
      for (const c of sim.br?.containers ?? []) for (const it of c.items) if (it.kind === 'weapon' || it.kind === 'armor') see(it.uid, `baú ${c.id}`);
    }
    if (sim.arrows.list.length > 400) bad('flechas-acumulam', `${sim.arrows.list.length} flechas`, seed, scen, tick);
  }
  if (VERBOSE) console.log(`  ${scen} seed ${seed}: vivos ${sim.knights.filter((k) => !k.dead).length}/${n}, cavalos ${sim.horses.length}, flechas ${sim.arrows.list.length}`);
  m.dispose();
  return hashes;
}

const kinds = ONLY ? [ONLY as Kind] : [...KINDS];
const w0 = performance.now();
let simSec = 0, sims = 0;
for (let i = 0; i < RUNS; i++) {
  const seed = FROM + i;
  for (const kind of kinds) {
    const secs = kind === 'br' || kind === 'team' ? SECONDS * 1.5 : SECONDS;
    const h1 = await run(kind, seed, secs);
    sims++; simSec += secs;
    if (DET) {
      const h2 = await run(kind, seed, secs, false);
      const at = h1.findIndex((h, j) => h !== h2[j]);
      if (at >= 0 || h1.length !== h2.length) bad('determinismo', `hash difere no segundo ${at + 1}`, seed, kind, at * 60);
    }
  }
  const heap = (jolt() as unknown as { HEAP8: Int8Array }).HEAP8.buffer.byteLength / 1048576;
  console.log(`seed ${seed} ok (wasm ${heap.toFixed(0)} MB, ${sims} sims, ${simSec.toFixed(0)} s de jogo, ${((performance.now() - w0) / 1000).toFixed(0)} s)`);
}
console.log([...evCount].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', '));
console.log(`\n${sims} sims, ${simSec.toFixed(0)} s de jogo; ${bads.size} tipos de falha`);
for (const b of bads.values()) console.log(`${b.kind} ×${b.n}: ${b.msg} [${b.scen} seed ${b.seed} t=${(b.tick * DT).toFixed(2)}]`);
process.exit(0);
