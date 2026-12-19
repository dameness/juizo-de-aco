// Ícones dos itens do inventário (SVG em linha, traço na cor do texto): um por arma, por peça de armadura e por
// munição/cura. Desenhados à mão em 32×32, em diagonal como num inventário de RPG.
import type { Item } from '../sim/knight/equipment.ts';
import { PIECES } from '../sim/data.ts';

const S = (body: string) => `<svg class="it-i" viewBox="0 0 32 32" aria-hidden="true">${body}</svg>`;
// lâmina em diagonal (de baixo-esquerda para cima-direita), com guarda e punho; `len` 0..1 e `w` largura
const blade = (len: number, w: number, guard = 5, pommel = true, grip = 4) => {
  const ex = 6 + 21 * len, ey = 26 - 21 * len;
  return `<path d="M9.5 22.5 L${ex - w} ${ey + w * 0.3} L${ex} ${ey} L${ex - w * 0.3} ${ey + w} Z" class="f"/>`
    + `<path d="M${9.5 - guard * 0.7} ${22.5 - guard * 0.7} L${9.5 + guard * 0.7} ${22.5 + guard * 0.7}"/>`
    + `<path d="M9.5 22.5 L${9.5 - grip} ${22.5 + grip}"/>` + (pommel ? `<circle cx="${9.5 - grip - 1}" cy="${22.5 + grip + 1}" r="1.6" class="f"/>` : '');
};

const WEAPON: Record<string, string> = {
  dagger: S(blade(0.42, 2.2, 3.5, true, 3)),
  arming: S(blade(0.72, 2.2, 5)),
  bastard: S(blade(0.8, 2.4, 5.5, true, 5)),
  longsword: S(blade(0.86, 2.3, 6, true, 6)),
  montante: S(blade(0.95, 2.8, 7.5, true, 7)),
  axe: S('<path d="M7 27 L24 6"/><path d="M19 7 C24 8 27 12 27 17 C24 15 21 14 18 14 Z" class="f"/>'),
  mace: S('<path d="M7 27 L19 12"/><path d="M19 7 L24 9 L26 14 L23 19 L18 18 L16 13 Z" class="f"/><path d="M21 6 L21 4 M27 12 L29 12 M24 20 L25 22"/>'),
  spear: S('<path d="M4 28 L22 10"/><path d="M22 10 L25 4 L28 7 Z" class="f"/><path d="M19 11 L21 13"/>'),
  bow: S('<path d="M8 4 C22 8 24 24 28 28" /><path d="M8 4 L28 28" class="thin"/><path d="M5 15 L19 15" /><path d="M19 13 L22 15 L19 17" class="f"/>'),
  crossbow: S('<path d="M10 22 L24 8"/><path d="M8 14 C12 10 18 8 22 6" /><path d="M18 26 C22 22 24 16 26 10"/><path d="M8 14 L18 26" class="thin"/><path d="M10 22 L6 26 L8 28 L12 24 Z" class="f"/>'),
  staff: S('<path d="M7 28 L21 10"/><path d="M21 10 L19 6 M21 10 L25 8 M21 10 L24 13"/><path d="M24 3 L27 6 L24 9 L21 6 Z" class="f gem"/>'),
};

const ARMOR_SLOT: Record<string, string> = {
  helmet: S('<path d="M7 20 C7 10 11 5 16 5 C21 5 25 10 25 20 L25 25 L7 25 Z" class="f"/><path d="M11 16 L21 16" class="cut"/><path d="M16 16 L16 25" class="cut"/>'),
  chest: S('<path d="M8 6 L12 5 C13 8 19 8 20 5 L24 6 L26 12 L24 14 L23 26 L9 26 L8 14 L6 12 Z" class="f"/><path d="M16 9 L16 24" class="cut"/>'),
  arms: S('<path d="M9 6 C13 4 17 6 17 10 L16 16 L22 22 L19 25 L12 18 L9 12 Z" class="f"/><path d="M13 14 L17 13" class="cut"/>'),
  gauntlets: S('<path d="M10 27 L10 15 C10 12 12 11 13 11 L13 6 L15 6 L15 10 L17 10 L17 5 L19 5 L19 10 L21 10 L21 7 L23 7 L23 17 C23 22 20 24 20 27 Z" class="f"/>'),
  legs: S('<path d="M10 4 L22 4 L22 10 L20 27 L17 27 L16 13 L15 27 L12 27 L10 10 Z" class="f"/><path d="M10 10 L22 10" class="cut"/>'),
};
// elmos e peças com cara própria
const ARMOR_PIECE: Record<string, string> = {
  hood: S('<path d="M6 26 C6 13 10 5 16 5 C22 5 26 13 26 26 Z" class="f"/><path d="M11 24 C11 16 13 12 16 12 C19 12 21 16 21 24 Z" class="hole"/>'),
  coif: S('<path d="M7 26 C7 12 11 6 16 6 C21 6 25 12 25 26 Z" class="f mail"/><path d="M12 20 C12 14 14 12 16 12 C18 12 20 14 20 20 Z" class="hole"/>'),
  kettle: S('<path d="M3 19 L29 19 L26 22 L6 22 Z" class="f"/><path d="M9 19 C9 11 12 7 16 7 C20 7 23 11 23 19 Z" class="f"/>'),
  robe: S('<path d="M11 5 L21 5 L24 12 L27 28 L5 28 L8 12 Z" class="f"/><path d="M11 5 C13 9 19 9 21 5" class="cut"/>'),
  hauberk: S('<path d="M8 6 L12 5 C13 8 19 8 20 5 L24 6 L27 14 L24 15 L24 27 L8 27 L8 15 L5 14 Z" class="f mail"/>'),
  brigandine: S('<path d="M8 6 L12 5 C13 8 19 8 20 5 L24 6 L26 12 L24 14 L23 26 L9 26 L8 14 L6 12 Z" class="f"/><circle cx="12" cy="13" r="0.9" class="dot"/><circle cx="20" cy="13" r="0.9" class="dot"/><circle cx="12" cy="19" r="0.9" class="dot"/><circle cx="20" cy="19" r="0.9" class="dot"/><circle cx="16" cy="16" r="0.9" class="dot"/>'),
};

const OTHER: Record<string, string> = {
  arrows: S('<path d="M5 27 L22 10 M9 28 L26 11 M5 23 L22 6"/><path d="M22 10 L23 6 L26 9 Z M26 11 L27 7 L30 10 Z M22 6 L23 2 L26 5 Z" class="f"/><path d="M5 27 L4 24 M5 27 L8 28" class="thin"/>'),
  bolts: S('<path d="M6 26 L22 10 M10 28 L26 12"/><path d="M22 10 L25 6 L26 9 Z M26 12 L29 8 L30 11 Z" class="f"/><path d="M6 26 L5 22 M6 26 L10 27 M10 28 L9 24" class="thin"/>'),
  bandage: S('<rect x="6" y="9" width="20" height="14" rx="7" class="f"/><path d="M13 12 L13 20 M9 16 L17 16" class="cross"/><path d="M20 9 L20 23" class="cut"/>'),
};

/** Ícone SVG do item (string HTML). */
export function itemIcon(it: Item): string {
  if (it.kind === 'weapon') return WEAPON[it.type] ?? WEAPON.arming;
  if (it.kind === 'armor') return ARMOR_PIECE[it.piece] ?? ARMOR_SLOT[PIECES[it.piece]?.slot] ?? ARMOR_SLOT.chest;
  return OTHER[it.kind] ?? '';
}
/** Ícone por tipo de pilha (flechas, virotes, bandagens). */
export function stackIcon(kind: string): string { return OTHER[kind] ?? ''; }
