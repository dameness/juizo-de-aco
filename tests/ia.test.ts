// F4: IA de duelo. Percepção com atraso, mira na fresta, parry no tempo; dificuldade muda reação e erro.
import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim.ts';
import { BTN, neutralInput } from '../src/sim/input.ts';
import { courtyardWorld, flatWorld } from '../src/sim/world/arenas.ts';
import { DIFFICULTIES, DuelBot } from '../src/sim/ai/duelist.ts';

describe('IA de duelo', () => {
  it('dificuldades: reação e erro crescem do carrasco ao escudeiro', () => {
    const order = ['carrasco', 'campeao', 'cavaleiro', 'escudeiro'] as const;
    for (let i = 1; i < order.length; i++) {
      expect(DIFFICULTIES[order[i]].reaction).toBeGreaterThan(DIFFICULTIES[order[i - 1]].reaction);
      expect(DIFFICULTIES[order[i]].error).toBeGreaterThan(DIFFICULTIES[order[i - 1]].error);
    }
  });

  it('contra placa o bot estoca nas frestas; contra gibão corta', async () => {
    for (const [foe, want] of [['fullplate', 'thrust'], ['gambeson', 'cut']] as const) {
      const sim = await Sim.create({ seed: 4, mode: 'duel', world: flatWorld() });
      const a = sim.addKnight({ x: 0, y: 0, z: -2 }, 0, 'duelist', 'A');
      const v = sim.addKnight({ x: 0, y: 0, z: 2 }, Math.PI, foe, 'V');
      // seed da IA 1: em 10 seeds o carrasco mata o boneco de placa em todas (a 9 deixava vivo por azar, ~66 de vida)
      const bot = new DuelBot(a, 'carrasco', 1);
      const ia = neutralInput(), iv = neutralInput(Math.PI);
      const techs: string[] = [];
      for (let i = 0; i < 60 * 25 && !v.dead; i++) {
        bot.think(v, ia);
        sim.step([ia, iv]);
        for (const e of sim.events) if (e.type === 'swing' && e.knight === 0) techs.push(bot.lastTech);
      }
      const thrusts = techs.filter((t) => /visor|garganta|virilha|peito|rosto/.test(t)).length;
      const cuts = techs.filter((t) => /vertical|alto|medio|baixo/.test(t)).length;
      expect(techs.length).toBeGreaterThan(0);
      if (want === 'thrust') expect(thrusts).toBeGreaterThan(cuts);
      else expect(cuts).toBeGreaterThan(0);
      // o boneco parado não sobrevive a um bot carrasco
      expect(v.dead || v.hp < 60, `${foe}: hp ${v.hp.toFixed(1)} techs ${techs.length}`).toBe(true);
      sim.dispose();
    }
  }, 60_000);

  it('o Escudeiro é fácil de verdade: chega andando, não agarra, não executa quem está de pé e demora a matar quem nem luta', async () => {
    const { Match } = await import('../src/game/match.ts');
    // antes (mesmos 6 duelos, jogador parado mirando o bot): corria o pátio, ~10 agarrões, executava, matava em ~18 s
    let grabs = 0, standExecs = 0, topSpeed = 0, deaths = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const foe = ['duelist', 'mail', 'brute', 'axeman', 'maceman', 'spearman'][seed - 1];
      const m = await Match.create({ mode: 'duel', seed, loadout: seed % 2 ? 'sorcerer' : 'crossbowman', foe, difficulty: 'escudeiro', ai: 'bot' });
      const p = m.player!, f = m.foe!;
      const fr = neutralInput(p.yaw);
      for (let i = 0; i < 60 * 20 && !p.dead; i++) {
        fr.yaw = Math.atan2(f.pos.x - p.pos.x, f.pos.z - p.pos.z);
        const standing = p.state === 'stand';
        m.step({ ...fr });
        if (p.distanceTo(f) > 2.5) topSpeed = Math.max(topSpeed, Math.hypot(f.vel.x, f.vel.z));
        for (const e of m.sim.events) {
          if (e.type === 'grab' && e.knight === f.id) grabs++;
          if (e.type === 'execution' && e.knight === f.id && standing) standExecs++;
        }
        m.pending.length = 0;
      }
      if (p.dead) deaths++;
      m.dispose();
    }
    expect(grabs).toBeLessThanOrEqual(1);
    expect(standExecs).toBe(0);
    expect(topSpeed).toBeLessThan(2.2); // anda (~1,5 m/s); correndo passava de 3
    expect(deaths).toBeLessThanOrEqual(3);
  }, 120_000);

  it('o carrasco faz parry de cortes repetidos; o escudeiro bem menos', async () => {
    // Taxa de aparo sobre os cortes que o atacante soltou, em 8 seeds: com 3 seeds a contagem era sorte (o bot mata o
    // atacante cedo e cada técnica nova da IA muda a sequência aleatória). 24 seeds: Carrasco ~16%, Escudeiro ~2%.
    const parries: Record<string, number> = {}, rate: Record<string, number> = {};
    for (const d of ['carrasco', 'escudeiro'] as const) {
      let n = 0, swings = 0;
      for (let seed = 1; seed <= 8; seed++) {
        const sim = await Sim.create({ seed, mode: 'duel', world: courtyardWorld() });
        const a = sim.addKnight({ x: 0, y: 0, z: -0.8 }, 0, 'duelist', 'A');
        const v = sim.addKnight({ x: 0, y: 0, z: 0.85 }, Math.PI, 'duelist', 'V');
        const bot = new DuelBot(v, d, seed);
        const ia = neutralInput(0), iv = neutralInput(Math.PI);
        for (let i = 0; i < 60 * 14; i++) {
          // o atacante corta a cada 1,2 s, alternando a altura
          const ph = i % 72;
          ia.buttons = ph < 2 ? BTN.ATTACK : 0;
          ia.pitch = [0, 0.4, -0.3][Math.floor(i / 72) % 3];
          ia.lockTarget = v.id;
          bot.think(a, iv);
          sim.step([ia, iv]);
          for (const e of sim.events) {
            if (e.type === 'parry' && e.knight === v.id) n++;
            if (e.type === 'swing' && e.knight === a.id) swings++;
          }
          if (v.dead || a.dead) break;
        }
        sim.dispose();
      }
      parries[d] = n;
      rate[d] = n / Math.max(1, swings);
    }
    expect(parries.carrasco).toBeGreaterThan(4);
    expect(rate.carrasco).toBeGreaterThan(0.08);
    expect(rate.carrasco).toBeGreaterThan(rate.escudeiro * 2);
  }, 90_000);
});
