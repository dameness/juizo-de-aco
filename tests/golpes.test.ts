// Acabamento do corpo a corpo: estocada que encosta conta, golpe não acerta duas vezes a mesma vítima,
// carga da lança (clique e R) e pausa de impacto que não sobra depois de atordoado.
import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim.ts';
import { BTN, neutralInput, type InputFrame } from '../src/sim/input.ts';
import { flatWorld } from '../src/sim/world/arenas.ts';
import type { SimEvent } from '../src/sim/events.ts';
import type { Knight } from '../src/sim/knight/knight.ts';

interface Duel { sim: Sim; a: Knight; v: Knight; ia: InputFrame; iv: InputFrame }

async function duel(att: string, foe: string, dist: number): Promise<Duel> {
  const sim = await Sim.create({ seed: 3, mode: 'sandbox', world: flatWorld() });
  const a = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, att, 'A');
  const v = sim.addKnight({ x: 0, y: 0, z: dist }, Math.PI, foe, 'V');
  v.training = true;
  const ia = neutralInput(0), iv = neutralInput(Math.PI);
  for (let i = 0; i < 60; i++) sim.step([ia, iv]);
  return { sim, a, v, ia, iv };
}

/** n passos; `hold` passos com o botão apertado (3 = toque). */
function run(d: Duel, n: number, btn: number, hold = 3, pitch = 0): SimEvent[] {
  const ev: SimEvent[] = [];
  d.ia.pitch = pitch;
  for (let i = 0; i < n; i++) {
    d.ia.buttons = i < hold ? btn : 0;
    d.sim.step([d.ia, d.iv]);
    ev.push(...d.sim.events);
  }
  return ev;
}

const hitsOf = (ev: SimEvent[], a: Knight) => ev.filter((e): e is Extract<SimEvent, { type: 'hit' }> => e.type === 'hit' && e.attacker === a.id);

describe('golpes', () => {
  it('estocada da lança que chega no peito sem placa conta (a física para a ponta a um dedo da carne)', async () => {
    const d = await duel('spearman', 'gambeson', 2.6);
    const h = hitsOf(run(d, 70, BTN.ATTACK), d.a);
    d.sim.dispose();
    expect(h.length).toBe(1);
    expect(h[0].kind).toBe('thrust');
    expect(h[0].region).toBe('torso');
    expect(h[0].damage).toBeGreaterThan(15);
  });

  it('um golpe acerta a vítima uma vez só: a lâmina que se solta dela na volta não conta de novo', async () => {
    // corte alto que entra pela axila da placa e fica encostado; antes, ao soltar, contava um resvalo e o atacante recuava
    const d = await duel('mail', 'fullplate', 1.4);
    const ev = run(d, 90, BTN.ATTACK, 3, 0.4);
    const h = hitsOf(ev, d.a);
    d.sim.dispose();
    expect(h.length).toBe(1);
    expect(h[0].deflected).toBe(false);
    // a lança, depois de estocar, volta para baixo passando pela coxa: também não conta
    const s = await duel('spearman', 'gambeson', 2.6);
    const hs = hitsOf(run(s, 90, BTN.ATTACK), s.a);
    s.sim.dispose();
    expect(hs.length).toBe(1);
  });

  it('lança: segurar o clique carrega a estocada e segurar o R carrega a varrida', async () => {
    for (const btn of [BTN.ATTACK, BTN.THRUST]) {
      const d = await duel('spearman', 'gambeson', 6);
      const ev = run(d, 80, btn, 60);
      const sw = ev.filter((e): e is Extract<SimEvent, { type: 'swing' }> => e.type === 'swing' && e.knight === d.a.id);
      d.sim.dispose();
      expect(sw.length).toBe(1);
      expect(sw[0].charged).toBe(true);
    }
    // toque curto: sem carga
    const d = await duel('spearman', 'gambeson', 6);
    const sw = run(d, 60, BTN.ATTACK).filter((e) => e.type === 'swing' && e.knight === d.a.id) as Extract<SimEvent, { type: 'swing' }>[];
    d.sim.dispose();
    expect(sw[0].charged).toBe(false);
  });

  it('pausa de impacto não sobra depois de atordoado: o próximo golpe arma na hora', async () => {
    const d = await duel('fullplate', 'gambeson', 6);
    d.a.combat.hitstop = 0.12;
    d.a.stun = 0.5;
    run(d, 40, 0);
    expect(d.a.stun).toBe(0);
    expect(d.a.combat.hitstop).toBe(0);
    // aperta: o armado anda já no primeiro passo depois de começar
    run(d, 2, BTN.ATTACK, 2);
    expect(d.a.combat.act).toBe('cut');
    expect(d.a.combat.t).toBeGreaterThan(0);
    d.sim.dispose();
  });

  it('mordschlag não herda a força do golpe final do combo de outra arma', async () => {
    const d = await duel('fullplate', 'gambeson', 6);
    run(d, 4, BTN.GRIP, 1); run(d, 4, BTN.GRIP, 1);
    expect(d.a.combat.grip).toBe('mordschlag');
    // sobra de um combo de machado (3º golpe ×1,3) antes de trocar de arma
    d.a.combat.chain = 2; d.a.combat.finisher = 1.3;
    const sw = run(d, 60, BTN.ATTACK).filter((e) => e.type === 'swing' && e.knight === d.a.id) as Extract<SimEvent, { type: 'swing' }>[];
    d.sim.dispose();
    expect(sw.length).toBe(1);
    expect(sw[0].speed).toBeCloseTo(10, 5);
  });
});
