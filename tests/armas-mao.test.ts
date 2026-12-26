// Arma na mão: depois de trocar de arma (slot, saque, adaga, arco, execução) ela continua presa ao pulso e apontando para onde a
// animação manda. Antes, trocar adaga por lança deixava o pulso esticado ~45 cm (inércia/forma da arma anterior) e o
// cotovelo/antebraço davam meia volta num quadro no fim da preparação do golpe: a arma aparecia invertida na mão.
import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim.ts';
import { BTN, neutralInput } from '../src/sim/input.ts';
import { flatWorld } from '../src/sim/world/arenas.ts';
import { makeWeapon } from '../src/sim/knight/equipment.ts';
import { BONES, B } from '../src/sim/skeleton.ts';
import { qRot } from '../src/sim/math.ts';
import type { Knight } from '../src/sim/knight/knight.ts';

const Z = { x: 0, y: 0, z: 1 };
/** distância entre a mão e a ponta do antebraço (junta do pulso esticada) */
function wristGap(k: Knight): number {
  const b = k.body, off = qRot({ x: 0, y: 0, z: 0 }, b.rot[B.ForearmR], BONES[B.HandR].offset), f = b.pos[B.ForearmR], h = b.pos[B.HandR];
  return Math.hypot(h.x - f.x - off.x, h.y - f.y - off.y, h.z - f.z - off.z);
}
/** ângulo (graus) entre a direção da lâmina no corpo físico e no fantasma (a animação) */
function bladeDev(k: Knight): number {
  const u = qRot({ x: 0, y: 0, z: 0 }, k.body.rot[B.HandR], Z), w = qRot({ x: 0, y: 0, z: 0 }, k.ghost.rot[B.HandR], Z);
  return Math.acos(Math.max(-1, Math.min(1, u.x * w.x + u.y * w.y + u.z * w.z))) * 180 / Math.PI;
}

interface Run { gap: number; worst: number; over: number }
/** Golpeia em ciclo (corte e estocada, mirando alto e baixo) contra um alvo a `vz` m, trocando de arma em `swapAt`. */
async function swing(loadout: string, swap: string | null, opts: { vz?: number; frames?: number; slot?: number } = {}): Promise<Run> {
  const sim = await Sim.create({ seed: 3, mode: 'sandbox', world: flatWorld() });
  const a = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, loadout, 'A');
  sim.addKnight({ x: 0, y: 0, z: opts.vz ?? 2.2 }, Math.PI, 'gambeson', 'V');
  const r: Run = { gap: 0, worst: 0, over: 0 };
  for (let i = 0; i < (opts.frames ?? 420); i++) {
    if (i === 40 && swap) {
      if (opts.slot === 2) a.selectWeapon(2);
      else { a.eq.swords[1] = makeWeapon(swap as never); a.selectWeapon(1); }
    }
    const inp = neutralInput(0);
    const ph = i % 70;
    if (i > 60) { if (ph < 30) inp.buttons |= BTN.ATTACK; if (ph > 40 && ph < 46) inp.buttons |= BTN.THRUST; }
    inp.pitch = Math.sin(i * 0.05) * 0.5;
    sim.step([inp, neutralInput(Math.PI)]);
    if (i < 70) continue;
    r.gap = Math.max(r.gap, wristGap(a));
    const d = bladeDev(a);
    r.worst = Math.max(r.worst, d);
    if (d > 90) r.over++;
  }
  sim.dispose();
  return r;
}

describe('arma na mão', () => {
  it('trocar de arma não solta o pulso nem inverte a arma (sem ninguém na frente)', async () => {
    for (const [lo, sw] of [['gambeson', 'spear'], ['axeman', 'spear'], ['spearman', 'arming'], ['gambeson', 'montante'], ['spearman', null], ['maceman', null]] as const) {
      const r = await swing(lo, sw, { vz: 30 });
      // pulso: antes 13–47 cm depois da troca (a lança, comprida, estica ~7 cm mesmo de saída)
      expect(r.gap, `${lo}→${sw} pulso`).toBeLessThan(0.1);
      // lâmina invertida (>90° do que a animação pede): antes 20–120 quadros em 6 s, até 180°
      expect(r.over, `${lo}→${sw} quadros invertidos`).toBe(0);
      expect(r.worst, `${lo}→${sw} pior desvio`).toBeLessThan(90);
    }
  }, 120_000);

  it('golpeando um alvo de perto a arma continua presa à mão', async () => {
    for (const [lo, sw] of [['gambeson', 'spear'], ['duelist', null], ['brute', null]] as const) {
      const r = await swing(lo, sw);
      expect(r.gap, `${lo}→${sw} pulso`).toBeLessThan(0.1);
      expect(r.over, `${lo}→${sw} quadros invertidos`).toBeLessThanOrEqual(3);
    }
  }, 120_000);

  it('adaga (3) e volta, e arco trocado por espada: mão firme', async () => {
    const d = await swing('duelist', 'dagger', { vz: 30, slot: 2 });
    expect(d.gap).toBeLessThan(0.05);
    expect(d.worst).toBeLessThan(90);
    const b = await swing('archer', 'arming', { vz: 30 });
    expect(b.gap).toBeLessThan(0.05);
    expect(b.worst).toBeLessThan(90);
  }, 120_000);

  it('adaga golpeando: a mão não pede giro que o pulso não faz (antes ~70 quadros de 300 com a adaga virada)', async () => {
    const sim = await Sim.create({ seed: 3, mode: 'sandbox', world: flatWorld() });
    const k = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'gambeson', 'A');
    let off = 0;
    for (let i = 0; i < 360; i++) {
      const inp = neutralInput(0);
      if (i % 70 < 30) inp.buttons |= BTN.ATTACK;
      if (i % 70 > 40 && i % 70 < 46) inp.buttons |= BTN.THRUST;
      inp.pitch = Math.sin(i * 0.05) * 0.6;
      sim.step([inp]);
      if (i >= 60 && bladeDev(k) > 60) off++;
    }
    sim.dispose();
    expect(off).toBeLessThan(40);
  }, 60_000);

  it('a cavalo, trocar de arma mantém a arma na mão', async () => {
    const sim = await Sim.create({ seed: 4, mode: 'sandbox', world: flatWorld() });
    const k = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'gambeson', 'A');
    sim.addHorse({ x: 1.2, y: 0, z: 0 }, 0);
    const ik = neutralInput(0);
    for (let i = 0; i < 90; i++) { ik.buttons = i < 2 ? BTN.INTERACT : 0; sim.step([ik]); }
    expect(k.mount).toBe(0);
    let gap = 0, over = 0;
    for (const w of ['spear', 'arming', 'montante']) {
      k.eq.swords[1] = makeWeapon(w as never); k.eq.active = 0; k.selectWeapon(1);
      for (let i = 0; i < 150; i++) {
        ik.buttons = i % 60 < 25 ? BTN.ATTACK : 0; ik.moveZ = 1; ik.pitch = Math.sin(i * 0.05) * 0.4;
        sim.step([ik]);
        if (i < 20) continue;
        gap = Math.max(gap, wristGap(k));
        if (bladeDev(k) > 90) over++;
      }
    }
    sim.dispose();
    expect(gap).toBeLessThan(0.06);
    expect(over).toBe(0);
  }, 120_000);

  it('arco puxado: a corda fica do lado de quem atira (a pé e a cavalo)', async () => {
    // convenção do render (bow.ts): a corda fica no +Y da mão do arco; o -Y (nós dos dedos) aponta para o alvo.
    // Antes a pose punha o -Y para o alvo e o modelo desenhava a corda no -Y: ela ia para a frente do arco.
    for (const mounted of [false, true]) {
      const sim = await Sim.create({ seed: 3, mode: 'sandbox', world: flatWorld() });
      const k = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'archer', 'A');
      if (mounted) sim.mountHorse(k, sim.addHorse({ x: 1.2, y: 0, z: 0 }, 0));
      let n = 0;
      for (let i = 0; i < 260; i++) {
        const inp = neutralInput(0);
        if (i > 40 && i % 100 < 75) inp.buttons |= BTN.ATTACK;
        inp.pitch = Math.sin(i * 0.03) * 0.6;
        sim.step([inp]);
        if (k.combat.act !== 'draw' || k.combat.draw < 0.5) continue;
        const b = k.body, s = qRot({ x: 0, y: 0, z: 0 }, b.rot[B.HandL], { x: 0, y: 1, z: 0 });
        const tx = b.pos[B.HandR].x - b.pos[B.HandL].x, ty = b.pos[B.HandR].y - b.pos[B.HandL].y, tz = b.pos[B.HandR].z - b.pos[B.HandL].z;
        const ang = Math.acos((s.x * tx + s.y * ty + s.z * tz) / Math.hypot(tx, ty, tz)) * 180 / Math.PI;
        n++;
        expect(ang, mounted ? 'a cavalo' : 'a pé').toBeLessThan(35);
      }
      expect(n).toBeGreaterThan(30);
      sim.dispose();
    }
  }, 120_000);

  it('execução: a adaga sai presa à mão e a arma de antes volta firme (antes 16–45 cm fora do pulso)', async () => {
    for (const lo of ['duelist', 'mail', 'spearman']) {
      const sim = await Sim.create({ seed: 5, mode: 'sandbox', world: flatWorld() });
      const a = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, lo, 'A'), v = sim.addKnight({ x: 0, y: 0, z: 1.3 }, Math.PI, 'fullplate', 'V');
      const inp = neutralInput(0), still = neutralInput(Math.PI);
      for (let i = 0; i < 40; i++) sim.step([inp, still]);
      v.fall(3); v.thrown({ x: 0, y: 0, z: 1 }, 0.7);
      for (let i = 0; i < 90; i++) sim.step([inp, still]);
      let frames = 0, gap = 0, after = 0;
      for (let i = 0; i < 180; i++) {
        inp.buttons = i < 2 ? BTN.INTERACT : 0;
        sim.step([inp, still]);
        if (a.combat.act === 'exec') { frames++; gap = Math.max(gap, wristGap(a)); } else if (frames) after = Math.max(after, wristGap(a));
      }
      expect(frames, `${lo}: executou`).toBeGreaterThan(60);
      expect(v.dead, `${lo}: matou`).toBe(true);
      expect(gap, `${lo} pulso na execução`).toBeLessThan(0.1);
      expect(after, `${lo} pulso depois`).toBeLessThan(0.1);
      sim.dispose();
    }
  }, 60_000);
});
