// Andar em chão inclinado (cavaleiro e cavalo, cápsulas CharacterVirtual).
// A velocidade pedida é horizontal. Mandada assim ao Jolt, ela bate na rampa e é projetada no plano: perde cos²θ.
// Como a velocidade real é relida a cada passo e acelerada de novo a partir dela, a perda se acumulava: correndo a
// 20° o cavaleiro estabilizava em ~1,3 m/s (era 4,3 no plano). Aqui a velocidade vai já deitada no plano do chão,
// com a mesma componente horizontal; a subida fica mais lenta só pelo fator suave de uphillFactor, aplicado ao alvo.
import type JoltNS from 'jolt-physics/wasm-compat';

/** Normal do chão sob a cápsula (do último update). Objeto fixo: sem lixo de memória por passo. */
export interface GroundN { x: number; y: number; z: number }
export const newGroundN = (): GroundN => ({ x: 0, y: 1, z: 0 });

/** Abaixo disso (normal quase deitada: parede, borda do heightfield) não se deita a velocidade no plano. */
const MIN_NY = 0.5;

/** Lê a normal do chão do último update da cápsula para `out` (para cima se não há chão de apoio). */
export function readGroundNormal(char: JoltNS.CharacterVirtual, onGround: boolean, out: GroundN): GroundN {
  if (!onGround) { out.x = 0; out.y = 1; out.z = 0; return out; }
  const n = char.GetGroundNormal();
  out.x = n.GetX(); out.y = n.GetY(); out.z = n.GetZ();
  if (!(out.y >= MIN_NY)) { out.x = 0; out.y = 1; out.z = 0; }
  return out;
}

/** Componente vertical que põe a velocidade horizontal (vx, vz) sobre o plano do chão, sem mudar a horizontal. */
export function alongGround(n: GroundN, vx: number, vz: number): number {
  return -(n.x * vx + n.z * vz) / n.y;
}

/** Subida por metro andado na horizontal na direção (dx, dz) unitária: + subindo, − descendo. */
export function riseAlong(n: GroundN, dx: number, dz: number): number {
  return -(n.x * dx + n.z * dz) / n.y;
}

/** Fator da velocidade-alvo subindo: 1 − k·subida (subida limitada a 45°). Descida sem bônus. Suave e proposital:
 *  com k = 0,3 o cavaleiro anda 89% a 20° e 83% a 30°. */
export function uphillFactor(n: GroundN, dx: number, dz: number, k: number): number {
  const r = riseAlong(n, dx, dz);
  return r > 0 ? 1 - k * (r < 1 ? r : 1) : 1;
}
