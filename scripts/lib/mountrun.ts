// Duelo a cavalo bot×bot headless (Node): os dois montados na liça, cada um com o seu RiderBot.
import { Match } from '../../src/game/match.ts';
import { DIFFICULTIES, type Difficulty } from '../../src/sim/ai/duelist.ts';

export interface MountResult { seed: number; loA: string; loB: string; dur: number; dead: number; horseDead: number; hits: number; horseHits: number; firstHit: number; firstDown: number; unhorsed: number; swings: number; crashes: number }

export const MOUNT_LOADOUTS = ['duelist', 'spearman', 'axeman', 'maceman', 'brute', 'mail', 'fullplate'];

export async function runMounted(seed: number, loA: string, loB: string, diff: Difficulty = 'cavaleiro', maxSec = 120, spar = false): Promise<MountResult> {
  const m = await Match.create({ mode: 'duel', seed, loadout: loA, foe: loB, difficulty: diff, ai: 'bot', map: 'tiltyard', mounted: true });
  m.autopilot(diff);
  // o piloto automático não muda o golpe do jogador; aqui os dois são bots da mesma dificuldade
  for (const k of m.sim.knights) k.combat.swing = DIFFICULTIES[diff].swing ?? 1;
  // treino: ninguém morre nem cai do cavalo morto (mede passagens, golpes e trombadas no tempo todo)
  if (spar) for (const k of m.sim.knights) k.training = k.spar = true;
  const r: MountResult = { seed, loA, loB, dur: maxSec, dead: 0, horseDead: 0, hits: 0, horseHits: 0, firstHit: -1, firstDown: -1, unhorsed: 0, swings: 0, crashes: 0 };
  const T = maxSec * 60;
  for (let i = 0; i < T && !m.result; i++) {
    m.step(null);
    m.pending.length = 0;
    for (const e of m.sim.events) {
      if (e.type === 'hit' && e.damage > 1) { r.hits++; if (r.firstHit < 0) r.firstHit = i / 60; }
      else if (e.type === 'horseHit') r.horseHits++;
      else if (e.type === 'mount' && !e.on && e.thrown) r.unhorsed++;
      else if (e.type === 'horse' && e.what === 'crash') r.crashes++;
    }
    const hd = m.sim.horses.filter((h) => h.dead).length;
    if (hd > r.horseDead) { r.horseDead = hd; if (r.firstDown < 0) r.firstDown = i / 60; }
  }
  r.swings = ((m as unknown as { riders: ({ swings: number } | null)[] }).riders).reduce((a, x) => a + (x?.swings ?? 0), 0);
  if (m.result) { r.dur = m.result.at; r.dead = 1; if (r.firstDown < 0) r.firstDown = r.dur; }
  m.dispose();
  return r;
}
