// Quanto um iniciante apanha em cada dificuldade: duelos de um jogador roteirizado contra o bot, em paralelo.
// node scripts/novato.ts [--pol=toques,guarda] [--diff=escudeiro] [--seeds=5] [--foes=duelist,mail] [--byfoe] [--lo=duelist] [--causas[=10]]
//   --causas: do que são as mortes antes de tantos segundos (causa/região)
//   [--var=base/spd:0.8/bleed:0.5,dmg:0.7]   variações separadas por "/", só para medir (ver scripts/lib/novato.ts)
// 13 classes × 5 seeds = 65 lutas por linha, ~20 s em 4 núcleos. Diferença de poucos pontos é ruído (±11 com 65 lutas).
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import os from 'node:os';
import { LOADOUTS } from '../src/sim/data.ts';
import type { Difficulty } from '../src/sim/ai/duelist.ts';
import { runNovice, summarize, type NoviceOpts, type NovicePolicy, type NoviceResult, type NoviceVars } from './lib/novato.ts';

interface Job { seeds: number[]; foes: string[]; opts: NoviceOpts }

if (!isMainThread) {
  const job = workerData as Job;
  for (const s of job.seeds) for (const foe of job.foes) parentPort!.postMessage(await runNovice(s, foe, job.opts));
} else {
  const arg = (k: string, d: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
  const n = Number(arg('seeds', '5')), foes = arg('foes', Object.keys(LOADOUTS).join(',')).split(',');
  const difficulty = arg('diff', 'escudeiro') as Difficulty, loadout = arg('lo', 'duelist'), maxSec = Number(arg('max', '120'));
  const threads = Math.max(1, Math.min(Number(arg('threads', String(os.availableParallelism?.() ?? 4))), n));
  const pct = (x: number) => `${(100 * x).toFixed(0)}%`.padStart(4);
  const line = (rs: NoviceResult[]) => {
    const s = summarize(rs);
    return `perde ${pct(s.loss)} | morre <20 s ${pct(s.under20)} | mediana ${s.median.toFixed(0)} s | levou ${s.hitsTaken.toFixed(1)}, deu ${s.hitsGiven.toFixed(1)} | dano ${s.taken.toFixed(0)}, sangria ${s.bled.toFixed(0)} | sangrou até morrer ${pct(s.bledOut)} | bandagem sobrando ${pct(s.bandagesWasted)}`;
  };
  const t0 = performance.now();
  for (const policy of arg('pol', 'toques,guarda').split(',') as NovicePolicy[]) for (const v of arg('var', 'base').split('/')) {
    const vars: NoviceVars = {};
    for (const p of v.split(',')) { const [k, x] = p.split(':'); if (x) (vars as Record<string, number>)[k] = Number(x); }
    const rows: NoviceResult[] = [];
    await Promise.all(Array.from({ length: threads }, (_, w) => new Promise<void>((res, rej) => {
      const seeds = Array.from({ length: n }, (_, i) => i + 1).filter((_, i) => i % threads === w);
      const wk = new Worker(new URL(import.meta.url), { workerData: { seeds, foes, opts: { policy, difficulty, loadout, vars, maxSec } } satisfies Job });
      wk.on('message', (r: NoviceResult) => rows.push(r)); wk.on('error', rej); wk.on('exit', () => res());
    })));
    console.log(`${`${policy} × ${difficulty} [${v}]`.padEnd(34)} n=${rows.length} ${line(rows)}`);
    const cut = process.argv.find((a) => a.startsWith('--causas'));
    if (cut) {
      const sec = Number(cut.split('=')[1] ?? '10'), early = rows.filter((r) => !r.win && !r.timeout && r.t < sec), by: Record<string, number> = {};
      for (const r of early) { const key = `${r.cause}/${r.region}`; by[key] = (by[key] ?? 0) + 1; }
      console.log(`  antes de ${sec} s: ${early.length} (${pct(early.length / rows.length).trim()}) ${Object.entries(by).sort((a, b) => b[1] - a[1]).map(([k, x]) => `${k} ${x}`).join(', ')}`);
    }
    if (process.argv.includes('--byfoe')) for (const foe of foes) console.log(`  ${foe.padEnd(32)} ${line(rows.filter((r) => r.foe === foe))}`);
  }
  console.log(`${((performance.now() - t0) / 1000).toFixed(0)} s`);
}
