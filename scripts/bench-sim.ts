// Custo da sim (CPU) no Node: BR de 16 bots. Mede ms de CPU por passo (60 Hz), o hash do estado no fim (uma otimização
// não pode mudar o resultado) e, com --alloc, quanta memória a sim aloca por passo (lixo para o coletor).
// Uso: node scripts/bench-sim.ts [--scene=br|br-cavalos|duelo|liça] [--seconds=60] [--seed=3] [--warm=300] [--twice] [--alloc [--top] [--callers] [--why=f1,f2]]
// duelo/liça: o jogador vai no piloto automático (dois bots se enfrentando).
import { Session } from 'node:inspector/promises';
import { Match } from '../src/game/match.ts';

const args = process.argv.slice(2);
const arg = (k: string, d: string) => args.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const seconds = Number(arg('seconds', '60')), seed = Number(arg('seed', '3')), alloc = args.includes('--alloc');
const scene = arg('scene', 'br');
const make = () => scene === 'duelo' || scene === 'liça' || scene === 'lica'
  ? Match.create({ mode: 'duel', seed, loadout: 'duelist', foe: 'duelist', difficulty: 'cavaleiro', ai: 'bot', mounted: scene !== 'duelo' })
  : Match.create({ mode: 'br', seed, loadout: 'gambeson', foe: 'gambeson', difficulty: 'cavaleiro', ai: 'idle', allBots: true, horses: scene === 'br-cavalos' });
// --twice: roda a mesma partida (mesma seed) uma vez antes, sem medir: o JIT já viu todos os caminhos e o que sobra
// é o lixo do código otimizado (sem as desotimizações e recompilações da primeira vez)
if (args.includes('--twice')) { const m0 = await make(); for (let i = 0, n = Number(arg('warm', '300')) + seconds * 60; i < n && !m0.sim.br?.over; i++) m0.step(null); m0.dispose(); }
const m = await make();
if (scene !== 'br' && scene !== 'br-cavalos') m.autopilot('cavaleiro');
const sim = m.sim;
for (let i = 0, w = Number(arg('warm', '300')); i < w; i++) m.step(null); // aquece o JIT
if (args.includes('--mark')) console.log('--- medindo');
let s: Session | null = null;
let prof: Session | null = null;
if (args.includes('--cpu')) {
  prof = new Session(); prof.connect();
  await prof.post('Profiler.enable'); await prof.post('Profiler.setSamplingInterval', { interval: 100 }); await prof.post('Profiler.start');
}
if (alloc) {
  s = new Session(); s.connect();
  await s.post('HeapProfiler.enable');
  await s.post('HeapProfiler.startSampling', { samplingInterval: 2048, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true } as never);
}
const t0 = sim.tick, c0 = process.cpuUsage(), w0 = performance.now();
for (let i = 0; i < seconds * 60 && !sim.br?.over; i++) m.step(null);
const c = process.cpuUsage(c0), n = sim.tick - t0;
if (prof) {
  // tempo próprio por função (top 30)
  const { profile } = await prof.post('Profiler.stop') as any;
  const self = new Map<number, number>(), byId = new Map<number, any>();
  for (const nd of profile.nodes) byId.set(nd.id, nd);
  for (let i = 0; i < profile.samples.length; i++) self.set(profile.samples[i], (self.get(profile.samples[i]) ?? 0) + (profile.timeDeltas[i] ?? 0));
  const agg = new Map<string, number>();
  let tot = 0;
  for (const [id, t] of self) { const f = byId.get(id).callFrame, k = `${f.functionName || '(anon)'} ${String(f.url).split('/').slice(-2).join('/')}:${f.lineNumber + 1}`; agg.set(k, (agg.get(k) ?? 0) + t); tot += t; }
  for (const [k, v] of [...agg].sort((a, b) => b[1] - a[1]).slice(0, 30)) console.log(`${(100 * v / tot).toFixed(1).padStart(5)}%  ${k}`);
  // tempo inclusivo por função JS do projeto (src/), contado uma vez por amostra
  const parent = new Map<number, number>();
  for (const nd of profile.nodes) for (const c of nd.children ?? []) parent.set(c, nd.id);
  const incl = new Map<string, number>();
  for (const [id, t] of self) {
    const seen = new Set<string>();
    for (let n: number | undefined = id; n !== undefined; n = parent.get(n)) {
      const f = byId.get(n).callFrame;
      if (!String(f.url).includes('/src/')) continue;
      const k = `${f.functionName || '(anon)'} ${String(f.url).split('/').slice(-2).join('/')}:${f.lineNumber + 1}`;
      if (!seen.has(k)) { seen.add(k); incl.set(k, (incl.get(k) ?? 0) + t); }
    }
  }
  console.log('--- inclusivo');
  for (const [k, v] of [...incl].sort((a, b) => b[1] - a[1]).slice(0, 45)) console.log(`${(100 * v / tot).toFixed(1).padStart(5)}%  ${k}`);
}
let bytes = 0;
if (s) {
  const { profile } = await s.post('HeapProfiler.stopSampling') as { profile: { head: { selfSize: number; children: unknown[] } } };
  const sites = new Map<string, number>();
  // --callers: alocação de funções embutidas do V8 (next, values, ...) vai para a função do projeto que as chamou
  const callers = args.includes('--callers');
  const name = (f: any) => `${f.functionName || '(anon)'} ${String(f.url).split('/').slice(-2).join('/')}:${f.lineNumber + 1}`;
  const walk = (x: any, up: string | null): void => {
    bytes += x.selfSize;
    const here = String(x.callFrame.url).includes('/src/') ? name(x.callFrame) : null;
    if (x.selfSize) { const k = callers && !here && up ? `${name(x.callFrame)} <- ${up}` : name(x.callFrame); sites.set(k, (sites.get(k) ?? 0) + x.selfSize); }
    for (const c of x.children) walk(c, here ?? up);
  };
  walk(profile.head, null);
  // --why=f1,f2: de onde vêm (cadeia de 3 chamadores) as alocações dessas funções
  const why = arg('why', '').split(',').filter(Boolean);
  if (why.length) {
    const chains = new Map<string, number>();
    const go = (x: any, path: string[]): void => {
      const p2 = [...path, name(x.callFrame)];
      if (x.selfSize && why.includes(x.callFrame.functionName)) { const k = p2.slice(-4).join(' > '); chains.set(k, (chains.get(k) ?? 0) + x.selfSize); }
      for (const c of x.children) go(c, p2);
    };
    go(profile.head, []);
    for (const [k, v] of [...chains].sort((a, b) => b[1] - a[1]).slice(0, 30)) console.log(`${(v / 1048576).toFixed(1).padStart(6)} MB  ${k}`);
  }
  if (args.includes('--top')) for (const [k, v] of [...sites].sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(`${(v / (sim.tick - t0) / 1024).toFixed(1).padStart(7)} KB/passo  ${(v / 1048576).toFixed(1).padStart(6)} MB  ${k}`);
  console.log(`total amostrado ${(bytes / 1048576).toFixed(0)} MB em ${n} passos`);
}
console.log(`${scene}  passos ${n}  cpu ${((c.user + c.system) / 1000 / n).toFixed(3)} ms/passo  parede ${((performance.now() - w0) / n).toFixed(3)} ms/passo${alloc ? `  aloca ${(bytes / n / 1024).toFixed(1)} KB/passo` : ''}  vivos ${sim.knights.filter((k) => !k.dead).length}  hash ${sim.stateHash()}`);
m.dispose();
process.exit(0);
