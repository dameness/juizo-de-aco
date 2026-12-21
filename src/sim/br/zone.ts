// Muralha de fogo do battle royale: anel que fecha em etapas (espera → avanço) até um ponto perto do castelo.
// Fora do anel o fogo queima (dano contínuo que cresce a cada etapa). Puro dado + passo determinístico.
import { clamp, smoothstep } from '../math.ts';
import { widenNumbers } from '../shapes.ts';
import type { Rng } from '../rng.ts';
import type { SimEvent } from '../events.ts';
import { DM } from '../dmath.ts';

export interface ZoneStage { wait: number; shrink: number; r: number; dps: number }

/** Etapas: espera, avanço, raio final da etapa e dano por segundo fora do anel.
 *  Calendário para uma partida de 8 a 12 min com 16 cavaleiros (antes 7,2 min e a primeira morte em ~40 s): a primeira
 *  espera é longa (2,5 min parado: dá tempo de saquear e se mexer), e as seguintes encurtam aos poucos. */
export const ZONE_STAGES: ZoneStage[] = [
  { wait: 150, shrink: 60, r: 210, dps: 1.2 },
  { wait: 80, shrink: 45, r: 135, dps: 1.8 },
  { wait: 65, shrink: 40, r: 80, dps: 2.8 },
  { wait: 55, shrink: 35, r: 40, dps: 4.2 },
  { wait: 45, shrink: 30, r: 16, dps: 6.5 },
  { wait: 30, shrink: 30, r: 0, dps: 10 },
];
/** Começa cobrindo o vale inteiro (raio jogável 300 + folga para quem nasce na encosta). */
export const ZONE_START_R = 370;
/** Duração total até o anel fechar (s). */
export const ZONE_TOTAL = ZONE_STAGES.reduce((s, z) => s + z.wait + z.shrink, 0);

export interface Circle { x: number; z: number; r: number }

export class Zone {
  /** etapa atual (0..n-1); n = fechado */
  stage = 0;
  phase: 'wait' | 'shrink' | 'closed' = 'wait';
  /** tempo na fase */
  t = 0;
  elapsed = 0;
  /** círculo atual (o fogo), o de onde partiu e o próximo */
  readonly cur: Circle;
  readonly from: Circle;
  readonly next: Circle;
  readonly circles: Circle[] = [];
  /** multiplicador de tempo (testes acelerados) */
  readonly scale: number;

  constructor(end: { x: number; z: number }, rng: Rng, scale = 1) {
    this.scale = scale;
    // centros: cada etapa anda para o ponto final no máximo metade do quanto o raio encolhe (o novo cabe no velho)
    let c: Circle = { x: rng.range(-20, 20), z: rng.range(-20, 20), r: ZONE_START_R };
    this.circles.push(c);
    for (const st of ZONE_STAGES) {
      const dx = end.x - c.x, dz = end.z - c.z, d = DM.hypot(dx, dz);
      const step = Math.min(d, (c.r - st.r) * 0.5);
      // desvio lateral pela seed, sem sair do anel anterior
      const j = Math.max(0, (c.r - st.r) * 0.5 - step) * rng.range(-0.6, 0.6);
      const nx = d > 1e-6 ? dx / d : 0, nz = d > 1e-6 ? dz / d : 0;
      c = { x: c.x + nx * step - nz * j, z: c.z + nz * step + nx * j, r: st.r };
      this.circles.push(c);
    }
    this.cur = { ...this.circles[0] };
    this.from = { ...this.circles[0] };
    this.next = { ...this.circles[1] };
    widenNumbers(this); // ver shapes.ts
  }

  get def(): ZoneStage { return ZONE_STAGES[Math.min(this.stage, ZONE_STAGES.length - 1)]; }
  /** Segundos até a próxima mudança de fase. */
  get remaining(): number {
    if (this.phase === 'closed') return 0;
    return ((this.phase === 'wait' ? this.def.wait : this.def.shrink) * this.scale) - this.t;
  }
  /** 0..1 do tempo total (clima). */
  get progress(): number { return clamp(this.elapsed / (ZONE_TOTAL * this.scale), 0, 1); }
  /** Dano por segundo fora do anel. */
  get dps(): number { return this.phase === 'closed' ? ZONE_STAGES[ZONE_STAGES.length - 1].dps * 1.5 : this.def.dps; }

  /** Distância para dentro (+) ou para fora (−) da borda do fogo. */
  inside(x: number, z: number, c: Circle = this.cur): number { return c.r - DM.hypot(x - c.x, z - c.z); }

  step(dt: number, emit: (e: SimEvent) => void) {
    if (this.phase === 'closed') { this.elapsed += dt; return; }
    this.t += dt;
    this.elapsed += dt;
    const st = this.def;
    if (this.phase === 'wait') {
      if (this.t >= st.wait * this.scale) {
        this.phase = 'shrink'; this.t = 0;
        emit({ type: 'zone', stage: this.stage, radius: this.cur.r, nextRadius: this.next.r, time: st.shrink * this.scale });
        emit({ type: 'announce', text: this.stage === ZONE_STAGES.length - 1 ? 'O fogo fecha o vale' : 'A muralha de fogo avança' });
      }
    } else {
      const u = smoothstep(0, 1, clamp(this.t / (st.shrink * this.scale), 0, 1));
      this.cur.x = this.from.x + (this.next.x - this.from.x) * u;
      this.cur.z = this.from.z + (this.next.z - this.from.z) * u;
      this.cur.r = this.from.r + (this.next.r - this.from.r) * u;
      if (this.t >= st.shrink * this.scale) {
        this.stage++;
        Object.assign(this.from, this.cur);
        if (this.stage >= ZONE_STAGES.length) { this.phase = 'closed'; this.t = 0; emit({ type: 'zone', stage: this.stage, radius: 0, nextRadius: 0, time: 0 }); return; }
        Object.assign(this.next, this.circles[this.stage + 1]);
        this.phase = 'wait'; this.t = 0;
        emit({ type: 'zone', stage: this.stage, radius: this.cur.r, nextRadius: this.next.r, time: this.def.wait * this.scale });
      }
    }
  }
}
