// Custo da sim (CPU) no Node: BR de 16 bots. Mede ms de CPU por passo (60 Hz), o hash do estado no fim (uma otimização
// não pode mudar o resultado) e, com --alloc, quanta memória a sim aloca por passo (lixo para o coletor).
// Uso: node scripts/bench-sim.ts [--seconds=60] [--seed=3] [--alloc]
import { Session } from 'node:inspector/promises';
import { Match } from '../src/game/match.ts';

const args = process.argv.slice(2);
const arg = (k: string, d: string) => args.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const seconds = Number(arg('seconds', '60')), seed = Number(arg('seed', '3')), alloc = args.includes('--alloc');
const m = await Match.create({ mode: 'br', seed, loadout: 'gambeson', foe: 'gambeson', difficulty: 'cavaleiro', ai: 'idle', allBots: true });
const sim = m.sim;
for (let i = 0; i < 300; i++) m.step(null); // aquece o JIT
let s: Session | null = null;
if (alloc) {
  s = new Session(); s.connect();
  await s.post('HeapProfiler.enable');
  await s.post('HeapProfiler.startSampling', { samplingInterval: 2048, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true } as never);
}
const t0 = sim.tick, c0 = process.cpuUsage(), w0 = performance.now();
for (let i = 0; i < seconds * 60 && !sim.br?.over; i++) m.step(null);
const c = process.cpuUsage(c0), n = sim.tick - t0;
let bytes = 0;
if (s) {
  const { profile } = await s.post('HeapProfiler.stopSampling') as { profile: { head: { selfSize: number; children: unknown[] } } };
  const walk = (x: any): void => { bytes += x.selfSize; x.children.forEach(walk); };
  walk(profile.head);
}
console.log(`passos ${n}  cpu ${((c.user + c.system) / 1000 / n).toFixed(3)} ms/passo  parede ${((performance.now() - w0) / n).toFixed(3)} ms/passo${alloc ? `  aloca ${(bytes / n / 1024).toFixed(1)} KB/passo` : ''}  vivos ${sim.knights.filter((k) => !k.dead).length}  hash ${sim.stateHash()}`);
m.dispose();
process.exit(0);
