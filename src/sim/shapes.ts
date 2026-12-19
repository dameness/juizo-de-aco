// Formas estáveis para o JIT. O V8 guarda um campo numérico como inteiro pequeno ("Smi") enquanto só viu inteiros
// (t = 0, stamina = 100) e muda a representação para número real na primeira vez que recebe uma fração. Essa troca
// muda a forma (map) de todos os objetos da classe e desotimiza todo código que os usa; numa partida isso acontecia em
// ondas (o primeiro saque, o primeiro golpe de cada tipo, a primeira ferida...), e cada função desotimizada volta a
// rodar no interpretador, onde cada conta com fração cria um objeto no heap. Alargar os campos na construção faz a
// troca uma vez só, antes de haver código otimizado. Os valores não mudam (o número escrito de volta é o mesmo).

/** Passa para "número real" os campos numéricos inteiros de o (todos, ou só os de keys). */
export function widenNumbers(o: object, keys?: readonly string[]): void {
  const r = o as Record<string, unknown>;
  for (const p of keys ?? Object.keys(r)) {
    const v = r[p];
    if (typeof v === 'number' && Number.isInteger(v) && !Object.is(v, -0)) { r[p] = 0.5; r[p] = v; }
  }
}
