import { describe, it, expect } from 'vitest';
import { Room, BACKLOG_TRIM, sanitizeRoomCfg, type Peer } from '../src/net/room.ts';
import { NetServer } from '../src/net/server.ts';
import { NetClient, LOBBY_SILENT, PING_EVERY, type Transport } from '../src/net/client.ts';
import { encodeInput, NET_VERSION, type ClientMsg, type ServerMsg } from '../src/net/proto.ts';
import { Match, type MatchCfg } from '../src/game/match.ts';
import { BTN, neutralInput } from '../src/sim/input.ts';
import { noRoomServerHere } from '../src/ui/menu.ts';
import { connect } from 'node:net';

const peer = (name: string) => {
  const got: ServerMsg[] = [];
  const p: Peer & { got: ServerMsg[] } = { name, got, send: (m) => { got.push(m); } };
  return p;
};
const lastLobby = (p: { got: ServerMsg[] }) => p.got.filter((x) => x.t === 'lobby').at(-1) as Extract<ServerMsg, { t: 'lobby' }>;
const until = async (cond: () => boolean, ms = 5000, what = '') => {
  const t0 = performance.now();
  while (!cond()) { if (performance.now() - t0 > ms) throw new Error(`tempo esgotado ${what}`); await new Promise((r) => setTimeout(r, 5)); }
};

/** WebSocket cru do Node (para falar o protocolo à mão: cliente mudo, jogo de outra versão). */
const raw = (url: string) => {
  const ws = new WebSocket(url), got: ServerMsg[] = [];
  let closed = false;
  ws.onmessage = (ev) => got.push(JSON.parse(String(ev.data)) as ServerMsg);
  ws.onclose = () => { closed = true; };
  const opened = new Promise<void>((ok) => { ws.onopen = () => ok(); });
  return { ws, got, get closed() { return closed; }, opened, send: (m: ClientMsg) => ws.send(JSON.stringify(m)) };
};

/** Conexão "morta" de verdade: faz o aperto de mão do WebSocket à mão e manda quadros, mas nunca responde ao ping do
 *  protocolo (como um PC que dormiu ou um Wi-Fi que sumiu: o navegador nem recebe o ping). */
const deadSocket = async (port: number, early?: ClientMsg) => {
  const sock = connect(port, '127.0.0.1');
  const got: ServerMsg[] = [];
  let closed = false, buf = Buffer.alloc(0), shaken = false;
  sock.on('close', () => { closed = true; });
  sock.on('data', (d: Buffer) => {
    buf = Buffer.concat([buf, d]);
    if (!shaken) { const i = buf.indexOf('\r\n\r\n'); if (i < 0) return; shaken = true; buf = buf.subarray(i + 4); }
    while (buf.length >= 2) {
      let len = buf[1] & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      if (buf.length < off + len) return;
      if ((buf[0] & 0x0f) === 1) got.push(JSON.parse(buf.subarray(off, off + len).toString()) as ServerMsg);
      buf = buf.subarray(off + len);
    }
  });
  await new Promise<void>((ok) => sock.once('connect', () => ok()));
  const frame = (m: ClientMsg) => {
    const p = Buffer.from(JSON.stringify(m)), mask = Buffer.from([1, 2, 3, 4]);
    const h = p.length < 126 ? Buffer.from([0x81, 0x80 | p.length]) : Buffer.from([0x81, 0xfe, p.length >> 8, p.length & 255]);
    for (let i = 0; i < p.length; i++) p[i] ^= mask[i & 3];
    return Buffer.concat([h, mask, p]);
  };
  const send = (m: ClientMsg) => sock.write(frame(m));
  // early: o primeiro quadro no mesmo pacote do pedido de upgrade (sem esperar o 101)
  sock.write(Buffer.concat([Buffer.from('GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n'),
    early ? frame(early) : Buffer.alloc(0)]));
  await new Promise<void>((ok) => { const t = setInterval(() => { if (shaken || closed) { clearInterval(t); ok(); } }, 2); });
  return { got, send, get closed() { return closed; }, end: () => sock.destroy() };
};

/** Jogador headless de verdade (WebSocket): monta a partida, dá os passos e manda entrada parada. */
class Player {
  readonly c: NetClient;
  m: Match | null = null;
  constructor(url: string, name: string) {
    this.c = NetClient.connect(url, name);
    this.c.onStart = (cfg: MatchCfg) => void Match.create(cfg).then((m) => { this.m?.dispose(); this.m = m; this.c.ready(); });
  }
  pump() {
    const m = this.m;
    if (!m) return;
    if (this.c.catching) { this.c.fastForward(m, 10); return; }
    for (let n = this.c.due(); n > 0; n--) { m.stepNet(this.c.next()!); m.pending.length = 0; this.c.check(m.sim); this.c.sendInput(neutralInput(m.player?.yaw ?? 0)); }
  }
  close() { this.c.close(); this.m?.dispose(); this.m = null; }
}

describe('online: atraso', () => {
  it('fila do servidor cheia por meio segundo (relógio do cliente adiantado) volta a 1 sem perder botão', async () => {
    const room = new Room('LATA', { mode: 'duel', difficulty: 'escudeiro', teamSize: 2, count: 2 }, 3);
    const a = peer('Ana');
    room.join(a, 'duelist');
    await room.start();
    room.onMessage(a, { t: 'ready' });
    const m = room.match!, k = m.seatKnights[0];
    const q = () => (room as unknown as { members: { queue: unknown[] }[] }).members[0].queue.length;
    // o cliente manda 2 entradas no primeiro passo e depois uma por passo: a fila fica em 2 (um passo de atraso a mais)
    let seq = 0;
    const send = (b = 0) => { const f = neutralInput(k.yaw); f.buttons = b; room.onMessage(a, { t: 'in', seq: seq++, f: [encodeInput(f)] }); };
    send(); send();
    const lens: number[] = [];
    let kicked = false;
    for (let s = 0; s < BACKLOG_TRIM + 20; s++) {
      // um clique de um passo bem na hora da junção não se perde
      const click = s === BACKLOG_TRIM - 2;
      send(click ? BTN.KICK : 0);
      lens.push(q());
      room.tick();
      if (m.inputs[k.id].buttons & BTN.KICK) kicked = true;
    }
    expect(lens[1]).toBe(2); // antes de dar o passo: a de sobra + a do passo (1/60 s a mais em tudo)
    expect(lens.at(-1)).toBe(1); // depois da junção: só a do passo
    expect(kicked).toBe(true);
    room.dispose();
  }, 30000);

  it('ping: o cliente mede a ida e volta, o saguão mostra a de cada um', async () => {
    const srv = new NetServer({ hz: 60, dist: null, log: () => {} });
    const port = await srv.listen(0);
    const url = `ws://127.0.0.1:${port}/ws`;
    const a = NetClient.connect(url, 'Ana'), b = NetClient.connect(url, 'Bia');
    try {
      a.create({ mode: 'duel', difficulty: 'escudeiro', teamSize: 2, count: 2, horses: false }, 'duelist');
      await until(() => !!a.lobby);
      b.join(a.lobby!.code, 'mail');
      await until(() => a.rtt >= 0 && b.rtt >= 0, 3 * PING_EVERY, 'medir');
      expect(a.rtt).toBeLessThan(500);
      expect(a.delayMs).toBeGreaterThan(a.rtt);
      // o servidor manda o saguão de novo com os pings (eles chegam no próximo ping de cada um)
      await until(() => (a.lobby?.players.length ?? 0) === 2 && a.lobby!.players.every((p) => p.ping >= 0), 4 * PING_EVERY, 'saguão com ping');
      expect(a.lobby!.cfg.horses).toBe(false);
    } finally { a.close(); b.close(); srv.close(); }
  }, 30000);
});

describe('online: atraso de ponta a ponta', () => {
  it('na LAN, do envio da entrada até ela voltar no passo do servidor: poucos passos (pré-carga + fila de 1)', async () => {
    const srv = new NetServer({ hz: 60, dist: null, log: () => {} });
    const port = await srv.listen(0);
    const c = NetClient.connect(`ws://127.0.0.1:${port}/ws`, 'Ana');
    let m: Match | null = null;
    c.onStart = (cfg) => void Match.create(cfg).then((mm) => { m = mm; c.ready(); });
    const lags: number[] = [];
    let sent = 0;
    // marca cada entrada na mira (pitch = n/10000) e vê quantas entradas depois ela volta no passo do servidor
    const pump = setInterval(() => {
      if (!m) return;
      for (let n = c.due(); n > 0; n--) {
        const f = c.next()!;
        m.stepNet(f); m.pending.length = 0; c.check(m.sim);
        const back = Math.round(f[m.player!.id].pitch * 10000);
        if (back > 0 && sent > 120) lags.push(sent - back);
        const inp = neutralInput(m.player!.yaw);
        inp.pitch = (++sent % 9000) / 10000;
        c.sendInput(inp);
      }
    }, 2);
    try {
      c.create({ mode: 'duel', difficulty: 'escudeiro', teamSize: 2, count: 2, horses: false }, 'fullplate');
      await until(() => !!c.lobby);
      c.send({ t: 'start' });
      await until(() => lags.length > 240, 30000, 'medir');
      lags.sort((x, y) => x - y);
      const med = lags[lags.length >> 1];
      // pré-carga de 2 passos + fila do servidor de 1 + ida e volta na mesma máquina
      expect(med).toBeLessThanOrEqual(4);
    } finally { clearInterval(pump); c.close(); (m as Match | null)?.dispose(); srv.close(); }
  }, 60000);
});

describe('online: saguão', () => {
  it('pronto e troca de classe no saguão; o pronto zera quando a partida começa; cavalos da sala vão na cfg de todos', async () => {
    const room = new Room('SAGA', sanitizeRoomCfg({ mode: 'team', difficulty: 'escudeiro', teamSize: 2 }), 3);
    expect(room.cfg.horses).toBe(true); // times e BR: com cavalos se ninguém disse; duelo: sem
    expect(sanitizeRoomCfg({ mode: 'duel' }).horses).toBe(false);
    expect(sanitizeRoomCfg({ mode: 'br', horses: false }).horses).toBe(false);
    const a = peer('Ana'), b = peer('Bia');
    room.join(a, 'duelist'); room.join(b, 'mail');
    room.onMessage(b, { t: 'lready', on: true });
    room.onMessage(b, { t: 'loadout', loadout: 'archer' });
    room.onMessage(b, { t: 'loadout', loadout: 'nada-disso' }); // classe que não existe vira a padrão
    let lob = lastLobby(a);
    expect(lob.players[1].ready).toBe(true);
    expect(lob.players[1].loadout).toBe('duelist');
    room.onMessage(b, { t: 'loadout', loadout: 'archer' });
    lob = lastLobby(a);
    expect(lob.players[1].loadout).toBe('archer');
    expect(lob.players[0].ready).toBe(false);
    room.onMessage(a, { t: 'start' });
    await until(() => b.got.some((x) => x.t === 'start'));
    const st = b.got.find((x) => x.t === 'start') as Extract<ServerMsg, { t: 'start' }>;
    expect(st.cfg.horses).toBe(true);
    expect(st.cfg.seats![1].loadout).toBe('archer');
    expect(room.match!.sim.horses.length).toBeGreaterThan(0);
    expect(lastLobby(a).players[1].ready).toBe(false);
    // na partida não dá para trocar de classe nem marcar pronto
    room.onMessage(b, { t: 'lready', on: true }); room.onMessage(b, { t: 'loadout', loadout: 'brute' });
    lob = lastLobby(a);
    expect(lob.players[1].ready).toBe(false);
    expect(lob.players[1].loadout).toBe('archer');
    room.dispose();
  }, 60000);

  it('o ping que o cliente mede vai para o saguão só quando muda de verdade', () => {
    const room = new Room('PING', { mode: 'duel', difficulty: 'escudeiro', teamSize: 2, count: 2 }, 3);
    const a = peer('Ana');
    room.join(a, 'duelist');
    expect(room.pingsChanged).toBe(false);
    room.setPing(a, 23.4);
    expect(room.pingsChanged).toBe(true);
    room.lobby();
    expect(lastLobby(a).players[0].ping).toBe(23);
    room.setPing(a, 25);
    expect(room.pingsChanged).toBe(false);
    room.setPing(a, 60);
    expect(room.pingsChanged).toBe(true);
  });

  it('página sem servidor de salas (GitHub Pages, npm run dev) com o campo Servidor vazio: avisa em vez de tentar', () => {
    expect(noRoomServerHere('', 'dameness.github.io')).toBe(true);
    expect(noRoomServerHere('', 'localhost:5173')).toBe(true);
    expect(noRoomServerHere('https://abc.trycloudflare.com', 'dameness.github.io')).toBe(false);
    expect(noRoomServerHere('', '192.168.0.10:8787')).toBe(false);
  });
});

describe('online: robustez', () => {
  it('jogo de outra versão: recebe o motivo e a conexão fecha (não fica pendurada, nem vira "a conexão caiu")', async () => {
    const srv = new NetServer({ hz: 60, dist: null, log: () => {}, simId: 'abc123' });
    const port = await srv.listen(0);
    try {
      const r = raw(`ws://127.0.0.1:${port}/ws`);
      await r.opened;
      r.send({ t: 'hello', v: NET_VERSION, name: 'Velho', b: 'zzz999' });
      await until(() => r.closed, 3000, 'fechar');
      const err = r.got.find((x) => x.t === 'error') as Extract<ServerMsg, { t: 'error' }>;
      expect(err.msg).toMatch(/versões diferentes/);
      expect(err.msg).toMatch(/Ctrl\+F5/);
      // protocolo antigo também
      const o = raw(`ws://127.0.0.1:${port}/ws`);
      await o.opened;
      o.send({ t: 'hello', v: NET_VERSION - 1, name: 'Velho', b: 'abc123' });
      await until(() => o.closed, 3000, 'fechar v antiga');
    } finally { srv.close(); }
  }, 30000);

  it('conexão muda (Wi-Fi caiu sem fechar) sai da sala: o fantasma não segura o lugar de anfitrião', async () => {
    const srv = new NetServer({ hz: 60, dist: null, log: () => {}, silentMs: 900 });
    const port = await srv.listen(0);
    const url = `ws://127.0.0.1:${port}/ws`;
    const ghost = await deadSocket(port);
    let b: NetClient | null = null;
    try {
      ghost.send({ t: 'hello', v: NET_VERSION, name: 'Fantasma', b: 'dev' });
      ghost.send({ t: 'create', cfg: { mode: 'duel', difficulty: 'escudeiro', teamSize: 2, count: 2, horses: false }, loadout: 'duelist' });
      await until(() => ghost.got.some((x) => x.t === 'lobby'));
      const code = (ghost.got.find((x) => x.t === 'lobby') as Extract<ServerMsg, { t: 'lobby' }>).code;
      b = NetClient.connect(url, 'Bia'); // o WebSocket de verdade responde ao ping do protocolo sozinho: fica
      b.join(code, 'mail');
      await until(() => (b!.lobby?.players.length ?? 0) === 2);
      expect(b.lobby!.players[b.lobby!.you].host).toBe(false);
      // o fantasma não manda mais nada: o servidor derruba e Bia vira anfitriã
      await until(() => ghost.closed, 5000, 'derrubar o fantasma');
      await until(() => b!.lobby!.players.length === 1 && b!.lobby!.players[0].host, 3000, 'anfitriã');
      expect(b.closed).toBe(false);
      // e segue ficando, mesmo sem mandar nada do jogo (aba escondida: o timer do ping roda uma vez por minuto)
      (b as unknown as { stopPing(): void }).stopPing();
      await new Promise((r) => setTimeout(r, 2000));
      expect(b.closed).toBe(false);
      expect(srv.rooms.size).toBe(1);
    } finally { ghost.end(); b?.close(); srv.close(); }
  }, 30000);

  it('quadro que chega grudado no pedido de upgrade não se perde', async () => {
    const srv = new NetServer({ hz: 60, dist: null, log: () => {} });
    const port = await srv.listen(0);
    const s = await deadSocket(port, { t: 'hello', v: NET_VERSION, name: 'Apressado', b: 'dev' });
    try { await until(() => s.got.some((x) => x.t === 'welcome'), 3000, 'welcome'); } finally { s.end(); srv.close(); }
  }, 30000);

  it('cliente: servidor mudo no saguão conta como queda (antes ficava esperando para sempre)', async () => {
    class Mute implements Transport {
      onopen: (() => void) | null = null; onmessage: ((ev: { data: unknown }) => void) | null = null;
      onclose: (() => void) | null = null; onerror: (() => void) | null = null;
      sent: string[] = [];
      send(d: string) { this.sent.push(d); }
      close() {}
    }
    const s = new Mute(), c = new NetClient(s, 'A');
    let closed = 0;
    c.onClose = () => { closed++; };
    s.onopen!();
    expect(s.sent.some((d) => JSON.parse(d).t === 'ping')).toBe(true);
    // aba escondida: o timer atrasou um minuto, mas o servidor respondeu ao último ping; não é queda
    c.lastRecv = performance.now() - 60000;
    s.onmessage!({ data: JSON.stringify({ t: 'pong', c: performance.now() - 60000 }) });
    c.ping();
    expect(c.dropped).toBe(false);
    // o ping ficou sem resposta nenhuma por mais de LOBBY_SILENT: caiu
    (c as unknown as { unanswered: number }).unanswered = performance.now() - LOBBY_SILENT - 100;
    c.ping();
    expect(c.dropped).toBe(true);
    expect(closed).toBe(1);
  });

  it('único humano cai no meio do duelo contra o bot: a sala espera ele voltar (antes fechava e a volta dava "Não achei")', async () => {
    const srv = new NetServer({ hz: 120, dist: null, log: () => {}, graceMs: 1500 });
    const port = await srv.listen(0);
    const url = `ws://127.0.0.1:${port}/ws`;
    let a = new Player(url, 'Ana');
    const pump = setInterval(() => a.pump(), 2);
    try {
      a.c.create({ mode: 'duel', difficulty: 'escudeiro', teamSize: 2, count: 2, horses: false }, 'fullplate');
      await until(() => !!a.c.lobby);
      const code = a.c.lobby!.code, tok = a.c.token;
      a.c.send({ t: 'start' });
      await until(() => !!a.m && a.c.stepped > 60, 15000, 'jogar');
      // cai (rede): a sala fica, sem ninguém, rodando com o bot
      (a.c.ws as unknown as { close(): void }).close();
      await until(() => srv.rooms.get(code)?.empty === true, 3000, 'vazia');
      await new Promise((r) => setTimeout(r, 300));
      expect(srv.rooms.has(code)).toBe(true);
      a.m?.dispose();
      a = new Player(url, 'Ana');
      a.c.join(code, 'fullplate', tok);
      await until(() => !!a.m && !a.c.catching && a.c.stepped > 0, 20000, 'voltar');
      expect(a.c.startCfg!.me).toBe(0);
      // agora sai de vez (Sair da sala): fecha na hora
      a.c.send({ t: 'leave' });
      await until(() => !srv.rooms.has(code), 3000, 'fechar ao sair');

      // caiu e ninguém voltou: fecha depois da espera
      const b = new Player(url, 'Bia');
      const pb = setInterval(() => b.pump(), 2);
      b.c.create({ mode: 'duel', difficulty: 'escudeiro', teamSize: 2, count: 2, horses: false }, 'mail');
      await until(() => !!b.c.lobby);
      const code2 = b.c.lobby!.code;
      b.c.send({ t: 'start' });
      await until(() => !!b.m && b.c.stepped > 10, 15000, 'jogar 2');
      clearInterval(pb);
      (b.c.ws as unknown as { close(): void }).close();
      await until(() => srv.rooms.get(code2)?.empty === true, 3000, 'vazia 2');
      await until(() => !srv.rooms.has(code2), 5000, 'fechar depois da espera');
      b.m?.dispose();
    } finally { clearInterval(pump); a.close(); srv.close(); }
  }, 60000);

  it('anfitrião sai no meio da partida: o outro segue, vira anfitrião e pede a revanche', async () => {
    const room = new Room('HOST', { mode: 'duel', difficulty: 'escudeiro', teamSize: 2, count: 2 }, 3);
    const a = peer('Ana'), b = peer('Bia');
    room.join(a, 'duelist'); room.join(b, 'mail');
    await room.start();
    room.onMessage(a, { t: 'ready' }); room.onMessage(b, { t: 'ready' });
    for (let s = 0; s < 30; s++) room.tick();
    room.leave(a, true);
    expect(b.got.some((x) => x.t === 'left' && x.name === 'Ana')).toBe(true);
    expect(lastLobby(b).players[1].host).toBe(true);
    expect(room.awaitingReturn).toBe(false); // saiu por vontade própria
    const n = b.got.filter((x) => x.t === 'f').length;
    for (let s = 0; s < 30; s++) room.tick();
    expect(b.got.filter((x) => x.t === 'f').length).toBeGreaterThan(n);
    room.match!.result = { winner: 1, loser: 0, cause: 'x', region: 'x', at: 1 };
    room.onMessage(b, { t: 'again' });
    await until(() => b.got.filter((x) => x.t === 'start').length === 2);
    const st = b.got.filter((x) => x.t === 'start').at(-1) as Extract<ServerMsg, { t: 'start' }>;
    expect(st.cfg.seats!.map((x) => x.name)).toEqual(['Bia']);
    room.dispose();
  }, 30000);
});
