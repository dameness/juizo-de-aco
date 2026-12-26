// Luz e cenário só do render, mas que decidem o que se vê na luta: a serra desenhada não pode mudar o chão onde se anda, a
// sombra assada tem de cair do lado certo, e as tochas de cada canto do pátio têm de ser as que o iluminam.
import { describe, expect, it } from 'vitest';
import { valleyTerrain, valleyWorld } from '../src/sim/world/valley.ts';
import { courtyardWorld } from '../src/sim/world/arenas.ts';
import { heightAt } from '../src/sim/world/terrain.ts';
import type { StaticBox, WorldDef } from '../src/sim/world/types.ts';
import { PEAK_FROM, dressPeaks } from '../src/render/peaks.ts';
import { bakeArea, bakeLight, lightReaches, rasterize, sampleBake, torchFalloff, torchRange } from '../src/render/lightbake.ts';
import { PRESETS, PRESET_ORDER } from '../src/render/presets.ts';

/** Direção do sol do vale (environment.ts): atrás do norte-oeste, baixo. */
const sun = (deg: number) => { const a = Math.atan2(-25, -40), e = (deg * Math.PI) / 180; return { x: Math.cos(a) * Math.cos(e), y: Math.sin(e), z: Math.sin(a) * Math.cos(e) }; };

describe('serra desenhada', () => {
  it('onde dá para chegar andando (até 50°), o chão visto é o da sim', () => {
    for (const seed of [1, 3, 7]) {
      const t = valleyTerrain(seed), v = dressPeaks(t, -25, -40, seed), n = t.res, c = t.size / (n - 1), H = t.heights;
      const steep = (k: number) => Math.hypot(H[k + 1] - H[k - 1], H[k + n] - H[k - n]) / (2 * c) > 1.19;
      const seen = new Uint8Array(n * n), q = [(n >> 1) * n + (n >> 1)];
      seen[q[0]] = 1;
      let worst = 0, cells = 0;
      while (q.length) {
        const k = q.pop()!;
        worst = Math.max(worst, Math.abs(v.heights[k] - H[k])); cells++;
        for (const m of [k + 1, k - 1, k + n, k - n]) {
          const i = m % n, j = Math.floor(m / n);
          if (i < 1 || j < 1 || i > n - 2 || j > n - 2 || seen[m] || steep(m)) continue;
          seen[m] = 1; q.push(m);
        }
      }
      expect(cells).toBeGreaterThan(20_000);
      expect(worst).toBeLessThan(0.15);
      // e a borda virou serra de verdade
      let top = 0;
      for (const h of v.heights) top = Math.max(top, h);
      expect(top).toBeGreaterThan(120);
    }
  });
  it('não mexe no terreno da sim (devolve cópia) e só muda acima da altura combinada', () => {
    const t = valleyTerrain(2), before = new Float32Array(t.heights), v = dressPeaks(t, -25, -40, 2);
    expect(t.heights).toEqual(before);
    for (let k = 0; k < before.length; k += 3) if (before[k] <= PEAK_FROM) expect(v.heights[k]).toBe(before[k]);
  });
});

const box = (x: number, y: number, z: number, hx: number, hy: number, hz: number): StaticBox => ({ pos: { x, y, z }, half: { x: hx, y: hy, z: hz }, rot: { x: 0, y: 0, z: 0, w: 1 }, mat: 'stone', tag: 'wall' } as unknown as StaticBox);

describe('luz assada', () => {
  it('muro faz sombra do lado oposto ao sol, do comprimento certo, e escurece o canto', () => {
    // muro de 3 m de altura ao longo do x; sol a 45° vindo de −z
    const w = { name: 'teste', size: 40, statics: [box(0, -0.5, 0, 20, 0.5, 20), box(0, 1.5, 0, 10, 1.5, 0.3)], lights: [], spawns: [] } as unknown as WorldDef;
    const { map } = bakeLight(w, { x: 0, y: Math.SQRT1_2, z: -Math.SQRT1_2 }, { res: 256 });
    expect(sampleBake(map, 0, 1.5).vis).toBeLessThan(0.1);
    expect(sampleBake(map, 0, 2.6).vis).toBeLessThan(0.35);
    expect(sampleBake(map, 0, 5).vis).toBeGreaterThan(0.99);
    expect(sampleBake(map, 0, -2).vis).toBeGreaterThan(0.99);
    // a 2 m do muro, a luz do sol volta acima de ~1 m (o que decide a sombra em gente e em outra parede)
    const top = sampleBake(map, 0, 2.3).top;
    expect(top).toBeGreaterThan(0.4); expect(top).toBeLessThan(1.6);
    // pé do muro enxerga menos céu que o campo aberto
    expect(sampleBake(map, 0, -0.7).ao).toBeLessThan(sampleBake(map, 0, -9).ao - 0.15);
  });

  it('pátio: há chão no sol e na sombra, e cada tocha ilumina onde a luz dela chega', () => {
    const w = courtyardWorld(), { map, grid } = bakeLight(w, sun(47), { res: 256 });
    let lit = 0, dark = 0;
    for (let x = -9; x <= 9; x += 1) for (let z = -9; z <= 9; z += 1) { const v = sampleBake(map, x, z).vis; if (v > 0.8) lit++; else if (v < 0.2) dark++; }
    expect(lit).toBeGreaterThan(60);
    expect(dark).toBeGreaterThan(30);
    const a = bakeArea(w, 256), occ = rasterize(w, a), c = grid.size / grid.res;
    w.lights.forEach((l, i) => {
      if (l.kind === 'window') return; // a janela é fraca e alta: entra no clarão espalhado
      // na célula embaixo da própria tocha ela é uma das três (a parede em que ela está pode comer o ponto exato)
      let found = false;
      for (let dj = -2; dj <= 2 && !found; dj++) for (let di = -2; di <= 2 && !found; di++) {
        const gx = Math.floor((l.pos.x - grid.x0) / c) + di, gz = Math.floor((l.pos.z - grid.z0) / c) + dj, k = (gz * grid.res + gx) * 4;
        found = [0, 1, 2].some((s) => grid.idx[k + s] === i + 1);
      }
      expect(found, `tocha ${i}`).toBe(true);
    });
    expect(w.lights.some((l) => lightReaches(occ, a, l, l.pos.x * 0.5, 1, l.pos.z * 0.5))).toBe(true);
  });

  it('a queda da tocha é suave e zera no alcance', () => {
    for (const I of [4, 12, 40]) {
      const R = torchRange(I);
      let last = Infinity;
      for (let d = 0.5; d < R; d += 0.25) { const f = torchFalloff(I, d * d); expect(f).toBeLessThanOrEqual(last); last = f; }
      expect(torchFalloff(I, R * R)).toBeLessThan(0.02 * torchFalloff(I, 1));
    }
  });

  it('vale inteiro assa em menos de ~3 s (roda no carregamento da partida)', () => {
    const w = valleyWorld(3), t0 = performance.now();
    const { map } = bakeLight(w, sun(27));
    expect(performance.now() - t0).toBeLessThan(3000);
    // chão do castelo recebe sol em algum lugar e sombra em outro
    const s = [-30, -15, 0, 15, 30].flatMap((x) => [120, 140, 160].map((z) => sampleBake(map, x, z).vis));
    expect(Math.max(...s)).toBeGreaterThan(0.8);
    expect(heightAt(w.terrain!, 0, 0)).toBeLessThan(PEAK_FROM);
  });
});

describe('presets', () => {
  it('os leves (os que rodam em GPU integrada) desenham a cena pequena, com uma sombra só e nenhum passo de tela cheia a mais', () => {
    for (const n of ['minimo', 'baixo'] as const) {
      const p = PRESETS[n];
      expect(p.lite).toBe(true);
      expect(p.shadowCascades).toBe(1); expect(p.staticShadows).toBe(false);
      expect(p.maxPointLights).toBe(0);
      expect([p.ao, p.aa]).toEqual(['none', 'none']);
      expect(p.bloom || p.ssr || p.godrays || p.motionBlur || p.dof).toBe(false);
      expect(p.outputScale!).toBeGreaterThan(p.renderScale);
    }
    expect(PRESETS.minimo.renderScale).toBeLessThan(PRESETS.baixo.renderScale);
    for (const n of PRESET_ORDER.slice(2)) expect(PRESETS[n].lite).toBeFalsy();
  });
});
