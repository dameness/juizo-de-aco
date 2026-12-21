import { describe, it, expect } from 'vitest';
import { Sim } from '../src/sim/sim.ts';
import { flatWorld } from '../src/sim/world/arenas.ts';
import { BTN, neutralInput } from '../src/sim/input.ts';
import { Match, TEAM_FIELD } from '../src/game/match.ts';

/** A golpeia B de perto (cortes e chutes alternados) por 4 s; devolve o dano que B levou. */
async function strike(teamA: number, teamB: number): Promise<{ hp: number; hits: number; kicks: number }> {
  const sim = await Sim.create({ seed: 4, mode: 'duel', world: flatWorld() });
  const a = sim.addKnight({ x: 0, y: 0, z: -0.65 }, 0, 'duelist', 'A');
  const b = sim.addKnight({ x: 0, y: 0, z: 0.65 }, Math.PI, 'gambeson', 'B');
  a.team = teamA; b.team = teamB;
  const ins = [neutralInput(0), neutralInput(Math.PI)];
  let hits = 0, kicks = 0;
  for (let i = 0; i < 240; i++) {
    const ph = i % 60;
    ins[0].buttons = ph < 2 ? (i % 120 < 60 ? BTN.ATTACK : BTN.KICK) : 0;
    sim.step(ins);
    for (const e of sim.events) {
      if (e.type === 'hit' && e.victim === b.id) hits++;
      if (e.type === 'kick' && e.knight === a.id && e.victim === b.id) kicks++;
    }
  }
  const hp = b.hp;
  sim.dispose();
  return { hp, hits, kicks };
}

describe('batalha em times', () => {
  it('aliado não é inimigo: lâmina e chute passam reto; sem time, todos contra todos', async () => {
    const enemy = await strike(0, 1);
    expect(enemy.hits).toBeGreaterThan(0);
    expect(enemy.hp).toBeLessThan(100);
    const ally = await strike(0, 0);
    expect(ally.hits).toBe(0);
    expect(ally.kicks).toBe(0);
    expect(ally.hp).toBe(100);
    const ffa = await strike(-1, -1);
    expect(ffa.hits).toBeGreaterThan(0);
  });

  it('4×4 só de bots termina com um lado de pé, sem fogo amigo nem NaN', async () => {
    const m = await Match.create({ mode: 'team', seed: 2, loadout: 'duelist', foe: 'duelist', difficulty: 'cavaleiro', ai: 'bot', teamSize: 4, allBots: true });
    const ks = m.sim.knights;
    expect(ks.length).toBe(8);
    expect(ks.filter((k) => k.team === 0).length).toBe(4);
    let friendly = 0, nan = false;
    for (let i = 0; i < 60 * 180 && !m.result; i++) {
      m.step(null);
      for (const e of m.sim.events) {
        if (e.type === 'hit' && ks[e.attacker].team === ks[e.victim].team) friendly++;
        if (e.type === 'execution' && ks[e.knight].team === ks[e.victim].team) friendly++;
        if (e.type === 'parry' && ks[e.knight].team === ks[e.victim].team) friendly++;
      }
      for (const k of ks) if (!Number.isFinite(k.pos.x) || !Number.isFinite(k.hp)) nan = true;
      if (nan) break;
    }
    expect(nan).toBe(false);
    expect(friendly).toBe(0);
    expect(m.result).not.toBeNull();
    const w = m.result!.team!;
    expect(w === 0 || w === 1).toBe(true);
    expect(m.teamAlive(w)).toBeGreaterThan(0);
    expect(m.teamAlive(1 - w)).toBe(0);
    // abates batem com as mortes (quem morreu de golpe tem matador)
    const deaths = ks.filter((k) => k.dead).length;
    expect(m.stats.reduce((n, s) => n + s.kills, 0)).toBeLessThanOrEqual(deaths);
    m.dispose();
  }, 60_000);
});

describe('batalha em times: cavalaria', () => {
  it('bots montam os cavalos de trás, acertam da sela, não passam por cima dos aliados e a batalha acaba', async () => {
    const m = await Match.create({ mode: 'team', seed: 3, loadout: 'duelist', foe: 'duelist', difficulty: 'cavaleiro', ai: 'bot', teamSize: 4, allBots: true, horses: true });
    const { sim } = m;
    const ks = sim.knights;
    expect(sim.horses.length).toBe(4);
    let saddle = 0, friendly = 0, allyHorse = 0, bump = 0, outside = 0, mountedAt8 = [0, 0];
    const last = new Map<string, number>();
    for (let i = 0; i < 60 * 200 && !m.result; i++) {
      m.step(null);
      for (const e of sim.events) {
        if (e.type === 'hit' && e.damage > 1 && ks[e.attacker].mount >= 0) saddle++;
        if (e.type === 'hit' && ks[e.attacker].team === ks[e.victim].team) friendly++;
        if (e.type === 'horseHit') { const h = sim.horses[e.horse]; if (h.rider >= 0 && ks[h.rider].team === ks[e.attacker].team) allyHorse++; }
      }
      if (sim.tick === 60 * 8) mountedAt8 = [0, 1].map((t) => ks.filter((k) => k.team === t && k.mount >= 0).length);
      for (const h of sim.horses) {
        if (h.dead || h.rider < 0) continue;
        const r = ks[h.rider];
        // a cavalaria fica na esplanada (TEAM_FIELD: ±40 m em x, ±24 m em z), com folga para a volta
        if (Math.abs(r.pos.x - TEAM_FIELD.cx) > TEAM_FIELD.hx + 6 || Math.abs(r.pos.z - TEAM_FIELD.cz) > TEAM_FIELD.hz + 6) outside++;
        if (h.speed < 4) continue;
        const fx = Math.sin(h.yaw), fz = Math.cos(h.yaw);
        for (const k of ks) {
          if (k.dead || k === r || k.mount >= 0 || k.team !== r.team) continue;
          const dx = k.pos.x - h.pos.x, dz = k.pos.z - h.pos.z;
          if (Math.abs(dx * fx + dz * fz - 0.2) < 1.2 && Math.abs(dx * fz - dz * fx) < 0.75) {
            const key = `${h.id}:${k.id}`;
            if ((last.get(key) ?? -1e9) < sim.tick - 60) bump++;
            last.set(key, sim.tick);
          }
        }
      }
    }
    // os dois de cada linha mais perto dos cavalos montaram
    expect(mountedAt8).toEqual([2, 2]);
    expect(saddle).toBeGreaterThan(2);
    expect(friendly).toBe(0);
    expect(allyHorse).toBe(0);
    // aliado a pé no caminho de um cavalo a galope do time: raro (sem desvio eram ~7 por batalha)
    expect(bump).toBeLessThanOrEqual(3);
    expect(outside).toBe(0);
    expect(m.result).not.toBeNull();
    const w = m.result!.team!;
    expect(m.teamAlive(w)).toBeGreaterThan(0);
    expect(m.teamAlive(1 - w)).toBe(0);
    m.dispose();
  }, 120_000);

  it('o cavalo mais perto de você fica esperando no começo; o outro do seu lado vai para um bot', async () => {
    const m = await Match.create({ mode: 'team', seed: 5, loadout: 'duelist', foe: 'duelist', difficulty: 'cavaleiro', ai: 'bot', teamSize: 4, horses: true });
    const p = m.player!;
    const mine = m.sim.horses.filter((h) => h.pos.z < p.pos.z);
    for (let i = 0; i < 60 * 8; i++) m.step(null);
    // você parado: um dos dois cavalos atrás da sua linha continua livre, o outro tem um aliado em cima
    expect(mine.length).toBe(2);
    expect(mine.filter((h) => h.free).length).toBe(1);
    expect(mine.filter((h) => h.rider >= 0 && m.sim.knights[h.rider].team === p.team).length).toBe(1);
    m.dispose();
  }, 60_000);

  it('sem acertar ninguém da sela, desce e luta a pé (a batalha de Escudeiros acaba)', async () => {
    const m = await Match.create({ mode: 'team', seed: 1, loadout: 'duelist', foe: 'duelist', difficulty: 'escudeiro', ai: 'bot', teamSize: 4, allBots: true, horses: true });
    let downs = 0;
    for (let i = 0; i < 60 * 240 && !m.result; i++) {
      m.step(null);
      for (const e of m.sim.events) if (e.type === 'mount' && !e.on && !e.thrown) downs++;
    }
    expect(m.result).not.toBeNull();
    expect(downs).toBeGreaterThan(0);
    m.dispose();
  }, 120_000);
});
