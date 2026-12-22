// Correndo a pé com arma de duas mãos, o cabo e a lâmina não atravessam as coxas (o eixo da arma física, da mão
// direita, contra as cápsulas das coxas mais a folga da armadura desenhada). Antes o pomo do montante e o cabo da
// lança passavam ~30 cm por dentro da coxa direita em 3 de cada 4 quadros. Medição completa (contra a malha
// desenhada): MEDIR=1 npx vitest run tests/vestes-medir.test.ts
import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim.ts';
import { BTN, neutralInput } from '../src/sim/input.ts';
import { flatWorld } from '../src/sim/world/arenas.ts';
import { B, BONES, GRIP_LOCAL } from '../src/sim/skeleton.ts';
import { BLADE_START } from '../src/sim/knight/ragdoll.ts';
import { WEAPONS } from '../src/sim/data.ts';
import { qRot, segSegDistSq, v3, vAdd, type V3 } from '../src/sim/math.ts';
import type { Knight } from '../src/sim/knight/knight.ts';

/** folga da armadura desenhada além da cápsula física da coxa (m) */
const SHELL = 0.04;

function weaponSeg(k: Knight, a: V3, b: V3) {
  const w = k.eq.swords[k.eq.active]!, wt = WEAPONS[w.type];
  const H = B.HandR, q = k.body.rot[H], o = k.body.pos[H];
  const l = v3(GRIP_LOCAL.x, GRIP_LOCAL.y, GRIP_LOCAL.z - wt.gripLength);
  vAdd(a, qRot(a, q, l), o);
  l.z = GRIP_LOCAL.z + BLADE_START + wt.bladeLength;
  vAdd(b, qRot(b, q, l), o);
}

/** fração dos quadros correndo em que a arma entra na coxa (cápsula + SHELL) e a maior entrada (m) */
async function run(cls: string, keep: boolean) {
  const sim = await Sim.create({ seed: 3, mode: 'sandbox', world: flatWorld() });
  const k = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, cls, 'V');
  const f = neutralInput(0);
  const a = v3(), b = v3(), ca = v3(), cb = v3(), st = { s: 0, t: 0 };
  let n = 0, hit = 0, worst = 0;
  for (let i = 0; i < 240; i++) {
    f.moveZ = 1; f.buttons = BTN.SPRINT;
    if (!keep) k.restT = -1e3;
    sim.step([f]);
    if (i < 60) continue;
    weaponSeg(k, a, b);
    let pen = 0;
    for (const bone of [B.ThighR, B.ThighL]) {
      const bd = BONES[bone], q = k.body.rot[bone], o = k.body.pos[bone];
      vAdd(ca, qRot(ca, q, bd.capA), o); vAdd(cb, qRot(cb, q, bd.capB), o);
      const R = bd.radius + SHELL;
      pen = Math.max(pen, R - Math.sqrt(segSegDistSq(a, b, ca, cb, st)));
    }
    n++;
    if (pen > 0.02) hit++;
    worst = Math.max(worst, pen);
  }
  sim.dispose();
  return { frac: hit / n, worst };
}

describe('arma correndo', () => {
  for (const cls of ['duelist', 'brute', 'spearman']) {
    it(`${cls}: cabo e lâmina contornam as coxas`, async () => {
      const r = await run(cls, true);
      // 10–15% hoje (sem o contorno: 100%); o resto são quadros soltos da passada
      expect(r.frac).toBeLessThan(0.25);
    });
  }
  it('sem o contorno a arma atravessa a coxa (o teste mede o que deve)', async () => {
    const r = await run('brute', false);
    expect(r.frac).toBeGreaterThan(0.5);
  });
});
