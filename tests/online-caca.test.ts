import { describe, it, expect } from 'vitest';
import { Match, type MatchCfg } from '../src/game/match.ts';
import { decodeInput, encodeInput, HASH_EVERY, simHash, type WireInput } from '../src/net/proto.ts';
import { BrBot } from '../src/sim/ai/brbot.ts';
import { DuelBot } from '../src/sim/ai/duelist.ts';
import { Rng } from '../src/sim/rng.ts';
import { makeArmor } from '../src/sim/knight/equipment.ts';
import { simDigest, diffDigest, fuzzSeat } from './lib/online-fuzz.ts';

// Caça de dessincronia: o "servidor" roda a partida com bots nos assentos humanos e, por cima, entradas de gente
// (inventário com o painel aberto, largar, trocar de arma, ir até um cavalo, montar, galopar, desmontar); um cliente
// recebe só as entradas quantizadas desde o começo e outro entra no meio (reconexão: refaz tudo desde o passo 0).
// Entre um passo e outro roda uma terceira partida qualquer no mesmo processo (o servidor tem várias salas: estado de
// módulo que vazasse de uma sim para outra apareceria aqui). Hash a cada HASH_EVERY passos; divergiu, mostra os campos.
async function hunt(cfg: MatchCfg, steps: number, rejoinAt: number, seed: number, prime?: (m: Match) => void) {
  const make = async (me: number) => { const m = await Match.create({ ...cfg, me }); prime?.(m); return m; };
  const srv = await make(-1), c1 = await make(0);
  let c2: Match | null = null;
  const decoy = await Match.create({ mode: 'team', seed: seed + 100, loadout: 'duelist', foe: 'mail', ai: 'bot', difficulty: 'campeao', teamSize: 3, allBots: true, horses: true });
  const poke = () => { decoy.step(null); decoy.pending.length = 0; };
  srv.seatKnights.forEach((k, i) => {
    if (!k) return;
    if (cfg.mode === 'br') srv.brBots[k.id] = new BrBot(k, 'campeao', 5 + i); else srv.bots[k.id] = new DuelBot(k, 'campeao', 5 + i);
  });
  const rng = new Rng(seed);
  const log: WireInput[][] = [];
  const seen = new Map<string, number>();
  let bad = '';
  for (let s = 0; s < steps && !bad; s++) {
    const used: WireInput[] = [];
    poke();
    srv.step(null, (mm) => {
      mm.seatKnights.forEach((k, i) => { if (k) fuzzSeat(mm, k, mm.inputs[k.id], rng, i); });
      for (const f of mm.inputs) { const w = encodeInput(f); decodeInput(w, f); used.push(w); }
    });
    for (const e of srv.pending) seen.set(e.type, (seen.get(e.type) ?? 0) + 1);
    srv.pending.length = 0;
    log.push(used);
    poke();
    c1.stepNet(used.map((w) => decodeInput(w))); c1.pending.length = 0;
    if (s + 1 === rejoinAt) {
      c2 = await make(1);
      for (const f of log) { c2.stepNet(f.map((w) => decodeInput(w))); c2.pending.length = 0; }
    } else if (c2) { poke(); c2.stepNet(used.map((w) => decodeInput(w))); c2.pending.length = 0; }
    if ((s + 1) % HASH_EVERY) continue;
    const h = simHash(srv.sim);
    for (const [name, c] of [['c1', c1], ['c2', c2]] as const) {
      if (c && simHash(c.sim) !== h) bad = `${name} divergiu no passo ${s + 1}:\n${diffDigest(simDigest(srv), simDigest(c)).slice(0, 12).join('\n')}`;
    }
  }
  const out = { bad, seen, srv, ground: srv.sim.br?.ground.length ?? 0 };
  c1.dispose(); c2?.dispose(); decoy.dispose();
  return out;
}

const seats = (los: string[]) => los.map((lo, i) => ({ name: `H${i}`, loadout: lo, team: i % 2 }));

describe('online: caça de dessincronia (entradas de gente, cavalos, inventário, reconexão)', () => {
  it('battle royale com cavalos: inventário mexido de todo jeito, bolsa pesada, saque de corpo; os três batem', async () => {
    const cfg: MatchCfg = { mode: 'br', seed: 21, loadout: 'duelist', foe: 'mail', ai: 'bot', difficulty: 'campeao', count: 8, horses: true,
      seats: seats(['archer', 'crossbowman', 'sorcerer']) };
    // armadura de sobra na bolsa e no corpo de cada humano (o começo do BR é só gibão): larga no chão, veste, troca;
    // igual nas três partidas, com os uids da partida
    const prime = (m: Match) => {
      const br = m.sim.br!;
      for (const k of m.seatKnights) {
        const own = <T extends { uid: number }>(it: T) => { it.uid = br.newUid(); return it; };
        k.eq.armor.helmet = own(makeArmor('bascinet'));
        k.eq.bag[0] = own(makeArmor('cuirass')); k.eq.bag[1] = own(makeArmor('greaves'));
        k.refreshWeight();
      }
    };
    const r = await hunt(cfg, 3000, 1100, 31, prime);
    expect(r.bad).toBe('');
    // cobriu o que diz: montou, mexeu no inventário (pegou e foi recusado), largou no chão
    expect(r.seen.get('mount') ?? 0).toBeGreaterThan(0);
    expect(r.seen.get('invFail') ?? 0).toBeGreaterThan(0);
    expect((r.seen.get('pickup') ?? 0) + r.ground).toBeGreaterThan(0);
    r.srv.dispose();
  }, 600000);

  it('times com cavalos: carga a galope, cavalo ferido e morto, arco e besta; os três batem', async () => {
    const cfg: MatchCfg = { mode: 'team', seed: 7, loadout: 'duelist', foe: 'mail', ai: 'bot', difficulty: 'campeao', teamSize: 3, horses: true,
      seats: seats(['spearman', 'archer', 'crossbowman']) };
    const r = await hunt(cfg, 3000, 1300, 9);
    expect(r.bad).toBe('');
    expect(r.seen.get('mount') ?? 0).toBeGreaterThan(0);
    expect(r.seen.get('horseHit') ?? 0).toBeGreaterThan(0);
    r.srv.dispose();
  }, 600000);

  it('duelo com cavalo no pátio: o cavalo nasce no mesmo lugar no servidor e em cada cliente (não depende de quem é você)', async () => {
    const cfg: MatchCfg = { mode: 'duel', seed: 12, loadout: 'duelist', foe: 'mail', ai: 'bot', difficulty: 'campeao', horses: true,
      seats: seats(['maceman', 'axeman']) };
    const a = await Match.create({ ...cfg, me: -1 }), b = await Match.create({ ...cfg, me: 1 });
    expect(a.sim.horses.length).toBe(1);
    expect(simHash(b.sim)).toBe(simHash(a.sim));
    a.dispose(); b.dispose();
    const r = await hunt(cfg, 1500, 700, 4);
    expect(r.bad).toBe('');
    r.srv.dispose();
  }, 600000);
});
