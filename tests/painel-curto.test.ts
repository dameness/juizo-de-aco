// Jogador novo: painel de teclas curto, opção salva migrada, todas as teclas nos grupos de Controles e o aviso de
// janela pequena.
import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim.ts';
import { neutralInput } from '../src/sim/input.ts';
import { flatWorld } from '../src/sim/world/arenas.ts';
import { keyRows, keysMode, LESSON_KEYS, panelRows, shortRows, type HintCtx } from '../src/ui/keyhints.ts';
import { CONTROLS, loadSettings } from '../src/ui/menu.ts';
import { LESSONS } from '../src/game/lessons.ts';
import { smallWindowText } from '../src/ui/smallwin.ts';

async function duel(loadout: string, dist = 1.5, extra: Partial<HintCtx> = {}) {
  const sim = await Sim.create({ seed: 3, mode: 'sandbox', world: flatWorld() });
  const me = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, loadout, 'A');
  const foe = sim.addKnight({ x: 0, y: 0, z: dist }, Math.PI, 'mail', 'V');
  const ins = [neutralInput(0), neutralInput(Math.PI)];
  for (let i = 0; i < 30; i++) sim.step(ins);
  const ctx: HintCtx = { me, foe, threat: null, loot: null, guardDir: false, locked: true, freeCam: true, short: true, ...extra };
  const keys = (c: Partial<HintCtx> = {}) => panelRows({ ...ctx, ...c }).map((r) => r.k);
  return { sim, me, foe, ctx, keys };
}

describe('painel de teclas curto', () => {
  it('espada a pé: cortar, estocada, guarda, rolar, travar e chute, na ordem de sempre', async () => {
    const d = await duel('duelist', 6, { locked: false });
    expect(d.keys()).toEqual(['Esq', 'R', 'Q', 'Dir', 'Espaço', 'Tab']);
    // as linhas e os grupos são os mesmos do completo, só que menos
    const full = keyRows(d.ctx);
    const short = shortRows(full, d.ctx);
    expect(short).toEqual(full.filter((r) => short.some((s) => s.k === r.k && s.g === r.g)));
    // sem short, tudo
    expect(panelRows({ ...d.ctx, short: false })).toEqual(full);
    // o urgente entra
    d.me.combat.riposte = 0.3;
    expect(panelRows(d.ctx)[0]).toMatchObject({ k: 'Esq', hot: true });
    d.me.combat.riposte = 0;
    // guarda direcional: o mouse é a guarda
    expect(d.keys({ guardDir: true, locked: true })).toContain('Mouse');
    d.sim.dispose();
  });

  it('sangrando com bandagem: o B entra (fora disso, não)', async () => {
    const d = await duel('duelist', 6);
    d.me.eq.bandages = 2;
    expect(d.keys()).not.toContain('B');
    d.me.bleed = 2;
    expect(d.keys()).toContain('B');
    d.me.eq.bandages = 0;
    expect(d.keys()).not.toContain('B');
    d.sim.dispose();
  });

  it('battle royale: E e I sempre', async () => {
    const d = await duel('duelist', 20);
    expect(d.keys()).not.toContain('I');
    expect(d.keys({ inv: true })).toEqual(expect.arrayContaining(['E', 'I']));
    d.sim.dispose();
  });

  it('arco, besta e cajado: atirar, guarda e seguir o alvo', async () => {
    for (const lo of ['archer', 'crossbowman', 'sorcerer']) {
      const d = await duel(lo, 12, { locked: false });
      expect(d.keys(), lo).toEqual(['Esq', 'Dir', 'Tab']);
      d.sim.dispose();
    }
  });

  it('a cavalo: golpe, guarda, galope, desmontar e Tab', async () => {
    const d = await duel('duelist', 20, { locked: false });
    d.sim.mountHorse(d.me, d.sim.addHorse({ x: 1.2, y: 0, z: 0 }, 0));
    const ins = [neutralInput(0), neutralInput(Math.PI)];
    for (let i = 0; i < 60; i++) d.sim.step(ins);
    expect(d.me.mount).toBeGreaterThanOrEqual(0);
    expect(d.keys({ ride: { gallop: false, stamina: 100, slow: true } })).toEqual(['Esq', 'Dir', 'Shift', 'E', 'Tab']);
    d.sim.dispose();
  });

  it('momentos especiais passam inteiros', async () => {
    const d = await duel('duelist');
    for (const act of ['held', 'hold', 'loot', 'bandage', 'drink'] as const) {
      d.me.combat.act = act; d.me.combat.phase = 'wind';
      expect(panelRows(d.ctx), act).toEqual(keyRows(d.ctx));
    }
    d.sim.dispose();
  });

  it('em cada lição aparece a tecla que ela ensina', async () => {
    expect(Object.keys(LESSON_KEYS).sort()).toEqual(LESSONS.map((l) => l.id).sort());
    for (const l of LESSONS) {
      const d = await duel(l.loadout, 6, { lesson: l.id });
      expect(d.keys(), l.id).toEqual(expect.arrayContaining(LESSON_KEYS[l.id]));
      d.sim.dispose();
    }
  });
});

describe('opção do painel de teclas salva', () => {
  it('quem desligou continua desligado; o padrão antigo (on) passa para Automático', () => {
    expect(keysMode('off')).toBe('off');
    expect(keysMode('on')).toBe('auto');
    expect(keysMode('full')).toBe('full');
    expect(keysMode('auto')).toBe('auto');
    expect(keysMode(undefined)).toBe('auto');
    const g = globalThis as { localStorage?: unknown };
    const before = g.localStorage;
    try {
      for (const [saved, want] of [['{"keys":"on"}', 'auto'], ['{"keys":"off"}', 'off'], ['{}', 'auto']]) {
        g.localStorage = { getItem: () => saved, setItem: () => {} };
        expect(loadSettings().keys, saved).toBe(want);
      }
    } finally { g.localStorage = before; }
  });
});

describe('Controles em grupos', () => {
  it('nenhuma tecla se perdeu', () => {
    const all = CONTROLS.flatMap((g) => g.rows.map(([k]) => k)).join(' | ');
    const has = (t: string) => new RegExp(`(^|[^\\p{L}\\d])${t}($|[^\\p{L}\\d])`, 'u').test(all);
    for (const t of ['W A S D', 'Mouse', 'Botão esquerdo', 'Botão direito', 'T', 'R', 'Espaço', 'Tab', 'botão do meio', 'Shift', 'Q', 'C', 'F', 'E', 'I',
      '1 2 3', 'G', 'B', 'H', 'Alt', 'V', 'Roda do mouse', 'S \\+ esquerdo', 'Esc', 'F3', 'Mouse travado', 'Guarda direcional',
      'Machado e maça', 'Arco', 'Besta', 'Cajado', 'E perto do cavalo']) expect(has(t), t).toBe(true);
  });
  it('o básico é curto e vem primeiro', () => {
    expect(CONTROLS[0].title).toBe('O básico');
    expect(CONTROLS[0].rows.length).toBeLessThanOrEqual(9);
  });
});

describe('janela pequena', () => {
  it('avisa abaixo de 960 de largura ou 540 de altura, com o tamanho atual', () => {
    expect(smallWindowText(1280, 720, false)).toBeNull();
    expect(smallWindowText(1024, 576, false)).toBeNull();
    expect(smallWindowText(960, 540, false)).toBeNull();
    expect(smallWindowText(959, 700, false)).toContain('959×700');
    expect(smallWindowText(1280, 539, false)).toContain('1280×539');
    expect(smallWindowText(500, 684, false)).toMatch(/1024×576.*F11/);
  });
  it('aparelho só de toque: precisa de teclado e mouse', () => {
    expect(smallWindowText(1920, 1080, true)).toMatch(/teclado e mouse/);
  });
});
