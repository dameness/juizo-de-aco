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
}

export interface LessonDef {
  id: string;
  title: string;
  /** o que fazer, em uma frase */
  goal: string;
  /** teclas que a lição usa (HUD) */
  keys: string;
  need: number;
  /** conjunto do jogador e do boneco */
  loadout: string;
  foe: string;
  /** distância inicial entre os dois (m) */
  dist: number;
  /** o boneco: escreve a entrada dele a cada passo */
  drive(c: LessonCtx, out: InputFrame): void;
  /** este evento conta para o objetivo? */
  counts(e: SimEvent, c: LessonCtx): boolean;
  /** dica quando algo dá errado (ou null) */
  tip?(e: SimEvent, c: LessonCtx): string | null;
}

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

const hitOnMe = (e: SimEvent, c: LessonCtx) => e.type === 'hit' && e.victim === c.me.id && !e.deflected && e.damage > 2;

export const LESSONS: LessonDef[] = [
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
  },
  {
    id: 'fresta', title: 'Estocada na fresta', goal: 'Mire com a câmera e entre 3 estocadas numa fresta da placa: axila, virilha ou visor.', keys: 'R (a altura da câmera mira)', need: 3,
    loadout: 'duelist', foe: 'fullplate', dist: 2.2, drive: stander(false),
    counts: (e, c) => e.type === 'hit' && e.attacker === c.me.id && e.kind === 'thrust' && e.gap,
    tip: (e, c) => e.type === 'hit' && e.attacker === c.me.id && e.kind === 'thrust' && !e.gap ? 'Resvalou na placa. Baixe a mira para a virilha ou suba para o visor.'
      : e.type === 'hit' && e.attacker === c.me.id && e.kind === 'cut' ? 'Corte não entra na placa. Use a estocada (R).' : null,
  },
  {
    id: 'chute', title: 'Chute', goal: 'Ele não larga a guarda. Chegue perto e quebre a guarda com o chute, 2 vezes.', keys: 'Q', need: 2,
    loadout: 'duelist', foe: 'mail', dist: 2.2, drive: stander(true),
    counts: (e, c) => e.type === 'kick' && e.knight === c.me.id && c.foe.combat.guardBreak > 0,
    tip: (e, c) => e.type === 'clash' && e.blocker === c.foe.id ? 'A guarda dele pega o golpe. Chute primeiro (Q).' : null,
  },
  {
    id: 'mordschlag', title: 'Mordschlag', goal: 'F duas vezes vira a espada pela lâmina. Acerte 2 golpes de guarda e pomo na cabeça.', keys: 'F F, depois esquerdo mirando alto', need: 2,
    loadout: 'duelist', foe: 'fullplate', dist: 2.0, drive: stander(false),
    counts: (e, c) => e.type === 'hit' && e.attacker === c.me.id && e.kind === 'blunt' && e.region === 'head' && c.me.combat.grip === 'mordschlag',
    tip: (e, c) => e.type === 'hit' && e.attacker === c.me.id && e.kind === 'blunt' && e.region !== 'head' ? 'Pegou, mas não na cabeça. Mire mais alto.'
      : e.type === 'hit' && e.attacker === c.me.id && e.kind !== 'blunt' ? 'Ainda com o fio. Aperte F até a espada virar.' : null,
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
  },
  {
    id: 'bandagem', title: 'Bandagem', goal: 'Leve um corte que sangre (ele recua depois). Parado, aperte B e enfaixe a ferida.', keys: 'B (parado, 2,4 s)', need: 1,
    loadout: 'gambeson', foe: 'mail', dist: 2.6,
    // ataca até você sangrar; depois se afasta e espera
    drive: (c, out) => { if (c.me.bleed > 0.05 || c.me.combat.act === 'bandage') { face(c, out, 6); return; } bandageFoe(c, out); },
    counts: (e, c) => e.type === 'bandage' && e.knight === c.me.id && e.done,
    tip: (e, c) => hitOnMe(e, c) && c.me.bleed > 0.05 ? 'Está sangrando (a barra vermelha cai sozinha). Pare e aperte B.'
      : e.type === 'bandage' && e.knight === c.me.id && !e.done && c.me.combat.act !== 'bandage' ? 'Interrompido. Fique parado até terminar.' : null,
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
    this.ctx = { t: 0, tick: 0, me, foe };
  }

  get done() { return this.doneAt >= 0; }
  get t() { return this.ctx.t; }

  /** Entrada do boneco neste passo (antes de `sim.step`). */
  drive(out: InputFrame) {
    if (this.ctx.foe.dead) { out.buttons = 0; out.moveX = 0; out.moveZ = 0; return; }
    this.def.drive(this.ctx, out);
  }

  /** Eventos do passo (depois de `sim.step`). */
  onEvents(events: readonly SimEvent[]) {
    const c = this.ctx;
    for (const e of events) {
      if (!this.done && this.def.counts(e, c)) {
        this.count++; this.scoredAt = c.t;
        if (this.count >= this.def.need) { this.doneAt = c.t; this.tip = null; }
        continue;
      }
      const tip = !this.done && this.def.tip ? this.def.tip(e, c) : null;
      if (tip) { this.tip = tip; this.tipAt = c.t; }
    }
    c.tick++; c.t = c.tick / 60;
  }
}
