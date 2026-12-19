// Preset gráfico: Baixo na 1ª vez, a escolha do jogador gravada e restaurada, e o ajuste automático (que desce quando
// está lento) avisando sem sobrescrever o que o jogador escolheu.
import { describe, expect, it } from 'vitest';
import { PRESETS, autoSavePreset, choosePreset, loadPresetPref, startPreset, type PresetName, type PresetStore } from '../src/render/presets.ts';
import { PerfTuner } from '../src/render/perf.ts';

const mem = (init: Record<string, string> = {}): PresetStore & { m: Map<string, string> } => {
  const m = new Map(Object.entries(init));
  return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v); } };
};

describe('preset gravado', () => {
  it('1ª vez: Baixo, nada gravado', () => {
    const s = mem();
    expect(startPreset(null, s)).toBe('baixo');
    expect(loadPresetPref(s)).toEqual({ preset: null, chosen: false });
  });
  it('a escolha do jogador volta na próxima vez; ?preset= vale só para a sessão', () => {
    const s = mem();
    choosePreset('alto', s);
    expect(startPreset(null, s)).toBe('alto');
    expect(loadPresetPref(s).chosen).toBe(true);
    expect(startPreset('minimo', s)).toBe('minimo');
    expect(startPreset(null, s)).toBe('alto');
    expect(startPreset('lixo', s)).toBe('alto');
  });
  it('o ajuste automático não sobrescreve a escolha do jogador', () => {
    const s = mem();
    choosePreset('medio', s);
    expect(autoSavePreset('baixo', s)).toBe(false);
    expect(startPreset(null, s)).toBe('medio');
  });
  it('sem escolha do jogador, o ajuste automático grava (e o jogador ainda pode escolher depois)', () => {
    const s = mem();
    expect(autoSavePreset('minimo', s)).toBe(true);
    expect(loadPresetPref(s)).toEqual({ preset: 'minimo', chosen: false });
    choosePreset('baixo', s);
    expect(autoSavePreset('minimo', s)).toBe(false);
    expect(startPreset(null, s)).toBe('baixo');
  });
  it('preset gravado antes da marca de origem conta como escolha; valor inválido é ignorado', () => {
    expect(loadPresetPref(mem({ 'juizo.preset.v2': 'alto' }))).toEqual({ preset: 'alto', chosen: true });
    expect(loadPresetPref(mem({ 'juizo.preset.v2': 'xyz' }))).toEqual({ preset: null, chosen: false });
  });
  it('storage que falha (modo privado) não quebra', () => {
    const bad: PresetStore = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); } };
    expect(startPreset(null, bad)).toBe('baixo');
    expect(() => choosePreset('alto', bad)).not.toThrow();
    expect(autoSavePreset('alto', bad)).toBe(false);
  });
});

describe('vigia de desempenho', () => {
  const fakeGfx = (name: PresetName) => {
    const g = {
      preset: PRESETS[name], renderScale: PRESETS[name].minRenderScale, calls: [] as PresetName[],
      setPreset(p: PresetName) { g.preset = PRESETS[p]; g.renderScale = PRESETS[p].minRenderScale; g.calls.push(p); },
      setRenderScale(v: number) { g.renderScale = Math.max(g.preset.minRenderScale, v); },
    };
    return g;
  };
  // 12 s a 20 fps, já na resolução mínima
  const slow = (t: PerfTuner) => { for (let ms = 0; ms < 12_000; ms += 50) t.frame(50, ms); };

  it('desce um preset quando está lento, avisa, e não grava por cima da escolha do jogador', () => {
    const s = mem();
    choosePreset('alto', s);
    const g = fakeGfx('alto'), seen: PresetName[] = [];
    const t = new PerfTuner(g, false, s);
    t.onPresetChange = (p) => seen.push(p);
    slow(t);
    expect(g.calls).toEqual(['medio']);
    expect(seen).toEqual(['medio']);
    expect(startPreset(null, s)).toBe('alto');
  });
  it('sem escolha do jogador, a descida fica gravada', () => {
    const s = mem();
    autoSavePreset('baixo', s);
    const g = fakeGfx('baixo');
    const t = new PerfTuner(g, false, s);
    slow(t);
    expect(g.calls).toEqual(['minimo']);
    expect(startPreset(null, s)).toBe('minimo');
  });
  it('1ª vez lenta: mede, desce para o Mínimo e grava como automático', () => {
    const s = mem();
    const g = fakeGfx('baixo');
    const t = new PerfTuner(g, true, s);
    for (let ms = 0; ms < 7_000; ms += 50) t.frame(50, ms);
    expect(g.calls).toEqual(['minimo']);
    expect(loadPresetPref(s)).toEqual({ preset: 'minimo', chosen: false });
    expect(t.isTuning).toBe(false);
  });
});
