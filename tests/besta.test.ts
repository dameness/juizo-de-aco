// Besta: armada no ombro (segurar ergue, soltar dispara), recarga lenta com a manivela, virote que fura a placa onde a
// flecha resvala, munição própria (virotes), saque e o bot besteiro.
import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim.ts';
import { BTN, neutralInput, type InputFrame } from '../src/sim/input.ts';
import { flatWorld } from '../src/sim/world/arenas.ts';
import type { SimEvent } from '../src/sim/events.ts';
import { ARROW, BOLT } from '../src/sim/data.ts';
import { Equipment, makeWeapon } from '../src/sim/knight/equipment.ts';
import { computeStrike, type StrikeInput } from '../src/sim/combat/damage.ts';
import { itemName, planTake, rollLoot } from '../src/sim/br/loot.ts';
import { Rng } from '../src/sim/rng.ts';
import { B } from '../src/sim/skeleton.ts';

type Ev<T extends SimEvent['type']> = Extract<SimEvent, { type: T }>;
const of = <T extends SimEvent['type']>(ev: SimEvent[], t: T) => ev.filter((e): e is Ev<T> => e.type === t);

async function range(foe: string, dist: number, seed = 3) {
  const sim = await Sim.create({ seed, mode: 'sandbox', world: flatWorld() });
  const a = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'crossbowman', 'A');
  const v = sim.addKnight({ x: 0, y: 0, z: dist }, Math.PI, foe, 'V');
  const ia = neutralInput(0), iv = neutralInput(Math.PI);
  for (let i = 0; i < 60; i++) sim.step([ia, iv]);
  const ev: SimEvent[] = [];
  const run = (n: number, f?: (i: number, inp: InputFrame) => void) => {
    for (let i = 0; i < n; i++) { f?.(i, ia); sim.step([ia, iv]); ev.push(...sim.events); }
  };
  /** aperta o clique por `hold` s e solta */
  const click = (hold: number, pitch = 0, after = 90) => {
    run(Math.max(1, Math.round(hold * 60)), (_i, inp) => { inp.buttons = BTN.ATTACK; inp.pitch = pitch; });
    run(after, (_i, inp) => { inp.buttons = 0; inp.pitch = pitch; });
  };
  return { sim, a, v, ia, ev, run, click };
}

describe('besta', () => {
  it('o besteiro nasce com a besta armada e virotes na bolsa', async () => {
    const r = await range('gambeson', 12);
    expect(r.a.eq.weapon?.type).toBe('crossbow');
    expect(r.a.eq.weapon?.loaded).toBe(true);
    expect(r.a.eq.bolts).toBe(BOLT.start);
    expect(r.a.eq.arrows).toBe(0);
    r.sim.dispose();
  });

  it('um clique rápido dispara assim que a besta chega ao ombro; descarrega', async () => {
    const r = await range('gambeson', 20);
    r.click(0.05);
    const shots = of(r.ev, 'arrowShot');
    expect(shots.length).toBe(1);
    expect(shots[0].bolt).toBe(true);
    expect(r.a.eq.weapon?.loaded).toBe(false);
    expect(r.sim.arrows.list.some((x) => x.bolt)).toBe(true);
    // descarregada: outro clique não dispara (começa a recarregar)
    r.click(0.05, 0, 30);
    expect(of(r.ev, 'arrowShot').length).toBe(1);
    expect(r.a.combat.act).toBe('reload');
    r.sim.dispose();
  });

  it('recarregar leva o tempo da manivela e gasta um virote da bolsa', async () => {
    const r = await range('gambeson', 30);
    r.click(0.05);
    const before = r.a.eq.bolts;
    r.click(0.05, 0, 0);
    expect(r.a.combat.act).toBe('reload');
    // na metade ainda não armou
    r.run(Math.round(BOLT.reloadSec * 60 * 0.5));
    expect(r.a.eq.weapon?.loaded).toBe(false);
    r.run(Math.round(BOLT.reloadSec * 60 * 0.6) + 10);
    expect(r.a.eq.weapon?.loaded).toBe(true);
    expect(r.a.eq.bolts).toBe(before - 1);
    expect(of(r.ev, 'reload').some((e) => e.done)).toBe(true);
    r.sim.dispose();
  });

  it('um golpe no meio da recarga interrompe e o virote fica na bolsa', async () => {
    const r = await range('gambeson', 30);
    r.click(0.05);
    const before = r.a.eq.bolts;
    r.click(0.05, 0, 40);
    expect(r.a.combat.act).toBe('reload');
    r.a.combat.interrupt();
    r.run(BOLT.reloadSec * 60 + 20);
    expect(r.a.eq.weapon?.loaded).toBe(false);
    expect(r.a.eq.bolts).toBe(before);
    r.sim.dispose();
  });

  it('o virote fura a placa onde a flecha resvala (mas menos que na carne)', () => {
    const plate = Equipment.fromLoadout('fullplate');
    const base: StrikeInput = {
      kind: 'thrust', speed: ARROW.speedMax * ARROW.speedScale, weapon: null, quality: 'common', power: ARROW.power, grip: 'normal',
      bone: B.Chest, region: 'torso', t: 0.7, angle: 0, edge: 1, layers: plate.layersAt('torso'), roll: 0.5, roll2: 0.5,
      victimWeight: 1, closedHelmet: true,
    };
    const arrow = computeStrike(base);
    const bolt = computeStrike({ ...base, speed: BOLT.speed * BOLT.speedScale, power: BOLT.power, pierce: BOLT.pierce });
    const boltSoft = computeStrike({ ...base, speed: BOLT.speed * BOLT.speedScale, power: BOLT.power, pierce: BOLT.pierce, layers: Equipment.fromLoadout('gambeson').layersAt('torso') });
    expect(arrow.damage).toBeLessThan(6); // flecha resvala
    expect(bolt.damage).toBeGreaterThan(25); // virote entra
    expect(bolt.damage).toBeLessThan(boltSoft.damage * 0.75);
  });

  it('acerta um couraçado de longe e fere de verdade', async () => {
    const r = await range('duelist', 12);
    r.click(0.4, -0.03);
    r.run(30);
    const hs = of(r.ev, 'hit').filter((h) => h.arrow && h.victim === r.v.id);
    expect(hs.length).toBe(1);
    expect(hs[0].damage).toBeGreaterThan(12);
    r.sim.dispose();
  });

  it('virote no chão só volta para quem tem besta', async () => {
    const r = await range('gambeson', 60);
    for (let i = 0; i < 6 && !r.sim.arrows.list.some((x) => x.state === 'ground'); i++) {
      if (!r.a.eq.weapon?.loaded) { r.click(0.05, 0, Math.round(BOLT.reloadSec * 60) + 20); }
      r.click(0.3, -0.2);
    }
    const ground = r.sim.arrows.list.find((x) => x.state === 'ground' && x.bolt);
    expect(ground).toBeTruthy();
    const before = r.a.eq.bolts;
    r.run(900, (_i, inp) => {
      const dx = ground!.pos.x - r.a.pos.x, dz = ground!.pos.z - r.a.pos.z, d = Math.hypot(dx, dz);
      inp.yaw = Math.atan2(dx, dz); inp.moveZ = d > 0.3 ? 1 : 0; inp.buttons = 0;
    });
    expect(r.a.eq.bolts).toBe(before + 1);
    expect(r.a.eq.arrows).toBe(0);
    r.sim.dispose();
  });

  it('saque: virotes só interessam a quem tem besta', () => {
    const rng = new Rng(5);
    let found = false;
    for (let i = 0; i < 200 && !found; i++) found = rollLoot('camp', rng).some((it) => it.kind === 'bolts' || (it.kind === 'weapon' && it.type === 'crossbow'));
    expect(found).toBe(true);
    expect(itemName({ kind: 'bolts', uid: 0, n: 6 })).toBe('Virotes (6)');
    const fake = { eq: Equipment.fromLoadout('mail'), severed: new Array(32).fill(false) } as never;
    expect(planTake(fake, [{ kind: 'bolts', uid: 0, n: 6 }]).items.length).toBe(0);
    const xb = makeWeapon('crossbow');
    const p = planTake(fake, [xb, { kind: 'bolts', uid: 0, n: 6 }]);
    expect(p.bolts).toBe(1);
  });

  it('é determinístico', async () => {
    const go = async () => { const r = await range('mail', 14, 9); r.click(0.4, 0.03); r.click(0.05, 0, 200); r.click(0.4, 0.03); r.run(60); const h = r.sim.stateHash(); r.sim.dispose(); return h; };
    expect(await go()).toBe(await go());
  });
});

describe('besteiro (IA)', () => {
  it('o bot besteiro atira, recarrega e atira de novo num alvo parado', async () => {
    const { DuelBot } = await import('../src/sim/ai/duelist.ts');
    const sim = await Sim.create({ seed: 11, mode: 'sandbox', world: flatWorld() });
    const a = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'crossbowman', 'A');
    const v = sim.addKnight({ x: 0, y: 0, z: 10 }, Math.PI, 'duelist', 'V');
    // o alvo aguenta os três virotes: onde cada um pega (antebraço ou peito) depende da guarda, e dois no peito já matam
    v.hp = 1000;
    const bot = new DuelBot(a, 'campeao', 4);
    const ia = neutralInput(0), iv = neutralInput(Math.PI);
    const ev: SimEvent[] = [];
    for (let i = 0; i < 60 * 14 && !v.dead; i++) {
      bot.think(v, ia);
      sim.step([ia, iv]);
      ev.push(...sim.events);
    }
    const shots = of(ev, 'arrowShot').filter((e) => e.bolt).length;
    const hitsN = of(ev, 'hit').filter((h) => h.arrow && h.victim === v.id).length;
    expect(shots).toBeGreaterThanOrEqual(3);
    expect(of(ev, 'reload').filter((e) => e.done).length).toBeGreaterThanOrEqual(2);
    expect(hitsN).toBeGreaterThanOrEqual(2);
    sim.dispose();
  });
});

describe('besta montada', () => {
  it('a galope a recarga para; ao desacelerar, termina', async () => {
    const sim = await Sim.create({ seed: 7, mode: 'sandbox', world: flatWorld() });
    const k = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'crossbowman', 'A');
    sim.addHorse({ x: 1.4, y: 0, z: 0 }, 0);
    const ik = neutralInput(0);
    for (let i = 0; i < 30; i++) sim.step([ik]);
    for (let i = 0; i < 60; i++) { ik.buttons = i < 2 ? BTN.INTERACT : 0; sim.step([ik]); }
    expect(k.mount).toBeGreaterThanOrEqual(0);
    k.eq.weapon!.loaded = false;
    // galopa e clica para recarregar
    for (let i = 0; i < 90; i++) { ik.moveZ = 1; ik.buttons = BTN.SPRINT; sim.step([ik]); }
    for (let i = 0; i < Math.round((BOLT.reloadSec + 1) * 60); i++) { ik.moveZ = 1; ik.buttons = BTN.SPRINT | (i < 3 ? BTN.ATTACK : 0); sim.step([ik]); }
    expect(k.combat.act).toBe('reload');
    expect(k.combat.gallopNow()).toBe(true);
    expect(k.eq.weapon!.loaded).toBe(false);
    // para o cavalo: a recarga continua de onde parou
    for (let i = 0; i < Math.round((BOLT.reloadSec + 2) * 60); i++) { ik.moveZ = 0; ik.buttons = 0; sim.step([ik]); }
    expect(k.eq.weapon!.loaded).toBe(true);
    sim.dispose();
  });
});
