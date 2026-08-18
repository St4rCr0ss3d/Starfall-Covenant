import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import { WebSocket } from '../server/ws.js';

const results = [];
const ok = (name, condition) => {
  results.push(!!condition);
  console.log(`  ${condition ? '✓' : '✗'} ${name}`);
};

class FakeSocket extends EventEmitter {
  constructor() {
    super();
    this.destroyed = false;
    this.writableLength = 0;
    this.writes = [];
  }
  setNoDelay() {}
  write(data) { this.writes.push(Buffer.from(data)); return true; }
  end() { this.destroy(); }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit('close');
  }
}

function frame(opcode, payload, { fin = true, masked = true } = {}) {
  payload = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const ext = payload.length < 126 ? 0 : payload.length < 65536 ? 2 : 8;
  const header = Buffer.alloc(2 + ext + (masked ? 4 : 0));
  header[0] = (fin ? 0x80 : 0) | opcode;
  header[1] = (masked ? 0x80 : 0) | (ext === 0 ? payload.length : ext === 2 ? 126 : 127);
  let off = 2;
  if (ext === 2) { header.writeUInt16BE(payload.length, off); off += 2; }
  if (ext === 8) { header.writeUInt32BE(0, off); header.writeUInt32BE(payload.length, off + 4); off += 8; }
  if (!masked) return Buffer.concat([header, payload]);
  const key = crypto.randomBytes(4);
  key.copy(header, off);
  const body = Buffer.allocUnsafe(payload.length);
  for (let i = 0; i < payload.length; i++) body[i] = payload[i] ^ key[i & 3];
  return Buffer.concat([header, body]);
}

console.log('\nSTARFALL COVENANT — websocket checks\n');

{
  const socket = new FakeSocket();
  const ws = new WebSocket(socket);
  ws._onData(frame(1, 'unmasked', { masked: false }));
  ok('browser frames must be masked', ws.readyState === 2);
}

{
  const socket = new FakeSocket();
  const ws = new WebSocket(socket);
  let message = '';
  ws.on('message', value => { message = value; });
  ws._onData(frame(1, 'masked'));
  ok('a valid masked text frame is delivered', message === 'masked' && ws.readyState === 1);
}

{
  const socket = new FakeSocket();
  const ws = new WebSocket(socket);
  ws._onData(frame(1, Buffer.alloc(3 * 1024 * 1024), { fin: false }));
  ws._onData(frame(0, Buffer.alloc(2 * 1024 * 1024), { fin: true }));
  ok('fragmented messages have an aggregate payload limit', ws.readyState === 2);
}

{
  const socket = new FakeSocket();
  const ws = new WebSocket(socket);
  ws._onData(frame(9, 'ping', { fin: false }));
  ok('control frames cannot be fragmented', ws.readyState === 2);
}

{
  const socket = new FakeSocket();
  socket.writableLength = 2 * 1024 * 1024;
  const ws = new WebSocket(socket);
  ws.send('snapshot');
  ok('a slow peer is disconnected before snapshots queue without bound', socket.destroyed);
}

const failed = results.filter(x => !x).length;
console.log(`\n${results.length - failed}/${results.length} checks passed\n`);
process.exitCode = failed ? 1 : 0;
