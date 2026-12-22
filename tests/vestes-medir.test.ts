// Tabela arma × roupa por classe e ação (só com MEDIR=1): quanto do tempo o eixo da arma atravessa o próprio corpo e
// onde. Ex.: MEDIR=1 npx vitest run tests/vestes-medir.test.ts   (CLASSES=mail,spearman ACOES=correndo,guarda)
import { it, vi } from 'vitest';
import * as THREE from 'three/webgpu';
vi.mock('../src/render/materials.ts', async (orig) => ({
  ...(await orig<object>()),
  matSet: () => ({ map: new THREE.Texture(), normalMap: new THREE.Texture(), orm: new THREE.Texture() }),
}));

// o escudo pinta a face num canvas: aqui basta um contexto que aceita tudo
const noop: object = new Proxy(function () {}, { get: (_t, k) => (k === Symbol.toPrimitive ? () => 0 : noop), apply: () => noop, set: () => true });
(globalThis as { document?: unknown }).document ??= { createElement: () => ({ width: 0, height: 0, getContext: () => noop }) };

it.skipIf(!process.env.MEDIR)('mede arma × roupa', async () => {
  const { KnightsView } = await import('../src/render/knight/view.ts');
  const { Sim } = await import('../src/sim/sim.ts');
  const { flatWorld } = await import('../src/sim/world/arenas.ts');
  const { BTN } = await import('../src/sim/input.ts');
  const { makeWeapon } = await import('../src/sim/knight/equipment.ts');
  const { survey, boneName } = await import('./lib/vestes.ts');
  const classes = (process.env.CLASSES ?? 'gambeson,mail,duelist,fullplate,brute,axeman,maceman,spearman,buckler,shieldbearer').split(',');
  const only = process.env.ACOES?.split(',');
  const extra = process.env.ARMA as Parameters<typeof makeWeapon>[0] | undefined;
  const lines: string[] = [];
  for (const cls of classes) {
    const sim = await Sim.create({ seed: 3, mode: 'sandbox', world: flatWorld() });
    const k = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, cls, 'V');
    if (extra) { k.eq.swords[0] = makeWeapon(extra); k.eq.active = 0; }
    const view = new KnightsView(new THREE.Scene());
    const res = survey(sim, view, k, BTN as unknown as Record<string, number>, 3, only);
    for (const r of res) {
      const w = [...r.worst.values()].sort((a, b) => b.depth - a.depth).slice(0, 3).map((c) => `${boneName(c.bone)}/${c.mat} ${(c.depth * 100).toFixed(0)}cm@${(c.at * 100).toFixed(0)}`).join(', ');
      lines.push(`${cls.padEnd(13)} ${r.action.padEnd(15)} ${(r.frac * 100).toFixed(0).padStart(3)}%  ${w}`);
    }
    sim.dispose?.();
  }
  process.stderr.write(`\n${lines.join('\n')}\n`);
}, 600_000);
