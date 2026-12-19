// Servidor do online: `npm run server` (porta 8787; PORT=... muda).
// Serve o jogo já compilado (dist/, de `npm run build`) e o WebSocket em /ws, na mesma porta:
// os amigos abrem http://<seu-ip>:8787, criam ou entram numa sala pelo código e jogam.
// Roda as partidas a 60 Hz com a mesma sim do jogo (Node + o mesmo binário do Jolt).
import { createServer, type Server } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { extname, join, normalize, resolve } from 'node:path';
import { acceptUpgrade, type WsConn } from './ws.ts';
import { Room, sanitizeRoomCfg, type Peer } from './room.ts';
import { simBuildId } from './build-id.ts';
import { NET_PORT, NET_VERSION, roomCode, type ClientMsg, type ServerMsg } from './proto.ts';

export interface NetServerOpts {
  port?: number;
  /** passos por segundo (testes aceleram) */
  hz?: number;
  /** pasta servida em / (null = nenhuma) */
  dist?: string | null;
  log?: (s: string) => void;
  /** impressão digital da sim deste servidor (padrão: a do código que está rodando) */
  simId?: string;
  /** testes: conexão muda por quanto tempo cai (ms) e quanto a sala vazia espera (ms) */
  silentMs?: number;
  graceMs?: number;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.wasm': 'application/wasm', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ktx2': 'image/ktx2', '.glb': 'model/gltf-binary', '.bin': 'application/octet-stream',
};

/** Sem nada do cliente por tanto tempo (ms): a conexão morreu sem fechar (Wi-Fi, cabo, PC dormiu). O servidor manda
 *  ping do protocolo a cada WS_PING_MS e o navegador responde sozinho, mesmo com a aba escondida. Antes o fantasma ficava
 *  na sala (e, anfitrião, ninguém começava). */
export const SILENT_MS = 15000;
export const WS_PING_MS = 2000;
/** Sala que ficou sem ninguém no meio da partida espera quem caiu voltar por tanto tempo (ms); antes fechava na hora e a
 *  reconexão dava "Não achei essa sala" (num duelo contra bot, bastava a sua queda). */
export const ROOM_GRACE_MS = 60000;

class Client implements Peer {
  name = 'Cavaleiro';
  room: Room | null = null;
  hello = false;
  readonly ws: WsConn;
  constructor(ws: WsConn) { this.ws = ws; }
  send(m: ServerMsg) { this.ws.send(JSON.stringify(m)); }
}

export class NetServer {
  readonly http: Server;
  readonly rooms = new Map<string, Room>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private last = 0;
  private acc = 0;
  private n = (Date.now() % 9973) * 7919;
  readonly hz: number;
  private readonly log: (s: string) => void;
  private readonly dist: string | null;
  readonly simId: string;
  private readonly conns = new Set<Client>();
  /** salas vazias esperando alguém voltar: código → hora em que ficaram vazias */
  private readonly vacant = new Map<string, number>();
  private lastSweep = 0;
  private lastPing = 0;
  readonly silentMs: number;
  readonly graceMs: number;

  constructor(opts: NetServerOpts = {}) {
    this.hz = opts.hz ?? 60;
    this.log = opts.log ?? ((s) => console.log(s));
    this.dist = opts.dist === undefined ? resolve('dist') : opts.dist;
    this.simId = opts.simId ?? simBuildId();
    this.silentMs = opts.silentMs ?? SILENT_MS;
    this.graceMs = opts.graceMs ?? ROOM_GRACE_MS;
    this.http = createServer((req, res) => void this.serveFile(req.url ?? '/', res));
    this.http.on('upgrade', (req, sock, head: Buffer) => {
      if (!(req.url ?? '').startsWith('/ws')) { sock.end('HTTP/1.1 404 Not Found\r\n\r\n'); return; }
      const ws = acceptUpgrade(req, sock, head);
      if (ws) this.onConn(ws);
    });
  }

  listen(port = NET_PORT): Promise<number> {
    return new Promise((ok) => this.http.listen(port, () => {
      const a = this.http.address();
      this.last = performance.now();
      this.loop();
      ok(typeof a === 'object' && a ? a.port : port);
    }));
  }

  close() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const r of this.rooms.values()) r.dispose();
    this.rooms.clear();
    this.http.closeAllConnections?.();
    this.http.close();
  }

  /** Passo fixo: o relógio do servidor manda; no máximo 8 passos por volta (se engasgar, a sala só atrasa). */
  private loop() {
    const now = performance.now();
    this.acc += Math.min(0.25, (now - this.last) / 1000);
    this.last = now;
    const dt = 1 / this.hz;
    let n = 0;
    while (this.acc >= dt && n < 8) {
      for (const r of this.rooms.values()) r.tick();
      this.acc -= dt; n++;
    }
    for (const r of this.rooms.values()) r.flush();
    if (now - this.lastSweep > 250) { this.lastSweep = now; this.sweep(now); }
    this.timer = setTimeout(() => this.loop(), Math.max(1, Math.floor((dt - this.acc) * 1000)));
  }

  /** Uma vez a cada 250 ms: derruba conexões mudas, manda o saguão de novo quando os pings mudam, fecha salas vazias. */
  private sweep(now: number) {
    const ping = now - this.lastPing > Math.min(WS_PING_MS, this.silentMs / 3);
    if (ping) this.lastPing = now;
    for (const c of this.conns) {
      if (now - c.ws.lastRx > this.silentMs) { this.log(`${c.name || '?'}: sem notícias, conexão encerrada`); c.ws.close(); }
      else if (ping) c.ws.ping();
    }
    for (const r of this.rooms.values()) if (r.pingsChanged) r.lobby();
    for (const [code, at] of this.vacant) {
      const r = this.rooms.get(code);
      if (!r || !r.empty) { this.vacant.delete(code); continue; }
      if (now - at > this.graceMs) this.closeRoom(r);
    }
  }

  /** A sala ficou sem ninguém: fecha, ou espera quem caiu voltar se a partida está rolando. */
  private roomEmptied(r: Room) {
    if (!r.empty) return;
    if (r.match && !r.match.result && r.awaitingReturn) { if (!this.vacant.has(r.code)) { this.vacant.set(r.code, performance.now()); this.log(`sala ${r.code} vazia: espera ${Math.round(this.graceMs / 1000)} s alguém voltar`); } return; }
    this.closeRoom(r);
  }

  private closeRoom(r: Room) {
    r.dispose(); this.rooms.delete(r.code); this.vacant.delete(r.code);
    this.log(`sala ${r.code} fechou`);
  }

  private onConn(ws: WsConn) {
    const c = new Client(ws);
    this.conns.add(c);
    ws.onMessage = (text) => {
      let msg: ClientMsg;
      try { msg = JSON.parse(text) as ClientMsg; } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      this.onMsg(c, msg);
    };
    ws.onClose = () => {
      this.conns.delete(c);
      const r = c.room;
      if (!r) return;
      r.leave(c);
      c.room = null;
      this.roomEmptied(r);
    };
  }

  private onMsg(c: Client, msg: ClientMsg) {
    if (msg.t === 'hello') {
      const b = String(msg.b ?? '');
      if (msg.v !== NET_VERSION || (b !== 'dev' && b !== this.simId)) {
        this.log(`${String(msg.name ?? '?')}: jogo de outra versão (${b || 'antigo'}; servidor ${this.simId})`);
        c.send({ t: 'error', msg: 'Seu jogo e o servidor estão em versões diferentes (a luta sairia dessincronizada). '
          + 'Quem hospeda atualiza o jogo e reinicia o servidor; depois todos recarregam a página com Ctrl+F5.' });
        c.ws?.close(); // nada mais adianta nesta conexão (o cliente mostra o erro, não "a conexão caiu")
        return;
      }
      c.name = String(msg.name ?? '');
      c.hello = true;
      c.send({ t: 'welcome', v: NET_VERSION });
      return;
    }
    if (msg.t === 'ping') {
      // responde até antes do hello (o menu mede o atraso já conectando); o rtt medido vai para o saguão dos outros
      c.send({ t: 'pong', c: Number(msg.c) || 0 });
      if (c.room && typeof msg.rtt === 'number') c.room.setPing(c, msg.rtt);
      return;
    }
    if (!c.hello) return;
    if (msg.t === 'create' || msg.t === 'join') {
      if (c.room) this.leaveRoom(c);
      let room: Room | undefined;
      if (msg.t === 'create') {
        let code = '';
        do { this.n = (this.n * 48271 + 11) % 2147483647; code = roomCode(this.n); } while (this.rooms.has(code));
        room = new Room(code, sanitizeRoomCfg(msg.cfg ?? {}), this.n);
        this.rooms.set(code, room);
        this.log(`sala ${code} (${room.cfg.mode})`);
      } else {
        room = this.rooms.get(String(msg.code ?? '').toUpperCase().trim());
        if (!room) { c.send({ t: 'error', msg: 'Não achei essa sala. Confira o código (quatro letras) ou peça a quem criou: a sala fecha quando todos saem.' }); return; }
      }
      const err = room.join(c, msg.loadout, msg.t === 'join' && typeof msg.tok === 'string' ? msg.tok.slice(0, 64) : undefined);
      if (err) { c.send({ t: 'error', msg: err }); if (room.empty && !room.match) this.closeRoom(room); return; }
      c.room = room;
      this.vacant.delete(room.code);
      return;
    }
    if (msg.t === 'leave') { this.leaveRoom(c); return; }
    if (msg.t === 'desync') { this.log(`sala ${c.room?.code}: ${c.name} divergiu no passo ${msg.tick}`); return; }
    c.room?.onMessage(c, msg);
  }

  private leaveRoom(c: Client) {
    const r = c.room;
    if (!r) return;
    r.leave(c, true); // saiu por vontade própria (Sair da sala, Menu principal): não volta
    c.room = null;
    this.roomEmptied(r);
  }

  private async serveFile(url: string, res: import('node:http').ServerResponse) {
    if (!this.dist) { res.writeHead(404).end(); return; }
    let path: string;
    // endereço malformado (%E0%A4%A): antes a exceção escapava da promessa e derrubava o servidor no meio das partidas
    try { path = decodeURIComponent(url.split('?')[0]); } catch { res.writeHead(400).end(); return; }
    const rel = normalize(path).replace(/^([/\\])+/, '');
    let file = join(this.dist, rel);
    if (!file.startsWith(this.dist)) { res.writeHead(403).end(); return; }
    try {
      if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
      const body = await readFile(file);
      // index.html nunca em cache (traz o jogo novo depois de recompilar); o resto tem hash no nome
      const cache = file.endsWith('.html') ? 'no-cache' : rel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
      res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'cache-control': cache }).end(body);
    } catch {
      if (path === '/' || path === '/index.html') res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Falta o jogo compilado: rode `npm run build` antes de `npm run server`.\n');
      else res.writeHead(404).end();
    }
  }
}

// `node src/net/server.ts`
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.replace(/\\/g, '/').endsWith('src/net/server.ts')) {
  // o jogo compilado tem que ser da mesma versão da sim do servidor: senão compila agora
  const id = simBuildId(), file = resolve('dist/sim-id.txt');
  const built = existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
  if (built !== id && !process.env.NO_BUILD) {
    console.log(built ? 'O jogo compilado (dist/) é de outra versão: compilando de novo (npm run build)...' : 'Compilando o jogo (npm run build)...');
    const r = spawnSync('npm', ['run', 'build'], { stdio: 'inherit', shell: process.platform === 'win32' });
    if (r.status !== 0) console.log('A compilação falhou: os amigos vão receber a versão antiga e o servidor vai recusar.');
  }
  const srv = new NetServer({ simId: id });
  const port = await srv.listen(Number(process.env.PORT) || NET_PORT);
  const { networkInterfaces } = await import('node:os');
  const ips = Object.values(networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a!.address);
  console.log(`Juízo de Aço: servidor na porta ${port}`);
  for (const ip of ips) console.log(`  http://${ip}:${port}`);
  console.log(`  http://localhost:${port}`);
}
