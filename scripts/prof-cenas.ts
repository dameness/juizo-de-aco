// Custo por cena no navegador: draw calls, triângulos, programas, geometrias, texturas, heap JS e CPU de JS por quadro
// (perfil da thread principal: sim separada do resto). Na nuvem o SwiftShader faz o papel da GPU: o tempo de GPU não vale,
// mas a CPU do JS e a contagem de draw calls/triângulos sim.
// Uso: node scripts/prof-cenas.ts [--presets=baixo,minimo] [--cenas=br,duelo,liça,saque] [--seconds=8] [--port=5211]
import { startSession, openGame, waitReady } from './lib/browser.ts';

const args = process.argv.slice(2);
const arg = (k: string, d: string) => args.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const presets = arg('presets', 'baixo,minimo').split(','), seconds = Number(arg('seconds', '8'));
const CENAS: Record<string, string> = {
  br: 'scene=br&allbots&seed=5',
  duelo: 'scene=duel&auto&seed=3&horses=0',
  'liça': 'scene=duel&auto&seed=3&mounted',
  saque: 'shot=br&seed=4&at=6&inv=0',
  menu: 'scene=menu&seed=2',
};
const cenas = arg('cenas', 'br,duelo,liça,saque').split(',');
const extra = arg('q', ''); // parâmetros extras na URL (ex.: pl=2)
const s = await startSession({ port: Number(arg('port', '5211')) });
const rows: string[] = [];
try {
  for (const cena of cenas) for (const preset of presets) {
    const { page, errors } = await openGame(s, `${CENAS[cena]}&preset=${preset}&backend=webgl2${extra ? '&' + extra : ''}`);
    try {
      await waitReady(page, 600_000);
      await page.waitForTimeout(4000);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', { interval: 250 });
      await cdp.send('Profiler.start');
      const f0 = await page.evaluate(() => (window as any).__juizo.frames);
      await page.waitForTimeout(seconds * 1000);
      const f1 = await page.evaluate(() => (window as any).__juizo.frames);
      const { profile } = await cdp.send('Profiler.stop') as any;
      // amostras de várias leituras (o info é de um quadro): a mediana
      const infos: any[] = [];
      for (let i = 0; i < 5; i++) { infos.push(await page.evaluate(() => (window as any).__juizo.info())); await page.waitForTimeout(150); }
      const med = (k: string) => { const v = infos.map((x) => x[k] ?? 0).sort((a, b) => a - b); return v[2]; };
      const heap = await page.evaluate(() => (performance as any).memory?.usedJSHeapSize ?? 0);
      const byId = new Map<number, any>(), parent = new Map<number, number>();
      for (const n of profile.nodes) { byId.set(n.id, n); for (const c of n.children ?? []) parent.set(c, n.id); }
      let busy = 0, sim = 0, gc = 0, render = 0;
      for (let i = 0; i < profile.samples.length; i++) {
        const id = profile.samples[i], dt = (profile.timeDeltas[i] ?? 0) / 1000;
        const fn = byId.get(id).callFrame.functionName;
        if (fn === '(idle)' || fn === '(program)') continue;
        busy += dt;
        if (fn === '(garbage collector)') { gc += dt; continue; }
        let inSim = false, inRender = false;
        for (let n: number | undefined = id; n !== undefined; n = parent.get(n)) {
          const f = byId.get(n).callFrame;
          if (f.url.includes('/src/game/match.ts') && (f.functionName === 'step' || f.functionName === 'stepNet')) inSim = true;
          if (f.url.includes('/src/render/gfx.ts') && f.functionName === 'render') inRender = true;
        }
        if (inSim) sim += dt; else if (inRender) render += dt;
      }
      const nf = Math.max(1, f1 - f0);
      if (args.includes('--top')) {
        // tempo próprio (top 40) e inclusivo por arquivo do three/projeto
        const selfT = new Map<string, number>(), fileT = new Map<string, number>();
        for (let i = 0; i < profile.samples.length; i++) {
          const n = byId.get(profile.samples[i]), f = n.callFrame, dt = (profile.timeDeltas[i] ?? 0) / 1000;
          if (f.functionName === '(idle)' || f.functionName === '(program)') continue;
          const file = String(f.url).split('?')[0].split('/').slice(-2).join('/');
          const k = `${f.functionName || '(anon)'} ${file}:${f.lineNumber + 1}`;
          selfT.set(k, (selfT.get(k) ?? 0) + dt);
          fileT.set(file, (fileT.get(file) ?? 0) + dt);
        }
        for (const [k, v] of [...selfT].sort((a, b) => b[1] - a[1]).slice(0, 40)) console.log(`  ${(v / nf).toFixed(2).padStart(6)} ms/q  ${k}`);
        console.log('  -- por arquivo');
        for (const [k, v] of [...fileT].sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(`  ${(v / nf).toFixed(2).padStart(6)} ms/q  ${k}`);
      }
      const bad = errors.filter((e) => !/popErrorScope/.test(e));
      const row = `${cena.padEnd(6)} ${preset.padEnd(7)} quadros ${String(nf).padStart(4)} (${(seconds * 1000 / nf).toFixed(0)} ms/q)  JS ${(busy / nf).toFixed(1).padStart(5)} ms/q (sim ${(sim / nf).toFixed(1)}, gfx.render ${(render / nf).toFixed(1)}, gc ${(gc / nf).toFixed(1)})  ` +
        `draw ${med('calls')}  tris ${(med('tris') / 1000).toFixed(0)}k  progs ${med('progs')}  pipes ${med('pipes')}  geos ${med('geos')}  texs ${med('texs')}  objs ${med('objs')}  heap ${(heap / 1048576).toFixed(0)} MB${bad.length ? '  ERROS ' + bad.length + ': ' + bad[0].slice(0, 160) : ''}`;
      console.log(row); rows.push(row);
    } catch (e) { console.error(`falhou ${cena}/${preset}:`, String(e).slice(0, 300)); }
    await page.context().close();
  }
} finally { await s.close(); }
process.exit(0);
