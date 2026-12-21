// Elixir de ervas (H): bebe em ELIXIR.drinkSec, enche o fôlego, dá vigor (fôlego volta mais rápido) e um pouco de vida
// aos poucos. Golpe, chute ou rolar interrompem sem gastar o frasco. No BR: sai nos baús, vai para o corpo de quem
// morre, entra e sai do inventário como a bandagem; os bots bebem longe de todos.
import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim.ts';
import { Match } from '../src/game/match.ts';
import { BTN, neutralInput, type InputFrame } from '../src/sim/input.ts';
import { flatWorld } from '../src/sim/world/arenas.ts';
import { ELIXIR, LOOT } from '../src/sim/data.ts';
import { L_AUTO, L_CONT, L_ELIXIR, L_GROUND, OP_MOVE, OP_OPEN, R_ELIXIRS_FULL, packInv, unpackInv } from '../src/sim/br/inv.ts';
import { autoDest, lootValue, planTake, rollLoot } from '../src/sim/br/loot.ts';
import { Rng } from '../src/sim/rng.ts';
import { decodeInput, encodeInput, NET_VERSION, simHash } from '../src/net/proto.ts';
import { heightAt } from '../src/sim/world/terrain.ts';
import { VALLEY } from '../src/sim/world/valley.ts';
import type { SimEvent } from '../src/sim/events.ts';

async function pair(dist = 30) {
  const sim = await Sim.create({ seed: 4, mode: 'sandbox', world: flatWorld() });
  const a = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'gambeson', 'A');
  const b = sim.addKnight({ x: 0, y: 0, z: dist }, Math.PI, 'gambeson', 'B');
  const ia = neutralInput(0), ib = neutralInput(Math.PI);
  const drinks: Extract<SimEvent, { type: 'drink' }>[] = [];
  const step = (n = 1) => { for (let i = 0; i < n; i++) { sim.step([ia, ib]); for (const e of sim.events) if (e.type === 'drink') drinks.push(e); ia.buttons = 0; ib.buttons = 0; } };
  step(20);
  return { sim, a, b, ia, ib, step, drinks };
}
const sec = (s: number) => Math.round(s * 60);

describe('elixir: beber', () => {
  it('H bebe em drinkSec: fôlego cheio, vigor, vida volta aos poucos; gasta um frasco', async () => {
    const { sim, a, ia, step, drinks } = await pair();
    a.eq.elixirs = 2; a.stamina = 10; a.hp = 70;
    ia.buttons = BTN.DRINK; step();
    expect(a.combat.act).toBe('drink');
    expect(drinks.map((e) => e.phase)).toEqual(['start']);
    step(sec(ELIXIR.drinkSec) - 5);
    expect(a.combat.act).toBe('drink');
    expect(a.eq.elixirs).toBe(2);
    step(10);
    expect(a.combat.act).toBe('none');
    expect(drinks.map((e) => e.phase)).toEqual(['start', 'done']);
    expect(a.eq.elixirs).toBe(1);
    expect(a.stamina).toBeGreaterThanOrEqual(ELIXIR.stamina - 1);
    expect(a.vigor).toBeGreaterThan(ELIXIR.vigorSec - 0.5);
    const hp0 = a.hp;
    expect(hp0).toBeLessThan(72);
    step(sec(ELIXIR.healSec) + 10);
    expect(a.hp).toBeCloseTo(70 + ELIXIR.heal, 0);
    expect(a.healLeft).toBe(0);
    // o vigor acaba
    step(sec(ELIXIR.vigorSec));
    expect(a.vigor).toBe(0);
    sim.dispose();
  }, 30_000);

  it('vigor: o fôlego volta regenMul vezes mais rápido', async () => {
    const regen = async (vigor: number) => {
      const { sim, a, step } = await pair();
      a.vigor = vigor; a.stamina = 10; a.staminaDelay = 0;
      step(30);
      const s = a.stamina;
      sim.dispose();
      return s - 10;
    };
    const plain = await regen(0), boosted = await regen(10);
    expect(boosted / plain).toBeCloseTo(ELIXIR.regenMul, 1);
  }, 30_000);

  it('recusa: com o vigor ativo, com fôlego e vida cheios, sem frasco (nada gasto)', async () => {
    const { sim, a, ia, step, drinks } = await pair();
    a.eq.elixirs = 1;
    ia.buttons = BTN.DRINK; step(); step(2); // cheio
    expect(a.combat.act).toBe('none');
    a.stamina = 30; a.vigor = 5;
    ia.buttons = BTN.DRINK; step(); step(2); // revigorado
    expect(a.combat.act).toBe('none');
    a.vigor = 0; a.eq.elixirs = 0;
    ia.buttons = BTN.DRINK; step(); step(2); // sem frasco: nada
    expect(a.combat.act).toBe('none');
    expect(drinks.map((e) => e.phase)).toEqual(['full', 'vigor']);
    sim.dispose();
  }, 30_000);

  it('golpe que fere interrompe; chute e rolar também; o frasco não se gasta', async () => {
    // golpe: B colado corta A no meio do gole
    {
      const { sim, a, b, ia, ib, step, drinks } = await pair(1.5);
      a.eq.elixirs = 1; a.stamina = 20; b.stamina = 100;
      ia.buttons = BTN.DRINK; ib.buttons = BTN.ATTACK; ib.pitch = 0.2; step();
      expect(a.combat.act).toBe('drink');
      let hit = false;
      for (let i = 0; i < sec(ELIXIR.drinkSec) && a.combat.act === 'drink'; i++) {
        ib.buttons = i < 3 ? BTN.ATTACK : 0; ib.pitch = 0.2;
        sim.step([ia, ib]);
        for (const e of sim.events) { if (e.type === 'drink') drinks.push(e); if (e.type === 'hit' && e.victim === a.id && e.damage > 2) hit = true; }
      }
      expect(hit).toBe(true);
      expect(a.combat.act).not.toBe('drink');
      expect(drinks.map((e) => e.phase)).toEqual(['start', 'cut']);
      expect(a.eq.elixirs).toBe(1);
      expect(a.vigor).toBe(0);
      sim.dispose();
    }
    for (const btn of [BTN.KICK, BTN.ROLL]) {
      const { sim, a, ia, step, drinks } = await pair();
      a.eq.elixirs = 1; a.stamina = 40;
      ia.buttons = BTN.DRINK; step(); step(10);
      expect(a.combat.act).toBe('drink');
      ia.buttons = btn; step(); step();
      expect(a.combat.act).not.toBe('drink');
      step(sec(ELIXIR.drinkSec));
      expect(a.eq.elixirs).toBe(1);
      expect(drinks.map((e) => e.phase)).toContain('cut');
      expect(drinks.map((e) => e.phase)).not.toContain('done');
      sim.dispose();
    }
  }, 60_000);
});

describe('elixir: painel de teclas', () => {
  it('H só aparece com frasco ou vigor; acende cansado e longe; bebendo, Q e Espaço interrompem', async () => {
    const { keyRows } = await import('../src/ui/keyhints.ts');
    const { sim, a, b } = await pair();
    const ctx = { me: a, foe: b, threat: null, loot: null, guardDir: false, locked: false };
    const row = () => keyRows(ctx).find((r) => r.k === 'H');
    expect(row()).toBeUndefined();
    a.eq.elixirs = 2;
    expect(row()).toMatchObject({ off: true });
    a.stamina = 20;
    expect(row()).toMatchObject({ off: false, hot: true });
    a.vigor = 7.2;
    expect(row()?.t).toContain('revigorado (8 s)');
    a.combat.act = 'drink';
    expect(keyRows(ctx).map((r) => r.k)).toEqual(['Q', 'Espaço']);
    a.combat.act = 'none';
    sim.dispose();
  }, 30_000);
});

const brCfg = (seed: number, extra: object = {}) => ({ mode: 'br' as const, seed, loadout: 'gambeson', foe: 'gambeson', difficulty: 'cavaleiro' as const, ai: 'idle' as const, ...extra });

describe('elixir: saque e inventário', () => {
  it('sai nos baús num sorteio à parte, na chance de cada recipiente; ninguém começa com ele', async () => {
    const rng = new Rng(3), N = 20000;
    for (const [kind, def] of Object.entries(LOOT.kinds)) {
      let x = 0;
      for (let i = 0; i < N; i++) for (const it of rollLoot(kind, rng)) if (it.kind === 'elixir') x++;
      expect(x / N, kind).toBeCloseTo(def.elixir ?? 0, 1);
      // um pouco menos comum que a bandagem (média de bandagens por recipiente)
      const tot = def.items.reduce((s, [, w]) => s + w, 0), band = def.items.find(([s]) => s === 'bandage')?.[1] ?? 0;
      const bandAvg = (def.rolls[0] + def.rolls[1]) / 2 * band / tot;
      if (def.elixir) expect(def.elixir, kind).toBeLessThanOrEqual(bandAvg + 0.06);
    }
    const m = await Match.create(brCfg(5, { count: 4 }));
    const n = m.sim.br!.containers.reduce((s, c) => s + c.items.filter((it) => it.kind === 'elixir').length, 0);
    expect(n).toBeGreaterThan(3);
    for (const k of m.sim.knights) expect(k.eq.elixirs).toBe(0);
    // uids da partida em todos (o servidor e os clientes precisam dos mesmos)
    for (const c of m.sim.br!.containers) for (const it of c.items) if (it.kind === 'elixir') expect(it.uid).toBeGreaterThan(0);
    m.dispose();
  }, 60_000);

  it('pegar (automático), máximo, largar no chão e pegar de volta; o corpo guarda os elixires', async () => {
    const m = await Match.create(brCfg(5, { count: 2 }));
    const sim = m.sim, br = sim.br!, p = m.player!, o = sim.knights[1];
    const c = br.containers.find((x) => x.kind === 'chest')!;
    o.teleport(c.reach.x + 60, c.pos.y + 5, c.reach.z);
    p.teleport(c.reach.x, c.pos.y + 0.5, c.reach.z);
    let seq = 0;
    const f = neutralInput();
    const fails: number[] = [];
    const step = (n = 1) => { for (let i = 0; i < n; i++) { m.step(f); for (const e of sim.events) if (e.type === 'invFail' && e.knight === p.id) fails.push(e.reason); f.inv = 0; f.invItem = 0; f.buttons = 0; } };
    const act = (op: number, src = 0, dst = 0, uid = 0) => { f.inv = packInv(op, src, dst, seq++); f.invItem = uid; step(); };
    step(30);
    const items = [0, 1, 2, 3].map(() => ({ kind: 'elixir' as const, uid: br.newUid() }));
    c.items = [...items];
    act(OP_OPEN);
    expect(br.panel(p)?.container).toBe(c.id);
    for (let i = 0; i < 3; i++) act(OP_MOVE, L_CONT, L_AUTO, items[i].uid);
    expect(p.eq.elixirs).toBe(LOOT.maxElixirs);
    expect(autoDest(p, items[3], L_CONT)).toBe(-R_ELIXIRS_FULL);
    act(OP_MOVE, L_CONT, L_AUTO, items[3].uid);
    expect(fails).toContain(R_ELIXIRS_FULL);
    expect(c.items).toEqual([items[3]]);
    // larga um no chão: vira item visível com uid novo; pega de volta
    act(OP_MOVE, L_ELIXIR, L_GROUND, 0);
    expect(p.eq.elixirs).toBe(LOOT.maxElixirs - 1);
    const g = br.ground.find((x) => x.item.kind === 'elixir');
    expect(g).toBeTruthy();
    act(OP_MOVE, L_GROUND, L_AUTO, g!.uid);
    expect(p.eq.elixirs).toBe(LOOT.maxElixirs);
    expect(br.ground.some((x) => x.item.kind === 'elixir')).toBe(false);
    // o outro morre com 2 elixires: vão para o recipiente do corpo
    o.eq.elixirs = 2;
    o.hp = -1;
    step(3);
    expect(o.dead).toBe(true);
    const corpse = br.containers.find((x) => x.knight === o.id)!;
    expect(corpse.items.filter((it) => it.kind === 'elixir').length).toBe(2);
    expect(o.eq.elixirs).toBe(0);
    m.dispose();
  }, 60_000);

  it('a IA leva elixires até o máximo e dá valor a eles', async () => {
    const m = await Match.create(brCfg(5, { count: 2 }));
    const k = m.sim.knights[1];
    const items = [0, 1, 2, 3].map(() => ({ kind: 'elixir' as const, uid: 0 }));
    expect(planTake(k, items).elixirs).toBe(LOOT.maxElixirs);
    expect(lootValue(k, items)).toBeGreaterThan(0);
    k.eq.elixirs = LOOT.maxElixirs;
    expect(planTake(k, items).elixirs).toBe(0);
    expect(lootValue(k, items)).toBe(0);
    m.dispose();
  }, 60_000);
});

describe('elixir: bots, rede e determinismo', () => {
  it('bot do BR ferido e sem fôlego, longe de todos, bebe o elixir', async () => {
    const m = await Match.create({ ...brCfg(5, { count: 6 }), allBots: true });
    const sim = m.sim, t = sim.world.terrain!;
    const [a, b] = sim.knights;
    const C = VALLEY.castle, z0 = C.z - 42;
    a.teleport(C.x, heightAt(t, C.x, z0) + 0.1, z0);
    b.teleport(C.x, heightAt(t, C.x, z0 + 120) + 0.1, z0 + 120);
    for (let i = 0; i < 30; i++) m.step(null);
    a.eq.elixirs = 1; a.hp = 50; a.stamina = 15;
    let drank = false;
    for (let i = 0; i < 60 * 5 && !drank; i++) {
      m.step(null);
      for (const e of sim.events) if (e.type === 'drink' && e.knight === a.id && e.phase === 'done') drank = true;
    }
    expect(drank).toBe(true);
    expect(a.eq.elixirs).toBe(0);
    expect(a.vigor).toBeGreaterThan(0);
    m.dispose();
  }, 60_000);

  it('rede: o botão H e a ação de inventário do elixir passam pelo fio', () => {
    expect(NET_VERSION).toBeGreaterThanOrEqual(6);
    const f: InputFrame = { ...neutralInput(1.2), buttons: BTN.DRINK | BTN.SPRINT, inv: packInv(OP_MOVE, L_ELIXIR, L_GROUND, 2), invItem: 0 };
    const back = decodeInput(JSON.parse(JSON.stringify(encodeInput(f))));
    expect(back.buttons & BTN.DRINK).toBe(BTN.DRINK);
    expect(back.buttons).toBe(f.buttons);
    const a = unpackInv(back.inv);
    expect([a.op, a.src, a.dst, a.seq]).toEqual([OP_MOVE, L_ELIXIR, L_GROUND, 2]);
  });

  it('determinismo: a mesma partida com elixires dá o mesmo hash', async () => {
    const run = async () => {
      const m = await Match.create({ ...brCfg(9, { count: 6 }), allBots: true });
      for (const k of m.sim.knights) { k.eq.elixirs = 2; k.stamina = 20; k.hp = 60; }
      let n = 0;
      for (let i = 0; i < 60 * 6; i++) { m.step(null); for (const e of m.sim.events) if (e.type === 'drink' && e.phase === 'done') n++; }
      const h = simHash(m.sim);
      m.dispose();
      return { h, n };
    };
    const r1 = await run(), r2 = await run();
    expect(r1.n).toBeGreaterThan(0);
    expect(r1).toEqual(r2);
  }, 120_000);
});

