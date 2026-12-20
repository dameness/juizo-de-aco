// Mede a taxa de acerto do arco, da besta e da brasa com a mira (centro da tela) no peito do alvo, com a câmera do jogo
// tensionando (sobre o ombro direito, afastada). Alvo parado ou andando de lado; atirador a pé ou montado (parado).
// Usado por tests/arco-distancia.test.ts e à mão: `node tests/medir-arco.ts`.
import { Sim } from '../src/sim/sim.ts';
import { BTN, neutralInput, type InputFrame } from '../src/sim/input.ts';
import { flatWorld } from '../src/sim/world/arenas.ts';
import { B } from '../src/sim/skeleton.ts';
import { aimCast, bowAimAt, type AimHit } from '../src/sim/combat/arrows.ts';
import type { Knight } from '../src/sim/knight/knight.ts';
import type { SimEvent } from '../src/sim/events.ts';

export interface RangeCase {
  dist: number;
  /** alvo andando de lado (m/s aproximados do andar; 0 parado) */
  walk?: boolean;
  mounted?: boolean;
  /** classe de quem atira: archer, crossbow (Besteiro) ou mage (Feiticeiro) */
  cls?: string;
  /** classe do alvo */
  target?: string;
  /** quanto mirar acima do peito (m, no alvo): o jogador compensando a queda */
  lift?: number;
  /** passos segurando depois da tensão máxima (cansa o braço) */
  hold?: number;
  /** antecipa o alvo andando (mira onde ele estará quando o projétil chegar), como faria o jogador */
  lead?: boolean;
}

const hitBuf: AimHit = { t: 0, knight: null, onTarget: false };
const ang = { yaw: 0, pitch: 0 };

/** Câmera do jogo tensionando: ombro direito aberto, afastada e alta (tpcam com bow = 1, a pé). */
export function bowCam(a: Knight, look: { x: number; y: number; z: number }, mounted = false) {
  const ch = a.body.pos[B.Chest];
  const yaw = Math.atan2(look.x - ch.x, look.z - ch.z);
  const fx = Math.sin(yaw), fz = Math.cos(yaw);
  const side = mounted ? 0.48 : 1.33, back = mounted ? 4.1 : 3.2, up = mounted ? 0.57 : 0.5;
  const cam = { x: ch.x - fx * back - fz * side, y: ch.y + up, z: ch.z - fz * back + fx * side };
  const dx = look.x - cam.x, dy = look.y - cam.y, dz = look.z - cam.z, l = Math.hypot(dx, dy, dz);
  return { cam, dir: { x: dx / l, y: dy / l, z: dz / l } };
}

function aim(sim: Sim, a: Knight, look: { x: number; y: number; z: number }, inp: InputFrame, mounted: boolean) {
  const { cam, dir } = bowCam(a, look, mounted);
  aimCast(sim, a, cam, dir, 140, hitBuf);
  bowAimAt(a, cam.x + dir.x * hitBuf.t, cam.y + dir.y * hitBuf.t, cam.z + dir.z * hitBuf.t, ang, a.combat.draw > 0 ? a.combat.draw : 1);
  inp.yaw = ang.yaw; inp.pitch = ang.pitch;
}

export interface ShotResult { shots: number; touched: number; wounds: number; bones: string[] }

/** Um tiro: prepara a cena, tensiona até o máximo, solta e espera a flecha chegar. */
export async function oneShot(c: RangeCase, seed: number): Promise<ShotResult> {
  const sim = await Sim.create({ seed, mode: 'sandbox', world: flatWorld() });
  const cls = c.cls ?? 'archer';
  const z0 = -35; // o chão plano vai de -40 a 40
  const a = sim.addKnight({ x: 0, y: 0, z: z0 }, 0, cls, 'A');
  // alvo de frente; andando, começa deslocado para cruzar a linha mais ou menos na hora do tiro
  const v = sim.addKnight({ x: c.walk ? 1.2 : 0, y: 0, z: z0 + c.dist }, Math.PI, c.target ?? 'gambeson', 'V');
  const ia = neutralInput(0), iv = neutralInput(Math.PI);
  if (c.mounted) {
    sim.addHorse({ x: 1.4, y: 0, z: z0 }, 0);
    for (let i = 0; i < 90; i++) { ia.buttons = i < 2 ? BTN.INTERACT : 0; sim.step([ia, iv]); }
    if (a.mount < 0) throw new Error('não montou');
  } else for (let i = 0; i < 30; i++) sim.step([ia, iv]);
  const ev: SimEvent[] = [];
  const lift = c.lift ?? 0;
  const look = () => {
    const p = v.body.pos[B.Chest];
    const sp = cls === 'sorcerer' ? 34 : cls === 'crossbowman' ? 72 : 58, tf = c.lead ? c.dist / sp : 0;
    return { x: p.x + v.vel.x * tf, y: p.y + lift, z: p.z + v.vel.z * tf };
  };
  const step = (btn: number) => {
    aim(sim, a, look(), ia, !!c.mounted);
    ia.buttons = btn; ia.moveX = 0; ia.moveZ = 0;
    // alvo andando de lado (~1,75 m/s), cruzando a linha de tiro
    if (c.walk) { iv.yaw = Math.PI; iv.moveX = -1; iv.moveZ = 0; }
    sim.step([ia, iv]); ev.push(...sim.events);
  };
  const draw = cls === 'sorcerer' ? 32 : cls === 'crossbowman' ? 24 : 54;
  const total = draw + (c.hold ?? 0);
  for (let i = 0; i < total; i++) step(BTN.ATTACK);
  for (let i = 0; i < 150; i++) { step(0); if (ev.some((e) => e.type === 'arrowStick' || e.type === 'emberBurst')) { for (let j = 0; j < 4; j++) step(0); break; } }
  const shots = ev.filter((e) => e.type === 'arrowShot').length;
  const touched = ev.filter((e) => (e.type === 'arrowStick' && (e.what === 'body' || e.what === 'glance')) || (e.type === 'emberBurst' && e.what === 'knight')).length;
  const hits = ev.filter((e) => e.type === 'hit' && e.victim === v.id);
  sim.dispose();
  return { shots, touched, wounds: hits.length, bones: hits.map((h) => String((h as { region?: string }).region ?? '')) };
}

/** Taxa de acerto (0..1) em `n` tiros com sementes diferentes. */
export async function hitRate(c: RangeCase, n = 12, seed0 = 1) {
  let shots = 0, touched = 0, wounds = 0;
  const regions: Record<string, number> = {};
  for (let s = 0; s < n; s++) {
    const r = await oneShot(c, seed0 + s * 7);
    shots += r.shots; touched += r.touched ? 1 : 0; wounds += r.wounds ? 1 : 0;
    for (const b of r.bones) regions[b] = (regions[b] ?? 0) + 1;
  }
  return { shots, touch: touched / n, wound: wounds / n, regions };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const cls = process.argv[2] ?? 'archer';
  const n = Number(process.argv[3] ?? 10);
  const lift50 = Number(process.argv[4] ?? 0);
  for (const mounted of [false, true]) for (const walk of [0, 1, 2]) for (const dist of [10, 25, 50]) {
    const r = await hitRate({ dist, walk: walk > 0, lead: walk > 1, mounted, cls, lift: dist === 50 ? lift50 : 0 }, n);
    console.log(`${cls} ${mounted ? 'montado' : 'a pé'} ${['parado', 'andando', 'andando, antecipando'][walk]} ${dist} m: toca ${(r.touch * 100).toFixed(0)}% fere ${(r.wound * 100).toFixed(0)}% tiros ${r.shots}`, JSON.stringify(r.regions));
  }
}
