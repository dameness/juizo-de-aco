// Picos de quadro numa partida roteirizada: tempo de JS por quadro (callbacks do requestAnimationFrame), intervalo entre
// quadros, programas/pipelines novos (compilação de shader no meio da partida: quem pediu), entra-e-sai de objetos na
// cena e quedas do heap (coleta de lixo). Na nuvem o SwiftShader faz o papel da GPU: o tempo de GPU não vale, mas o JS
// e a compilação (que trava o JS) sim.
// Roda com ?fixo (sem o ajuste automático descer o preset no meio, o que recompila tudo de propósito).
// Uso: node scripts/prof-picos.ts [--q="scene=br&allbots&seed=5&zs=0.2"] [--preset=baixo] [--seconds=60] [--port=5213]
//      [--size=960x540] [--heap] (amostra de alocação: quem mais aloca)
import { startSession, openGame, waitReady } from './lib/browser.ts';

const args = process.argv.slice(2);
const arg = (k: string, d: string) => { const a = args.find((x) => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : d; };
const query = arg('q', 'scene=br&allbots&seed=5&zs=0.2'), preset = arg('preset', 'baixo');
const seconds = Number(arg('seconds', '60'));
const [W, H] = arg('size', '960x540').split('x').map(Number);
const s = await startSession({ port: Number(arg('port', '5213')) });
try {
  const ctx = await s.browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  // mede cada callback do rAF (o loop do jogo inteiro: sim + render) antes do jogo carregar
  await ctx.addInitScript(() => {
    const w = window as any;
    w.__picos = { js: [] as number[], gap: [] as number[], t: [] as number[], on: false, last: 0 };
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb: FrameRequestCallback) => raf((now) => {
      const p = w.__picos, t0 = performance.now();
      cb(now);
      if (p.on) { p.js.push(performance.now() - t0); p.gap.push(p.last ? now - p.last : 0); p.t.push(t0); }
      p.last = now;
    });
  });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('console', (m: any) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e: any) => errors.push(String(e)));
  await page.goto(`${s.url}?${query}&preset=${preset}&backend=webgl2&fixo`, { waitUntil: 'load' });
  await waitReady(page, 600_000);
  await page.waitForTimeout(1500);
  // programas novos: quem pediu (material, objeto, pai) e quando; objetos que entram e saem da cena
  await page.evaluate(() => {
    const w = window as any, gfx = w.__juizo.gfx, r = gfx.renderer, pl = r._pipelines;
    const p = w.__picos;
    p.progs = [] as string[];
    const count = () => pl.programs.vertex.size + pl.programs.fragment.size + pl.caches.size;
    const orig = pl.getForRender.bind(pl);
    pl.getForRender = (ro: any, promises: any) => {
      const before = count();
      const t0 = performance.now();
      const out = orig(ro, promises);
      if (p.on && count() !== before) {
        let o = ro.object, path: string[] = [];
        while (o && o.parent && o.parent !== gfx.scene) { if (o.name) path.push(o.name); o = o.parent; }
        const top = o && o.parent === gfx.scene ? `#${gfx.scene.children.indexOf(o)}${o.name ? ':' + o.name : ''}(${o.type},${o.children.length})` : '(fora da cena)';
        const ob = ro.object, attrs = Object.keys(ob.geometry?.attributes ?? {}).join(',');
        const pass = ro.camera === gfx.camera ? 'cena' : ro.camera?.isOrthographicCamera ? 'sombra' : 'outro';
        p.progs.push(`${(t0 - p.t0).toFixed(0)} ms: +${count() - before} ${pass} ${ro.material.type}${ro.material.name ? '(' + ro.material.name + ')' : ''}#${ro.material.id} ${top} ${path.join('<')} ${ob.type}${ob.isInstancedMesh ? '[inst]' : ''} [${attrs}] luzes ${ro.lightsNode?.getLights?.().length ?? '?'} ${(performance.now() - t0).toFixed(1)} ms`);
      }
      return out;
    };
    p.adds = 0; p.removes = 0;
    const sc = gfx.scene, add = sc.add.bind(sc), rem = sc.remove.bind(sc);
    sc.add = (...o: any[]) => { if (p.on) p.adds += o.length; return add(...o); };
    sc.remove = (...o: any[]) => { if (p.on) p.removes += o.length; return rem(...o); };
    p.t0 = performance.now(); p.on = true;
  });
  const cdp = await page.context().newCDPSession(page);
  const heap = args.includes('--heap');
  if (heap) { await cdp.send('HeapProfiler.enable'); await cdp.send('HeapProfiler.startSampling', { samplingInterval: 16384, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true }); }
  await cdp.send('Performance.enable');
  const m0 = await cdp.send('Performance.getMetrics') as any;
  await page.waitForTimeout(seconds * 1000);
  const m1 = await cdp.send('Performance.getMetrics') as any;
  const res = await page.evaluate(() => { const p = (window as any).__picos; p.on = false; return { js: p.js, gap: p.gap, t: p.t, t0: p.t0, progs: p.progs, adds: p.adds, removes: p.removes, heap: (performance as any).memory?.usedJSHeapSize ?? 0 }; });
  const met = (m: any, k: string) => m.metrics.find((x: any) => x.name === k)?.value ?? 0;
  const js = res.js as number[], gap = res.gap as number[];
  const sorted = [...js].sort((a, b) => a - b), q = (f: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * f))] ?? 0;
  const med = q(0.5);
  console.log(`${query} ${preset}: ${js.length} quadros em ${seconds} s; JS/quadro mediana ${med.toFixed(1)} p95 ${q(0.95).toFixed(1)} p99 ${q(0.99).toFixed(1)} pior ${sorted[sorted.length - 1]?.toFixed(1)} ms; ` +
    `quadros >2x mediana ${js.filter((x) => x > med * 2).length}, >50 ms ${js.filter((x) => x > 50).length}, >100 ms ${js.filter((x) => x > 100).length}; ` +
    `intervalo mediano ${[...gap].sort((a, b) => a - b)[gap.length >> 1]?.toFixed(0)} ms`);
  console.log(`tarefas: ${(met(m1, 'TaskDuration') - met(m0, 'TaskDuration')).toFixed(1)} s de tarefa; heap ${(res.heap / 1048576).toFixed(0)} MB; cena +${res.adds} −${res.removes} objetos`);
  const top = js.map((v, i) => [v, i] as const).sort((a, b) => b[0] - a[0]).slice(0, 12);
  console.log('piores quadros (ms de JS @ segundos):', top.map(([v, i]) => `${v.toFixed(0)}@${((res.t[i] - res.t0) / 1000).toFixed(1)}`).join(' '));
  console.log(`programas/pipelines novos na partida: ${res.progs.length}`);
  for (const l of res.progs.slice(0, 60)) console.log('  ' + l);
  if (heap) {
    const { profile } = await cdp.send('HeapProfiler.stopSampling') as any;
    const self = new Map<string, number>();
    const walk = (n: any) => {
      const f = n.callFrame, file = String(f.url).split('?')[0].split('/').slice(-2).join('/');
      const k = `${f.functionName || '(anon)'} ${file}:${f.lineNumber + 1}`;
      self.set(k, (self.get(k) ?? 0) + n.selfSize);
      for (const c of n.children ?? []) walk(c);
    };
    walk(profile.head);
    (await import('node:fs')).writeFileSync('/tmp/picos-heap.json', JSON.stringify(profile));
    console.log('amostra de alocação (KB alocados no total, por função):');
    for (const [k, v] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(`  ${(v / 1024).toFixed(0).padStart(7)} KB  ${k}`);
  }
  const bad = errors.filter((e) => !/popErrorScope/.test(e));
  if (bad.length) console.log('ERROS', bad.length, bad[0].slice(0, 200));
} finally { await s.close(); }
process.exit(0);
