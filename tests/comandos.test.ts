// Comandos simples: golpe guardado na fila (sai no encaixe do combo), investida correndo, golpe saindo do
// rolamento, guarda direcional (bits de postura no InputFrame) e o painel de teclas.
import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim.ts';
import { BTN, STANCE, neutralInput, quantizeInput, stanceOf, withStance, type InputFrame } from '../src/sim/input.ts';
import { flatWorld } from '../src/sim/world/arenas.ts';
import type { Knight } from '../src/sim/knight/knight.ts';
import { DASH } from '../src/sim/combat/combat.ts';
import { decodeInput, encodeInput } from '../src/net/proto.ts';
import { keyRows, type HintCtx } from '../src/ui/keyhints.ts';

interface Duel { sim: Sim; a: Knight; v: Knight; ia: InputFrame; iv: InputFrame }

async function duel(dist: number, seed = 5): Promise<Duel> {
  const sim = await Sim.create({ seed, mode: 'sandbox', world: flatWorld() });
  const a = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'fullplate', 'A');
  const v = sim.addKnight({ x: 0, y: 0, z: dist }, Math.PI, 'gambeson', 'V');
  const ia = neutralInput(0), iv = neutralInput(Math.PI);
  for (let i = 0; i < 60; i++) sim.step([ia, iv]);
  return { sim, a, v, ia, iv };
}

/** Conta quantas vezes um corte começou (entrada em cut/wind). */
function cutStarts(d: Duel, n: number, press: (i: number, a: Knight) => number): number {
  let starts = 0, prev = '';
  for (let i = 0; i < n; i++) {
    d.ia.buttons = press(i, d.a);
    d.sim.step([d.ia, d.iv]);
    const s = `${d.a.combat.act}/${d.a.combat.phase}`;
    if (s === 'cut/wind' && prev !== 'cut/wind') starts++;
    prev = s;
  }
  return starts;
}

describe('comandos simples', () => {
  it('clique cedo durante o golpe fica na fila e sai no encaixe do combo', async () => {
    // um toque só, no começo do recuo (antes do encaixe): sem fila o toque se perdia
    const d = await duel(1.6);
    let pulsed = false;
    const n = cutStarts(d, 120, (i, a) => {
      if (i < 3) return BTN.ATTACK;
      if (!pulsed && a.combat.act === 'cut' && a.combat.phase === 'recover') { pulsed = true; return BTN.ATTACK; }
      return 0;
    });
    expect(pulsed).toBe(true);
    expect(n).toBe(2);
    d.sim.dispose();
    // toque velho demais (logo no armado) não vira golpe fantasma no fim
    const e = await duel(1.6);
    const m = cutStarts(e, 160, (i, a) => (i < 3 || (i === 4 && a.combat.act === 'cut') ? BTN.ATTACK : 0));
    expect(m).toBe(1);
    e.sim.dispose();
  });

  it('investida: correndo, o corte sai com mais força e passo longo', async () => {
    const d = await duel(6);
    let dashSeen = false, power = 0;
    d.ia.moveZ = 1;
    for (let i = 0; i < 160; i++) {
      const close = d.a.distanceTo(d.v) < 2.3;
      d.ia.buttons = BTN.SPRINT | (close && i % 2 === 0 ? BTN.ATTACK : 0);
      d.sim.step([d.ia, d.iv]);
      if (d.a.combat.dash) dashSeen = true;
      if (d.a.combat.dash && d.a.combat.act === 'cut' && d.a.combat.phase === 'strike') power = Math.max(power, d.a.combat.power);
    }
    expect(dashSeen).toBe(true);
    expect(power).toBeGreaterThanOrEqual(DASH.power - 1e-6);
    d.sim.dispose();
  });

  it('guarda direcional: a postura escolhe o lado da guarda e de onde sai o corte', async () => {
    const d = await duel(3);
    const guardIn = (st: number) => {
      for (let i = 0; i < 20; i++) { d.ia.buttons = withStance(BTN.GUARD, st); d.sim.step([d.ia, d.iv]); }
      return [d.a.combat.guardH, d.a.combat.guardSide] as const;
    };
    expect(guardIn(STANCE.left)[1]).toBe(1);
    expect(guardIn(STANCE.right)[1]).toBe(-1);
    expect(guardIn(STANCE.top)).toEqual(['high', 0]);
    const cutIn = (st: number) => {
      for (let i = 0; i < 40; i++) { d.ia.buttons = withStance(0, st); d.sim.step([d.ia, d.iv]); }
      d.ia.buttons = withStance(BTN.ATTACK, st); d.sim.step([d.ia, d.iv]);
      const c = d.a.combat.cut;
      for (let i = 0; i < 90; i++) { d.ia.buttons = withStance(0, st); d.sim.step([d.ia, d.iv]); }
      return c;
    };
    expect(cutIn(STANCE.top)).toBe('v');
    expect(cutIn(STANCE.left)).toBe('ml');
    expect(cutIn(STANCE.right)).toBe('mr');
    d.sim.dispose();
  });

  it('a postura viaja na rede e no replay junto com os botões', () => {
    const f = neutralInput(0.3);
    f.buttons = withStance(BTN.ATTACK | BTN.SPRINT, STANCE.right);
    expect(stanceOf(quantizeInput(f).buttons)).toBe(STANCE.right);
    const g = decodeInput(encodeInput(f));
    expect(stanceOf(g.buttons)).toBe(STANCE.right);
    expect(g.buttons & BTN.SPRINT).toBeTruthy();
    expect(stanceOf(withStance(g.buttons, STANCE.auto))).toBe(0);
  });

  it('painel de teclas fixo: tudo da situação, na mesma ordem; acende o que serve agora', async () => {
    const d = await duel(1.5);
    const base: HintCtx = { me: d.a, foe: d.v, threat: null, loot: null, guardDir: false, locked: true };
    const keys = (c = base) => keyRows(c).map((r) => r.k);
    const on = (k: string, c = base) => { const r = keyRows(c).find((x) => x.k === k); return !!r && !r.off; };
    expect(keys()).toContain('Esq');
    expect(on('C')).toBe(true);
    expect(keyRows({ ...base, guardDir: true }).some((r) => r.k === 'Mouse')).toBe(true);
    // longe: o agarrar continua lá, apagado, no mesmo lugar
    const far: HintCtx = { ...base, foe: null, locked: false };
    expect(keys(far).indexOf('C')).toBe(keys().indexOf('C'));
    expect(on('C', far)).toBe(false);
    expect(on('Shift', far)).toBe(true);
    // contra-golpe acende sem mudar a ordem
    const before = keys();
    d.a.combat.riposte = 0.3;
    expect(keyRows(base)[0]).toMatchObject({ k: 'Esq', t: 'contra-golpe', hot: true });
    expect(keys()).toEqual(before);
    d.a.combat.riposte = 0;
    // grupos na ordem: ataque, defesa, movimento, itens
    const gs = [...new Set(keyRows(base).map((r) => r.g))];
    expect(gs).toEqual(['Ataque', 'Defesa', 'Movimento', 'Itens']);
    // bandagem: sempre presente; acesa só sangrando
    d.a.eq.bandages = 2; d.a.bleed = 0;
    expect(keyRows(base).find((r) => r.k === 'B')).toMatchObject({ off: true });
    d.a.bleed = 2;
    const b1 = keyRows(far).find((r) => r.k === 'B');
    expect(b1).toMatchObject({ hot: true });
    expect(b1!.off).toBeFalsy();
    d.a.eq.bandages = 0;
    expect(keyRows(base).find((r) => r.k === 'B')).toMatchObject({ off: true, t: 'sem bandagens' });
    d.sim.dispose();
  });
});

describe('painel de teclas: só o que a tecla faz de verdade', () => {
  async function one(loadout: string) {
    const sim = await Sim.create({ seed: 3, mode: 'sandbox', world: flatWorld() });
    const me = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, loadout, 'A');
    const foe = sim.addKnight({ x: 0, y: 0, z: 1.5 }, Math.PI, 'mail', 'V');
    const ins = [neutralInput(0), neutralInput(Math.PI)];
    for (let i = 0; i < 30; i++) sim.step(ins);
    const ctx: HintCtx = { me, foe, threat: null, loot: null, guardDir: false, locked: true };
    const row = (k: string) => keyRows(ctx).find((r) => r.k === k);
    return { sim, me, ctx, row };
  }

  it('F (pegada) não aparece com a adaga; espada de uma mão vai direto ao mordschlag; no mordschlag o R não estoca', async () => {
    const g = await one('gambeson');
    expect(g.me.eq.weapon?.type).toBe('dagger');
    expect(g.row('F')).toBeUndefined();
    g.sim.dispose();
    const m = await one('mail');
    expect(m.row('F')?.t).toBe('segure: mordschlag');
    m.me.combat.grip = 'mordschlag';
    expect(m.row('R')?.off).toBe(true);
    expect(m.row('Esq')?.t).toContain('mordschlag');
    m.sim.dispose();
    const d = await one('duelist');
    expect(d.row('F')?.t).toBe('segure: meia-espada');
    d.me.combat.grip = 'half';
    expect(d.row('Esq')?.t).toContain('estocada');
    expect(d.row('F')?.t).toBe('segure: mordschlag');
    d.sim.dispose();
  });

  it('besta sem virotes: a pancada com a besta fica acesa; arma de tiro mostra chute e agarrão', async () => {
    const x = await one('crossbowman');
    x.me.eq.bolts = 0; x.me.eq.weapon!.loaded = false;
    expect(x.row('Esq')).toMatchObject({ t: 'sem virotes: pancada com a besta', off: false });
    expect(x.row('Q')?.off).toBe(false);
    expect(x.row('C')).toBeDefined();
    x.sim.dispose();
    for (const lo of ['archer', 'sorcerer']) {
      const a = await one(lo);
      expect(a.row('Q')).toBeDefined();
      expect(a.row('C')).toBeDefined();
      a.sim.dispose();
    }
  });

  it('arco e besta: R (estocada com a arma de tiro) aparece a pé e a cavalo, com o mesmo texto', async () => {
    for (const [lo, t] of [['archer', 'estocada com o arco'], ['crossbowman', 'estocada com a besta']] as const) {
      const a = await one(lo);
      expect(a.row('R')?.t).toBe(t);
      a.sim.mountHorse(a.me, a.sim.addHorse({ x: 1.2, y: 0, z: 0 }, 0));
      const ins = [neutralInput(0), neutralInput(Math.PI)];
      for (let i = 0; i < 60; i++) a.sim.step(ins);
      expect(a.me.mount).toBeGreaterThanOrEqual(0);
      const rows = keyRows({ ...a.ctx, ride: { gallop: false, stamina: 100, slow: true } });
      expect(rows.find((r) => r.k === 'R')?.t).toBe(t);
      a.sim.dispose();
    }
  });

  it('revistando ou enfaixando: Q e Espaço interrompem (os dois funcionam na sim)', async () => {
    const r = await one('duelist');
    r.me.combat.act = 'loot';
    expect(keyRows(r.ctx).map((x) => x.k)).toEqual(['Q', 'Espaço']);
    // segurando: as técnicas só antes de escolher; depois, só executar
    r.me.combat.act = 'hold'; r.me.combat.phase = 'wind';
    expect(keyRows(r.ctx).map((x) => x.k)).toEqual(['Esq', 'Dir', 'R', 'Q', 'E']);
    r.me.combat.phase = 'strike';
    expect(keyRows(r.ctx).map((x) => x.k)).toEqual(['E']);
    r.me.combat.act = 'none'; r.me.combat.phase = 'wind';
    r.sim.dispose();
    // na sim: enfaixando, Espaço rola e para; Q chuta e para
    for (const btn of [BTN.ROLL, BTN.KICK]) {
      const b = await one('duelist');
      b.me.bleed = 2; b.me.eq.bandages = 1;
      const ins = [neutralInput(0), neutralInput(Math.PI)];
      ins[0].buttons = BTN.BANDAGE; b.sim.step(ins); ins[0].buttons = 0;
      for (let i = 0; i < 10; i++) b.sim.step(ins);
      expect(b.me.combat.act).toBe('bandage');
      ins[0].buttons = btn; b.sim.step(ins); ins[0].buttons = 0; b.sim.step(ins);
      expect(b.me.combat.act).not.toBe('bandage');
      b.sim.dispose();
    }
  });
});

describe('painel: teclas em HTML', () => {
  it('Esq e Dir viram o ícone do mouse; combinações viram teclas separadas', async () => {
    const { keyHtml } = await import('../src/ui/keyhints.ts');
    expect(keyHtml('Esq')).toContain('class="mouse"');
    expect(keyHtml('Dir')).toContain('botão direito');
    const h = keyHtml('Shift+Esq');
    expect(h).toContain('<kbd>Shift</kbd>');
    expect(h).toContain('botão esquerdo');
    expect(keyHtml('Esq / R')).toContain('<kbd>R</kbd>');
    // com o arco tenso a tecla não aparece abreviada: a palavra e o desenho do mouse
    expect(keyHtml('Soltar Esq')).toMatch(/^<i>soltar<\/i><svg class="mouse"/);
  });
});
