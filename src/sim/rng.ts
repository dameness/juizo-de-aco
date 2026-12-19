// PRNG determinístico (sfc32). Toda aleatoriedade da sim passa por aqui: nada de aleatório global em src/sim.
export class Rng {
  private a: number; private b: number; private c: number; private d: number;
  constructor(seed: number) {
    this.a = 0x9e3779b9; this.b = 0x243f6a88; this.c = 0xb7e15162; this.d = seed >>> 0;
    for (let i = 0; i < 15; i++) this.nextU32();
  }
  nextU32(): number {
    let a = this.a, b = this.b, c = this.c, d = this.d;
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    this.a = a; this.b = b; this.c = c; this.d = d;
    return t >>> 0;
  }
  /** Estado interno (para o resumo do online: dois lados que sortearam diferente já divergiram). */
  state(): [number, number, number, number] { return [this.a, this.b, this.c, this.d]; }
  /** [0,1) */
  next(): number { return this.nextU32() / 4294967296; }
  range(a: number, b: number): number { return a + (b - a) * this.next(); }
  int(n: number): number { return Math.floor(this.next() * n); }
  chance(p: number): boolean { return this.next() < p; }
  pick<T>(arr: readonly T[]): T { return arr[this.int(arr.length)]; }
  sign(): number { return this.next() < 0.5 ? -1 : 1; }
  /** Normal aproximada (soma de 3 uniformes). */
  gauss(): number { return (this.next() + this.next() + this.next() - 1.5) * 2; }
  fork(salt: number): Rng { return new Rng((this.nextU32() ^ Math.imul(salt + 1, 0x85ebca6b)) >>> 0); }
}

/** Hash simples de string para seed. */
export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
