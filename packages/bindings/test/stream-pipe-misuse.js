// Streams in JavaScript and stream pipes, used wrongly or let go of midway: where Node stops the process this throws,
// or goes on; nothing is read, written or freed that should not be; and what is let go of is freed.
// Run with --expose-internals --expose-gc.
'use strict';
const { internalBinding } = require('internal/test/binding');
const assert = require('assert');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const { JSStream } = internalBinding('js_stream');
const { StreamPipe } = internalBinding('stream_pipe');
const { WriteWrap, ShutdownWrap, streamBaseState } = internalBinding('stream_wrap');
const { TCP, TCPConnectWrap, constants: TcpConstants } = internalBinding('tcp_wrap');
const { Pipe, constants: PipeConstants } = internalBinding('pipe_wrap');

const tick = () => new Promise((resolve) => setImmediate(resolve));
const collect = async () => { for (let i = 0; i < 4; i++) { global.gc(); await tick(); } };
const throws = (f, message) => assert.throws(f, message ? { message } : undefined);
let writes = [];
function stream(answers = {}) {
  const h = new JSStream();
  h.onreadstart = () => answers.readStart || 0;
  h.onreadstop = () => 0;
  // Over at once: a request that runs is held until it is finished.
  h.onshutdown = () => 1;
  h.onwrite = (req, bufs) => { if (answers.write) return answers.write; writes.push([h, req, bufs]); return 0; };
  h.onread = () => {};
  return h;
}
const flush = () => { for (const [h, req] of writes.splice(0)) h.finishWrite(req, 0); };

const server = new TCP(TcpConstants.SERVER);
let port;
function listen() {
  server.bind('127.0.0.1', 0);
  server.listen(64);
  const at = {};
  server.getsockname(at);
  port = at.port;
}
const connect = () => new Promise((resolve) => {
  const client = new TCP(TcpConstants.SOCKET);
  let peer;
  let done = 0;
  const both = () => { if (++done === 2) resolve({ client, peer }); };
  server.onconnection = (status, handle) => { peer = handle; both(); };
  const req = new TCPConnectWrap();
  req.oncomplete = both;
  client.connect(req, '127.0.0.1', port);
});
const close = (h) => new Promise((resolve) => h.close(resolve));

async function calls() {
  // The constructors, and what is no request, no stream, or no request of a stream in JavaScript.
  throws(() => JSStream());
  throws(() => StreamPipe(stream(), stream()));
  for (const bad of [[], [undefined, stream()], [stream(), undefined], [{}, stream()], [stream(), {}], [1, 2], [stream(), { _externalStream: 5 }]]) throws(() => new StreamPipe(...bad));
  const h = stream();
  for (const bad of [undefined, null, 1, 'x', {}, new WriteWrap(), new ShutdownWrap(), h]) {
    throws(() => h.finishWrite(bad, 0));
    throws(() => h.finishShutdown(bad, 0));
  }
  const r = new WriteWrap();
  h.writeBuffer(r, Buffer.from('a'));
  for (const bad of [undefined, null, 'x', 1.5, NaN, Infinity, 2 ** 31, {}, 1n]) throws(() => h.finishWrite(r, bad));
  throws(() => h.writeBuffer(r, Buffer.from('a')));
  h.finishWrite(r, 0);
  throws(() => h.finishWrite(r, 0));
  writes = [];
  // A socket's own request is not a stream's in JavaScript.
  const pipe = new Pipe(PipeConstants.SOCKET);
  const other = new ShutdownWrap();
  pipe.shutdown(other);
  throws(() => h.finishShutdown(other, 0));
  // The end of one stream's request, told on another: it is the request's stream that hears.
  const s = new WriteWrap();
  let heard;
  s.oncomplete = (status, handle) => { heard = handle; };
  h.writeBuffer(s, Buffer.from('a'));
  stream().finishWrite(s, 0);
  assert.strictEqual(heard, h);
  writes = [];
  for (const bad of [undefined, null, 1, 'x', {}, new ArrayBuffer(4)]) throws(() => h.readBuffer(bad));
  for (const bad of [undefined, 1, 'x', {}]) { throws(() => h.useUserBuffer(bad)); throws(() => h.writeBuffer(new WriteWrap(), bad)); throws(() => h.shutdown(bad)); }
  throws(() => h.writev(new WriteWrap(), 5, true));
  for (const key of Object.getOwnPropertyNames(StreamPipe.prototype)) {
    if (key !== 'constructor') for (const bad of [{}, h, pipe, r]) throws(() => StreamPipe.prototype[key].call(bad));
  }
  for (const key of ['close', 'ref', 'unref', 'hasRef', 'setBlocking', 'getsockname']) if (pipe[key]) throws(() => pipe[key].call(h));
  await close(pipe);
  // An object that takes no property, and one whose function is replaced as it runs.
  const f = Object.freeze(stream());
  const p = new StreamPipe(f, stream());
  p.start();
  p.unpipe();
  await tick();
}

async function buffers() {
  // The user's buffer: none any more, empty, the source's own memory, and one that onread takes away.
  const h = stream();
  const seen = [];
  h.onread = () => { seen.push(streamBaseState[0]); };
  const mine = new Uint8Array(new ArrayBuffer(8));
  h.useUserBuffer(mine);
  structuredClone(mine.buffer, { transfer: [mine.buffer] });
  h.readBuffer(Buffer.from('0123456789'));
  assert.strictEqual(seen.length, 1);
  assert(seen[0] < 0);
  h.onread = () => { seen.push(streamBaseState[0]); return new Uint8Array(0); };
  h.useUserBuffer(Buffer.alloc(4));
  h.readBuffer(Buffer.from('0123456789'));
  assert.deepStrictEqual([seen[1], seen[2] < 0, seen.length], [4, true, 3]);
  const both = Buffer.from('abcdefghij');
  h.onread = () => { seen.push(streamBaseState[0]); };
  h.useUserBuffer(both.subarray(2, 6));
  h.readBuffer(both);
  // The bytes to read go while they are read.
  const gone = new Uint8Array(new ArrayBuffer(100));
  h.useUserBuffer(Buffer.alloc(10));
  let times = 0;
  h.onread = () => { times++; if (times === 3) structuredClone(gone.buffer, { transfer: [gone.buffer] }); };
  h.readBuffer(gone);
  assert.strictEqual(times, 3);
  // onread that reads, ends and pipes the stream.
  const deep = stream();
  let depth = 0;
  deep.onread = () => { if (++depth < 50) deep.readBuffer(Buffer.from('x')); else deep.emitEOF.call(deep, deep.onread = () => {}); };
  deep.readBuffer(Buffer.from('x'));
  assert.strictEqual(depth, 50);
}

async function pipes() {
  // Started again when it has ended; unpiped, or either stream let go, in each of its functions.
  const a = stream();
  const b = stream();
  const p = new StreamPipe(a, b);
  p.start();
  p.start();
  p.unpipe();
  p.unpipe();
  throws(() => p.start());
  await tick();
  throws(() => p.start());
  // The sink refuses, now and on the way, and the functions unpipe.
  for (const answers of [{ write: -32 }, { write: 5 }]) {
    const s = stream();
    const q = new StreamPipe(s, stream(answers));
    let ended = 0;
    q.onunpipe = () => { ended++; };
    q.start();
    s.readBuffer(Buffer.from('x'));
    assert.strictEqual(q.isClosed(), true);
    s.readBuffer(Buffer.from('x'));
    await tick();
    assert.strictEqual(ended, 1);
  }
  for (const where of ['onreadstart', 'onshutdown', 'onwrite', 'onread', 'oncomplete']) {
    const s = stream();
    const t = stream();
    const q = new StreamPipe(s, t);
    const end = (then) => (...args) => { q.unpipe(); if (args[0] instanceof WriteWrap) writes.push([t, args[0]]); return 0; };
    if (where === 'oncomplete') q.oncomplete = () => q.unpipe();
    else (/^on(shutdown|write)$/.test(where) ? t : s)[where] = end();
    q.start();
    try { s.readBuffer(Buffer.from('x')); } catch {}
    flush();
    s.emitEOF();
    q.unpipe();
    flush();
    await tick();
    assert.strictEqual(q.isClosed(), true, where);
    assert.strictEqual(q.pendingWrites(), 0, where);
  }
  // A chain, and a circle, of pipes.
  const chain = [stream(), stream(), stream(), stream()];
  const links = [0, 1, 2].map((i) => new StreamPipe(chain[i], chain[i + 1]));
  for (const each of links) each.start();
  for (let i = 0; i < 100; i++) { chain[i % 3].readBuffer(Buffer.from('data')); flush(); }
  const loop = new StreamPipe(chain[0], chain[0]);
  loop.start();
  chain[0].readBuffer(Buffer.from('data'));
  flush();
  chain[0].emitEOF();
  flush();
  for (const each of [...links, loop]) each.unpipe();
  flush();
  await tick();
  // Closing the source, or the sink, or both, of a pipe that runs, with something on its way.
  for (const sides of [['source'], ['sink'], ['source', 'sink'], ['sink', 'source']]) {
    const x = await connect();
    const y = await connect();
    const q = new StreamPipe(x.peer, y.client);
    let ended = 0;
    let told;
    q.onunpipe = () => { ended++; };
    x.peer.onread = () => { told = streamBaseState[0]; };
    q.start();
    const data = Buffer.alloc(1 << 20, 'z');
    for (let i = 0; i < 4; i++) x.client.writeBuffer(new WriteWrap(), data);
    await tick();
    await tick();
    for (const side of sides) await close(side === 'source' ? x.peer : y.client);
    await tick();
    assert.strictEqual(ended, 1, sides.join());
    if (sides[0] === 'source') assert(told < 0);
    assert.deepStrictEqual([q.isClosed(), q.source, q.sink], [true, null, null]);
    await Promise.all([x.client, x.peer, y.client, y.peer].map((h) => new Promise((resolve) => { h.close(); setImmediate(resolve); })));
  }
}

async function letGo() {
  // Pipes and streams that nothing holds go: started or not, writing or not; a pipe's request ends after them.
  const weak = [];
  const pending = [];
  (() => {
    for (let i = 0; i < 300; i++) {
      const a = stream();
      const b = stream();
      const p = new StreamPipe(a, b);
      if (i % 3) p.start();
      if (i % 3 === 2) a.readBuffer(Buffer.from('x'));
      weak.push(new WeakRef(p), new WeakRef(a), new WeakRef(b));
    }
    for (const [, req] of writes.splice(0)) pending.push(req);
  })();
  await collect();
  const left = weak.filter((each) => each.deref()).length;
  const h = stream();
  for (const req of pending) try { h.finishWrite(req, 0); } catch {}
  await collect();
  const after = weak.filter((each) => each.deref()).length;
  // Only those whose write was under way had a reason to stay, and it is over.
  assert(left <= 303, `${left} stayed`);
  assert(after <= 6, `${after} stayed at the end`);
  // A TLS client goes with its connection, whose handle keeps the TLS wrap in its last close callback.
  const plain = require('net').createServer((socket) => socket.on('error', () => {}).resume());
  await new Promise((resolve) => plain.listen(0, '127.0.0.1', resolve));
  const clients = [];
  for (let i = 0; i < 20; i++) {
    await new Promise((resolve) => {
      const client = require('tls').connect({ host: '127.0.0.1', port: plain.address().port });
      clients.push(new WeakRef(client), new WeakRef(client._handle));
      client.on('error', () => {});
      client.on('connect', () => client.destroy());
      client.on('close', resolve);
    });
  }
  await collect();
  const kept = clients.filter((each) => each.deref()).length;
  assert(kept <= 4, `${kept} of 20 TLS clients and their handles stayed`);
  plain.close();
}

async function memory() {
  const round = async (n) => {
    for (let i = 0; i < n; i++) {
      const a = stream();
      const b = stream();
      const p = new StreamPipe(a, b);
      p.start();
      a.readBuffer(Buffer.alloc(3000));
      flush();
      a.emitEOF();
      const u = Buffer.alloc(64);
      a.useUserBuffer(u);
      a.readBuffer(Buffer.alloc(100));
      if (i % 500 === 0) await tick();
    }
    await collect();
  };
  await round(6000);
  // The allocator takes up to 28 MiB more in one round and then none for many; a leak takes its share in every round.
  const grown = [];
  do {
    const before = process.memoryUsage().rss;
    await round(18000);
    grown.push((process.memoryUsage().rss - before) >> 10);
  } while (grown.at(-1) >= 8 << 10 && grown.length < 8);
  assert(grown.at(-1) < 8 << 10, `${grown.join(', ')} KiB more for 18000 pipes each`);
}

async function workers() {
  // A worker that ends, or is ended, while its pipes run.
  for (let i = 0; i < 12; i++) {
    const worker = new Worker(__filename, { workerData: i });
    await new Promise((resolve, reject) => {
      worker.on('error', reject);
      worker.on('message', () => { if (i % 2) worker.terminate(); });
      worker.on('exit', resolve);
    });
  }
}

async function inWorker() {
  listen();
  const x = await connect();
  const y = await connect();
  const p = new StreamPipe(x.peer, y.client);
  p.start();
  y.peer.onread = () => {};
  y.peer.readStart();
  const data = Buffer.alloc(1 << 16);
  const again = () => { const r = new WriteWrap(); r.oncomplete = again; if (x.client.writeBuffer(r, data) === 0 && !streamBaseState[3]) setImmediate(again); };
  again();
  globalThis.kept = [];
  for (let i = 0; i < 20; i++) {
    const a = stream();
    const q = new StreamPipe(a, stream());
    if (i % 2) { q.start(); a.readBuffer(Buffer.from('x')); }
    if (i % 5 === 1) q.unpipe();
    globalThis.kept.push(q);
  }
  // HTTP/2 over a stream in JavaScript, with a file on its way: at the end each may be freed before the other.
  const http2 = require('http2');
  const { duplexPair } = require('stream');
  const [ours, theirs] = duplexPair();
  const h2 = http2.createServer();
  h2.on('stream', (each) => { each.on('error', () => {}); each.respondWithFile(process.execPath); });
  h2.emit('connection', ours);
  const session = http2.connect('http://localhost', { createConnection: () => theirs });
  session.on('error', () => {});
  const got = session.request();
  got.on('error', () => {});
  await new Promise((resolve) => got.once('data', resolve));
  setTimeout(() => {
    parentPort.postMessage('running');
    if (workerData % 4 === 0) process.exit(0);
    if (workerData % 4 === 2) { session.destroy(); for (const h of [x.client, x.peer, y.client, y.peer, server]) h.close(); r = null; }
  }, 5);
  let r;
}

async function main() {
  listen();
  for (const part of [calls, buffers, pipes, letGo, memory, workers]) {
    if (process.env.PARTS && !process.env.PARTS.split(',').includes(part.name)) continue;
    await part();
  }
  await close(server);
  console.log('stream pipe misuse: ok');
}

// What fails leaves its handles open, so the process is ended rather than left to end.
(isMainThread ? main() : inWorker()).catch((e) => { console.error(e); process.exit(1); });
