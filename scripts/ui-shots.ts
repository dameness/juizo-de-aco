// Prints de UI em tamanhos de janela variados: node scripts/ui-shots.ts nome "query" 1024x576 [nome2 "query2" WxH ...]
// Saída em shots/ui-<nome>.jpg (OUT=pasta muda). Porta própria (PORT=, padrão 5320) para não colidir com outros prints; WAIT=ms espera a mais.
import { mkdirSync } from 'node:fs';
import { startSession, openGame, waitReady } from './lib/browser.ts';

const a = process.argv.slice(2);
const outDir = process.env.OUT ?? 'shots';
mkdirSync(outDir, { recursive: true });
const s = await startSession({ port: Number(process.env.PORT ?? 5320) });
let failed = 0;
try {
  for (let i = 0; i + 2 < a.length; i += 3) {
    const [name, q, sz] = [a[i], a[i + 1], a[i + 2]];
    const [width, height] = sz.split('x').map(Number);
    const { page, errors } = await openGame(s, `${q}&preset=baixo&backend=webgl2`, { width, height });
    try {
      await waitReady(page, 240_000);
      const extra = process.env.WAIT ? Number(process.env.WAIT) : 0;
      if (extra) await page.waitForTimeout(extra);
      const file = `${outDir}/ui-${name}.jpg`;
      await page.screenshot({ path: file, type: 'jpeg', quality: 85, timeout: 120_000 });
      console.log(file, errors.length ? 'ERROS: ' + errors.join(' | ') : 'sem erros');
    } catch (e) { failed++; console.error('falhou', name, String(e).slice(0, 300)); }
    await page.context().close();
  }
} finally { await s.close(); }
process.exit(failed ? 1 : 0);
