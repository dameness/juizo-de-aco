import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Sim } from '../src/sim/sim';

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

describe('fundação', () => {
  it('src/sim não importa three.js nem APIs do DOM', () => {
    for (const f of walk('src/sim').filter((f) => f.endsWith('.ts'))) {
      const src = readFileSync(f, 'utf8');
      expect(src, f).not.toMatch(/from ['"]three/);
      expect(src, f).not.toMatch(/\bdocument\.|\bwindow\.|Math\.random/);
    }
  });

  it('src/sim e src/game usam a matemática determinística (DM), igual em qualquer navegador', () => {
    const files = [...walk('src/sim'), ...walk('src/game')].filter((f) => f.endsWith('.ts') && !f.endsWith('dmath.ts'));
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      expect(src, f).not.toMatch(/Math\.(sin|cos|tan|asin|acos|atan|atan2|exp|log|pow|hypot|cbrt|expm1|log1p|sinh|cosh|tanh)\(|[^/*]\*\*[^/*]/);
    }
  });

  it('DM confere com Math dentro de 1e-15', async () => {
    const { DM } = await import('../src/sim/dmath.ts');
    let s = 7;
    const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 5000; i++) {
      const x = (rnd() - 0.5) * 400, y = (rnd() - 0.5) * 8, p = rnd() * 30;
      const near = (a: number, b: number) => Math.abs(a - b) <= 1e-15 * Math.max(1, Math.abs(b));
      expect(near(DM.sin(x), Math.sin(x))).toBe(true);
      expect(near(DM.cos(x), Math.cos(x))).toBe(true);
      expect(near(DM.atan2(y, x), Math.atan2(y, x))).toBe(true);
      expect(near(DM.acos(y / 8), Math.acos(y / 8))).toBe(true);
      expect(near(DM.exp(y * 4), Math.exp(y * 4))).toBe(true);
      expect(near(DM.pow(p, y / 3), Math.pow(p, y / 3))).toBe(true);
    }
  });

  it('Jolt carrega e a sim dá passos', async () => {
    const sim = await Sim.create({ seed: 1, mode: 'sandbox', testProps: 6 });
    for (let i = 0; i < 120; i++) sim.step();
    expect(sim.tick).toBe(120);
    for (const p of sim.props) {
      expect(Number.isFinite(p.pos.y)).toBe(true);
      expect(p.pos.y).toBeGreaterThan(-0.1);
    }
    sim.dispose();
  });

  it('caixas do campo livre nascem no chão, longe de quem nasce (nada cai na frente do jogador)', async () => {
    const sim = await Sim.create({ seed: 3, mode: 'sandbox', testProps: 8 });
    const y0 = sim.props.map((p) => p.pos.y);
    for (const p of sim.props) {
      expect(p.pos.y - p.half.y).toBeLessThan(0.1);
      // os cavaleiros nascem em (0, ±2): as caixas ficam a mais de 2 m da linha entre eles
      expect(Math.abs(p.pos.x)).toBeGreaterThan(2.4);
    }
    for (let i = 0; i < 60; i++) sim.step();
    sim.props.forEach((p, i) => expect(Math.abs(p.pos.y - y0[i])).toBeLessThan(0.05));
    sim.dispose();
  });

  it('mesmo seed, mesmo estado', async () => {
    const run = async () => {
      const sim = await Sim.create({ seed: 42, mode: 'sandbox', testProps: 8 });
      for (let i = 0; i < 300; i++) sim.step();
      const h = sim.stateHash();
      sim.dispose();
      return h;
    };
    expect(await run()).toBe(await run());
  });
});
