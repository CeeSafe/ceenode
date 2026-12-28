// HTTP/2 misused: the calls where Node stops the process (arguments of the wrong kinds, counts or values, a stream that is
// destroyed), which throw or answer here; a session or a stream destroyed, more bytes given, a stream reset or asked for,
// or the collector run in each callback; frames made at random; memory that changes or goes while it is written; streams
// under a session that lie or go; sessions over a stream of another session; sessions dropped with everything waiting;
// the shared arrays taken away; workers stopped with a session at work; and memory over many sessions.
// Run with --expose-internals --expose-gc. Prints "http2 misuse: ok".
'use strict';
const assert = require('assert');
const fs = require('fs');
const { Worker, isMainThread, workerData } = require('worker_threads');
const { internalBinding } = require('internal/test/binding');
const binding = internalBinding('http2');
const { JSStream } = internalBinding('js_stream');
const { TCP, constants: { SOCKET } } = internalBinding('tcp_wrap');
const { WriteWrap, ShutdownWrap } = internalBinding('stream_wrap');
const { Http2Session, Http2Stream, settingsBuffer, optionsBuffer } = binding;
const NAMES = ['internalError', 'priority', 'settings', 'ping', 'headers', 'frameError', 'goaway', 'altsvc', 'origin', 'trailers', 'close'];
const tick = (n = 1) => new Promise((resolve) => { const f = () => (n-- > 0 ? setImmediate(f) : resolve()); f(); });
const badType = { name: 'TypeError' };
const any = [undefined, null, 1, -1, 2 ** 40, NaN, '', 'x', 'a\0b\0\0', true, Symbol('s'), 1n, {}, [], () => {}, Buffer.alloc(3), Buffer.alloc(8), new Proxy({}, {}), Object.create(null)];

let on = () => {};
binding.setCallbackFunctions(...NAMES.map((name) => function(...args) {
  if (name === 'headers') { const stream = args[0]; stream.onread ??= () => {}; stream.session = this; (this.streams ??= new Set()).add(stream); stream.readStart(); }
  return on(name, this, args);
}));

const MAGIC = Buffer.from('PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n');
function frame(type, flags, id, payload = Buffer.alloc(0)) {
  const head = Buffer.alloc(9);
  head.writeUIntBE(payload.length, 0, 3); head[3] = type; head[4] = flags; head.writeUInt32BE(id, 5);
  return Buffer.concat([head, Buffer.from(payload)]);
}
const text = (s) => Buffer.concat([Buffer.from([s.length]), Buffer.from(s, 'latin1')]);
const pack = (...pairs) => Buffer.concat(pairs.map(([n, v]) => Buffer.concat([Buffer.from([0]), text(n), text(v)])));
const GET = [[':method', 'GET'], [':scheme', 'http'], [':authority', 'a'], [':path', '/']];
const u32 = (...n) => { const b = Buffer.alloc(n.length * 4); n.forEach((v, i) => b.writeUInt32BE(v >>> 0, i * 4)); return b; };
const list = (...pairs) => [pairs.map(([n, v, f = 0]) => `${n}\0${v}\0${String.fromCharCode(f)}`).join(''), pairs.length];
const HELLO = [MAGIC, frame(4, 0, 0)];

function session(type, how = 'later') {
  const h = new Http2Session(type);
  const js = new JSStream();
  h.js = js; js.requests = []; h.written = [];
  js.isClosing = () => false;
  js.onreadstart = js.onreadstop = () => 0;
  js.onread = () => {};
  js.onwrite = (req, bufs) => {
    h.written.push(Buffer.concat(bufs));
    if (how === 'later') setImmediate(() => js.finishWrite(req, 0));
    else if (how === 'held') js.requests.push(req);
    else if (how === 'now') js.finishWrite(req, 0);
    else if (how === 'fails') return -32;
    else if (how === 'destroys') h.destroy(0, true);
    else if (how === 'throws') throw new Error('from onwrite');
    else if (how === 'reads') { try { js.readBuffer(frame(6, 0, 0, Buffer.alloc(8))); } catch {} setImmediate(() => js.finishWrite(req, 0)); }
    return 0;
  };
  js.onshutdown = (req) => { setImmediate(() => js.finishShutdown(req, 0)); return 0; };
  h.ondone = h.ongracefulclosecomplete = () => {};
  h.fields[binding.constants.kBitfield] = 15; h.fields[binding.constants.kSessionPriorityListenerCount] = h.fields[binding.constants.kSessionFrameErrorListenerCount] = 1;
  h.consume(js);
  return h;
}
const defaults = () => { settingsBuffer.fill(0); optionsBuffer.fill(0); };
const settings = (h) => { defaults(); return h.settings(() => {}); };
const quietly = (f) => { try { return f(); } catch (e) { assert(e instanceof Error, String(e)); } };
function pair(how) {
  const server = session(0, how), client = session(1, how);
  settings(server); settings(client);
  const run = async (n = 6) => { for (let i = 0; i < n; i++) { for (const [a, b] of [[client, server], [server, client]]) for (const chunk of a.written.splice(0)) quietly(() => b.js.readBuffer(chunk)); await tick(); } };
  return { server, client, run, end() { quietly(() => server.destroy(0, true)); quietly(() => client.destroy(0, true)); } };
}
const methodsOf = (cls) => Object.keys(cls.prototype).filter((k) => typeof Object.getOwnPropertyDescriptor(cls.prototype, k).value === 'function');

async function argumentsOfTheWrongKind() {
  assert.throws(() => Http2Session(0), badType);
  assert.throws(() => Http2Stream(), badType);
  assert.throws(() => new Http2Session(Symbol('s')), badType);
  assert.throws(() => binding.setCallbackFunctions(), badType);
  assert.throws(() => binding.setCallbackFunctions(...Array(11).fill(1)), badType);
  for (const v of any) { quietly(() => binding.nghttp2ErrorString(v)); quietly(() => new Http2Session(v)); }
  for (const cls of [Http2Session, Http2Stream]) for (const name of methodsOf(cls)) for (const v of any) if (v !== undefined && v !== null) assert.throws(() => cls.prototype[name].call(v), badType, name);
  for (const name of ['fd', '_externalStream', 'bytesRead', 'bytesWritten', 'onread']) quietly(() => Http2Stream.prototype[name]);
  const empty = new Http2Stream();
  for (const name of methodsOf(Http2Stream)) for (const v of any) quietly(() => empty[name](v, v, v));

  const bare = new Http2Session(1), p = pair('later');
  const stream = p.client.request(...[list(...GET)], 0); stream.onread = () => {};
  await p.run();
  const other = [...p.server.streams][0];
  const overs = [[bare, Http2Session], [p.client, Http2Session], [stream, Http2Stream], [other, Http2Stream]];
  for (const again of [false, true]) {
    for (const [over, cls] of overs) {
      for (const name of methodsOf(cls)) {
        if (name === 'destroy') continue;
        for (const v of any) for (const a of [[], [v], [v, v], [v, v, v], [v, v, v, v, v], [new WriteWrap(), v], [new WriteWrap(), v, v], [list(...GET), v, v, v], [[v, 1], 0], [['a\0b\0\0', v], 0], [0, v, 'x'], [v, () => {}]]) quietly(() => over[name](...a));
      }
    }
    await tick(3);
    if (again) break;
    for (const [over] of overs) quietly(() => over.destroy());
  }
  p.end(); bare.destroy(0, true);

  // One rule each.
  const h = session(1); settings(h);
  assert.throws(() => h.ping(Buffer.alloc(7), () => {}), { code: 'ERR_INVALID_ARG_VALUE' });
  assert.throws(() => h.ping(null, null), badType);
  assert.throws(() => h.settings(null), badType);
  assert.throws(() => h.consume(new JSStream()), { code: 'ERR_INVALID_STATE' });
  assert.throws(() => h.altsvc(0, '', 'x'), { code: 'ERR_INVALID_ARG_VALUE' });
  assert.throws(() => h.altsvc(1, 'a', 'x'), { code: 'ERR_INVALID_ARG_VALUE' });
  assert.throws(() => h.altsvc(0, 'a'.repeat(9000), 'x'.repeat(9000)), { code: 'ERR_INVALID_ARG_VALUE' });
  assert.throws(() => h.altsvc(0, 'a', 'x'), { code: 'ERR_INVALID_STATE' });
  assert.throws(() => h.origin(1, 1), badType);
  assert.throws(() => h.origin('a\0', 0), { code: 'ERR_INVALID_ARG_VALUE' });
  assert.throws(() => h.origin('a\0', 2), { code: 'ERR_INVALID_ARG_VALUE' });
  assert.throws(() => h.origin('a\0', -1), { code: 'ERR_INVALID_ARG_VALUE' });
  assert.throws(() => h.receive('x'), badType);
  // Headers whose text and count do not agree.
  for (const given of [['', 0], ['', 1], ['a', 1], ['a\0', 1], ['a\0b', 1], ['a\0b\0', 1], ['a\0b\0\0', 2], ['a\0b\0\0', 0], ['a\0b\0\0', -1], ['a\0b\0\0', 2 ** 31], ['\0\0\0', 1], ['a\0b\0\0c\0d\0\0', 1], ['€\0b\0\0', 1]])
    quietly(() => h.request(given, 0, 0, 16, false));
  // A settings array that asks for too much, or for what is not allowed.
  for (const fill of [0xffffffff, 1, 5, 255]) { settingsBuffer.fill(fill); quietly(() => h.settings(() => {})); quietly(() => binding.packSettings()); optionsBuffer.fill(fill); quietly(() => new Http2Session(0).destroy(0, true)); }
  defaults();
  h.destroy(0, true);
  for (const name of methodsOf(Http2Session)) for (const v of any) quietly(() => h[name](v, v, v));
  // A stream that is closed, and one that is no stream.
  const closed = new TCP(SOCKET); closed.close(); await tick(2);
  for (const v of [...any, closed, new WriteWrap(), empty]) assert.throws(() => new Http2Session(0).consume(v), Error, typeof v === 'symbol' ? 'symbol' : require('util').inspect(v));
}

const said = [frame(1, 4, 1, pack(...GET)), frame(2, 0, 1, Buffer.from([0, 0, 0, 3, 40])), frame(6, 0, 0, Buffer.alloc(8)), frame(0, 0, 1, Buffer.alloc(50)), frame(1, 5, 3, pack(...GET)),
  frame(8, 0, 1, u32(5)), frame(3, 0, 1, u32(8)), frame(4, 1, 0), frame(6, 1, 0, Buffer.alloc(8)), frame(10, 0, 0, Buffer.from('\0\x01ah2')), frame(12, 0, 0, Buffer.from('\0\x09https://a')), frame(7, 0, 0, u32(3, 0)), frame(1, 5, 1, pack(...GET))];
async function inEachCallback() {
  const actions = {
    destroy: (h) => h.destroy(0, true),
    destroySaying: (h) => h.destroy(2, false),
    destroyStreams: (h) => { for (const s of h.streams ?? []) s.destroy(); },
    reset: (h) => { for (const s of h.streams ?? []) { s.rstStream(8); s.rstStream(2); } },
    answer: (h) => { for (const s of h.streams ?? []) { s.respond(list([':status', '200']), 2); s.writeBuffer(new WriteWrap(), Buffer.alloc(100)); s.shutdown(new ShutdownWrap()); s.trailers(list(['t', '1'])); } },
    more: (h) => h.js.readBuffer(Buffer.concat([frame(6, 0, 0, Buffer.alloc(8)), frame(1, 5, 7, pack(...GET))])),
    receive: (h) => h.receive(frame(6, 0, 0, Buffer.alloc(8))),
    ends: (h) => h.js.emitEOF(),
    asks: (h) => { h.ping(null, () => {}); h.settings(() => {}); h.request(list(...GET), 0); h.goaway(0, 0); },
    collects: () => gc(),
    throws: () => { throw new Error('from a callback'); },
  };
  for (const type of [0, 1]) {
    for (const [name, act] of Object.entries(actions)) {
      for (const at of [...NAMES, 'onread', 'settingsAnswer', 'pingAnswer', 'ondone', 'graceful', 'written']) {
        const h = session(type, at === 'written' ? 'held' : 'later');
        let times = 0;
        const now = () => { if (times++ < 3) act(h); };
        on = (which, over) => { if (which === 'headers') for (const s of h.streams) s.onread = at === 'onread' ? now : () => {}; if (which === at) return now(); };
        settings(h);
        quietly(() => h.settings(() => { if (at === 'settingsAnswer') now(); }));
        quietly(() => h.ping(Buffer.alloc(8), () => { if (at === 'pingAnswer') now(); }));
        if (at === 'ondone') h.ondone = now;
        if (at === 'graceful') { h.ongracefulclosecomplete = now; h.setGracefulClose(); }
        if (type === 1) { const s = h.request(list(...GET), 2); if (typeof s === 'object') { s.onread = at === 'onread' ? now : () => {}; (h.streams = new Set()).add(s); const w = new WriteWrap(); w.oncomplete = at === 'written' ? now : () => {}; s.writeBuffer(w, Buffer.alloc(20)); s.readStart(); } }
        await tick(2);
        quietly(() => h.js.readBuffer(Buffer.concat(type === 0 ? [...HELLO, ...said] : [HELLO[1], ...said])));
        await tick(2);
        for (const req of h.js.requests.splice(0)) quietly(() => h.js.finishWrite(req, 0));
        await tick(1);
        quietly(() => h.destroy(0, false));
        await tick(1);
        assert(name !== undefined);
      }
    }
    gc();
  }
  on = () => {};
}

async function framesAtRandom() {
  let seed = 12345;
  const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >> 8) % n; };
  for (let i = 0; i < 1500; i++) {
    const type = i % 2;
    const h = session(type, ['later', 'now', 'held'][i % 3]); settings(h);
    if (type === 1) quietly(() => { h.request(list(...GET), 0).onread = () => {}; });
    on = (which, over, args) => { if (rnd(6) === 0) quietly(() => [() => h.destroy(rnd(10), rnd(2) === 0), () => over.id && over.destroy(), () => h.ping(null, () => {}), () => { for (const s of h.streams ?? []) s.rstStream(rnd(14)); }, () => { for (const s of h.streams ?? []) { s.respond(list([':status', '200']), rnd(4)); s.writeUtf8String(new WriteWrap(), 'x'.repeat(rnd(300))); if (rnd(2)) s.shutdown(new ShutdownWrap()); } }][rnd(5)]()); if (which === 'trailers' && rnd(2)) over.trailers(list()); };
    if (i % 200 === 0) await tick(1);
    const bytes = Buffer.concat([...(type === 0 ? HELLO : [HELLO[1]]), ...Array.from({ length: 1 + rnd(12) }, () => (rnd(3) ? said[rnd(said.length)] : frame(rnd(14), rnd(256), rnd(8), Buffer.from(Array.from({ length: rnd(40) }, () => rnd(256))))))]);
    for (let n = rnd(4); n > 0; n--) bytes[24 + rnd(bytes.length - 24)] = rnd(256);
    for (let at = 0; at < bytes.length;) { const n = 1 + rnd(bytes.length); quietly(() => h.js.readBuffer(bytes.subarray(at, at + n))); at += n; if (rnd(5) === 0) await tick(1); }
    for (const req of h.js.requests.splice(0)) quietly(() => h.js.finishWrite(req, rnd(2) ? 0 : -32));
    if (rnd(3)) quietly(() => h.destroy(0, rnd(2) === 0));
  }
  on = () => {};
  await tick(5); gc();
}

async function whatIsWritten() {
  const p = pair('later');
  const sent = [];
  on = (which, over, args) => { if (which === 'headers' && over === p.server) args[0].onread = (b) => { if (b) sent.push(b.byteLength); }; };
  const stream = p.client.request(list(...GET), 0); stream.onread = () => {};
  // Memory that is resized, detached or collected before the session sends it.
  const resizable = new ArrayBuffer(4000, { maxByteLength: 8000 });
  stream.writeBuffer(new WriteWrap(), new Uint8Array(resizable)); resizable.resize(1);
  const large = new ArrayBuffer(1 << 20, { maxByteLength: 1 << 21 }); stream.writeBuffer(new WriteWrap(), new Uint8Array(large)); large.resize(0);
  const moved = new Uint8Array(4000); stream.writeBuffer(new WriteWrap(), moved); structuredClone(moved, { transfer: [moved.buffer] });
  stream.writev(new WriteWrap(), [Buffer.alloc(3000), Buffer.alloc(3000)], true);
  const same = new WriteWrap(); stream.writeBuffer(same, Buffer.alloc(10)); quietly(() => stream.writeBuffer(same, Buffer.alloc(10)));
  gc();
  await p.run(12);
  assert(sent.length > 0);
  p.end(); on = () => {};
  for (const how of ['now', 'fails', 'destroys', 'throws', 'reads', 'held']) {
    const q = { h: session(1, how) }; quietly(() => settings(q.h));
    const s = quietly(() => q.h.request(list(...GET), 0));
    if (s && typeof s === 'object') { s.onread = () => {}; quietly(() => s.writeBuffer(new WriteWrap(), Buffer.alloc(100))); quietly(() => s.shutdown(new ShutdownWrap())); }
    const handler = () => {}; process.on('uncaughtException', handler);
    await tick(3); quietly(() => q.h.js.readBuffer(HELLO[1])); await tick(3); quietly(() => q.h.destroy(0, false)); await tick(2);
    process.off('uncaughtException', handler);
  }
}

// A session whose stream is one of another session's, and one on itself.
async function overAnother() {
  const p = pair('later');
  const stream = p.client.request(list(...GET), 0); stream.onread = () => {};
  assert.throws(() => p.client.consume(stream), Error);
  await p.run();
  const inner = new Http2Session(1); inner.ondone = () => {}; settings(inner);
  const [far] = p.server.streams;
  far.respond(list([':status', '200']), 0);
  const innerServer = new Http2Session(0); innerServer.ondone = () => {}; settings(innerServer);
  inner.consume(stream); innerServer.consume(far);
  const s = inner.request(list(...GET), 1); s.onread = () => {};
  await p.run(20);
  assert(innerServer.streams?.size === 1, 'a session over a stream of another hears its peer');
  stream.destroy(); await p.run(4); far.destroy(); await p.run(4);
  quietly(() => inner.destroy(0, false)); quietly(() => innerServer.destroy(0, false)); p.end();
  await tick(3); gc();
}

async function dropped() {
  const refs = [];
  for (let i = 0; i < 60; i++) {
    const p = pair(i % 2 ? 'later' : 'held');
    const s = p.client.request(list(...GET), 0); s.onread = () => {};
    s.writeBuffer(new WriteWrap(), Buffer.alloc(100000));
    if (i % 3) await p.run(i % 4);
    p.client.ping(null, () => {});
    refs.push(new WeakRef(p.client), new WeakRef(p.server), new WeakRef(s));
  }
  for (let i = 0; i < 12; i++) { await tick(); gc(); }
  // As in Node, a write that the stream under a session never finishes keeps that session, and no stream.
  assert(refs.every((r, i) => i % 3 !== 2 || i > 170 || !r.deref()), 'dropped streams stay');
  assert(refs.filter((r) => r.deref()).length <= 24, `${refs.filter((r) => r.deref()).length} dropped sessions stay`);
}

async function arraysTaken() {
  const worker = new Worker(__filename, { workerData: 'arrays' });
  assert.strictEqual(await new Promise((resolve, reject) => { worker.on('exit', resolve); worker.on('error', reject); }), 0);
}
async function arraysGone() {
  const p = pair('later'); const s = p.client.request(list(...GET), 0); s.onread = () => {};
  await p.run();
  structuredClone(binding.sessionState.buffer, { transfer: [binding.sessionState.buffer] });
  assert.strictEqual(binding.sessionState.length, 0);
  const { buffer } = p.client.fields; structuredClone(buffer, { transfer: [buffer] });
  for (const f of [() => p.client.refreshState(), () => s.refreshState(), () => p.client.localSettings(), () => p.client.settings(() => {}), () => binding.packSettings(), () => binding.refreshDefaultSettings(), () => new Http2Session(0), () => p.client.ping(null, () => {})]) quietly(f);
  await p.run(); p.end(); await tick(2);
}

async function workers() {
  for (let i = 0; i < 12; i++) {
    const worker = new Worker(__filename, { workerData: 'busy' });
    await new Promise((resolve) => worker.once('online', resolve));
    await new Promise((resolve) => setTimeout(resolve, i * 15));
    await worker.terminate();
  }
}
async function inWorker() {
  for (;;) { const p = pair('later'); const s = p.client.request(list(...GET), 0); s.onread = () => {}; s.writeBuffer(new WriteWrap(), Buffer.alloc(100000)); await p.run(4); p.client.ping(null, () => {}); if (Math.random() < 0.5) p.end(); }
}

async function memory() {
  const round = async (n) => {
    for (let i = 0; i < n; i++) {
      const p = pair('later'); const s = p.client.request(list(...GET), 0); s.onread = () => {}; s.writeBuffer(new WriteWrap(), Buffer.alloc(50000)); p.client.ping(null, () => {}); await p.run(6);
      for (const far of p.server.streams ?? []) { far.respond(list([':status', '200']), 0); far.writeBuffer(new WriteWrap(), Buffer.alloc(20000)); far.shutdown(new ShutdownWrap()); }
      await p.run(4); if (i % 2) p.end();
    }
    for (let i = 0; i < 8; i++) { gc(); await tick(); }
  };
  await round(200);
  const before = process.memoryUsage.rss();
  await round(500);
  const grown = process.memoryUsage.rss() - before;
  assert(grown < 40 << 20, `memory grew by ${grown >> 20} MiB`);
}

(async () => {
  if (!isMainThread && workerData === 'busy') return inWorker();
  if (!isMainThread && workerData === 'arrays') return arraysGone();
  const only = process.argv[2];
  // What the event loop's calls throw goes to the process.
  process.on('uncaughtException', (e) => { if (!/^from /.test(e.message)) { console.error('uncaught', e); process.exit(1); } });
  for (const step of [argumentsOfTheWrongKind, inEachCallback, framesAtRandom, whatIsWritten, overAnother, dropped, arraysTaken, workers, memory]) {
    if (only && only !== step.name) continue;
    if (process.env.STEPS) fs.writeSync(2, `${step.name}\n`);
    await step();
  }
  console.log('http2 misuse: ok');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
