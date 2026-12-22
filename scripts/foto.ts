// Prints avulsos de queries quaisquer (sem entrar na lista de cenas): node scripts/foto.ts <nome>="<query>" ... [--presets=medio]
// Saída em shots/<nome>-<preset>.jpg. Útil para conferir um ângulo antes de virar cena fixa.
import { mkdirSync } from 'node:fs';
import { startSession, openGame, waitReady } from './lib/browser.ts';

const args = process.argv.slice(2);
const presets = (args.find((a) => a.startsWith('--presets='))?.split('=')[1] ?? 'medio').split(',');
const jobs = args.filter((a) => !a.startsWith('--')).map((a) => { const i = a.indexOf('='); return [a.slice(0, i), a.slice(i + 1)] as const; });
mkdirSync('shots', { recursive: true });
const s = await startSession({});
let failed = 0;
try {
  for (const [name, q] of jobs) for (const preset of presets) {
    const { page, errors } = await openGame(s, `${q}&preset=${preset}&backend=webgl2`);
    try {
      await waitReady(page, 240_000);
      const file = `shots/${name}-${preset}.jpg`;
      await page.screenshot({ path: file, type: 'jpeg', quality: 85, timeout: 120_000 });
      const bad = errors.filter((e) => !/popErrorScope/.test(e));
      console.log(`${file}  ${bad.length ? 'ERROS: ' + bad.join(' | ') : 'sem erros'}`);
      if (bad.length) failed++;
    } catch (e) { failed++; console.error(`falhou ${name}:`, String(e).slice(0, 300)); }
    await page.context().close();
  }
} finally { await s.close(); }
process.exit(failed ? 1 : 0);
