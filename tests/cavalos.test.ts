// Cavalos: montar e descer com E, trote e galope dirigidos pelo InputFrame, empinar, atropelar, cair da sela,
// golpe no cavalo e determinismo.
import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim.ts';
import { BTN, neutralInput, type InputFrame } from '../src/sim/input.ts';
import { flatWorld } from '../src/sim/world/arenas.ts';
import { HORSE } from '../src/sim/horse.ts';
import type { SimEvent } from '../src/sim/events.ts';

async function setup(seed = 7) {
  const sim = await Sim.create({ seed, mode: 'sandbox', world: flatWorld() });
  const k = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'duelist', 'Você');
  const h = sim.addHorse({ x: 1.4, y: 0, z: 0 }, 0);
  const ik = neutralInput(0);
  for (let i = 0; i < 30; i++) sim.step([ik]);
  return { sim, k, h, ik };
}
function run(sim: Sim, ins: InputFrame[], n: number, f?: (i: number) => void): SimEvent[] {
  const ev: SimEvent[] = [];
  for (let i = 0; i < n; i++) { f?.(i); sim.step(ins); ev.push(...sim.events); }
  return ev;
}

describe('cavalos', () => {
  it('E monta, a sela leva o cavaleiro; E parado desce pelo lado', async () => {
    const { sim, k, h, ik } = await setup();
    const ev = run(sim, [ik], 50, (i) => { ik.buttons = i < 2 ? BTN.INTERACT : 0; });
    expect(ev.some((e) => e.type === 'mount' && e.on)).toBe(true);
    expect(k.mount).toBe(h.id);
    expect(h.rider).toBe(k.id);
    expect(k.pos.y).toBeGreaterThan(0.25);
    expect(k.body.pos[0].y).toBeGreaterThan(1.0);
    run(sim, [ik], 60, (i) => { ik.buttons = i < 2 ? BTN.INTERACT : 0; });
    expect(k.mount).toBe(-1);
    expect(h.rider).toBe(-1);
    expect(k.state).toBe('stand');
    sim.dispose();
  });

  it('trote e galope (Shift) levam o cavalo longe; galope gasta fôlego', async () => {
    const { sim, k, h, ik } = await setup();
    run(sim, [ik], 45, (i) => { ik.buttons = i < 2 ? BTN.INTERACT : 0; });
    ik.moveZ = 1; ik.buttons = BTN.JOG;
    run(sim, [ik], 120);
    expect(h.speed).toBeGreaterThan(HORSE.trot * 0.85);
    ik.buttons = BTN.JOG | BTN.SPRINT;
    run(sim, [ik], 150);
    expect(h.speed).toBeGreaterThan(HORSE.gallop * 0.85);
    expect(h.stamina).toBeLessThan(100);
    expect(h.pos.z).toBeGreaterThan(20);
    expect(Math.hypot(k.pos.x - h.pos.x, k.pos.z - h.pos.z)).toBeLessThan(0.5);
    expect(k.state).toBe('stand');
    sim.dispose();
  });

  it('a galope atropela quem está na frente e derruba', async () => {
    const { sim, h, ik } = await setup();
    const foe = sim.addKnight({ x: 1.4, y: 0, z: 26 }, Math.PI, 'mail', 'Alvo');
    const ins = [ik, neutralInput(Math.PI)];
    run(sim, ins, 45, (i) => { ik.buttons = i < 2 ? BTN.INTERACT : 0; });
    ik.moveZ = 1;
    const ev = run(sim, ins, 260, () => { ik.buttons = BTN.JOG | BTN.SPRINT; });
    expect(ev.some((e) => e.type === 'horse' && e.what === 'trample')).toBe(true);
    expect(foe.state === 'down' || foe.state === 'getup' || foe.dead).toBe(true);
    expect(foe.hp).toBeLessThan(100);
    void h;
    sim.dispose();
  });

  it('Espaço empina; as patas derrubam quem está logo à frente', async () => {
    const { sim, h, ik } = await setup();
    const foe = sim.addKnight({ x: 1.4, y: 0, z: 1.7 }, Math.PI, 'gambeson', 'Alvo');
    const ins = [ik, neutralInput(Math.PI)];
    run(sim, ins, 45, (i) => { ik.buttons = i < 2 ? BTN.INTERACT : 0; });
    const ev = run(sim, ins, 90, (i) => { ik.buttons = i < 2 ? BTN.ROLL : 0; });
    expect(ev.some((e) => e.type === 'horse' && e.what === 'neigh')).toBe(true);
    expect(ev.some((e) => e.type === 'horse' && e.what === 'stomp')).toBe(true);
    expect(foe.state === 'down' || foe.dead).toBe(true);
    void h;
    sim.dispose();
  });

  it('cavaleiro sem equilíbrio cai da sela; cavalo sem dono para', async () => {
    const { sim, k, h, ik } = await setup();
    run(sim, [ik], 45, (i) => { ik.buttons = i < 2 ? BTN.INTERACT : 0; });
    ik.moveZ = 1; ik.buttons = BTN.JOG;
    run(sim, [ik], 90);
    k.balance = -1;
    const ev = run(sim, [ik], 120);
    expect(ev.some((e) => e.type === 'mount' && !e.on && e.thrown)).toBe(true);
    expect(k.mount).toBe(-1);
    expect(h.rider).toBe(-1);
    expect(Math.abs(h.speed)).toBeLessThan(0.3);
    sim.dispose();
  });

  it('golpe na garupa fere o cavalo; morto, ele cai', async () => {
    const sim = await Sim.create({ seed: 3, mode: 'sandbox', world: flatWorld() });
    const a = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'axeman', 'A');
    const h = sim.addHorse({ x: 0, y: 0, z: 1.75 }, Math.PI / 2);
    const ia = neutralInput(0);
    const ev = run(sim, [ia], 200, (i) => { ia.buttons = i % 40 < 2 && i > 30 ? BTN.ATTACK : 0; ia.pitch = 0.2; });
    expect(ev.some((e) => e.type === 'horseHit')).toBe(true);
    expect(h.hp).toBeLessThan(HORSE.hp);
    h.hurt(1000, sim.rng);
    expect(h.dead).toBe(true);
    sim.dispose();
  });

  it('determinístico com cavalo e galope', async () => {
    const hash = async () => {
      const { sim, ik } = await setup(11);
      run(sim, [ik], 45, (i) => { ik.buttons = i < 2 ? BTN.INTERACT : 0; });
      ik.moveZ = 1; ik.moveX = 0.4;
      run(sim, [ik], 150, (i) => { ik.buttons = BTN.JOG | (i > 60 ? BTN.SPRINT : 0) | (i % 50 === 0 ? BTN.ATTACK : 0); });
      const v = sim.stateHash(); sim.dispose(); return v;
    };
    expect(await hash()).toBe(await hash());
  });
});

describe('cavalos na partida', () => {
  it('duelo com cavalos: um ao lado do jogador, ao alcance de E; sem a opção, nenhum', async () => {
    const { Match } = await import('../src/game/match.ts');
    const cfg = { mode: 'duel' as const, seed: 3, loadout: 'duelist', foe: 'duelist', difficulty: 'cavaleiro' as const, ai: 'bot' as const };
    const m = await Match.create({ ...cfg, horses: true });
    expect(m.sim.horses.length).toBe(1);
    for (let i = 0; i < 20; i++) m.step(neutralInput(m.player!.yaw));
    expect(m.sim.nearHorse(m.player!)?.id ?? -1).toBe(0);
    m.dispose();
    const m2 = await Match.create(cfg);
    expect(m2.sim.horses.length).toBe(0);
    m2.dispose();
  });

  it('BR com cavalos: espalhados à beira das estradas, no chão, e a partida roda', async () => {
    const { Match } = await import('../src/game/match.ts');
    const m = await Match.create({ mode: 'br', seed: 4, loadout: 'gambeson', foe: 'gambeson', difficulty: 'cavaleiro', ai: 'idle', allBots: true, count: 4, horses: true });
    expect(m.sim.horses.length).toBe(9);
    for (let i = 0; i < 120; i++) m.step(null);
    for (const h of m.sim.horses) {
      expect(Number.isFinite(h.pos.y)).toBe(true);
      expect(h.dead).toBe(false);
    }
    m.dispose();
  });

  it('painel de teclas montado: galopar, empinar, desmontar', async () => {
    const { keyRows } = await import('../src/ui/keyhints.ts');
    const { sim, k, ik } = await setup();
    run(sim, [ik], 50, (i) => { ik.buttons = i < 2 ? BTN.INTERACT : 0; });
    const rows = keyRows({ me: k, foe: null, threat: null, loot: null, guardDir: false, locked: false, freeCam: true, ride: { gallop: false, stamina: 100, slow: true } });
    const keys = rows.map((r) => r.k);
    expect(keys).toContain('Shift');
    expect(keys).toContain('Espaço');
    expect(rows.find((r) => r.k === 'E')?.t).toBe('desmontar');
    // R também vale na sela: estocada
    expect(rows.find((r) => r.k === 'R')?.t).toBe('estocada');
    let thrust = false;
    run(sim, [ik], 30, (i) => { ik.buttons = i < 2 ? BTN.THRUST : 0; if (k.combat.act === 'thrust') thrust = true; });
    expect(k.mount).toBeGreaterThanOrEqual(0);
    expect(thrust).toBe(true);
  });

  it('duelo a cavalo na liça: os dois montados, o bot investe a galope e a partida roda', async () => {
    const { Match } = await import('../src/game/match.ts');
    const { HORSE } = await import('../src/sim/horse.ts');
    const m = await Match.create({ mode: 'duel', seed: 5, loadout: 'duelist', foe: 'duelist', difficulty: 'campeao', ai: 'bot', map: 'tiltyard', mounted: true });
    expect(m.sim.world.name).toBe('tiltyard');
    expect(m.sim.horses.length).toBe(2);
    for (const k of m.sim.knights) expect(k.mount).toBeGreaterThanOrEqual(0);
    const foe = m.sim.knights.find((k) => k !== m.player)!;
    const d0 = foe.distanceTo(m.player!);
    let top = 0, minD = d0;
    for (let i = 0; i < 60 * 12; i++) {
      m.step(neutralInput(m.player!.yaw));
      if (foe.mount >= 0) top = Math.max(top, m.sim.horses[foe.mount].speed);
      minD = Math.min(minD, foe.distanceTo(m.player!));
      for (const h of m.sim.horses) expect(Number.isFinite(h.pos.x + h.pos.z)).toBe(true);
    }
    expect(top).toBeGreaterThan(HORSE.trot + 0.5);
    expect(minD).toBeLessThan(4);
    for (const h of m.sim.horses) {
      expect(Math.abs(h.pos.x)).toBeLessThan(62);
      expect(Math.abs(h.pos.z)).toBeLessThan(34);
    }
    m.dispose();
  });

  it('treino na liça: você e o boneco montados, sem bot', async () => {
    const { Match } = await import('../src/game/match.ts');
    const m = await Match.create({ mode: 'sandbox', seed: 6, loadout: 'duelist', foe: 'duelist', difficulty: 'cavaleiro', ai: 'guard', map: 'tiltyard', mounted: true, testProps: 0 });
    expect(m.sim.horses.length).toBe(2);
    expect(m.player!.mount).toBeGreaterThanOrEqual(0);
    for (let i = 0; i < 120; i++) m.step(neutralInput(m.player!.yaw));
    expect(m.player!.mount).toBeGreaterThanOrEqual(0);
    m.dispose();
  });
});
