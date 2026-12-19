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

  it('sem fôlego o cavalo trota até recuperar (sem vai-e-vem no fim da barra) e a barra nunca fica negativa', async () => {
    const { sim, h, ik } = await setup();
    run(sim, [ik], 45, (i) => { ik.buttons = i < 2 ? BTN.INTERACT : 0; });
    ik.moveZ = 1; ik.buttons = BTN.JOG | BTN.SPRINT;
    let minSt = 100, sawWinded = false, fastWhileLow = 0, top = 0, prev = 0;
    // em círculo (sem bater em nada), segurando Shift o tempo todo
    run(sim, [ik], 60 * 30, (i) => {
      ik.yaw = i * 0.01;
      minSt = Math.min(minSt, h.stamina);
      // sem fôlego não acelera além do trote (só vai freando até ele)
      if (h.winded) { sawWinded = true; if (h.speed > HORSE.trot + 0.1 && h.speed > prev + 1e-4) fastWhileLow++; }
      prev = h.speed;
      if (sawWinded && !h.winded) top = Math.max(top, h.speed);
    });
    expect(sawWinded).toBe(true);
    expect(minSt).toBeGreaterThanOrEqual(0);
    expect(fastWhileLow).toBe(0);
    // recuperado, galopa de novo
    expect(top).toBeGreaterThan(HORSE.trot + 1);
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

  it('quem está nos quadros invulneráveis da cambalhota escapa do atropelo (só é empurrado)', async () => {
    const { sim, ik } = await setup();
    const foe = sim.addKnight({ x: 1.4, y: 0, z: 26 }, Math.PI, 'mail', 'Alvo');
    const ins = [ik, neutralInput(Math.PI)];
    run(sim, ins, 45, (i) => { ik.buttons = i < 2 ? BTN.INTERACT : 0; });
    ik.moveZ = 1;
    const ev = run(sim, ins, 260, () => { ik.buttons = BTN.JOG | BTN.SPRINT; foe.invulnerable = true; });
    expect(ev.some((e) => e.type === 'horse' && e.what === 'trample')).toBe(false);
    expect(foe.hp).toBe(100);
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

  it('cavalo morre com o cavaleiro na sela: ele é jogado ao chão, levanta e não fica preso', async () => {
    const { sim, k, h, ik } = await setup();
    run(sim, [ik], 45, (i) => { ik.buttons = i < 2 ? BTN.INTERACT : 0; });
    expect(k.mount).toBe(h.id);
    h.hurt(1000, sim.rng);
    expect(h.dead).toBe(true);
    expect(sim.events.some((e) => e.type === 'mount' && !e.on && e.thrown)).toBe(true);
    expect(k.mount).toBe(-1);
    expect(h.rider).toBe(-1);
    run(sim, [ik], 300);
    expect(k.state).toBe('stand');
    expect(k.pos.y).toBeLessThan(0.2);
    // não monta no cavalo morto
    run(sim, [ik], 10, (i) => { ik.buttons = i < 2 ? BTN.INTERACT : 0; });
    expect(k.mount).toBe(-1);
    sim.dispose();
  });

  it('cavalo morre enquanto o cavaleiro sobe: ele volta para o chão', async () => {
    const { sim, k, h, ik } = await setup();
    run(sim, [ik], 10, (i) => { ik.buttons = i < 2 ? BTN.INTERACT : 0; });
    expect(k.mountDir).toBe(1);
    h.hurt(1000, sim.rng);
    run(sim, [ik], 60);
    expect(k.mount).toBe(-1);
    expect(h.rider).toBe(-1);
    expect(k.state).toBe('stand');
    sim.dispose();
  });

  it('enquanto um desce, outro não sobe no mesmo cavalo', async () => {
    const { sim, k, h, ik } = await setup();
    const o = sim.addKnight({ x: 2.8, y: 0, z: 0 }, 0, 'duelist', 'B');
    const io = neutralInput(0);
    run(sim, [ik, io], 45, (i) => { ik.buttons = i < 2 ? BTN.INTERACT : 0; });
    run(sim, [ik, io], 12, (i) => { ik.buttons = i < 2 ? BTN.INTERACT : 0; io.buttons = i === 4 || i === 5 ? BTN.INTERACT : 0; });
    expect(k.mountDir).toBe(-1);
    expect(o.mount).toBe(-1);
    expect(h.rider).toBe(k.id);
    run(sim, [ik, io], 40);
    expect(k.mount).toBe(-1);
    expect(h.rider).toBe(-1);
    // agora sim, livre
    run(sim, [ik, io], 50, (i) => { io.buttons = i < 2 ? BTN.INTERACT : 0; });
    expect(o.mount).toBe(h.id);
    sim.dispose();
  });

  it('o coice do empinar poupa os aliados de quem monta', async () => {
    const { sim, k, ik } = await setup();
    const ally = sim.addKnight({ x: 1.4, y: 0, z: 1.7 }, Math.PI, 'gambeson', 'Aliado');
    k.team = 1; ally.team = 1;
    const ins = [ik, neutralInput(Math.PI)];
    run(sim, ins, 45, (i) => { ik.buttons = i < 2 ? BTN.INTERACT : 0; });
    const ev = run(sim, ins, 90, (i) => { ik.buttons = i < 2 ? BTN.ROLL : 0; });
    expect(ev.some((e) => e.type === 'horse' && e.what === 'stomp')).toBe(true);
    expect(ally.state).toBe('stand');
    expect(ally.hp).toBe(100);
    sim.dispose();
  });

  it('desce pelo outro lado quando há muro à esquerda (sem entrar na parede nem ser arremessado)', async () => {
    const w = flatWorld();
    w.statics.push({ pos: { x: 2.6, y: 1.5, z: 0 }, half: { x: 0.25, y: 1.5, z: 4 }, rot: { x: 0, y: 0, z: 0, w: 1 }, mat: 'stone', tag: 'wall' });
    const sim = await Sim.create({ seed: 7, mode: 'sandbox', world: w });
    const k = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'duelist', 'Você');
    const h = sim.addHorse({ x: 1.4, y: 0, z: 0 }, 0);
    const ik = neutralInput(0);
    run(sim, [ik], 30);
    run(sim, [ik], 50, (i) => { ik.buttons = i < 2 ? BTN.INTERACT : 0; });
    expect(k.mount).toBe(h.id);
    run(sim, [ik], 60, (i) => { ik.buttons = i < 2 ? BTN.INTERACT : 0; });
    expect(k.mount).toBe(-1);
    expect(k.state).toBe('stand');
    expect(k.pos.x).toBeLessThan(h.pos.x - 0.6);
    run(sim, [ik], 60);
    expect(Math.abs(k.pos.x - h.pos.x)).toBeLessThan(1.5);
    sim.dispose();
  });

  it('espremido entre muros dos lados e atrás não desce (fica na sela em vez de entrar na parede)', async () => {
    const w = flatWorld();
    const wall = (x: number, z: number, hx: number, hz: number) => ({ pos: { x, y: 1.5, z }, half: { x: hx, y: 1.5, z: hz }, rot: { x: 0, y: 0, z: 0, w: 1 }, mat: 'stone' as const, tag: 'wall' });
    w.statics.push(wall(2.6, 0, 0.25, 6), wall(0.2, 0, 0.25, 6), wall(1.4, -2.4, 1.5, 0.25));
    const sim = await Sim.create({ seed: 7, mode: 'sandbox', world: w });
    const k = sim.addKnight({ x: 1.4, y: 0, z: 2.4 }, Math.PI, 'duelist', 'Você');
    const h = sim.addHorse({ x: 1.4, y: 0, z: 0 }, 0);
    const ik = neutralInput(0);
    run(sim, [ik], 20);
    sim.mountHorse(k, h);
    run(sim, [ik], 50);
    expect(k.mount).toBe(h.id);
    run(sim, [ik], 60, (i) => { ik.buttons = i < 2 ? BTN.INTERACT : 0; });
    expect(k.mount).toBe(h.id);
    expect(k.mountDir).toBe(0);
    sim.dispose();
  });

  it('cabeça e garupa não entram no muro (anda até ele e para antes)', async () => {
    const w = flatWorld();
    w.statics.push({ pos: { x: 1.4, y: 1.5, z: 12 }, half: { x: 4, y: 1.5, z: 0.4 }, rot: { x: 0, y: 0, z: 0, w: 1 }, mat: 'stone', tag: 'wall' });
    const sim = await Sim.create({ seed: 7, mode: 'sandbox', world: w });
    sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'duelist', 'Você');
    const h = sim.addHorse({ x: 1.4, y: 0, z: 0 }, 0);
    const ik = neutralInput(0);
    run(sim, [ik], 30);
    run(sim, [ik], 45, (i) => { ik.buttons = i < 2 ? BTN.INTERACT : 0; });
    ik.moveZ = 1; ik.buttons = BTN.JOG;
    let maxz = 0;
    run(sim, [ik], 400, () => { maxz = Math.max(maxz, h.pos.z); });
    // muro em z = 11,6: o focinho (1,25 m à frente) fica fora
    expect(maxz).toBeLessThan(11.6 - HORSE.nose + 0.05);
    expect(maxz).toBeGreaterThan(11.6 - HORSE.nose - 0.3);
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
  it('duelo com cavalos: um atrás e à esquerda, fora da luta; treino ao alcance de E; torneio e sem a opção, nenhum', async () => {
    const { Match } = await import('../src/game/match.ts');
    const cfg = { mode: 'duel' as const, seed: 3, loadout: 'duelist', foe: 'duelist', difficulty: 'cavaleiro' as const, ai: 'bot' as const };
    const m = await Match.create({ ...cfg, horses: true });
    expect(m.sim.horses.length).toBe(1);
    for (let i = 0; i < 20; i++) m.step(neutralInput(m.player!.yaw));
    const p = m.player!, h = m.sim.horses[0];
    expect(Math.hypot(h.pos.x - p.pos.x, h.pos.z - p.pos.z)).toBeGreaterThan(4);
    // atrás do jogador (não entre ele e o adversário)
    const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw);
    expect((h.pos.x - p.pos.x) * fx + (h.pos.z - p.pos.z) * fz).toBeLessThan(-1);
    m.dispose();
    const mt = await Match.create({ ...cfg, mode: 'sandbox', ai: 'idle', horses: true });
    for (let i = 0; i < 20; i++) mt.step(neutralInput(mt.player!.yaw));
    expect(mt.sim.nearHorse(mt.player!)?.id ?? -1).toBe(0);
    mt.dispose();
    const m3 = await Match.create({ ...cfg, champion: 'x', horses: true });
    expect(m3.sim.horses.length).toBe(0);
    m3.dispose();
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

  it('na liça o bot acerta o golpe na passagem (arma antes de chegar, do lado do alvo)', async () => {
    const { Match } = await import('../src/game/match.ts');
    const m = await Match.create({ mode: 'duel', seed: 5, loadout: 'duelist', foe: 'duelist', difficulty: 'campeao', ai: 'bot', map: 'tiltyard', mounted: true });
    const foe = m.sim.knights.find((k) => k !== m.player)!;
    let hits = 0;
    for (let i = 0; i < 60 * 15 && hits === 0; i++) {
      m.step(neutralInput(m.player!.yaw));
      for (const e of m.sim.events) if (e.type === 'hit' && e.attacker === foe.id && e.victim === m.player!.id) hits++;
    }
    expect(hits).toBeGreaterThan(0);
    m.dispose();
  });

  it('duelo a cavalo: quem investe bem na cara do bot não fica emperrado focinho com focinho', async () => {
    const { Match } = await import('../src/game/match.ts');
    const m = await Match.create({ mode: 'duel', seed: 3, loadout: 'spearman', foe: 'duelist', difficulty: 'escudeiro', ai: 'bot', map: 'tiltyard', mounted: true });
    const p = m.player!, f = m.foe!;
    const fr = neutralInput(p.yaw);
    let stuck = 0, maxStuck = 0, near = 0;
    for (let i = 0; i < 60 * 30 && !m.result; i++) {
      // jogador novato: mira o bot, segura W e clica quando está perto
      const dx = f.pos.x - p.pos.x, dz = f.pos.z - p.pos.z, d = Math.hypot(dx, dz);
      fr.yaw = Math.atan2(dx, dz); fr.moveZ = 1; fr.moveX = 0; fr.buttons = BTN.JOG | (d > 10 ? BTN.SPRINT : 0) | (i % 20 === 0 && d < 4 ? BTN.ATTACK : 0);
      m.step({ ...fr });
      m.pending.length = 0;
      const hp = m.sim.horses[p.mount], hf = m.sim.horses[f.mount];
      if (d < 4) near++;
      if (d < 4 && hp && hf && Math.abs(hp.speed) < 1 && Math.abs(hf.speed) < 1) maxStuck = Math.max(maxStuck, ++stuck); else stuck = 0;
    }
    expect(near).toBeGreaterThan(0); // chegaram a se cruzar
    // antes: 8,5 s parados cara a cara; agora desviam e passam
    expect(maxStuck / 60).toBeLessThan(2);
    m.dispose();
  });

  it('duelo a cavalo bot contra bot: passam esquerda com esquerda a ~1 m, golpeiam no tempo e a luta acaba (antes: 0–1 golpe em 120 s, ninguém caía)', async () => {
    const { Match } = await import('../src/game/match.ts');
    const pairs = [['maceman', 'fullplate'], ['mail', 'duelist'], ['axeman', 'axeman'], ['spearman', 'mail']];
    let ended = 0, hits = 0, crossings = 0;
    for (let s = 0; s < pairs.length; s++) {
      const m = await Match.create({ mode: 'duel', seed: s + 1, loadout: pairs[s][0], foe: pairs[s][1], difficulty: 'cavaleiro', ai: 'bot', map: 'tiltyard', mounted: true });
      m.autopilot('cavaleiro');
      const [a, b] = m.sim.knights;
      let down = false, prevD = 1e9, falling = false;
      for (let i = 0; i < 60 * 90 && !m.result && !down; i++) {
        m.step(null);
        m.pending.length = 0;
        for (const e of m.sim.events) if (e.type === 'hit' && e.damage > 1) hits++;
        if (m.sim.horses.some((h) => h.dead)) down = true;
        // passagem: a distância para de cair perto do outro; os dois montados, de lado (sem trombar de frente)
        const d = a.distanceTo(b);
        if (d > prevD && !falling && prevD < 4 && a.mount >= 0 && b.mount >= 0) { crossings++; expect(prevD).toBeGreaterThan(0.6); falling = true; }
        if (d < prevD) falling = false;
        prevD = d;
      }
      if (m.result || down) ended++;
      m.dispose();
    }
    expect(crossings).toBeGreaterThanOrEqual(pairs.length);
    expect(hits).toBeGreaterThanOrEqual(pairs.length * 2);
    expect(ended).toBeGreaterThanOrEqual(3);
  }, 120_000);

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

describe('cavalo e cerca', () => {
  it('a galope contra a paliçada baixa da liça: a cabeça e o peito param na cerca, não passam por ela', async () => {
    const { tiltyardWorld } = await import('../src/sim/world/arenas.ts');
    for (const ang of [0, 0.5, 1.0]) {
      const sim = await Sim.create({ seed: 1, mode: 'sandbox', world: tiltyardWorld() });
      // a cerca de x = −60 (tábuas de 0,16 m, 1,1 m de altura): vai para −x, de frente e de viés
      const yaw = -Math.PI / 2 + ang;
      const k = sim.addKnight({ x: -48, y: 0, z: -1.5 }, yaw, 'duelist', 'A');
      const h = sim.addHorse({ x: -48, y: 0, z: 0 }, yaw);
      sim.mountHorse(k, h);
      const ik = neutralInput(yaw);
      run(sim, [ik], 40);
      let nose = 0;
      run(sim, [ik], 60 * 5, () => {
        ik.moveZ = 1; ik.buttons = BTN.JOG | BTN.SPRINT;
        nose = Math.min(nose, h.pos.x + Math.sin(h.yaw) * HORSE.nose);
      });
      // antes o focinho entrava 0,6 m além da cerca (só o meio do corpo batia nela)
      expect(nose, `viés ${ang}`).toBeGreaterThan(-60 + 0.08 - 0.05);
      sim.dispose();
    }
  });
});

describe('liça a cavalo (treino)', () => {
  it('o boneco fica à sua frente, a ~26 m (visível da sela); arco, besta, cajado e adaga vão de Duelista', async () => {
    const { Match, saddleLoadout, TILT_DUMMY_DIST } = await import('../src/game/match.ts');
    expect(saddleLoadout('gambeson')).toBe('duelist');
    expect(saddleLoadout('archer')).toBe('duelist');
    expect(saddleLoadout('crossbowman')).toBe('duelist');
    expect(saddleLoadout('sorcerer')).toBe('duelist');
    expect(saddleLoadout('spearman')).toBe('spearman');
    expect(saddleLoadout('maceman')).toBe('maceman');
    const m = await Match.create({ mode: 'sandbox', seed: 6, loadout: 'gambeson', foe: 'mail', difficulty: 'cavaleiro', ai: 'idle', map: 'tiltyard', mounted: true, testProps: 0 });
    const p = m.player!, f = m.foe!;
    expect(p.eq.weapon?.type).toBe('longsword');
    expect(p.distanceTo(f)).toBeGreaterThan(TILT_DUMMY_DIST - 1);
    expect(p.distanceTo(f)).toBeLessThan(TILT_DUMMY_DIST + 1);
    // de frente: o boneco está no rumo para onde você olha ao entrar
    const dx = f.pos.x - p.pos.x, dz = f.pos.z - p.pos.z, d = Math.hypot(dx, dz);
    expect((dx * Math.sin(p.yaw) + dz * Math.cos(p.yaw)) / d).toBeGreaterThan(0.95);
    expect(p.mount).toBeGreaterThanOrEqual(0); expect(f.mount).toBeGreaterThanOrEqual(0);
    m.dispose();
  });
});

describe('cavalos não se atravessam', () => {
  /** corpo no chão como segmento garupa→focinho */
  const seg = (h: { pos: { x: number; z: number }; yaw: number }) => {
    const fx = Math.sin(h.yaw), fz = Math.cos(h.yaw);
    return [h.pos.x - fx * HORSE.rump, h.pos.z - fz * HORSE.rump, h.pos.x + fx * HORSE.nose, h.pos.z + fz * HORSE.nose];
  };
  const ptSeg = (px: number, pz: number, s: number[]) => {
    const ex = s[2] - s[0], ez = s[3] - s[1];
    const t = Math.max(0, Math.min(1, ((px - s[0]) * ex + (pz - s[1]) * ez) / (ex * ex + ez * ez)));
    return Math.hypot(px - s[0] - ex * t, pz - s[1] - ez * t);
  };
  /** menor distância entre os dois corpos (amostrando um contra o outro, nos dois sentidos) */
  const bodyGap = (a: { pos: { x: number; z: number }; yaw: number }, b: { pos: { x: number; z: number }; yaw: number }) => {
    const sa = seg(a), sb = seg(b);
    let d = Infinity;
    for (let i = 0; i <= 20; i++) {
      const t = i / 20;
      d = Math.min(d, ptSeg(sa[0] + (sa[2] - sa[0]) * t, sa[1] + (sa[3] - sa[1]) * t, sb), ptSeg(sb[0] + (sb[2] - sb[0]) * t, sb[1] + (sb[3] - sb[1]) * t, sa));
    }
    return d;
  };
  const nose = (h: { pos: { x: number; z: number }; yaw: number }) => ({ x: h.pos.x + Math.sin(h.yaw) * HORSE.nose, z: h.pos.z + Math.cos(h.yaw) * HORSE.nose });

  async function two(a: { x: number; z: number; yaw: number }, b: { x: number; z: number; yaw: number }, world = flatWorld()) {
    const sim = await Sim.create({ seed: 9, mode: 'sandbox', world });
    const ka = sim.addKnight({ x: a.x - 1.5, y: 0, z: a.z }, a.yaw, 'duelist', 'A');
    const kb = sim.addKnight({ x: b.x - 1.5, y: 0, z: b.z }, b.yaw, 'duelist', 'B');
    const ha = sim.addHorse({ x: a.x, y: 0, z: a.z }, a.yaw);
    const hb = sim.addHorse({ x: b.x, y: 0, z: b.z }, b.yaw);
    sim.mountHorse(ka, ha); sim.mountHorse(kb, hb);
    const ia = neutralInput(a.yaw), ib = neutralInput(b.yaw);
    run(sim, [ia, ib], 50);
    expect(ka.mount).toBe(ha.id); expect(kb.mount).toBe(hb.id);
    return { sim, ha, hb, ia, ib };
  }

  it('de frente, os dois andando um contra o outro: as cabeças não se encostam', async () => {
    const { sim, ha, hb, ia, ib } = await two({ x: 0, z: 0, yaw: 0 }, { x: 0.2, z: 6, yaw: Math.PI });
    let minGap = Infinity, minNose = Infinity;
    run(sim, [ia, ib], 240, () => {
      ia.moveZ = 1; ib.moveZ = 1; ia.buttons = ib.buttons = BTN.JOG;
      minGap = Math.min(minGap, bodyGap(ha, hb));
      const na = nose(ha), nb = nose(hb);
      minNose = Math.min(minNose, Math.hypot(na.x - nb.x, na.z - nb.z));
    });
    expect(minGap).toBeGreaterThan(0.45);
    expect(minNose).toBeGreaterThan(0.45);
    // de cara, cada um desvia a cabeça para a direita e os dois passam um pelo outro (sem atravessar: a folga acima);
    // antes ficavam focinho com focinho até alguém dar ré
    expect(hb.pos.z).toBeLessThan(ha.pos.z);
    expect(Math.abs(hb.pos.x - ha.pos.x)).toBeGreaterThan(0.9);
    sim.dispose();
  });

  it('lado a lado, virando um para o outro parado: a cabeça não entra no corpo do vizinho', async () => {
    const { sim, ha, hb, ia, ib } = await two({ x: 0, z: 0, yaw: 0 }, { x: 1.3, z: 0, yaw: 0 });
    let minGap = Infinity;
    // A quer virar para a esquerda (para B, em +x) e B para a direita (para A): S/D com a câmera atrás
    run(sim, [ia, ib], 180, () => {
      ia.yaw = 0; ia.moveX = -1; ia.moveZ = 0.15;
      ib.yaw = 0; ib.moveX = 1; ib.moveZ = 0.15;
      minGap = Math.min(minGap, bodyGap(ha, hb));
    });
    expect(minGap).toBeGreaterThan(0.45);
    sim.dispose();
  });

  it('trotando contra o flanco de um cavalo parado: para com o focinho fora dele', async () => {
    const { sim, ha, hb, ia, ib } = await two({ x: 0, z: 0, yaw: 0 }, { x: 0, z: 5, yaw: Math.PI / 2 });
    let minGap = Infinity;
    run(sim, [ia, ib], 200, () => { ia.moveZ = 1; ia.buttons = BTN.JOG; minGap = Math.min(minGap, bodyGap(ha, hb)); });
    expect(minGap).toBeGreaterThan(0.45);
    expect(ha.pos.z).toBeGreaterThan(2.5);
    sim.dispose();
  });

  it('girando parado ao lado do muro: focinho e garupa ficam fora dele, e virar para longe continua livre', async () => {
    const w = flatWorld();
    // face do muro em x = 2,05
    w.statics.push({ pos: { x: 2.3, y: 1.5, z: 0 }, half: { x: 0.25, y: 1.5, z: 8 }, rot: { x: 0, y: 0, z: 0, w: 1 }, mat: 'stone', tag: 'wall' });
    const sim = await Sim.create({ seed: 7, mode: 'sandbox', world: w });
    const k = sim.addKnight({ x: -0.5, y: 0, z: 0 }, 0, 'duelist', 'Você');
    const h = sim.addHorse({ x: 1.4, y: 0, z: 0 }, 0);
    sim.mountHorse(k, h);
    const ik = neutralInput(0);
    run(sim, [ik], 50);
    expect(k.mount).toBe(h.id);
    let maxX = -Infinity;
    const track = () => {
      const fx = Math.sin(h.yaw);
      maxX = Math.max(maxX, h.pos.x + fx * HORSE.nose, h.pos.x - fx * HORSE.rump);
    };
    // pede para girar para o muro (direita, +x), nos dois sentidos, insistindo
    for (const side of [1, -1]) {
      run(sim, [ik], 240, () => { ik.yaw = h.yaw + 2.0 * side; ik.moveZ = 1; ik.moveX = 0; ik.buttons = 0; track(); });
    }
    expect(maxX).toBeLessThan(2.05 + 0.03);
    // encostado no muro, girar para o lado que tira a ponta de perto dele: gira à vontade
    const s = -Math.sign(Math.sin(h.yaw) * Math.cos(h.yaw)) || 1;
    let turned = 0, prev = h.yaw;
    run(sim, [ik], 120, () => {
      ik.yaw = h.yaw + 1.0 * s; ik.moveZ = 1;
      let d = h.yaw - prev; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
      turned += Math.abs(d); prev = h.yaw; track();
    });
    expect(turned).toBeGreaterThan(0.5);
    expect(maxX).toBeLessThan(2.05 + 0.03);
    sim.dispose();
  });

  it('determinístico com vários cavalos se esbarrando', async () => {
    const hash = async () => {
      const { sim, ia, ib } = await two({ x: 0, z: 0, yaw: 0.3 }, { x: 1.0, z: 4, yaw: Math.PI });
      run(sim, [ia, ib], 200, (i) => { ia.moveZ = 1; ib.moveZ = 1; ib.moveX = i % 60 < 30 ? 1 : -1; ia.buttons = ib.buttons = BTN.JOG; });
      const v = sim.stateHash(); sim.dispose(); return v;
    };
    expect(await hash()).toBe(await hash());
  });
});
