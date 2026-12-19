// WebSocket mínimo do lado do servidor (RFC 6455) sobre node:http: handshake, quadros de texto, ping/close.
// Sem dependência nova: o jogo só troca JSON curto, sem extensões nem fragmentação.
import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export class WsConn {
  private buf: Buffer = Buffer.alloc(0);
  private closed = false;
  /** hora (performance.now) do último byte recebido: mensagem, pong ou qualquer quadro */
  lastRx = performance.now();
  onMessage: (text: string) => void = () => {};
  onClose: () => void = () => {};
  readonly sock: Duplex;
  constructor(sock: Duplex, head?: Buffer) {
    this.sock = sock;
    if (head?.length) this.buf = Buffer.from(head);
    sock.on('data', (d: Buffer) => { this.lastRx = performance.now(); this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d; this.parse(); });
    sock.on('close', () => this.finish());
    sock.on('error', () => this.finish());
  }

  get open() { return !this.closed; }

  send(text: string) {
    if (this.closed) return;
    const payload = Buffer.from(text, 'utf8');
    this.sock.write(Buffer.concat([header(0x1, payload.length), payload]));
  }

  /** Ping do protocolo: o navegador responde sozinho (sem depender do JavaScript da página, que numa aba escondida pode
   *  rodar uma vez por minuto); a resposta atualiza `lastRx`. */
  ping() {
    if (this.closed) return;
    try { this.sock.write(header(0x9, 0)); } catch { /* caiu */ }
  }

  close() {
    if (this.closed) return;
    try { this.sock.write(header(0x8, 0)); } catch { /* já caiu */ }
    this.sock.end();
    this.finish();
  }

  private finish() {
    if (this.closed) return;
    this.closed = true;
    this.onClose();
  }

  /** Lê o que já está no buffer (quadros que chegaram junto com o upgrade). */
  drain() { this.parse(); }

  private parse() {
    while (this.buf.length >= 2) {
      const b0 = this.buf[0], b1 = this.buf[1];
      const op = b0 & 0x0f, masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f, off = 2;
      if (len === 126) { if (this.buf.length < 4) return; len = this.buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (this.buf.length < 10) return; len = Number(this.buf.readBigUInt64BE(2)); off = 10; }
      if (len > 1 << 20) { this.close(); return; } // ninguém manda 1 MB de entrada
      const need = off + (masked ? 4 : 0) + len;
      if (this.buf.length < need) return;
      const data = Buffer.from(this.buf.subarray(off + (masked ? 4 : 0), need));
      if (masked) { const m = this.buf.subarray(off, off + 4); for (let i = 0; i < data.length; i++) data[i] ^= m[i & 3]; }
      this.buf = this.buf.subarray(need);
      if (op === 0x1 || op === 0x2) this.onMessage(data.toString('utf8'));
      else if (op === 0x8) { this.close(); return; }
      else if (op === 0x9 && !this.closed) this.sock.write(Buffer.concat([header(0xa, data.length), data])); // ping → pong
    }
  }
}

function header(op: number, len: number): Buffer {
  if (len < 126) return Buffer.from([0x80 | op, len]);
  if (len < 65536) { const b = Buffer.alloc(4); b[0] = 0x80 | op; b[1] = 126; b.writeUInt16BE(len, 2); return b; }
  const b = Buffer.alloc(10); b[0] = 0x80 | op; b[1] = 127; b.writeBigUInt64BE(BigInt(len), 2); return b;
}

/** Aceita o upgrade para WebSocket (true) ou recusa (false). */
/** head: o que já veio grudado no pedido de upgrade (um cliente que manda o primeiro quadro sem esperar o 101; antes se perdia). */
export function acceptUpgrade(req: IncomingMessage, sock: Duplex, head?: Buffer): WsConn | null {
  const key = req.headers['sec-websocket-key'];
  if (typeof key !== 'string' || (req.headers.upgrade ?? '').toLowerCase() !== 'websocket') {
    sock.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    return null;
  }
  const accept = createHash('sha1').update(key + GUID).digest('base64');
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  (sock as { setNoDelay?: (v: boolean) => void }).setNoDelay?.(true);
  const ws = new WsConn(sock, head);
  if (head?.length) queueMicrotask(() => ws.drain());
  return ws;
}
