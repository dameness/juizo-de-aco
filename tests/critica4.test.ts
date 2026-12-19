// Terceira crítica de fora: cada caso é um defeito que um jogador exigente notaria, reduzido ao mínimo.
import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim.ts';
import { BTN, neutralInput, type InputFrame } from '../src/sim/input.ts';
import { courtyardWorld, flatWorld } from '../src/sim/world/arenas.ts';
import type { SimEvent } from '../src/sim/events.ts';
import { Equipment } from '../src/sim/knight/equipment.ts';
import { computeStrike, type StrikeInput } from '../src/sim/combat/damage.ts';
import { EXEC, executable } from '../src/sim/combat/execution.ts';
import { B } from '../src/sim/skeleton.ts';
import { deathText } from '../src/game/match.ts';
import { DuelBot } from '../src/sim/ai/duelist.ts';

function headHit(loadout: string, o: Partial<StrikeInput>) {
  const eq = Equipment.fromLoadout(loadout);
  return computeStrike({
    kind: 'blunt', speed: 10, weapon: 'mace', quality: 'common', power: 1, grip: 'normal', bone: B.Head, region: 'head', t: 0.5, angle: 0,
    edge: 1, layers: eq.layersAt('head'), roll: 0.1, roll2: 0.9, victimWeight: eq.armorMass() / 25, closedHelmet: eq.helmetClosed(), ...o,
  });
}

async function pair(a: string, b: string, dist: number) {
  const sim = await Sim.create({ seed: 3, mode: 'sandbox', world: flatWorld() });
  const ka = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, a, 'A');
  const kb = sim.addKnight({ x: 0, y: 0, z: dist }, Math.PI, b, 'B');
  const ia = neutralInput(0), ib = neutralInput(Math.PI);
  for (let i = 0; i < 60; i++) sim.step([ia, ib]);
  const ev: SimEvent[] = [];
  const run = (n: number, f?: (inp: InputFrame) => void) => { for (let i = 0; i < n; i++) { f?.(ia); sim.step([ia, ib]); ev.push(...sim.events); } };
  return { sim, a: ka, b: kb, ia, ev, run };
}

describe('crítica 4', () => {
  it('cutucada fraca na cabeça (cajado, chapa da espada) não atordoa; pancada de verdade atordoa como antes', () => {
    // cajado a 4 m/s no elmo fechado: antes ~1 s de atordoamento (e execução em pé)
    expect(headHit('fullplate', { weapon: 'staff', speed: 4 }).stun).toBe(0);
    // chapa da espada de raspão (corte com o lado vira pancada fraca)
    expect(headHit('fullplate', { kind: 'cut', weapon: 'longsword', speed: 6, edge: 0.3 }).stun).toBe(0);
    // maça a 9 m/s e mordschlag a 11 m/s continuam atordoando bem
    expect(headHit('fullplate', { weapon: 'mace', speed: 9 }).stun).toBeGreaterThan(2);
    expect(headHit('fullplate', { weapon: 'longsword', grip: 'mordschlag', speed: 11 }).stun).toBeGreaterThan(2);
  });

  it('em pé, só se executa com atordoamento que ainda dura', async () => {
    const r = await pair('duelist', 'fullplate', 1.2);
    r.b.stun = EXEC.standStun - 0.05;
    expect(executable(r.b)).toBe(false);
    r.b.stun = 1;
    expect(executable(r.b)).toBe(true);
    r.sim.dispose();
  });

  it('morte por flecha diz flechada (antes: "estocada")', async () => {
    const r = await pair('archer', 'gambeson', 10);
    r.b.hp = 3;
    r.run(60, (inp) => { inp.buttons = BTN.ATTACK; });
    r.run(120, (inp) => { inp.buttons = 0; });
    const d = r.ev.find((e): e is Extract<SimEvent, { type: 'death' }> => e.type === 'death');
    expect(d?.cause).toBe('arrow');
    expect(deathText(d!.cause, d!.region)).toMatch(/^flechada/);
    r.sim.dispose();
  });

  it('morte por brasa diz brasa (antes: "pancada")', async () => {
    const r = await pair('sorcerer', 'gambeson', 9);
    r.b.hp = 3;
    r.run(3, (inp) => { inp.buttons = BTN.ATTACK; inp.pitch = -0.02; });
    r.run(120, (inp) => { inp.buttons = 0; });
    const d = r.ev.find((e): e is Extract<SimEvent, { type: 'death' }> => e.type === 'death');
    expect(d?.cause).toBe('ember');
    expect(deathText(d!.cause, d!.region)).toMatch(/^brasa/);
    r.sim.dispose();
  });

  it('bot a pé golpeia quem passa a cavalo devagar em volta dele (antes rodeava sem golpear)', async () => {
    const sim = await Sim.create({ seed: 5, mode: 'sandbox', world: flatWorld() });
    const r = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'duelist', 'R');
    const h = sim.addHorse({ x: 1.2, y: 0, z: 0 }, 0);
    sim.mountHorse(r, h);
    const b = sim.addKnight({ x: 0, y: 0, z: 12 }, Math.PI, 'maceman', 'B');
    const bot = new DuelBot(b, 'campeao', 9);
    const ir = neutralInput(0), ib = neutralInput(Math.PI);
    let hits = 0;
    for (let i = 0; i < 30 * 60; i++) {
      ir.moveZ = 0.6; ir.yaw = i / 240;
      bot.think(r, ib);
      sim.step([ir, ib]);
      for (const e of sim.events) if ((e.type === 'hit' || e.type === 'horseHit') && e.attacker === b.id) hits++;
    }
    expect(hits).toBeGreaterThan(2);
    sim.dispose();
  });

  it('bot de maça golpeia de verdade (não aperta F à toa nem fica só cutucando)', async () => {
    const r = await pair('maceman', 'fullplate', 3);
    const bot = new DuelBot(r.a, 'campeao', 4), foeBot = new DuelBot(r.b, 'campeao', 5);
    const ib = neutralInput(Math.PI);
    let grip = 0, swings = 0;
    for (let i = 0; i < 25 * 60 && !r.b.dead && !r.a.dead; i++) {
      bot.think(r.b, r.ia); foeBot.think(r.a, ib);
      if (r.ia.buttons & BTN.GRIP) grip++;
      r.sim.step([r.ia, ib]);
      for (const e of r.sim.events) if (e.type === 'swing' && e.knight === r.a.id) swings++;
    }
    expect(grip).toBe(0);
    expect(swings).toBeGreaterThan(3);
    r.sim.dispose();
  });

  it('apertar R sem parar não vence o Campeão (ele lê o ritmo e ergue a guarda)', async () => {
    let botWins = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const world = courtyardWorld();
      const sim = await Sim.create({ seed, mode: 'duel', world });
      const [sa, sb] = world.spawns;
      const p = sim.addKnight(sa.pos, sa.yaw, 'duelist', 'P');
      const b = sim.addKnight(sb.pos, sb.yaw, 'duelist', 'B');
      const bot = new DuelBot(b, 'campeao', seed * 3);
      const ip = neutralInput(sa.yaw), ib = neutralInput(sb.yaw);
      for (let i = 0; i < 90 * 60 && !p.dead && !b.dead; i++) {
        const dx = b.pos.x - p.pos.x, dz = b.pos.z - p.pos.z;
        ip.yaw = Math.atan2(dx, dz); ip.lockTarget = b.id; ip.moveZ = Math.hypot(dx, dz) > 1.3 ? 1 : 0;
        ip.buttons = i % 20 < 2 ? BTN.THRUST : 0;
        bot.think(p, ib);
        sim.step([ip, ib]);
      }
      if (p.dead && !b.dead) botWins++;
      sim.dispose();
    }
    // antes: o bot perdia ~7 de 10
    expect(botWins).toBeGreaterThanOrEqual(4);
  }, 120_000);

  it('morte pisoteada pelo cavalo diz isso (antes: "chute no peito")', async () => {
    const sim = await Sim.create({ seed: 7, mode: 'sandbox', world: flatWorld() });
    const k = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'duelist', 'R');
    sim.addHorse({ x: 1.4, y: 0, z: 0 }, 0);
    const foe = sim.addKnight({ x: 1.4, y: 0, z: 26 }, Math.PI, 'gambeson', 'Alvo');
    const ik = neutralInput(0), ins = [ik, neutralInput(Math.PI)];
    const ev: SimEvent[] = [];
    for (let i = 0; i < 75; i++) { ik.buttons = i >= 30 && i < 32 ? BTN.INTERACT : 0; sim.step(ins); }
    foe.hp = 2;
    ik.moveZ = 1;
    for (let i = 0; i < 260; i++) { ik.buttons = BTN.JOG | BTN.SPRINT; sim.step(ins); ev.push(...sim.events); }
    const d = ev.find((e): e is Extract<SimEvent, { type: 'death' }> => e.type === 'death');
    expect(d?.cause).toBe('horse');
    expect(deathText(d!.cause, d!.region)).toBe('pisoteado pelo cavalo');
    sim.dispose();
  });
});

