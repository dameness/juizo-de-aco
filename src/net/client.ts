// Cliente do online: fala com o servidor, guarda as entradas que chegam e entrega um passo por vez.
// Funciona no navegador e no Node (o WebSocket global dos dois); o transporte pode ser trocado (testes com atraso).
import { STANCE_SHIFT, type InputFrame } from '../sim/input.ts';
import type { Sim } from '../sim/sim.ts';
import type { MatchCfg } from '../game/match.ts';
import {
  decodeInput, encodeInput, simHash, HASH_EVERY, NET_VERSION,
  type ClientMsg, type LobbyPlayer, type RoomCfg, type ServerMsg, type WireInput,
} from './proto.ts';

/** O que o cliente precisa de um socket (WebSocket serve; os testes embrulham com atraso). */
export interface Transport {
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
}

export interface LobbyState { code: string; cfg: RoomCfg; players: LobbyPlayer[]; you: number; running: boolean }

/** Passos guardados antes de começar a tocar (absorve a variação da rede). */
export const PLAYOUT_TARGET = 2;
/** Pré-carga máxima: cada vez que a fila seca (Wi-Fi com variação) ela sobe um passo, até aqui (100 ms); desce sozinha
 *  depois de PLAYOUT_CALM passos sem secar. Antes ficava em 2 e cada engasgo da rede virava um tranco na tela. */
export const PLAYOUT_MAX = 6;
export const PLAYOUT_CALM = 600;
/** Reconexão: com até tantos passos na fila, o alcance sem desenhar termina (o due() dá o resto, até 10 por quadro). */
export const CATCH_DONE = 20;
/** Atrás do servidor mais que isto (aba escondida, PC travou): alcança do mesmo jeito, sem desenhar (10 s). */
export const CATCH_BEHIND = 600;

/** De quanto em quanto tempo o cliente mede o atraso (ms). Serve também de "estou vivo" para o servidor. */
export const PING_EVERY = 1000;
/** Sem nada do servidor por tanto tempo fora da partida (saguão): a conexão morreu sem fechar. */
export const LOBBY_SILENT = 8000;

declare const __SIM_ID__: string | undefined;
/** Impressão digital da sim deste jogo (posta pelo `npm run build`). */
export const SIM_ID: string = typeof __SIM_ID__ === 'string' ? __SIM_ID__ : 'dev';

export class NetClient {
  readonly ws: Transport;
  lobby: LobbyState | null = null;
  /** a partida que o servidor mandou montar (cfg já com `me`) */
  startCfg: MatchCfg | null = null;
  connected = false;
  closed = false;
  /** a conexão caiu sem o jogador pedir (servidor fechou, rede caiu) */
  dropped = false;
  error = '';
  /** passos recebidos (os já dados viram undefined até a lista ser compactada) */
  private readonly frames: (WireInput[] | undefined)[] = [];
  /** índice do próximo a dar em `frames` (shift numa fila de 25 mil passos, numa reconexão, custaria caro) */
  private head = 0;
  /** ficha de reconexão que o servidor deu nesta sala ('' = nenhuma) */
  token = '';
  /** código da sala pedida ou em que está */
  code = '';
  /** reconexão: refazendo a partida sem desenhar até alcançar o servidor (sem mandar entrada: o bot segue com o cavaleiro) */
  catching = false;
  /** reconexão: passo em que a partida estava quando o servidor aceitou a volta */
  catchTo = 0;
  /** passo em que o alcance começou (para a porcentagem) */
  private catchFrom = 0;
  /** por que está alcançando: voltou de uma queda, ou ficou muito para trás (aba escondida) */
  catchKind: 'volta' | 'atraso' = 'volta';
  /** hora (performance.now) da última mensagem do servidor */
  lastRecv = 0;
  private ended = false;
  /** índice do próximo passo que chega / do próximo a dar */
  private recvTick = 0;
  stepped = 0;
  /** resumos do servidor que chegaram antes de o cliente dar aquele passo */
  private readonly hashes = new Map<number, number>();
  /** resumos locais de passos já dados cujo resumo do servidor ainda não chegou (o hash vem logo depois das entradas
   *  do mesmo passo e às vezes o cliente já deu o passo: antes essa conferência se perdia) */
  private readonly mine = new Map<number, number>();
  /** o estado local divergiu do servidor neste passo (-1 = nunca) */
  desyncAt = -1;
  /** hashes conferidos (iguais ou não) */
  checked = 0;
  /** já começou a tocar (pré-carga feita) */
  private playing = false;
  /** pré-carga atual (passos), entre PLAYOUT_TARGET e PLAYOUT_MAX */
  target = PLAYOUT_TARGET;
  private calm = 0;
  /** menor fila vista na janela de calma */
  private low = Infinity;
  private seq = 0;
  private outbox: WireInput[] = [];
  /** ida e volta até o servidor (ms, média móvel; -1 = ainda não mediu) e a variação dela */
  rtt = -1;
  jitter = 0;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  /** hora do ping mais antigo ainda sem nenhuma resposta do servidor (0 = respondido) */
  private unanswered = 0;

  onLobby: (l: LobbyState) => void = () => {};
  onStart: (cfg: MatchCfg) => void = () => {};
  onError: (msg: string) => void = () => {};
  onLeft: (name: string) => void = () => {};
  onBack: (name: string) => void = () => {};
  onClose: () => void = () => {};

  constructor(ws: Transport, name: string) {
    this.ws = ws;
    ws.onopen = () => {
      this.connected = true;
      this.lastRecv = performance.now();
      this.ws.send(JSON.stringify({ t: 'hello', v: NET_VERSION, name, b: SIM_ID } satisfies ClientMsg));
      for (const m of this.early) this.ws.send(m);
      this.early.length = 0;
      this.ping();
      this.pingTimer = setInterval(() => this.ping(), PING_EVERY);
      (this.pingTimer as { unref?: () => void }).unref?.();
    };
    ws.onmessage = (ev) => { if (typeof ev.data === 'string') { this.lastRecv = performance.now(); this.unanswered = 0; this.onMsg(JSON.parse(ev.data) as ServerMsg); } };
    ws.onclose = () => {
      this.stopPing();
      if (!this.closed) this.dropped = true;
      this.closed = true;
      if (!this.ended) { this.ended = true; this.onClose(); }
    };
    ws.onerror = () => { if (!this.connected) { this.error = 'Não consegui falar com o servidor.'; this.onError(this.error); } };
  }

  static connect(url: string, name: string): NetClient {
    return new NetClient(new WebSocket(url) as unknown as Transport, name);
  }

  /** mensagens pedidas antes de a conexão abrir (criar/entrar logo no clique) */
  private readonly early: string[] = [];
  send(m: ClientMsg) {
    if (this.closed) return;
    if (!this.connected) { this.early.push(JSON.stringify(m)); return; }
    this.ws.send(JSON.stringify(m));
  }
  create(cfg: RoomCfg, loadout: string) { this.send({ t: 'create', cfg, loadout }); }
  /** tok: a ficha de uma partida em que você caiu (volta ao mesmo cavaleiro); sem ela, entra como novo */
  join(code: string, loadout: string, tok?: string) {
    this.code = code.toUpperCase();
    if (tok) this.token = tok;
    this.send(tok ? { t: 'join', code, loadout, tok } : { t: 'join', code, loadout });
  }
  close() { this.closed = true; this.stopPing(); this.ws.close(); }
  private stopPing() { if (this.pingTimer) clearInterval(this.pingTimer); this.pingTimer = null; }

  /** Mede o atraso (o pong volta com a mesma hora) e confere se o servidor ainda fala: fora da partida, um ping sem
   *  resposta nenhuma por LOBBY_SILENT = a conexão caiu sem fechar (na partida quem vigia é o jogo, que sabe se a página
   *  engasgou). Conta do ping, não do relógio: numa aba escondida o navegador roda este timer uma vez por minuto. */
  ping() {
    if (this.closed || !this.connected) return;
    const now = performance.now();
    if (!this.startCfg && this.unanswered && now - this.unanswered > LOBBY_SILENT) { this.drop(); return; }
    if (!this.unanswered) this.unanswered = now;
    this.send(this.rtt >= 0 ? { t: 'ping', c: now, rtt: Math.round(this.rtt) } : { t: 'ping', c: now });
  }

  /** Atraso estimado entre apertar e ver na tela (ms): ida e volta, a fila do servidor (~1 passo) e a pré-carga. */
  get delayMs() { return this.rtt < 0 ? -1 : Math.round(this.rtt + (1 + this.target) * 1000 / 60); }
  /** O servidor sumiu sem fechar a conexão (cabo, Wi-Fi): conta como queda e fecha. */
  drop() {
    if (this.closed) return;
    this.dropped = true; this.closed = true; this.stopPing();
    try { this.ws.close(); } catch { /* já caiu */ }
    if (!this.ended) { this.ended = true; this.onClose(); }
  }

  private onMsg(m: ServerMsg) {
    switch (m.t) {
      case 'welcome': break;
      case 'pong': {
        const ms = performance.now() - Number(m.c);
        if (!(ms >= 0 && ms < 60000)) break;
        // média móvel (um engasgo não vira o número da tela) e a variação, como no TCP
        if (this.rtt < 0) { this.rtt = ms; this.jitter = ms / 2; } else { this.jitter += (Math.abs(ms - this.rtt) - this.jitter) / 4; this.rtt += (ms - this.rtt) / 8; }
        break;
      }
      case 'error': this.error = m.msg; this.onError(m.msg); break;
      case 'lobby':
        this.lobby = { code: m.code, cfg: m.cfg, players: m.players, you: m.you, running: m.running };
        if (m.tok) this.token = m.tok;
        this.code = m.code;
        this.onLobby(this.lobby);
        break;
      case 'start':
        this.frames.length = 0; this.head = 0; this.recvTick = 0; this.stepped = 0; this.hashes.clear(); this.mine.clear(); this.desyncAt = -1; this.playing = false;
        this.outbox = []; this.seq = 0; this.lastSent = null;
        this.catching = typeof m.live === 'number'; this.catchTo = Math.max(0, m.live ?? 0); this.catchFrom = 0; this.catchKind = 'volta';
        this.startCfg = { ...m.cfg, me: m.you };
        this.onStart(this.startCfg);
        break;
      case 'f':
        if (m.tick !== this.recvTick) return; // fora de ordem não acontece no WebSocket; se acontecer, ignora
        for (const f of m.f) this.frames.push(f);
        this.recvTick += m.f.length;
        break;
      case 'hash': {
        const mine = this.mine.get(m.tick);
        if (mine === undefined) { if (m.tick > this.stepped) this.hashes.set(m.tick, m.h); break; }
        this.mine.delete(m.tick);
        this.compare(m.tick, mine, m.h);
        break;
      }
      case 'left': this.onLeft(m.name); break;
      case 'back': this.onBack(m.name); break;
    }
  }

  /** Saguão: pronto (ou não) para a próxima partida. */
  setReady(on: boolean) { this.send({ t: 'lready', on }); }
  /** Saguão: troca de classe (armadura e arma). */
  setLoadout(loadout: string) { this.send({ t: 'loadout', loadout }); }

  /** A partida local está montada: o servidor pode começar a contar. */
  ready() { this.send({ t: 'ready' }); }

  /** Última entrada mandada (para soltar as teclas sem mexer na mira). */
  private lastSent: InputFrame | null = null;

  /** Entrada deste passo do jogador (vai junto com a do passo seguinte se o servidor estiver longe). */
  sendInput(f: InputFrame) {
    if (this.catching || !this.startCfg) return; // fora de partida não manda; refazendo a partida: o bot ainda dirige; a primeira entrada é o sinal de que alcançou
    this.lastSent = { ...f };
    this.outbox.push(encodeInput(f));
    this.send({ t: 'in', seq: this.seq, f: this.outbox });
    this.seq += this.outbox.length;
    this.outbox = [];
  }

  /** O jogo vai parar de mandar entrada (aba escondida: o navegador para o requestAnimationFrame). Manda uma entrada com
   *  as teclas soltas (mira e postura da guarda ficam), senão o servidor repetiria a última: o cavaleiro seguiria
   *  andando e cortando sozinho até a aba voltar. */
  release() {
    const l = this.lastSent;
    if (!l || this.closed || !this.startCfg) return;
    this.sendInput({ ...l, moveX: 0, moveZ: 0, buttons: l.buttons & (3 << STANCE_SHIFT), slot: -1 });
  }

  /** Passos esperando para serem dados. */
  get buffered() { return this.frames.length - this.head; }

  /** Reconexão: quanto da partida já foi refeito (0 a 1). */
  get catchProgress() { const n = this.recvTick - this.catchFrom; return n > 0 ? Math.min(1, (this.stepped - this.catchFrom) / n) : 0; }

  /** Reconexão: dá os passos que chegaram, sem desenhar (descarta os eventos), por até `budgetMs`; quando alcança o
   *  servidor volta ao ritmo normal e passa a mandar entrada (o servidor devolve o cavaleiro na primeira). */
  fastForward(m: { stepNet(f: InputFrame[]): void; readonly sim: Sim; readonly pending: unknown[] }, budgetMs: number): number {
    if (!this.catching) return 0;
    const t0 = performance.now();
    let n = 0;
    while (this.buffered > 0 && (n === 0 || performance.now() - t0 < budgetMs)) {
      m.stepNet(this.next()!);
      m.pending.length = 0;
      this.check(m.sim);
      n++;
    }
    if (this.stepped >= this.catchTo && this.buffered <= CATCH_DONE) { this.catching = false; this.playing = false; }
    return n;
  }

  /** Quantos passos dar agora: nenhum até juntar a pré-carga; mais de um se ficou para trás. */
  due(): number {
    if (this.catching) return 0;
    const n = this.buffered;
    if (n > CATCH_BEHIND) {
      // muito para trás (a aba ficou escondida: o navegador parou o jogo, as entradas seguiram chegando): dez passos por
      // quadro levariam o mesmo tempo de novo; refaz sem desenhar, como na volta de uma queda
      this.catching = true; this.catchKind = 'atraso'; this.catchFrom = this.stepped; this.catchTo = this.recvTick;
      return 0;
    }
    if (!this.playing) { if (n < this.target) return 0; this.playing = true; }
    if (n === 0) {
      // secou: junta de novo antes de seguir (evita tremer) e guarda um passo a mais daqui em diante
      this.playing = false; this.calm = 0; this.low = Infinity;
      if (!this.closed) this.target = Math.min(PLAYOUT_MAX, this.target + 1);
      return 0;
    }
    // desce um passo só se a fila nunca chegou perto de secar na janela (senão secaria de novo: um tranco a cada 10 s)
    this.low = Math.min(this.low, n);
    if (++this.calm >= PLAYOUT_CALM) { if (this.low >= 2 && this.target > PLAYOUT_TARGET) this.target--; this.calm = 0; this.low = Infinity; }
    if (n > 30) return Math.min(n - this.target, 10);
    return n > this.target + 2 ? 2 : 1; // atrasou alguns passos: anda dois por vez até voltar ao alvo
  }

  /** Próximo passo (entradas de todos os cavaleiros), ou null. */
  next(): InputFrame[] | null {
    if (this.head >= this.frames.length) return null;
    const w = this.frames[this.head]!;
    this.frames[this.head++] = undefined;
    if (this.head > 4096 && this.head * 2 > this.frames.length) { this.frames.splice(0, this.head); this.head = 0; }
    return w.map((x) => decodeInput(x));
  }

  /** Depois de dar o passo: confere com o resumo do servidor (o que chegou antes ou o que vier depois). */
  check(sim: Sim) {
    this.stepped++;
    if (this.stepped % HASH_EVERY !== 0) return;
    const mine = simHash(sim), h = this.hashes.get(this.stepped);
    if (h === undefined) {
      this.mine.set(this.stepped, mine);
      // o servidor parou de mandar (fim da partida): não acumula para sempre
      for (const t of this.mine.keys()) if (t < this.stepped - 10 * HASH_EVERY) this.mine.delete(t);
      return;
    }
    this.hashes.delete(this.stepped);
    this.compare(this.stepped, mine, h);
  }

  private compare(tick: number, mine: number, server: number) {
    this.checked++;
    if (this.desyncAt < 0 && mine !== server) {
      this.desyncAt = tick;
      this.send({ t: 'desync', tick });
    }
  }
}
