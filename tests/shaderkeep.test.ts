// Shaders segurados entre partidas (src/render/shaderkeep.ts): um gerente de pipelines falso, com a mesma conta de uso do
// three (Pipelines.js), mostra que a partida seguinte acha tudo pronto, que nada vaza e que trocar de preset solta o antigo.
import { describe, expect, it } from 'vitest';
import { ShaderKeep } from '../src/render/shaderkeep.ts';
import { WarmModes } from '../src/ui/loading.ts';

interface Stage { code: string; usedTimes: number }
interface Pipe { key: string; usedTimes: number; vertexProgram: Stage; fragmentProgram: Stage }

/** O pedaço do three que interessa: getForRender e delete. `built` = compilados desde a última leitura. */
class FakePipelines {
  caches = new Map<string, Pipe>();
  programs = new Map<string, Stage>();
  built = 0; gone: string[] = [];
  private stage(code: string) { let s = this.programs.get(code); if (!s) this.programs.set(code, s = { code, usedTimes: 0 }); return s; }
  use(key: string): Pipe {
    let p = this.caches.get(key);
    if (!p) { const [v, f] = key.split('+'); this.caches.set(key, p = { key, usedTimes: 0, vertexProgram: this.stage(v), fragmentProgram: this.stage(f) }); this.built++; }
    p.usedTimes++; p.vertexProgram.usedTimes++; p.fragmentProgram.usedTimes++;
    return p;
  }
  drop(p: Pipe) {
    if (--p.usedTimes === 0) this._releasePipeline(p);
    for (const s of [p.vertexProgram, p.fragmentProgram]) if (--s.usedTimes === 0) this._releaseProgram(s);
  }
  _releasePipeline(p: Pipe) { this.caches.delete(p.key); this.gone.push(p.key); }
  _releaseProgram(s: Stage) { this.programs.delete(s.code); }
}

const MENU = ['pedra+luz', 'malha+luz', 'ceu+ceu'], DUEL = ['pedra+luz', 'malha+luz', 'escudo+luz', 'ceu+ceu'];

/** Troca de partida como no `load`: segura, descarta a anterior, monta a nova. Devolve quantos compilou. */
function game(maxIdle?: number) {
  const pl = new FakePipelines(), keep = new ShaderKeep({ _pipelines: pl }, maxIdle);
  let cur: Pipe[] = [];
  const swap = (keys: string[]) => {
    pl.built = 0;
    keep.keep(true);
    for (const p of cur) pl.drop(p);
    cur = keys.map((k) => pl.use(k));
    keep.keep();
    return pl.built;
  };
  return { pl, keep, swap, end: () => { for (const p of cur) pl.drop(p); cur = []; } };
}

describe('shaders entre partidas', () => {
  it('a segunda volta não compila nada e o total vivo para de crescer', () => {
    const g = game();
    expect(g.swap(MENU)).toBe(3);
    expect(g.swap(DUEL)).toBe(1);
    const live = g.pl.caches.size;
    for (let i = 0; i < 20; i++) expect(g.swap(i % 2 ? DUEL : MENU)).toBe(0);
    expect(g.pl.caches.size).toBe(live);
    expect(g.keep.size).toBe(live);
  });

  it('segura o que só existe no aquecimento (peça descartada logo depois)', () => {
    const g = game();
    g.swap(MENU);
    const tmp = g.pl.use('cajado+brilho');
    g.keep.keep();
    g.pl.drop(tmp);
    expect(g.pl.caches.has('cajado+brilho')).toBe(true);
  });

  it('trocar de preset solta tudo: o que a partida ainda usa sai junto com ela', () => {
    const g = game();
    g.swap(DUEL); g.swap(MENU);
    g.keep.drop();
    expect(g.pl.caches.has('escudo+luz')).toBe(false); // ninguém usava mais
    expect(g.pl.caches.has('ceu+ceu')).toBe(true); // em uso: segue vivo
    g.keep.keep(); // aquecimento do preset novo: não volta a segurar o antigo
    expect(g.keep.size).toBe(0);
    g.swap(['pedra+luzNova']);
    expect([...g.pl.caches.keys()]).toEqual(['pedra+luzNova']);
    expect([...g.pl.programs.keys()].sort()).toEqual(['luzNova', 'pedra']);
    g.swap(MENU);
    expect(g.pl.caches.has('pedra+luzNova')).toBe(true); // e o novo volta a ser segurado
  });

  it('passou do teto: saem os que não aparecem há mais tempo, nunca os em uso', () => {
    const g = game(3);
    for (let i = 0; i < 12; i++) g.swap(MENU.concat(`unico${i}+f${i}`));
    // 4 da partida em curso + a anterior ainda não contada + 3 parados
    expect(g.pl.caches.size).toBeLessThanOrEqual(8);
    for (const k of MENU) expect(g.pl.caches.has(k)).toBe(true);
    expect(g.pl.caches.has('unico11+f11')).toBe(true);
    expect(g.pl.caches.has('unico0+f0')).toBe(false);
    expect(g.pl.programs.has('f0')).toBe(false);
  });

  it('a conta de uso fecha: solto o preset e a partida, não sobra nada', () => {
    const g = game();
    g.swap(MENU); g.swap(DUEL); g.swap(MENU);
    g.keep.drop(); g.end();
    expect(g.pl.caches.size).toBe(0);
    expect(g.pl.programs.size).toBe(0);
  });

  it('three mudou por dentro: não segura nada e não quebra', () => {
    const pl = new FakePipelines();
    for (const r of [null, {}, { _pipelines: {} }, { _pipelines: { caches: new Map() } }, { _pipelines: { caches: [], _releasePipeline() {}, _releaseProgram() {} } }]) {
      const k = new ShaderKeep(r);
      expect(() => { k.keep(true); k.keep(); k.drop(); }).not.toThrow();
      expect(k.size).toBe(0);
    }
    // pipeline sem os dois programas (compute, ou campo com outro nome): fica como está
    pl.caches.set('c', { key: 'c', usedTimes: 1 } as Pipe);
    const k = new ShaderKeep({ _pipelines: pl });
    k.keep(true);
    expect(k.size).toBe(0);
    expect(pl.caches.get('c')!.usedTimes).toBe(1);
  });
});

describe('quando a tela de carregamento espera', () => {
  it('primeira vez mostra já; de novo, só se passar do atraso; preset novo recomeça', () => {
    const w = new WarmModes(450);
    expect(w.begin('menu')).toBe(0); w.finish();
    expect(w.begin('duel')).toBe(0); w.finish();
    expect(w.begin('menu')).toBe(450); w.finish();
    w.reset();
    expect(w.begin('duel')).toBe(0);
  });
  it('carga que não terminou de aquecer, ou preset trocado no meio dela, não conta como quente', () => {
    const w = new WarmModes();
    w.begin('br'); // falhou: sem finish
    expect(w.begin('br')).toBe(0);
    w.reset(); w.finish();
    expect(w.begin('br')).toBe(0);
  });
});
