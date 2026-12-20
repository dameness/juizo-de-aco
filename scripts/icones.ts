// Gera as fotos dos itens do inventário (public/icons/itens.webp + src/ui/iconatlas.json) desenhando as malhas do
// jogo no Chromium (SwiftShader na nuvem). Rode depois de mudar o visual de uma arma ou peça: `npm run icones`.
// --preview grava também shots/icones-previa.png (o atlas sobre o fundo do cartão).
import { mkdirSync, writeFileSync } from 'node:fs';
import { startSession } from './lib/browser.ts';

const preview = process.argv.includes('--preview');
const s = await startSession({ port: 5197 });
try {
  const ctx = await s.browser.newContext({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('console', (m: any) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e: any) => errors.push(String(e)));
  await page.goto(`${s.url}scripts/icones.html`, { waitUntil: 'load' });
  await page.waitForFunction(() => (window as any).__icons !== null, null, { timeout: 600_000, polling: 500 });
  const r = await page.evaluate(() => (window as any).__icons);
  if (r.error) throw new Error(r.error);
  const bad = errors.filter((e) => !/popErrorScope/.test(e));
  if (bad.length) console.warn('erros no console:', bad.join(' | '));
  const webp = Buffer.from(r.webp.split(',')[1], 'base64');
  mkdirSync('public/icons', { recursive: true });
  writeFileSync('public/icons/itens.webp', webp);
  writeFileSync('src/ui/iconatlas.json', JSON.stringify({ cols: r.cols, rows: r.rows, cell: r.cell, keys: r.keys }) + '\n');
  if (preview) { mkdirSync('shots', { recursive: true }); writeFileSync('shots/icones-previa.png', Buffer.from(r.preview.split(',')[1], 'base64')); }
  console.log(`public/icons/itens.webp  ${r.keys.length} fotos  ${(webp.length / 1024).toFixed(0)} KB`);
} finally { await s.close(); }
