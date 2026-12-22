// InputFrame: a única forma de dirigir um cavaleiro. Jogador, bot e rede só produzem isto.
import { widenNumbers } from './shapes.ts';
export const BTN = {
  ATTACK: 1 << 0, // botão esquerdo: corte (segurar carrega)
  THRUST: 1 << 1, // R: estocada
  GUARD: 1 << 2, // botão direito: guarda; apertar no tempo = parry
  ROLL: 1 << 3, // espaço: cambalhota
  SPRINT: 1 << 4, // shift
  KICK: 1 << 5, // Q
  GRIP: 1 << 6, // F: troca empunhadura
  INTERACT: 1 << 7, // E: interagir, saquear, executar
  BANDAGE: 1 << 8, // B: bandagem
  SWAP: 1 << 9, // troca de arma (roda / 1-2-3)
  DROP: 1 << 10, // larga a arma atual
  GRAB: 1 << 11, // C: agarrar (luta de armadura: derrubar, desarmar, pomo no rosto, empurrar)
  // bits 12-13: postura da guarda direcional (STANCE_SHIFT)
  JOG: 1 << 14, // câmera livre: andando solto, trota (mais rápido que andar, sem gastar fôlego)
  DRINK: 1 << 15, // H: bebe o elixir de ervas (fôlego e vigor)
  SPECIAL: 1 << 16, // T: com lança, segurar mira e soltar arremessa; com escudo no braço, golpe de escudo
} as const;

/** Guarda direcional (opção do jogador): a postura vai em 2 bits dos botões. 0 = guarda automática. */
export const STANCE_SHIFT = 12;
export const STANCE = { auto: 0, left: 1, top: 2, right: 3 } as const;
export function stanceOf(buttons: number): number { return (buttons >> STANCE_SHIFT) & 3; }
export function withStance(buttons: number, stance: number): number { return (buttons & ~(3 << STANCE_SHIFT)) | ((stance & 3) << STANCE_SHIFT); }

export interface InputFrame {
  /** Movimento no referencial da câmera: x = direita(+)/esquerda(-), z = frente(+)/trás(-). */
  moveX: number;
  moveZ: number;
  /** Yaw da câmera/olhar em radianos (0 = +Z do mundo). */
  yaw: number;
  /** Pitch da câmera em radianos (+ = olhando para cima). Define a altura do golpe. */
  pitch: number;
  /** Botões segurados (bitmask de BTN). Bordas são detectadas pela sim. */
  buttons: number;
  /** Alvo travado (id do cavaleiro) ou -1. */
  lockTarget: number;
  /** Slot de arma desejado (0..2) ou -1 para manter. */
  slot: number;
  /** Ação de inventário (battle royale) empacotada (src/sim/br/inv.ts); 0 = nenhuma. Vale quando muda de um passo
   *  para o outro (repetida igual não conta de novo: o servidor repete a última entrada quando falta uma). */
  inv: number;
  /** uid do item da ação de inventário. */
  invItem: number;
}

export function neutralInput(yaw = 0): InputFrame {
  return { moveX: 0, moveZ: 0, yaw, pitch: 0, buttons: 0, lockTarget: -1, slot: -1, inv: 0, invItem: 0 };
}

export function cloneInput(i: InputFrame): InputFrame { return { ...i }; }

/** Campos do InputFrame que levam fração (ver shapes.ts). Os literais de InputFrame compartilham a forma: alargar
 *  um exemplar aqui, na carga do módulo, vale para todos. */
export const INPUT_REAL = ['moveX', 'moveZ', 'yaw', 'pitch'] as const;
widenNumbers(neutralInput(), INPUT_REAL);

/** Quantiza para rede/replay (determinismo entre máquinas). */
export function quantizeInput(i: InputFrame): InputFrame {
  const q = (v: number, s: number) => Math.round(v * s) / s;
  return {
    moveX: q(i.moveX, 127), moveZ: q(i.moveZ, 127),
    yaw: q(i.yaw, 10000), pitch: q(i.pitch, 10000),
    buttons: i.buttons | 0, lockTarget: i.lockTarget | 0, slot: i.slot | 0, inv: i.inv | 0, invItem: i.invItem | 0,
  };
}
