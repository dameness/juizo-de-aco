// Dica de antecipação do arco, besta e brasa (src/sim/combat/lead.ts): a conta do ponto de mira contra o passo da sim,
// a profundidade da mira na marca e, no fim, quem mira na marca acerta quem anda e corre de lado.
import { describe, expect, it } from 'vitest';
import { LEAD_LAG, leadAim0, leadDepth, solveLead } from '../src/sim/combat/lead.ts';
import { lobPitch } from '../src/sim/combat/arrows.ts';
import { ARROW, BOLT, SPELL } from '../src/sim/data.ts';
import { DT } from '../src/sim/constants.ts';
import { hitRate } from './medir-arco.ts';

const arrow = { speed: ARROW.speedMax, gravity: ARROW.gravity, zero: ARROW.zero };
const bolt = { speed: BOLT.speed, gravity: BOLT.gravity, zero: BOLT.zero };
const ember = { speed: SPELL.ember.speed, gravity: 0, zero: 0 };

/** Voa o projétil como a sim (velocidade cai, depois anda) mirando o ponto como bowAimAt; devolve altura e tempo
 *  quando ele chega à distância horizontal do ponto. */
function fly(b: typeof arrow, m: { x: number; y: number; z: number }, p: { x: number; y: number; z: number }) {
  const hx = Math.hypot(p.x - m.x, p.z - m.z), hy = p.y - m.y;
  let pitch = Math.atan2(hy, hx);
  if (b.gravity > 0) { const z = Math.min(hx, b.zero); pitch = lobPitch(b.speed, b.gravity, z, hy * z / hx); }
  let x = 0, y = 0, vx = b.speed * Math.cos(pitch), vy = b.speed * Math.sin(pitch), t = 0;
  while (x < hx) {
    vy -= b.gravity * DT;
    const nx = x + vx * DT, ny = y + vy * DT;
    if (nx >= hx) { const f = (hx - x) / (nx - x); return { y: m.y + y + (ny - y) * f, t: t + DT * f }; }
    x = nx; y = ny; t += DT;
  }
  return { y: m.y + y, t };
}

describe('antecipação: a conta', () => {
  const m = { x: 0, y: 1.4, z: 0 };
  it('alvo parado dentro do zero: mira no peito, sem desvio', () => {
    const o = solveLead(m.x, m.y, m.z, 0, 1.2, 25, 0, 0, arrow, leadAim0());
    expect(o.off).toBeLessThan(1e-6);
    expect(o.x).toBeCloseTo(0); expect(o.z).toBeCloseTo(25); expect(o.y).toBeCloseTo(1.2);
    expect(o.t).toBeGreaterThan(25 / ARROW.speedMax * 0.99);
  });

  for (const [name, b] of [['flecha', arrow], ['virote', bolt], ['brasa', ember]] as const) {
    for (const [dist, vx, vz] of [[15, 1.75, 0], [25, -4.3, 0], [40, 4.3, 0], [25, 3, -2], [30, 0, 4]]) {
      it(`${name}: alvo a ${dist} m andando (${vx}, ${vz}) m/s: o projétil chega onde o alvo estará`, () => {
        const ty = 1.2, tz = dist;
        const o = solveLead(m.x, m.y, m.z, 0, ty, tz, vx, vz, b, leadAim0());
        // o ponto é onde o alvo estará depois do voo (mais o passo de soltar o clique)
        expect(o.x).toBeCloseTo(vx * (o.t + LEAD_LAG), 3);
        expect(o.z).toBeCloseTo(tz + vz * (o.t + LEAD_LAG), 3);
        // voando como a sim até lá: na altura do peito e no tempo previsto
        const f = fly(b, m, o);
        expect(Math.abs(f.y - ty)).toBeLessThan(0.03);
        expect(Math.abs(f.t - o.t)).toBeLessThan(DT);
        // desvio = quanto o alvo anda no voo
        expect(o.off).toBeCloseTo(Math.hypot(vx, vz) * (o.t + LEAD_LAG), 2);
      });
    }
  }

  it('além do zero a marca sobe o que falta da queda (a flecha chega no peito)', () => {
    for (const d of [50, 60, 80]) {
      const o = solveLead(m.x, m.y, m.z, 0, 1.2, d, 0, 0, arrow, leadAim0());
      expect(o.y, `${d} m`).toBeGreaterThan(1.4);
      expect(Math.abs(fly(arrow, m, o).y - 1.2), `${d} m`).toBeLessThan(0.03);
    }
    // e anda junto com o alvo
    const o = solveLead(m.x, m.y, m.z, 0, 1.2, 60, 1.75, 0, arrow, leadAim0());
    expect(o.x).toBeGreaterThan(1.5);
    expect(Math.abs(fly(arrow, m, o).y - 1.2)).toBeLessThan(0.03);
  });

  it('brasa além do alcance: marca como longe demais', () => {
    const range = SPELL.ember.speed * SPELL.ember.life;
    expect(solveLead(m.x, m.y, m.z, 0, 1.2, range - 3, 0, 0, ember, leadAim0(), SPELL.ember.life).far).toBe(false);
    expect(solveLead(m.x, m.y, m.z, 0, 1.2, range + 3, 0, 0, ember, leadAim0(), SPELL.ember.life).far).toBe(true);
  });

  it('profundidade: na marca converge nela; longe dela ou atrás de parede, a do raio', () => {
    const p = { x: 2, y: 1.2, z: 30 };
    const l = Math.hypot(2, 0.2, 30), d = { x: 2 / l, y: -0.2 / l, z: 30 / l };
    expect(leadDepth(0, 1.4, 0, d.x, d.y, d.z, p, 140)).toBeCloseTo(l, 3);
    // rente (20 cm): ainda na marca
    expect(leadDepth(0, 1.4, 0, d.x, d.y, d.z, { x: 2.2, y: 1.2, z: 30 }, 140)).toBeCloseTo(l, 1);
    // 3 m ao lado: o raio segue
    expect(leadDepth(0, 1.4, 0, d.x, d.y, d.z, { x: 5, y: 1.2, z: 30 }, 140)).toBe(140);
    // parede no caminho (o raio parou antes): a parede
    expect(leadDepth(0, 1.4, 0, d.x, d.y, d.z, p, 12)).toBe(12);
  });
});

describe('antecipação: mirando na marca', () => {
  const N = 6;
  it('arco a 25 m, alvo andando de lado: no peito erra tudo; na marca acerta', async () => {
    expect((await hitRate({ dist: 25, walk: true }, 3)).wound).toBe(0);
    expect((await hitRate({ dist: 25, walk: true, mark: true }, N)).wound).toBeGreaterThanOrEqual(5 / 6);
  });
  it('alvo correndo de lado (~4 m/s): arco a 15 m, besta a 25 m e brasa a 40 m na marca acertam', async () => {
    expect((await hitRate({ dist: 15, run: true }, 3)).wound).toBe(0);
    expect((await hitRate({ dist: 15, run: true, mark: true }, N)).wound).toBeGreaterThanOrEqual(5 / 6);
    expect((await hitRate({ dist: 25, run: true, mark: true, cls: 'crossbowman' }, N)).wound).toBeGreaterThanOrEqual(5 / 6);
    expect((await hitRate({ dist: 40, run: true, mark: true, cls: 'sorcerer' }, 4)).wound).toBe(1);
  });
  it('montado (parado) no arco: a 25 m, alvo andando, na marca acerta', async () => {
    expect((await hitRate({ dist: 25, walk: true, mark: true, mounted: true }, N)).wound).toBeGreaterThanOrEqual(5 / 6);
  });
});
