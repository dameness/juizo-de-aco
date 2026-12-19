// Mede um golpe no ar (sem alvo): velocidade da ponta real e do fantasma, quando cada uma chega ao pico,
// giro do peito, quanto a ponta passa do ponto depois do golpe e a duração de cada fase.
// Usado pelos testes de peso e fluxo do corpo.
import { Sim } from '../src/sim/sim.ts';
import { BTN, neutralInput } from '../src/sim/input.ts';
import { flatWorld } from '../src/sim/world/arenas.ts';
import { B, GRIP_LOCAL } from '../src/sim/skeleton.ts';
import { WEAPONS } from '../src/sim/data.ts';
import { qConj, qMul, qNorm, qRot, qToRotVec, q4, v3, type V3 } from '../src/sim/math.ts';
import { WorldPose } from '../src/sim/anim/pose.ts';
import { DT } from '../src/sim/constants.ts';

export interface SwingMeasure {
  weapon: string;
  cut: string;
  /** pico da velocidade da ponta real (m/s) durante o golpe */
  tipPeak: number;
  /** pico da velocidade da ponta do fantasma (m/s) */
  ghostPeak: number;
  /** ticks (desde o início do golpe) do pico real e do pico do fantasma */
  tipPeakTick: number;
  ghostPeakTick: number;
  /** tick do pico de velocidade de giro do peito (em torno do eixo vertical) */
  chestPeakTick: number;
  /** giro do peito real e do fantasma no golpe (graus, do início ao fim do golpe) */
  chestTurn: number;
  ghostChestTurn: number;
  /** maior distância entre ponta real e ponta do fantasma na recuperação (m) */
  overshoot: number;
  /** duração em ticks de armado, golpe e recuperação */
  windTicks: number;
  strikeTicks: number;
  recoverTicks: number;
  /** ticks, desde o fim do golpe, até a ponta real ficar a 5 cm do fantasma (ou -1) */
  settleTicks: number;
  /** distância média entre a ponta real e a do fantasma durante o golpe (m): quanto a lâmina segue o desenho */
  strikeErr: number;
  /** menor altura da ponta real no golpe (m) */
  tipMinY: number;
  /** menor altura da ponta do fantasma em todo o golpe (m) */
  ghostMinY: number;
  /** fração do giro do peito no golpe já feita quando a ponta real chega ao pico (0..1): tronco antes do braço = alto */
  chestAtTipPeak: number;
}

const _l = v3(), _p = v3(), _q = q4(), _q2 = q4(), _rv = v3();

function tip(pose: WorldPose, bladeLength: number, out: V3): V3 {
  out.x = GRIP_LOCAL.x; out.y = GRIP_LOCAL.y; out.z = GRIP_LOCAL.z + 0.07 + bladeLength;
  qRot(_p, pose.rot[B.HandR], out);
  out.x = _p.x + pose.pos[B.HandR].x; out.y = _p.y + pose.pos[B.HandR].y; out.z = _p.z + pose.pos[B.HandR].z;
  return out;
}

function yawRate(cur: WorldPose, prev: WorldPose): number {
  qMul(_q, cur.rot[B.Chest], qConj(_q2, prev.rot[B.Chest]));
  qToRotVec(_rv, qNorm(_q, _q));
  return _rv.y / DT;
}

/** Golpe de corte com o loadout dado. pitch e moveX escolhem a direção do corte (ver pickCut). */
export async function measureSwing(loadout: string, pitch = 0, moveX = 0): Promise<SwingMeasure> {
  const sim = await Sim.create({ seed: 7, mode: 'sandbox', world: flatWorld() });
  const k = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, loadout, 'A');
  const inp = neutralInput(0);
  for (let i = 0; i < 60; i++) sim.step([inp]);
  const wt = WEAPONS[k.eq.weapon!.type];
  const prevBody = new WorldPose();
  const tb = v3(), tg = v3(), tbPrev = v3(), tgPrev = v3();
  let phase = '', t = 0, strikeStart = -1, strikeEnd = -1, windStart = -1, recoverEnd = -1;
  let tipPeak = 0, tipPeakTick = 0, ghostPeak = 0, ghostPeakTick = 0, chestPeak = 0, chestPeakTick = 0;
  let chestTurn = 0, ghostChestTurn = 0, overshoot = 0, settleTicks = -1, errSum = 0, errN = 0, tipMinY = 9, ghostMinY = 9, chestAtPeak = 0;
  const ghostPrevChest = q4(), ghostCurChest = q4();
  let primed = false;
  for (let i = 0; i < 240; i++) {
    inp.buttons = i < 2 ? BTN.ATTACK : 0;
    inp.pitch = pitch; inp.moveX = i < 2 ? moveX : 0;
    prevBody.copy(k.body);
    ghostPrevChest.x = k.ghost.rot[B.Chest].x; ghostPrevChest.y = k.ghost.rot[B.Chest].y;
    ghostPrevChest.z = k.ghost.rot[B.Chest].z; ghostPrevChest.w = k.ghost.rot[B.Chest].w;
    sim.step([inp]);
    const c = k.combat;
    const ph = c.act === 'cut' ? c.phase : 'none';
    if (ph !== phase) {
      if (ph === 'wind') windStart = t;
      if (ph === 'strike') strikeStart = t;
      if (phase === 'strike') strikeEnd = t;
      if (phase === 'recover' && ph === 'none') recoverEnd = t;
      phase = ph;
    }
    tip(k.body, wt.bladeLength, tb); tip(k.ghost, wt.bladeLength, tg);
    if (ph !== 'none' && tg.y < ghostMinY) ghostMinY = tg.y;
    if (primed && (ph === 'strike' || ph === 'recover')) {
      const sb = Math.hypot(tb.x - tbPrev.x, tb.y - tbPrev.y, tb.z - tbPrev.z) / DT;
      const sg = Math.hypot(tg.x - tgPrev.x, tg.y - tgPrev.y, tg.z - tgPrev.z) / DT;
      const rel = t - strikeStart;
      if (sb > tipPeak) { tipPeak = sb; tipPeakTick = rel; chestAtPeak = chestTurn + (ph === 'strike' ? Math.abs(yawRate(k.body, prevBody)) * DT : 0); }
      if (sg > ghostPeak) { ghostPeak = sg; ghostPeakTick = rel; }
    }
    if (primed && (ph === 'wind' || ph === 'strike')) {
      const w = Math.abs(yawRate(k.body, prevBody));
      if (w > chestPeak) { chestPeak = w; chestPeakTick = t - (strikeStart >= 0 ? strikeStart : t); }
    }
    if (ph === 'strike') {
      errSum += Math.hypot(tb.x - tg.x, tb.y - tg.y, tb.z - tg.z); errN++;
      if (tb.y < tipMinY) tipMinY = tb.y;
      chestTurn += Math.abs(yawRate(k.body, prevBody)) * DT;
      ghostCurChest.x = k.ghost.rot[B.Chest].x; ghostCurChest.y = k.ghost.rot[B.Chest].y;
      ghostCurChest.z = k.ghost.rot[B.Chest].z; ghostCurChest.w = k.ghost.rot[B.Chest].w;
      qMul(_q, ghostCurChest, qConj(_q2, ghostPrevChest)); qToRotVec(_rv, qNorm(_q, _q));
      ghostChestTurn += Math.abs(_rv.y);
    }
    if (ph === 'recover') {
      const d = Math.hypot(tb.x - tg.x, tb.y - tg.y, tb.z - tg.z);
      if (d > overshoot) overshoot = d;
      if (settleTicks < 0 && t - strikeEnd > 3 && d < 0.05) settleTicks = t - strikeEnd;
    }
    tbPrev.x = tb.x; tbPrev.y = tb.y; tbPrev.z = tb.z; tgPrev.x = tg.x; tgPrev.y = tg.y; tgPrev.z = tg.z;
    primed = true;
    t++;
    if (recoverEnd >= 0) break;
  }
  const cut = k.combat.cut;
  sim.dispose();
  return {
    weapon: wt.name ?? '', cut, tipPeak, ghostPeak, tipPeakTick, ghostPeakTick, chestPeakTick,
    chestTurn: (chestTurn * 180) / Math.PI, ghostChestTurn: (ghostChestTurn * 180) / Math.PI, overshoot,
    windTicks: strikeStart - windStart, strikeTicks: strikeEnd - strikeStart, recoverTicks: recoverEnd - strikeEnd, settleTicks, strikeErr: errN ? errSum / errN : 0, tipMinY, ghostMinY, chestAtTipPeak: chestTurn > 0 ? Math.min(1, chestAtPeak / chestTurn) : 0,
  };
}

/** Dano do primeiro acerto de um corte contra um alvo parado sem armadura, na distância de alcance - 0,3 m. */
export async function measureHit(loadout: string, pitch = 0, moveX = 0, victim = 'gambeson', back = 0.3): Promise<{ damage: number; speed: number; region: string } | null> {
  const { strikeReach } = await import('../src/sim/combat/combat.ts');
  const { LOADOUTS } = await import('../src/sim/data.ts');
  const sim = await Sim.create({ seed: 7, mode: 'sandbox', world: flatWorld() });
  const dist = strikeReach(LOADOUTS[loadout].weapon) - back;
  const a = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, loadout, 'A');
  sim.addKnight({ x: 0, y: 0, z: dist }, Math.PI, victim, 'V');
  const ia = neutralInput(0), iv = neutralInput(Math.PI);
  for (let i = 0; i < 60; i++) sim.step([ia, iv]);
  let res: { damage: number; speed: number; region: string } | null = null;
  for (let i = 0; i < 120 && !res; i++) {
    ia.buttons = i < 2 ? BTN.ATTACK : 0; ia.pitch = pitch; ia.moveX = i < 2 ? moveX : 0;
    sim.step([ia, iv]);
    for (const e of sim.events) if (e.type === 'hit' && e.attacker === a.id) { res = { damage: e.damage, speed: e.speed, region: e.region }; break; }
  }
  sim.dispose();
  return res;
}

/**
 * Mão esquerda no cabo (armas de duas mãos): distância entre a empunhadura da mão esquerda física e o ponto do cabo
 * onde ela deveria estar (na arma que a mão direita física segura), golpeando em ciclo (cortes e estocadas, mirando
 * alto e baixo) contra um alvo de perto. Devolve mediana e p95 em metros.
 */
export async function measureGrip(loadout: string): Promise<{ p50: number; p95: number }> {
  const sim = await Sim.create({ seed: 3, mode: 'sandbox', world: flatWorld() });
  const a = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, loadout, 'A');
  sim.addKnight({ x: 0, y: 0, z: 2.2 }, Math.PI, 'gambeson', 'V');
  const grip = (h: number) => { const t = qRot(v3(), a.body.rot[h], GRIP_LOCAL); return v3(a.body.pos[h].x + t.x, a.body.pos[h].y + t.y, a.body.pos[h].z + t.z); };
  const gaps: number[] = [];
  for (let i = 0; i < 600; i++) {
    const inp = neutralInput(0), ph = i % 70;
    if (i > 60) { if (ph < 30) inp.buttons |= BTN.ATTACK; if (ph > 40 && ph < 46) inp.buttons |= BTN.THRUST; }
    inp.pitch = Math.sin(i * 0.05) * 0.5; inp.moveX = Math.sin(i * 0.013) > 0 ? 1 : -1;
    sim.step([inp, neutralInput(Math.PI)]);
    if (i < 70 || !a.anim.twoHanded || a.combat.grabAmt > 0 || a.anim.grip !== 'normal') continue;
    const r = grip(B.HandR), l = grip(B.HandL), d = qRot(v3(), a.body.rot[B.HandR], v3(0, 0, 1)), off = a.anim.leftHandOffset;
    gaps.push(Math.hypot(l.x - r.x - d.x * off, l.y - r.y - d.y * off, l.z - r.z - d.z * off));
  }
  sim.dispose();
  gaps.sort((x, y) => x - y);
  return { p50: gaps[Math.floor(gaps.length * 0.5)], p95: gaps[Math.floor(gaps.length * 0.95)] };
}
