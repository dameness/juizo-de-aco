import { describe, it, expect } from 'vitest';
import { CHAMPIONS, TOURNEY_CHANCES, afterBout, championDiff, currentChampion, newTourney, parseTourney } from '../src/game/tourney.ts';
import { LOADOUTS } from '../src/sim/data.ts';
import { DIFFICULTIES } from '../src/sim/ai/duelist.ts';
import { Match, LOADOUT_INFO } from '../src/game/match.ts';

describe('torneio', () => {
  it('a escada sobe: armaduras que existem, reação cada vez mais rápida, chefe no fim', () => {
    expect(CHAMPIONS.length).toBeGreaterThanOrEqual(5);
    const keys = ['aggression', 'thrust', 'kick', 'feint', 'grab'];
    let prev = Infinity;
    for (const c of CHAMPIONS) {
      expect(LOADOUTS[c.loadout], c.id).toBeTruthy();
      expect(LOADOUT_INFO[c.loadout], c.id).toBeTruthy();
      if (typeof c.difficulty === 'string') expect(DIFFICULTIES[c.difficulty], c.id).toBeTruthy();
      for (const k of Object.keys(c.style)) expect(keys).toContain(k);
      const d = championDiff(c);
      expect(d.reaction).toBeLessThanOrEqual(prev);
      prev = d.reaction;
    }
    expect(CHAMPIONS.at(-1)!.boss).toBe(true);
    expect(CHAMPIONS.filter((c) => c.boss).length).toBe(1);
    expect(new Set(CHAMPIONS.map((c) => c.id)).size).toBe(CHAMPIONS.length);
  });

  it('vencer sobe a escada; cada derrota gasta uma chance e repete a luta; sem chances, acabou', () => {
    let s = newTourney('duelist');
    expect(currentChampion(s)?.id).toBe(CHAMPIONS[0].id);
    s = afterBout(s, true);
    expect(s.stage).toBe(1);
    for (let i = 0; i < TOURNEY_CHANCES; i++) {
      s = afterBout(s, false);
      expect(s.over).toBe(false);
      expect(currentChampion(s)?.id).toBe(CHAMPIONS[1].id);
    }
    expect(s.chances).toBe(0);
    s = afterBout(s, false);
    expect(s.over).toBe(true);
    expect(s.won).toBe(false);
    expect(currentChampion(s)).toBeNull();
    expect(afterBout(s, true)).toBe(s);

    let w = newTourney('mail');
    for (let i = 0; i < CHAMPIONS.length; i++) w = afterBout(w, true);
    expect(w.over && w.won).toBe(true);
    expect(w.stage).toBe(CHAMPIONS.length);
  });

  it('o salvo é lido de volta e lixo é descartado', () => {
    const s = afterBout(newTourney('brute'), true);
    expect(parseTourney(JSON.stringify(s))).toEqual(s);
    expect(parseTourney(null)).toBeNull();
    expect(parseTourney('{')).toBeNull();
    expect(parseTourney(JSON.stringify({ ...s, stage: 99 }))).toBeNull();
    expect(parseTourney(JSON.stringify({ ...s, chances: -2 }))).toBeNull();
    // salvo além do último campeão sem marcar o fim: vira campeão (antes a próxima luta procurava um campeão que não existe)
    const past = parseTourney(JSON.stringify({ ...s, stage: CHAMPIONS.length, over: false, won: false }))!;
    expect(past.over && past.won).toBe(true);
    expect(currentChampion(past)).toBeNull();
  });

  it('a luta do torneio põe o campeão com nome, armadura, dificuldade e estilo dele', async () => {
    const c = CHAMPIONS.at(-1)!;
    const m = await Match.create({ mode: 'duel', seed: 3, loadout: 'duelist', foe: 'mail', difficulty: 'escudeiro', ai: 'bot', champion: c.id });
    const foe = m.foe!;
    expect(foe.name).toBe(c.name);
    expect(foe.eq.armor.helmet?.piece).toBe(LOADOUTS[c.loadout].pieces[0]);
    const bot = m.bots[foe.id]!;
    expect(bot.diff).toEqual(championDiff(c));
    for (const [k, v] of Object.entries(c.style)) expect(bot.style[k as keyof typeof bot.style]).toBe(v);
    for (let i = 0; i < 180; i++) m.step(null);
    expect(Number.isFinite(foe.pos.x)).toBe(true);
    m.dispose();
  });
});
