// Camadas do three (bits do Object3D.layers): quem aparece em cada passe de desenho.
import type * as THREE from 'three/webgpu';

export const LAYER = {
  /** a câmera do jogo */
  main: 0,
  /** o espelho do chão molhado do pátio (só o que vale a pena refletir) */
  mirror: 1,
  /** quem faz sombra em movimento (gente, cavalos, objetos soltos): é só o que entra no mapa de sombra do Mínimo e do
   *  Baixo, onde a sombra do cenário vem assada (lightbake.ts) */
  shadow: 2,
} as const;

/** Faz sombra em todos os presets (o cenário parado só faz no mapa de sombra do Médio para cima). */
export function castsShadow(o: THREE.Object3D) { o.castShadow = true; o.layers.enable(LAYER.shadow); }
/** Também aparece no espelho do chão molhado. */
export function mirrored(o: THREE.Object3D) { o.layers.enable(LAYER.mirror); }
