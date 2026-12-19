// Custo da sim (CPU) no Node: BR de 16 bots. Mede ms de CPU por passo (60 Hz), o hash do estado no fim (uma otimização
// não pode mudar o resultado) e, com --alloc, quanta memória a sim aloca por passo (lixo para o coletor).
// Uso: node scripts/bench-sim.ts [--scene=br|br-cavalos|duelo|liça] [--seconds=60] [--seed=3] [--alloc]
// duelo/liça: o jogador vai no piloto automático (dois bots se enfrentando).
import { Session } from 'node:inspector/promises';
import { Match } from '../src/game/match.ts';

const args = process.argv.slice(2);
const arg = (k: string, d: string) => args.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const seconds = Number(arg('seconds', '60')), seed = Number(arg('seed', '3')), alloc = args.includes('--alloc');
const scene = arg('scene', 'br');
const m = scene === 'duelo' || scene === 'liça' || scene === 'lica'
  ? await Match.create({ mode: 'duel', seed, loadout: 'duelist', foe: 'duelist', difficulty: 'cavaleiro', ai: 'bot', mounted: scene !== 'duelo' })
  : await Match.create({ mode: 'br', seed, loadout: 'gambeson', foe: 'gambeson', difficulty: 'cavaleiro', ai: 'idle', allBots: true, horses: scene === 'br-cavalos' });
if (scene !== 'br' && scene !== 'br-cavalos') m.autopilot('cavaleiro');
const sim = m.sim;
for (let i = 0; i < 300; i++) m.step(null); // aquece o JIT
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
  const walk = (x: any): void => {
    bytes += x.selfSize;
    if (x.selfSize) { const f = x.callFrame, k = `${f.functionName || '(anon)'} ${String(f.url).split('/').slice(-2).join('/')}:${f.lineNumber + 1}`; sites.set(k, (sites.get(k) ?? 0) + x.selfSize); }
    x.children.forEach(walk);
  };
  walk(profile.head);
  if (args.includes('--top')) for (const [k, v] of [...sites].sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(`${(v / (sim.tick - t0) / 1024).toFixed(1).padStart(7)} KB/passo  ${k}`);
}
console.log(`${scene}  passos ${n}  cpu ${((c.user + c.system) / 1000 / n).toFixed(3)} ms/passo  parede ${((performance.now() - w0) / n).toFixed(3)} ms/passo${alloc ? `  aloca ${(bytes / n / 1024).toFixed(1)} KB/passo` : ''}  vivos ${sim.knights.filter((k) => !k.dead).length}  hash ${sim.stateHash()}`);
m.dispose();
process.exit(0);
