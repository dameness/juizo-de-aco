// Câmeras de cinema (replay da morte, execução): não entram em muro nem no chão.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { ThirdPersonCam } from '../src/render/tpcam.ts';

describe('câmera de cinema contra o cenário', () => {
  const cam = new THREE.PerspectiveCamera();
  const tp = new ThirdPersonCam(cam);
  const wall = new THREE.Mesh(new THREE.BoxGeometry(0.6, 4, 6), new THREE.MeshBasicMaterial());
  wall.position.set(2, 2, 0);
  wall.updateMatrixWorld(true);
  tp.colliders = [wall];
  tp.groundAt = (x) => (x < -3 ? 1.5 : 0);

  it('puxa a câmera para a frente do muro que tapa o alvo', () => {
    const look = new THREE.Vector3(0, 1.2, 0), pos = new THREE.Vector3(4, 1.6, 0);
    expect(tp.keepClear(look, pos)).toBe(true);
    expect(pos.x).toBeLessThan(1.7 - 0.2);
    expect(pos.x).toBeGreaterThan(0.3);
  });

  it('não mexe com a linha livre e sobe acima da encosta', () => {
    const look = new THREE.Vector3(0, 1.2, 0), free = new THREE.Vector3(-1, 1.5, 2);
    expect(tp.keepClear(look, free)).toBe(false);
    expect(free.toArray()).toEqual([-1, 1.5, 2]);
    const low = new THREE.Vector3(-3.5, 1.2, 0);
    expect(tp.keepClear(look, low)).toBe(true);
    expect(low.y).toBeCloseTo(1.8, 5);
  });
});
