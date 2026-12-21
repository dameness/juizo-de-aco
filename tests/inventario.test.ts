// Inventário estilo PUBG no battle royale: E abre o baú/corpo num painel (sem tempo de saque), cada arrasto é uma
// ação de inventário na entrada (a sim valida e aplica), o que se larga aparece no chão e dá para pegar de volta.
import { describe, expect, it } from 'vitest';
import { Match, type MatchCfg } from '../src/game/match.ts';
import { BrBot } from '../src/sim/ai/brbot.ts';
import { BTN, neutralInput, type InputFrame } from '../src/sim/input.ts';
import { makeArmor, makeWeapon, type Item } from '../src/sim/knight/equipment.ts';
import { ARMOR_LOC, BAG_SIZE, L_ARROWS, L_AUTO, L_BAG, L_BANDAGE, L_BOLTS, L_CONT, L_DAGGER, L_GROUND, L_SWORD0, OP_CLOSE, OP_MOVE, OP_OPEN, R_ARROWS_FULL,
  R_BAG_FULL, R_FAR, R_FIT, R_GONE, R_NO_BOW, R_NO_XBOW, packInv, unpackInv } from '../src/sim/br/inv.ts';
import { Sim } from '../src/sim/sim.ts';
import { v3 } from '../src/sim/math.ts';
import { LOOT } from '../src/sim/data.ts';
import { knightWeight, runSpeed } from '../src/sim/knight/knight.ts';
import { autoDest, lootValue, planTake } from '../src/sim/br/loot.ts';
import type { SimEvent } from '../src/sim/events.ts';
import { decodeInput, encodeInput, simHash, type WireInput } from '../src/net/proto.ts';
import type { Container } from '../src/sim/br/loot.ts';

const brCfg = (seed: number, extra: object = {}) => ({ mode: 'br' as const, seed, loadout: 'gambeson', foe: 'gambeson', difficulty: 'cavaleiro' as const, ai: 'idle' as const, ...extra });

async function atChest(seed = 5) {
  const m = await Match.create(brCfg(seed, { count: 2 }));
  const sim = m.sim, br = sim.br!, p = m.player!;
  const c = br.containers.find((x) => x.kind === 'chest')!;
  sim.knights[1].teleport(c.reach.x + 60, c.pos.y + 5, c.reach.z);
  p.teleport(c.reach.x, c.pos.y + 0.5, c.reach.z);
  let seq = 0;
  const f = neutralInput();
  const step = (n = 1) => { for (let i = 0; i < n; i++) { m.step(f); f.inv = 0; f.invItem = 0; f.buttons = 0; } };
  const act = (op: number, src = 0, dst = 0, uid = 0) => { f.inv = packInv(op, src, dst, seq++); f.invItem = uid; step(); };
  const press = (b: number) => { f.buttons = b; step(); step(); };
  step(30);
  return { m, sim, br, p, c, f, step, act, press };
}

const uids = (items: Item[]) => items.map((i) => i.uid);

describe('inventário do battle royale', () => {
  it('E abre o baú na hora (sem barra de saque); arrastar veste, a velha volta para o baú; E fecha', async () => {
    const { br, p, c, step, act, press, m } = await atChest();
    const cuirass = makeArmor('cuirass'), band = { kind: 'bandage' as const, uid: 991 };
    c.items = [cuirass, band];
    p.eq.armor.chest = makeArmor('hauberk');
    const hauberk = p.eq.armor.chest;
    p.refreshWeight();
    const w0 = p.weight;
    press(BTN.INTERACT);
    expect(br.panel(p)?.container).toBe(c.id);
    expect(c.opened).toBe(true);
    // painel aberto: nada de golpe nem guarda
    for (let i = 0; i < 10; i++) { m.step({ ...neutralInput(), buttons: BTN.ATTACK | BTN.GUARD }); }
    expect(['none', 'loot']).toContain(p.combat.act);
    expect(p.combat.guard).toBe(false);
    act(OP_MOVE, L_CONT, ARMOR_LOC.chest, cuirass.uid);
    expect(p.eq.armor.chest).toBe(cuirass);
    expect(c.items).toContain(hauberk);
    expect(p.weight).toBeGreaterThan(w0);
    const b0 = p.eq.bandages;
    act(OP_MOVE, L_CONT, L_AUTO, band.uid);
    expect(p.eq.bandages).toBe(b0 + 1);
    expect(c.items).not.toContain(band);
    // a mesma ação repetida (entrada igual de novo) não conta duas vezes
    step(5);
    press(BTN.INTERACT);
    expect(br.panel(p)).toBeNull();
    // o E que fechou não reabriu nem virou outra coisa
    step(10);
    expect(br.panel(p)).toBeNull();
    m.dispose();
  }, 60_000);

  it('largar no chão cria o item visível; pegar de volta; trocar arma do chão larga a sua no chão', async () => {
    const { sim, br, p, act, press, step, m } = await atChest(6);
    press(BTN.INTERACT);
    expect(br.panel(p)).not.toBeNull();
    // peça de armadura vai para o chão (lista do BR) e aparece nas proximidades
    const helm = makeArmor('bascinet');
    p.eq.armor.helmet = helm; p.onArmorChanged();
    act(OP_MOVE, ARMOR_LOC.helmet, L_GROUND, helm.uid);
    expect(p.eq.armor.helmet).toBeNull();
    expect(br.ground.map((g) => g.uid)).toContain(helm.uid);
    const g = br.ground.find((x) => x.uid === helm.uid)!;
    expect(Math.hypot(g.pos.x - p.pos.x, g.pos.z - p.pos.z)).toBeLessThan(1.4);
    expect(uids(br.nearGround(p).map((x) => x.item))).toContain(helm.uid);
    // pega de volta (automático: veste)
    act(OP_MOVE, L_GROUND, L_AUTO, helm.uid);
    expect(p.eq.armor.helmet).toBe(helm);
    expect(br.ground.length).toBe(0);
    // arma: vira objeto físico no chão; pegar uma do chão com as duas vagas cheias e bolsa cheia troca e larga a sua
    const a = makeWeapon('arming'), b = makeWeapon('bastard');
    p.eq.swords[0] = a; p.eq.swords[1] = b; p.eq.active = 1; p.onWeaponChanged();
    for (let i = 0; i < BAG_SIZE; i++) p.eq.bag[i] = makeArmor('hood');
    const long = makeWeapon('longsword');
    sim.dropItem(long, { x: p.pos.x + 0.3, y: p.pos.y + 0.3, z: p.pos.z + 0.3 }, { x: 0, y: 0, z: 0, w: 1 }, { x: 0, y: 0, z: 0 });
    step(40);
    expect(uids(br.nearGround(p).map((x) => x.item))).toContain(long.uid);
    act(OP_MOVE, L_GROUND, L_AUTO, long.uid);
    expect(p.eq.swords).toContain(long);
    expect(p.eq.swords).not.toContain(a); // a pior das duas saiu
    expect(sim.props.some((q) => q.item === a)).toBe(true);
    expect(sim.props.some((q) => q.item === long)).toBe(false);
    m.dispose();
  }, 60_000);

  it('bolsa: guardar, bolsa cheia recusa, equipar da bolsa troca com a vestida', async () => {
    const { br, p, act, press, m } = await atChest(7);
    press(BTN.INTERACT);
    const spare = makeWeapon('longsword');
    p.eq.bag[0] = spare;
    const cur = p.eq.swords[0];
    // da bolsa para a vaga 0: a de antes vai para a bolsa
    act(OP_MOVE, L_BAG, L_SWORD0, spare.uid);
    expect(p.eq.swords[0]).toBe(spare);
    if (cur) expect(p.eq.bag[0]).toBe(cur);
    // a espada nova vai para a mão
    expect(p.eq.weapon).toBe(spare);
    // bolsa cheia: tirar do corpo para a bolsa é recusado
    for (let i = 0; i < BAG_SIZE; i++) p.eq.bag[i] = makeArmor('hood');
    act(OP_MOVE, L_SWORD0, L_AUTO, spare.uid);
    expect(p.eq.swords[0]).toBe(spare);
    // vaga errada: peitoral no elmo
    const cu = makeArmor('cuirass');
    p.eq.bag[2] = cu;
    act(OP_MOVE, L_BAG + 2, ARMOR_LOC.helmet, cu.uid);
    expect(p.eq.armor.helmet?.piece).not.toBe('cuirass');
    expect(p.eq.bag[2]).toBe(cu);
    void br;
    m.dispose();
  }, 60_000);

  it('longe ou atrás da parede não pega; o painel fecha ao se afastar e ao apanhar', async () => {
    const { br, p, c, act, press, step, m, sim } = await atChest(8);
    const far = makeArmor('armet');
    c.items = [far];
    press(BTN.INTERACT);
    expect(br.panel(p)).not.toBeNull();
    // item do chão longe (5 m): recusado
    const ghost = makeArmor('gothic');
    br.ground.push({ uid: ghost.uid, item: ghost, pos: { x: p.pos.x + 5, y: p.pos.y, z: p.pos.z }, yaw: 0, born: 0 });
    act(OP_MOVE, L_GROUND, L_AUTO, ghost.uid);
    expect(p.eq.armor.chest?.piece).not.toBe('gothic');
    // apanhou: fecha
    p.hurtT = sim.time + 0.001;
    step(2);
    expect(br.panel(p)).toBeNull();
    // ação com o painel fechado é recusada
    act(OP_MOVE, L_CONT, L_AUTO, far.uid);
    expect(c.items).toContain(far);
    // reabre (I) e se afasta: fecha
    act(OP_OPEN);
    expect(br.panel(p)?.container).toBe(c.id);
    p.teleport(p.pos.x + 6, p.pos.y + 0.3, p.pos.z);
    step(3);
    expect(br.panel(p)).toBeNull();
    // OP_CLOSE fecha o que só tem as proximidades
    act(OP_OPEN);
    expect(br.panel(p)?.container).toBe(-1);
    act(OP_CLOSE);
    expect(br.panel(p)).toBeNull();
    m.dispose();
  }, 60_000);

  it('o morto vira baú com tudo o que levava; a armadura sai do corpo dele ao tirar', async () => {
    const m = await Match.create(brCfg(11, { count: 2 }));
    const sim = m.sim, br = sim.br!, p = m.player!, v = sim.knights[1];
    for (let i = 0; i < 5; i++) m.step(neutralInput());
    v.teleport(p.pos.x + 1.2, p.pos.y + 0.3, p.pos.z);
    v.eq.armor.chest = makeArmor('brigandine'); v.eq.armor.helmet = makeArmor('kettle');
    const spare = makeWeapon('mace'); v.eq.bag[0] = spare;
    v.eq.bandages = 2; v.eq.arrows = 9;
    v.onArmorChanged();
    for (let i = 0; i < 20; i++) m.step(neutralInput());
    v.hp = 0; v.killer = p.id; // morre sangrando dentro do passo (o evento da morte é do passo)
    for (let i = 0; i < 90; i++) m.step(neutralInput());
    const c = br.containers.find((x) => x.knight === v.id) as Container;
    expect(c).toBeDefined();
    const items = br.contents(c);
    const kinds = items.map((i) => (i.kind === 'armor' ? i.piece : i.kind === 'weapon' ? i.type : i.kind)).sort();
    expect(kinds).toEqual(expect.arrayContaining(['arrows', 'bandage', 'bandage', 'brigandine', 'kettle', 'mace']));
    p.teleport(c.pos.x + 0.9, p.pos.y, c.pos.z);
    const f = neutralInput();
    for (let i = 0; i < 20; i++) m.step(f);
    f.buttons = BTN.INTERACT; m.step(f); f.buttons = 0; m.step(f);
    expect(br.panel(p)?.container).toBe(c.id);
    const brig = v.eq.armor.chest!;
    const gv = v.gearVersion;
    f.inv = packInv(OP_MOVE, L_CONT, ARMOR_LOC.chest, 1); f.invItem = brig.uid; m.step(f);
    expect(p.eq.armor.chest).toBe(brig);
    expect(v.eq.armor.chest).toBeNull();
    expect(v.gearVersion).toBeGreaterThan(gv);
    f.inv = packInv(OP_MOVE, L_CONT, L_BAG + 3, 2); f.invItem = spare.uid; m.step(f);
    expect(p.eq.bag[3]).toBe(spare);
    expect(v.eq.bag[0]).toBeNull();
    // flechas sem arco: o automático também leva para a aljava
    const arrows = items.find((i) => i.kind === 'arrows')!;
    f.inv = packInv(OP_MOVE, L_CONT, L_AUTO, 3); f.invItem = arrows.uid; m.step(f);
    expect(p.eq.arrows).toBe(9);
    m.dispose();
  }, 60_000);

  it('bandagem pelo painel até o máximo; o resto fica no baú', async () => {
    const { p, c, act, press, m } = await atChest(12);
    const bs = Array.from({ length: 8 }, (_, i) => ({ kind: 'bandage' as const, uid: 5000 + i }));
    c.items = [...bs];
    press(BTN.INTERACT);
    for (const b of bs) act(OP_MOVE, L_CONT, L_BANDAGE, b.uid);
    expect(p.eq.bandages).toBe(5);
    expect(c.items.length).toBe(8 - (5 - 1));
    m.dispose();
  }, 60_000);

  it('determinismo: as mesmas ações duas vezes dão o mesmo estado; passam pelo fio exatas', async () => {
    const run = async () => {
      const r = await atChest(13);
      const extra = [makeArmor('cuirass'), makeWeapon('longsword', 'fine'), { kind: 'arrows' as const, uid: 0, n: 7 }];
      // uids da partida para os itens de teste (o contador global muda de uma execução para a outra)
      for (const it of extra) it.uid = r.br.newUid();
      r.c.items.push(...extra);
      r.press(BTN.INTERACT);
      const order = [...r.br.contents(r.c)];
      for (const it of order) r.act(OP_MOVE, L_CONT, L_AUTO, it.uid);
      const helm = r.p.eq.armor.chest;
      if (helm) r.act(OP_MOVE, ARMOR_LOC.chest, L_GROUND, helm.uid);
      r.act(OP_MOVE, L_SWORD0, L_GROUND, r.p.eq.swords[0]?.uid ?? 0);
      r.step(120);
      const h = [simHash(r.sim), r.sim.stateHash(), r.br.ground.length, r.sim.props.length];
      r.m.dispose();
      return h;
    };
    expect(await run()).toEqual(await run());
    // ida e volta pelo fio
    const f: InputFrame = { ...neutralInput(1), inv: packInv(OP_MOVE, L_CONT, L_BAG + 5, 3), invItem: (1 << 24) + 1234 };
    const w: WireInput = encodeInput(f);
    expect(decodeInput(w)).toEqual(f);
  }, 120_000);

  it('online: bots saqueiam pelo painel (ações na entrada); servidor e cliente batem passo a passo', async () => {
    const cfg: MatchCfg = { mode: 'br', seed: 21, loadout: 'duelist', foe: 'mail', ai: 'bot', difficulty: 'cavaleiro', count: 8, seats: [{ name: 'A', loadout: 'duelist', team: 0 }] };
    const srv = await Match.create({ ...cfg, me: -1 });
    const cli = await Match.create({ ...cfg, me: 0 });
    const k0 = srv.seatKnights[0]!;
    srv.brBots[k0.id] = new BrBot(k0, 'cavaleiro', 5);
    let bad = -1, moves = 0, picks = 0, opens = 0;
    for (let s = 0; s < 90 * 60 && bad < 0; s++) {
      const used: WireInput[] = [];
      srv.step(null, (mm) => { for (const f of mm.inputs) { const w = encodeInput(f); decodeInput(w, f); used.push(w); } });
      cli.stepNet(used.map((w) => decodeInput(w)));
      for (const w of used) if (w[7] && unpackInv(w[7]).op === OP_MOVE) moves++;
      for (const e of srv.pending) { if (e.type === 'pickup') picks++; if (e.type === 'loot') opens++; }
      srv.pending.length = 0; cli.pending.length = 0;
      if (s % 5 === 0 && simHash(cli.sim) !== simHash(srv.sim)) bad = s;
      if (moves >= 12 && picks >= 8 && s > 1200) break;
    }
    expect(bad).toBe(-1);
    expect(opens).toBeGreaterThan(3);
    expect(moves).toBeGreaterThanOrEqual(12);
    expect(picks).toBeGreaterThanOrEqual(8);
    srv.dispose(); cli.dispose();
  }, 300_000);
});

describe('E com cavalo perto do baú', () => {
  it('abre o baú que está na frente; virado para o cavalo, monta', async () => {
    for (const face of ['chest', 'horse'] as const) {
      const { sim, br, p, c, f, press, step, m } = await atChest(7);
      // cavalo ao lado, 1,6 m à esquerda de quem olha o baú
      const yawChest = Math.atan2(c.pos.x - p.pos.x, c.pos.z - p.pos.z);
      const hx = p.pos.x + Math.cos(yawChest) * 1.6, hz = p.pos.z - Math.sin(yawChest) * 1.6;
      const h = sim.addHorse({ x: hx, y: p.pos.y, z: hz }, yawChest);
      const yaw = face === 'chest' ? yawChest : Math.atan2(hx - p.pos.x, hz - p.pos.z);
      f.yaw = yaw;
      step(40);
      expect(sim.nearHorse(p)).toBe(h);
      expect(sim.interactChoice(p)).toBe(face === 'chest' ? 'loot' : 'horse');
      press(BTN.INTERACT);
      if (face === 'chest') { expect(br.panel(p)?.container).toBe(c.id); expect(p.mount).toBe(-1); }
      else { expect(p.mount).toBe(h.id); expect(br.panel(p)).toBeNull(); }
      m.dispose();
    }
  }, 60_000);
});

describe('inventário: peso da bolsa, munição sem arma, recusas', () => {
  it('o que vai na bolsa pesa (em parte): peso, corrida e fôlego; vestir da bolsa não pesa duas vezes', async () => {
    const { p, act, press, c, m } = await atChest(31);
    c.items = [];
    press(BTN.INTERACT);
    const w0 = p.weight;
    const spare = makeArmor('cuirass');
    p.eq.bag[0] = spare; // posto direto: refreshWeight ainda não viu
    p.refreshWeight();
    expect(p.bagMass).toBeCloseTo(10, 5);
    expect(p.weight).toBeCloseTo(w0 + 10 * LOOT.bagLoad / 25, 5);
    expect(runSpeed(p.weight)).toBeLessThan(runSpeed(w0));
    // pela ação: a peça da bolsa largada no chão deixa de pesar; pega de volta para a bolsa, pesa de novo
    act(OP_MOVE, L_BAG, L_GROUND, spare.uid);
    expect(p.eq.bag[0]).toBeNull();
    expect(p.weight).toBeCloseTo(w0, 5);
    act(OP_MOVE, L_GROUND, L_BAG + 2, spare.uid);
    expect(p.eq.bag[2]).toBe(spare);
    expect(p.weight).toBeCloseTo(w0 + 10 * LOOT.bagLoad / 25, 5);
    // vestida: conta inteira e sai da bolsa (pesa mais que na bolsa, mas uma vez só)
    const had = p.eq.armor.chest;
    act(OP_MOVE, L_BAG + 2, ARMOR_LOC.chest, spare.uid);
    expect(p.eq.armor.chest).toBe(spare);
    if (had) expect(p.eq.bag[2]).toBe(had);
    expect(p.weight).toBeCloseTo(knightWeight(p.eq.armorMass(), p.eq.bagMass()), 5);
    expect(p.eq.carriedMass()).toBeGreaterThanOrEqual(10);
    m.dispose();
  }, 60_000);

  it('com a bolsa pesada o cavaleiro corre menos e recupera o fôlego mais devagar', async () => {
    const sim = await Sim.create({ seed: 7, mode: 'sandbox' });
    const a = sim.addKnight(v3(-3, 0, 20), 0, 'gambeson', 'leve');
    const b = sim.addKnight(v3(3, 0, 20), 0, 'gambeson', 'carregado');
    for (let i = 0; i < 4; i++) b.eq.bag[i] = makeArmor(['cuirass', 'greaves', 'hauberk', 'vambraces'][i]);
    b.refreshWeight();
    expect(b.weight).toBeGreaterThan(a.weight + 0.8);
    const ins = [neutralInput(), neutralInput()];
    const z0 = [a.pos.z, b.pos.z];
    for (let i = 0; i < 150; i++) {
      for (const f of ins) { f.moveZ = 1; f.buttons = BTN.SPRINT; }
      a.stamina = b.stamina = 100;
      sim.step(ins);
    }
    const da = a.pos.z - z0[0], db = b.pos.z - z0[1];
    expect(db).toBeLessThan(da * 0.92);
    // fôlego: parados, os dois a 20
    for (const f of ins) { f.moveZ = 0; f.buttons = 0; }
    a.stamina = b.stamina = 20; a.staminaDelay = b.staminaDelay = 0;
    for (let i = 0; i < 60; i++) sim.step(ins);
    expect(b.stamina).toBeLessThan(a.stamina - 2);
    sim.dispose();
  }, 60_000);

  it('flechas sem arco: o automático e o E pegam mesmo assim (aviso "sem arco"); os bots não escolhem; com a besta na bolsa o automático pega os virotes', async () => {
    const { br, p, c, act, press, step, m, sim } = await atChest(32);
    const q = { kind: 'arrows' as const, uid: br.newUid(), n: 12 }, bolts = { kind: 'bolts' as const, uid: br.newUid(), n: 6 };
    c.items = [q, bolts];
    expect(p.eq.swords.some((w) => w?.type === 'bow')).toBe(false);
    expect(autoDest(p, q, L_CONT)).toBe(L_ARROWS);
    expect(autoDest(p, bolts, L_CONT)).toBe(L_BOLTS);
    expect(planTake(p, [q, bolts]).items).toHaveLength(0);
    // E num feixe de flechas no chão: pega, o aviso diz que falta o arco
    const g = { kind: 'arrows' as const, uid: br.newUid(), n: 5 };
    br.ground.push({ uid: g.uid, item: g, pos: { x: p.pos.x + Math.sin(p.yaw) * 0.6, y: p.pos.y, z: p.pos.z + Math.cos(p.yaw) * 0.6 }, yaw: 0, born: 0 });
    c.pos.y -= 50; // o baú fora do caminho do E
    expect(br.hint(p)?.label).toMatch(/sem arco/);
    expect(br.hint(p)?.useful).toBe(true);
    const before = p.eq.arrows;
    expect(br.interact(p)).toBe(true);
    expect(p.eq.arrows).toBe(before + 5);
    expect(br.ground.some((x) => x.uid === g.uid)).toBe(false);
    c.pos.y += 50;
    step(90); // o gesto de pegar do chão termina antes do E no baú
    press(BTN.INTERACT);
    expect(br.panel(p)?.container).toBe(c.id);
    act(OP_MOVE, L_CONT, L_AUTO, q.uid);
    expect(p.eq.arrows).toBe(17);
    // besta na bolsa: o automático pega os virotes
    p.eq.bag[0] = makeWeapon('crossbow');
    act(OP_MOVE, L_CONT, L_AUTO, bolts.uid);
    expect(p.eq.bolts).toBe(6);
    m.dispose();
  }, 60_000);

  it('bots não gastam ações com munição sem a arma dela', async () => {
    const { m, sim, br, p, c } = await atChest(33);
    // o outro longe e os outros baús vazios: este (fechado, pode ter algo) é o único que vale a pena
    sim.knights[1].teleport(c.reach.x + 900, c.pos.y + 50, c.reach.z);
    for (const o of br.containers) if (o !== c) { o.items = []; o.opened = true; }
    const ammo: Item[] = [{ kind: 'arrows', uid: br.newUid(), n: 12 }, { kind: 'bolts', uid: br.newUid(), n: 6 }];
    c.items = [...ammo];
    expect(lootValue(p, ammo)).toBe(0);
    const bot = new BrBot(p, 'cavaleiro', 3);
    let wasted = 0, opened = false;
    const f = neutralInput();
    for (let i = 0; i < 60 * 6; i++) {
      bot.think(sim, f);
      if (f.inv && unpackInv(f.inv).op === OP_MOVE && ammo.some((a) => a.uid === f.invItem)) wasted++;
      if (br.panel(p)?.container === c.id) opened = true;
      m.step(f);
    }
    expect(opened).toBe(true); // abriu o baú (fechado, podia ter algo) e fechou sem mexer na munição
    expect(wasted).toBe(0);
    expect(c.items).toHaveLength(2);
    m.dispose();
  }, 60_000);

  it('arco ou besta sem munição: o bot não pega e troca o vazio do cinto por uma arma de corpo a corpo', async () => {
    const { m, sim, br, p, c } = await atChest(35);
    sim.knights[1].teleport(c.reach.x + 900, c.pos.y + 50, c.reach.z);
    for (const o of br.containers) if (o !== c) { o.items = []; o.opened = true; }
    const sword = makeWeapon('arming');
    p.eq.swords[0] = sword; p.eq.swords[1] = null; p.eq.arrows = 0; p.eq.bolts = 0;
    // vaga livre e nada para atirar: o arco e a besta vazios ficam (com flechas junto, o arco vale)
    const bow = makeWeapon('bow'), xbow = makeWeapon('crossbow');
    expect(planTake(p, [bow, xbow]).items).toHaveLength(0);
    expect(lootValue(p, [bow])).toBe(0);
    expect(planTake(p, [bow, { kind: 'arrows', uid: 0, n: 10 }]).items).toContain(bow);
    // arco vazio no cinto: o machado do baú toma o lugar dele (não o da espada) e o arco volta para o baú
    p.eq.swords[1] = makeWeapon('bow');
    const axe = makeWeapon('axe'); axe.uid = br.newUid();
    c.items = [axe];
    expect(planTake(p, [axe]).items).toContain(axe);
    expect(autoDest(p, axe, L_CONT)).toBe(L_SWORD0 + 1);
    const bot = new BrBot(p, 'cavaleiro', 3);
    const f = neutralInput();
    for (let i = 0; i < 60 * 8 && p.eq.swords[1]?.type !== 'axe'; i++) { bot.think(sim, f); m.step(f); }
    expect(p.eq.swords[0]).toBe(sword);
    expect(p.eq.swords[1]?.type).toBe('axe');
    expect(c.items.some((it) => it.kind === 'weapon' && it.type === 'bow')).toBe(true);
    m.dispose();
  }, 60_000);

  it('recusas viram evento com o motivo para quem agiu: bolsa cheia, não cabe, longe, já não está, aljava cheia', async () => {
    const { br, p, c, act, press, m } = await atChest(34);
    const seen: SimEvent[] = [];
    const run = (fn: () => void) => { m.pending.length = 0; fn(); seen.length = 0; for (const e of m.pending) if (e.type === 'invFail') seen.push(e); return seen[0] as Extract<SimEvent, { type: 'invFail' }> | undefined; };
    const helm = makeArmor('armet');
    helm.uid = br.newUid();
    c.items = [helm];
    press(BTN.INTERACT);
    // tudo certo: nenhum aviso
    expect(run(() => act(OP_MOVE, L_CONT, ARMOR_LOC.helmet, helm.uid))).toBeUndefined();
    // não cabe: espada na vaga da adaga, peça na vaga errada
    const ls = makeWeapon('longsword'); ls.uid = br.newUid(); c.items.push(ls);
    let r = run(() => act(OP_MOVE, L_CONT, L_DAGGER, ls.uid));
    expect(r?.reason).toBe(R_FIT);
    expect(r?.dst).toBe(L_DAGGER);
    expect(r?.knight).toBe(p.id);
    expect(c.items).toContain(ls);
    // bolsa cheia: tirar a adaga do corpo para a bolsa
    for (let i = 0; i < BAG_SIZE; i++) p.eq.bag[i] = makeArmor('hood');
    r = run(() => act(OP_MOVE, L_DAGGER, L_AUTO, p.eq.dagger!.uid));
    expect(r?.reason).toBe(R_BAG_FULL);
    expect(r?.dst).toBe(-1);
    // longe: item do chão a 5 m (existe, fora do alcance)
    const far = makeArmor('gothic'); far.uid = br.newUid();
    br.ground.push({ uid: far.uid, item: far, pos: { x: p.pos.x + 5, y: p.pos.y, z: p.pos.z }, yaw: 0, born: 0 });
    expect(run(() => act(OP_MOVE, L_GROUND, L_AUTO, far.uid))?.reason).toBe(R_FAR);
    // já não está: uid que ninguém tem
    expect(run(() => act(OP_MOVE, L_CONT, L_AUTO, 987654))?.reason).toBe(R_GONE);
    // aljava cheia
    p.eq.swords[1] = makeWeapon('bow'); p.eq.arrows = 30;
    const q = { kind: 'arrows' as const, uid: br.newUid(), n: 4 }; c.items.push(q);
    expect(run(() => act(OP_MOVE, L_CONT, L_AUTO, q.uid))?.reason).toBe(R_ARROWS_FULL);
    m.dispose();
  }, 60_000);
});

describe('saque: armas de mão 20% mais comuns', () => {
  it('a média de armas de mão por baú sobe ~20% e o resto fica igual', async () => {
    const { LOOT } = await import('../src/sim/data.ts');
    const { rollLoot, meleeExtraChance } = await import('../src/sim/br/loot.ts');
    const { Rng } = await import('../src/sim/rng.ts');
    const { isRanged } = await import('../src/sim/knight/equipment.ts');
    for (const kind of ['house', 'cart', 'rack']) {
      const def = LOOT.kinds[kind];
      // média sem o bônus: sorteios médios × fatia de cada coisa
      let tot = 0, melee = 0;
      for (const [s, w] of def.items) { tot += w; if (s.startsWith('weapon:') && !isRanged(s.slice(7))) melee += w; }
      const rolls = (def.rolls[0] + def.rolls[1]) / 2;
      const baseMelee = rolls * melee / tot, baseRest = rolls * (tot - melee - (def.items.find(([s]) => s === 'nothing')?.[1] ?? 0)) / tot;
      expect(meleeExtraChance(def)).toBeCloseTo(0.2 * baseMelee, 6);
      const rng = new Rng(11), N = 20000;
      let m = 0, o = 0, x = 0;
      for (let i = 0; i < N; i++) for (const it of rollLoot(kind, rng)) { if (it.kind === 'weapon' && !isRanged(it.type)) m++; else if (it.kind === 'elixir') x++; else o++; }
      expect(m / N / baseMelee).toBeGreaterThan(1.15);
      expect(m / N / baseMelee).toBeLessThan(1.25);
      expect(Math.abs(o / N - baseRest) / baseRest).toBeLessThan(0.04);
      // o elixir é um sorteio à parte: sai na chance do recipiente e não muda as contas acima
      expect(x / N).toBeCloseTo(def.elixir ?? 0, 1);
    }
  });
});
