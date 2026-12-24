// Trocas de partida: quantos programas de shader são ligados (gl.linkProgram) e quanto a tela de carregamento fica à vista
// em cada troca (menu, lição, duelo, revanche, times, battle royale), e quantos programas, texturas e geometrias ficam
// vivos depois dela (têm de parar de crescer a partir da 2ª volta). O número de programas vale em qualquer máquina; os
// tempos no SwiftShader só servem para comparar antes e depois.
//   node scripts/prof-trocas.ts [--preset=minimo] [--voltas=2] [--modos=licao,duelo,times,br] [--trocar=baixo] [--port=5441] [--headed] [--backend=webgpu] [--query=manter=0]
// --trocar=<preset>: depois das voltas, muda o preset em Opções e dá mais duas voltas (o que era do preset antigo tem de sair).
// --max=N: falha se alguma troca a partir da 2ª volta compilar mais de N shaders. --fontes: diz de que material é cada um. --etapas: ms de cada etapa da carga.
import { startSession, openGame, waitReady } from './lib/browser.ts';

const arg = (k: string, d: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const preset = arg('preset', 'minimo'), rounds = Number(arg('voltas', '2')), backend = arg('backend', 'webgl2');
const modes = arg('modos', 'licao,duelo,times,br').split(','), swap = arg('trocar', ''), max = Number(arg('max', 'Infinity')), query = arg('query', '');
const s = await startSession({ port: Number(arg('port', '5441')), headed: process.argv.includes('--headed') });
let bad = 0;
try {
  const { page, errors } = await openGame(s, `scene=menu&preset=${preset}&fixo&backend=${backend}${query ? '&' + query : ''}`);
  // os ganchos entram antes do jogo (recarrega a página): os programas do primeiro menu também contam como vivos
  await page.addInitScript(() => {
    const w = window as any, P = WebGL2RenderingContext.prototype as any, link = P.linkProgram, del = P.deleteProgram;
    w.__links = 0; w.__dels = 0; w.__vis = 0; w.__live = 0;
    P.linkProgram = function (p: unknown) { w.__links++; w.__live++; return link.call(this, p); };
    P.deleteProgram = function (p: unknown) { if (p) { w.__dels++; w.__live--; } return del.call(this, p); };
  });
  await page.reload({ waitUntil: 'load' });
  await waitReady(page, 120_000);
  await page.evaluate(() => {
    const w = window as any, boot = document.getElementById('boot')!;
    let last = performance.now();
    const tick = () => { const n = performance.now(), cs = getComputedStyle(boot); w.__on = cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.5; if (w.__on) w.__vis += n - last; last = n; requestAnimationFrame(tick); };
    tick();
    // de que material é cada programa ligado (o three dá o nome do estágio)
    const pl = w.__juizo.gfx.renderer._pipelines, get = pl?._getRenderPipeline;
    w.__src = [];
    if (get) pl._getRenderPipeline = function (o: any, ...a: any[]) { w.__src.push(`${o.material?.name || o.material?.type}/${o.object?.type}${o.object?.name ? ':' + o.object.name : ''}[${Object.keys(o.geometry.attributes).join(' ')}${o.object.isInstancedMesh ? ' inst' : ''}${o.material.map ? ' map' : ''}${o.material.normalMap ? ' normal' : ''}${o.material.transparent ? ' transp' : ''}${w.__juizo.frames - w.__fr > 5 ? ' NO MEIO DA PARTIDA' : ''}]`); return get.call(this, o, ...a); };
  });
  let round = 0;
  const go = async (name: string, act: () => Promise<unknown>) => {
    await page.evaluate(() => { const w = window as any; w.__links = 0; w.__dels = 0; w.__vis = 0; w.__src.length = 0; w.__fr = w.__juizo.frames; w.__m0 = w.__juizo.match; w.__w0 = w.__juizo.gfx.lastWarm; w.__f0 = -1; });
    const t0 = Date.now(); await act();
    await page.waitForFunction(() => {
      // a partida trocou, o aquecimento dela começou (lastWarm é outro) e o jogo voltou a desenhar (parado durante a carga)
      const w = window as any, j = w.__juizo;
      if (j.match === w.__m0 || j.gfx.lastWarm === w.__w0) return false;
      if (w.__f0 < 0) w.__f0 = j.frames;
      return j.frames >= w.__f0 + 3 && !w.__on;
    }, null, { timeout: 240_000, polling: 50 });
    const sec = (Date.now() - t0) / 1000; await page.waitForTimeout(1200);
    const r = await page.evaluate(() => {
      const w = window as any, i = w.__juizo.gfx.info();
      return { links: w.__links, dels: w.__dels, vis: Math.round(w.__vis), live: w.__live, texs: i.texs, geos: i.geos, src: [...w.__src] as string[],
        steps: (w.__juizo.loadLog as { id: string; ms: number }[]).map((l) => `${l.id} ${Math.round(l.ms)}`).join(', ') + Object.entries(w.__juizo.gfx.lastWarm).map(([k, v]) => ` ${k}=${Math.round(v as number)}`).join('') };
    });
    if (round > 1 && r.links > max) bad = 1;
    console.log(`${name.padEnd(20)} ${String(r.links).padStart(3)} compilados, ${String(r.dels).padStart(3)} jogados fora | vivos: ${String(r.live).padStart(3)} shaders, ${r.texs} texturas, ${r.geos} geometrias | tela ${(r.vis / 1000).toFixed(1)} s | até jogar ${sec.toFixed(1)} s${round > 1 && r.links > max ? '  << acima do máximo' : ''}`);
    if (process.argv.includes('--etapas')) console.log('    ms: ' + r.steps);
    if (process.argv.includes('--fontes') && r.links) console.log('    ' + r.src.join(', '));
  };
  const press = (sel: string) => page.evaluate((q: string) => { const b = document.querySelector(q) as HTMLElement | null; if (!b) throw new Error(`sem ${q}`); b.click(); }, sel);
  const back = () => press('#hud .pause [data-a="menu"]');
  const lap = async (i: number | string) => {
    round++;
    if (modes.includes('licao')) {
      await press('[data-p="training"]'); await go(`menu → lição (${i})`, () => press('[data-panel="training"] [data-a="lesson"]'));
      await go(`lição → menu (${i})`, back);
    }
    if (modes.includes('duelo')) {
      await press('[data-p="duel"]'); await go(`menu → duelo (${i})`, () => press('[data-panel="duel"] [data-a="fight"]'));
      await go(`revanche (${i})`, () => press('#hud .pause [data-a="rematch"]'));
      await go(`duelo → menu (${i})`, back);
    }
    if (modes.includes('times')) {
      await press('[data-p="team"]'); await go(`menu → times (${i})`, () => press('[data-panel="team"] [data-a="team"]'));
      await go(`times → menu (${i})`, back);
    }
    if (modes.includes('br')) {
      await press('[data-p="br"]'); await go(`menu → br (${i})`, () => press('[data-panel="br"] [data-a="br"]'));
      await go(`br → menu (${i})`, back);
    }
  };
  for (let i = 1; i <= rounds; i++) await lap(i);
  if (swap) {
    round = 0;
    await page.evaluate((p: string) => { const w = window as any; w.__links = 0; w.__dels = 0; (document.querySelector(`#menu [data-panel="options"] [data-g="preset"][data-v="${p}"]`) as HTMLElement).click(); }, swap);
    await page.waitForTimeout(8000);
    console.log(`preset ${preset} → ${swap}: ` + await page.evaluate(() => { const w = window as any; return `${w.__links} compilados, ${w.__dels} jogados fora, ${w.__live} vivos`; }));
    for (let i = 1; i <= 2; i++) await lap(`${swap} ${i}`);
  }
  const e = errors.filter((x) => !/popErrorScope/.test(x));
  if (e.length) { bad = 1; console.log('ERROS no console:', e.slice(0, 5)); } else console.log('console sem erros');
} catch (e) { bad = 1; console.log('FALHOU', String(e).slice(0, 600)); } finally { await s.close(); }
process.exit(bad);
