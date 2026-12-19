// Armas de longe contra o mundo e a armadura: o tiro não atravessa parede encostada, flecha que resvala na placa não
// estraga a couraça como um golpe de espada, e fogo amigo não fere o cavalo do aliado.
import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim.ts';
import { BTN, neutralInput, type InputFrame } from '../src/sim/input.ts';
import { flatWorld } from '../src/sim/world/arenas.ts';
import type { WorldDef } from '../src/sim/world/types.ts';
import type { SimEvent } from '../src/sim/events.ts';
import { q4, v3 } from '../src/sim/math.ts';
import { B } from '../src/sim/skeleton.ts';

type Ev<T extends SimEvent['type']> = Extract<SimEvent, { type: T }>;
const of = <T extends SimEvent['type']>(ev: SimEvent[], t: T) => ev.filter((e): e is Ev<T> => e.type === t);

/** Chão plano com uma parede fina (0,25 m, como a de uma casa) logo na frente de quem atira. */
function wallWorld(): WorldDef {
  const w = flatWorld();
  w.statics.push({ pos: v3(0, 1.5, 0.62), half: v3(3, 1.5, 0.12), rot: q4(), mat: 'stone', tag: 'wall' });
  return w;
}

async function setup(shooter: string, foe: string, dist: number, world = flatWorld(), z0 = 0) {
  const sim = await Sim.create({ seed: 5, mode: 'sandbox', world });
  const a = sim.addKnight({ x: 0, y: 0, z: z0 }, 0, shooter, 'A');
  const v = sim.addKnight({ x: 0, y: 0, z: dist }, Math.PI, foe, 'V');
  const ia = neutralInput(0), iv = neutralInput(Math.PI);
  const ev: SimEvent[] = [];
  const run = (n: number, f?: (inp: InputFrame) => void) => {
    for (let i = 0; i < n; i++) { f?.(ia); sim.step([ia, iv]); ev.push(...sim.events); }
  };
  run(60);
  ev.length = 0;
  const press = (hold: number, pitch = 0, after = 90) => {
    run(Math.max(1, Math.round(hold * 60)), (inp) => { inp.buttons = BTN.ATTACK; inp.pitch = pitch; });
    run(after, (inp) => { inp.buttons = 0; inp.pitch = pitch; });
  };
  return { sim, a, v, ia, ev, run, press };
}

describe('armas de longe: parede encostada', () => {
  for (const cls of ['crossbowman', 'archer', 'sorcerer']) {
    it(`${cls}: encostado numa parede fina, o tiro para nela (não nasce do outro lado)`, async () => {
      const r = await setup(cls, 'gambeson', 6, wallWorld());
      // encosta na parede
      r.run(60, (inp) => { inp.moveZ = 1; });
      r.run(20);
      const ch = r.a.body.pos[B.Chest];
      expect(ch.z).toBeLessThan(0.5);
      r.press(cls === 'archer' ? 1.0 : 0.6, 0, 120);
      expect(of(r.ev, 'arrowShot').length).toBe(1);
      expect(of(r.ev, 'hit').filter((h) => h.victim === r.v.id).length).toBe(0);
      // nada passou do lado de lá da parede
      for (const x of r.sim.arrows.list) expect(x.pos.z).toBeLessThan(0.8);
      r.sim.dispose();
    });
  }
});

describe('armas de longe: desgaste da armadura', () => {
  it('flechas que resvalam na couraça não a racham em poucos tiros', async () => {
    const r = await setup('archer', 'duelist', 10);
    const cuirass = r.v.eq.armor.chest!;
    const full = cuirass.integrity.torso!;
    for (let i = 0; i < 8; i++) r.press(1.0, -0.02, 70);
    const plate = of(r.ev, 'hit').filter((h) => h.victim === r.v.id && h.region === 'torso' && h.armorLayer === 'plate' && !h.gap);
    expect(plate.length).toBeGreaterThanOrEqual(4);
    // cada flecha tira só um pouco: a couraça segue de pé e com mais da metade
    expect(cuirass.integrity.torso!).toBeGreaterThan(full * 0.5);
    r.sim.dispose();
  });

  it('o virote gasta mais a placa que a flecha, mas a couraça aguenta mais de três', async () => {
    const r = await setup('crossbowman', 'duelist', 10);
    const cuirass = r.v.eq.armor.chest!;
    const full = cuirass.integrity.torso!;
    let torso = 0;
    for (let i = 0; i < 30 && torso < 3; i++) {
      // o alvo não morre nem sangra: só a couraça interessa
      r.v.hp = 100; r.v.bleed = 0; r.a.eq.bolts = 10;
      if (!r.a.eq.weapon?.loaded) r.press(0.05, 0, 170);
      r.press(0.4, -0.02, 40);
      torso = of(r.ev, 'hit').filter((h) => h.victim === r.v.id && h.region === 'torso' && h.armorLayer === 'plate').length;
    }
    expect(torso).toBe(3);
    expect(cuirass.integrity.torso!).toBeGreaterThan(0);
    expect(cuirass.integrity.torso!).toBeLessThan(full);
    r.sim.dispose();
  });
});

describe('armas de longe: fogo amigo', () => {
  async function horseShot(ally: boolean) {
    const r = await setup('archer', 'gambeson', 40);
    const sim = r.sim;
    const rider = sim.addKnight({ x: 0.6, y: 0, z: 9 }, Math.PI / 2, 'gambeson', 'R');
    const h = sim.addHorse(v3(0, 0, 9), Math.PI / 2);
    r.a.team = 1; rider.team = ally ? 1 : 2; r.v.team = 2;
    sim.mountHorse(rider, h);
    r.run(90);
    const hp = h.hp;
    // mira na garupa (a perna do cavaleiro cobre o meio do flanco)
    r.ia.yaw = -0.1;
    for (let i = 0; i < 3; i++) r.press(1.0, -0.05, 60);
    const hits = of(r.ev, 'horseHit').filter((e) => e.horse === h.id).length;
    const out = { hits, lost: hp - h.hp, shots: of(r.ev, 'arrowShot').length };
    sim.dispose();
    return out;
  }
  it('a flecha passa pelo cavalo de um aliado montado (e acerta o do inimigo)', async () => {
    const foe = await horseShot(false);
    expect(foe.shots).toBe(3);
    expect(foe.hits).toBeGreaterThan(0);
    const friend = await horseShot(true);
    expect(friend.shots).toBe(3);
    expect(friend.hits).toBe(0);
    expect(friend.lost).toBe(0);
  });
});

describe('feiticeiro: essência', () => {
  it('repulsão cortada no armado não gasta a essência; a que sai gasta', async () => {
    const r = await setup('sorcerer', 'gambeson', 3);
    const full = r.a.eq.essence;
    r.run(1, (inp) => { inp.buttons = BTN.THRUST; });
    r.ia.buttons = 0;
    r.run(3);
    expect(r.a.combat.act).toBe('wave');
    r.a.combat.interrupt();
    r.run(40);
    expect(of(r.ev, 'wave').length).toBe(0);
    expect(r.a.eq.essence).toBeGreaterThanOrEqual(full);
    r.run(1, (inp) => { inp.buttons = BTN.THRUST; });
    r.ia.buttons = 0;
    r.run(40);
    expect(of(r.ev, 'wave').length).toBe(1);
    expect(r.a.eq.essence).toBeLessThanOrEqual(full - 40 + 1);
    expect(r.a.eq.essence).toBeGreaterThanOrEqual(0);
    r.sim.dispose();
  });
});
