// Custo de "GPU" por quadro na nuvem: com o SwiftShader a GPU é a CPU do processo de GPU do Chromium, então o tempo de
// CPU desse processo por quadro mede o custo de pixel/vértice (sombra, luzes, materiais, pós) de forma relativa, mesmo
// com a máquina ocupada. A sim fica pausada (o mesmo quadro repetido): compara variantes da mesma vista.
// Uso: node scripts/prof-gpu.ts [--presets=baixo,minimo] [--cenas=br,duelo] [--seconds=6] [--port=5241] [--q=pl=0]
import { readFileSync, readdirSync } from 'node:fs';
import { startSession, openGame, waitReady } from './lib/browser.ts';

const args = process.argv.slice(2);
const arg = (k: string, d: string) => args.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const presets = arg('presets', 'baixo,minimo').split(','), seconds = Number(arg('seconds', '6'));
const CENAS: Record<string, string> = {
  br: 'scene=br&allbots&seed=5',
  duelo: 'scene=duel&auto&seed=3&horses=0',
  vila: 'scene=duel&auto&seed=3&horses=0&map=courtyard',
};
const cenas = arg('cenas', 'br,duelo').split(',');
const extra = arg('q', '');
const TICK = 100; // jiffies por segundo (Linux)

/** utime+stime (ms) de um processo */
function cpuMs(pid: number): number {
  const st = readFileSync(`/proc/${pid}/stat`, 'utf8');
  const f = st.slice(st.lastIndexOf(')') + 2).split(' ');
  return ((Number(f[11]) + Number(f[12])) * 1000) / TICK;
}
/** descendentes do navegador com o tipo de processo (gpu-process, renderer) */
function children(root: number): { pid: number; type: string }[] {
  const all: { pid: number; ppid: number; cmd: string }[] = [];
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const st = readFileSync(`/proc/${d}/stat`, 'utf8');
      const ppid = Number(st.slice(st.lastIndexOf(')') + 2).split(' ')[1]);
      all.push({ pid: Number(d), ppid, cmd: readFileSync(`/proc/${d}/cmdline`, 'utf8') });
    } catch { /* saiu */ }
  }
  const out: { pid: number; type: string }[] = [];
  const walk = (p: number) => { for (const c of all) if (c.ppid === p) { out.push({ pid: c.pid, type: /--type=([\w-]+)/.exec(c.cmd)?.[1] ?? 'browser' }); walk(c.pid); } };
  walk(root);
  return out;
}

const s = await startSession({ port: Number(arg('port', '5241')) });
// o Chromium é filho direto deste processo (o Playwright o lança): os outros Chromiums da máquina ficam de fora
const root = process.pid;
try {
  for (const cena of cenas) for (const preset of presets) {
    const { page, errors } = await openGame(s, `${CENAS[cena]}&preset=${preset}&backend=webgl2${extra ? '&' + extra : ''}`);
    try {
      await waitReady(page, 600_000);
      await page.waitForTimeout(4000);
      await page.evaluate(() => { const j = (window as any).__juizo; if (j.loop) j.loop.paused = true; });
      await page.waitForTimeout(1500);
      const procs = root ? children(root) : [];
      const gpu = procs.filter((p) => p.type === 'gpu-process').map((p) => p.pid);
      const rend = procs.filter((p) => p.type === 'renderer').map((p) => p.pid);
      const sum = (l: number[]) => l.reduce((a, p) => { try { return a + cpuMs(p); } catch { return a; } }, 0);
      const g0 = sum(gpu), r0 = sum(rend), f0 = await page.evaluate(() => (window as any).__juizo.frames);
      await page.waitForTimeout(seconds * 1000);
      const g1 = sum(gpu), r1 = sum(rend), f1 = await page.evaluate(() => (window as any).__juizo.frames);
      const info = await page.evaluate(() => (window as any).__juizo.info());
      const nf = Math.max(1, f1 - f0);
      const bad = errors.filter((e) => !/popErrorScope/.test(e));
      console.log(`${cena.padEnd(6)} ${preset.padEnd(7)} ${extra.padEnd(8)} quadros ${String(nf).padStart(4)}  gpu ${((g1 - g0) / nf).toFixed(1).padStart(6)} ms/q  renderer ${((r1 - r0) / nf).toFixed(1).padStart(5)} ms/q  ` +
        `draw ${info.calls}  passos ${info.passes ?? '?'}  tris ${(info.tris / 1000).toFixed(0)}k  luzes ${info.lights ?? '?'}${bad.length ? '  ERROS ' + bad.length + ': ' + bad[0].slice(0, 160) : ''}`);
    } catch (e) { console.error(`falhou ${cena}/${preset}:`, String(e).slice(0, 300)); }
    await page.context().close();
  }
} finally { await s.close(); }
process.exit(0);
