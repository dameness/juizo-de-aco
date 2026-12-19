// Uma sala do servidor: o saguão (quem entrou, armadura, time) e a partida autoritativa.
// Não sabe de rede: recebe mensagens já decodificadas de um Peer e manda por ele.
// A cada passo: pega uma entrada da fila de cada humano (ou repete a última), deixa os bots pensarem,
// quantiza tudo e manda a lista inteira para os clientes, que rodam a mesma sim com ela.
import { Match, type MatchCfg, type Seat } from '../game/match.ts';
import { DuelBot } from '../sim/ai/duelist.ts';
import { BrBot } from '../sim/ai/brbot.ts';
import { LOADOUTS } from '../sim/data.ts';
import { neutralInput, STANCE_SHIFT, type InputFrame } from '../sim/input.ts';
import {
  decodeInput, encodeInput, simHash, InputLog, FRAMES_PER_MSG, HASH_EVERY, WIRE_LEN,
  type ClientMsg, type LobbyPlayer, type RoomCfg, type ServerMsg, type WireInput,
} from './proto.ts';

export interface Peer { readonly name: string; send(m: ServerMsg): void }

interface Member { peer: Peer | null; name: string; loadout: string; team: number; ready: boolean; queue: InputFrame[]; last: InputFrame; /** passos seguidos sem entrada nova */ starve: number;
  /** está na partida atual (quem entrou depois do resultado espera a próxima) */ playing: boolean;
  /** ficha de reconexão (só o próprio jogador a recebe) */ tok: string;
  /** voltou depois de cair e ainda está alcançando a partida: o bot segue dirigindo até chegar a primeira entrada dele */
  rejoining: boolean;
  /** passos seguidos com a fila em 2 ou mais (o relógio do cliente corre um pouco mais que o do servidor) */
  backlog: number;
  /** saguão: marcou "pronto" para a próxima partida */
  lready: boolean;
  /** ida e volta que o cliente dele mediu (ms; -1 = ainda não) */
  ping: number;
  /** saiu por vontade própria (não volta: a sala não espera por ele) */
  quit: boolean }

/** Ficha de reconexão: aleatória de verdade (quem só sabe o nome não toma o cavaleiro de ninguém). */
const newToken = () => globalThis.crypto.randomUUID();
/** Passos por mensagem do histórico mandado a quem reconecta (~470 KB de JSON num BR de 16). */
const HISTORY_CHUNK = 1200;

/** Fila de entrada maior que isto: o cliente adiantou (rede engasgou ou o relógio dele corre mais); junta as sobras sem
 *  perder botão. Pequena de propósito: cada entrada na fila é 1/60 s a mais entre o clique e o golpe. */
const QUEUE_MAX = 2;
/** Fila em 2 por tanto tempo (0,5 s): o cliente manda um pouco mais rápido que o servidor consome; sem isto a fila ficava
 *  cheia para sempre (1/60 s a mais em todo golpe). Junta um passo e ela volta a 1. */
export const BACKLOG_TRIM = 30;
/** Passos sem receber nada do jogador (aba congelada, rede travada) até soltar as teclas dele. Antes, o cavaleiro repetia
 *  a última entrada para sempre. 1,5 s: um engasgo curto (shader compilando, Wi-Fi) não solta a guarda de ninguém; trocar
 *  de aba o próprio cliente avisa na hora (NetClient.release). */
export const STARVE_RELEASE = 90;
/** Depois do resultado, a sala ainda roda um pouco (corpos caindo) e para de gastar CPU. */
const AFTER_RESULT = 20 * 60;

export function roomCapacity(cfg: RoomCfg): number {
  return cfg.mode === 'duel' ? 2 : cfg.mode === 'team' ? cfg.teamSize * 2 : cfg.count;
}

export function sanitizeRoomCfg(c: Partial<RoomCfg>): RoomCfg {
  const mode = c.mode === 'team' || c.mode === 'br' ? c.mode : 'duel';
  const diffs = ['escudeiro', 'cavaleiro', 'campeao', 'carrasco'] as const;
  const difficulty = diffs.includes(c.difficulty as typeof diffs[number]) ? c.difficulty! : 'cavaleiro';
  const teamSize = Math.max(2, Math.min(8, Math.round(Number(c.teamSize) || 4)));
  const count = Math.max(2, Math.min(16, Math.round(Number(c.count) || 16)));
  // duelo: sem cavalo por padrão (o pátio é pequeno); times e battle royale: com, como no jogo sozinho
  const horses = typeof c.horses === 'boolean' ? c.horses : mode !== 'duel';
  return { mode, difficulty, teamSize, count, horses };
}

const cleanName = (s: unknown) => String(s ?? '').replace(/[<>&"'\u0000-\u001f]/g, '').trim().slice(0, 20) || 'Cavaleiro';
const cleanLoadout = (s: unknown) => (typeof s === 'string' && s in LOADOUTS ? s : 'duelist');

export class Room {
  readonly code: string;
  readonly cfg: RoomCfg;
  readonly members: Member[] = [];
  match: Match | null = null;
  /** passos dados na partida atual */
  step = 0;
  /** a partida só começa a andar quando todos os humanos montaram a deles */
  waiting = false;
  private waitT = 0;
  private seedBase: number;
  private out: WireInput[][] = [];
  private outTick = 0;
  private afterResult = 0;
  private starting = false;
  /** entradas de todos os passos da partida atual e os resumos (um a cada HASH_EVERY): quem reconecta refaz a partida */
  private log: InputLog | null = null;
  private readonly hashLog: number[] = [];

  constructor(code: string, cfg: RoomCfg, seedBase: number) {
    this.code = code; this.cfg = cfg; this.seedBase = seedBase;
  }

  get empty() { return this.members.every((m) => !m.peer); }
  /** alguém da partida caiu sem querer (pode voltar com a ficha) */
  get awaitingReturn() { return this.members.some((m) => !m.peer && m.playing && !m.quit); }
  get running() { return !!this.match; }

  join(peer: Peer, loadout: string, tok?: string): string | null {
    // quem caiu no meio da partida e volta com a ficha: o mesmo assento, a partida refeita desde o começo
    const back = tok ? this.members.findIndex((m) => m.tok === tok && (m.playing || this.starting)) : -1;
    if (back >= 0 && (this.match || this.starting)) { this.rejoin(back, peer); return null; }
    if (this.members.length >= roomCapacity(this.cfg)) return 'Sala cheia.';
    // entre uma partida e outra (resultado na tela) dá para entrar: joga a próxima, quando alguém pedir revanche
    if ((this.match && !this.match.result) || this.starting) return 'A partida já começou: espere ela acabar e entre de novo.';
    const team = this.cfg.mode === 'team' ? this.members.filter((m) => m.team === 0).length <= this.members.filter((m) => m.team === 1).length ? 0 : 1 : 0;
    this.members.push({ peer, name: cleanName(peer.name), loadout: cleanLoadout(loadout), team, ready: false, queue: [], last: neutralInput(), starve: 0, playing: false, tok: newToken(), rejoining: false, backlog: 0, lready: false, ping: -1, quit: false });
    this.lobby();
    return null;
  }

  /** O jogador saiu (fechou a aba ou caiu; quit = por vontade própria). Na partida, o cavaleiro dele vira bot. */
  leave(peer: Peer, quit = false) {
    const i = this.members.findIndex((m) => m.peer === peer);
    if (i < 0) return;
    const mem = this.members[i];
    // montando a partida, o assento já está nela: não tira da lista (os outros mudariam de assento), vira bot no fim
    if (!this.match && !this.starting) { this.members.splice(i, 1); this.lobby(); return; }
    mem.peer = null; mem.queue.length = 0; mem.rejoining = false; mem.quit = quit;
    if (this.match) this.botFor(i);
    this.broadcast({ t: 'left', seat: i, name: mem.name });
    this.lobby(); // quem espera a próxima no saguão vê quem saiu (e pode virar o anfitrião)
  }

  /** Reconexão: o jogador do assento i volta. Recebe a cfg da partida e as entradas de todos os passos já dados (e os
   *  resumos); o bot segue com o cavaleiro até o cliente alcançar a partida e mandar a primeira entrada. Os passos novos
   *  chegam logo atrás do histórico, na ordem (o cliente segue juntando enquanto refaz). */
  private rejoin(i: number, peer: Peer) {
    const mem = this.members[i];
    // a conexão antiga ainda não tinha caído no servidor (rede presa): a nova toma o lugar dela
    if (mem.peer && mem.peer !== peer) { mem.peer = null; mem.queue.length = 0; if (this.match) this.botFor(i); }
    mem.peer = peer; mem.queue.length = 0; mem.starve = 0; mem.ready = false; mem.quit = false;
    const m = this.match;
    if (!m) { this.lobby(); return; } // montando a partida: o start() já manda para ele
    mem.rejoining = true;
    this.flush(); // o que estava na fila vai para os outros; o histórico abaixo já tem esses passos
    peer.send({ t: 'start', cfg: m.cfg, you: i, live: this.step });
    for (let s = 0; s < this.step; s += HISTORY_CHUNK) peer.send({ t: 'f', tick: s, f: this.log!.slice(s, Math.min(this.step, s + HISTORY_CHUNK)) });
    this.hashLog.forEach((h, j) => peer.send({ t: 'hash', tick: (j + 1) * HASH_EVERY, h }));
    for (const o of this.members) if (o !== mem) o.peer?.send({ t: 'back', seat: i, name: mem.name });
    this.lobby();
  }

  /** O cavaleiro do assento passa a ser dirigido por um bot no servidor (as entradas dele vão para todos). */
  private botFor(i: number) {
    const m = this.match!, k = m.seatKnights[i];
    if (!k || k.dead || m.bots[k.id] || m.brBots[k.id]) return; // caiu de novo enquanto voltava: o mesmo bot segue
    const seed = m.cfg.seed * 13 + i;
    if (this.cfg.mode === 'br') m.brBots[k.id] = new BrBot(k, this.cfg.difficulty, seed);
    else m.bots[k.id] = new DuelBot(k, this.cfg.difficulty, seed);
  }

  onMessage(peer: Peer, msg: ClientMsg) {
    const i = this.members.findIndex((m) => m.peer === peer);
    if (i < 0) return;
    const mem = this.members[i];
    switch (msg.t) {
      case 'loadout': if (!this.match || this.match.result) { mem.loadout = cleanLoadout(msg.loadout); this.lobby(); } break;
      case 'team': {
        // time cheio não aceita mais um (quem sobrasse ficaria sem cavaleiro, só assistindo)
        const team = msg.team === 1 ? 1 : 0;
        if (this.match && !this.match.result) break;
        if (this.cfg.mode !== 'team' || team === mem.team) break;
        if (this.members.filter((m) => m.team === team).length >= this.cfg.teamSize) { mem.peer?.send({ t: 'error', msg: 'Esse time está cheio.' }); break; }
        mem.team = team; this.lobby();
        break;
      }
      case 'start': if (i === this.hostIndex() && (!this.match || this.match.result)) void this.start(); break;
      case 'again': if (this.match?.result) void this.start(); break;
      case 'ready': mem.ready = true; break;
      case 'lready': if (!this.match || this.match.result) { mem.lready = !!msg.on; this.lobby(); } break;
      case 'in': {
        if (!this.match || !Array.isArray(msg.f)) break;
        if (mem.rejoining) {
          // alcançou a partida: o bot devolve o cavaleiro a partir deste passo (os clientes só veem as entradas mudarem)
          mem.rejoining = false; mem.starve = 0;
          const k = this.match.seatKnights[i];
          if (k) { this.match.bots[k.id] = null; this.match.brBots[k.id] = null; mem.last = { ...this.match.inputs[k.id] }; }
        }
        for (const w of msg.f.slice(0, 30)) if (Array.isArray(w) && w.length === WIRE_LEN) mem.queue.push(decodeInput(sanitizeWire(w)));
        break;
      }
      default: break;
    }
  }

  hostIndex() { return this.members.findIndex((m) => !!m.peer); }

  /** pings do último saguão mandado (o servidor manda de novo quando algum mudar bastante) */
  private sentPings: number[] = [];
  /** O cliente mediu a ida e volta dele (ms). */
  setPing(peer: Peer, ms: number) {
    const mem = this.members.find((m) => m.peer === peer);
    if (mem && Number.isFinite(ms)) mem.ping = Math.max(0, Math.min(9999, Math.round(ms)));
  }
  /** Algum ping mudou desde o último saguão (≥ 5 ms ou 20%): vale mandar de novo. */
  get pingsChanged() {
    return this.members.some((m, i) => {
      const a = this.sentPings[i] ?? -1;
      return m.peer && m.ping >= 0 && (a < 0 || Math.abs(m.ping - a) >= Math.max(5, a * 0.2));
    });
  }

  lobby() {
    const host = this.hostIndex();
    const players: LobbyPlayer[] = this.members.map((m, seat) => ({ seat, name: m.name, loadout: m.loadout, team: m.team, host: seat === host, online: !!m.peer,
      ping: m.peer ? m.ping : -1, ready: m.lready }));
    this.sentPings = this.members.map((m) => m.ping);
    this.members.forEach((m, you) => m.peer?.send({ t: 'lobby', code: this.code, cfg: this.cfg, players, you, running: !!this.match, tok: m.tok }));
  }

  /** Monta a partida (a primeira, ou outra depois do resultado) e avisa cada humano com o assento dele. */
  async start() {
    if (this.starting) return;
    this.starting = true;
    try {
      // quem caiu na partida anterior sai da sala
      for (let i = this.members.length - 1; i >= 0; i--) if (!this.members[i].peer) this.members.splice(i, 1);
      if (!this.members.length) return;
      const c = this.cfg;
      this.seedBase = (this.seedBase * 1103515245 + 12345) >>> 0;
      const seed = 1 + (this.seedBase % 100000);
      const seats: Seat[] = this.members.map((m) => ({ name: m.name, loadout: m.loadout, team: m.team }));
      const foes = ['duelist', 'fullplate', 'mail', 'brute'];
      const cfg: MatchCfg = {
        mode: c.mode, seed, loadout: 'duelist', foe: foes[seed % foes.length], difficulty: c.difficulty, ai: 'bot',
        seats, teamSize: c.teamSize, count: c.count, horses: !!c.horses,
      };
      this.match?.dispose();
      this.match = null;
      const m = await Match.create({ ...cfg, me: -1 });
      if (this.disposed) { m.dispose(); return; } // todos saíram enquanto montava: a sala já fechou
      this.match = m; this.step = 0; this.out = []; this.outTick = 0; this.afterResult = 0;
      this.log = new InputLog(m.inputs.length); this.hashLog.length = 0;
      this.waiting = true; this.waitT = 0;
      for (const mem of this.members) { mem.ready = false; mem.queue.length = 0; mem.last = neutralInput(); mem.starve = 0; mem.playing = true; mem.rejoining = false; mem.backlog = 0; mem.lready = false; }
      this.members.forEach((mem, i) => {
        const k = m.seatKnights[i];
        if (k) mem.last = neutralInput(k.yaw);
        if (mem.peer) mem.peer.send({ t: 'start', cfg, you: i });
        else this.botFor(i); // saiu enquanto a partida era montada
      });
      this.lobby();
    } finally { this.starting = false; }
  }

  /** Um passo de 1/60 s (o servidor chama no ritmo dele). */
  tick() {
    const m = this.match;
    if (!m) return;
    if (this.waiting) {
      // espera todos montarem a partida (no máximo 15 s; quem não ficou pronto entra atrasado)
      this.waitT++;
      if (this.members.every((x) => !x.peer || x.ready) || this.waitT > 15 * 60) this.waiting = false;
      else return;
    }
    if (m.result && ++this.afterResult > AFTER_RESULT) return;
    this.members.forEach((mem, i) => {
      const k = m.seatKnights[i];
      if (!k || !mem.peer || mem.rejoining) return;
      const q = mem.queue;
      while (q.length > QUEUE_MAX) merge(q[1], q.shift()!, mem.last);
      // fila cheia por meio segundo: o cliente adianta um pouco a cada passo; junta um e corta 1/60 s de atraso
      if (q.length >= 2) { if (++mem.backlog >= BACKLOG_TRIM) { merge(q[1], q.shift()!, mem.last); mem.backlog = 0; } } else mem.backlog = 0;
      const f = q.shift();
      if (f) { mem.last = f; mem.starve = 0; }
      else if (++mem.starve === STARVE_RELEASE) {
        // solta movimento e botões (a postura da guarda e a mira ficam): o cavaleiro para e espera, sem cortar sozinho
        const l = mem.last;
        l.moveX = 0; l.moveZ = 0; l.buttons &= 3 << STANCE_SHIFT; l.slot = -1;
      }
      Object.assign(m.inputs[k.id], mem.last);
    });
    const used: WireInput[] = [];
    m.step(null, (mm) => {
      // quantiza tudo (bots inclusive): o servidor usa exatamente os números que os clientes vão receber
      for (let i = 0; i < mm.inputs.length; i++) { const w = encodeInput(mm.inputs[i]); decodeInput(w, mm.inputs[i]); used.push(w); }
    });
    dropEvents(m);
    this.log!.push(used);
    if (!this.out.length) this.outTick = this.step;
    this.out.push(used);
    this.step++;
    if (this.out.length >= FRAMES_PER_MSG) this.flush();
    if (this.step % HASH_EVERY === 0) {
      const h = simHash(m.sim);
      this.hashLog.push(h);
      this.flush(); this.broadcastPlay({ t: 'hash', tick: this.step, h });
    }
  }

  flush() {
    if (!this.out.length) return;
    this.broadcastPlay({ t: 'f', tick: this.outTick, f: this.out });
    this.out = [];
  }

  broadcast(msg: ServerMsg) { for (const m of this.members) m.peer?.send(msg); }
  /** Só para quem está na partida (quem entrou depois espera a próxima no saguão). */
  private broadcastPlay(msg: ServerMsg) { for (const m of this.members) if (m.playing) m.peer?.send(msg); }

  private disposed = false;
  dispose() { this.disposed = true; this.match?.dispose(); this.match = null; this.log = null; }
}

/** Entrada vinda da rede: inteiros, movimento no máximo 1 e mira dentro do que um jogo de verdade manda. */
export function sanitizeWire(w: unknown[]): WireInput {
  const n = (v: unknown, lo: number, hi: number) => Math.max(lo, Math.min(hi, Number(v) | 0));
  return [n(w[0], -127, 127), n(w[1], -127, 127), Number(w[2]) | 0, n(w[3], -15708, 15708), Number(w[4]) | 0, n(w[5], -1, 255), n(w[6], -1, 2),
    n(w[7], 0, (1 << 18) - 1), Number(w[8]) | 0];
}

/** Junta a entrada `a` (descartada) na seguinte `b`: nenhum botão se perde, e a ação de inventário de `a` vai em `b` se
 *  ela não tiver a dela (e se ainda não foi usada: `last` é a última entrada aplicada). */
function merge(b: InputFrame, a: InputFrame, last: InputFrame) {
  b.buttons |= a.buttons;
  if (a.inv && !b.inv && a.inv !== last.inv) { b.inv = a.inv; b.invItem = a.invItem; }
}

/** O servidor não desenha nada: descarta os eventos acumulados. */
function dropEvents(m: Match) { m.pending.length = 0; }
