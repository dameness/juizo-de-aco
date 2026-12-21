// Desenho de conferência (só com SVG=1): silhueta lateral e frontal do cavaleiro num quadro de uma ação, a arma em
// vermelho. Ex.: SVG=1 CLASSE=duelist ACAO=parado T=60 npx vitest run tests/vestes-svg.test.ts  -> shots/vestes-*.svg
import { it, vi } from 'vitest';
import * as THREE from 'three/webgpu';
import { writeFileSync, mkdirSync } from 'node:fs';
vi.mock('../src/render/materials.ts', async (orig) => ({
  ...(await orig<object>()),
  matSet: () => ({ map: new THREE.Texture(), normalMap: new THREE.Texture(), orm: new THREE.Texture() }),
}));
const noop: object = new Proxy(function () {}, { get: (_t, k) => (k === Symbol.toPrimitive ? () => 0 : noop), apply: () => noop, set: () => true });
(globalThis as { document?: unknown }).document ??= { createElement: () => ({ width: 0, height: 0, getContext: () => noop }) };

it.skipIf(!process.env.SVG)('desenha', async () => {
  const { KnightsView } = await import('../src/render/knight/view.ts');
  const { Sim } = await import('../src/sim/sim.ts');
  const { flatWorld } = await import('../src/sim/world/arenas.ts');
  const { BTN, neutralInput } = await import('../src/sim/input.ts');
  const { actions, visualOf, weaponCrossings, boneName } = await import('./lib/vestes.ts');
  const { BONE_COUNT } = await import('../src/sim/skeleton.ts');
  const cls = process.env.CLASSE ?? 'duelist', act = actions(BTN as unknown as Record<string, number>).find((a) => a.name === (process.env.ACAO ?? 'parado'))!;
  const T = (process.env.T ?? '60').split(',').map(Number);
  const sim = await Sim.create({ seed: 3, mode: 'sandbox', world: flatWorld() });
  const k = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, cls, 'V');
  const view = new KnightsView(new THREE.Scene());
  const f = neutralInput(0);
  mkdirSync('shots', { recursive: true });
  const colors: Record<string, string> = { plate: '#9aa', mail: '#778', cloth: '#a86', leather: '#644', skin: '#dbb', dark: '#222', brass: '#cb6', trim: '#555' };
  for (let t = 0; t <= Math.max(...T); t++) {
    f.moveX = f.moveZ = f.buttons = f.pitch = 0; f.yaw = k.yaw; act.input(t, f as never); sim.step([f]);
    if (!T.includes(t)) continue;
    view.sync(sim, 1);
    const v = visualOf(view, k); v.root.updateMatrixWorld(true);
    const cs = weaponCrossings(view, k);
    // duas vistas: lateral (z para a direita) e frontal (x)
    const parts: string[] = [];
    const W = 420, S = 200, p = new THREE.Vector3();
    for (const [vi, hz] of [[0, 'z'], [1, 'x']] as const) {
      const ox = vi * W + W / 2, oy = 440;
      const tris: { d: number; s: string }[] = [];
      for (let mi = 0; mi < v.meshes.length; mi++) {
        const m = v.meshes[mi] as THREE.SkinnedMesh, g = m.geometry, idx = g.getIndex()!, si = g.getAttribute('skinIndex');
        const P: THREE.Vector3[] = [];
        for (let i = 0; i < g.getAttribute('position').count; i++) { m.getVertexPosition(i, p); P.push(p.clone().applyMatrix4(m.matrixWorld)); }
        const mat = String(v.bases[mi].mat);
        for (let i = 0; i < idx.count; i += 3) {
          const a = P[idx.getX(i)], b = P[idx.getX(i + 1)], c = P[idx.getX(i + 2)];
          const weap = si.getX(idx.getX(i)) === BONE_COUNT;
          const X = (q: THREE.Vector3) => (ox + (hz === 'z' ? q.z - k.pos.z : -(q.x - k.pos.x)) * S).toFixed(1);
          const Y = (q: THREE.Vector3) => (oy - (q.y - k.pos.y) * S).toFixed(1);
          const depth = hz === 'z' ? -(a.x + b.x + c.x) : (a.z + b.z + c.z);
          tris.push({ d: weap ? 1e9 : depth, s: `<polygon points="${X(a)},${Y(a)} ${X(b)},${Y(b)} ${X(c)},${Y(c)}" fill="${weap ? '#e22' : colors[mat] ?? '#888'}" fill-opacity="${weap ? 0.9 : 0.55}"/>` });
        }
      }
      tris.sort((a, b) => a.d - b.d);
      parts.push(...tris.map((t) => t.s));
    }
    const label = `${cls} ${act.name} t=${t}: ${cs.map((c) => `${boneName(c.bone)}/${c.mat} ${(c.depth * 100).toFixed(0)}cm@${(c.at * 100).toFixed(0)}`).join(', ')}`;
    writeFileSync(`shots/vestes-${cls}-${act.name.replace(/ /g, '_')}-${t}.svg`,
      `<svg xmlns="http://www.w3.org/2000/svg" width="${2 * W}" height="520" style="background:#fff"><text x="8" y="16" font-size="13">${label}</text>${parts.join('')}</svg>`);
  }
}, 120_000);
