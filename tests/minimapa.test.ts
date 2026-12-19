// Seta do jogador no minimapa e seta da zona: apontam para onde o cavaleiro anda / para onde fica a zona.
import { describe, expect, it } from 'vitest';
import { mapArrowAngle, zoneArrowAngle } from '../src/ui/brhud.ts';
import { Sim } from '../src/sim/sim.ts';
import { neutralInput } from '../src/sim/input.ts';
import { flatWorld } from '../src/sim/world/arenas.ts';

describe('minimapa', () => {
  it('a seta do jogador aponta para onde ele anda', async () => {
    for (const yaw of [0, 1, 2.5, -2]) {
      const sim = await Sim.create({ seed: 1, mode: 'sandbox', world: flatWorld() });
      const k = sim.addKnight({ x: 0, y: 0, z: 0 }, yaw, 'gambeson', 'A');
      const inp = neutralInput(yaw);
      for (let i = 0; i < 30; i++) sim.step([inp]);
      const x0 = k.pos.x, z0 = k.pos.z;
      inp.moveZ = 1;
      for (let i = 0; i < 60; i++) sim.step([inp]);
      const dx = k.pos.x - x0, dz = k.pos.z - z0, d = Math.hypot(dx, dz);
      // canvas: (0,-1) girado por θ vira (sin θ, -cos θ); o mapa põe x do mundo à direita e z para baixo
      const th = mapArrowAngle(k.yaw);
      expect(Math.sin(th) * dx / d + -Math.cos(th) * dz / d).toBeGreaterThan(0.95);
      sim.dispose();
    }
  });

  it('a seta da zona aponta para a zona em relação à câmera', () => {
    // câmera olhando +z: zona em frente = 0; à direita da câmera (-x) = +90° (horário)
    expect(zoneArrowAngle(0, 0)).toBeCloseTo(0);
    expect(zoneArrowAngle(0, Math.atan2(-1, 0))).toBeCloseTo(Math.PI / 2);
    expect(zoneArrowAngle(0, Math.atan2(1, 0))).toBeCloseTo(-Math.PI / 2);
    // câmera virada para +x (yaw = 90°): zona em +x fica em frente
    expect(zoneArrowAngle(Math.PI / 2, Math.atan2(1, 0))).toBeCloseTo(0);
  });
});
