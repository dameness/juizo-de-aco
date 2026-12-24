// Treino guiado: lições curtas no pátio contra um boneco roteirizado. Cada lição tem um objetivo, conta o progresso
// pelos eventos da sim e dá uma dica quando algo dá errado. Nada aqui altera a sim: o boneco é dirigido por InputFrame.
import { BTN, type InputFrame } from '../sim/input.ts';
import type { Knight } from '../sim/knight/knight.ts';
import type { SimEvent } from '../sim/events.ts';
import { DM } from '../sim/dmath.ts';

export interface LessonCtx {
  /** segundos desde o começo da lição */
  t: number;
  tick: number;
  me: Knight;
  foe: Knight;
  /** em que passo da lição o jogador está (= quantos já contaram) */
  step: number;
  /** a entrada do jogador neste passo (a trava do Tab vem nela) */
  input: InputFrame | null;
  /** memória da lição (lado do primeiro corte, etc.) */
  mem: Record<string, number>;
}

export interface LessonDef {
  id: string;
  title: string;
  /** o que fazer, em uma frase */
  goal: string;
  /** teclas que a lição usa (HUD) */
  keys: string;
  need: number;
  /** mostra a distância até o boneco no painel (lição de alcance curto) */
  showDist?: boolean;
  /** lição em passos: objetivo e teclas de cada passo (índice = quantos já contaram), fixos ou do andamento */
  goals?: StepText[];
  stepKeys?: StepText[];
  /** começa sem a trava do Tab (a lição ensina a travar) */
  unlocked?: boolean;
  /** o boneco fica de mãos vazias (nada no caminho do corte) */
  foeUnarmed?: boolean;
  /** passo que não é evento (andar até ele, travar a mira): conferido a cada passo da sim */
  check?(c: LessonCtx): boolean;
  /** conjunto do jogador e do boneco */
  loadout: string;
  foe: string;
  /** distância inicial entre os dois (m) */
  dist: number;
  /** o boneco: escreve a entrada dele a cada passo */
  drive(c: LessonCtx, out: InputFrame): void;
  /** este evento conta para o objetivo? */
  counts(e: SimEvent, c: LessonCtx): boolean;
  /** dica quando algo dá errado (ou null); fica na tela até o próximo lance ou até acertar */
  tip?(e: SimEvent, c: LessonCtx): string | null;
  /** a dica que está na tela deixou de valer antes disso (a janela fechou, o passo foi feito) */
  tipStale?(tip: string, c: LessonCtx, age: number): boolean;
  /** dica quando um golpe meu acaba sem tocar em nada (ou null) */
  miss?(c: LessonCtx): string | null;
}

export type StepText = string | ((c: LessonCtx) => string);

const PITCHES = [0, 0.4, -0.3, 0.4, 0];

/** Encara o alvo e fica a `want` m (com folga), sem golpear. */
function face(c: LessonCtx, out: InputFrame, want: number) {
  const dx = c.me.pos.x - c.foe.pos.x, dz = c.me.pos.z - c.foe.pos.z, d = DM.hypot(dx, dz);
  out.yaw = DM.atan2(dx, dz); out.lockTarget = c.me.id; out.pitch = 0; out.moveX = 0; out.buttons = 0; out.slot = -1;
  out.moveZ = d > want + 0.25 ? 1 : d < want - 0.3 ? -0.6 : 0;
  return d;
}

/** Corta a cada `period` s, alternando a altura (e o lado); nunca se defende. */
function attacker(period: number, thrustEvery = 0) {
  return (c: LessonCtx, out: InputFrame) => {
    const d = face(c, out, 1.65);
    const p = Math.round(period * 60), n = Math.floor(c.tick / p), ph = c.tick % p;
    if (c.t < 1.5 || c.me.state !== 'stand' || d > 2.3) return;
    if (ph < 2) {
      out.buttons = thrustEvery && n % thrustEvery === thrustEvery - 1 ? BTN.THRUST : BTN.ATTACK;
      out.pitch = PITCHES[n % PITCHES.length];
      out.moveX = n % 2 ? 0.6 : -0.6;
    }
  };
}

/** Parado na guarda (ou de guarda baixa), de frente. */
function stander(guard: boolean) {
  return (c: LessonCtx, out: InputFrame) => {
    face(c, out, 1.5);
    out.moveZ = 0;
    if (guard && c.foe.state === 'stand') out.buttons = BTN.GUARD;
  };
}

/** Parado no lugar, de frente para o jogador, sem golpear nem se defender (o alvo da primeira lição). */
function post(c: LessonCtx, out: InputFrame) {
  face(c, out, 1.5);
  out.moveZ = 0;
}

const myCut = (e: SimEvent, c: LessonCtx) => e.type === 'hit' && e.attacker === c.me.id && e.kind === 'cut' && !e.deflected && e.damage > 1;

/** Lado de onde o golpe veio, na tela de quem ataca (+1 esquerda, -1 direita, 0 por cima). */
const cutFrom = (c: LessonCtx): -1 | 0 | 1 => c.me.combat.cut === 'v' ? 0 : c.me.combat.side;
const FROM = { [1]: 'da esquerda', [-1]: 'da direita', [0]: 'de cima' } as const;
/** O lado que falta no passo 4: o contrário do primeiro corte (se ele veio de cima, o da esquerda). */
const wanted = (c: LessonCtx): -1 | 1 => c.mem.side === 1 ? -1 : 1;
/** Como escolher o lado que falta: a tecla, ou o puxão do mouse na guarda direcional (a postura manda no lado). */
const holdFor = (c: LessonCtx) => {
  const left = wanted(c) > 0;
  return c.me.combat.stance ? `puxe o mouse para a ${left ? 'esquerda' : 'direita'}` : `segure ${left ? 'A' : 'D'}`;
};
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

/** Por que o golpe passou no vazio: solto e virado para outro lado, baixo demais ou de longe. */
const missTip = (c: LessonCtx) => c.input?.lockTarget !== c.foe.id ? 'Passou no vazio. Trave nele (Tab), chegue mais perto e golpeie de novo.'
  : c.me.combat.act === 'cut' && (c.me.combat.cut === 'll' || c.me.combat.cut === 'lr') ? 'O corte passou baixo demais. Suba a mira com o mouse, até "meio · peito".'
    : 'Passou no vazio. Chegue mais perto (W) e golpeie de novo.';

const hitOnMe = (e: SimEvent, c: LessonCtx) => e.type === 'hit' && e.victim === c.me.id && !e.deflected && e.damage > 2;

export const LESSONS: LessonDef[] = [
  {
    id: 'passos', title: 'Primeiros passos', goal: 'Ande até o boneco, trave a mira com Tab e corte dos dois lados.', keys: 'W A S D, Tab, botão esquerdo', need: 4,
    goals: [
      'Chegue bem perto do boneco: W A S D movem, o mouse vira a câmera.',
      'Aperte Tab para travar a mira nele (Tab de novo solta).',
      'Corte com o botão esquerdo. A seta junto da mira mostra de que lado o golpe vem; segure A (esquerda) ou D (direita) para escolher.',
      (c) => `Esse veio ${FROM[c.mem.side as -1 | 0 | 1]}. Agora um ${FROM[wanted(c)]}: ${holdFor(c)} e clique.`,
    ],
    stepKeys: ['W A S D, mouse', 'Tab', 'Botão esquerdo (+ A ou D)', (c) => `${holdFor(c)} + botão esquerdo`],
    unlocked: true, foeUnarmed: true, loadout: 'duelist', foe: 'gambeson', dist: 7, drive: post,
    // perto o bastante para o corte parado alcançar
    check: (c) => c.step === 0 ? c.me.distanceTo(c.foe) < 1.9 : c.step === 1 ? c.input?.lockTarget === c.foe.id : false,
    counts: (e, c) => {
      if (c.step < 2 || !myCut(e, c)) return false;
      if (c.step === 2) { c.mem.side = cutFrom(c); return true; }
      // o lado tem de vir da tecla (ou da postura da guarda direcional): sem ela os cortes só alternam sozinhos
      return cutFrom(c) === wanted(c) && c.me.combat.cutChosen;
    },
    tip: (e, c) => {
      if (c.step === 3 && myCut(e, c)) {
        const from = cutFrom(c), how = c.me.combat.stance ? `${cap(holdFor(c))} antes de clicar.` : `${cap(holdFor(c))} enquanto clica: é para segurar, não só tocar.`;
        if (from === 0) return `Esse veio de cima (a câmera está alta). Baixe a mira. ${how}`;
        return from !== wanted(c) ? `Esse veio ${FROM[from]}. ${how}` : `Esse trocou de lado sozinho (sem tecla os cortes alternam). ${how}`;
      }
      if (c.step >= 2 && e.type === 'hit' && e.attacker === c.me.id && e.kind === 'thrust') return 'Isso foi estocada (R). O corte é o botão esquerdo.';
      return c.step < 2 && myCut(e, c) ? (c.step === 0 ? 'Boa! Mas primeiro chegue perto dele.' : 'Boa! Agora trave a mira: Tab.') : null;
    },
    miss: (c) => c.step >= 2 ? missTip(c) : null,
  },
  {
    id: 'guarda', title: 'Guarda', goal: 'Segure o botão direito e pare 4 golpes na guarda.', keys: 'Botão direito', need: 4,
    loadout: 'duelist', foe: 'mail', dist: 2.6, drive: attacker(1.6),
    counts: (e, c) => (e.type === 'clash' && e.blocker === c.me.id && !e.parry) || (e.type === 'parry' && e.knight === c.me.id),
    tip: (e, c) => hitOnMe(e, c) ? 'Entrou. Segure o direito antes do golpe sair: a guarda vai sozinha para a linha dele.' : null,
  },
  {
    id: 'aparo', title: 'Aparo', goal: 'Aperte o direito logo antes do golpe chegar: apare 3.', keys: 'Botão direito no tempo', need: 3,
    loadout: 'duelist', foe: 'mail', dist: 2.6, drive: attacker(2),
    counts: (e, c) => e.type === 'parry' && e.knight === c.me.id,
    tip: (e, c) => e.type === 'clash' && e.blocker === c.me.id && !e.parry ? 'Bloqueou, mas cedo demais. Solte e aperte quando o anel fechar.'
      : hitOnMe(e, c) ? 'Tarde. Olhe o anel do aviso: aperte quando ele estiver quase fechado.' : null,
  },
  {
    id: 'perfeito', title: 'Aparo perfeito', goal: 'Aperte em cima da hora: 2 aparos perfeitos.', keys: 'Botão direito em cima da hora', need: 2,
    loadout: 'duelist', foe: 'mail', dist: 2.6, drive: attacker(2.2),
    counts: (e, c) => e.type === 'parry' && e.knight === c.me.id && e.perfect,
    tip: (e, c) => e.type === 'parry' && e.knight === c.me.id && !e.perfect ? 'Aparou, mas cedo. O perfeito é no último décimo de segundo.' : null,
  },
  {
    id: 'resposta', title: 'Resposta', goal: 'Apare e responda na hora com o esquerdo ou R: acerte 2 respostas.', keys: 'Direito no tempo, depois esquerdo ou R', need: 2,
    loadout: 'duelist', foe: 'mail', dist: 2.6, drive: attacker(2.4),
    counts: (e, c) => e.type === 'hit' && e.attacker === c.me.id && !!e.riposte && !e.deflected,
    tip: (e, c) => e.type === 'parry' && e.knight === c.me.id ? 'Agora! Golpeie enquanto ele está aberto.' : null,
    // o "agora" só vale enquanto a janela da resposta está aberta
    tipStale: (tip, c) => tip.startsWith('Agora') && c.me.combat.riposte <= 0,
    miss: missTip,
  },
  {
    id: 'fresta', title: 'Estocada na fresta', goal: 'Mire com a câmera e entre 3 estocadas numa fresta da placa: axila, virilha ou visor.', keys: 'R (a altura da câmera mira)', need: 3,
    loadout: 'duelist', foe: 'fullplate', dist: 2.2, drive: stander(false),
    counts: (e, c) => e.type === 'hit' && e.attacker === c.me.id && e.kind === 'thrust' && e.gap,
    tip: (e, c) => e.type === 'hit' && e.attacker === c.me.id && e.kind === 'thrust' && !e.gap ? 'Resvalou na placa. Baixe a mira para a virilha ou suba para o visor.'
      : e.type === 'hit' && e.attacker === c.me.id && e.kind === 'cut' ? 'Corte não entra na placa. Use a estocada (R).' : null,
    miss: missTip,
  },
  {
    id: 'chute', title: 'Chute', goal: 'Ele não larga a guarda. Chegue perto e quebre a guarda com o chute, 2 vezes.', keys: 'Q', need: 2,
    loadout: 'duelist', foe: 'mail', dist: 2.2, drive: stander(true),
    counts: (e, c) => e.type === 'kick' && e.knight === c.me.id && c.foe.combat.guardBreak > 0,
    tip: (e, c) => e.type === 'clash' && e.blocker === c.foe.id ? 'A guarda dele pega o golpe. Chute primeiro (Q).' : null,
  },
  {
    id: 'mordschlag', title: 'Mordschlag', goal: 'Segure F duas vezes (meio segundo cada) e a espada vira pela lâmina. Chegue a uns 1,5 m dele (é arma curta: a 2,5 m não alcança) e acerte 2 golpes de guarda e pomo na cabeça.', keys: 'segure F, segure F de novo, chegue perto, esquerdo mirando alto', showDist: true, need: 2,
    loadout: 'duelist', foe: 'fullplate', dist: 2.0, drive: stander(false),
    counts: (e, c) => e.type === 'hit' && e.attacker === c.me.id && e.kind === 'blunt' && e.region === 'head' && c.me.combat.grip === 'mordschlag',
    tip: (e, c) => e.type === 'hit' && e.attacker === c.me.id && e.kind === 'blunt' && e.region !== 'head' ? 'Pegou, mas não na cabeça. Mire mais alto.'
      : e.type === 'hit' && e.attacker === c.me.id && e.kind !== 'blunt' ? 'Ainda com o fio. Segure F até a espada virar.' : null,
    tipStale: (tip, c) => tip.startsWith('Ainda com o fio') && c.me.combat.grip === 'mordschlag',
    miss: missTip,
  },
  {
    id: 'agarrar', title: 'Agarrar', goal: 'Agarrar vence a guarda. C agarra; segurando, o esquerdo derruba. Derrube 2 vezes.', keys: 'C, depois esquerdo', need: 2,
    loadout: 'duelist', foe: 'mail', dist: 2.2, drive: stander(true),
    counts: (e, c) => e.type === 'grapple' && e.knight === c.me.id && e.move === 'throw' && e.ok,
    tip: (e, c) => e.type === 'grab' && e.knight === c.me.id && !e.ok ? 'Errou a mão. Chegue mais perto (pouco mais de um metro) e de frente.'
      : e.type === 'grapple' && e.knight === c.me.id && !e.ok ? 'Ele escapou. Tente de novo: a chance aparece no painel.' : null,
  },
  {
    id: 'execucao', title: 'Execução', goal: 'Derrube (C e esquerdo, ou chute) e aperte E perto dele caído: execute.', keys: 'C, esquerdo, E', need: 1,
    loadout: 'duelist', foe: 'mail', dist: 2.2, drive: stander(false),
    counts: (e, c) => e.type === 'execution' && e.knight === c.me.id,
    tip: (e, c) => e.type === 'grapple' && e.knight === c.me.id && e.move === 'throw' && e.ok ? 'Caiu! Chegue perto e aperte E.' : null,
    // ele se levantou (a folga é o tempo de a queda começar)
    tipStale: (_tip, c, age) => age > 0.5 && c.foe.state !== 'down' && c.foe.state !== 'crawl',
  },
  {
    id: 'bandagem', title: 'Bandagem', goal: 'Leve um corte que sangre (ele recua depois). Aperte B uma vez e fique longe até a barra encher.', keys: 'B (um toque, 2,4 s)', need: 1,
    loadout: 'gambeson', foe: 'mail', dist: 2.6,
    // ataca até você sangrar; depois se afasta e espera
    drive: (c, out) => { if (c.me.bleed > 0.05 || c.me.combat.act === 'bandage') { face(c, out, 6); return; } bandageFoe(c, out); },
    counts: (e, c) => e.type === 'bandage' && e.knight === c.me.id && e.phase === 'done',
    tip: (e, c) => hitOnMe(e, c) && c.me.bleed > 0.05 ? 'Está sangrando (a barra vermelha cai sozinha). Afaste-se e aperte B.'
      : e.type === 'bandage' && e.knight === c.me.id && e.phase === 'cut' ? 'Interrompido. Afaste-se e aperte B de novo.' : null,
  },
];
const bandageFoe = attacker(1.4);

export const lessonById = (id: string) => LESSONS.find((l) => l.id === id) ?? null;

/** Chave no navegador das lições já concluídas (lista de ids). */
export const LESSONS_DONE_KEY = 'juizo.lessons';

/** Lê a lista salva de lições concluídas; ignora lixo e ids que não existem mais. */
export function parseLessonsDone(raw: string | null): Set<string> {
  const ids = new Set(LESSONS.map((l) => l.id));
  try {
    const v: unknown = JSON.parse(raw ?? '[]');
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && ids.has(x)) : []);
  } catch { return new Set(); }
}

/** Andamento de uma lição: conta pelos eventos e guarda a dica mais recente. */
export class LessonRun {
  readonly def: LessonDef;
  count = 0;
  doneAt = -1;
  tip: string | null = null;
  tipAt = -1;
  /** última vez que contou (o HUD pisca) */
  scoredAt = -1;
  private readonly ctx: LessonCtx;
  get foe() { return this.ctx.foe; }

  constructor(def: LessonDef, me: Knight, foe: Knight) {
    this.def = def;
    this.ctx = { t: 0, tick: 0, me, foe, step: 0, input: null, mem: {} };
  }

  get done() { return this.doneAt >= 0; }
  /** objetivo e teclas do passo atual */
  get goal() { return this.stepText(this.def.goals, this.def.goal); }
  get keys() { return this.stepText(this.def.stepKeys, this.def.keys); }
  /** meu golpe estava no meio do caminho no passo anterior */
  private striking = false;
  private stepText(list: StepText[] | undefined, fallback: string) {
    if (!list) return fallback;
    const s = list[Math.min(this.count, list.length - 1)];
    return typeof s === 'string' ? s : s(this.ctx);
  }
  get t() { return this.ctx.t; }

  /** Entrada do boneco neste passo (antes de `sim.step`). */
  drive(out: InputFrame) {
    if (this.ctx.foe.dead) { out.buttons = 0; out.moveX = 0; out.moveZ = 0; return; }
    this.def.drive(this.ctx, out);
  }

  /** Eventos do passo (depois de `sim.step`); `input`: a entrada do jogador neste passo. */
  onEvents(events: readonly SimEvent[], input: InputFrame | null = null) {
    const c = this.ctx;
    c.input = input;
    for (const e of events) {
      c.step = this.count;
      // o aviso antigo não fica na tela depois de um acerto novo: qualquer lance de combate novo o apaga (a dica nova, se houver, entra abaixo)
      if (this.tip && (e.type === 'hit' || e.type === 'parry' || e.type === 'clash' || e.type === 'kick' || e.type === 'grapple' || e.type === 'grab' || e.type === 'execution' || e.type === 'bandage')) this.tip = null;
      if (!this.done && this.def.counts(e, c)) { this.score(); continue; }
      const tip = !this.done && this.def.tip ? this.def.tip(e, c) : null;
      if (tip) { this.tip = tip; this.tipAt = c.t; }
    }
    c.step = this.count;
    if (!this.done && this.def.check?.(c)) this.score();
    // golpe meu que acabou sem tocar em nada: a lição diz por quê
    const cb = c.me.combat, attack = cb.act === 'cut' || cb.act === 'thrust' || cb.act === 'mord', strike = attack && cb.phase === 'strike';
    if (this.striking && attack && cb.phase === 'recover' && !cb.hitVictims.size && !this.done) {
      const tip = this.def.miss?.(c);
      if (tip) { this.tip = tip; this.tipAt = c.t; }
    }
    this.striking = strike;
    if (this.tip && this.def.tipStale?.(this.tip, c, c.t - this.tipAt)) this.tip = null;
    c.tick++; c.t = c.tick / 60;
  }

  private score() {
    const c = this.ctx;
    this.count++; this.scoredAt = c.t; c.step = this.count;
    // passou de passo: a dica do passo anterior não vale mais
    if (this.def.goals) this.tip = null;
    if (this.count >= this.def.need) { this.doneAt = c.t; this.tip = null; }
  }
}
