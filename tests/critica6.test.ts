// Crítica 6 (Mínimo como padrão): tremor que se vê em meia resolução sem desviar a mira, soco do FOV no lugar da pausa
// de impacto online e o rótulo da mira que só aparece com inimigo por perto.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { ThirdPersonCam, onlineHitPunch } from '../src/render/tpcam.ts';
import { idleAimLabel } from '../src/ui/freecam.ts';

/** Maior ângulo (graus) entre a vista da câmera e a vista sem tremor ao longo de `frames` quadros a 60 fps. */
function maxShakeDeg(shake: number, frames = 12) {
  const cam = new THREE.PerspectiveCamera(), calm = new THREE.PerspectiveCamera();
  const tp = new ThirdPersonCam(cam), ref = new ThirdPersonCam(calm);
  const focus = new THREE.Vector3(0, 1.5, 0);
  tp.update(focus, null, 1 / 60, false); ref.update(focus, null, 1 / 60, false);
  tp.shake = shake;
  const a = new THREE.Vector3(), b = new THREE.Vector3();
  let worst = 0, aimOff = 0;
  for (let i = 0; i < frames; i++) {
    tp.update(focus, null, 1 / 60, false); ref.update(focus, null, 1 / 60, false);
    cam.updateMatrixWorld(); calm.updateMatrixWorld();
    cam.getWorldDirection(a); calm.getWorldDirection(b);
    worst = Math.max(worst, a.angleTo(b) * 180 / Math.PI);
    aimOff = Math.max(aimOff, tp.aimDir.angleTo(b) * 180 / Math.PI);
  }
  return { worst, aimOff };
}

describe('tremor da câmera', () => {
  it('golpe comum gira a vista uns décimos de grau (no Mínimo o deslocamento sozinho não chegava a 1 pixel)', () => {
    const { worst } = maxShakeDeg(0.55);
    expect(worst).toBeGreaterThan(0.15);
    expect(worst).toBeLessThan(0.8);
  });
  it('golpe pesado gira mais, sem passar de ~2°', () => {
    const { worst } = maxShakeDeg(1.2);
    expect(worst).toBeGreaterThan(0.8);
    expect(worst).toBeLessThan(2.2);
  });
  it('a mira do centro (aimDir) não treme: flecha e golpe saem para onde se mirou', () => {
    expect(maxShakeDeg(1.2).aimOff).toBeLessThan(1e-6);
  });
  it('sem tremor a vista é a de sempre', () => {
    expect(maxShakeDeg(0).worst).toBeLessThan(1e-6);
  });
});

describe('impacto online', () => {
  it('a pausa de impacto vira um soco do FOV proporcional (golpe leve pouco, pesado mais, com teto)', () => {
    const light = onlineHitPunch(0.06, 0.25), heavy = onlineHitPunch(0.13, 0.12), parry = onlineHitPunch(0.3, 0.1);
    expect(light).toBeGreaterThan(0.08);
    expect(heavy).toBeGreaterThan(light * 2);
    expect(parry).toBe(0.5);
    expect(onlineHitPunch(0, 1)).toBe(0);
  });
});

describe('rótulo da mira sem ninguém nela', () => {
  it('some andando pelo vale sem inimigo perto; volta com alguém a 9 m e no campo livre', () => {
    expect(idleAimLabel(0, 'cut', 0, false)).toBe('');
    expect(idleAimLabel(0, 'cut', 1, false)).toBe('corte no meio');
    expect(idleAimLabel(0.4, 'cut', 0, true)).toBe('corte alto');
  });
});
