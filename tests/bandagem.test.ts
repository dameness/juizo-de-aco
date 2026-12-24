// Bandagem: o evento diz em que pé está (começo, fim, cortada, sem ferida, sem bandagem), B e H no meio de um golpe
// ficam guardados, e o que a tela diz sai certo (aviso no meio, linha do painel, tela de fim).
import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim.ts';
import { BANDAGE, REQUEST_SEC } from '../src/sim/combat/combat.ts';
import { BTN, neutralInput } from '../src/sim/input.ts';
import { flatWorld } from '../src/sim/world/arenas.ts';
import { bleedWarning, deathReminder } from '../src/ui/hud.ts';
import { keyRows, type HintCtx } from '../src/ui/keyhints.ts';
import type { SimEvent } from '../src/sim/events.ts';

async function pair(dist = 30, lo = 'duelist') {
  const sim = await Sim.create({ seed: 4, mode: 'sandbox', world: flatWorld() });
  const a = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, lo, 'A');
  const b = sim.addKnight({ x: 0, y: 0, z: dist }, Math.PI, 'duelist', 'B');
  const ia = neutralInput(0), ib = neutralInput(Math.PI);
  const bandages: string[] = [], drinks: string[] = [];
  const step = (n = 1) => {
    for (let i = 0; i < n; i++) {
      sim.step([ia, ib]);
      for (const e of sim.events as readonly SimEvent[]) {
        if (e.type === 'bandage' && e.knight === a.id) bandages.push(e.phase);
        if (e.type === 'drink' && e.knight === a.id) drinks.push(e.phase);
      }
      ia.buttons = 0; ib.buttons = 0;
    }
  };
  step(20);
  // o segundo passo solta a tecla: o próximo aperto conta como novo
  const press = (btn: number) => { ia.buttons = btn; step(2); };
  /** começa um corte e anda uns quadros dentro dele */
  const swing = () => { press(BTN.ATTACK); step(5); expect(a.combat.act).toBe('cut'); };
  return { sim, a, b, ia, ib, step, press, swing, bandages, drinks };
}
const sec = (s: number) => Math.round(s * 60);

describe('bandagem: fases do evento', () => {
  it('começo e fim', async () => {
    const g = await pair();
    g.a.eq.bandages = 2; g.a.bleed = 2;
    g.press(BTN.BANDAGE);
    expect(g.bandages).toEqual(['start']);
    g.step(sec(BANDAGE.dur) + 5);
    expect(g.bandages).toEqual(['start', 'done']);
    expect(g.a.eq.bandages).toBe(1);
    g.sim.dispose();
  });

  it('golpe que fere corta, sem gastar a bandagem', async () => {
    const g = await pair(1.5);
    g.a.eq.bandages = 2; g.a.bleed = 1;
    g.press(BTN.BANDAGE);
    for (let i = 0; i < sec(BANDAGE.dur) - 10 && g.a.combat.act === 'bandage'; i++) {
      if (g.b.combat.act === 'none') g.ib.buttons = BTN.ATTACK;
      g.step();
    }
    expect(g.bandages).toEqual(['start', 'cut']);
    expect(g.a.eq.bandages).toBe(2);
    g.sim.dispose();
  });

  it('sem ferida aberta e sem bandagens só avisam', async () => {
    const g = await pair();
    g.a.eq.bandages = 2; g.a.bleed = 0;
    g.press(BTN.BANDAGE);
    g.a.eq.bandages = 0; g.a.bleed = 2;
    g.press(BTN.BANDAGE);
    expect(g.bandages).toEqual(['clean', 'none']);
    expect(g.a.combat.act).toBe('none');
    g.sim.dispose();
  });
});

describe('B e H no meio de um golpe', () => {
  it('B fica guardado e a bandagem começa quando o golpe acaba', async () => {
    const g = await pair();
    g.a.eq.bandages = 2; g.a.bleed = 1;
    g.swing();
    g.press(BTN.BANDAGE);
    expect(g.a.combat.act).toBe('cut');
    expect(g.bandages).toEqual([]);
    g.step(sec(REQUEST_SEC));
    expect(g.a.combat.act).toBe('bandage');
    expect(g.bandages).toEqual(['start']);
    g.sim.dispose();
  });

  it('H também', async () => {
    const g = await pair();
    g.a.eq.elixirs = 1; g.a.stamina = 40; g.a.hp = 60;
    g.swing();
    g.press(BTN.DRINK);
    expect(g.drinks).toEqual([]);
    g.step(sec(REQUEST_SEC));
    expect(g.a.combat.act).toBe('drink');
    expect(g.drinks).toEqual(['start']);
    g.sim.dispose();
  });

  it('atacar, guardar, rolar, chutar ou levar um golpe desiste do pedido', async () => {
    const giveUps: [string, (g: Awaited<ReturnType<typeof pair>>) => void][] = [
      ['atacar', (g) => g.press(BTN.ATTACK)],
      ['guardar', (g) => g.press(BTN.GUARD)],
      ['rolar', (g) => g.press(BTN.ROLL)],
      ['chutar', (g) => g.press(BTN.KICK)],
      // o que um golpe que fere deixa (hits.ts): ferida nova no quadro
      ['golpe', (g) => { g.a.wounds[0] += 10; g.step(); }],
    ];
    for (const [name, giveUp] of giveUps) {
      const g = await pair();
      g.a.eq.bandages = 2; g.a.bleed = 1;
      g.swing();
      g.press(BTN.BANDAGE);
      expect(g.a.combat.req, name).toBe(BTN.BANDAGE);
      giveUp(g);
      expect(g.a.combat.req, name).toBe(0);
      g.step(sec(3));
      expect(g.bandages, name).toEqual([]);
      g.sim.dispose();
    }
  });

  it('rolando ou atordoado, B espera o corpo responder; caído, não', async () => {
    const roll = await pair();
    roll.a.eq.bandages = 2; roll.a.bleed = 1;
    roll.press(BTN.ROLL); roll.step(6);
    expect(roll.a.state).toBe('roll');
    roll.press(BTN.BANDAGE);
    expect(roll.a.combat.act).toBe('none');
    for (let i = 0; i < 90 && roll.a.state === 'roll'; i++) roll.step();
    roll.step(2);
    expect(roll.bandages).toEqual(['start']);
    roll.sim.dispose();

    const stun = await pair();
    stun.a.eq.bandages = 2; stun.a.bleed = 1;
    stun.a.stun = 0.5;
    stun.press(BTN.BANDAGE);
    expect(stun.bandages).toEqual([]);
    stun.step(sec(0.5) + 2);
    expect(stun.bandages).toEqual(['start']);
    stun.sim.dispose();

    const down = await pair();
    down.a.eq.bandages = 2; down.a.bleed = 1;
    down.a.fall(); down.step(2);
    expect(down.a.state).toBe('down');
    down.press(BTN.BANDAGE);
    expect(down.a.combat.req).toBe(0);
    down.sim.dispose();
  });

  it('mirando ou recarregando, larga e começa na hora, sem gastar flecha nem virote', async () => {
    for (const [lo, loaded, act] of [['archer', false, 'draw'], ['crossbowman', true, 'draw'], ['crossbowman', false, 'reload']] as const) {
      const g = await pair(30, lo);
      const e = g.a.eq, name = `${lo} ${act}`;
      e.bandages = 2; g.a.bleed = 1;
      if (lo === 'crossbowman') e.weapon!.loaded = loaded;
      const ammo = [e.arrows, e.bolts];
      // com o botão do tiro ainda apertado
      for (let i = 0; i < 20; i++) { g.ia.buttons = BTN.ATTACK; g.step(); }
      expect(g.a.combat.act, name).toBe(act);
      for (let i = 0; i < 3; i++) { g.ia.buttons = BTN.ATTACK | BTN.BANDAGE; g.step(); }
      expect(g.a.combat.act, name).toBe('bandage');
      g.step(sec(BANDAGE.dur) + 2);
      expect(g.bandages, name).toEqual(['start', 'done']);
      expect([e.arrows, e.bolts], name).toEqual(ammo);
      g.sim.dispose();
    }
  });

  it('a cavalo não enfaixa e diz por quê', async () => {
    const g = await pair();
    g.a.eq.bandages = 2; g.a.bleed = 1;
    const h = g.sim.addHorse({ x: 1.2, y: 0, z: 0 }, 0);
    g.sim.mountHorse(g.a, h);
    g.step(5);
    expect(g.a.mount).toBeGreaterThanOrEqual(0);
    g.press(BTN.BANDAGE);
    expect(g.bandages).toEqual(['mounted']);
    g.step(sec(REQUEST_SEC));
    expect(g.a.combat.act).toBe('none');
    expect(g.a.eq.bandages).toBe(2);
    g.sim.dispose();
  });

  it('o pedido vence depois de REQUEST_SEC', async () => {
    const g = await pair();
    g.a.eq.bandages = 2; g.a.bleed = 1;
    g.swing();
    g.press(BTN.BANDAGE);
    // golpe que não acaba a tempo
    g.a.combat.dur = 9; g.a.combat.phase = 'recover'; g.a.combat.t = 0;
    g.step(sec(REQUEST_SEC) + 2);
    expect(g.a.combat.req).toBe(0);
    g.sim.dispose();
  });
});

describe('o que a tela diz', () => {
  it('aviso no meio: por faixa de sangria e distância do inimigo', () => {
    expect(bleedWarning(0.4, 2, Infinity)).toBeNull();
    expect(bleedWarning(3, 0, Infinity)).toBeNull();
    expect(bleedWarning(0.5, 2, Infinity)).toEqual({ text: 'Sangrando! [B] enfaixa (2)', heavy: false });
    expect(bleedWarning(1, 2, 3.9)).toEqual({ text: 'Sangrando! Afaste-se e aperte [B] (2)', heavy: false });
    expect(bleedWarning(1, 2, 4.1)!.text).toBe('Sangrando! [B] enfaixa (2)');
    expect(bleedWarning(2, 1, 10)).toEqual({ text: 'Sangrando muito! [B] enfaixa (1)', heavy: true });
    expect(bleedWarning(2.5, 1, 1)!.text).toBe('Sangrando muito! Afaste-se e aperte [B] (1)');
    expect(bleedWarning(1, 2, 3, true)!.text).toBe('Sangrando! Pare e desmonte [E] para enfaixar (2)');
  });

  it('tela de fim: só para quem sobrou bandagem e sangrou bastante', () => {
    expect(deathReminder(2, 28)).toBe('Sobraram 2 bandagens. Sangrando, afaste-se e aperte B: em 2,4 s o sangue para.');
    expect(deathReminder(1, 15)).toMatch(/^Sobrou 1 bandagem\./);
    expect(deathReminder(2, 28, true)).toBe('Sobraram 2 bandagens. Sangrando, desmonte e aperte B: em 2,4 s o sangue para.');
    expect(deathReminder(0, 40)).toBe('');
    expect(deathReminder(2, 14)).toBe('');
  });

  it('linha do B: acesa sangrando forte com o inimigo colado e no meio de um golpe; manda se afastar', async () => {
    const g = await pair(1.5);
    const ctx: HintCtx = { me: g.a, foe: g.b, threat: null, loot: null, guardDir: false, locked: true };
    const row = () => keyRows(ctx).find((r) => r.k === 'B')!;
    g.a.eq.bandages = 2; g.a.bleed = 2;
    expect(row()).toMatchObject({ hot: true, off: false, t: 'afaste-se e enfaixe (2)' });
    g.swing(); g.a.bleed = 2;
    expect(row()).toMatchObject({ hot: true, off: false });
    ctx.foe = null;
    expect(row().t).toBe('enfaixar: estanca o sangue (2)');
    g.sim.dispose();
  });
});
