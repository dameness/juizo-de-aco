// F6: battle royale. Partida headless de 16 bots termina com 1 vencedor em < 15 min de jogo; saque veste a armadura;
// o fogo mata quem fica fora; o LOD de física limita os ragdolls e congela cadáveres.
import { describe, expect, it } from 'vitest';
import { Match } from '../src/game/match.ts';
import { BTN, neutralInput } from '../src/sim/input.ts';
import { PIECES } from '../src/sim/data.ts';
import { makeArmor, makeWeapon } from '../src/sim/knight/equipment.ts';
import { planTake } from '../src/sim/br/loot.ts';
import { L_AUTO, L_CONT, OP_CLOSE, OP_MOVE, packInv } from '../src/sim/br/inv.ts';
import type { Match as M } from '../src/game/match.ts';

/** Saqueia o painel aberto como um bot: arrasta, uma por vez, o que melhora o equipamento; depois fecha. */
function takeAll(m: M) {
  const br = m.sim.br!, p = m.player!, f = neutralInput(p.yaw);
  const c = br.containers[br.panel(p)!.container];
  let seq = 0;
  for (let n = 0; n < 12; n++) {
    const it = planTake(p, br.contents(c)).items[0];
    if (!it) break;
    f.inv = packInv(OP_MOVE, L_CONT, L_AUTO, seq++); f.invItem = it.uid; m.step(f);
    f.inv = 0; m.step(f);
  }
  f.inv = packInv(OP_CLOSE, 0, 0, seq++); m.step(f);
}
import { ZONE_TOTAL } from '../src/sim/br/zone.ts';
import { B } from '../src/sim/skeleton.ts';

const brCfg = (seed: number, extra: object = {}) => ({ mode: 'br' as const, seed, loadout: 'gambeson', foe: 'gambeson', difficulty: 'cavaleiro' as const, ai: 'idle' as const, ...extra });

describe('battle royale', () => {
  it('16 bots: termina com 1 vencedor em menos de 15 min de jogo, sem NaN', async () => {
    const m = await Match.create(brCfg(3, { allBots: true }));
    const sim = m.sim, br = sim.br!;
    expect(sim.knights.length).toBe(16);
    let maxRag = 0, loots = 0, picks = 0, nan = false;
    while (!br.over && sim.time < 15 * 60) {
      m.step(null);
      for (const e of sim.events) { if (e.type === 'loot') loots++; else if (e.type === 'pickup') picks++; }
      if (sim.tick % 60 === 0) {
        maxRag = Math.max(maxRag, sim.lod!.active);
        if (sim.knights.some((k) => !Number.isFinite(k.pos.x) || !Number.isFinite(k.body.pos[0].y))) nan = true;
      }
    }
    expect(nan).toBe(false);
    expect(br.over).toBe(true);
    expect(sim.time).toBeLessThan(15 * 60);
    expect(br.winner).toBeGreaterThanOrEqual(0);
    expect(sim.knights.filter((k) => !k.dead).length).toBe(1);
    // colocações 1..16 sem repetir, abates somam as mortes por mão de alguém
    const places = br.placements.map((p) => p!.place).sort((a, b) => a - b);
    expect(places).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));
    expect(br.kills.reduce((a, b) => a + b, 0)).toBeGreaterThan(5);
    expect(loots).toBeGreaterThan(10);
    // saque pelo painel (ações de inventário dos bots): pegaram coisa de verdade
    expect(picks).toBeGreaterThan(20);
    // ragdolls completos limitados (4 + obrigatórios); os cadáveres congelam
    expect(maxRag).toBeLessThanOrEqual(12);
    expect(sim.knights.filter((k) => k.dead && k.frozen).length).toBeGreaterThan(8);
    console.log(`BR: vencedor ${sim.knights[br.winner].name} em ${sim.time.toFixed(0)} s, ${loots} saques (${picks} itens), ragdolls no máx. ${maxRag}`);
    m.dispose();
  }, 240_000);

  it('saquear um baú veste a armadura melhor e larga a velha no baú', async () => {
    const m = await Match.create(brCfg(5, { count: 2 }));
    const sim = m.sim, br = sim.br!, p = m.player!;
    const c = br.containers.find((x) => x.kind === 'chest')!;
    c.items = [makeArmor('cuirass'), { kind: 'bandage', uid: 0 }];
    p.eq.armor.chest = makeArmor('hauberk');
    p.refreshWeight();
    p.teleport(c.reach.x, c.pos.y + 0.5, c.reach.z);
    // o outro cavaleiro fica longe
    sim.knights[1].teleport(c.reach.x + 60, c.pos.y + 5, c.reach.z);
    for (let i = 0; i < 30; i++) m.step(neutralInput());
    const w0 = p.weight;
    const f = neutralInput(); f.buttons = BTN.INTERACT;
    m.step(f);
    // abre na hora, e a mão esquerda vai ao baú (gesto)
    expect(br.panel(p)?.container).toBe(c.id);
    expect(p.combat.act).toBe('loot');
    takeAll(m);
    expect(p.eq.armor.chest?.piece).toBe('cuirass');
    expect(p.eq.bandages).toBe(2);
    expect(p.weight).toBeGreaterThan(w0);
    expect(c.items.some((it) => it.kind === 'armor' && PIECES[it.piece].slot === 'chest' && it.piece === 'hauberk')).toBe(true);
    expect(br.panel(p)).toBeNull();
    m.dispose();
  }, 60_000);

  it('o fogo mata quem fica fora do anel', async () => {
    const m = await Match.create(brCfg(7, { count: 2, zoneScale: 0.05 }));
    const sim = m.sim, br = sim.br!, p = m.player!;
    expect(ZONE_TOTAL).toBeLessThan(12 * 60); // calendário de 8–12 min (tests/ritmo-br.test.ts)
    // fica parado na borda do vale até o anel passar
    let burned = false;
    for (let i = 0; i < 60 * 60 && !p.dead; i++) { m.step(neutralInput()); if (p.burning > 0) burned = true; }
    expect(burned).toBe(true);
    expect(p.dead).toBe(true);
    expect(br.placements[p.id]?.cause).toBe('fire');
    m.dispose();
  }, 60_000);
  it('saque de armas: o arco com flechas fica no cinto, arco melhor troca o velho, besta não entra com arco', async () => {
    const m = await Match.create(brCfg(5, { count: 2 }));
    const sim = m.sim, br = sim.br!, p = m.player!;
    sim.knights[1].teleport(p.pos.x + 80, p.pos.y + 5, p.pos.z);
    const [a, b] = br.containers.filter((x) => x.kind === 'chest');
    const loot = (c: typeof a) => {
      p.teleport(c.reach.x, c.pos.y + 0.5, c.reach.z);
      for (let i = 0; i < 20; i++) m.step(neutralInput());
      const f = neutralInput(); f.buttons = BTN.INTERACT;
      m.step(f);
      takeAll(m);
      for (let i = 0; i < 30; i++) m.step(neutralInput());
    };
    // arco enferrujado (vale menos) e montante bastarda; achou uma espada longa: sai a bastarda, não o arco
    p.eq.swords[0] = makeWeapon('bow', 'rusty'); p.eq.swords[1] = makeWeapon('bastard');
    p.eq.arrows = 12;
    p.onWeaponChanged();
    a.items = [makeWeapon('longsword')];
    loot(a);
    expect(p.eq.swords.map((w) => w?.type).sort()).toEqual(['bow', 'longsword']);
    expect(a.items.some((it) => it.kind === 'weapon' && it.type === 'bastard')).toBe(true);
    // arco fino no baú: troca o enferrujado (as flechas continuam); a besta ao lado fica
    b.items = [makeWeapon('bow', 'fine'), makeWeapon('crossbow', 'fine')];
    loot(b);
    const bow = p.eq.swords.find((w) => w?.type === 'bow');
    expect(bow?.quality).toBe('fine');
    expect(p.eq.swords.some((w) => w?.type === 'longsword')).toBe(true);
    expect(p.eq.arrows).toBe(12);
    expect(b.items.map((it) => it.kind === 'weapon' && `${it.type}:${it.quality}`).sort()).toEqual(['bow:rusty', 'crossbow:fine']);
    m.dispose();
  }, 60_000);

  it('dois morrem no mesmo passo: colocações 1 e 2, vence quem tinha mais vida', async () => {
    const m = await Match.create(brCfg(9, { count: 2, allBots: true }));
    const sim = m.sim, br = sim.br!;
    for (let i = 0; i < 5; i++) m.step(null);
    // o anel fecha de vez: os dois queimam no mesmo passo
    br.zone.cur.r = 0;
    sim.knights[0].hp = 0.005; sim.knights[1].hp = 0.01;
    m.step(null);
    expect(sim.knights.every((k) => k.dead)).toBe(true);
    expect(br.over).toBe(true);
    expect(br.winner).toBe(1);
    expect(br.placements.map((pl) => pl!.place)).toEqual([2, 1]);
    m.dispose();
  }, 60_000);

  it('acabou a partida: o fogo não mata o vencedor', async () => {
    const m = await Match.create(brCfg(9, { count: 2, allBots: true }));
    const sim = m.sim, br = sim.br!;
    for (let i = 0; i < 5; i++) m.step(null);
    // o anel fechou de vez (fogo no máximo em todo lugar)
    br.zone.phase = 'closed'; br.zone.cur.r = 0;
    sim.knights[0].hp = 0.005; sim.knights[1].hp = 30;
    m.step(null);
    expect(br.over).toBe(true);
    expect(br.winner).toBe(1);
    for (let i = 0; i < 60 * 5; i++) m.step(null);
    expect(sim.knights[1].dead).toBe(false);
    expect(br.placements[1]?.place).toBe(1);
    m.dispose();
  }, 60_000);

  it('não saqueia através da parede: fora da casa, ao lado da porta, a arca não aparece; da frente dela, sim', async () => {
    const m = await Match.create(brCfg(1, { count: 2 }));
    const sim = m.sim, br = sim.br!, p = m.player!;
    sim.knights[1].teleport(5000, 50, 5000);
    const houses = br.containers.filter((c) => c.kind === 'house');
    expect(houses.length).toBeGreaterThan(3);
    const settle = () => { for (let i = 0; i < 20; i++) m.step(neutralInput()); };
    const press = neutralInput(); press.buttons = BTN.INTERACT;
    for (const c of houses) {
      // do lado de fora da parede da frente, a 1,25 m da porta: a arca fica a menos de 1,9 m, mas atrás da parede
      const nx = c.reach.x - c.pos.x, nz = c.reach.z - c.pos.z, L = Math.hypot(nx, nz);
      const ux = nx / L, uz = nz / L;
      for (const s of [1, -1]) {
        p.teleport(c.pos.x + ux * 1.35 - uz * 1.25 * s, c.pos.y + 0.5, c.pos.z + uz * 1.35 + ux * 1.25 * s);
        settle();
        expect(Math.hypot(p.pos.x - c.pos.x, p.pos.z - c.pos.z)).toBeLessThan(1.9);
        expect(br.hint(p)).toBeNull();
        m.step(press);
        expect(p.combat.act).not.toBe('loot');
        expect(br.panel(p)).toBeNull();
      }
    }
    // de onde se alcança, todo recipiente aparece (bots e jogador continuam saqueando)
    for (const c of br.containers) {
      p.teleport(c.reach.x, c.pos.y + 0.5, c.reach.z);
      settle();
      expect(br.hint(p)?.id).toBe(c.id);
    }
    m.dispose();
  }, 120_000);

  it('dano sofrido conta a sangria e o fogo (quem sangra até a morte vê ~100, não só os golpes)', async () => {
    const m = await Match.create({ mode: 'duel' as const, seed: 4, loadout: 'gambeson', foe: 'gambeson', difficulty: 'cavaleiro' as const, ai: 'idle' as const });
    const sim = m.sim, p = m.player!;
    for (let i = 0; i < 10; i++) m.step(neutralInput());
    sim.knights[1].teleport(p.pos.x + 60, p.pos.y + 5, p.pos.z);
    // um golpe de 30 e o resto sangrando
    p.hp = 70; m.stats[p.id].taken = 30;
    p.bleed = 12;
    let t = 0;
    while (!p.dead && t++ < 60 * 30) m.step(neutralInput());
    expect(p.dead).toBe(true);
    const st = m.stats[p.id];
    expect(st.bled).toBeGreaterThan(65);
    expect(st.bled).toBeLessThanOrEqual(70.01);
    expect(st.taken).toBeGreaterThan(95);
    expect(st.taken).toBeLessThanOrEqual(100.01);
    m.dispose();
    // BR: o fogo também
    const b = await Match.create(brCfg(9, { count: 2, allBots: true }));
    for (let i = 0; i < 5; i++) b.step(null);
    b.sim.br!.zone.cur.r = 0;
    const k = b.sim.knights[0];
    t = 0;
    while (!k.dead && t++ < 60 * 60) b.step(null);
    expect(k.dead).toBe(true);
    expect(b.stats[k.id].burned).toBeGreaterThan(50);
    expect(b.stats[k.id].taken).toBeGreaterThanOrEqual(b.stats[k.id].burned);
    b.dispose();
  }, 120_000);
});
