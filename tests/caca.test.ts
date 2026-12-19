// Caça de bugs por fuzz (scripts/fuzz-sim.ts): cada caso aqui é um defeito que o fuzz achou, reduzido ao mínimo.
import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim.ts';
import { BTN, neutralInput } from '../src/sim/input.ts';
import { flatWorld, sandboxWorld } from '../src/sim/world/arenas.ts';
import { makeWeapon } from '../src/sim/knight/equipment.ts';
import { B } from '../src/sim/skeleton.ts';
import { q4, v3 } from '../src/sim/math.ts';
import { jolt } from '../src/sim/physics/jolt.ts';

async function pair(a = 'duelist', b = 'gambeson', dist = 6) {
  const sim = await Sim.create({ seed: 7, mode: 'sandbox', world: flatWorld() });
  const k = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, a, 'A');
  const v = sim.addKnight({ x: 0, y: 0, z: dist }, Math.PI, b, 'V');
  const ik = neutralInput(0), iv = neutralInput(Math.PI);
  for (let i = 0; i < 30; i++) sim.step([ik, iv]);
  const run = (n: number) => { for (let i = 0; i < n; i++) sim.step([ik, iv]); };
  return { sim, k, v, ik, iv, run };
}

describe('caça (fuzz)', () => {
  it('largar a última arma e golpear no mesmo quadro não quebra a sim', async () => {
    const r = await pair('gambeson');
    expect(r.k.eq.weapon?.type).toBe('dagger');
    r.ik.buttons = BTN.DROP | BTN.ATTACK;
    expect(() => r.run(1)).not.toThrow();
    expect(r.k.eq.weapon).toBeNull();
    expect(r.k.combat.act).toBe('none');
    r.ik.buttons = 0;
    r.run(30);
    r.sim.dispose();
  });

  it('trocar para o arco e clicar no mesmo quadro tensiona o arco (não corta com ele)', async () => {
    const r = await pair('duelist');
    r.k.eq.swords[1] = makeWeapon('bow'); r.k.eq.arrows = 10;
    r.ik.slot = 1; r.ik.buttons = BTN.ATTACK;
    r.run(1);
    expect(r.k.eq.weapon?.type).toBe('bow');
    expect(r.k.combat.act).toBe('draw');
    r.sim.dispose();
  });

  it('sem a mão direita não pega a adaga do chão para empunhar', async () => {
    const sim = await Sim.create({ seed: 5, mode: 'br', world: flatWorld() });
    const k = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'gambeson', 'A');
    sim.addKnight({ x: 0, y: 0, z: 20 }, Math.PI, 'gambeson', 'B');
    sim.br!.setup();
    const ik = neutralInput(0), iv = neutralInput(Math.PI);
    for (let i = 0; i < 30; i++) sim.step([ik, iv]);
    k.sever(B.HandR, -1, v3(1, 0, 0), k.body.pos[B.HandR], 3);
    k.bleed = 0; k.hp = 100;
    expect(k.eq.weapon).toBeNull();
    expect(k.eq.dagger).toBeNull();
    sim.dropItem(makeWeapon('dagger'), v3(k.pos.x + 0.4, 0.3, k.pos.z + 0.5), q4(), v3(0, 0, 0));
    for (let i = 0; i < 60; i++) sim.step([ik, iv]);
    ik.buttons = BTN.INTERACT; sim.step([ik, iv]); ik.buttons = 0;
    for (let i = 0; i < 90; i++) sim.step([ik, iv]);
    expect(k.eq.weapon).toBeNull();
    expect(k.eq.active).toBe(-1);
    sim.dispose();
  });

  it('E com Q ou B no mesmo quadro monta sem chutar nem enfaixar na sela', async () => {
    for (const extra of [BTN.BANDAGE, BTN.KICK]) {
      const r = await pair('duelist', 'gambeson', 12);
      r.sim.addHorse({ x: 1.6, y: 0, z: 0 }, 0);
      r.run(10);
      r.k.bleed = 1;
      r.ik.buttons = BTN.INTERACT | extra;
      r.run(1);
      r.ik.buttons = 0;
      expect(r.k.mount).toBe(0);
      for (let i = 0; i < 60; i++) { r.run(1); expect(['kick', 'bandage']).not.toContain(r.k.combat.act); }
      r.sim.dispose();
    }
  });

  for (const how of ['chute', 'resvalo'] as const) it(`${how} no meio do gesto de pegar: não fica agachado e a arma já é sua`, async () => {
    // E no chão pega na hora (sem tempo de saque); o gesto de agachar é só pose e não pode ficar pendurado
    const sim = await Sim.create({ seed: 5, mode: 'br', world: flatWorld() });
    const k = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'gambeson', 'A');
    sim.addKnight({ x: 0, y: 0, z: 20 }, Math.PI, 'gambeson', 'B');
    sim.br!.setup();
    const ik = neutralInput(0), iv = neutralInput(Math.PI);
    sim.dropItem(makeWeapon('longsword'), v3(0.3, 0.3, 0.7), q4(), v3(0, 0, 0));
    const picks: string[] = [];
    const step = (n: number) => { for (let i = 0; i < n; i++) { sim.step([ik, iv]); for (const e of sim.events) if (e.type === 'pickup') picks.push(e.item); } };
    step(60);
    ik.buttons = BTN.INTERACT; step(1); ik.buttons = 0;
    expect(k.eq.swords.some((w) => w?.type === 'longsword')).toBe(true);
    expect(picks.length).toBe(1);
    expect(k.combat.act).toBe('loot');
    step(14);
    expect(k.combat.crouch).toBeGreaterThan(0.05);
    // chute (Q) ou a lâmina abaixada que resvala em alguém (acerto acidental na placa: recuo)
    if (how === 'chute') { ik.buttons = BTN.KICK; step(1); ik.buttons = 0; expect(k.combat.act).toBe('kick'); }
    else { k.combat.recoil(); expect(k.combat.act).toBe('recoil'); }
    step(90);
    expect(k.combat.act).toBe('none');
    expect(k.combat.crouch).toBe(0);
    expect(sim.props.some((p) => p.kind === 'weapon')).toBe(false);
    sim.dispose();
  });

  it('refazer ragdoll, trocar a arma da mão, soltar armas e trocar de partida não vazam o heap do Jolt', async () => {
    // o heap WASM tem tamanho fixo (128 MB): cada vazamento somava até "Aborted(OOM)" numa sessão longa
    const free = () => (jolt().JoltInterface.prototype as unknown as { sGetFreeMemory(): number }).sGetFreeMemory();
    const once = async () => {
      const sim = await Sim.create({ seed: 1, mode: 'sandbox', world: flatWorld() });
      const k = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'duelist', 'A');
      sim.step([]);
      for (let i = 0; i < 40; i++) {
        k.destroyRagdoll(); k.createRagdoll(true);
        k.rag!.setSword(i % 2 ? null : { bladeLength: 0.9, bladeWidth: 0.04, gripLength: 0.2, guardWidth: 0.2, mass: 1.4 });
        const id = sim.dropItem(makeWeapon('arming'), v3(1, 1, 1), q4(), v3(0, 0, 0));
        sim.removeProp(id);
      }
      sim.step([]);
      sim.dispose();
    };
    await once(); // o primeiro passo aloca o que o Jolt guarda de vez (temporários estáticos)
    const before = free();
    await once(); await once();
    expect(before - free()).toBeLessThan(16 * 1024);
  });

  it('levantar com a cápsula mais baixa que o corpo não afunda o cavaleiro por baixo do chão', async () => {
    const r = await pair('duelist', 'gambeson', 8);
    r.k.fall();
    r.run(20);
    // a cápsula escorregou para baixo do corpo (encosta, expulsa de um muro): fica abaixo do chão onde o corpo caiu
    r.k.teleportCapsule(r.k.pos.x + 1.5, -2.5, r.k.pos.z);
    for (let i = 0; i < 240 && r.k.state !== 'stand'; i++) r.run(1);
    r.run(60);
    expect(r.k.state).toBe('stand');
    expect(r.k.pos.y).toBeGreaterThan(-0.3);
    r.sim.dispose();
  });

  it('cápsula que nasce encostada dentro do muro sai dele sem escorregar metros para longe', async () => {
    // levantar com a pelve colada no muro (ou descer do cavalo junto dele) põe a cápsula um pouco dentro da parede
    const sim = await Sim.create({ seed: 1, mode: 'sandbox', world: sandboxWorld() });
    const k = sim.addKnight({ x: 0, y: 0, z: -9 }, 0, 'duelist', 'A');
    const i = neutralInput(0);
    for (let s = 0; s < 30; s++) sim.step([i]);
    const face = -11.5; // frente do muro do sandbox
    k.teleportCapsule(0, 0, face + 0.3 - 0.15);
    for (let s = 0; s < 90; s++) sim.step([i]);
    expect(k.pos.z).toBeGreaterThan(face + 0.25);
    expect(k.pos.z).toBeLessThan(face + 1);
    sim.dispose();
  });
});
