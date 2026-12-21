// Protocolo do online. O servidor roda a partida de verdade e manda, a cada passo, as entradas que usou
// para todos os cavaleiros (as dos bots também). Cada cliente roda a mesma sim com as mesmas entradas:
// a sim é determinística (mesma seed, mesmo binário do Jolt), então todos veem a mesma luta sem mandar estado.
// A cada segundo o servidor manda um resumo do estado (hash); se o do cliente divergir, ele avisa.
import { neutralInput, type InputFrame } from '../sim/input.ts';
import type { Difficulty } from '../sim/ai/duelist.ts';
import type { MatchCfg } from '../game/match.ts';
import type { Sim } from '../sim/sim.ts';

export const NET_VERSION = 6;
export const NET_PORT = 8787;
/** Passos de entrada por mensagem do servidor (1 = 60 mensagens/s: menos atraso; na LAN sobra banda). */
export const FRAMES_PER_MSG = 1;
/** De quantos em quantos passos o servidor manda o hash do estado. */
export const HASH_EVERY = 60;

export type NetMode = 'duel' | 'team' | 'br';

/** horses: cavalos soltos no mapa (a sala decide para todos; antes o online nunca tinha cavalo) */
export interface RoomCfg { mode: NetMode; difficulty: Difficulty; teamSize: number; count: number; horses?: boolean }
/** ping: ida e volta medida pelo cliente dele (ms; -1 = ainda não mediu); ready: marcou "pronto" no saguão */
export interface LobbyPlayer { seat: number; name: string; loadout: string; team: number; host: boolean; online: boolean; ping: number; ready: boolean }

/** Entrada quantizada em inteiros (a mesma conta de quantizeInput: decode(encode(x)) é exato). inv/invItem: a ação de
 *  inventário do battle royale (src/sim/br/inv.ts). */
export type WireInput = [moveX: number, moveZ: number, yaw: number, pitch: number, buttons: number, lockTarget: number, slot: number, inv: number, invItem: number];
/** Inteiros por entrada no fio. */
export const WIRE_LEN = 9;

export function encodeInput(i: InputFrame): WireInput {
  return [Math.round(i.moveX * 127), Math.round(i.moveZ * 127), Math.round(i.yaw * 10000), Math.round(i.pitch * 10000), i.buttons | 0, i.lockTarget | 0, i.slot | 0, i.inv | 0, i.invItem | 0];
}
export function decodeInput(w: WireInput, out?: InputFrame): InputFrame {
  const f = out ?? neutralInput();
  f.moveX = w[0] / 127; f.moveZ = w[1] / 127; f.yaw = w[2] / 10000; f.pitch = w[3] / 10000;
  f.buttons = w[4]; f.lockTarget = w[5]; f.slot = w[6]; f.inv = w[7] | 0; f.invItem = w[8] | 0;
  return f;
}

// ---- mensagens do cliente ----
export type ClientMsg =
  /** b = impressão digital da sim do jogo compilado ('dev' no `npm run dev`) */
  | { t: 'hello'; v: number; name: string; b?: string }
  | { t: 'create'; cfg: RoomCfg; loadout: string }
  /** tok: a ficha de reconexão que o servidor deu (quem caiu no meio da partida volta para o mesmo cavaleiro) */
  | { t: 'join'; code: string; loadout: string; tok?: string }
  | { t: 'loadout'; loadout: string }
  | { t: 'team'; team: number }
  | { t: 'start' }
  /** a partida do cliente está montada (o servidor só começa a contar passos quando todos estão prontos) */
  | { t: 'ready' }
  /** saguão: "estou pronto" (ou não) para a próxima partida */
  | { t: 'lready'; on: boolean }
  /** medida do atraso: c = relógio do cliente (volta igual no pong); rtt = a última ida e volta medida (ms), para o saguão */
  | { t: 'ping'; c: number; rtt?: number }
  | { t: 'again' }
  | { t: 'leave' }
  /** entradas do jogador, na ordem (seq = número da primeira) */
  | { t: 'in'; seq: number; f: WireInput[] }
  /** cliente divergiu (para o log do servidor) */
  | { t: 'desync'; tick: number };

// ---- mensagens do servidor ----
export type ServerMsg =
  | { t: 'welcome'; v: number }
  | { t: 'pong'; c: number }
  | { t: 'error'; msg: string }
  /** tok: ficha de reconexão deste jogador nesta sala (só ele recebe a dele) */
  | { t: 'lobby'; code: string; cfg: RoomCfg; players: LobbyPlayer[]; you: number; running: boolean; tok?: string }
  /** começa uma partida: tudo que o cliente precisa para criar a mesma Match.
   *  live (reconexão): a partida já está no passo `live`; logo atrás vêm as entradas de todos os passos desde o 0 (e os
   *  resumos), que o cliente dá sem desenhar até alcançar o servidor */
  | { t: 'start'; cfg: MatchCfg; you: number; live?: number }
  /** entradas usadas pelo servidor a partir do passo `tick` (uma lista por passo, um item por cavaleiro) */
  | { t: 'f'; tick: number; f: WireInput[][] }
  | { t: 'hash'; tick: number; h: number }
  | { t: 'left'; seat: number; name: string }
  /** quem caiu voltou (o bot devolve o cavaleiro quando ele alcançar a partida) */
  | { t: 'back'; seat: number; name: string };

/** Resumo do estado, bit a bit (FNV-1a sobre os float64): todos os ossos, vida, fôlego e morte de cada cavaleiro, os cavalos,
 *  as flechas/virotes/brasas e o sorteio da sim. Quanto mais coisa entra, mais cedo uma divergência aparece
 *  (antes só a pelve, a vida e o fôlego: um braço ou uma flecha diferentes passavam até virar outra luta). */
export function simHash(sim: Sim): number {
  const buf = new DataView(new ArrayBuffer(8));
  let h = 0x811c9dc5;
  const mix = (v: number) => {
    buf.setFloat64(0, v);
    for (let i = 0; i < 8; i++) { h ^= buf.getUint8(i); h = Math.imul(h, 0x01000193); }
  };
  for (const k of sim.knights) {
    for (const p of k.body.pos) { mix(p.x); mix(p.y); mix(p.z); }
    mix(k.hp); mix(k.stamina); mix(k.dead ? 1 : 0);
  }
  for (const hr of sim.horses) { mix(hr.pos.x); mix(hr.pos.y); mix(hr.pos.z); }
  mix(sim.arrows.list.length);
  for (const a of sim.arrows.list) { mix(a.id); mix(a.pos.x); mix(a.pos.y); mix(a.pos.z); }
  for (const v of sim.rng.state()) mix(v);
  // inventário (battle royale): o que cada um veste, empunha, leva na bolsa, a munição; o chão e os recipientes
  const br = sim.br;
  if (br) {
    const u = (it: { uid: number } | null) => mix(it ? it.uid : -1);
    for (const k of sim.knights) {
      const e = k.eq;
      for (const a of Object.values(e.armor)) u(a);
      e.swords.forEach(u); u(e.dagger); e.bag.forEach(u);
      mix(e.active); mix(e.arrows); mix(e.bolts); mix(e.bandages); mix(e.elixirs); mix(br.panel(k)?.container ?? -2);
    }
    mix(br.ground.length);
    for (const g of br.ground) { mix(g.uid); mix(g.pos.x); mix(g.pos.z); }
    let n = 0;
    for (const c of br.containers) n = (n * 31 + c.items.length) | 0;
    mix(n);
  }
  mix(sim.tick);
  return h >>> 0;
}

/** Entradas de todos os passos da partida, guardadas no servidor para quem reconecta (inteiros: WIRE_LEN por cavaleiro por passo).
 *  Int32Array em blocos: 16 cavaleiros × 7 min ≈ 11 MB (em listas de listas seriam ~4× isso). */
export class InputLog {
  private readonly blocks: Int32Array[] = [];
  private static readonly BLOCK = 3600;
  readonly width: number;
  steps = 0;
  constructor(knights: number) { this.width = knights * WIRE_LEN; }
  push(used: WireInput[]) {
    const B = InputLog.BLOCK, i = this.steps % B;
    if (i === 0) this.blocks.push(new Int32Array(B * this.width));
    const b = this.blocks[this.blocks.length - 1];
    let o = i * this.width;
    for (const w of used) for (let j = 0; j < WIRE_LEN; j++) b[o++] = w[j] | 0;
    this.steps++;
  }
  /** passos [from, to) como as mensagens 'f' levam */
  slice(from: number, to: number): WireInput[][] {
    const out: WireInput[][] = [], B = InputLog.BLOCK, n = this.width / WIRE_LEN;
    for (let s = from; s < Math.min(to, this.steps); s++) {
      const b = this.blocks[Math.floor(s / B)];
      let o = (s % B) * this.width;
      const step: WireInput[] = [];
      for (let k = 0; k < n; k++) { step.push(Array.from(b.subarray(o, o + WIRE_LEN)) as WireInput); o += WIRE_LEN; }
      out.push(step);
    }
    return out;
  }
}

/** Código de sala: 4 letras sem as que confundem (I, O, L). */
export function roomCode(n: number): string {
  const A = 'ABCDEFGHJKMNPQRSTUVWXYZ';
  let s = '';
  for (let i = 0; i < 4; i++) { s += A[n % A.length]; n = Math.floor(n / A.length); }
  return s;
}
