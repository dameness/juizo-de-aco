// Treino guiado: cada lição é completável por um "aluno" roteirizado (só InputFrame) e conta pelos eventos certos.
import { describe, expect, it } from 'vitest';
import { Match } from '../src/game/match.ts';
import { LESSONS } from '../src/game/lessons.ts';
import { BTN, neutralInput, type InputFrame } from '../src/sim/input.ts';
import type { Knight } from '../src/sim/knight/knight.ts';

type Student = (me: Knight, foe: Knight, t: number, out: InputFrame, mem: Record<string, number>) => void;

/** Encara e anda até `want` m. */
function approach(me: Knight, foe: Knight, out: InputFrame, want: number) {
  const dx = foe.pos.x - me.pos.x, dz = foe.pos.z - me.pos.z, d = Math.hypot(dx, dz);
  out.yaw = Math.atan2(dx, dz); out.lockTarget = foe.id; out.moveX = 0;
  out.moveZ = d > want + 0.1 ? 1 : d < want - 0.25 ? -0.5 : 0;
  return d;
}

/** Aparo no tempo: aperta a guarda quando o golpe está a `eta` s. */
const parryAt = (eta: number, riposte: boolean): Student => (me, foe, _t, out, mem) => {
  approach(me, foe, out, 1.65);
  out.buttons = 0;
  const e = foe.combat.impactEta();
  if (e > 0 && e < eta) out.buttons = BTN.GUARD;
  if (riposte && me.combat.riposte > 0) { mem.r = (mem.r ?? 0) + 1; if (mem.r % 2) out.buttons = BTN.ATTACK; }
};

/** Primeira lição: anda até o boneco sem trava, aperta Tab ao chegar e corta alternando A e D. */
const walker = (tab: boolean): Student => (me, foe, t, out, mem) => {
  const d = approach(me, foe, out, 1.6);
  if (tab && d < 2.4) mem.lock = 1;
  out.lockTarget = mem.lock ? foe.id : -1;
  out.buttons = 0;
  if (d < 2.2 && me.combat.act === 'none' && t - (mem.last ?? -9) > 1.0) {
    mem.n = (mem.n ?? 0) + 1; mem.last = t;
    out.buttons = BTN.ATTACK; out.moveX = mem.n % 2 ? 0.8 : -0.8;
  }
};

const STUDENTS: Record<string, Student> = {
  passos: walker(true),
  guarda: (me, foe, _t, out) => { approach(me, foe, out, 1.65); out.buttons = BTN.GUARD; },
  aparo: parryAt(0.25, false),
  perfeito: parryAt(0.09, false),
  resposta: parryAt(0.09, true),
  fresta: (me, foe, t, out, mem) => {
    // estocada na virilha, de perto (a fresta da couraça gótica)
    approach(me, foe, out, 1.55);
    out.pitch = -0.3; out.buttons = 0;
    if (me.combat.act === 'none' && t - (mem.last ?? -9) > 1.1 && Math.abs(foe.pos.z - me.pos.z) < 1.8) { out.buttons = BTN.THRUST; mem.last = t; }
  },
  chute: (me, foe, t, out, mem) => {
    const d = approach(me, foe, out, 0.9);
    out.buttons = 0;
    if (d < 1.02 && me.combat.act === 'none' && t - (mem.last ?? -9) > 1.2) { out.buttons = BTN.KICK; mem.last = t; }
  },
  mordschlag: (me, foe, t, out, mem) => {
    approach(me, foe, out, 1.15);
    out.buttons = 0; out.pitch = 0.4;
    if (me.combat.grip !== 'mordschlag') { if (t - (mem.g ?? -9) > 0.3) { out.buttons = BTN.GRIP; mem.g = t; } return; }
    if (me.combat.act === 'none' && t - (mem.last ?? -9) > 1.2) { out.buttons = BTN.ATTACK; mem.last = t; }
  },
  agarrar: (me, foe, t, out, mem) => grabber(me, foe, t, out, mem, false),
  execucao: (me, foe, t, out, mem) => grabber(me, foe, t, out, mem, true),
  bandagem: (me, foe, t, out, mem) => {
    // apanha até sangrar; depois, parado, aperta B
    out.buttons = 0;
    if (me.bleed <= 0.05 && me.combat.act !== 'bandage') { approach(me, foe, out, 1.65); return; }
    out.moveZ = 0; out.moveX = 0;
    if (me.combat.act === 'none' && t - (mem.b ?? -9) > 0.5) { out.buttons = BTN.BANDAGE; mem.b = t; }
  },
};

function grabber(me: Knight, foe: Knight, t: number, out: InputFrame, mem: Record<string, number>, exec: boolean) {
  const d = approach(me, foe, out, 0.95);
  out.buttons = 0;
  if (exec && (foe.state === 'down' || foe.state === 'crawl')) { out.moveZ = d > 1.1 ? 1 : 0; if (t - (mem.e ?? -9) > 0.3) { out.buttons = BTN.INTERACT; mem.e = t; } return; }
  if (me.combat.act === 'hold') { out.moveZ = 0; if (me.combat.grapMove === null && t - (mem.h ?? -9) > 0.3) { out.buttons = BTN.ATTACK; mem.h = t; } return; }
  if (d < 1.15 && me.combat.act === 'none' && t - (mem.last ?? -9) > 1.0) { out.buttons = BTN.GRAB; mem.last = t; }
}

describe('treino guiado', () => {
  it('onze lições (a primeira ensina andar, Tab e o corte), cada uma com objetivo e teclas', () => {
    expect(LESSONS.map((l) => l.id)).toEqual(['passos', 'guarda', 'aparo', 'perfeito', 'resposta', 'fresta', 'chute', 'mordschlag', 'agarrar', 'execucao', 'bandagem']);
    for (const l of LESSONS) { expect(l.goal.length).toBeGreaterThan(10); expect(l.need).toBeGreaterThan(0); }
  });

  it('primeiros passos: começa longe e sem trava; sem apertar Tab não passa do segundo passo', async () => {
    const def = LESSONS[0];
    expect(def.unlocked).toBe(true);
    expect(def.goals!.length).toBe(def.need);
    const m = await Match.create({ mode: 'lesson', lesson: def.id, seed: 3, loadout: def.loadout, foe: def.foe, difficulty: 'cavaleiro', ai: 'idle' });
    const run = m.lesson!, me = m.player!, foe = run.foe;
    expect(me.distanceTo(foe)).toBeGreaterThan(5);
    expect(run.goal).toMatch(/W A S D/);
    const frame = neutralInput(me.yaw), mem: Record<string, number> = {};
    const student = walker(false);
    for (let i = 0; i < 60 * 20; i++) { student(me, foe, m.simT, frame, mem); m.step({ ...frame }); m.pending.length = 0; }
    // chegou (1), mas sem Tab os cortes não contam
    expect(run.count).toBe(1);
    expect(run.goal).toMatch(/Tab/);
    // com Tab trava e os cortes dos dois lados fecham a lição
    const tab = walker(true);
    for (let i = 0; i < 60 * 30 && !run.done; i++) { tab(me, foe, m.simT, frame, mem); m.step({ ...frame }); m.pending.length = 0; }
    expect(run.done).toBe(true);
    m.sim.dispose();
  }, 60_000);

  it('primeiros passos: o corte do outro lado só conta segurando A ou D (sem tecla os cortes só alternam)', async () => {
    const def = LESSONS[0];
    const m = await Match.create({ mode: 'lesson', lesson: def.id, seed: 3, loadout: def.loadout, foe: def.foe, difficulty: 'cavaleiro', ai: 'idle' });
    const run = m.lesson!, me = m.player!, foe = run.foe;
    const frame = neutralInput(me.yaw), mem: Record<string, number> = {};
    // só cliques, sem A/D: chega, trava, o primeiro corte conta e o segundo (que alterna sozinho) não
    const clicker: Student = (me2, foe2, t, out, mm) => { walker(true)(me2, foe2, t, out, mm); out.moveX = 0; };
    for (let i = 0; i < 60 * 20; i++) { clicker(me, foe, m.simT, frame, mem); m.step({ ...frame }); m.pending.length = 0; }
    expect(run.count).toBe(3);
    expect(run.tip ?? '').toMatch(/Segure [AD] enquanto clica/);
    const tab = walker(true);
    for (let i = 0; i < 60 * 20 && !run.done; i++) { tab(me, foe, m.simT, frame, mem); m.step({ ...frame }); m.pending.length = 0; }
    expect(run.done).toBe(true);
    m.sim.dispose();
  }, 60_000);

  it('bandagem dá tempo de reagir: quem aperta B um segundo depois de sangrar ainda consegue', async () => {
    const def = LESSONS.find((l) => l.id === 'bandagem')!;
    const m = await Match.create({ mode: 'lesson', lesson: def.id, seed: 3, loadout: def.loadout, foe: def.foe, difficulty: 'cavaleiro', ai: 'idle' });
    const run = m.lesson!, me = m.player!, foe = run.foe;
    const frame = neutralInput(me.yaw);
    let bledAt = -1;
    for (let i = 0; i < 60 * 60 && !run.done; i++) {
      frame.buttons = 0;
      if (me.bleed > 0.05 && bledAt < 0) bledAt = m.simT;
      if (bledAt < 0 && me.combat.act !== 'bandage') approach(me, foe, frame, 1.65);
      else { frame.moveX = 0; frame.moveZ = 0; }
      // um jogador de verdade: vê a barra vermelha e aperta B um segundo depois
      if (bledAt >= 0 && m.simT - bledAt > 1 && me.combat.act === 'none') { frame.buttons = BTN.BANDAGE; bledAt = -1; }
      m.step({ ...frame });
      m.pending.length = 0;
    }
    expect(run.done).toBe(true);
    expect(me.dead).toBe(false);
    m.sim.dispose();
  }, 60_000);

  for (const def of LESSONS) {
    it(`lição "${def.title}" é completável e ninguém morre de golpe`, async () => {
      const m = await Match.create({ mode: 'lesson', lesson: def.id, seed: 3, loadout: def.loadout, foe: def.foe, difficulty: 'cavaleiro', ai: 'idle' });
      const run = m.lesson!, me = m.player!, foe = run.foe;
      const frame = neutralInput(me.yaw), mem: Record<string, number> = {};
      for (let i = 0; i < 60 * 60 && !run.done; i++) {
        STUDENTS[def.id](me, foe, m.simT, frame, mem);
        m.step({ ...frame });
        m.pending.length = 0;
      }
      expect(run.count).toBe(def.need);
      expect(run.done).toBe(true);
      expect(me.dead).toBe(false);
      if (def.id !== 'execucao') expect(foe.dead).toBe(false);
      else {
        // a execução mata no fim da animação
        for (let i = 0; i < 60 * 8 && !foe.dead; i++) { m.step(neutralInput(me.yaw)); m.pending.length = 0; }
        expect(foe.dead).toBe(true);
      }
      expect(Number.isFinite(me.pos.x + foe.pos.x)).toBe(true);
      m.sim.dispose();
    }, 60_000);
  }
});
