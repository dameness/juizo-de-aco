// Segura os shaders já compilados entre uma partida e outra. O three conta quantos objetos usam cada pipeline e cada
// programa (`usedTimes`) e apaga tudo quando a conta zera: como a partida nova só cria os materiais dela depois que a
// anterior foi descartada, os mesmos shaders eram apagados e compilados de novo a cada troca. Aqui entra um "usuário" a
// mais na conta; a partida nova gera o mesmo código, acha o programa no cache do three e não compila nada.
//
// É o ÚNICO lugar que mexe em campo interno do three (`renderer._pipelines`, que o Gfx.info já lia). Tudo é conferido
// antes de tocar; se uma versão nova mudar os nomes, não segura nada e o jogo volta a recompilar a cada troca (só mais
// lento). Só programas são segurados: materiais, geometrias e texturas da partida anterior são soltos como sempre.

interface Stage { usedTimes: number }
interface Pipe { usedTimes: number; vertexProgram: Stage; fragmentProgram: Stage }
interface Pipelines { caches: Map<string, Pipe>; _releasePipeline(p: Pipe): void; _releaseProgram(s: Stage): void }

const num = (x: unknown) => typeof (x as Stage | undefined)?.usedTimes === 'number';

/** O gerente de pipelines do three, se ele ainda tem a forma que conhecemos; senão null. */
function pipelinesOf(renderer: unknown): Pipelines | null {
  const pl = (renderer as { _pipelines?: Pipelines } | null | undefined)?._pipelines;
  return pl && pl.caches instanceof Map && typeof pl._releasePipeline === 'function' && typeof pl._releaseProgram === 'function' ? pl : null;
}

export class ShaderKeep {
  /** segurados → em que troca foram usados pela última vez */
  private held = new Map<Pipe, number>();
  /** do preset antigo: não segurar até a próxima troca de partida, que descarta o que ainda os usa */
  private stale = new WeakSet<Pipe>();
  private swaps = 0;
  private renderer: unknown;
  /** teto dos segurados que a partida em curso não usa (o que passar sai, do mais antigo ao mais novo) */
  private maxIdle: number;
  constructor(renderer: unknown, maxIdle = 256) { this.renderer = renderer; this.maxIdle = maxIdle; }

  get size() { return this.held.size; }

  /**
   * Segura todos os programas em uso agora. Chamar no fim do aquecimento (as vistas descartam logo depois as peças que só
   * existiam para compilar) e, com `swap`, na troca de partida, ANTES de descartar a anterior (o que apareceu no meio dela).
   */
  keep(swap = false) {
    const pl = pipelinesOf(this.renderer);
    if (!pl) { this.held.clear(); return; }
    if (swap) this.swaps++;
    const idle: Pipe[] = [];
    const alive = new Set(pl.caches.values());
    for (const p of this.held.keys()) {
      if (!alive.has(p)) this.held.delete(p); // o three trocou o cache inteiro
      else if (p.usedTimes > 1) this.held.set(p, this.swaps); // alguém além de nós
      else idle.push(p);
    }
    for (const p of alive) {
      // pipeline de compute (tem um programa só) e o que não se parece com o esperado ficam de fora
      if (this.held.has(p) || this.stale.has(p) || !num(p) || !num(p.vertexProgram) || !num(p.fragmentProgram)) continue;
      p.usedTimes++; p.vertexProgram.usedTimes++; p.fragmentProgram.usedTimes++;
      this.held.set(p, this.swaps);
    }
    if (!swap) return;
    this.stale = new WeakSet();
    if (idle.length > this.maxIdle) {
      idle.sort((a, b) => this.held.get(a)! - this.held.get(b)!);
      for (const p of idle.slice(0, idle.length - this.maxIdle)) this.release(pl, p);
    }
  }

  /** O preset mudou: solta tudo. O que a partida em curso ainda usa segue vivo por ela e sai junto com ela. */
  drop() {
    const pl = pipelinesOf(this.renderer);
    if (pl) {
      for (const p of pl.caches.values()) this.stale.add(p);
      for (const p of [...this.held.keys()]) this.release(pl, p);
    }
    this.held.clear();
  }

  /** Tira o nosso uso da conta e, se era o último, apaga como o three apaga (Pipelines.delete). */
  private release(pl: Pipelines, p: Pipe) {
    this.held.delete(p);
    p.usedTimes--; p.vertexProgram.usedTimes--; p.fragmentProgram.usedTimes--;
    if (p.usedTimes === 0) pl._releasePipeline(p);
    if (p.vertexProgram.usedTimes === 0) pl._releaseProgram(p.vertexProgram);
    if (p.fragmentProgram.usedTimes === 0) pl._releaseProgram(p.fragmentProgram);
  }
}
