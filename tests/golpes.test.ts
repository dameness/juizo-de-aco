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

  it('estocada de espada longa e montante a 1,25–1,55 m chega ao corpo, não raspa no antebraço', async () => {
    // quem luta com arma de uma mão deixa a mão esquerda solta na frente do quadril, bem onde a ponta da guarda baixa
    // subia no armado: ela entrava por baixo da mão, ficava presa e a estocada raspava o antebraço (antes, contra a
    // espada de armas: espada longa 5 de 12 no corpo, montante 2 de 12; agora 12 e 8)
    const tally = await thrustTally(['duelist', 'brute'], ['mail', 'duelist'], [1.25, 1.4, 1.55], [0, 0.12]);
    // (com a mão esquerda do adversário de duas mãos agora no cabo, ~19 de 24: ela cobre um pouco o peito)
    // depois: espada longa ~22 de 24 no corpo (antes ~17, 7 no braço); montante ~12 (antes ~9, 11 no braço; a 1,25 m a
    // ponta dele não tem como erguer sem roçar as pernas de quem está tão perto)
    for (const [att, minBody, maxArms] of [['duelist', 0.75, 0.15], ['brute', 0.35, 0.25]] as const) {
      const all = tally.filter((r) => r.att === att);
      const body = all.filter((r) => /^(torso|neck|groin)$/.test(r.region)).length;
      const arms = all.filter((r) => /^(arm|forearm|hand)/.test(r.region)).length;
      const msg = `${att}: ${all.map((r) => r.region).join(' ')}`;
      expect(body / all.length, msg).toBeGreaterThanOrEqual(minBody);
      expect(arms / all.length, msg).toBeLessThanOrEqual(maxArms);
    }
    // contra a mão esquerda solta (espada de armas), o caso que prendia: a espada longa não toca mais o braço
    expect(tally.filter((r) => r.att === 'duelist' && r.foe === 'mail' && /^(arm|forearm|hand)/.test(r.region)).length).toBeLessThanOrEqual(1);
  });

  it('a guarda erguida que leu a estocada ainda a bloqueia (o armado novo não passa por dentro dela)', async () => {
    const tally = await thrustTally(['duelist', 'brute'], ['mail', 'duelist'], [1.6], [0, 0.12], true);
    const blocked = tally.filter((r) => r.region === 'clash').length;
    expect(blocked / tally.length).toBeGreaterThanOrEqual(0.8);
  });
});

/** Estocadas (R) de `atts` contra `foes` parados de frente (de guarda baixa, ou segurando a guarda): onde cada uma pega
 *  primeiro ('clash' = parou na lâmina, 'miss' = nada). Duas variações por caso (o outro um pouco girado e de lado). */
async function thrustTally(atts: string[], foes: string[], dists: number[], pitches: number[], guard = false) {
  const out: { att: string; foe: string; dist: number; pitch: number; region: string }[] = [];
  for (const att of atts) for (const foe of foes) for (const dist of dists) for (const pitch of pitches) for (const s of [0, 1]) {
    const sim = await Sim.create({ seed: 1 + s, mode: 'sandbox', world: flatWorld() });
    const dy = s ? 0.04 : -0.04, dx = s ? 0.04 : 0;
    const a = sim.addKnight({ x: 0, y: 0, z: 0 }, dy * 0.5, att, 'A');
    const v = sim.addKnight({ x: dx, y: 0, z: dist }, Math.PI + dy, foe, 'V');
    v.training = true;
    const ia = neutralInput(dy * 0.5), iv = neutralInput(Math.PI + dy);
    iv.buttons = guard ? BTN.GUARD : 0;
    for (let i = 0; i < 60; i++) sim.step([ia, iv]);
    ia.pitch = pitch;
    let region = 'miss';
    for (let i = 0; i < 50 && region === 'miss'; i++) {
      ia.buttons = i < 3 ? BTN.THRUST : 0;
      sim.step([ia, iv]);
      for (const e of sim.events) {
        if (region !== 'miss') break;
        if (e.type === 'hit' && e.attacker === a.id) region = e.region;
        else if (e.type === 'clash' && (e.a === a.id || e.b === a.id)) region = 'clash';
      }
    }
    sim.dispose();
    out.push({ att, foe, dist, pitch, region });
  }
  return out;
}
