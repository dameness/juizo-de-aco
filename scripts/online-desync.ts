// Caça de dessincronia do online, sem rede: um "servidor" (Match com bots nos assentos humanos e entradas aleatórias por
// cima: inventário, troca de arma, largar, montar, golpes) e dois "clientes" que só recebem as entradas quantizadas, como
// no fio. Um deles entra no meio (reconexão: refaz a partida desde o passo 0). Compara o hash a cada HASH_EVERY passos;
// divergiu: mostra os primeiros campos diferentes (cavaleiro, cavalo, saque, zona).
// Uso: node scripts/online-desync.ts [--mode=br|team|duel] [--steps=6000] [--seed=1] [--count=8] [--rejoin=1800] [--horses]
import { Match, type MatchCfg } from '../src/game/match.ts';
import { decodeInput, encodeInput, HASH_EVERY, simHash, type WireInput } from '../src/net/proto.ts';
import { BrBot } from '../src/sim/ai/brbot.ts';
import { DuelBot } from '../src/sim/ai/duelist.ts';
import { Rng } from '../src/sim/rng.ts';
import { simDigest, diffDigest, fuzzSeat } from '../tests/lib/online-fuzz.ts';

const args = process.argv.slice(2);
const arg = (k: string, d: string) => args.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const MODE = arg('mode', 'br') as 'br' | 'team' | 'duel';
const STEPS = Number(arg('steps', '6000')), SEED = Number(arg('seed', '1')), COUNT = Number(arg('count', '8'));
const REJOIN = Number(arg('rejoin', String(Math.floor(STEPS * 0.3))));
const HORSES = args.includes('--horses');
/** outra partida no mesmo processo, passo a passo entre as sims comparadas (o servidor roda várias salas; estado de
 *  módulo que vaze de uma sim para a outra aparece aqui: as comparadas são iguais entre si, a intrusa não) */
const DECOY = args.includes('--decoy');

const LOS = ['archer', 'crossbowman', 'sorcerer', 'spearman', 'axeman', 'maceman', 'fullplate', 'duelist'];
const cfg: MatchCfg = {
  mode: MODE, seed: SEED, loadout: 'duelist', foe: 'mail', ai: 'bot', difficulty: 'campeao', teamSize: 3, count: COUNT, horses: HORSES,
  seats: [0, 1, 2].map((i) => ({ name: `H${i}`, loadout: LOS[(SEED + i * 3) % LOS.length], team: i % 2 })).slice(0, MODE === 'duel' ? 2 : 3),
};
const srv = await Match.create({ ...cfg, me: -1 });
const c1 = await Match.create({ ...cfg, me: 0 });
let c2: Match | null = null;
const rng = new Rng(SEED * 7 + 1);
srv.seatKnights.forEach((k, i) => {
  if (!k) return;
  if (MODE === 'br') srv.brBots[k.id] = new BrBot(k, 'campeao', 5 + i); else srv.bots[k.id] = new DuelBot(k, 'campeao', 5 + i);
});
const decoy = DECOY ? await Match.create({ mode: 'team', seed: SEED + 100, loadout: 'duelist', foe: 'mail', ai: 'bot', difficulty: 'campeao', teamSize: 4, allBots: true, horses: true }) : null;
const poke = () => { if (decoy) { decoy.step(null); decoy.pending.length = 0; } };
const log: WireInput[][] = [];
const t0 = performance.now();
let bad = -1, checks = 0;
const tally = new Map<string, number>();
for (let s = 0; s < STEPS && bad < 0; s++) {
  const used: WireInput[] = [];
  poke();
  srv.step(null, (mm) => {
    mm.seatKnights.forEach((k, i) => { if (k) fuzzSeat(mm, k, mm.inputs[k.id], rng, i); });
    for (const f of mm.inputs) { const w = encodeInput(f); decodeInput(w, f); used.push(w); }
  });
  for (const e of srv.pending) { const key = e.type === 'invFail' ? `invFail${(e as { reason?: number }).reason}` : e.type; tally.set(key, (tally.get(key) ?? 0) + 1); }
  srv.pending.length = 0;
  log.push(used);
  poke();
  c1.stepNet(used.map((w) => decodeInput(w))); c1.pending.length = 0;
  poke();
  if (s + 1 === REJOIN) {
    c2 = await Match.create({ ...cfg, me: 1 });
    for (const f of log) { c2.stepNet(f.map((w) => decodeInput(w))); c2.pending.length = 0; }
  } else if (c2) { c2.stepNet(used.map((w) => decodeInput(w))); c2.pending.length = 0; }
  if ((s + 1) % HASH_EVERY === 0) {
    checks++;
    const h = simHash(srv.sim);
    for (const [name, c] of [['c1', c1], ['c2', c2]] as const) {
      if (!c || simHash(c.sim) === h) continue;
      bad = s + 1;
      console.log(`DIVERGIU ${name} no passo ${bad}`);
      for (const d of diffDigest(simDigest(srv), simDigest(c)).slice(0, 25)) console.log('  ' + d);
    }
  }
  if ((s + 1) % 1200 === 0) {
    const br = srv.sim.br;
    console.log(`passo ${s + 1}: vivos ${srv.sim.knights.filter((k) => !k.dead).length}, montados ${srv.sim.knights.filter((k) => k.mount >= 0).length}, `
      + `cavalos vivos ${srv.sim.horses.filter((h) => h.hp > 0).length}/${srv.sim.horses.length}, chão ${br?.ground.length ?? '-'}, ${((performance.now() - t0) / 1000).toFixed(0)} s`);
  }
}
console.log([...tally].filter(([k]) => /inv|mount|horse|loot|drop|pick|equip|arrow|cast|death|kill/i.test(k)).map(([k, v]) => `${k}=${v}`).join(' '));
console.log(bad < 0 ? `OK: ${checks} conferências, ${STEPS} passos, ${MODE}, seed ${SEED}` : `FALHOU no passo ${bad}`);
srv.dispose(); c1.dispose(); c2?.dispose();
process.exit(bad < 0 ? 0 : 1);
