// Preset gráfico: Mínimo na 1ª vez, a escolha do jogador gravada e restaurada, e o ajuste automático (que desce quando
// está lento) avisando sem sobrescrever o que o jogador escolheu.
import { describe, expect, it } from 'vitest';
import { PRESETS, autoSavePreset, choosePreset, loadPresetPref, startPreset, type PresetName, type PresetStore } from '../src/render/presets.ts';
import { PerfTuner } from '../src/render/perf.ts';

const mem = (init: Record<string, string> = {}): PresetStore & { m: Map<string, string> } => {
  const m = new Map(Object.entries(init));
  return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v); } };
};

describe('preset gravado', () => {
  it('1ª vez: Mínimo, nada gravado; o que o ajuste automático gravou sozinho não conta', () => {
    const s = mem();
    expect(startPreset(null, s)).toBe('minimo');
    expect(startPreset(null, mem({ 'juizo.preset.v2': 'baixo', 'juizo.preset.origem': 'auto' }))).toBe('minimo');
    expect(startPreset(null, mem({ 'juizo.preset.v2': 'baixo', 'juizo.preset.origem': 'jogador' }))).toBe('baixo');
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
    expect(startPreset(null, bad)).toBe('minimo');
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
  it('Baixo a ~40 fps na resolução mínima desce para o Mínimo; a ~55 fps fica', () => {
    const s = mem();
    choosePreset('baixo', s);
    const g = fakeGfx('baixo'), seen: PresetName[] = [];
    const t = new PerfTuner(g, false, s);
    t.onPresetChange = (p) => seen.push(p);
    // 40 fps com um tranco a cada 20 quadros
    for (let i = 0, ms = 0; ms < 11_000; i++) { const f = i % 20 === 0 ? 45 : 24; ms += f; t.frame(f, ms); }
    expect(seen).toEqual(['minimo']);
    expect(startPreset(null, s)).toBe('baixo');
    const g2 = fakeGfx('baixo');
    const t2 = new PerfTuner(g2, false, mem());
    // 55 fps com trancos raros: segura
    for (let i = 0, ms = 0; ms < 30_000; i++) { const f = i % 60 === 0 ? 40 : 17.5; ms += f; t2.frame(f, ms); }
    expect(g2.calls).toEqual([]);
  });
  describe('imagem seca (último recurso no Mínimo)', () => {
    /** Mínimo já na resolução mínima; o quadro leva `full` ms com a imagem cheia e `lean` ms com a seca. */
    const run = (full: number, lean: number, ms: number, name: PresetName = 'minimo') => {
      const g = { ...fakeGfx(name), lean: [] as boolean[], on: false, setLean(v: boolean) { g.on = v; g.lean.push(v); } };
      g.setPreset = (p: PresetName) => { g.preset = PRESETS[p]; g.renderScale = PRESETS[p].minRenderScale; g.calls.push(p); };
      const t = new PerfTuner(g, false, mem());
      for (let now = 0; now < ms;) { const f = g.on ? lean : full; now += f; t.frame(f, now); }
      return g;
    };
    it('liga depois de ~10 s lento e fica se o quadro melhorou', () => {
      expect(run(30, 22, 9_000).lean).toEqual([]);
      const g = run(30, 22, 40_000);
      expect(g.lean).toEqual([true]);
      expect(g.calls).toEqual([]);
    });
    it('volta à imagem cheia se não ajudou (quem segura é o processador) e não tenta de novo', () => {
      expect(run(30, 29.5, 90_000).lean).toEqual([true, false]);
    });
    it('no ritmo certo, ou acima do Mínimo, não liga', () => {
      expect(run(17, 12, 60_000).lean).toEqual([]);
      const g = run(24, 24, 11_000, 'baixo');
      expect(g.calls).toEqual([]);
      expect(run(30, 22, 11_000, 'baixo')).toMatchObject({ lean: [], calls: ['minimo'] });
    });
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

  describe('resolução dinâmica', () => {
    const atMax = (name: PresetName) => {
      const g = fakeGfx(name);
      g.renderScale = PRESETS[name].renderScale;
      g.setRenderScale = (v: number) => { g.renderScale = Math.max(g.preset.minRenderScale, Math.min(g.preset.renderScale, v)); };
      return g;
    };
    it('desce rápido quando o quadro passa do orçamento', () => {
      const g = atMax('baixo');
      const t = new PerfTuner(g, false, mem());
      let ms = 0;
      for (; ms < 1200; ms += 30) t.frame(30, ms); // ~33 fps
      expect(g.renderScale).toBeLessThanOrEqual(PRESETS.baixo.minRenderScale + 1e-9);
    });
    it('depois do primeiro borrão tira o antisserrilhado, uma vez só, antes de baixar mais', () => {
      const g = { ...fakeGfx('minimo'), steps: [] as string[], msaa: true, setRenderScale(v: number) { this.renderScale = v; this.steps.push(v.toFixed(2)); }, dropSamples() { if (!this.msaa) return false; this.msaa = false; this.steps.push('msaa'); return true; } };
      g.renderScale = PRESETS.minimo.renderScale;
      const t = new PerfTuner(g, false, mem());
      for (let ms = 0; ms < 3000; ms += 22) t.frame(22, ms);
      expect(g.steps.slice(0, 4)).toEqual(['0.45', '0.40', 'msaa', '0.35']);
      expect(g.steps.filter((s) => s === 'msaa')).toHaveLength(1);
    });
    it('um pico isolado não mexe na resolução', () => {
      const g = atMax('baixo');
      const t = new PerfTuner(g, false, mem());
      for (let i = 0; i < 180; i++) t.frame(i === 90 ? 90 : 16.7, i * 16.7);
      expect(g.renderScale).toBe(PRESETS.baixo.renderScale);
    });
    it('sobe devagar a 60 fps travado no vsync e, se a tentativa derruba o quadro, espera mais para tentar de novo', () => {
      const g = atMax('baixo');
      g.renderScale = 0.5;
      const t = new PerfTuner(g, false, mem());
      let ms = 0;
      // GPU aguenta até 0,55: acima disso o quadro cai para ~30 fps
      const step = () => { const f = g.renderScale > 0.56 ? 33 : 16.7; t.frame(f, ms); ms += f; };
      while (ms < 4000) step();
      expect(g.renderScale).toBe(0.5); // nada nos primeiros segundos
      while (ms < 8000) step();
      expect(g.renderScale).toBeCloseTo(0.55);
      const ups: number[] = [];
      let last = g.renderScale;
      while (ms < 90_000) { step(); if (g.renderScale > last + 0.01) ups.push(ms); last = g.renderScale; }
      // tenta 0,6 algumas vezes, cada vez mais espaçado; termina em 0,55
      expect(ups.length).toBeGreaterThan(0);
      expect(ups.length).toBeLessThan(8);
      for (let i = 2; i < ups.length; i++) expect(ups[i] - ups[i - 1]).toBeGreaterThanOrEqual(ups[i - 1] - ups[i - 2] - 100);
      expect(g.renderScale).toBeLessThan(0.58);
    });
    it('depois de carregar a partida, o quadro longo do pré-aquecimento não derruba a resolução', () => {
      const g = atMax('baixo');
      const t = new PerfTuner(g, false, mem());
      t.settle(0);
      t.frame(100, 0); t.frame(100, 100);
      for (let ms = 200; ms < 3000; ms += 16.7) t.frame(16.7, ms);
      expect(g.renderScale).toBe(PRESETS.baixo.renderScale);
    });
  });
});

