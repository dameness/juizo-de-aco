// Quanto cada parte custa na "GPU" (SwiftShader: a GPU é a CPU do processo de GPU do Chromium). A sim fica pausada e o
// mesmo quadro se repete; cada parte é desligada sozinha (sem recarregar) e o tempo do processo de GPU por quadro é
// comparado com o da cena inteira, medida intercalada (base, A, base, B…) para a máquina ocupada pesar igual nos dois.
// Também lista os alvos de render e os passos de tela cheia de um quadro.
// Uso: node scripts/prof-custo.ts [--presets=baixo,minimo] [--cenas=br,duelo,montado] [--seconds=4] [--rounds=2] [--port=5243]
import { readFileSync, readdirSync } from 'node:fs';
import { startSession, openGame, waitReady } from './lib/browser.ts';

const args = process.argv.slice(2);
const arg = (k: string, d: string) => args.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const presets = arg('presets', 'baixo,minimo').split(','), seconds = Number(arg('seconds', '4')), rounds = Number(arg('rounds', '2'));
const CENAS: Record<string, string> = {
  br: 'scene=br&allbots&seed=5',
  duelo: 'scene=duel&auto&seed=3&horses=0',
  montado: 'scene=duel&auto&seed=3&mounted',
};
const cenas = arg('cenas', 'br,duelo,montado').split(',');
const only = arg('partes', '');
const extra = arg('q', '');
/** partes desligadas antes de tudo (fazem parte da base): ex. --fora=fxaa, que no SwiftShader engole o resto */
const fora = arg('fora', '').split(',').filter(Boolean);
const TICK = 100;

function cpuMs(pid: number): number {
  const st = readFileSync(`/proc/${pid}/stat`, 'utf8');
  const f = st.slice(st.lastIndexOf(')') + 2).split(' ');
  return ((Number(f[11]) + Number(f[12])) * 1000) / TICK;
}
function gpuPids(root: number): number[] {
  const all: { pid: number; ppid: number; cmd: string }[] = [];
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const st = readFileSync(`/proc/${d}/stat`, 'utf8');
      all.push({ pid: Number(d), ppid: Number(st.slice(st.lastIndexOf(')') + 2).split(' ')[1]), cmd: readFileSync(`/proc/${d}/cmdline`, 'utf8') });
    } catch { /* saiu */ }
  }
  const out: number[] = [];
  const walk = (p: number) => { for (const c of all) if (c.ppid === p) { if (/--type=gpu-process/.test(c.cmd)) out.push(c.pid); walk(c.pid); } };
  walk(root);
  return out;
}

/** Liga/desliga uma parte na página. Devolve false se a parte não existe nesta cena. */
const toggle = ([nome, on]: [string, boolean]) => {
  const J = (window as any).__juizo, g = J.gfx, e = J.env, v = J.views, sc = g.scene;
  const st: Map<any, any> = (J.__off ??= new Map());
  const det = (objs: any[]) => {
    objs = objs.filter(Boolean);
    if (!objs.length) return false;
    for (const o of objs) {
      if (!on) { if (o.parent) { st.set(o, o.parent); o.parent.remove(o); } }
      else { const p = st.get(o); if (p) { p.add(o); st.delete(o); } }
    }
    return true;
  };
  const named = () => [v.terrain?.group, v.terrain?.far, v.grass?.mesh, v.trees?.group, v.wv.group, v.water?.group, v.kv.group, v.horses.group, e.sky];
  const post = (k: string[]) => { if (g.lite) return false; const o = new Set<string>(g.debugOff); for (const x of k) { if (on) o.delete(x); else o.add(x); } g.debugOff = [...o]; g.buildPipeline(); return true; };
  switch (nome) {
    case 'sombra': if (!e.sun.castShadow && on === false) return false; e.sun.castShadow = on; return true;
    case 'luzes': return det([...e.pool, e.torchField, v.fx?.flash].filter((l: any) => l && (on ? st.has(l) : l.parent)));
    case 'nevoa': if (on) sc.fogNode = J.__nevoa; else { J.__nevoa = sc.fogNode; sc.fogNode = null; } return true;
    case 'ambiente': if (on) { sc.environment = J.__env; } else { J.__env = sc.environment; if (!J.__env) return false; sc.environment = null; } return true;
    case 'preench': return det([e.fill]);
    case 'ceu': return det([e.sky]);
    case 'terreno': return det([v.terrain?.group]);
    case 'grama': return det([v.grass?.mesh]);
    case 'arvores': return det([v.trees?.group]);
    case 'construcoes': return det([v.wv.group]);
    case 'agua': return det([v.water?.group]);
    case 'cavaleiros': return det([v.kv.group]);
    case 'cavalos': return det([v.horses.group]);
    case 'efeitos': {
      const keep = new Set(named());
      const list = on ? [...st.keys()].filter((o) => o.__efeito) : sc.children.filter((o: any) => !keep.has(o) && !o.isLight && (o.isMesh || o.isGroup || o.isPoints || o.isLineSegments || o.isInstancedMesh));
      for (const o of list) o.__efeito = true;
      return det(list);
    }
    case 'fxaa': if (!g.features.includes('fxaa') && !on) return false; return post(['fxaa']);
    // Mínimo e Baixo: reflexo do chão molhado e amostras a mais nas bordas
    case 'espelho': if (on) g.beforeScene = J.__espelho; else { if (!e.mirror) return false; J.__espelho = g.beforeScene; g.beforeScene = null; } return true;
    case 'msaa': { const l = g.lite; if (!l?.samples) return false; l.scene.samples = on ? l.samples : 0; l.scene.dispose(); return true; }
    case 'telafx': return post(['screenfx']);
    case 'pos': g.debugNoPost = !on; return true;
    case 'tudo': {
      // só céu de fundo: o custo fixo (limpar, pós, sombra vazia)
      const list = on ? [...st.keys()] : sc.children.filter((o: any) => !o.isLight);
      return det(list);
    }
  }
  return false;
};

const PARTES = (only ? only.split(',') : ['sombra', 'luzes', 'ambiente', 'preench', 'nevoa', 'ceu', 'terreno', 'grama', 'arvores', 'construcoes', 'agua', 'cavaleiros', 'cavalos', 'efeitos', 'espelho', 'msaa', 'fxaa', 'telafx', 'tudo']);

const s = await startSession({ port: Number(arg('port', '5243')) });
const root = process.pid;
try {
  for (const cena of cenas) for (const preset of presets) {
    const { page, errors } = await openGame(s, `${CENAS[cena]}&preset=${preset}&backend=webgl2&fixo${extra ? '&' + extra : ''}`);
    try {
      await waitReady(page, 600_000);
      await page.waitForTimeout(5000);
      await page.evaluate(() => { const j = (window as any).__juizo; j.loop.paused = true; });
      await page.waitForTimeout(1500);
      // um quadro: alvos de render usados e passos de tela cheia
      const rts = await page.evaluate(() => new Promise<string>((res) => {
        const g = (window as any).__juizo.gfx, r = g.renderer, be = r.backend;
        const seen = new Map<any, number>(); let quads = 0, calls = 0;
        const oSet = r.setRenderTarget.bind(r), oDraw = be.draw.bind(be);
        let cur: any = null;
        r.setRenderTarget = (t: any, ...a: any[]) => { cur = t; return oSet(t, ...a); };
        be.draw = (ro: any, info: any) => {
          calls++;
          const t = r.getRenderTarget();
          seen.set(t, (seen.get(t) ?? 0) + 1);
          if (ro.object.isQuad || (ro.object.geometry?.attributes?.position?.count === 3 && ro.camera?.isOrthographicCamera)) quads++;
          return oDraw(ro, info);
        };
        requestAnimationFrame(() => requestAnimationFrame(() => {
          r.setRenderTarget = oSet; be.draw = oDraw; void cur;
          const canvas = r.domElement;
          const list = [...seen].map(([t, n]) => t ? `${t.texture?.name || (t.isDepthTexture ? 'sombra' : t.depthTexture && !t.textures?.length ? 'sombra' : 'rt')} ${t.width}x${t.height}${t.textures?.length > 1 ? ` mrt${t.textures.length}` : ''}${t.depthBuffer ? ' +prof' : ''} draws ${n}` : `canvas ${canvas.width}x${canvas.height} draws ${n}`);
          res(`quadros 1: draws ${calls}, quads de tela ${quads}, frameCalls ${r.info.render.frameCalls}\n    ` + list.join('\n    '));
        }));
      }));
      console.log(`\n=== ${cena} ${preset}  (${await page.evaluate(() => { const c = (window as any).__juizo.gfx.renderer.domElement; return c.width + 'x' + c.height; })})\n    ${rts}`);
      const pids = gpuPids(root);
      const sum = () => pids.reduce((a, p) => { try { return a + cpuMs(p); } catch { return a; } }, 0);
      // quadros desenhados aqui mesmo, um atrás do outro, cada um esperando a GPU terminar (readPixels): tempo de
      // parede por quadro (CPU do render + GPU) sem o agendamento do requestAnimationFrame no meio
      await page.evaluate(() => { const j = (window as any).__juizo; j.loop.stop(); });
      const measure = async () => {
        // aquece até o quadro estabilizar (shader recompilado pela troca pode demorar alguns quadros)
        await page.evaluate(() => { const g = (window as any).__juizo.gfx, gl = g.renderer.backend.gl, px = new Uint8Array(4);
          let last = Infinity;
          for (let i = 0; i < 10; i++) { const t = performance.now(); g.render(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
            const d = performance.now() - t; if (i >= 2 && Math.abs(d - last) < last * 0.15) break; last = d; } });
        const g0 = sum();
        const r = await page.evaluate((sec: number) => { const g = (window as any).__juizo.gfx, gl = g.renderer.backend.gl, px = new Uint8Array(4);
          const t0 = performance.now(), ts: number[] = [];
          while (ts.length < 5 || performance.now() - t0 < sec * 1000) { const t = performance.now(); g.render(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); ts.push(performance.now() - t); }
          ts.sort((a, b) => a - b);
          // máquina dividida com outros processos: a disputa só soma tempo, então o quadro mais rápido (10º percentil)
          // é o que mais se aproxima do custo de verdade
          return { n: ts.length, ms: ts[Math.floor(ts.length * 0.1)] }; }, seconds);
        const g1 = sum();
        return { gpu: (g1 - g0) / r.n, wall: r.ms };
      };
      for (const f of fora) await page.evaluate(toggle, [f, false] as [string, boolean]);
      if (fora.length) console.log(`    base sem: ${fora.join(', ')}`);
      const base: number[] = [], wbase: number[] = [];
      const res = new Map<string, number[]>(), wres = new Map<string, number[]>();
      const b0 = await measure(); base.push(b0.gpu); wbase.push(b0.wall);
      for (let r = 0; r < rounds; r++) for (const parte of PARTES) {
        if (fora.includes(parte)) continue;
        const ok = await page.evaluate(toggle, [parte, false] as [string, boolean]).catch((e: unknown) => { console.error(parte, String(e).slice(0, 200)); return false; });
        if (!ok) continue;
        const m = await measure();
        await page.evaluate(toggle, [parte, true] as [string, boolean]);
        const b = await measure(); base.push(b.gpu); wbase.push(b.wall);
        (res.get(parte) ?? res.set(parte, []).get(parte)!).push(m.gpu);
        (wres.get(parte) ?? wres.set(parte, []).get(parte)!).push(m.wall);
      }
      // idem entre as rodadas: o menor
      const avg = (l: number[]) => Math.min(...l);
      const sdv = (l: number[]) => { const m = avg(l); return Math.sqrt(avg(l.map((x) => (x - m) ** 2))); };
      const B = avg(base), W = avg(wbase);
      console.log(`    base (menor): quadro ${W.toFixed(1)} ms (±${sdv(wbase).toFixed(1)})  gpu-proc ${B.toFixed(1)} ms (±${sdv(base).toFixed(1)})`);
      for (const [k, l] of wres) {
        const m = avg(l), d = W - m, g = avg(res.get(k)!), dg = B - g;
        console.log(`    ${k.padEnd(12)} sem: ${m.toFixed(1).padStart(6)} ms  custo ${d.toFixed(1).padStart(6)} ms ${((d / W) * 100).toFixed(0).padStart(4)}%   (gpu-proc ${dg.toFixed(1).padStart(6)} ms ${((dg / B) * 100).toFixed(0).padStart(4)}%)`);
      }
      const bad = errors.filter((e) => !/popErrorScope/.test(e));
      if (bad.length) console.log('    ERROS', bad.length, bad[0].slice(0, 200));
    } catch (e) { console.error(`falhou ${cena}/${preset}:`, String(e).slice(0, 300)); }
    await page.context().close();
  }
} finally { await s.close(); }
process.exit(0);
