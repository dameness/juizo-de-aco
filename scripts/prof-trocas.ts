// Trocas de partida: quantos programas de shader são ligados (gl.linkProgram) e quanto a tela de carregamento fica à vista
// em cada troca (menu, lição, duelo, revanche). O número de programas vale em qualquer máquina; os tempos no SwiftShader
// só servem para comparar antes e depois.   node scripts/prof-trocas.ts [--preset=minimo] [--voltas=2] [--port=5441] [--headed]
import { startSession, openGame, waitReady } from './lib/browser.ts';

const arg = (k: string, d: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const preset = arg('preset', 'minimo'), rounds = Number(arg('voltas', '2'));
const s = await startSession({ port: Number(arg('port', '5441')), headed: process.argv.includes('--headed') });
let bad = 0;
try {
  const { page, errors } = await openGame(s, `scene=menu&preset=${preset}&fixo&backend=webgl2`);
  await waitReady(page, 120_000);
  await page.evaluate(() => {
    const w = window as any, P = WebGL2RenderingContext.prototype as any, link = P.linkProgram, del = P.deleteProgram, boot = document.getElementById('boot')!;
    w.__links = 0; w.__dels = 0; w.__vis = 0;
    P.linkProgram = function (p: unknown) { w.__links++; return link.call(this, p); };
    P.deleteProgram = function (p: unknown) { w.__dels++; return del.call(this, p); };
    let last = performance.now();
    const tick = () => { const n = performance.now(), cs = getComputedStyle(boot); w.__on = cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.5; if (w.__on) w.__vis += n - last; last = n; requestAnimationFrame(tick); };
    tick();
  });
  const go = async (name: string, act: () => Promise<unknown>) => {
    await page.evaluate(() => { const w = window as any; w.__links = 0; w.__dels = 0; w.__vis = 0; w.__m0 = w.__juizo.match; });
    const t0 = Date.now(); await act();
    await page.waitForFunction(() => { const w = window as any; return w.__juizo.match !== w.__m0 && w.__juizo.ready && !w.__on; }, null, { timeout: 60_000, polling: 50 });
    const sec = (Date.now() - t0) / 1000; await page.waitForTimeout(1200);
    const r = await page.evaluate(() => { const w = window as any; return [w.__links, w.__dels, Math.round(w.__vis)]; });
    console.log(`${name.padEnd(20)} ${String(r[0]).padStart(3)} shaders compilados, ${String(r[1]).padStart(3)} jogados fora | tela de carregamento ${(r[2] / 1000).toFixed(1)} s | até jogar ${sec.toFixed(1)} s`);
  };
  const press = (sel: string) => page.evaluate((q: string) => { const b = document.querySelector(q) as HTMLElement | null; if (!b) throw new Error(`sem ${q}`); b.click(); }, sel);
  for (let i = 1; i <= rounds; i++) {
    await press('[data-p="training"]'); await go(`menu → lição (${i})`, () => press('[data-panel="training"] [data-a="lesson"]'));
    await go(`lição → menu (${i})`, () => press('#hud .pause [data-a="menu"]'));
    await press('[data-p="duel"]'); await go(`menu → duelo (${i})`, () => press('[data-panel="duel"] [data-a="fight"]'));
    await go(`revanche (${i})`, () => press('#hud .pause [data-a="rematch"]'));
    await go(`duelo → menu (${i})`, () => press('#hud .pause [data-a="menu"]'));
  }
  const e = errors.filter((x) => !/popErrorScope/.test(x));
  if (e.length) { bad = 1; console.log('ERROS no console:', e.slice(0, 5)); } else console.log('console sem erros');
} catch (e) { bad = 1; console.log('FALHOU', String(e).slice(0, 600)); } finally { await s.close(); }
process.exit(bad);
