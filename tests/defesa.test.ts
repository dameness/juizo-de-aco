// Defesa e luta de armadura: estados que não podem ficar presos, alvos que não podem ser agarrados, parry/resposta.
import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim.ts';
import { BTN, neutralInput, withStance, type InputFrame } from '../src/sim/input.ts';
import { flatWorld } from '../src/sim/world/arenas.ts';
import type { SimEvent } from '../src/sim/events.ts';
import type { Knight } from '../src/sim/knight/knight.ts';
import { q4, v3 } from '../src/sim/math.ts';
import { grabTarget } from '../src/sim/combat/grapple.ts';
import { executable, findExecVictim } from '../src/sim/combat/execution.ts';

interface Pair { sim: Sim; a: Knight; v: Knight; ia: InputFrame; iv: InputFrame }

async function pair(dist: number, foe = 'duelist', seed = 3): Promise<Pair> {
  const sim = await Sim.create({ seed, mode: 'sandbox', world: flatWorld() });
  const a = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'fullplate', 'A');
  const v = sim.addKnight({ x: 0, y: 0, z: dist }, Math.PI, foe, 'V');
  const ia = neutralInput(0), iv = neutralInput(Math.PI);
  for (let i = 0; i < 60; i++) sim.step([ia, iv]);
  return { sim, a, v, ia, iv };
}

function run(p: Pair, n: number, aBtn: (i: number) => number, vBtn: (i: number) => number = () => 0): SimEvent[] {
  const ev: SimEvent[] = [];
  for (let i = 0; i < n; i++) {
    p.ia.buttons = aBtn(i);
    p.iv.buttons = vBtn(i);
    p.sim.step([p.ia, p.iv]);
    ev.push(...p.sim.events);
  }
  return ev;
}

const grabAt0 = (i: number) => (i < 2 ? BTN.GRAB : 0);

describe('defesa', () => {
  it('agarrão que se desfaz sozinho solta também quem segurava (não fica preso no agarrão)', async () => {
    const q = await pair(0.9);
    const ev = run(q, 130, grabAt0);
    expect(ev.some((e) => e.type === 'grapple' && e.move === 'release')).toBe(true);
    expect(q.v.combat.act).toBe('none');
    expect(q.a.combat.act).toBe('none');
    expect(q.a.canAct()).toBe(true);
    // e volta a golpear
    const ev2 = run(q, 40, (i) => (i < 2 ? BTN.ATTACK : 0));
    expect(ev2.some((e) => e.type === 'swing' && e.knight === q.a.id)).toBe(true);
    q.sim.dispose();
  });

  it('não agarra nem executa através de cerca ou parede', async () => {
    const w = flatWorld();
    w.statics.push({ pos: v3(0, 1, 0.6), half: v3(2, 1, 0.08), rot: q4(), mat: 'wood', tag: 'fence' });
    const sim = await Sim.create({ seed: 7, mode: 'sandbox', world: w });
    const a = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'fullplate', 'A');
    const v = sim.addKnight({ x: 0, y: 0, z: 1.15 }, Math.PI, 'duelist', 'V');
    const p: Pair = { sim, a, v, ia: neutralInput(0), iv: neutralInput(Math.PI) };
    run(p, 30, () => 0);
    expect(a.distanceTo(v)).toBeLessThan(1.3);
    expect(grabTarget(a)).toBe(null);
    const ev = run(p, 30, grabAt0);
    expect(ev.some((e) => e.type === 'grab' && e.ok)).toBe(false);
    expect(v.combat.act).not.toBe('held');
    v.fall(3);
    run(p, 30, () => 0);
    expect(executable(v)).toBe(true);
    expect(findExecVictim(a)).toBe(null);
    const ev2 = run(p, 5, (i) => (i < 2 ? BTN.INTERACT : 0));
    expect(ev2.some((e) => e.type === 'execution')).toBe(false);
    sim.dispose();
  });

  it('não agarra nem executa quem está na sela', async () => {
    const sim = await Sim.create({ seed: 7, mode: 'sandbox', world: flatWorld() });
    const r = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'duelist', 'R');
    sim.addHorse({ x: 1.4, y: 0, z: 0 }, 0);
    const g = sim.addKnight({ x: 2.4, y: 0, z: -3 }, 0, 'fullplate', 'G');
    const ir = neutralInput(0), ig = neutralInput(-Math.PI / 2);
    for (let i = 0; i < 30; i++) sim.step([ir, ig]);
    for (let i = 0; i < 60; i++) { ir.buttons = i < 2 ? BTN.INTERACT : 0; sim.step([ir, ig]); }
    ir.buttons = 0;
    expect(r.mount).toBeGreaterThanOrEqual(0);
    g.teleport(r.pos.x + 0.9, 0, r.pos.z); g.yaw = -Math.PI / 2;
    for (let i = 0; i < 10; i++) sim.step([ir, ig]);
    expect(grabTarget(g)).toBe(null);
    let grabbed = false;
    for (let i = 0; i < 30; i++) { ig.buttons = i < 2 ? BTN.GRAB : 0; sim.step([ir, ig]); grabbed ||= sim.events.some((e) => e.type === 'grab' && e.ok); }
    expect(grabbed).toBe(false);
    expect(r.combat.act).not.toBe('held');
    // atordoado na sela: do chão não se executa
    r.stun = 1.5;
    expect(executable(r)).toBe(false);
    sim.dispose();
  });

  it('guarda direcional: a postura certa bloqueia, a errada deixa o golpe passar', async () => {
    // [botão, pitch do atacante, postura que cobre, postura errada]
    const cases = [[BTN.ATTACK, 0, 1, 3], [BTN.ATTACK, 0.7, 2, 3], [BTN.THRUST, 0, 3, 2]] as const;
    for (const [btn, pitch, good, bad] of cases) {
      for (const st of [good, bad]) {
        const d = await pair(1.6);
        d.ia.pitch = pitch;
        const ev = run(d, 70, (i) => (i < 3 ? btn : 0), () => withStance(BTN.GUARD, st));
        const blocked = ev.some((e) => e.type === 'clash' && e.blocker === d.v.id);
        const hit = ev.some((e) => e.type === 'hit' && e.victim === d.v.id);
        if (st === good) { expect(blocked).toBe(true); expect(hit).toBe(false); }
        else { expect(hit).toBe(true); expect(blocked).toBe(false); }
        d.sim.dispose();
      }
    }
  });

  it('aparado não rola para fugir da resposta; derrubado aparado, levanta sem a pose de aparado', async () => {
    for (const mode of ['roll', 'fall'] as const) {
      const d = await pair(1.6);
      let parryAt = -1, rolled = false;
      for (let i = 0; i < 340; i++) {
        d.ia.buttons = i < 3 ? BTN.ATTACK : parryAt >= 0 && mode === 'roll' && i < parryAt + 4 ? BTN.ROLL : 0;
        d.iv.buttons = i >= 22 && parryAt < 0 ? BTN.GUARD : 0;
        if (mode === 'fall' && parryAt >= 0 && i === parryAt + 2) d.a.fall(0.3);
        d.sim.step([d.ia, d.iv]);
        for (const e of d.sim.events) {
          if (e.type === 'parry') parryAt = i;
          if (e.type === 'roll' && e.knight === d.a.id) rolled = true;
        }
        if (mode === 'roll' && parryAt >= 0 && i === parryAt + 10) expect(d.a.combat.act).toBe('parried');
        if (mode === 'fall' && parryAt >= 0 && i > parryAt + 3) expect(d.a.combat.act).not.toBe('parried');
      }
      expect(parryAt).toBeGreaterThan(0);
      expect(rolled).toBe(false);
      expect(d.a.state).toBe('stand');
      expect(d.a.combat.act).toBe('none');
      d.sim.dispose();
    }
  });

  it('atordoado segurando: a mão esquerda solta (não fica estendida durante o atordoamento)', async () => {
    const p = await pair(0.9);
    run(p, 25, grabAt0);
    expect(p.a.combat.act).toBe('hold');
    expect(p.a.combat.grabAmt).toBeGreaterThan(0.8);
    p.a.stun = 1.5; p.a.combat.interrupt();
    run(p, 40, () => 0);
    expect(p.a.stun).toBeGreaterThan(0);
    expect(p.a.combat.grabAmt).toBe(0);
    expect(p.v.combat.act).toBe('none');
    p.sim.dispose();
  });

  it('agarrado recarregando a besta: a recarga para (som e postura) e a besta fica descarregada', async () => {
    const p = await pair(0.9, 'crossbowman');
    p.v.eq.weapon!.loaded = false;
    const ev = run(p, 40, (i) => (i >= 20 && i < 22 ? BTN.GRAB : 0), (i) => (i < 2 ? BTN.ATTACK : 0));
    expect(ev.some((e) => e.type === 'grab' && e.ok)).toBe(true);
    expect(p.v.combat.act).toBe('held');
    expect(ev.some((e) => e.type === 'reload' && e.knight === p.v.id && !e.done)).toBe(true);
    expect(ev.filter((e) => e.type === 'reload' && e.knight === p.v.id).length).toBe(2); // começou e parou
    expect(p.v.combat.crouch).toBe(0);
    expect(p.v.eq.weapon!.loaded).toBeFalsy();
    p.sim.dispose();
  });

  it('atordoado logo depois de aparado: o tempo de aberto corre junto (não soma)', async () => {
    const d = await pair(1.6);
    let parryAt = -1, freeAt = -1;
    for (let i = 0; i < 200 && freeAt < 0; i++) {
      d.ia.buttons = i < 3 ? BTN.ATTACK : 0;
      d.iv.buttons = i >= 22 && parryAt < 0 ? BTN.GUARD : 0;
      if (parryAt >= 0 && i === parryAt + 12) { d.a.stun = 0.6; d.a.combat.interrupt(); }
      d.sim.step([d.ia, d.iv]);
      if (parryAt < 0 && d.sim.events.some((e) => e.type === 'parry')) parryAt = i;
      if (parryAt >= 0 && i > parryAt + 12 && d.a.combat.act === 'none' && d.a.stun <= 0) freeAt = i;
    }
    expect(parryAt).toBeGreaterThan(0);
    // aparado 0,75 s (45 passos) + pausa do impacto; o atordoamento de 0,6 s acaba antes
    expect(freeAt - parryAt).toBeLessThan(56);
    d.sim.dispose();
  });
});
