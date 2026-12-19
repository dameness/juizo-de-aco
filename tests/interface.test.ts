// Interface: marca dos aliados fora do HUD, painel de teclas que encolhe em janela baixa, grade de números da tela de fim,
// lições concluídas salvas e o enquadramento da prévia da classe no menu.
import { describe, expect, it } from 'vitest';
import { markVisible } from '../src/ui/teamhud.ts';
import { fitScale } from '../src/ui/keyhints.ts';
import { statCols } from '../src/ui/hud.ts';
import { LESSONS, parseLessonsDone } from '../src/game/lessons.ts';
import { buildLabel, previewFrame } from '../src/ui/menu.ts';

describe('marca dos aliados (times)', () => {
  it('aparece no meio da tela e some na faixa do HUD de baixo e fora da tela', () => {
    expect(markVisible(640, 300, 1280, 720)).toBe(true);
    expect(markVisible(80, 680, 1280, 720)).toBe(false); // em cima da vida e das flechas
    expect(markVisible(-30, 300, 1280, 720)).toBe(false);
    expect(markVisible(640, -5, 1280, 720)).toBe(false);
    expect(markVisible(NaN, 300, 1280, 720)).toBe(false);
  });
});

describe('painel de teclas em janela baixa', () => {
  it('não mexe no que cabe e encolhe o que não cabe', () => {
    expect(fitScale(400, 590)).toBe(1);
    expect(fitScale(590, 590)).toBe(1);
    expect(fitScale(560, 472)).toBeCloseTo(472 / 560);
    expect(fitScale(2000, 400)).toBe(0.6); // nunca menor que isso
    expect(fitScale(0, 400)).toBe(1);
    expect(fitScale(500, NaN)).toBe(1);
  });
});

describe('grade de números da tela de fim', () => {
  it('nenhum número sozinho na última linha', () => {
    for (let n = 2; n <= 12; n++) {
      const c = statCols(n);
      const last = n % c;
      expect(last !== 1 || n <= c, `n=${n} cols=${c}`).toBe(true);
    }
    expect(statCols(7)).toBe(4);
    expect(statCols(8)).toBe(4);
    expect(statCols(9)).toBe(3);
    expect(statCols(3)).toBe(3);
  });
});

describe('lições concluídas', () => {
  it('lê a lista salva e ignora lixo', () => {
    const a = LESSONS[0].id, b = LESSONS[1].id;
    expect([...parseLessonsDone(JSON.stringify([a, b, 'nao-existe', 3]))].sort()).toEqual([a, b].sort());
    expect(parseLessonsDone(null).size).toBe(0);
    expect(parseLessonsDone('{quebrado').size).toBe(0);
    expect(parseLessonsDone('{"a":1}').size).toBe(0);
  });
});

describe('prévia da classe no menu', () => {
  const fov = 62;
  const span = (cardBottom: number) => {
    const f = previewFrame(cardBottom, fov);
    const v = 2 * f.dist * Math.tan((fov * Math.PI) / 360);
    // fração da altura da tela (de cima) em que fica um ponto a y metros do chão
    const at = (y: number) => 0.5 - (y - f.lookY) / v;
    return { head: at(1.9), feet: at(0) };
  };
  it('o cavaleiro inteiro fica abaixo da ficha e acima do pé da tela', () => {
    for (const cb of [0.42, 0.5, 0.58]) {
      const s = span(cb);
      expect(s.head, `ficha até ${cb}`).toBeGreaterThan(cb);
      expect(s.feet).toBeLessThan(1);
    }
  });
  it('em 1280×720 fica perto do enquadramento de antes (3,3 m, olhando a 1,8 m)', () => {
    const f = previewFrame(0.44, fov);
    expect(f.dist).toBeGreaterThan(3);
    expect(f.dist).toBeLessThan(3.6);
    expect(f.lookY).toBeGreaterThan(1.6);
    expect(f.lookY).toBeLessThan(2);
  });
});

describe('rodapé do menu', () => {
  it('mostra a data da compilação (e não um rótulo velho fixo)', () => {
    expect(buildLabel('2026-12-19')).toBe('versão de 19 dez 2026');
    expect(buildLabel(undefined)).toBe('em desenvolvimento');
  });
});
