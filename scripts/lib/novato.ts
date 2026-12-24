// Jogador novato roteirizado (só InputFrame) contra o bot de duelo, em Node. Usado por scripts/novato.ts e por testes.
// Serve para calibrar a dificuldade: quanto um iniciante apanha, em quanto tempo morre e do quê. Não é um humano: vale
// como comparação entre antes e depois, não como taxa de vitória real.
import { Match } from '../../src/game/match.ts';
import { BTN, neutralInput } from '../../src/sim/input.ts';
import { Rng } from '../../src/sim/rng.ts';
import type { Difficulty } from '../../src/sim/ai/duelist.ts';

/**
 * parado: não faz nada · toques: aperta e solta, uma coisa por vez, sem segurar nem mirar bem (playtest automático) ·
 * ataca: anda até o alcance e clica · guarda: como 'ataca', e ergue a guarda em 60% dos golpes que vê, ~0,4 s atrasado ·
 * guarda+B: como 'guarda', e recua para enfaixar quando sangra.
 */
export type NovicePolicy = 'parado' | 'toques' | 'ataca' | 'guarda' | 'guarda+B';

/** Variações só para medir, aplicadas de fora sem mexer no jogo (o que der certo vira regra na sim). */
export interface NoviceVars {
  /** fator do sangramento que o jogador recebe */ bleed?: number;
  /** fator do dano dos golpes que o jogador recebe */ dmg?: number;
  /** velocidade dos golpes do adversário, no lugar da que a dificuldade dá (0,8 = armado 25% mais longo; 1 = sem o fator) */ spd?: number;
  /** ritmo do adversário (espera entre investidas) */ pace?: number;
  /** erro do adversário (0..1) */ err?: number;
  /** o quanto o adversário pune abertura */ pun?: number;
}

export interface NoviceResult {
  seed: number; foe: string; win: boolean; /** ninguém morreu até o limite */ timeout: boolean;
  /** duração (s), tempo da 1ª ferida até a morte (s; -1 sem ferida) */ t: number; toDeath: number;
  hitsGiven: number; hitsTaken: number; /** dano sofrido e a parte da sangria */ taken: number; bled: number;
  cause: string; /** onde foi o golpe que matou */ region: string; bandagesLeft: number; bandagesUsed: number;
}

export interface NoviceOpts { policy?: NovicePolicy; difficulty?: Difficulty; loadout?: string; vars?: NoviceVars; maxSec?: number }

export async function runNovice(seed: number, foe: string, o: NoviceOpts = {}): Promise<NoviceResult> {
  const { policy = 'toques', difficulty = 'escudeiro', loadout = 'duelist', vars = {}, maxSec = 120 } = o;
  const m = await Match.create({ mode: 'duel', seed, loadout, foe, difficulty, ai: 'bot' });
  const me = m.player!, op = m.foe!, bot = m.bots[op.id]!;
  const rng = new Rng(seed * 7919 + 17);
  if (vars.spd) op.combat.swing = vars.spd;
  if (vars.pace) bot.diff = { ...bot.diff, pace: vars.pace };
  if (vars.pun) bot.diff = { ...bot.diff, punish: vars.pun };
  if (vars.err) bot.diff = { ...bot.diff, error: vars.err };
  const f = neutralInput(me.yaw);
  const r: NoviceResult = { seed, foe, win: false, timeout: true, t: maxSec, toDeath: -1, hitsGiven: 0, hitsTaken: 0, taken: 0, bled: 0, cause: 'tempo', region: '', bandagesLeft: 0, bandagesUsed: 0 };
  let next = 0.6, tap: { b: number; until: number } | null = null, stepUntil = 0, side = 0;
  let seen = -1, guardAt = -1, guardEnd = -1, firstWound = -1, bleed0 = 0, hp0 = me.hp;
  for (let i = 0; i < maxSec * 60; i++) {
    const t = i / 60, dx = op.pos.x - me.pos.x, dz = op.pos.z - me.pos.z, d = Math.hypot(dx, dz);
    f.yaw = Math.atan2(dx, dz); f.lockTarget = op.id; f.pitch = 0.08; f.buttons = 0; f.moveX = 0; f.moveZ = 0;
    if (policy === 'toques') {
      if (t >= next) {
        next = t + 0.5 + rng.next() * 0.5;
        const p = rng.next();
        if (d > 2 && p < 0.6) stepUntil = t + 0.15;
        else if (p < 0.8) tap = { b: BTN.ATTACK, until: t + 0.06 };
        else if (p < 0.9) tap = { b: BTN.GUARD, until: t + 0.1 };
        else tap = { b: BTN.THRUST, until: t + 0.06 };
      }
      if (t < stepUntil) f.moveZ = 1;
      if (tap) { if (t < tap.until) f.buttons |= tap.b; else tap = null; }
    } else if (policy !== 'parado') {
      if (d > 1.7) f.moveZ = 1; else if (d < 1.1) f.moveZ = -1;
      if (rng.next() < 0.01) side = rng.next() < 0.5 ? 0 : rng.next() < 0.5 ? -1 : 1;
      f.moveX = side * 0.6;
      const guards = policy !== 'ataca';
      if (guards && op.combat.attacking && op.combat.phase === 'wind' && op.combat.swingId !== seen && d < 3) {
        seen = op.combat.swingId;
        if (rng.next() < 0.6) { guardAt = t + 0.28 + rng.next() * 0.2; guardEnd = guardAt + 0.6; }
      }
      if (guards && guardAt >= 0 && t >= guardAt && t < guardEnd) f.buttons |= BTN.GUARD;
      else if (d < 2.3 && t >= next) { next = t + 0.9 + rng.next(); tap = { b: rng.next() < 0.8 ? BTN.ATTACK : BTN.THRUST, until: t + 0.08 }; }
      if (tap) { if (t < tap.until) f.buttons |= tap.b; else tap = null; }
      if (policy === 'guarda+B' && me.bleed > 0.4 && me.eq.bandages > 0) {
        f.moveX = 0;
        if (me.combat.act === 'bandage') { f.buttons = 0; f.moveZ = -1; }
        else if (d > 3.2) { f.buttons = i % 20 === 0 ? BTN.BANDAGE : 0; f.moveZ = 0; }
        else { f.buttons = BTN.SPRINT; f.moveZ = -1; }
      }
    }
    const bands = me.eq.bandages;
    m.step(f);
    if (me.eq.bandages < bands) r.bandagesUsed++;
    for (const e of m.sim.events) {
      if (e.type !== 'hit' || e.damage <= 1) continue;
      if (e.victim === me.id) { r.hitsTaken++; if (firstWound < 0) firstWound = t; }
      else if (e.attacker === me.id) r.hitsGiven++;
    }
    if (vars.bleed !== undefined && me.bleed > bleed0) me.bleed = bleed0 + (me.bleed - bleed0) * vars.bleed;
    if (vars.dmg !== undefined && !me.dead) { const lost = hp0 - me.hp - me.bleed / 60; if (lost > 0.5) me.hp += lost * (1 - vars.dmg); }
    bleed0 = me.bleed; hp0 = me.hp;
    if (m.result) { r.t = t; r.timeout = false; r.win = m.result.winner === me.id; r.cause = m.result.cause; r.region = m.result.region; break; }
  }
  const st = m.stats[me.id];
  r.taken = st.taken; r.bled = st.bled; r.bandagesLeft = me.eq.bandages;
  if (firstWound >= 0) r.toDeath = r.t - firstWound;
  m.sim.dispose();
  return r;
}

/** Resumo de um lote: % de derrotas, % de mortes antes de 20 s, mediana até a morte (s), dano e sangria médios nas derrotas. */
export function summarize(rs: NoviceResult[]) {
  const lost = rs.filter((r) => !r.win && !r.timeout), n = rs.length || 1;
  const mean = (g: (r: NoviceResult) => number) => lost.reduce((s, r) => s + g(r), 0) / (lost.length || 1);
  const ts = lost.map((r) => r.t).sort((a, b) => a - b);
  return {
    n: rs.length, win: rs.filter((r) => r.win).length / n, loss: lost.length / n, under20: lost.filter((r) => r.t < 20).length / n,
    median: ts.length ? ts[Math.floor(ts.length / 2)] : NaN, taken: mean((r) => r.taken), bled: mean((r) => r.bled),
    hitsTaken: mean((r) => r.hitsTaken), hitsGiven: mean((r) => r.hitsGiven),
    bledOut: lost.filter((r) => r.cause === 'bleed').length / (lost.length || 1),
    bandagesWasted: lost.filter((r) => r.bandagesLeft > 0 && r.bled > 15).length / (lost.length || 1),
  };
}
