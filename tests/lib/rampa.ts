// Rampa de teste: heightfield inclinado (sobe para +z) com o mesmo colisor de terreno do vale.
import { v3 } from '../../src/sim/math.ts';
import type { WorldDef } from '../../src/sim/world/types.ts';

/** Rampa de `deg` graus subindo para +z, 120 m de lado, células de 2 m (o vale usa ~4 m). */
export function rampWorld(deg: number, size = 120, res = 61): WorldDef {
  const heights = new Float32Array(res * res);
  const t = Math.tan((deg * Math.PI) / 180), c = size / (res - 1);
  for (let iz = 0; iz < res; iz++) for (let ix = 0; ix < res; ix++) heights[iz * res + ix] = 30 + (iz * c - size / 2) * t;
  return {
    name: 'rampa', statics: [], terrain: { originX: -size / 2, originZ: -size / 2, size, res, heights },
    spawns: [{ pos: v3(0, 30, 0), yaw: 0 }], lights: [], radius: size / 2 - 5, acoustic: 'open', ambience: 'dusk',
  };
}
