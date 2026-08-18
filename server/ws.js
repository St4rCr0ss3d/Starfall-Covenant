// ---------------------------------------------------------------------------
// Minimal RFC-6455 WebSocket implementation (server + client).
// Vendored so the game runs on a bare Node install with zero npm packages.
// Supports text/binary frames, fragmentation, ping/pong and close handshake.
// ---------------------------------------------------------------------------
import crypto from 'node:crypto';
import net from 'node:net';
import { EventEmitter } from 'node:events';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD = 4 * 1024 * 1024;
const MAX_BUFFERED = 1024 * 1024;
const UTF8 = new TextDecoder('utf-8', { fatal: true });

const OP = { CONT: 0x0, TEXT: 0x1, BIN: 0x2, CLOSE: 0x8, PING: 0x9, PONG: 0xa };

function accept(key) {
  return crypto.createHash('sha1').update(key + GUID).digest('base64');
}

function encodeFrame(opcode, payload, mask) {
  const len = payload.length;
  let header;
  let offset;
  if (len < 126) { header = Buffer.alloc(2 + (mask ? 4 : 0)); header[1] = len; offset = 2; }
  else if (len < 65536) {
    header = Buffer.alloc(4 + (mask ? 4 : 0)); header[1] = 126;
    header.writeUInt16BE(len, 2); offset = 4;
  } else {
    header = Buffer.alloc(10 + (mask ? 4 : 0)); header[1] = 127;
    header.writeUInt32BE(0, 2); header.writeUInt32BE(len, 6); offset = 10;
  }
  header[0] = 0x80 | opcode;
  if (mask) {
    header[1] |= 0x80;
    const mk = crypto.randomBytes(4);
    mk.copy(header, offset);
    const body = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i++) body[i] = payload[i] ^ mk[i & 3];
    return Buffer.concat([header, body]);
  }
  return Buffer.concat([header, payload]);
}

export class WebSocket extends EventEmitter {
  constructor(socket, { isClient = false } = {}) {
    super();
    this.socket = socket;
    this.isClient = isClient;
    this.readyState = 1; // OPEN
    this._buf = Buffer.alloc(0);
    this._fragOp = null;
    this._frag = [];
    this._fragBytes = 0;
    this.isAlive = true;

    socket.on('data', d => this._onData(d));
    socket.on('close', () => this._down());
    socket.on('error', e => { this.emit('error', e); this._down(); });
    socket.setNoDelay?.(true);
  }

  _down() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close');
  }

  _onData(chunk) {
    this._buf = this._buf.length ? Buffer.concat([this._buf, chunk]) : chunk;
    if (this._buf.length > MAX_PAYLOAD + 14) { this.close(1009); return; }
    for (;;) {
      const b = this._buf;
      if (b.length < 2) return;
      if ((b[0] & 0x70) !== 0) { this.close(1002); return; }
      const fin = (b[0] & 0x80) !== 0;
      const opcode = b[0] & 0x0f;
      const masked = (b[1] & 0x80) !== 0;
      const control = opcode >= 0x8;
      const lenCode = b[1] & 0x7f;
      if (![OP.CONT, OP.TEXT, OP.BIN, OP.CLOSE, OP.PING, OP.PONG].includes(opcode) ||
          (control && (!fin || lenCode > 125))) { this.close(1002); return; }
      if ((!this.isClient && !masked) || (this.isClient && masked)) { this.close(1002); return; }
      let len = b[1] & 0x7f;
      let off = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
      else if (len === 127) {
        if (b.length < 10) return;
        const hi = b.readUInt32BE(2), lo = b.readUInt32BE(6);
        if (hi !== 0) { this.close(1009); return; }
        len = hi * 4294967296 + lo; off = 10;
      }
      if (control && len > 125) { this.close(1002); return; }
      if (len > MAX_PAYLOAD) { this.close(1009); return; }
      let mk = null;
      if (masked) { if (b.length < off + 4) return; mk = b.subarray(off, off + 4); off += 4; }
      if (b.length < off + len) return;

      let payload = Buffer.from(b.subarray(off, off + len));
      if (mk) for (let i = 0; i < len; i++) payload[i] ^= mk[i & 3];
      this._buf = b.subarray(off + len);

      if (opcode === OP.PING) { this._frame(OP.PONG, payload); continue; }
      if (opcode === OP.PONG) { this.isAlive = true; this.emit('pong', payload); continue; }
      if (opcode === OP.CLOSE) {
        if (this.readyState === 1) { this.readyState = 2; this._frame(OP.CLOSE, payload.subarray(0, 2)); }
        this.socket.end();
        continue;
      }
      if (opcode === OP.CONT) {
        if (this._fragOp == null) { this.close(1002); return; }
        this._fragBytes += payload.length;
        if (this._fragBytes > MAX_PAYLOAD) { this.close(1009); return; }
        this._frag.push(payload);
        if (fin) {
          const full = Buffer.concat(this._frag, this._fragBytes);
          this._frag = []; this._fragBytes = 0;
          this._deliver(this._fragOp, full); this._fragOp = null;
        }
        continue;
      }
      if (this._fragOp != null) { this.close(1002); return; }
      if (!fin) { this._fragOp = opcode; this._frag = [payload]; this._fragBytes = payload.length; continue; }
      this._deliver(opcode, payload);
    }
  }

  _deliver(opcode, payload) {
    if (opcode === OP.TEXT) {
      try { this.emit('message', UTF8.decode(payload)); }
      catch { this.close(1007); }
      return;
    }
    this.emit('message', payload);
  }

  _frame(opcode, payload) {
    if (this.socket.destroyed) return false;
    if (this.socket.writableLength > MAX_BUFFERED) { this.terminate(); return false; }
    try { return this.socket.write(encodeFrame(opcode, payload, this.isClient)); }
    catch { this.terminate(); return false; }
  }

  send(data) {
    if (this.readyState !== 1) return;
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
    this._frame(Buffer.isBuffer(data) ? OP.BIN : OP.TEXT, buf);
  }

  ping() { this._frame(OP.PING, Buffer.alloc(0)); }

  close(code = 1000) {
    if (this.readyState !== 1) return;
    this.readyState = 2;
    const p = Buffer.alloc(2); p.writeUInt16BE(code, 0);
    this._frame(OP.CLOSE, p);
    setTimeout(() => this.socket.destroy(), 200);
  }

  terminate() {
    this.socket.destroy();
    this._down();
  }
}

// --- server ----------------------------------------------------------------
export class WebSocketServer extends EventEmitter {
  constructor({ server, verifyClient = null }) {
    super();
    this.clients = new Set();
    server.on('upgrade', (req, socket, head) => {
      const key = req.headers['sec-websocket-key'];
      let validKey = false;
      try { validKey = Buffer.from(String(key || ''), 'base64').length === 16; } catch {}
      if (req.headers.upgrade?.toLowerCase() !== 'websocket' ||
          req.headers['sec-websocket-version'] !== '13' || !validKey ||
          (verifyClient && !verifyClient(req))) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy(); return;
      }
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept(key)}\r\n\r\n`
      );
      const ws = new WebSocket(socket);
      this.clients.add(ws);
      ws.on('close', () => this.clients.delete(ws));
      if (head?.length) ws._onData(head);
      this.emit('connection', ws, req);
    });

    // keepalive so idle proxies don't drop players mid-run
    this._hb = setInterval(() => {
      for (const c of this.clients) {
        if (!c.isAlive) { c.terminate(); continue; }
        c.isAlive = false;
        c.ping();
      }
    }, 25000);
    this._hb.unref?.();
  }

  close() {
    clearInterval(this._hb);
    for (const client of this.clients) client.close(1001);
  }
}

// --- client (used by the test harness) -------------------------------------
export function connectWS(url, { headers = {} } = {}) {
  const u = new URL(url);
  const ws = new EventEmitter();
  ws.readyState = 0;
  const key = crypto.randomBytes(16).toString('base64');
  const socket = net.connect(Number(u.port) || 80, u.hostname, () => {
    socket.write(
      `GET ${u.pathname || '/'} HTTP/1.1\r\n` +
      `Host: ${u.host}\r\n` +
      'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
      `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n` +
      Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('') + '\r\n'
    );
  });

  let handshake = Buffer.alloc(0);
  const onHandshake = d => {
    handshake = Buffer.concat([handshake, d]);
    const idx = handshake.indexOf('\r\n\r\n');
    if (idx < 0) return;
    const head = handshake.subarray(0, idx).toString();
    if (!/101/.test(head) || !head.includes(accept(key))) {
      ws.emit('error', new Error('handshake failed')); socket.destroy(); return;
    }
    const rest = handshake.subarray(idx + 4);
    socket.removeListener('data', onHandshake);
    const inner = new WebSocket(socket, { isClient: true });
    ws.readyState = 1;
    ws.send = d => inner.send(d);
    ws.close = () => { inner.close(); ws.readyState = 3; };
    inner.on('message', m => ws.emit('message', m));
    inner.on('close', () => { ws.readyState = 3; ws.emit('close'); });
    inner.on('error', e => ws.emit('error', e));
    if (rest.length) inner._onData(rest);
    ws.emit('open');
  };
  socket.on('data', onHandshake);
  socket.on('error', e => ws.emit('error', e));
  ws.send = () => {};
  ws.close = () => socket.destroy();
  return ws;
}
