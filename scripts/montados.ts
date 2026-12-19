// `node scripts/montados.ts [--n=12] [--diff=cavaleiro] [--sec=120] [--treino]`: duelos a cavalo bot×bot na liça.
// Resumo: golpes, cavalos mortos, tempo até a primeira queda (cavaleiro ou cavalo).
import { runMounted, MOUNT_LOADOUTS } from './lib/mountrun.ts';
import type { Difficulty } from '../src/sim/ai/duelist.ts';

const arg = (k: string, d: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const n = Number(arg('n', '12')), from = Number(arg('from', '1')), sec = Number(arg('sec', '120'));
const diff = arg('diff', 'cavaleiro') as Difficulty;
const rs = [];
for (let s = from; s < from + n; s++) {
  const L = MOUNT_LOADOUTS.length;
  const r = await runMounted(s, MOUNT_LOADOUTS[(s * 3) % L], MOUNT_LOADOUTS[(s * 5 + 1) % L], diff, sec, process.argv.includes('--treino'));
  rs.push(r);
  console.log(`seed ${s} ${r.loA}×${r.loB}: golpes ${r.hits} cavalo ${r.horseHits} derrubados ${r.unhorsed} cavalos mortos ${r.horseDead} morte ${r.dead ? r.dur.toFixed(0) + ' s' : '-'} 1º golpe ${r.firstHit.toFixed(0)} s 1ª queda ${r.firstDown < 0 ? '-' : r.firstDown.toFixed(0) + ' s'}`);
}
const ended = rs.filter((r) => r.firstDown >= 0);
console.log(`trombadas a galope: ${rs.reduce((a, r) => a + r.crashes, 0)}`);
console.log(`golpes por investida com golpe: ${(rs.reduce((a, r) => a + r.hits, 0) / Math.max(1, rs.reduce((a, r) => a + r.swings, 0))).toFixed(2)}`);
console.log(`média golpes ${(rs.reduce((a, r) => a + r.hits, 0) / n).toFixed(1)}; com queda (morte ou cavalo) ${ended.length}/${n}; tempo médio até ela ${(ended.reduce((a, r) => a + r.firstDown, 0) / Math.max(1, ended.length)).toFixed(0)} s; mortes ${rs.filter((r) => r.dead).length}/${n}`);
