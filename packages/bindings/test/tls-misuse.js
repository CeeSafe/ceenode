// TLSWrap misused: the calls where Node stops the process (arguments of the wrong kinds, counts or values, a connection
// without a handshake or destroyed), which throw or answer here; a connection destroyed, its socket closed, or the
// collector run in each callback; writes within writes; bytes that change or go while they are written; streams under it
// that lie; TLSWraps dropped with a handshake or a write waiting; workers stopped in a handshake; and memory over many
// connections.
// Run with --expose-internals --expose-gc, in Node's test folder or with TLS_KEYS as that of its fixtures/keys.
// Prints "tls_wrap misuse: ok".
'use strict';
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const tls = require('tls');
const { Worker, isMainThread, workerData } = require('worker_threads');
const { internalBinding } = require('internal/test/binding');
const binding = internalBinding('tls_wrap');
const { TLSWrap } = binding;
const { WriteWrap, ShutdownWrap, streamBaseState } = internalBinding('stream_wrap');
const { TCP, TCPConnectWrap, constants: { SOCKET, SERVER } } = internalBinding('tcp_wrap');
const { JSStream } = internalBinding('js_stream');
const { onpskexchange } = internalBinding('symbols');
const keys = process.env.TLS_KEYS || '/work/node-src-24.13.1/test/fixtures/keys';
const pem = (name) => fs.readFileSync(path.join(keys, `${name}.pem`));
const agent1 = { key: pem('agent1-key'), cert: pem('agent1-cert') };
const contextOf = (o = {}) => tls.createSecureContext(o).context;
const tick = (n = 1) => new Promise((resolve) => { const f = () => (n-- > 0 ? setImmediate(f) : resolve()); f(); });
const badType = { name: 'TypeError' };
const any = [undefined, null, 1, -1, 2 ** 40, NaN, '', 'x', true, Symbol('s'), 1n, {}, [], () => {}, Buffer.alloc(3), new Proxy({}, {}), Object.create(null)];
const EVENTS = ['onhandshakestart', 'onhandshakedone', 'onclienthello', 'onkeylog', 'onnewsession', 'oncertcb', 'onocspresponse', 'onerror', 'onread', 'ALPNCallback'];
const list = (...names) => Buffer.concat(names.map((n) => Buffer.concat([Buffer.from([n.length]), Buffer.from(n)])));

function jsUnder(name) {
  const js = new JSStream();
  js.queue = [];
  js.closing = false;
  js.isClosing = () => js.closing;
  js.onreadstart = js.onreadstop = () => 0;
  js.onread = () => {};
  js.onwrite = (req, bufs) => { js.queue.push(...bufs.map((b) => Buffer.from(b))); setImmediate(() => js.finishWrite(req, 0)); return 0; };
  js.onshutdown = (req) => { setImmediate(() => js.finishShutdown(req, 0)); return 0; };
  js.name = name;
  return js;
}
function dress(handle, server) {
  handle.onhandshakestart = handle.onhandshakedone = handle.onkeylog = handle.onocspresponse = handle.onerror = handle.onread = () => {};
  handle.onnewsession = () => handle.newSessionDone();
  handle.oncertcb = () => handle.certCbDone();
  handle.onclienthello = () => handle.endParser();
  handle.ALPNCallback = () => 0;
  handle.enableKeylogCallback();
  handle.enableSessionCallbacks();
  if (server) { handle.enableCertCb(); handle.enableALPNCb(); } else { handle.requestOCSP(); handle.setServername('a.example'); handle.setALPNProtocols(list('x')); }
  return handle;
}
function pair(options = {}) {
  const make = (server) => { const js = jsUnder(server ? 'server' : 'client'); const h = dress(binding.wrap(js, contextOf({ ...(server ? agent1 : {}), ...options }), server, false), server); h.js = js; return h; };
  const server = make(true), client = make(false);
  const run = async (rounds = 6) => {
    for (let i = 0; i < rounds; i++) {
      for (const [from, to] of [[client, server], [server, client]]) for (const chunk of from.js.queue.splice(0)) to.js.readBuffer(chunk);
      await tick();
    }
  };
  return { server, client, run, end() { client.destroySSL(); server.destroySSL(); } };
}
const tcpPair = () => new Promise((resolve) => {
  const listening = new TCP(SERVER);
  listening.bind('127.0.0.1', 0);
  listening.listen(8);
  const name = {};
  listening.getsockname(name);
  const ends = {};
  const both = () => { if (ends.server && ends.client) { listening.close(); resolve(ends); } };
  listening.onconnection = (status, handle) => { ends.server = handle; both(); };
  const client = new TCP(SOCKET);
  const req = new TCPConnectWrap();
  req.oncomplete = () => { ends.client = client; both(); };
  client.connect(req, '127.0.0.1', name.port);
});

function argumentsOfTheWrongKind() {
  assert.throws(() => TLSWrap(), badType);
  const good = contextOf();
  for (const v of any) {
    assert.throws(() => binding.wrap(v, good, false, false), badType);
    assert.throws(() => binding.wrap(jsUnder(), v, false, false), badType);
    if (typeof v !== 'boolean') {
      assert.throws(() => binding.wrap(jsUnder(), good, v, false), badType);
      assert.throws(() => binding.wrap(jsUnder(), good, false, v), badType);
    }
  }
  assert.throws(() => binding.wrap(), badType);
  // A SecureContext's heir, one that was never begun, and one that is closed.
  const { SecureContext } = internalBinding('crypto');
  assert.throws(() => binding.wrap(jsUnder(), Object.create(good), false, false), badType);
  assert.throws(() => binding.wrap(jsUnder(), new SecureContext(), false, false));
  const closed = contextOf();
  closed.close();
  assert.throws(() => binding.wrap(jsUnder(), closed, false, false));
  // Streams that are none: a TLSWrap over nothing, one that is destroyed, and a socket that is not open.
  assert.throws(() => binding.wrap(new TLSWrap(), good, false, false));
  const gone = binding.wrap(jsUnder(), good, false, false);
  gone.destroySSL();
  assert.throws(() => binding.wrap(gone, good, false, false));
  const socket = new TCP(SOCKET);
  socket.close();
  binding.wrap(socket, good, false, false).destroySSL();

  const { server, client, end } = pair();
  const methods = Object.keys(TLSWrap.prototype).filter((k) => { const d = Object.getOwnPropertyDescriptor(TLSWrap.prototype, k); return typeof d.value === 'function' && k !== 'close' && k !== 'destroySSL' && !['ref', 'unref', 'open', 'bind', 'listen', 'connect', 'bind6', 'connect6', 'getsockname', 'getpeername', 'setNoDelay', 'setKeepAlive', 'setSimultaneousAccepts', 'setBlocking', 'setPendingInstances'].includes(k); });
  const trace = { value: () => {} };
  for (const over of [new TLSWrap(), server, client]) {
    Object.defineProperty(over, 'enableTrace', trace);
    for (const name of methods) {
      for (const v of any) for (const a of [[], [v], [v, v], [v, v, v], [new WriteWrap(), v], [4, 'x', v], [4, v]]) { try { over[name](...a); } catch (e) { assert(e instanceof Error, `${name}: ${String(e)}`); } }
    }
  }
  for (const name of methods) for (const v of any) if (v !== undefined && v !== null) assert.throws(() => TLSWrap.prototype[name].call(v), badType, name);
  end();
  // Without a handshake there is no cipher.
  const fresh = pair();
  assert.strictEqual(fresh.client.verifyError().code, 'UNABLE_TO_GET_ISSUER_CERT');
  assert.throws(() => fresh.server.start(), { code: 'ERR_INVALID_STATE' });
  assert.throws(() => fresh.client.certCbDone(), { code: 'ERR_INVALID_STATE' });
  assert.throws(() => fresh.server.setServername('x'), { code: 'ERR_INVALID_STATE' });
  fresh.client.start();
  assert.throws(() => fresh.client.start(), { code: 'ERR_INVALID_STATE' });
  assert.throws(() => fresh.client.setServername('x'), { code: 'ERR_INVALID_STATE' });
  // One write at a time.
  fresh.client.writeBuffer(new WriteWrap(), Buffer.from('a'));
  assert.throws(() => fresh.client.writeBuffer(new WriteWrap(), Buffer.from('b')), { code: 'ERR_INVALID_STATE' });
  fresh.end();
  for (const h of [fresh.client, fresh.server]) {
    for (const name of ['getProtocol', 'getSession', 'getServername', 'isSessionReused', 'getTLSTicket', 'getSharedSigalgs', 'getEphemeralKeyInfo', 'getALPNNegotiatedProtocol', 'renegotiate', 'requestOCSP', 'enableSessionCallbacks', 'enableKeylogCallback', 'enableALPNCb', 'enablePskCallback'])
      assert.throws(() => h[name](), { code: 'ERR_INVALID_STATE' }, name);
    for (const name of ['getCipher', 'getFinished', 'getPeerFinished', 'getCertificate', 'getPeerCertificate', 'getX509Certificate', 'getPeerX509Certificate']) assert.strictEqual(h[name](), undefined, name);
    assert.strictEqual(h.writeQueueSize, 0);
    h.endParser(); h.newSessionDone(); h.writesIssuedByPrevListenerDone(); h.receive(Buffer.from('x')); h.destroySSL(); h.enableTrace();
  }
}

// What each callback does to the connection: over streams in JavaScript and over sockets.
const DEEDS = {
  destroy: (h) => h.destroySSL(),
  'destroy both': (h, other) => { h.destroySSL(); other.destroySSL(); },
  throw: () => { throw new Error('from a callback'); },
  'destroy and throw': (h) => { h.destroySSL(); throw new Error('from a callback'); },
  write: (h) => { h.writeBuffer(new WriteWrap(), Buffer.alloc(20000, 'w')); },
  shutdown: (h) => { h.shutdown(new ShutdownWrap()); },
  collect: () => { gc(); },
  receive: (h) => { h.receive(Buffer.from('garbage that TLS does not know')); },
  renegotiate: (h) => { h.renegotiate(); h.writeBuffer(new WriteWrap(), Buffer.from('r')); },
  'every getter': (h) => { for (const name of ['getCipher', 'verifyError', 'getEphemeralKeyInfo', 'getFinished', 'getPeerFinished', 'getCertificate', 'getPeerCertificate', 'getX509Certificate', 'getPeerX509Certificate', 'getProtocol', 'getSession', 'getTLSTicket', 'getSharedSigalgs']) h[name](true); },
  'close the socket': (h) => { if (h.js) { h.js.closing = true; h.js.emitEOF(); } else h.raw.close(); },
  'start and stop': (h) => { h.readStop(); h.readStart(); },
  'end it all': (h) => { h.certCbDone?.(); },
};
async function inEachCallback() {
  const quiet = () => {};
  process.on('uncaughtException', quiet);
  for (const options of [{ maxVersion: 'TLSv1.2' }, {}]) {
    for (const event of [...EVENTS, 'oncomplete', 'onwrite', 'ocspgetter']) for (const deed of Object.keys(DEEDS)) for (const side of ['server', 'client']) {
      const p = pair(options);
      const h = p[side], other = side === 'server' ? p.client : p.server;
      const act = () => { try { DEEDS[deed](h, other); } catch (e) { if (deed.includes('throw')) throw e; } };
      if (event === 'onwrite') { const write = h.js.onwrite; let once = true; h.js.onwrite = (...a) => { const r = write(...a); if (once) { once = false; act(); } return r; }; }
      else if (event === 'ocspgetter') Object.defineProperty(h, 'sni_context', { get() { act(); return undefined; } });
      else if (event !== 'oncomplete') { const before = h[event]; let times = 0; h[event] = (...a) => { if (times++ < 2) act(); return event === 'ALPNCallback' ? 0 : before(...a); }; }
      try { p.client.start(); } catch { /* it threw */ }
      for (let i = 0; i < 5; i++) try { await p.run(1); } catch { /* it threw */ }
      for (const w of [p.client, p.server]) { const req = new WriteWrap(); req.oncomplete = () => { if (event === 'oncomplete') act(); }; try { w.writeBuffer(req, Buffer.from('data')); } catch { /* destroyed */ } }
      for (let i = 0; i < 3; i++) try { await p.run(1); } catch { /* it threw */ }
      try { h.js.readBuffer(Buffer.from('not a record at all, for onerror')); } catch { /* it threw */ }
      p.end();
    }
    for (const event of EVENTS) for (const deed of Object.keys(DEEDS)) for (const side of ['server', 'client']) {
      const raw = await tcpPair();
      const made = {};
      for (const name of ['server', 'client']) { const h = made[name] = dress(binding.wrap(raw[name], contextOf({ ...(name === 'server' ? agent1 : {}), ...options }), name === 'server', false), name === 'server'); h.raw = raw[name]; h.readStart(); }
      const h = made[side], before = h[event];
      let times = 0;
      h[event] = (...a) => { if (times++ < 2) { try { DEEDS[deed](h, side === 'server' ? made.client : made.server); } catch (e) { if (deed.includes('throw')) throw e; } } return event === 'ALPNCallback' ? 0 : before(...a); };
      try { made.client.start(); } catch { /* it threw */ }
      await new Promise((resolve) => setTimeout(resolve, 4));
      for (const w of [made.client, made.server]) { try { w.writeBuffer(new WriteWrap(), Buffer.from('data')); } catch { /* destroyed */ } }
      await tick(3);
      raw.server.close(); raw.client.close();
      made.server.destroySSL(); made.client.destroySSL();
    }
  }
  process.removeListener('uncaughtException', quiet);
}

async function whatIsWritten() {
  const p = pair();
  p.client.start();
  await p.run();
  const got = [];
  p.server.onread = (buffer) => { if (streamBaseState[0] > 0) got.push(Buffer.from(buffer, streamBaseState[1], streamBaseState[0])); };
  // The bytes as the write is made, whatever becomes of them.
  const once = (handle, payload, during) => new Promise((resolve) => {
    const req = new WriteWrap();
    req.oncomplete = resolve;
    const write = p.client.js.onwrite;
    p.client.js.onwrite = (...a) => { during(); p.client.js.onwrite = write; return write(...a); };
    handle.writeBuffer(req, payload);
    p.run(4);
  });
  const some = Buffer.from(new ArrayBuffer(50000)).fill('a');
  await once(p.client, some, () => { some.fill('b'); structuredClone(some.buffer, { transfer: [some.buffer] }); });
  await p.run(4);
  assert.strictEqual(Buffer.concat(got).toString(), 'a'.repeat(50000));
  // A write in each write's end, and an empty one.
  got.length = 0;
  let left = 50;
  await new Promise((resolve) => {
    const next = () => { if (left-- === 0) return resolve(); const req = new WriteWrap(); req.oncomplete = next; p.client.writeBuffer(req, Buffer.alloc(left % 5 ? 1000 : 0, 'n')); };
    next();
    p.run(400);
  });
  await p.run(4);
  assert.strictEqual(Buffer.concat(got).length, 40 * 1000);
  // A buffer of the user's, small, and one that goes.
  const mine = new Uint8Array(7);
  let read = 0;
  p.server.useUserBuffer(mine);
  p.server.onread = () => { read += Math.max(streamBaseState[0], 0); if (read > 700 && mine.length) structuredClone(mine.buffer, { transfer: [mine.buffer] }); };
  p.client.writeBuffer(new WriteWrap(), Buffer.alloc(1400, 'u'));
  await p.run(4);
  assert(read >= 700);
  p.end();
  // Streams under it that lie: about writes that are over, twice, and never.
  const thrown = [];
  const note = (e) => thrown.push(e.message);
  process.on('uncaughtException', note);
  for (const lie of [(js, req) => { js.finishWrite(req, 0); return 0; }, (js, req) => { setImmediate(() => { js.finishWrite(req, 0); assert.throws(() => js.finishWrite(req, 0), badType); assert.throws(() => js.finishWrite(new WriteWrap(), 0), badType); }); return 0; }, () => 0, () => -32, () => { throw new Error('no'); }, () => 'x', () => undefined]) {
    const q = pair();
    q.client.js.onwrite = (req, bufs) => { q.client.js.queue.push(...bufs.map((b) => Buffer.from(b))); return lie(q.client.js, req); };
    try { q.client.start(); } catch { /* it threw */ }
    for (let i = 0; i < 6; i++) try { await q.run(1); q.client.writeBuffer(new WriteWrap(), Buffer.from('x')); } catch { /* it threw */ }
    try { q.client.shutdown(new ShutdownWrap()); } catch { /* it threw */ }
    assert.throws(() => q.client.js.finishShutdown(new ShutdownWrap(), 0), badType);
    q.end();
    await tick(2);
  }
  process.removeListener('uncaughtException', note);
  assert(thrown.length > 0 && thrown.every((m) => m === 'no'), thrown.join('; '));
}

async function sharedKeys() {
  const o = { ciphers: 'PSK+HIGH:TLS_AES_128_GCM_SHA256' };
  for (const maxVersion of ['TLSv1.2', 'TLSv1.3']) for (const answer of [...any, { psk: Buffer.alloc(16), identity: 'a\0b' }, { psk: Buffer.alloc(0), identity: '' }, { psk: Buffer.alloc(16), identity: 'x'.repeat(256) }, { psk: new Uint8Array(new SharedArrayBuffer(16)), identity: 'x' }]) {
    const p = pair({ ...o, maxVersion });
    p.client.enablePskCallback(); p.server.enablePskCallback();
    p.client[onpskexchange] = () => answer;
    p.server[onpskexchange] = () => (answer?.psk ?? answer);
    p.client.start();
    await p.run(4);
    p.end();
    const q = pair({ ...o, maxVersion });
    q.client.enablePskCallback(); q.server.enablePskCallback();
    q.client[onpskexchange] = () => { q.client.destroySSL(); return { psk: Buffer.alloc(16), identity: 'x' }; };
    q.client.start();
    await q.run(2);
    q.end();
  }
}

async function dropped() {
  const refs = [];
  for (let i = 0; i < 40; i++) {
    const p = pair();
    p.client.start();
    if (i % 2) await p.run(i % 7);
    if (i % 3 === 0) p.client.writeBuffer(new WriteWrap(), Buffer.alloc(30000));
    refs.push(new WeakRef(p.client), new WeakRef(p.server));
  }
  for (let i = 0; i < 10; i++) { await tick(); gc(); }
  assert(refs.filter((r) => r.deref()).length <= 4, 'dropped connections stay');
}

// Over a file, whose reads arrive after the connection may have gone.
async function overFiles() {
  const { FileHandle } = internalBinding('fs');
  const good = contextOf();
  for (let i = 0; i < 60; i++) {
    const file = new FileHandle(fs.openSync(__filename));
    file.onread = () => {};
    const h = dress(binding.wrap(file, good, false, false), false);
    if (i % 3) { try { h.start(); } catch { /* a file takes no writes */ } }
    h.readStart();
    if (i % 2) h.destroySSL();
    if (i % 5 === 0) gc();
    await tick(i % 4);
    h.destroySSL();
    // It reads on at the file's end until it is told to stop, and does not close while a read is out.
    file.readStop();
    let closed = false;
    for (let n = 0; n < 200 && !closed; n++) { try { await file.close(); closed = true; } catch { await new Promise((resolve) => setTimeout(resolve, 1)); } }
    assert(closed, 'the file is read for good');
  }
}

async function workers() {
  for (let i = 0; i < 12; i++) {
    const worker = new Worker(__filename, { workerData: 'tls' });
    await new Promise((resolve) => worker.once('online', resolve));
    await new Promise((resolve) => setTimeout(resolve, i * 15));
    await worker.terminate();
  }
}
async function inWorker() {
  for (;;) { const p = pair(); p.client.start(); await p.run(3); p.client.writeBuffer(new WriteWrap(), Buffer.alloc(100000)); await p.run(1); }
}

async function memory() {
  const round = async (n) => { for (let i = 0; i < n; i++) { const p = pair(); p.client.start(); await p.run(4); p.client.writeBuffer(new WriteWrap(), Buffer.alloc(50000)); await p.run(3); p.client.getPeerCertificate(true); p.client.getPeerX509Certificate(); p.server.getSharedSigalgs(); if (i % 2) p.end(); } for (let i = 0; i < 8; i++) { gc(); await tick(); } };
  await round(150);
  const before = process.memoryUsage.rss();
  await round(300);
  const grown = process.memoryUsage.rss() - before;
  assert(grown < 40 << 20, `memory grew by ${grown >> 20} MiB`);
}

(async () => {
  if (!isMainThread && workerData === 'tls') return inWorker();
  const only = process.argv[2];
  for (const step of [argumentsOfTheWrongKind, inEachCallback, whatIsWritten, sharedKeys, dropped, overFiles, workers, memory]) {
    if (only && only !== step.name) continue;
    if (process.env.STEPS) fs.writeSync(2, `${step.name}\n`);
    await step();
  }
  console.log('tls_wrap misuse: ok');
  process.exit(0);
})();
