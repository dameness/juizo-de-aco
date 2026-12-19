// Torneio: escada de campeões (data/tourney.json), um duelo por vez, chefe no fim.
// Estado puro e serializável: a UI guarda no localStorage; a partida só recebe o campeão da vez.
import tourneyJson from '../../data/tourney.json' with { type: 'json' };
import { DIFFICULTIES, type BotStyle, type DiffDef, type Difficulty } from '../sim/ai/duelist.ts';

export interface Champion {
  id: string; name: string; title: string; loadout: string;
  difficulty: Difficulty | DiffDef; style: Partial<BotStyle>; intro: string; boss?: boolean;
}

export const CHAMPIONS = tourneyJson.champions as Champion[];
/** Derrotas toleradas no torneio inteiro (cada uma repete a mesma luta). */
export const TOURNEY_CHANCES = tourneyJson.chances;

export function championById(id: string): Champion | undefined { return CHAMPIONS.find((c) => c.id === id); }
export function championDiff(c: Champion): DiffDef { return typeof c.difficulty === 'string' ? DIFFICULTIES[c.difficulty] : c.difficulty; }
/** "Sir Osric, a Agulha" */
export function championName(c: Champion): string { return c.boss ? c.name : `${c.name}, ${c.title}`; }

export interface TourneyState {
  loadout: string;
  /** luta atual (0 = primeira); igual a CHAMPIONS.length quando venceu tudo */
  stage: number;
  /** derrotas que ainda pode ter */
  chances: number;
  /** acabou: campeão ou sem chances */
  over: boolean;
  won: boolean;
}

export function newTourney(loadout: string): TourneyState {
  return { loadout, stage: 0, chances: TOURNEY_CHANCES, over: false, won: false };
}

export function currentChampion(s: TourneyState): Champion | null { return s.over ? null : CHAMPIONS[s.stage] ?? null; }

/** Resultado de uma luta (não altera `s`). */
export function afterBout(s: TourneyState, won: boolean): TourneyState {
  if (s.over) return s;
  if (won) {
    const stage = s.stage + 1;
    return { ...s, stage, over: stage >= CHAMPIONS.length, won: stage >= CHAMPIONS.length };
  }
  const chances = s.chances - 1;
  return { ...s, chances: Math.max(0, chances), over: chances < 0 };
}

/** Lê um estado salvo, descartando o que não faz sentido. */
export function parseTourney(raw: string | null): TourneyState | null {
  try {
    const s = JSON.parse(raw ?? 'null') as TourneyState | null;
    if (!s || typeof s.stage !== 'number' || typeof s.chances !== 'number' || typeof s.loadout !== 'string') return null;
    if (s.stage < 0 || s.stage > CHAMPIONS.length || s.chances < 0 || s.chances > TOURNEY_CHANCES) return null;
    // passou do último campeão (salvo com a escada antiga, ou editado): é campeão, não uma luta que não existe
    const done = s.stage >= CHAMPIONS.length;
    return { loadout: s.loadout, stage: s.stage, chances: s.chances, over: !!s.over || done, won: done || (!!s.won && !!s.over) };
  } catch { return null; }
}
