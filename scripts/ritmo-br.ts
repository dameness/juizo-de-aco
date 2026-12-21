// Ritmo do BR só de bots (Node, sem render): para cada seed mede a duração da partida, a primeira morte e o momento em
// que restam 8 vivos. Serve para conferir o calendário da zona e a agressividade dos bots (docs/DECISOES.md, "Ritmo do BR").
// Uso: node scripts/ritmo-br.ts [--seeds=1,2,3,4,5,6] [--count=16] [--max=1200] [--zs=1]
import { Match } from '../src/game/match.ts';

const args = process.argv.slice(2);
const arg = (k: string, d: string) => args.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const seeds = arg('seeds', '1,2,3,4,5,6').split(',').map(Number);
const count = Number(arg('count', '16')), maxS = Number(arg('max', '1200'));
const zs = args.some((a) => a.startsWith('--zs=')) ? Number(arg('zs', '1')) : undefined;
const fmt = (s: number | null) => s === null ? '   —  ' : `${(s / 60).toFixed(2).padStart(5)}m`;

const rows: { seed: number; first: number | null; eight: number | null; end: number | null; fire: number }[] = [];
for (const seed of seeds) {
  const m = await Match.create({ mode: 'br', seed, loadout: 'gambeson', foe: 'gambeson', difficulty: 'cavaleiro', ai: 'idle', allBots: true, count, zoneScale: zs });
  const sim = m.sim, br = sim.br!;
  let first: number | null = null, eight: number | null = null, end: number | null = null;
  for (let i = 0; i < maxS * 60; i++) {
    m.step(null);
    const alive = br.aliveCount;
    if (first === null && alive < count) first = sim.time;
    if (eight === null && alive <= 8) eight = sim.time;
    if (br.over) { end = sim.time; break; }
  }
  const fire = br.placements.filter((p) => p?.cause === 'fire').length;
  rows.push({ seed, first, eight, end, fire });
  console.log(`seed ${String(seed).padStart(3)}  1ª morte ${fmt(first)}  restam 8 ${fmt(eight)}  fim ${fmt(end)}  mortes no fogo ${fire}`);
  m.dispose();
}
const avg = (f: (r: typeof rows[0]) => number | null) => { const v = rows.map(f).filter((x): x is number => x !== null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
console.log(`média     1ª morte ${fmt(avg((r) => r.first))}  restam 8 ${fmt(avg((r) => r.eight))}  fim ${fmt(avg((r) => r.end))}`);
process.exit(0);
