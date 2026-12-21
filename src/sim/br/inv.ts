// Inventário do battle royale: ações compactas que viajam no InputFrame (jogador, bot e rede).
// Cada ação é "mova o item `uid` do lugar `src` para o lugar `dst`" (ou abrir/fechar o painel); a sim valida e aplica
// no passo seguinte (alcance, linha de visão, item ainda lá, vaga certa). Dois inteiros no fio: `inv` e `invItem`.
import type { Slot } from '../data.ts';

/** Vagas da bolsa (armas, escudos e peças de armadura sobressalentes). */
export const BAG_SIZE = 6;
/** Alcance do painel: até onde o baú/corpo e os itens do chão ficam ao alcance da mão (m). */
export const INV_REACH = 2.5;

// ---- lugares ----
/** Vagas de armadura 0..4 na ordem de SLOTS (elmo, peitoral, braços, manoplas, pernas). */
export const L_ARMOR = 0;
export const L_SWORD0 = 5;
export const L_SWORD1 = 6;
export const L_DAGGER = 7;
export const L_ARROWS = 8;
export const L_BOLTS = 9;
export const L_BANDAGE = 10;
export const L_ELIXIR = 11;
/** Escudo no braço esquerdo. */
export const L_SHIELD = 12;
/** Bolsa: L_BAG..L_BAG+BAG_SIZE-1 */
export const L_BAG = 16;
/** O baú/corpo aberto no painel. */
export const L_CONT = 32;
/** O chão ao alcance (larga ali; pega dali). */
export const L_GROUND = 33;
/** Destino automático: a sim escolhe (veste o melhor, guarda na bolsa, troca). */
export const L_AUTO = 63;

export const ARMOR_LOC: Record<Slot, number> = { helmet: 0, chest: 1, arms: 2, gauntlets: 3, legs: 4 };
export const isBagLoc = (l: number) => l >= L_BAG && l < L_BAG + BAG_SIZE;
export const isArmorLoc = (l: number) => l >= L_ARMOR && l < L_ARMOR + 5;
export const isSwordLoc = (l: number) => l === L_SWORD0 || l === L_SWORD1;
/** Lugar do próprio cavaleiro (equipamento, munição, bolsa). */
export const isOwnLoc = (l: number) => (l >= 0 && l <= L_SHIELD) || isBagLoc(l);

// ---- operações ----
export const OP_MOVE = 1;
/** abre o painel (no baú/corpo ao alcance, se houver; senão só as proximidades) */
export const OP_OPEN = 2;
export const OP_CLOSE = 3;

export interface InvAction { op: number; src: number; dst: number; seq: number }

/** Empacota a ação: seq (2 bits, para a mesma ação repetida contar de novo), op (4), src (6), dst (6). */
export function packInv(op: number, src = 0, dst = 0, seq = 0): number {
  return ((seq & 3) | ((op & 15) << 2) | ((src & 63) << 6) | ((dst & 63) << 12)) >>> 0;
}
export function unpackInv(v: number): InvAction {
  return { seq: v & 3, op: (v >> 2) & 15, src: (v >> 6) & 63, dst: (v >> 12) & 63 };
}

// ---- recusas (a sim decide; o evento 'invFail' leva o código para a interface do cavaleiro que agiu) ----
/** caído, montado, agarrado, painel fechado */
export const R_BUSY = 1;
/** o item saiu do alcance da mão */
export const R_FAR = 2;
/** o item já não está lá (outro pegou) */
export const R_GONE = 3;
/** a vaga não aceita esse item */
export const R_FIT = 4;
/** bolsa sem vaga livre */
export const R_BAG_FULL = 5;
export const R_ARROWS_FULL = 6;
export const R_BOLTS_FULL = 7;
export const R_BANDAGES_FULL = 8;
/** pegar automático de flechas sem arco (arrastar ainda leva) */
export const R_NO_BOW = 9;
/** pegar automático de virotes sem besta (arrastar ainda leva) */
export const R_NO_XBOW = 10;
export const R_ELIXIRS_FULL = 11;
