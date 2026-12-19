// Consulta rápida de obstáculos no plano (paredes, cercas, carroças, troncos) para a IA desviar. Grade de 8 m.
import type { WorldDef } from './types.ts';
import { DM } from '../dmath.ts';

interface Ob { x: number; z: number; c: number; s: number; hx: number; hz: number; y0: number; y1: number; r: number }

const CELL = 8;
const _p = { x: 0, z: 0, y: 0 };

export class Obstacles {
  private readonly grid = new Map<number, Ob[]>();

  constructor(w: WorldDef) {
    const add = (o: Ob, ext: number) => {
      const x0 = Math.floor((o.x - ext) / CELL), x1 = Math.floor((o.x + ext) / CELL);
      const z0 = Math.floor((o.z - ext) / CELL), z1 = Math.floor((o.z + ext) / CELL);
      for (let gx = x0; gx <= x1; gx++) for (let gz = z0; gz <= z1; gz++) {
        const key = gx * 100003 + gz;
        let l = this.grid.get(key);
        if (!l) this.grid.set(key, (l = []));
        l.push(o);
      }
    };
    for (const s of w.statics) {
      if (s.noCollide) continue;
      // yaw do quaternion (giro só em Y)
      const yaw = 2 * DM.atan2(s.rot.y, s.rot.w);
      const o: Ob = { x: s.pos.x, z: s.pos.z, c: DM.cos(yaw), s: DM.sin(yaw), hx: s.half.x, hz: s.half.z, y0: s.pos.y - s.half.y, y1: s.pos.y + s.half.y, r: 0 };
      add(o, DM.hypot(s.half.x, s.half.z));
    }
    for (const t of w.trees ?? []) {
      const r = (t.kind === 2 ? 0.22 : 0.18) * t.s;
      add({ x: t.x, z: t.z, c: 1, s: 0, hx: 0, hz: 0, y0: t.y - 1, y1: t.y + 6, r }, r);
    }
  }

  /** Há obstáculo no ponto (x,z) para alguém com os pés em y? margem = raio do corpo. */
  blocked(x: number, z: number, y: number, margin = 0.45): boolean {
    _p.x = x; _p.z = z; _p.y = y;
    return this.blockedAt(_p, margin);
  }

  /** O mesmo que blocked, com o ponto num objeto: a IA consulta várias vezes por bot por passo, e números soltos
   *  passados a uma função que o V8 não embute viram objetos no heap. */
  blockedAt(p: { x: number; z: number; y: number }, margin: number): boolean {
    const x = p.x, z = p.z, y = p.y;
    const l = this.grid.get(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL));
    if (!l) return false;
    for (const o of l) {
      if (o.y1 < y + 0.4 || o.y0 > y + 1.8) continue;
      const dx = x - o.x, dz = z - o.z;
      if (o.r > 0) { if (dx * dx + dz * dz < (o.r + margin) * (o.r + margin)) return true; continue; }
      const lx = dx * o.c - dz * o.s, lz = dx * o.s + dz * o.c;
      if (Math.abs(lx) < o.hx + margin && Math.abs(lz) < o.hz + margin) return true;
    }
    return false;
  }
}
