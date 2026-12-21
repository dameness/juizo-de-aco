// Agarrão (luta de armadura): alcance, guarda não segura, golpe no armado corta, técnicas, luta para se soltar.
import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim.ts';
import { BTN, neutralInput, type InputFrame } from '../src/sim/input.ts';
import { flatWorld } from '../src/sim/world/arenas.ts';
import { executable } from '../src/sim/combat/execution.ts';
import type { SimEvent } from '../src/sim/events.ts';
import type { Knight } from '../src/sim/knight/knight.ts';

interface Pair { sim: Sim; a: Knight; v: Knight; ia: InputFrame; iv: InputFrame }

async function pair(dist: number, foe = 'duelist', seed = 3): Promise<Pair> {
  const sim = await Sim.create({ seed, mode: 'sandbox', world: flatWorld() });
  const a = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'fullplate', 'A');
  const v = sim.addKnight({ x: 0, y: 0, z: dist }, Math.PI, foe, 'V');
  const ia = neutralInput(0), iv = neutralInput(Math.PI);
  for (let i = 0; i < 60; i++) sim.step([ia, iv]);
  return { sim, a, v, ia, iv };
}

/** n passos; aBtn(i)/vBtn(i) dão os botões de cada um no passo i. */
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
const grabThen = (btn: number) => (i: number) => (i < 2 ? BTN.GRAB : i >= 25 && i < 27 ? btn : 0);
const grapple = (ev: SimEvent[]) => ev.find((e): e is Extract<SimEvent, { type: 'grapple' }> => e.type === 'grapple');

describe('agarrão', () => {
  it('pega quem está ao alcance (mesmo na guarda) e erra no vazio', async () => {
    const near = await pair(0.9);
    const ev = run(near, 20, grabAt0, () => BTN.GUARD);
    expect(ev.some((e) => e.type === 'grab' && e.ok && e.victim === near.v.id)).toBe(true);
    expect(near.a.combat.act).toBe('hold');
    expect(near.v.combat.act).toBe('held');
    expect(near.a.distanceTo(near.v)).toBeLessThan(1.0);
    near.sim.dispose();
    const far = await pair(2.0);
    const ev2 = run(far, 20, grabAt0);
    expect(ev2.some((e) => e.type === 'grab' && !e.ok)).toBe(true);
    expect(far.a.combat.act).toBe('grab'); // braço estendido, aberto
    expect(far.a.combat.phase).toBe('recover');
    far.sim.dispose();
  });

  it('estocada que chega no armado corta o agarrão', async () => {
    const p = await pair(1.2);
    const ev = run(p, 60, (i) => (i >= 6 && i < 8 ? BTN.GRAB : 0), (i) => (i < 2 ? BTN.THRUST : 0));
    expect(ev.some((e) => e.type === 'hit' && e.victim === p.a.id)).toBe(true);
    expect(ev.some((e) => e.type === 'grab')).toBe(false);
    p.sim.dispose();
  });

  it('derrubar: dando certo o outro cai; dando errado ele escapa e quem segurou perde o prumo', async () => {
    let ok = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const p = await pair(0.9, 'duelist', seed);
      const ev = run(p, 60, grabThen(BTN.ATTACK));
      const g = grapple(ev)!;
      expect(g.move).toBe('throw');
      if (g.ok) { ok++; expect(['down', 'getup']).toContain(p.v.state); }
      else { expect(p.v.state).toBe('stand'); expect(ev.some((e) => e.type === 'stagger' && e.knight === p.a.id)).toBe(true); }
      expect(p.v.combat.act).not.toBe('held');
      p.sim.dispose();
    }
    expect(ok).toBeGreaterThanOrEqual(2);
  });

  it('desarme: o aviso diz a arma que saiu da mão (cajado, besta), não sempre "a espada"', async () => {
    const { grappleToast } = await import('../src/ui/hud.ts');
    for (const [foe, noun] of [['sorcerer', 'o cajado'], ['crossbowman', 'a besta'], ['mail', 'a espada']]) {
      const p = await pair(0.9, foe, 2);
      const ev = run(p, 60, grabThen(BTN.GUARD));
      const g = grapple(ev)!;
      expect(g.move).toBe('disarm');
      expect(grappleToast(g.move, g.ok ? 2 : 3, g.weapon)).toContain(noun);
      expect(grappleToast(g.move, g.ok ? 0 : 1, g.weapon)).toContain(noun);
      // o evento de desarme diz quem desarmou: o "Desarmou!" aparece só para ele (não para quem só assiste)
      const d = ev.find((e): e is Extract<SimEvent, { type: 'disarm' }> => e.type === 'disarm');
      if (g.ok) expect(d?.by).toBe(p.a.id);
      p.sim.dispose();
    }
    expect(grappleToast('throw', 0)).toBe('Derrubou!');
  });

  it('pomo no rosto atordoa e abre a execução; empurrão afasta', async () => {
    let executed = false;
    for (let seed = 1; seed <= 6 && !executed; seed++) {
      const p = await pair(0.9, 'mail', seed);
      const ev = run(p, 40, grabThen(BTN.THRUST));
      const g = grapple(ev)!;
      expect(g.move).toBe('pommel');
      if (g.ok) {
        expect(ev.some((e) => e.type === 'hit' && e.victim === p.v.id && e.region === 'head')).toBe(true);
        expect(executable(p.v)).toBe(true);
        const ev2 = run(p, 5, (i) => (i < 2 ? BTN.INTERACT : 0));
        executed = ev2.some((e) => e.type === 'execution' && e.knight === p.a.id);
      }
      p.sim.dispose();
    }
    expect(executed).toBe(true);
    const s = await pair(0.9);
    const z0 = s.v.pos.z;
    const ev = run(s, 70, grabThen(BTN.KICK));
    expect(grapple(ev)?.move).toBe('shove');
    expect(s.v.pos.z - z0).toBeGreaterThan(0.6);
    s.sim.dispose();
  });

  it('quem está preso se solta lutando; sem escolha, o agarrão se desfaz sozinho', async () => {
    const p = await pair(0.9);
    const ev = run(p, 60, grabAt0, (i) => (i > 15 && i % 4 === 0 ? BTN.ATTACK : 0));
    const g = grapple(ev);
    expect(g?.move).toBe('break');
    expect(p.v.combat.act).not.toBe('held');
    expect(p.a.combat.holdId).toBe(-1);
    p.sim.dispose();
    const q = await pair(0.9);
    const ev2 = run(q, 130, grabAt0);
    expect(grapple(ev2)?.move).toBe('release');
    expect(q.v.combat.act).toBe('none');
    q.sim.dispose();
  });
});
