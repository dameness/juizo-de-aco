// Tela de carregamento: progresso ponderado pelas etapas, cessão ao navegador e o atraso das cargas curtas.
// Sem DOM de verdade (os testes rodam em Node): um elemento falso com classList, estilo e texto basta.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LoadingScreen, nextPaint, overallProgress, type LoadStep } from '../src/ui/loading.ts';

const STEPS: LoadStep[] = [
  { id: 'a', label: 'Primeira', weight: 10 },
  { id: 'b', label: 'Segunda', weight: 30 },
  { id: 'c', label: 'Terceira', weight: 60 },
];

describe('overallProgress', () => {
  it('soma o peso das etapas já feitas mais a fração da atual', () => {
    expect(overallProgress(STEPS, 0, 0)).toBe(0);
    expect(overallProgress(STEPS, 0, 0.5)).toBeCloseTo(0.05);
    expect(overallProgress(STEPS, 1, 0)).toBeCloseTo(0.1);
    expect(overallProgress(STEPS, 1, 1)).toBeCloseTo(0.4);
    expect(overallProgress(STEPS, 2, 0.5)).toBeCloseTo(0.7);
  });
  it('limita a fração e acaba em 100% depois da última etapa', () => {
    expect(overallProgress(STEPS, 1, 7)).toBeCloseTo(0.4);
    expect(overallProgress(STEPS, 1, -3)).toBeCloseTo(0.1);
    expect(overallProgress(STEPS, 3, 0)).toBe(1);
  });
  it('é monótona ao longo de uma carga inteira', () => {
    let last = 0;
    for (let i = 0; i < STEPS.length; i++) for (let f = 0; f <= 1; f += 0.1) {
      const p = overallProgress(STEPS, i, f);
      expect(p).toBeGreaterThanOrEqual(last - 1e-9);
      last = p;
    }
  });
  it('sem peso nenhum não divide por zero', () => {
    expect(overallProgress([], 0, 0.5)).toBe(0);
    expect(overallProgress([{ id: 'x', label: 'x', weight: 0 }], 0, 1)).toBe(0);
  });
});

describe('nextPaint', () => {
  it('resolve mesmo sem requestAnimationFrame (aba em segundo plano, Node)', async () => {
    const t0 = Date.now();
    await nextPaint();
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});

/** Elemento mínimo: classList, style, textContent, querySelector e dataset. */
interface FakeEl { classList: { add(...c: string[]): void; remove(...c: string[]): void; contains(c: string): boolean }; style: Record<string, string>; textContent: string; dataset: Record<string, string>; querySelector(s: string): FakeEl | null; appendChild(): void; has(c: string): boolean }
function fakeEl(children: Record<string, FakeEl> = {}): FakeEl {
  const cls = new Set<string>();
  return {
    classList: { add: (...c: string[]) => c.forEach((x) => cls.add(x)), remove: (...c: string[]) => c.forEach((x) => cls.delete(x)), contains: (c: string) => cls.has(c) },
    style: {} as Record<string, string>, textContent: '', dataset: {} as Record<string, string>,
    querySelector: (sel: string) => children[sel] ?? null,
    appendChild: () => {},
    has: (c: string) => cls.has(c),
  };
}

function makeScreen() {
  const kids = { '.ld-bar': fakeEl(), '.ld-label': fakeEl(), '.ld-pct': fakeEl(), '.ld-title': fakeEl() };
  const root = fakeEl(kids);
  vi.stubGlobal('document', { getElementById: () => root, createElement: () => fakeEl(), body: { appendChild: () => {} } });
  return { ld: new LoadingScreen(), root, kids };
}

describe('LoadingScreen', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('mostra a etapa, a barra e a porcentagem; registra o tempo de cada etapa', async () => {
    const { ld, root, kids } = makeScreen();
    ld.begin(STEPS, 'Teste');
    expect(root.has('hidden')).toBe(false);
    await ld.enter('a');
    expect(kids['.ld-label'].textContent).toBe('Primeira');
    await ld.enter('b');
    expect(kids['.ld-pct'].textContent).toBe('10%');
    ld.progress(0.5, '3/6');
    expect(kids['.ld-label'].textContent).toBe('Segunda 3/6');
    expect(kids['.ld-pct'].textContent).toBe('25%');
    expect(kids['.ld-bar'].style.transform).toBe('scaleX(0.250)');
    await ld.enter('c');
    expect(ld.log.map((l) => l.id)).toEqual(['a', 'b']);
    await ld.done();
    expect(ld.log.map((l) => l.id)).toEqual(['a', 'b', 'c']);
    expect(kids['.ld-pct'].textContent).toBe('100%');
    expect(ld.active).toBe(false);
  });

  it('carga curta com atraso nunca aparece (nem cede ao navegador)', async () => {
    const { ld, root } = makeScreen();
    root.classList.add('hidden');
    ld.begin(STEPS, 'Rápida', 60_000);
    expect(root.has('hidden')).toBe(true);
    await ld.enter('a');
    await ld.enter('b');
    expect(root.has('hidden')).toBe(true);
    expect(ld.active).toBe(true);
    await ld.done();
    expect(root.has('hidden')).toBe(true);
    expect(ld.active).toBe(false);
  });

  it('carga com atraso aparece quando passa do tempo', async () => {
    const { ld, root } = makeScreen();
    root.classList.add('hidden');
    ld.begin(STEPS, 'Demorada', 1);
    await new Promise((r) => setTimeout(r, 10));
    await ld.enter('a');
    expect(root.has('hidden')).toBe(false);
    expect(ld.visible).toBe(true);
    await ld.done();
  });

  it('carga com atraso aparece pelo relógio, mesmo sem etapa nova; se acabou antes, não aparece mais', async () => {
    const { ld, root } = makeScreen();
    root.classList.add('hidden');
    ld.begin(STEPS, 'Espera', 5);
    await new Promise((r) => setTimeout(r, 40));
    expect(root.has('hidden')).toBe(false);
    root.classList.add('hidden');
    ld.begin(STEPS, 'Curta', 20);
    await ld.done();
    await new Promise((r) => setTimeout(r, 50));
    expect(root.has('hidden')).toBe(true);
  });

  it('uma carga nova zera a anterior (log e barra)', async () => {
    const { ld, kids } = makeScreen();
    ld.begin(STEPS); await ld.enter('a'); await ld.enter('b'); await ld.done();
    ld.begin(STEPS);
    expect(ld.log.length).toBe(0);
    expect(kids['.ld-pct'].textContent).toBe('0%');
  });
});
