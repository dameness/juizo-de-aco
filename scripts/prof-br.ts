// Perfil de CPU (thread principal) do BR de 16 bots no navegador: grava um .cpuprofile em /tmp.
// Uso: node scripts/prof-br.ts [--preset=minimo] [--seconds=10] [--out=/tmp/br.cpuprofile]
import { writeFileSync } from 'node:fs';
import { startSession, openGame, waitReady } from './lib/browser.ts';

const args = process.argv.slice(2);
const arg = (k: string, d: string) => args.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const preset = arg('preset', 'minimo'), seconds = Number(arg('seconds', '10')), out = arg('out', '/tmp/br.cpuprofile');
const s = await startSession({});
try {
  const { page, errors } = await openGame(s, `scene=br&allbots&preset=${preset}&backend=webgl2&seed=5`);
  await waitReady(page, 600_000);
  await page.waitForTimeout(3000);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
  await cdp.send('Profiler.start');
  const f0 = await page.evaluate(() => (window as any).__juizo.frames);
  await page.waitForTimeout(seconds * 1000);
  const f1 = await page.evaluate(() => (window as any).__juizo.frames);
  const { profile } = await cdp.send('Profiler.stop');
  writeFileSync(out, JSON.stringify(profile));
  console.log(`quadros ${f1 - f0} em ${seconds} s, erros ${errors.length}`);
} finally { await s.close(); }
process.exit(0);
