// Bench: caminho fixo de câmera com 16 cavaleiros em cada preset; grava ms/quadro p50/p95 em bench/.
// Nuvem: headless/SwiftShader (só regressão). PC do dono: --headed (GPU real; meta p95 <= 16,7 ms no Baixo).
// --map=courtyard mede no pátio do duelo (chuva, tochas, braseiros).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { startSession, openGame, waitReady } from './lib/browser.ts';

const args = process.argv.slice(2);
const headed = args.includes('--headed');
const map = args.find((a) => a.startsWith('--map='))?.split('=')[1] ?? '';
const label = (args.find((a) => a.startsWith('--label='))?.split('=')[1] ?? (headed ? 'gpu-local' : 'nuvem-swiftshader')) + (map ? `-${map}` : '');
const presets = (args.find((a) => a.startsWith('--presets='))?.split('=')[1] ?? 'baixo,medio,alto,ultra').split(',');
const seconds = Number(args.find((a) => a.startsWith('--seconds='))?.split('=')[1] ?? (headed ? 20 : 12));
const backend = args.find((a) => a.startsWith('--backend='))?.split('=')[1] ?? (headed ? 'auto' : 'webgl2');
const extra = args.find((a) => a.startsWith('--q='))?.slice(4) ?? ''; // parâmetros extras na URL (ex.: off=bloom)
const size = headed ? { width: 1920, height: 1080 } : { width: 1280, height: 720 };

mkdirSync('bench', { recursive: true });
const s = await startSession({ headed });
const results: Record<string, unknown> = {};
try {
  for (const preset of presets) {
    const { page, errors } = await openGame(s, `scene=bench&preset=${preset}&backend=${backend}&benchSeconds=${seconds}${map ? `&map=${map}` : ''}${extra ? `&${extra}` : ''}`, size);
    await waitReady(page, 240_000);
    await page.waitForFunction(() => (window as any).__juizo.bench?.done === true, null, { timeout: headed ? (seconds + 120) * 1000 : 1_500_000, polling: 500 });
    const r = await page.evaluate(() => (window as any).__juizo.bench);
    results[preset] = { ...r, errors: errors.filter((e) => !/popErrorScope/.test(e)).length };
    console.log(`${preset.padEnd(6)} p50 ${r.p50.toFixed(1)} ms  p95 ${r.p95.toFixed(1)} ms  média ${r.avg.toFixed(1)} ms  quadros ${r.frames}  backend ${r.backend}`);
    await page.context().close();
  }
} finally { await s.close(); }

const file = `bench/${label}.json`;
const prev = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
const out = { label, date: new Date().toISOString(), size, seconds, results, previous: prev ? { date: prev.date, results: prev.results } : null };
writeFileSync(file, JSON.stringify(out, null, 2));
let regress = false;
if (prev) for (const p of presets) {
  const a = (prev.results?.[p] as any)?.p95, b = (results[p] as any)?.p95;
  if (a && b && b > a * 1.1) { regress = true; console.log(`REGRESSÃO ${p}: p95 ${a.toFixed(1)} -> ${b.toFixed(1)} ms (+${(((b / a) - 1) * 100).toFixed(0)}%)`); }
}
if (headed) {
  const low = (results.baixo as any)?.p95;
  if (low) console.log(low <= 16.7 ? `Baixo OK: p95 ${low.toFixed(1)} ms <= 16,7` : `Baixo ACIMA da meta: p95 ${low.toFixed(1)} ms > 16,7`);
}
console.log(`gravado em ${file}${regress ? ' (com regressão)' : ''}`);
process.exit(regress && args.includes('--strict') ? 1 : 0);
