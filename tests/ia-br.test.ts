// IA: troca de arma do arqueiro/feiticeiro encurralado e reação do bot do BR a quem o alveja de longe.
import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim.ts';
import { neutralInput } from '../src/sim/input.ts';
import { flatWorld } from '../src/sim/world/arenas.ts';
import { DuelBot } from '../src/sim/ai/duelist.ts';
import { makeWeapon } from '../src/sim/knight/equipment.ts';
import { Match } from '../src/game/match.ts';
import { heightAt } from '../src/sim/world/terrain.ts';
import { VALLEY } from '../src/sim/world/valley.ts';
import type { Knight } from '../src/sim/knight/knight.ts';

/** Duelo curto no plano: `setup` arma o bot; devolve o tipo da arma na mão depois de `ticks`. */
async function closeQuarters(lo: string, setup: (k: Knight) => void, ticks = 40) {
  const sim = await Sim.create({ seed: 12, mode: 'sandbox', world: flatWorld() });
  const a = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, lo, 'A');
  const v = sim.addKnight({ x: 0, y: 0, z: 2 }, Math.PI, 'mail', 'V');
  setup(a);
  const bot = new DuelBot(a, 'cavaleiro', 4);
  const ia = neutralInput(0), iv = neutralInput(Math.PI);
  for (let i = 0; i < ticks; i++) { bot.think(v, ia); sim.step([ia, iv]); }
  const type = a.eq.weapon?.type;
  sim.dispose();
  return type;
}

/** BR de 6 com dois cavaleiros na esplanada a `d` m; os outros ficam onde nasceram (longe). */
async function brPair(d: number, count = 6) {
  const m = await Match.create({ mode: 'br', seed: 5, loadout: 'gambeson', foe: 'gambeson', difficulty: 'cavaleiro', ai: 'idle', allBots: true, count });
  const sim = m.sim, t = sim.world.terrain!;
  const [a, b] = sim.knights;
  const C = VALLEY.castle, z0 = C.z - 42;
  a.teleport(C.x, heightAt(t, C.x, z0) + 0.1, z0);
  b.teleport(C.x, heightAt(t, C.x, z0 + d) + 0.1, z0 + d);
  return { m, sim, a, b };
}

describe('IA: armas e ameaças', () => {
  it('arqueiro encurralado saca a espada do outro slot, não a adaga', async () => {
    const type = await closeQuarters('archer', (a) => { a.eq.swords[1] = makeWeapon('longsword'); });
    expect(type).toBe('longsword');
  });

  it('besteiro sem virotes troca a besta pela maça', async () => {
    const type = await closeQuarters('crossbowman', (a) => {
      a.eq.bolts = 0; a.eq.swords[0]!.loaded = false; a.eq.swords[1] = makeWeapon('mace');
    });
    expect(type).toBe('mace');
  });

  it('feiticeiro sem essência e encurralado larga o bordão pela espada; sem espada fica no bordão', async () => {
    expect(await closeQuarters('sorcerer', (a) => { a.eq.essence = 0; a.eq.swords[1] = makeWeapon('bastard'); })).toBe('bastard');
    expect(await closeQuarters('sorcerer', (a) => { a.eq.essence = 0; })).toBe('staff');
  });

  it('BR: fora da luta, cajado sem essência perde para a espada; só volta a ele com essência para algumas brasas', async () => {
    const { m, sim, a } = await brPair(120);
    a.eq.swords[0] = makeWeapon('staff'); a.eq.swords[1] = makeWeapon('bastard');
    a.eq.essence = 0; a.eq.active = 0; a.onWeaponChanged();
    for (let i = 0; i < 120; i++) { a.eq.essence = 0; m.step(null); }
    expect(a.eq.weapon?.type).toBe('bastard');
    // essência para uma brasa só não vale a troca (senão troca, lança, volta para a espada e repete)
    for (let i = 0; i < 120; i++) { a.eq.essence = 40; m.step(null); }
    expect(a.eq.weapon?.type).toBe('bastard');
    // com essência, volta ao cajado (abre a luta de longe)
    for (let i = 0; i < 120; i++) { a.eq.essence = 100; m.step(null); }
    expect(sim.knights[0].eq.weapon?.type).toBe('staff');
    m.dispose();
  }, 30_000);

  it('BR: alvejado de longe, para de saquear e vai para cima do arqueiro (sem enfaixar sob as flechas)', async () => {
    const { m, sim, a, b } = await brPair(20);
    a.eq.swords[0] = makeWeapon('bow'); a.eq.arrows = 30; a.eq.active = 0; a.onWeaponChanged();
    const bb = m.brBots[b.id]!;
    let firstHit = -1, reacted = -1, bandaged = false;
    for (let i = 0; i < 60 * 30 && !b.dead && !a.dead; i++) {
      m.step(null);
      if (firstHit < 0 && sim.events.some((e) => e.type === 'hit' && e.victim === b.id && e.attacker === a.id)) firstHit = i;
      if (firstHit >= 0 && reacted < 0 && (bb.goal === 'hunt' || bb.goal === 'fight' || bb.goal === 'flee') && bb.targetKnight === a.id) reacted = i;
      if (firstHit >= 0 && bb.goal === 'bandage' && a.distanceTo(b) < 30) bandaged = true;
    }
    expect(firstHit).toBeGreaterThan(0);
    expect(reacted).toBeGreaterThanOrEqual(firstHit);
    expect(reacted - firstHit).toBeLessThan(30);
    expect(bandaged).toBe(false);
    m.dispose();
  }, 60_000);

  it('BR: com pouca vida foge de quem está inteiro, mas no mano a mano final vira e luta', async () => {
    for (const count of [6, 2]) {
      const { m, a, b } = await brPair(9, count);
      b.hp = 20;
      const bb = m.brBots[b.id]!;
      let fled = 0, fought = 0;
      for (let i = 0; i < 60 * 6 && !b.dead && !a.dead; i++) {
        m.step(null);
        if (bb.goal === 'flee') fled++;
        if (bb.goal === 'fight') fought++;
      }
      if (count === 6) expect(fled).toBeGreaterThan(60);
      else { expect(fled).toBe(0); expect(fought).toBeGreaterThan(0); }
      m.dispose();
    }
  }, 60_000);

  it('duelo contra arqueiro: sangrando, não para para enfaixar sob as flechas; corre e encurta a distância', async () => {
    for (const seed of [1, 2, 3]) {
      const sim = await Sim.create({ seed, mode: 'sandbox', world: flatWorld() });
      const a = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'archer', 'A');
      const v = sim.addKnight({ x: 0, y: 0, z: 13 }, Math.PI, 'mail', 'V');
      v.eq.bandages = 3;
      const ba = new DuelBot(a, 'cavaleiro', seed), bv = new DuelBot(v, 'cavaleiro', seed + 9);
      const ia = neutralInput(0), iv = neutralInput(Math.PI);
      let closeAt = -1, bandageUnderFire = 0;
      for (let i = 0; i < 60 * 8 && closeAt < 0 && !v.dead && !a.dead; i++) {
        v.bleed = Math.max(v.bleed, 2);
        ba.think(v, ia); bv.think(a, iv); sim.step([ia, iv]);
        for (const e of sim.events) if (e.type === 'bandage' && e.knight === v.id && (e.phase === 'start' || e.phase === 'cut') && a.eq.weapon?.type === 'bow') bandageUnderFire++;
        if (a.distanceTo(v) < 3) closeAt = i / 60;
      }
      expect(bandageUnderFire).toBe(0);
      if (!v.dead) { expect(closeAt).toBeGreaterThan(0); expect(closeAt).toBeLessThan(7); }
      sim.dispose();
    }
  }, 60_000);
});

describe('bot de lança', () => {
  it('troca os botões: estocada no clique, varrida no R', async () => {
    const { DuelBot } = await import('../src/sim/ai/duelist.ts');
    const { Sim } = await import('../src/sim/sim.ts');
    const { BTN } = await import('../src/sim/input.ts');
    const { flatWorld } = await import('../src/sim/world/arenas.ts');
    const sim = await Sim.create({ seed: 1, mode: 'sandbox', world: flatWorld() });
    const a = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'spearman', 'A');
    const b = sim.addKnight({ x: 3, y: 0, z: 0 }, 0, 'duelist', 'B');
    const sb = new DuelBot(a, 'campeao', 1) as unknown as { spearBtn(b: number): number };
    const db = new DuelBot(b, 'campeao', 1) as unknown as { spearBtn(b: number): number };
    expect(sb.spearBtn(BTN.THRUST)).toBe(BTN.ATTACK);
    expect(sb.spearBtn(BTN.ATTACK)).toBe(BTN.THRUST);
    expect(sb.spearBtn(BTN.KICK)).toBe(BTN.KICK);
    expect(db.spearBtn(BTN.THRUST)).toBe(BTN.THRUST);
    sim.dispose();
  });
});

describe('IA do BR a cavalo', () => {
  it('bot que vai longe monta no cavalo livre ao lado, cavalga até o alvo e golpeia da sela', async () => {
    const { m, sim, a, b } = await brPair(110, 2);
    const t = sim.world.terrain!;
    a.eq.swords[0] = makeWeapon('longsword'); a.eq.active = 0; a.onWeaponChanged();
    const hx = a.pos.x + 3, hz = a.pos.z + 1;
    const h = sim.addHorse({ x: hx, y: heightAt(t, hx, hz) + 0.05, z: hz }, 0);
    let mountedAt = -1, mountedHit = -1;
    for (let i = 0; i < 60 * 90 && mountedHit < 0 && !a.dead; i++) {
      m.step(null);
      m.pending.length = 0;
      if (mountedAt < 0 && a.mount === h.id) mountedAt = i / 60;
      for (const e of sim.events) if (e.type === 'hit' && e.attacker === a.id && a.mount >= 0) mountedHit = i / 60;
    }
    expect(mountedAt).toBeGreaterThanOrEqual(0);
    expect(mountedAt).toBeLessThan(20);
    expect(mountedHit).toBeGreaterThan(mountedAt);
    m.dispose();
  }, 120_000);
});
