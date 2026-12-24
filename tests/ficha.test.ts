// Ficha da classe no menu (números tirados dos dados) e a condição do "Comece aqui".
import { describe, expect, it } from 'vitest';
import { classSheet } from '../src/ui/classsheet.ts';
import { showStartHint } from '../src/ui/menu.ts';
import { LOADOUT_INFO } from '../src/game/match.ts';
import { ARROW, BOLT, LOADOUTS, SPELL, WEAPONS } from '../src/sim/data.ts';

describe('ficha das classes', () => {
  it('toda classe do menu tem dica, números acima de zero e de 1 a 5 losangos', () => {
    for (const lo of Object.keys(LOADOUT_INFO)) {
      const s = classSheet(lo);
      expect(s.tip, lo).not.toBe('');
      for (const l of [s.protection, s.reach, s.agility, s.power]) {
        expect(l.value, `${lo} ${l.text}`).toBeGreaterThan(0);
        expect(Number.isInteger(l.pips) && l.pips >= 1 && l.pips <= 5, `${lo} ${l.text}: ${l.pips}`).toBe(true);
        expect(l.text).not.toMatch(/\d\.\d|NaN/);
      }
    }
  });
  it('o alcance é o dos dados', () => {
    for (const lo of Object.keys(LOADOUT_INFO)) {
      const w = LOADOUTS[lo].weapon;
      const want = w === 'bow' ? ARROW.zero : w === 'crossbow' ? BOLT.zero : w === 'staff' ? SPELL.ember.speed * SPELL.ember.life : WEAPONS[w].reach;
      expect(classSheet(lo).reach.value, lo).toBe(want);
    }
    expect(classSheet('duelist').reach.text).toBe('1,8 m');
  });
  it('mais armadura protege mais', () => {
    const p = (lo: string) => classSheet(lo).protection.value;
    expect(p('gambeson')).toBeLessThan(p('mail'));
    expect(p('mail')).toBeLessThan(p('duelist'));
    expect(p('duelist')).toBeLessThan(p('fullplate'));
    expect(p('fullplate')).toBeLessThan(100);
  });
});

describe('"Comece aqui"', () => {
  it('só para quem não concluiu lição e terminou menos de 3 duelos', () => {
    expect(showStartHint(0, 0)).toBe(true);
    expect(showStartHint(0, 2)).toBe(true);
    expect(showStartHint(0, 3)).toBe(false);
    expect(showStartHint(1, 0)).toBe(false);
  });
});
