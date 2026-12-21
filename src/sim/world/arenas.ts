// Mapas pequenos: sandbox de testes e o pátio do castelo (duelo).
import { q4, qFromYaw, v3 } from '../math.ts';
import type { LightDef, StaticBox, WorldDef } from './types.ts';

const box = (x: number, y: number, z: number, hx: number, hy: number, hz: number, mat: StaticBox['mat'], tag: string, yaw = 0): StaticBox =>
  ({ pos: v3(x, y, z), half: v3(hx, hy, hz), rot: yaw ? qFromYaw(q4(), yaw) : q4(), mat, tag });

/** Chão plano grande com alguns obstáculos: usado em testes e na F0/F1. */
export function sandboxWorld(): WorldDef {
  const statics: StaticBox[] = [box(0, -0.5, 0, 60, 0.5, 60, 'mud', 'ground')];
  statics.push(box(6, 1, 6, 0.5, 1, 0.5, 'stone', 'pillar'));
  statics.push(box(-7, 0.4, 4, 1.2, 0.4, 0.6, 'wood', 'crate', 0.4));
  statics.push(box(0, 1.5, -12, 8, 1.5, 0.5, 'stone', 'wall'));
  return {
    name: 'sandbox', statics, spawns: [{ pos: v3(0, 0, -2), yaw: 0 }, { pos: v3(0, 0, 2), yaw: Math.PI }],
    lights: [{ pos: v3(4, 2.2, -11.3), color: 0xff8a3a, intensity: 30, range: 14, kind: 'torch' }],
    radius: 50, acoustic: 'open', ambience: 'dusk',
  };
}

/** Chão plano sem obstáculos (testes de combate). */
export function flatWorld(): WorldDef {
  return {
    name: 'flat', statics: [box(0, -0.5, 0, 40, 0.5, 40, 'mud', 'ground')], spawns: [{ pos: v3(0, 0, -1), yaw: 0 }, { pos: v3(0, 0, 1), yaw: Math.PI }],
    lights: [], radius: 30, acoustic: 'open', ambience: 'dusk',
  };
}

/**
 * Pátio do castelo (duelo): quadra de pedra cercada por muralhas, torres nos cantos, portão com grade baixada,
 * fachada da torre de menagem ao norte, galeria de madeira a leste e brecha em ruínas a oeste. Centro livre para o duelo.
 */
export function courtyardWorld(): WorldDef {
  const S: StaticBox[] = [];
  const W = 12.8, D = 10.8, H = 4;
  S.push(box(0, -0.5, 0, 34, 0.5, 34, 'cobble', 'ground'));
  // muralhas
  S.push(box(0, H + 2, D + 0.4, W + 0.8, H + 2, 1.2, 'stone', 'keep')); // fachada da menagem (mais alta)
  S.push(box(-7.6, H, -D, 5.2, H, 0.8, 'stone', 'wall'));
  S.push(box(7.6, H, -D, 5.2, H, 0.8, 'stone', 'wall'));
  S.push(box(0, H + 1.6, -D, 2.4, H - 1.6, 0.8, 'stone', 'wall')); // arco acima do portão
  S.push(box(0, 1.2, -D + 0.25, 2.4, 1.2, 0.06, 'metal', 'portcullis'));
  S.push(box(0, 1.2, -D - 0.2, 2.4, 1.2, 0.12, 'wood', 'gate'));
  S.push(box(W, H, 0, 0.8, H, D, 'stone', 'wall'));
  S.push(box(-W, H, 5, 0.8, H, 5.8, 'stone', 'wall'));
  S.push(box(-W, 1.4, -6.6, 0.8, 1.4, 4.2, 'stone', 'ruin')); // trecho desabado
  S.push(box(-W, 1.0, -1.6, 0.8, 1.0, 0.9, 'stone', 'ruin'));
  // torres nos cantos
  for (const [x, z] of [[-W, D], [W, D], [-W, -D], [W, -D]] as const) S.push(box(x, 6.5, z, 2.3, 6.5, 2.3, 'stone', 'tower'));
  // entulho da brecha
  S.push(box(-11.2, 0.35, -5.2, 0.9, 0.35, 0.6, 'stone', 'rubble', 0.5));
  S.push(box(-10.6, 0.22, -7.4, 0.7, 0.22, 0.5, 'stone', 'rubble', -0.7));
  S.push(box(-11.4, 0.5, -3.4, 0.6, 0.5, 0.5, 'stone', 'rubble', 1.1));
  // galeria de madeira (leste): postes e telhado
  for (let z = -7.5; z <= 7.5; z += 3.75) S.push(box(W - 2.6, 1.6, z, 0.14, 1.6, 0.14, 'wood', 'post'));
  S.push(box(W - 1.3, 3.3, 0, 1.5, 0.1, 8.6, 'wood', 'roof', 0));
  // poço (oeste) e coisas encostadas
  S.push(box(-6.8, 0.42, 5.2, 0.8, 0.42, 0.8, 'stone', 'well'));
  S.push(box(9.4, 0.4, -8.6, 0.45, 0.4, 0.45, 'wood', 'crate', 0.3));
  S.push(box(10.3, 0.35, -8.0, 0.35, 0.35, 0.35, 'wood', 'crate', -0.2));
  S.push(box(9.7, 1.08, -8.5, 0.3, 0.28, 0.3, 'wood', 'crate', 0.9));
  S.push(box(-9.6, 0.5, 8.6, 0.4, 0.5, 0.4, 'wood', 'barrel'));
  S.push(box(-8.7, 0.5, 9.0, 0.4, 0.5, 0.4, 'wood', 'barrel'));
  S.push(box(-9.0, 0.55, -8.6, 1.3, 0.55, 0.7, 'wood', 'cart', 0.35));
  S.push(box(8.6, 1.0, 7.4, 0.12, 1.0, 0.12, 'wood', 'pell')); // poste de treino
  // braseiros
  S.push(box(-6.0, 0.45, -1.5, 0.3, 0.45, 0.3, 'metal', 'brazier'));
  S.push(box(6.0, 0.45, 1.5, 0.3, 0.45, 0.3, 'metal', 'brazier'));
  const T = (x: number, y: number, z: number): LightDef => ({ pos: v3(x, y, z), color: 0xff8a3a, intensity: 26, range: 11, kind: 'torch' });
  const lights: LightDef[] = [
    { pos: v3(-6.0, 1.15, -1.5), color: 0xff7a2a, intensity: 38, range: 13, kind: 'brazier' },
    { pos: v3(6.0, 1.15, 1.5), color: 0xff7a2a, intensity: 38, range: 13, kind: 'brazier' },
    // tochas a 0,35 m da face das paredes (a menagem tem a face em D - 0,8; as muralhas em ±(D|W) ∓ 0,8)
    T(-8, 2.6, D - 1.15), T(-3, 2.6, D - 1.15), T(3, 2.6, D - 1.15), T(8, 2.6, D - 1.15),
    T(-6.5, 2.6, -D + 1.15), T(-3.2, 2.6, -D + 1.15), T(3.2, 2.6, -D + 1.15), T(6.5, 2.6, -D + 1.15),
    T(W - 1.15, 2.6, -4.5), T(W - 1.15, 2.6, 4.5), T(-W + 1.15, 2.6, 5),
    { pos: v3(-4.5, 6.4, D - 0.75), color: 0xffa860, intensity: 8, range: 6, kind: 'window' },
    { pos: v3(4.5, 6.4, D - 0.75), color: 0xffa860, intensity: 8, range: 6, kind: 'window' },
  ];
  return {
    name: 'courtyard', statics: S, spawns: [{ pos: v3(0, 0, -3.2), yaw: 0 }, { pos: v3(0, 0, 3.2), yaw: Math.PI }],
    // escalar não leva para fora das muralhas (a ruína baixa da brecha tem 2 m)
    climbArea: { x0: -W + 0.85, x1: W - 0.85, z0: -D + 0.85, z1: D - 0.85 },
    lights, radius: 9.5, acoustic: 'courtyard', ambience: 'night-rain',
  };
}

/**
 * Liça: campo de terra batida de 120 × 64 m cercado de paliçada baixa, com arquibancadas de madeira dos dois lados
 * compridos e braseiros nos cantos. Espaço para galopar, investir e atropelar no duelo a cavalo.
 */
export function tiltyardWorld(): WorldDef {
  const HX = 60, HZ = 32;
  const S: StaticBox[] = [box(0, -0.5, 0, 90, 0.5, 70, 'mud', 'ground')];
  // paliçada: tábuas de 4 m entre postes
  for (let x = -HX; x < HX; x += 4) for (const z of [-HZ, HZ]) S.push(box(x + 2, 0.55, z, 2, 0.55, 0.08, 'wood', 'fence'));
  for (let z = -HZ; z < HZ; z += 4) for (const x of [-HX, HX]) S.push(box(x, 0.55, z + 2, 0.08, 0.55, 2, 'wood', 'fence'));
  for (let x = -HX; x <= HX; x += 8) for (const z of [-HZ, HZ]) S.push(box(x, 0.8, z, 0.12, 0.8, 0.12, 'wood', 'post'));
  // arquibancadas (três degraus) fora da cerca, nos lados compridos
  for (const s of [-1, 1]) {
    for (let i = 0; i < 3; i++) S.push(box(0, 0.35 + i * 0.7, s * (HZ + 4 + i * 1.6), 36, 0.35 + i * 0.35, 0.8, 'wood', 'stand'));
    S.push(box(0, 2.6, s * (HZ + 9.6), 36, 2.6, 0.25, 'wood', 'stand'));
  }
  // postes de tocha no meio dos lados curtos e braseiros nos cantos de dentro
  const lights: LightDef[] = [];
  for (const [x, z] of [[-HX + 3, -HZ + 3], [HX - 3, -HZ + 3], [-HX + 3, HZ - 3], [HX - 3, HZ - 3]]) {
    S.push(box(x, 0.45, z, 0.3, 0.45, 0.3, 'metal', 'brazier'));
    lights.push({ pos: v3(x, 1.15, z), color: 0xff7a2a, intensity: 60, range: 26, kind: 'brazier' });
  }
  return {
    name: 'tiltyard', statics: S, climbArea: { x0: -HX + 0.3, x1: HX - 0.3, z0: -HZ + 0.3, z1: HZ - 0.3 },
    spawns: [{ pos: v3(-44, 0, 0), yaw: Math.PI / 2 }, { pos: v3(44, 0, 0), yaw: -Math.PI / 2 }],
    lights, radius: 85, acoustic: 'open', ambience: 'dusk',
  };
}
