// Travadas da entrada: do clique no menu até o jogo responder, por modo e preset. Mede também a abertura (página → menu
// visível → menu pronto) e, com --stack, quem chamou readPixels/getBufferSubData/finish (parada síncrona da GPU).
// Travada = intervalo entre quadros do requestAnimationFrame (laço próprio, fora do jogo) > 500 ms e > 2,5× o quadro
// normal (mediana dos últimos 4 s: no SwiftShader do Baixo um quadro leva 200–300 ms sem ser travada). Mede 6 s depois de a última etapa (gpu) fechar (no código sem tela de carregamento, 6 s depois do jogo novo existir).
// No SwiftShader (nuvem) os tempos valem como comparação entre antes/depois, não como fps reais.
// Uso: node scripts/prof-entrada.ts [--modes=duelo,lica,treino,torneio,times,br] [--presets=minimo,baixo]
//      [--size=1280x720] [--port=5214] [--stack] [--max=90] [--headed] [--extra=&warm=sync]
//      [--dist=<pasta de um `vite build`>] mede o jogo compilado (um servidor estático simples), não o servidor de desenvolvimento
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { startSession, waitReady } from './lib/browser.ts';

const args = process.argv.slice(2);
const arg = (k: string, d: string) => { const a = args.find((x) => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : d; };
const MODES: Record<string, { panel: string; btn: string; label: string }> = {
  duelo: { panel: 'duel', btn: 'fight', label: 'Duelo' },
  lica: { panel: 'training', btn: 'horsetrain', label: 'Liça' },
  treino: { panel: 'training', btn: 'train', label: 'Treino' },
  torneio: { panel: 'tourney', btn: 'tnew', label: 'Torneio' },
  times: { panel: 'team', btn: 'team', label: 'Times 4×4' },
  br: { panel: 'br', btn: 'br', label: 'Battle royale' },
};
const modes = arg('modes', Object.keys(MODES).join(',')).split(',');
const presets = arg('presets', 'minimo,baixo').split(',');
const [W, H] = arg('size', '1280x720').split('x').map(Number);
const maxS = Number(arg('max', '90'));
const stack = args.includes('--stack');
const headed = args.includes('--headed');
const f1 = (x: number) => (x / 1000).toFixed(1).replace('.', ',');

const s = await startSession({ port: Number(arg('port', '5214')), headed });
// --dist: o jogo compilado numa pasta (o pacote único do antes, ou os pacotes divididos do depois), servido sem compressão
let distServer: ReturnType<typeof createServer> | null = null;
if (arg('dist', '')) {
  const root = arg('dist', ''), types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.txt': 'text/plain', '.jpg': 'image/jpeg' };
  distServer = createServer(async (req, res) => {
    try {
      const p = normalize(decodeURIComponent((req.url ?? '/').split('?')[0])).replace(/^(\.\.[/\\])+/, '');
      const f = p.endsWith('/') ? p + 'index.html' : p;
      const body = await readFile(join(root, f));
      res.writeHead(200, { 'content-type': types[extname(f)] ?? 'application/octet-stream' }).end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise<void>((r) => distServer!.listen(Number(arg('port', '5214')) + 1, '127.0.0.1', r));
  (s as { url: string }).url = `http://127.0.0.1:${Number(arg('port', '5214')) + 1}/`;
}
const rows: string[] = [];
const abertura: string[] = [];
let bad = 0;
try {
  for (const preset of presets) {
    for (const key of modes) {
      const m = MODES[key];
      if (!m) throw new Error(`modo desconhecido: ${key}`);
      const ctx = await s.browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
      await ctx.addInitScript((withStack: boolean) => {
        const w = window as any;
        const P = w.__ent = { frames: [] as number[], reads: [] as string[], on: false, longtasks: [] as number[], shown: [] as [number, boolean][] };
        // tela de carregamento (#boot): quando está à vista; travada com ela à vista é “atrás da barra”, sem ela é o jogo congelado
        document.addEventListener('DOMContentLoaded', () => { const b = document.getElementById('boot'); if (!b) return; const f = () => P.shown.push([performance.now(), !b.classList.contains('hidden') && !b.classList.contains('ld-out')]); new MutationObserver(f).observe(b, { attributes: true, attributeFilter: ['class'] }); f(); });
        // laço próprio de quadros: cada intervalo grande é uma travada, venha de onde vier
        const tick = (now: number) => { P.frames.push(now); requestAnimationFrame(tick); };
        requestAnimationFrame(tick);
        try { new PerformanceObserver((l) => { for (const e of l.getEntries()) P.longtasks.push(e.duration); }).observe({ entryTypes: ['longtask'] }); } catch { /* sem longtask */ }
        // parada síncrona da GPU: quem chama readPixels & cia
        const hook = (proto: any, name: string) => {
          const o = proto[name]; if (!o) return;
          proto[name] = function (...a: any[]) {
            const t0 = performance.now(); const r = o.apply(this, a); const dt = performance.now() - t0;
            if (dt > 5 || withStack) P.reads.push(`${name} ${dt.toFixed(0)} ms @${t0.toFixed(0)}${withStack ? '\n' + (new Error().stack ?? '').split('\n').slice(2, 7).join('\n') : ''}`);
            return r;
          };
        };
        for (const c of [WebGL2RenderingContext, WebGLRenderingContext]) for (const n of ['readPixels', 'getBufferSubData', 'finish', 'getError']) if (n !== 'getError') hook(c.prototype, n);
      }, stack);
      const page = await ctx.newPage();
      const errors: string[] = [];
      const warns: string[] = [];
      const t0 = Date.now();
      page.on('console', (c: any) => {
        const tx = c.text();
        if (c.type() === 'error') errors.push(tx);
        if (/ReadPixels|GPU stall/i.test(tx)) warns.push(`${((Date.now() - t0) / 1000).toFixed(1)} s ${JSON.stringify(c.location())}`);
      });
      page.on('pageerror', (e: any) => errors.push(String(e)));
      // ?fixo: sem o ajuste automático de preset (recompila tudo de propósito no meio)
      await page.goto(`${s.url}?scene=menu&preset=${preset}&backend=webgl2&fixo${arg('extra', '')}`, { waitUntil: 'load' });
      await page.waitForSelector('#menu:not(.hidden)', { timeout: 300_000, state: 'attached' }).catch(() => {});
      const tMenu = Date.now() - t0;
      await waitReady(page, 300_000);
      const tReady = Date.now() - t0;
      const fcp = await page.evaluate(() => performance.getEntriesByType('paint').find((e) => e.name === 'first-contentful-paint')?.startTime ?? 0);
      const bootLog = await page.evaluate(() => JSON.stringify(((window as any).__juizo.loadLog ?? []).map((x: any) => `${x.id} ${x.ms.toFixed(0)}ms @${(x.at / 1000).toFixed(1)}s`)));
      console.log(`  [${m.label}/${preset}] abertura: ${bootLog}`);
      await page.waitForTimeout(2500);
      // o jogo congelado depois do ready conta só o que vem do clique
      const openReads: string[] = await page.evaluate(() => (window as any).__ent.reads.slice());
      await page.evaluate(() => { (window as any).__ent.on = true; (window as any).__ent.reads.length = 0; (window as any).__ent.longtasks.length = 0; (window as any).__ent.m0 = (window as any).__juizo.match; });
      const warnsBefore = warns.length;
      await page.click(`.main [data-p="${m.panel}"]`);
      await page.waitForTimeout(300);
      const tClick = await page.evaluate(() => performance.now());
      await page.click(`[data-panel="${m.panel}"] [data-a="${m.btn}"]`);
      // espera o jogo novo existir (no máximo `max` s) e segue 8 s, para pegar travada tardia (shader compilado na primeira luta)
      const r = await page.evaluate(({ tClick, maxS }: { tClick: number; maxS: number }) => new Promise<any>((res) => {
        const P = (window as any).__ent, J = (window as any).__juizo;
        const t1 = performance.now();
        const check = () => {
          if (J.match === P.m0 && performance.now() - t1 < maxS * 1000) { setTimeout(check, 100); return; }
          const created = J.match !== P.m0;
          // jogo novo com tela de carregamento: espera a última etapa (gpu) fechar; o antigo (sem loadLog) segue o tempo fixo
          if (created && J.loadLog && !J.loadLog.some((x: any) => x.id === 'gpu') && performance.now() - t1 < maxS * 1000) { setTimeout(check, 100); return; }
          setTimeout(() => {
            const f2: number[] = P.frames.filter((x: number) => x >= tClick);
            const gaps = f2.slice(1).map((x, i) => x - f2[i]);
            // quadro normal = mediana dos últimos 4 s (no SwiftShader do Baixo um quadro leva 200–300 ms sem ser travada)
            const tail = f2.filter((x) => x > f2[f2.length - 1] - 4000);
            const tg = tail.slice(1).map((x, i) => x - tail[i]).sort((a, b) => a - b);
            const med = tg[tg.length >> 1] ?? 0;
            const lim = Math.max(500, med * 2.5);
            const stalls: { at: number; ms: number; under: boolean }[] = [];
            // a tela de carregamento estava à vista durante o intervalo todo? (P.shown: [instante, visível])
            const visAt = (x: number) => { let v = false; for (const [ts, vis] of P.shown) { if (ts <= x) v = vis; else break; } return v; };
            for (let i = 1; i < f2.length; i++) if (f2[i] - f2[i - 1] > lim) stalls.push({ at: f2[i - 1] - tClick, ms: f2[i] - f2[i - 1], under: P.shown.length > 0 && visAt(f2[i - 1]) && visAt(f2[i] - 1) });
            const last = stalls.length ? stalls[stalls.length - 1] : null;
            // quando o jogo foi solto: o último instante em que a tela passou a sumir (sem tela, vale o fim da última travada)
            const hides = P.shown.filter(([ts, vis]: [number, boolean]) => !vis && ts >= tClick);
            const released = hides.length ? hides[hides.length - 1][0] - tClick : last ? last.at + last.ms : 0;
            res({ warm: JSON.stringify(J.gfx?.lastWarm ?? null), log: (J.loadLog ?? []).map((x: any) => `${x.id} ${(x.ms / 1000).toFixed(1)}`).join(' · '), created, stalls, worst: Math.max(...gaps, 0), med, released, reads: P.reads.slice(0, 12), mode: J.match?.cfg?.mode });
          }, 6000);
        };
        check();
      }), { tClick, maxS });
      const e = errors.filter((x) => !/popErrorScope/.test(x));
      if (e.length) { bad++; console.log(`ERROS ${m.label}/${preset}: ${e.join(' | ')}`); }
      const stalls = r.stalls as { at: number; ms: number; under: boolean }[];
      const show = stalls.filter((x) => !x.under), under = stalls.filter((x) => x.under);
      const st = show.map((x) => f1(x.ms)).join(' + ') || '—';
      const sum = (a: { ms: number }[]) => a.reduce((s, x) => s + x.ms, 0);
      rows.push(`| ${m.label} | ${preset} | ${st} | ${show.length} (${f1(sum(show))} s) | ${under.length} (${f1(sum(under))} s) | ${r.created ? f1(r.released) : '>' + maxS} | ${r.med.toFixed(0)} | ${warns.length - warnsBefore} |`);
      abertura.push(`| ${m.label} | ${preset} | ${f1(fcp)} | ${f1(tMenu)} | ${f1(tReady)} | ${warnsBefore} |`);
      if (openReads.length) console.log(`  [${m.label}/${preset}] paradas da GPU na abertura:\n    ` + openReads.join('\n    '));
      if (warns.length) console.log(`  [${m.label}/${preset}] avisos do Chromium: ${warns.join(' | ')}`);
      if (r.reads.length) console.log(`  [${m.label}/${preset}] paradas da GPU:\n    ` + r.reads.join('\n    '));
      console.log(`  [${m.label}/${preset}] etapas (s): ${r.log}; pré-compilação: ${r.warm}`);
      console.log(`  [${m.label}/${preset}] modo=${r.mode} travadas com o jogo à mostra: ${show.map((x) => `${f1(x.ms)}@${f1(x.at)}`).join(' + ') || '—'}; jogo solto em ${f1(r.released)} s; travadas atrás da barra: ${under.map((x) => f1(x.ms)).join(' + ') || '—'}; pior quadro ${f1(r.worst)} s; quadro normal ${r.med.toFixed(0)} ms`);
      await ctx.close();
    }
  }
  console.log('\n| Modo | Preset | Travadas à mostra (s) | Nº (soma) | Atrás da barra: nº (soma) | Entrada até soltar (s) | Quadro normal (ms) | Avisos ReadPixels do Chromium |\n|---|---|---|---|---|---|---|---|');
  console.log(rows.join('\n'));
  console.log('\n| Modo | Preset | Primeira imagem (s) | Menu na tela (s) | Menu pronto (s) | Avisos ReadPixels do Chromium |\n|---|---|---|---|---|---|');
  console.log(abertura.join('\n'));
} finally { distServer?.close(); await s.close(); }
process.exit(bad ? 1 : 0);
