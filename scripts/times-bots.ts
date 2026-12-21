// `node scripts/times-bots.ts [--n=12] [--from=1] [--size=4] [--diff=cavaleiro] [--sec=240]`: batalha em times só de bots,
// com cavalos. Resumo por seed: quem montou, golpes da sela, cavalos mortos, aliados empurrados a galope, fim e vencedor.
import { Match } from '../src/game/match.ts';
import type { Difficulty } from '../src/sim/ai/duelist.ts';
import { DM } from '../src/sim/dmath.ts';

const arg = (k: string, d: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const n = Number(arg('n', '12')), from = Number(arg('from', '1')), size = Number(arg('size', '4')), sec = Number(arg('sec', '240'));
const diff = arg('diff', 'cavaleiro') as Difficulty;
const tot = { mounts: 0, riders: 0, saddleHits: 0, saddleKills: 0, horseDead: 0, allyBump: 0, allyHorseHits: 0, out: 0, ended: 0, dur: 0, wins: [0, 0] };
for (let s = from; s < from + n; s++) {
  const m = await Match.create({ mode: 'team', seed: s, loadout: 'duelist', foe: 'duelist', difficulty: diff, ai: 'bot', teamSize: size, allBots: true, horses: true });
  const { sim } = m;
  const ks = sim.knights;
  const rode = new Set<number>();
  let mounts = 0, saddleHits = 0, saddleKills = 0, horseDead = 0, allyBump = 0, allyHorseHits = 0, out = 0;
  const bump = new Map<string, number>();
  for (let i = 0; i < 60 * sec && !m.result; i++) {
    m.step(null);
    for (const e of sim.events) {
      if (e.type === 'mount' && e.on) { mounts++; rode.add(e.knight); }
      else if (e.type === 'hit' && e.damage > 1 && ks[e.attacker].mount >= 0) saddleHits++;
      else if (e.type === 'death' && e.killer >= 0 && ks[e.killer]?.mount >= 0) saddleKills++;
      else if (e.type === 'horse' && e.what === 'death') horseDead++;
      else if (e.type === 'horseHit') { const h = sim.horses[e.horse]; if (h.rider >= 0 && ks[h.rider].team === ks[e.attacker].team) allyHorseHits++; }
    }
    // aliado a pé colado no corpo de um cavalo a galope do próprio time (cada encontro conta uma vez por 1 s)
    for (const h of sim.horses) {
      if (h.dead || h.rider < 0 || h.speed < 4) continue;
      const r = ks[h.rider];
      if (Math.abs(r.pos.x) > 45 || r.pos.z < 76 || r.pos.z > 136) out++;
      const fx = DM.sin(h.yaw), fz = DM.cos(h.yaw);
      for (const k of ks) {
        if (k.dead || k === r || k.mount >= 0 || k.team !== r.team) continue;
        const dx = k.pos.x - h.pos.x, dz = k.pos.z - h.pos.z;
        const al = dx * fx + dz * fz, lat = Math.abs(dx * fz - dz * fx);
        if (al > -1 && al < 1.4 && lat < 0.75) {
          const key = `${h.id}:${k.id}`;
          if ((bump.get(key) ?? -1e9) < sim.tick - 60) allyBump++;
          bump.set(key, sim.tick);
        }
      }
    }
  }
  const r = m.result;
  const dur = r ? r.at : sec;
  console.log(`seed ${s}: montaram ${rode.size} (${mounts}x) golpes da sela ${saddleHits} abates ${saddleKills} cavalos mortos ${horseDead} aliados empurrados ${allyBump} golpe em cavalo aliado ${allyHorseHits} fora ${(out / 60).toFixed(1)} s · ${r ? `time ${r.team} venceu em ${dur.toFixed(0)} s` : 'sem fim'}`);
  tot.mounts += mounts; tot.riders += rode.size; tot.saddleHits += saddleHits; tot.saddleKills += saddleKills; tot.horseDead += horseDead; tot.allyBump += allyBump;
  tot.allyHorseHits += allyHorseHits; tot.out += out;
  if (r) { tot.ended++; tot.dur += dur; if (r.team === 0 || r.team === 1) tot.wins[r.team]++; }
  m.dispose();
}
const f = (x: number) => (x / n).toFixed(1);
console.log(`média: montaram ${f(tot.riders)} golpes da sela ${f(tot.saddleHits)} abates da sela ${f(tot.saddleKills)} cavalos mortos ${f(tot.horseDead)} aliados empurrados ${f(tot.allyBump)} golpe em cavalo aliado ${f(tot.allyHorseHits)} fora ${(tot.out / 60 / n).toFixed(1)} s; terminaram ${tot.ended}/${n} em ${(tot.dur / Math.max(1, tot.ended)).toFixed(0)} s; vitórias ${tot.wins.join('×')}`);
