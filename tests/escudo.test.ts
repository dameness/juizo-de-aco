// Escudos: broquel e escudo de escudeiro no braço esquerdo. Não atravessam a perna, param o golpe e a flecha que
// chegam pela face, gastam e racham, e entram no saque do battle royale (vaga própria).
import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim.ts';
import { Match } from '../src/game/match.ts';
import { BTN, neutralInput, type InputFrame } from '../src/sim/input.ts';
import { flatWorld } from '../src/sim/world/arenas.ts';
import type { SimEvent } from '../src/sim/events.ts';
import { B, BONES } from '../src/sim/skeleton.ts';
import { qRot, v3, type V3 } from '../src/sim/math.ts';
import { makeShield, Equipment } from '../src/sim/knight/equipment.ts';
import { fromShield, heaterHalfWidth, HEATER_RC, HEATER_T } from '../src/sim/knight/shield.ts';
import { L_CONT, L_SHIELD, OP_MOVE, OP_OPEN, L_AUTO, packInv } from '../src/sim/br/inv.ts';
import { corpseItems, planTake } from '../src/sim/br/loot.ts';
import { SHIELDS } from '../src/sim/data.ts';

function pointCapsule(p: V3, a: V3, b: V3): number {
  const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
  let t = ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / (abx * abx + aby * aby + abz * abz);
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - a.x - abx * t, p.y - a.y - aby * t, p.z - a.z - abz * t);
}

describe('escudos', () => {
  it('o escudo grande não atravessa as pernas: em pé, andando, trotando, correndo e na guarda', async () => {
    const sim = await Sim.create({ seed: 3, mode: 'sandbox', world: flatWorld() });
    const k = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'shieldbearer', 'A');
    const inp = neutralInput(0);
    const pts: V3[] = [];
    for (let d = 0.3; d <= 0.94; d += 0.04) {
      const w = heaterHalfWidth(0.62, 0.94, d);
      for (let s = -w; s <= w + 1e-6; s += Math.max(0.02, w / 6)) pts.push(v3(-(s * s) / (2 * HEATER_RC) - HEATER_T / 2, s, -d));
    }
    const a = v3(), b = v3(), w = v3();
    for (const [btn, mz] of [[0, 0], [0, 1], [BTN.JOG, 1], [BTN.SPRINT, 1], [BTN.GUARD, 0], [BTN.GUARD, 1]]) {
      let worst = 9;
      for (let i = 0; i < 200; i++) {
        inp.buttons = btn; inp.moveZ = mz;
        sim.step([inp]);
        if (i < 50) continue;
        for (const p of pts) {
          fromShield(w, 'heater', k.body.pos[B.HandL], k.body.rot[B.HandL], p);
          for (const bn of [B.ThighL, B.ShinL, B.ThighR, B.ShinR]) {
            const bd = BONES[bn], bp = k.body.pos[bn], br = k.body.rot[bn];
            qRot(a, br, bd.capA); a.x += bp.x; a.y += bp.y; a.z += bp.z;
            qRot(b, br, bd.capB); b.x += bp.x; b.y += bp.y; b.z += bp.z;
            worst = Math.min(worst, pointCapsule(w, a, b) - bd.radius);
          }
        }
      }
      // folga além da superfície da perna (a perneira de malha/placa fica nos ~3 cm)
      expect(worst, `botões ${btn} andando ${mz}`).toBeGreaterThan(0.03);
    }
    sim.dispose();
  }, 60000);

  it('na guarda, o golpe que vem pela frente para no escudo (sem dano); o escudo gasta', async () => {
    for (const lo of ['shieldbearer', 'buckler']) {
      let blocks = 0, hits = 0;
      const sim = await Sim.create({ seed: 2, mode: 'sandbox', world: flatWorld() });
      const a = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'duelist', 'A');
      const v = sim.addKnight({ x: 0, y: 0, z: 1.5 }, Math.PI, lo, 'V');
      const ia = neutralInput(0), iv = neutralInput(Math.PI);
      for (let i = 0; i < 60; i++) sim.step([ia, iv]);
      const full = v.eq.shield!.integrity;
      for (let i = 0; i < 60 * 12; i++) {
        ia.buttons = i % 70 < 2 ? BTN.ATTACK : 0; ia.pitch = [0.3, 0, -0.3][((i / 70) | 0) % 3];
        iv.buttons = BTN.GUARD;
        sim.step([ia, iv]);
        for (const e of sim.events) {
          if (e.type === 'clash' && e.shield && e.blocker === v.id) blocks++;
          if (e.type === 'hit' && e.victim === v.id) hits++;
        }
      }
      expect(blocks, lo).toBeGreaterThan(0);
      expect(hits, lo).toBe(0);
      expect(v.eq.shield!.integrity, lo).toBeLessThan(full);
      sim.dispose();
    }
  }, 60000);

  it('flecha de frente crava no escudo grande e não fere', async () => {
    const sim = await Sim.create({ seed: 3, mode: 'sandbox', world: flatWorld() });
    const a = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'archer', 'A');
    const v = sim.addKnight({ x: 0, y: 0, z: 9 }, Math.PI, 'shieldbearer', 'V');
    const ia = neutralInput(0), iv = neutralInput(Math.PI);
    iv.buttons = BTN.GUARD;
    for (let i = 0; i < 60; i++) sim.step([ia, iv]);
    const ev: SimEvent[] = [];
    const run = (n: number, f: (inp: InputFrame) => void) => { for (let i = 0; i < n; i++) { f(ia); sim.step([ia, iv]); ev.push(...sim.events); } };
    for (let s = 0; s < 3; s++) {
      run(60, (inp) => { inp.buttons = BTN.ATTACK; inp.pitch = -0.02; });
      run(60, (inp) => { inp.buttons = 0; });
    }
    expect(ev.filter((e) => e.type === 'arrowShot').length).toBe(3);
    expect(ev.filter((e) => e.type === 'arrowStick' && e.what === 'shield').length).toBeGreaterThan(0);
    expect(ev.filter((e) => e.type === 'hit' && e.victim === v.id).length).toBe(0);
    sim.dispose();
  }, 60000);

  it('sem integridade o escudo racha e cai do braço; o peso volta', async () => {
    const sim = await Sim.create({ seed: 3, mode: 'sandbox', world: flatWorld() });
    const v = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'shieldbearer', 'V');
    const w0 = v.weight;
    for (let i = 0; i < 10; i++) sim.step([neutralInput(0)]);
    expect(v.anim.shield).toBe(2);
    expect(v.wearShield(SHIELDS.heater.integrity + 1, v.pos)).toBe(true);
    expect(v.eq.shield).toBe(null);
    expect(v.weight).toBeLessThan(w0);
    expect(sim.events.some((e) => e.type === 'shieldBreak')).toBe(true);
    for (let i = 0; i < 10; i++) sim.step([neutralInput(0)]);
    expect(v.anim.shield).toBe(0);
    sim.dispose();
  });

  it('com arma de duas mãos o escudo sai do braço; a de mão e meia fica de uma mão', async () => {
    const e = Equipment.fromLoadout('brute');
    expect(e.shield).toBe(null);
    const sim = await Sim.create({ seed: 3, mode: 'sandbox', world: flatWorld() });
    const k = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'brute', 'A');
    k.eq.shield = makeShield('heater');
    k.onShieldChanged();
    for (let i = 0; i < 10; i++) sim.step([neutralInput(0)]);
    expect(k.shieldOnArm()).toBe(null);
    expect(k.anim.shield).toBe(0);
    sim.dispose();
  });

  it('battle royale: o escudo vai para a vaga própria, o morto o deixa no corpo e o bot quer um melhor', async () => {
    const m = await Match.create({ mode: 'br', seed: 5, loadout: 'gambeson', foe: 'gambeson', difficulty: 'cavaleiro', ai: 'idle', count: 2 });
    const sim = m.sim, br = sim.br!, p = m.player!;
    const c = br.containers.find((x) => x.kind === 'chest')!;
    sim.knights[1].teleport(c.reach.x + 60, c.pos.y + 5, c.reach.z);
    p.teleport(c.reach.x, c.pos.y + 0.5, c.reach.z);
    const sh = makeShield('buckler', 1);
    c.items.push(sh);
    let seq = 0;
    const f = neutralInput();
    const step = (n = 1) => { for (let i = 0; i < n; i++) { m.step(f); f.inv = 0; f.invItem = 0; f.buttons = 0; } };
    const act = (op: number, src = 0, dst = 0, uid = 0) => { f.inv = packInv(op, src, dst, seq++); f.invItem = uid; step(); };
    step(30);
    expect(planTake(p, [sh]).items).toContain(sh);
    act(OP_OPEN);
    act(OP_MOVE, L_CONT, L_AUTO, sh.uid);
    step(2);
    expect(p.eq.shield).toBe(sh);
    expect(c.items).not.toContain(sh);
    const w = p.weight;
    // da vaga do escudo para o baú e de volta
    act(OP_MOVE, L_SHIELD, L_CONT, sh.uid);
    step(2);
    expect(p.eq.shield).toBe(null);
    expect(p.weight).toBeLessThan(w);
    expect(corpseItems(p)).not.toContain(sh);
    act(OP_MOVE, L_CONT, L_SHIELD, sh.uid);
    step(2);
    expect(p.eq.shield).toBe(sh);
    expect(corpseItems(p)).toContain(sh);
    sim.dispose();
  }, 60000);
});
