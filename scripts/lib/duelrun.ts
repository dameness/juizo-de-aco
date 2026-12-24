// Duelo bot×bot headless (Node): usado por `npm run duelos` e pelo teste dos 100 duelos.
import { Sim } from '../../src/sim/sim.ts';
import { neutralInput } from '../../src/sim/input.ts';
import { courtyardWorld } from '../../src/sim/world/arenas.ts';
import { DIFFICULTIES, DuelBot, type Difficulty } from '../../src/sim/ai/duelist.ts';

export interface DuelResult {
  seed: number; loA: string; loB: string; dur: number; winner: -1 | 0 | 1; cause: string; nan: boolean;
  hits: number; gaps: number; parries: number; blocks: number; severs: number; executions: number; rolls: number; kicks: number;
  grabs: number; grabbed: number; techs: Record<string, number>;
}

export const DUEL_LOADOUTS = ['duelist', 'mail', 'fullplate', 'brute', 'duelist', 'mail'];

export async function runDuel(seed: number, loA: string, loB: string, dA: Difficulty = 'cavaleiro', dB: Difficulty = dA, maxSec = 180): Promise<DuelResult> {
  const world = courtyardWorld();
  const sim = await Sim.create({ seed, mode: 'duel', world });
  const [sa, sb] = world.spawns;
  const a = sim.addKnight(sa.pos, sa.yaw, loA, 'A');
  const b = sim.addKnight(sb.pos, sb.yaw, loB, 'B');
  const bots = [new DuelBot(a, dA, seed * 2 + 1), new DuelBot(b, dB, seed * 2 + 2)];
  // golpe mais lento do Escudeiro (na partida quem aplica é Match.spawn)
  a.combat.swing = DIFFICULTIES[dA].swing ?? 1; b.combat.swing = DIFFICULTIES[dB].swing ?? 1;
  const ins = [neutralInput(sa.yaw), neutralInput(sb.yaw)];
  const r: DuelResult = { seed, loA, loB, dur: maxSec, winner: -1, cause: 'tempo', nan: false, hits: 0, gaps: 0, parries: 0, blocks: 0, severs: 0, executions: 0, rolls: 0, kicks: 0, grabs: 0, grabbed: 0, techs: {} };
  let end = -1;
  const maxT = maxSec * 60;
  for (let i = 0; i < maxT; i++) {
    bots[0].think(b, ins[0]); bots[1].think(a, ins[1]);
    sim.step(ins);
    for (const e of sim.events) {
      if (e.type === 'hit' && e.damage > 1) { r.hits++; if (e.gap) r.gaps++; }
      else if (e.type === 'parry') r.parries++;
      else if (e.type === 'grab') { r.grabs++; if (e.ok) r.grabbed++; }
      else if (e.type === 'grapple') { const key = e.move + (e.ok ? '' : '-falhou'); r.techs[key] = (r.techs[key] ?? 0) + 1; }
      else if (e.type === 'clash' && !e.parry && e.blocker >= 0) r.blocks++;
      else if (e.type === 'sever') r.severs++;
      else if (e.type === 'execution') r.executions++;
      else if (e.type === 'roll') r.rolls++;
      else if (e.type === 'kick') r.kicks++;
      else if (e.type === 'death' && end < 0) r.cause = `${e.cause}/${e.region}`;
    }
    for (const k of [a, b]) {
      if (!Number.isFinite(k.pos.x) || !Number.isFinite(k.hp) || !Number.isFinite(k.stamina)) r.nan = true;
      for (const p of k.body.pos) if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) r.nan = true;
    }
    if (r.nan) break;
    if ((a.dead || b.dead) && end < 0) end = i;
    // segue um pouco depois da morte (queda, execução em curso) para pegar NaN no ragdoll morto
    if (end >= 0 && i > end + 90) break;
  }
  if (end >= 0) {
    r.dur = end / 60;
    r.winner = a.dead && !b.dead ? 1 : b.dead && !a.dead ? 0 : -1;
  }
  sim.dispose();
  return r;
}
