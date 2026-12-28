// HTTP/2 (internalBinding('http2')), printed so that two runtimes' outputs can be compared: the binding, its constants
// and prototypes, settings packed and read, sessions made by hand over a stream in JavaScript with every frame each
// writes and every callback with what it is given, requests, answers, pushes, trailers, resets, priorities, pings,
// settings, altsvc, origins, goaway, padding, flow control, header limits, frames that are wrong, what streamBaseState and
// the shared arrays have, writes and their requests, where exceptions go, the async resources, and then lib/'s http2
// over sockets, with files and performance entries.
// Run with --expose-internals.
'use strict';
const { internalBinding } = require('internal/test/binding');
const async_hooks = require('async_hooks');
const crypto = require('crypto');
const fs = require('fs');
const binding = internalBinding('http2');
const { JSStream } = internalBinding('js_stream');
const { WriteWrap, ShutdownWrap, streamBaseState } = internalBinding('stream_wrap');
// lib/'s callbacks go on for its own sessions, beside the ones here.
const callbacks = [];
const original = binding.setCallbackFunctions;
binding.setCallbackFunctions = (...f) => { callbacks.push(...f); };
const http2 = require('http2');
binding.setCallbackFunctions = original;
const NAMES = ['internalError', 'priority', 'settings', 'ping', 'headers', 'frameError', 'goaway', 'altsvc', 'origin', 'trailers', 'close'];
const { constants: C, sessionState, streamState, settingsBuffer, optionsBuffer, sessionStats, streamStats, Http2Session, Http2Stream } = binding;

const lines = [];
const out = (...a) => lines.push(a.map((x) => (typeof x === 'string' ? x : show(x))).join(' '));
function show(v, depth = 0) {
  if (typeof v === 'function') return `[function ${v.name}]`;
  if (v instanceof Error) return `${v.name}: ${v.message}${v.code ? ` [${v.code}]` : ''}`;
  if (typeof v === 'bigint') return `${v}n`;
  if (typeof v === 'symbol') return v.toString();
  if (v === null || typeof v !== 'object') return typeof v === 'string' ? JSON.stringify(v) : Object.is(v, -0) ? '-0' : String(v);
  if (v instanceof ArrayBuffer) return `ArrayBuffer(${v.byteLength})`;
  if (ArrayBuffer.isView(v)) {
    const bytes = Buffer.from(v.buffer, v.byteOffset, v.byteLength);
    return `${v.constructor.name}(${v.byteLength}:${v.byteLength > 24 ? crypto.createHash('sha1').update(bytes).digest('hex').slice(0, 8) : bytes.toString('hex')})`;
  }
  if (v.tag) return `<${v.tag}>`;
  if (depth > 3) return Array.isArray(v) ? '[...]' : '{...}';
  if (Array.isArray(v)) return `[${v.map((x) => show(x, depth + 1)).join(', ')}]`;
  return `{${Object.keys(v).map((k) => `${k}: ${show(v[k], depth + 1)}`).join(', ')}}`;
}
const attempt = (label, f) => { try { out(label, f()); } catch (e) { out(label, 'throws', e); } };
const tick = (n = 1) => new Promise((resolve) => { const f = () => (n-- > 0 ? setImmediate(f) : resolve()); f(); });
const base = () => Array.from(streamBaseState).join(',');
const caught = [];
process.on('uncaughtException', (e) => caught.push(show(e)));
// What is written stays until the end, as lib/ keeps it on the request.
const written = [];
const keep = (v) => { written.push(v); return v; };
const tellCaught = () => { for (const e of caught.splice(0)) out('  uncaught', e); };
process.on('exit', () => { if (caught.length) console.log('uncaught at the end', caught.join('; ')); });

// The binding.
const describe = (o) => Reflect.ownKeys(o).filter((k) => k !== 'arguments' && k !== 'caller').map((k) => {
  const d = Object.getOwnPropertyDescriptor(o, k);
  const flags = `${d.writable ? 'w' : '-'}${d.enumerable ? 'e' : '-'}${d.configurable ? 'c' : '-'}`;
  if (!('value' in d)) return `${String(k)} ${flags} ${d.get ? `get ${JSON.stringify(d.get.name)}/${d.get.length}` : ''} ${d.set ? `set ${JSON.stringify(d.set.name)}/${d.set.length}` : ''}`;
  return `${String(k)} ${flags} ${typeof d.value === 'function' ? `function ${JSON.stringify(d.value.name)}/${d.value.length}` : ArrayBuffer.isView(d.value) ? `${d.value.constructor.name} ${d.value.length} at ${d.value.byteOffset}` : Object(d.value) === d.value ? typeof d.value : show(d.value)}`;
});
for (const line of describe(binding)) if (!line.startsWith('setCallbackFunctions')) out('binding', line);
out('one buffer', new Set([sessionState, streamState, settingsBuffer, optionsBuffer, sessionStats, streamStats].map((v) => v.buffer)).size, sessionState.buffer.byteLength);
for (const line of describe(C)) out('constant', line);
out('hidden', Object.getOwnPropertyNames(C).filter((k) => !Object.keys(C).includes(k)));
for (const [name, cls] of [['Http2Session', Http2Session], ['Http2Stream', Http2Stream]]) {
  for (const line of describe(cls)) out(name, line);
  for (const line of describe(cls.prototype)) out(`${name}.prototype`, line);
  for (let p = Object.getPrototypeOf(cls.prototype), i = 1; p && p !== Object.prototype; p = Object.getPrototypeOf(p), i++) for (const line of describe(p)) out(`${name} over ${i}`, line);
}
out('nameForErrorCode', binding.nameForErrorCode);
for (const code of [0, -501, -502, -504, -505, -510, -515, -521, -530, -531, -532, -533, -534, -535, -536, -537, -538, -540, -900, -901, -902, -903, -904, -905, 1, 5, -1]) out('nghttp2ErrorString', code, binding.nghttp2ErrorString(code));

// Settings.
const hex = (v) => (v === undefined ? 'nothing' : v.toString('hex'));
const COUNT = 7;
function putSettings(given, custom = []) {
  let flags = 0;
  settingsBuffer.fill(0);
  for (const [k, v] of Object.entries(given)) { settingsBuffer[k] = v; flags |= 1 << k; }
  settingsBuffer[COUNT] = flags;
  settingsBuffer[COUNT + 1] = custom.length;
  custom.forEach(([id, v], i) => { settingsBuffer[COUNT + 2 + i * 2] = id; settingsBuffer[COUNT + 3 + i * 2] = v; });
}
binding.refreshDefaultSettings();
out('default settings', Array.from(settingsBuffer).join(','));
putSettings({}); out('packed none', binding.packSettings());
putSettings({ 0: 1, 1: 0, 2: 65535, 3: 32768, 4: 100, 5: 100, 6: 1 }); out('packed all', hex(binding.packSettings()), binding.packSettings().constructor.name);
putSettings({ 4: 5 }, [[0x55, 7], [0x1234, 4294967295]]); out('packed custom', hex(binding.packSettings()));
putSettings({ 1: 5 }); out('packed bad push', hex(binding.packSettings()));
putSettings({ 2: 4294967295 }); out('packed bad window', hex(binding.packSettings()));
putSettings({});

// What goes over the wire.
const TYPES = ['DATA', 'HEADERS', 'PRIORITY', 'RST_STREAM', 'SETTINGS', 'PUSH_PROMISE', 'PING', 'GOAWAY', 'WINDOW_UPDATE', 'CONTINUATION', 'ALTSVC', 'type11', 'ORIGIN'];
const MAGIC = Buffer.from('PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n');
function frame(type, flags, id, payload = Buffer.alloc(0)) {
  const head = Buffer.alloc(9);
  head.writeUIntBE(payload.length, 0, 3); head[3] = type; head[4] = flags; head.writeUInt32BE(id, 5);
  return Buffer.concat([head, Buffer.from(payload)]);
}
// The payloads that this script sends itself; any other is the time.
const PINGS = new Set(['12345678', 'abcdefgh', '\0'.repeat(8)]);
function framesOf(bytes) {
  const names = [];
  let at = 0;
  if (bytes.subarray(0, 24).equals(MAGIC)) { names.push('magic'); at = 24; }
  while (at + 9 <= bytes.length) {
    const size = bytes.readUIntBE(at, 3);
    const body = bytes.subarray(at + 9, at + 9 + size);
    names.push(`${TYPES[bytes[at + 3]] ?? bytes[at + 3]}/${bytes[at + 4]}#${bytes.readUInt32BE(at + 5)}(${size}${size && size <= 40 ? `:${bytes[at + 3] === 6 && !PINGS.has(body.toString('latin1')) ? 'the time' : body.toString('hex')}` : ''})`);
    at += 9 + size;
  }
  if (at !== bytes.length) names.push(`rest ${bytes.length - at}`);
  return names.join(' ');
}
const text = (s) => { const b = Buffer.from(s, 'latin1'); return b.length < 127 ? Buffer.concat([Buffer.from([b.length]), b]) : Buffer.concat([Buffer.from([127, ((b.length - 127) & 127) | 128, (b.length - 127) >> 7]), b]); };
const pack = (...pairs) => Buffer.concat(pairs.map(([n, v, never]) => Buffer.concat([Buffer.from([never ? 0x10 : 0]), text(n), text(v)])));
const GET = [[':method', 'GET'], [':scheme', 'http'], [':authority', 'a'], [':path', '/']];
const u32 = (...n) => { const b = Buffer.alloc(n.length * 4); n.forEach((v, i) => b.writeUInt32BE(v >>> 0, i * 4)); return b; };
// What lib/ gives for headers: names and values with zero bytes between and a flag each, and their count.
const list = (...pairs) => [pairs.map(([n, v, f = 0]) => `${n}\0${v}\0${String.fromCharCode(f)}`).join(''), pairs.length];

const hooks = new Map();
async_hooks.createHook({
  init(id, type, trigger) { if (/^HTTP2/.test(type)) { hooks.set(id, type); if (hooks.said) out('  async init', type, hooks.get(trigger) ?? 'other'); } },
  destroy(id) { if (hooks.has(id) && hooks.said) out('  async destroy', hooks.get(id)); },
}).enable();

// One end: a session over a stream in JavaScript, whose writes are kept and told.
let quiet = false;
const say = (...a) => { if (!quiet) out(...a); };
function end(tag, type, { options = {}, consume = true, hold = false } = {}) {
  optionsBuffer.fill(0);
  let flags = 0;
  for (const [k, v] of Object.entries(options)) { optionsBuffer[k] = v; flags |= 1 << k; }
  optionsBuffer[optionsBuffer.length - 1] = flags;
  const session = new Http2Session(type);
  const js = new JSStream();
  const e = { tag, session, js, written: [], streams: new Map(), requests: [], hold, on: {} };
  session.tag = tag; session.end = e; js.tag = `${tag} js`;
  js.isClosing = () => false;
  js.onreadstart = () => { say(`  ${tag} under readStart`); return 0; };
  js.onreadstop = () => { say(`  ${tag} under readStop`); return 0; };
  js.onread = () => {};
  js.onwrite = (req, buffers) => {
    const bytes = buffers.map((b) => Buffer.from(b));
    const all = Buffer.concat(bytes);
    e.written.push(all);
    say(`  ${tag} writes ${bytes.map((b) => b.length).join('+')}: ${framesOf(all)}`);
    if (e.refuse) return e.refuse;
    if (e.hold) e.requests.push(req); else setImmediate(() => js.finishWrite(req, 0));
    return 0;
  };
  js.onshutdown = (req) => { say(`  ${tag} under shutdown`); setImmediate(() => js.finishShutdown(req, 0)); return 0; };
  session.ongracefulclosecomplete = () => say(`  ${tag} graceful close complete`);
  session.ondone = function(...a) { say(`  ${tag} ondone`, a, this === session); };
  if (consume) session.consume(js);
  e.read = (...parts) => js.readBuffer(Buffer.concat(parts));
  return e;
}
const settings = (e, given = {}, done = () => {}) => { putSettings(given); return e.session.settings(done); };
function onread(buffer) {
  say(`  ${this.tag} onread`, buffer === undefined ? 'nothing' : `${buffer.constructor.name} of ${buffer.byteLength} at ${streamBaseState[1]}`, 'state', base());
}
function dispatch(name, index) {
  return function(...args) {
    const mine = this.end;
    if (mine === undefined) return Reflect.apply(callbacks[index], this, args);
    if (name === 'headers') {
      const [stream, id, category, flags, headers, sensitive] = args;
      let known = mine.streams.get(id);
      say(`  ${this.tag} headers`, id, category, flags, headers, sensitive, args.length, 'same stream', known === undefined ? 'new' : known === stream);
      if (known === undefined) {
        mine.streams.set(id, stream);
        stream.tag = `${this.tag}#${id}`; stream.end = mine; stream.onread = onread;
        if (mine.reads !== false) stream.readStart();
      }
    } else {
      say(`  ${this.tag} ${name}`, args);
    }
    return mine.on[name]?.call(this, ...args);
  };
}
binding.setCallbackFunctions(...NAMES.map(dispatch));
const adopt = (e, stream) => { stream.tag = `${e.tag}#${stream.id()}`; stream.end = e; stream.onread = onread; e.streams.set(stream.id(), stream); return stream; };
const sessionNow = (e) => { e.session.refreshState(); return Array.from(sessionState).join(','); };
const streamNow = (s) => { const r = s.refreshState(); return `${Array.from(streamState).join(',')} ${show(r)}`; };
const HELLO = [MAGIC, frame(4, 0, 0)];

// Two ends joined.
function join(a, b) {
  for (const [from, to] of [[a, b], [b, a]]) {
    const write = from.js.onwrite;
    from.js.onwrite = (req, buffers) => { const r = write(req, buffers); const all = from.written.at(-1); setImmediate(() => { if (!to.gone) to.js.readBuffer(all); }); return r; };
  }
}

const steps = {
  async sessionsAlone() {
    for (const type of [0, 1]) {
      const e = end(type ? 'client' : 'server', type, { consume: false });
      out('own keys', Object.keys(e.session).filter((k) => !['tag', 'end', 'ondone', 'ongracefulclosecomplete'].includes(k)));
      out('fields', e.session.fields, 'provider', e.session.getProviderType(), 'id', e.session.getAsyncId() > 0);
      out('state', sessionNow(e), 'pending', e.session.hasPendingData());
      e.session.localSettings(); out('local', Array.from(settingsBuffer).slice(0, 12).join(','));
      e.session.remoteSettings(); out('remote', Array.from(settingsBuffer).slice(0, 12).join(','));
      attempt('window', () => [e.session.setLocalWindowSize(100000), sessionNow(e)]);
      attempt('next', () => [e.session.setNextStreamID(type ? 101 : 100), e.session.setNextStreamID(type ? 99 : 98), e.session.setNextStreamID(4), e.session.setNextStreamID(5), sessionNow(e)]);
      attempt('chunks', () => [e.session.updateChunksSent(), e.session.chunksSentSinceLastWrite]);
      e.session.destroy(0, true);
      attempt('after destroy state', () => e.session.refreshState());
      attempt('after destroy settings', () => e.session.settings(() => {}));
      attempt('after destroy ping', () => e.session.ping(null, () => {}));
      attempt('after destroy again', () => e.session.destroy(0, true));
      attempt('after destroy pending', () => e.session.hasPendingData());
      await tick(2); tellCaught();
    }
  },
  async exchange() {
    hooks.said = true;
    const s = end('server', 0), c = end('client', 1);
    join(s, c);
    settings(s, { 4: 50 }, (...a) => say('  server settings answered', a.length, a[0]));
    settings(c, { 1: 1, 2: 70000 }, (...a) => say('  client settings answered', a.length, a[0]));
    await tick(8);
    out('server state', sessionNow(s)); out('client state', sessionNow(c));
    s.session.remoteSettings(); out('server remote', Array.from(settingsBuffer).slice(0, 9).join(','));
    s.on.headers = function(stream, id) {
      out('respond', stream.respond(...[list([':status', '200'], ['x-a', 'b'], ['secret', 's', 1])], 2), stream.id(), stream.getProviderType());
      const req = new WriteWrap(); req.oncomplete = (...a) => say('  server write complete', a.length, a[0], a[1] === stream);
      out('write', stream.writeUtf8String(req, 'héllo'), base(), 'waits', req.async);
      const end = new ShutdownWrap(); end.oncomplete = (...a) => say('  server shutdown complete', a.length, a[0], a[1] === stream);
      out('shutdown', stream.shutdown(end));
    };
    s.on.trailers = function() { out('trailers', this.trailers(list(['t', '1']))); };
    const stream = adopt(c, c.session.request(list(...GET, ['cookie', 'a=b'], ['cookie', 'c=d']), 1, 0, 16, false));
    out('request', stream.id(), stream.constructor === Http2Stream, streamNow(stream));
    stream.readStart();
    await tick(14);
    out('numbers', stream.bytesRead, stream.bytesWritten, stream.fd, typeof stream._externalStream, streamNow(stream));
    out('server state', sessionNow(s)); out('client state', sessionNow(c));
    stream.destroy(); s.streams.get(1)?.destroy();
    attempt('destroyed id', () => stream.id()); attempt('destroyed state', () => streamNow(stream));
    attempt('destroyed fd', () => stream.fd);
    await tick(3);
    s.gone = c.gone = true;
    c.session.destroy(0, false); await tick(4); s.session.destroy(2, false); await tick(4); tellCaught();
    hooks.said = false;
  },
  async upload() {
    const s = end('server', 0), c = end('client', 1);
    join(s, c);
    settings(s, { 2: 20 }); settings(c);
    await tick(8);
    const stream = adopt(c, c.session.request(list(...GET), 0));
    stream.readStart();
    const parts = [];
    for (const [k, what] of Object.entries({ writeUtf8String: 'ünı', writeLatin1String: 'ünicode', writeUcs2String: 'uc', writeAsciiString: 'ascii' })) {
      const req = new WriteWrap(); req.oncomplete = (...a) => say(`  ${k} complete`, a[0], base());
      parts.push([k, stream[k](req, what), base()]);
    }
    out('strings', parts);
    const v = new WriteWrap(); v.oncomplete = (...a) => say('  writev complete', a[0]);
    out('writev', stream.writev(v, keep(['one', 'utf8', Buffer.from('two'), 'buffer', 'ÿ', 'latin1']), false), base());
    const all = new WriteWrap(); all.oncomplete = (...a) => say('  buffers complete', a[0]);
    out('writev buffers', stream.writev(all, keep([Buffer.alloc(30, 1), Buffer.alloc(0), new Uint8Array(4)]), true), base());
    const none = new WriteWrap(); none.oncomplete = (...a) => say('  empty complete', a[0]);
    out('empty', stream.writeBuffer(none, keep(Buffer.alloc(0))), base());
    await tick(10);
    out('stream', streamNow(stream), 'server stream', streamNow(s.streams.get(1)));
    const end_ = new ShutdownWrap(); end_.oncomplete = (...a) => say('  shutdown complete', a[0]);
    out('shutdown', stream.shutdown(end_));
    s.streams.get(1).readStop();
    await tick(12);
    s.streams.get(1).readStart();
    await tick(14);
    out('stream', streamNow(stream), 'server stream', streamNow(s.streams.get(1)));
    out('reset', s.streams.get(1).rstStream(8));
    await tick(8);
    s.gone = c.gone = true; s.session.destroy(0, true); c.session.destroy(0, true); await tick(4); tellCaught();
  },
  async push() {
    const s = end('server', 0), c = end('client', 1);
    join(s, c); settings(s); settings(c); await tick(8);
    const stream = adopt(c, c.session.request(list(...GET), 1)); stream.readStart();
    await tick(4);
    const from = s.streams.get(1);
    const pushed = from.pushPromise(list([':method', 'GET'], [':scheme', 'http'], [':authority', 'a'], [':path', '/p']), 0);
    if (typeof pushed === 'object') { adopt(s, pushed); out('pushed', pushed.id(), streamNow(pushed)); } else out('pushed', pushed);
    out('info', from.info(list([':status', '103'], ['link', '</x>'])));
    out('respond twice', from.respond(list([':status', '200']), 1), from.respond(list([':status', '200']), 1));
    out('pushed respond', pushed.respond(list([':status', '200']), 0));
    const req = new WriteWrap(); req.oncomplete = (...a) => say('  pushed write complete', a[0]);
    pushed.writeBuffer(req, keep(Buffer.alloc(100, 3)));
    const e = new ShutdownWrap(); e.oncomplete = (...a) => say('  pushed shutdown complete', a[0]); pushed.shutdown(e);
    await tick(14);
    out('push of a push', show(pushed.pushPromise(list(...GET), 0)));
    s.gone = c.gone = true; s.session.destroy(0, true); c.session.destroy(0, true); await tick(4); tellCaught();
  },
  async sessionCalls() {
    const s = end('server', 0), c = end('client', 1);
    join(s, c); settings(s); settings(c); await tick(8);
    out('ping', c.session.ping(Buffer.from('12345678'), (...a) => say('  ping answered', a.length, a[0], typeof a[1], a[2])));
    out('ping none', c.session.ping(null, (...a) => say('  ping answered', a.length, a[0], typeof a[1], typeof a[2])));
    await tick(8);
    s.session.fields[0] |= 0; c.session.fields[binding.constants.kBitfield] |= 0;
    s.session.altsvc(0, 'http://a', 'h2=":1"'); s.session.altsvc(1, '', 'h2'); s.session.origin('https://a\0https://b:8\0', 2);
    await tick(6);
    out('priority', attemptOf(() => { const st = adopt(c, c.session.request(list(...GET), 0, 0, 1, true)); return [st.priority(0, 200, false, false), st.priority(0, 5, true, true), st.id()]; }));
    await tick(6);
    out('goaway', s.session.goaway(3, 1, Buffer.from('why')));
    await tick(6);
    out('states', sessionNow(s), '|', sessionNow(c));
    out('request after goaway', attemptOf(() => show(c.session.request(list(...GET), 0))));
    c.session.setGracefulClose(); await tick(6);
    s.gone = c.gone = true; s.session.destroy(0, true); c.session.destroy(0, true); await tick(4); tellCaught();
  },
  async padding() {
    for (const strategy of [0, 1, 2]) {
      const c = end(`padding ${strategy}`, 1, { options: { 4: strategy } });
      settings(c); await tick(2); c.read(frame(4, 0, 0)); await tick(2);
      const st = adopt(c, c.session.request(list(...GET), 0));
      for (const n of [5, 100, 1000]) { const r = new WriteWrap(); r.oncomplete = () => {}; st.writeBuffer(r, keep(Buffer.alloc(n))); await tick(2); }
      c.session.destroy(0, true); await tick(2);
    }
  },
  async wrongFrames() {
    const head = (id, flags = 5, ...more) => frame(1, flags, id, pack(...GET, ...more));
    const cases = {
      'no magic': [Buffer.from('GET / HTTP/1.1\r\n\r\n')],
      'half magic': [MAGIC.subarray(0, 10)],
      'no settings first': [MAGIC, frame(6, 0, 0, Buffer.alloc(8))],
      'data on idle': [...HELLO, frame(0, 0, 1, Buffer.alloc(3))],
      'data on 0': [...HELLO, frame(0, 0, 0, Buffer.alloc(3))],
      'even id': [...HELLO, head(2)],
      'lower id': [...HELLO, head(5), head(3)],
      'twice': [...HELLO, head(1), head(1)],
      'long ping': [...HELLO, frame(6, 0, 0, Buffer.alloc(9))],
      'huge frame': [...HELLO, frame(0, 0, 1, Buffer.alloc(16385))],
      'bad window': [...HELLO, head(1, 4), frame(8, 0, 1, u32(0))],
      'window past': [...HELLO, frame(8, 0, 0, u32(0x7fffffff))],
      'bad settings': [MAGIC, frame(4, 0, 0, Buffer.alloc(5))],
      'bad initial window': [MAGIC, frame(4, 0, 0, Buffer.from([0, 4, 255, 255, 255, 255]))],
      'custom settings': [MAGIC, frame(4, 0, 0, Buffer.from([0x12, 0x34, 0, 0, 0, 9, 0, 3, 0, 0, 0, 7]))],
      'settings answer unasked': [...HELLO, frame(4, 1, 0)],
      'ping answer unasked': [...HELLO, frame(6, 1, 0, Buffer.from('abcdefgh'))],
      'ping': [...HELLO, frame(6, 0, 0, Buffer.from('abcdefgh'))],
      'priority': [...HELLO, head(1, 4), frame(2, 0, 1, Buffer.from([128, 0, 0, 3, 40]))],
      'priority of itself': [...HELLO, frame(2, 0, 1, Buffer.from([0, 0, 0, 1, 40]))],
      'reset': [...HELLO, head(1, 4), frame(3, 0, 1, u32(8))],
      'reset idle': [...HELLO, frame(3, 0, 1, u32(8))],
      'goaway': [...HELLO, frame(7, 0, 0, Buffer.concat([u32(0, 2), Buffer.from('bye')]))],
      'goaway empty': [...HELLO, frame(7, 0, 0, u32(0, 0))],
      'unknown frame': [...HELLO, frame(200, 0, 0, Buffer.alloc(4))],
      'altsvc to server': [...HELLO, frame(10, 0, 0, Buffer.from('\0\x01ah2'))],
      'bad hpack': [...HELLO, frame(1, 5, 1, Buffer.from([255, 255, 255, 255, 255, 255]))],
      'upper case header': [...HELLO, head(1, 5, ['Upper', 'x'])],
      'header with zero': [...HELLO, head(1, 5, ['zero', 'a\0b'])],
      'connection header': [...HELLO, head(1, 5, ['connection', 'close'])],
      'pseudo after': [...HELLO, head(1, 5, ['a', 'b'], [':path', '/'])],
      'no path': [...HELLO, frame(1, 5, 1, pack([':method', 'GET']))],
      'content length wrong': [...HELLO, head(1, 4, ['content-length', '5']), frame(0, 1, 1, Buffer.alloc(2))],
      'never indexed': [...HELLO, head(1, 5, ['authorization', 'x', true], ['b', '\xe9'])],
      'empty value': [...HELLO, head(1, 5, ['e', ''])],
      'same header': [...HELLO, head(1, 5, ['s', '1'], ['s', '2'], ['s', '3'])],
      'many headers': [...HELLO, head(1, 5, ...Array.from({ length: 200 }, (_, i) => [`h${i}`, `${i}`]))],
      'long header': [...HELLO, head(1, 5, ['long', 'y'.repeat(9000)])],
      'continuation': [...HELLO, frame(1, 1, 1, pack(...GET.slice(0, 2))), frame(9, 4, 1, pack(...GET.slice(2)))],
      'continuation missing': [...HELLO, frame(1, 1, 1, pack(...GET)), frame(6, 0, 0, Buffer.alloc(8))],
      'data': [...HELLO, head(1, 4), frame(0, 0, 1, Buffer.from('abc')), frame(0, 8, 1, Buffer.from('\x03defPPP')), frame(0, 1, 1)],
      'trailers': [...HELLO, head(1, 4), frame(0, 0, 1, Buffer.from('abc')), frame(1, 5, 1, pack(['t', 'v']))],
      'data after end': [...HELLO, head(1, 5), frame(0, 0, 1, Buffer.from('abc'))],
      'push from client': [...HELLO, head(1, 4), frame(5, 4, 1, Buffer.concat([u32(2), pack(...GET)]))],
      'many': [...HELLO, ...Array.from({ length: 5 }, (_, i) => head(1 + i * 2, 5))],
    };
    for (const [name, parts] of Object.entries(cases)) {
      out('server reads', name);
      const s = end('server', 0);
      for (const k of [binding.constants.kSessionPriorityListenerCount, binding.constants.kSessionFrameErrorListenerCount]) s.session.fields[k] = 1;
      s.session.fields[binding.constants.kBitfield] = 15;
      settings(s); await tick(2);
      if (parts[1]?.equals(HELLO[1])) { s.read(...parts.splice(0, 2)); await tick(2); }
      s.read(...parts); await tick(4);
      out('  then', sessionNow(s), 'fields', s.session.fields, s.session.hasPendingData());
      s.js.emitEOF(); await tick(1);
      s.session.destroy(0, true); await tick(2); tellCaught();
    }
    // The same bytes, a few at a time.
    for (const step of [1, 7, 30]) {
      const s = end(`server by ${step}`, 0);
      settings(s); await tick(2);
      const all = Buffer.concat(cases.data);
      for (let i = 0; i < all.length; i += step) s.js.readBuffer(all.subarray(i, i + step));
      await tick(4); s.session.destroy(0, true); await tick(2);
    }
  },
  async clientReads() {
    const cases = {
      'altsvc': [frame(10, 0, 0, Buffer.from('\0\x01ah2')), frame(10, 0, 1, Buffer.from('\0\0h3'))],
      'origin': [frame(12, 0, 0, Buffer.from('\0\x09https://a\0\x09https://b'))],
      'origin none': [frame(12, 0, 0)],
      'answer': [frame(1, 5, 1, pack([':status', '204']))],
      'info': [frame(1, 4, 1, pack([':status', '100'])), frame(1, 4, 1, pack([':status', '200'], ['a', 'b'])), frame(0, 1, 1, Buffer.from('x'))],
      'no status': [frame(1, 5, 1, pack(['a', 'b']))],
      'refused': [frame(3, 0, 1, u32(7))],
      'goaway below': [frame(7, 0, 0, u32(0, 0))],
      'push of nothing': [frame(5, 4, 1, Buffer.concat([u32(2), pack(...GET)])), frame(1, 5, 2, pack([':status', '200']))],
      'push odd': [frame(5, 4, 1, Buffer.concat([u32(3), pack(...GET)]))],
    };
    for (const [name, parts] of Object.entries(cases)) {
      out('client reads', name);
      const c = end('client', 1);
      c.session.fields[binding.constants.kBitfield] = 15; c.session.fields[binding.constants.kSessionFrameErrorListenerCount] = 1;
      settings(c); await tick(1);
      const st = adopt(c, c.session.request(list(...GET), 1)); st.readStart(); await tick(3);
      c.read(frame(4, 0, 0), frame(4, 1, 0), ...parts); await tick(4);
      out('  then', sessionNow(c), attemptOf(() => streamNow(st)));
      c.session.destroy(0, true); await tick(2); tellCaught();
    }
  },
  async limits() {
    const head = (id, ...more) => frame(1, 5, id, pack(...GET, ...more));
    for (const [name, options, parts, custom] of [
      ['8 header pairs', { 5: 8 }, [head(1, ['a', '1'], ['b', '1'], ['c', '1'], ['d', '1'], ['e', '1'], ['f', '1'])]],
      ['2 pings', { 6: 2 }, [frame(6, 0, 0, Buffer.alloc(8)), frame(6, 0, 0, Buffer.alloc(8)), frame(6, 0, 0, Buffer.alloc(8))]],
      ['4 settings', { 9: 4 }, [frame(4, 0, 0, Buffer.concat(Array.from({ length: 6 }, () => Buffer.from([0, 3, 0, 0, 0, 9]))))]],
      ['streams kept', { 0: 100, 1: 5, 2: 5000 }, [head(1), frame(3, 0, 1, u32(8)), head(3)]],
      ['session memory', { 8: 1 }, [head(1)]],
      ['strict fields off', { 12: 0 }, [head(1, ['a', ' x '])]],
      ['strict fields on', { 12: 1 }, [head(1, ['a', ' x '])]],
      ['resets', { 10: 1, 11: 2 }, Array.from({ length: 4 }, (_, i) => [head(1 + i * 2), frame(3, 0, 1 + i * 2, u32(8))]).flat()],
    ]) {
      out('limit', name);
      const s = end('server', 0, { options });
      settings(s, { 5: 200 }); await tick(1); s.read(MAGIC, frame(4, 0, 0), frame(4, 1, 0)); await tick(1);
      s.read(...parts); await tick(4);
      out('  then', sessionNow(s), 'fields', s.session.fields);
      s.session.destroy(0, true); await tick(2); tellCaught();
    }
    for (const n of [150, 400]) {
      out('header list of', n);
      const s = end('server', 0); settings(s, { 5: 300 }); await tick(1); s.read(MAGIC, frame(4, 0, 0), frame(4, 1, 0)); await tick(1);
      s.read(head(1, ['l', 'z'.repeat(n)])); await tick(3); s.session.destroy(0, true); await tick(2);
    }
  },
  async waitingWrites() {
    const c = end('client', 1, { hold: true });
    settings(c); await tick(2);
    out('pending', c.session.hasPendingData(), c.requests.length);
    const st = adopt(c, c.session.request(list(...GET), 0));
    const req = new WriteWrap(); req.oncomplete = (...a) => say('  write complete', a[0]);
    st.writeBuffer(req, keep(Buffer.alloc(10))); await tick(3);
    out('held', c.requests.length, c.session.hasPendingData(), c.session.chunksSentSinceLastWrite, c.session.updateChunksSent());
    while (c.requests.length) { c.js.finishWrite(c.requests.shift(), 0); await tick(3); out('one over', c.requests.length); }
    out('graceful'); c.session.setGracefulClose(); await tick(3);
    st.destroy(); await tick(3);
    const more = adopt(c, c.session.request(list(...GET), 0));
    const r2 = new WriteWrap(); r2.oncomplete = (...a) => say('  second write complete', a[0]);
    more.writeBuffer(r2, keep(Buffer.alloc(10))); await tick(2);
    out('failing'); if (c.requests.length) c.js.finishWrite(c.requests.shift(), -32); await tick(3);
    c.session.destroy(8, false); await tick(3);
    while (c.requests.length) { c.js.finishWrite(c.requests.shift(), 0); await tick(3); }
    tellCaught();
    out('refused below');
    const d = end('client', 1); d.refuse = -32; settings(d); await tick(3); d.session.destroy(0, true); await tick(2); tellCaught();
    out('under is gone');
    const f = end('client', 1); settings(f); await tick(2); const s2 = adopt(f, f.session.request(list(...GET), 0));
    const r3 = new WriteWrap(); r3.oncomplete = (...a) => say('  third write complete', a[0]); f.read(frame(4, 0, 0, Buffer.from([0, 4, 0, 0, 0, 0]))); await tick(2);
    s2.writeBuffer(r3, keep(Buffer.alloc(10))); await tick(2);
    f.session.destroy(0, true); await tick(3); tellCaught();
  },
  async throwing() {
    for (const name of ['settings', 'headers', 'close', 'priority', 'goaway', 'ping', 'trailers']) {
      out('throwing in', name);
      const s = end('server', 0);
      s.session.fields[binding.constants.kBitfield] = 15; s.session.fields[binding.constants.kSessionPriorityListenerCount] = 1;
      settings(s); await tick(2);
      s.on[name] = () => { throw new Error(`from ${name}`); };
      if (name === 'trailers') s.on.headers = function(stream) { stream.respond(list([':status', '200']), 2); stream.shutdown(new ShutdownWrap()); };
      attempt('read', () => s.read(...HELLO, frame(1, 4, 1, pack(...GET)), frame(2, 0, 1, Buffer.from([0, 0, 0, 3, 40])), frame(6, 0, 0, Buffer.alloc(8)), frame(3, 0, 1, u32(8)), frame(7, 0, 0, u32(0, 0))));
      await tick(4); tellCaught();
      attempt('destroy', () => s.session.destroy(0, true)); await tick(3); tellCaught();
    }
    const c = end('client', 1); settings(c, {}, () => { throw new Error('from the settings callback'); });
    c.session.ping(Buffer.alloc(8), () => { throw new Error('from the ping callback'); }); await tick(3);
    attempt('settings', () => c.read(frame(4, 0, 0), frame(4, 1, 0))); await tick(2); tellCaught();
    attempt('ping', () => c.read(frame(6, 1, 0, Buffer.alloc(8)))); await tick(2); tellCaught();
    const both = end('client', 1); settings(both, {}, () => { throw new Error('the first'); }); both.session.ping(Buffer.alloc(8), () => { throw new Error('the second'); }); await tick(3);
    attempt('both', () => both.read(frame(4, 0, 0), frame(4, 1, 0), frame(6, 1, 0, Buffer.alloc(8)))); await tick(2); tellCaught(); both.session.destroy(0, true); await tick(2);
    c.session.ping(Buffer.alloc(8), () => { throw new Error('from a cancelled ping'); });
    attempt('destroy', () => c.session.destroy(0, true)); await tick(3); tellCaught();
  },
  async destroyWithin() {
    for (const name of ['settings', 'close', 'ping', 'goaway']) {
      out('destroyed in', name);
      const s = end('server', 0); s.session.fields[binding.constants.kBitfield] = 15; settings(s); await tick(2);
      s.on[name] = function() { s.session.destroy(0, name === 'ping'); };
      s.read(...HELLO, frame(1, 4, 1, pack(...GET)), frame(6, 0, 0, Buffer.alloc(8)), frame(3, 0, 1, u32(8)), frame(7, 0, 0, u32(0, 0)));
      await tick(5); tellCaught();
    }
  },
  async receive() {
    const s = end('server', 0); settings(s); await tick(2);
    attempt('receive', () => s.session.receive(Buffer.concat([...HELLO, frame(1, 5, 1, pack(...GET))])));
    await tick(3); s.session.destroy(0, true); await tick(2); tellCaught();
  },
  async overSockets() {
    const say = [];
    const server = http2.createServer({ settings: { maxConcurrentStreams: 20, customSettings: { 1244: 456 } }, remoteCustomSettings: [1245] });
    server.on('session', (session) => session.on('remoteSettings', (x) => say.push(`server has ${show({ ...x })}`)));
    server.on('stream', (stream, headers, flags) => {
      say.push(`stream ${headers[':path']} ${flags}`);
      if (headers[':path'] === '/file') stream.respondWithFile(__filename, { 'content-type': 'text/plain' }, { offset: 5, length: 40, statCheck(stat, h) { h.sized = '1'; } });
      else if (headers[':path'] === '/large') { stream.respond({ ':status': 200 }); stream.end(Buffer.alloc(300000, 'q')); }
      else if (headers[':path'] === '/trailers') { stream.respond({ ':status': 200 }, { waitForTrailers: true }); stream.on('wantTrailers', () => stream.sendTrailers({ done: 'yes' })); stream.end('t'); }
      else if (headers[':path'] === '/reset') stream.close(http2.constants.NGHTTP2_ENHANCE_YOUR_CALM);
      else if (headers[':path'] === '/fd') { const fd = fs.openSync(__filename); stream.respondWithFD(fd, {}, { length: 100000 }); stream.on('close', () => fs.closeSync(fd)); }
      else stream.pipe(stream.respond() ?? stream);
    });
    await new Promise((resolve) => server.listen(0, resolve));
    const client = http2.connect(`http://localhost:${server.address().port}`, { settings: { customSettings: { 1245: 9 } }, remoteCustomSettings: [1244] });
    client.on('remoteSettings', (x) => say.push(`client has ${show({ ...x })}`));
    await new Promise((resolve) => client.once('remoteSettings', resolve));
    for (const path of ['/file', '/large', '/trailers', '/reset', '/fd', '/echo']) {
      const seen = [];
      const req = client.request({ ':path': path, ':method': path === '/echo' ? 'POST' : 'GET' });
      const hash = crypto.createHash('sha1'); let size = 0;
      req.on('response', (h, flags) => seen.push(`response ${h[':status']} ${h['content-length']} ${h.sized} ${flags}`));
      req.on('trailers', (h, flags) => seen.push(`trailers ${show({ ...h })} ${flags}`));
      req.on('data', (d) => { size += d.length; hash.update(d); }); req.on('error', (e) => seen.push(show(e)));
      if (path === '/echo') { for (let i = 0; i < 40; i++) req.write(Buffer.alloc(5000, i)); req.end('last'); }
      await new Promise((resolve) => req.on('close', resolve));
      say.push(`${path} ${seen.join('; ')} ${size} ${hash.digest('hex').slice(0, 8)} ${req.rstCode} ${show(req.state)}`);
    }
    say.push(`states ${show({ ...client.state, effectiveRecvDataLength: 0, localWindowSize: 0, remoteWindowSize: 0, inflateDynamicTableSize: 0 })}`);
    await new Promise((resolve) => client.ping(Buffer.from('abcdefgh'), (e, time, p) => { say.push(`ping ${e} ${typeof time} ${p}`); resolve(); }));
    await new Promise((resolve) => client.close(resolve)); await new Promise((resolve) => server.close(resolve));
    for (const line of say.sort()) out(line);
  },
  async measured() {
    const { PerformanceObserver } = require('perf_hooks');
    const entries = [];
    const observer = new PerformanceObserver((all) => entries.push(...all.getEntries()));
    observer.observe({ type: 'http2' });
    const server = http2.createServer((req, res) => res.end('measured'));
    await new Promise((resolve) => server.listen(0, resolve));
    const client = http2.connect(`http://localhost:${server.address().port}`);
    const req = client.request({}); req.resume(); await new Promise((resolve) => req.on('close', resolve));
    await new Promise((resolve) => client.close(resolve)); await new Promise((resolve) => server.close(resolve));
    for (let i = 0; i < 100 && entries.length < 4; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    const timed = /^(timeTo|streamAverage|pingRTT)/;
    for (const line of entries.map((e) => `${e.name} ${e.entryType} ${e.duration >= 0} ${Object.keys(e.detail).map((k) => `${k}=${timed.test(k) ? typeof e.detail[k] : show(e.detail[k])}`)}`).sort()) out(line);
    observer.disconnect();
  },
};
const attemptOf = (f) => { try { return f(); } catch (e) { return `throws ${show(e)}`; } };

(async () => {
  for (const [name, step] of Object.entries(steps)) {
    if (process.argv[2] && process.argv[2] !== name) continue;
    out(`== ${name}`);
    await Promise.race([step(), new Promise((resolve) => setTimeout(() => { out('no end'); resolve(); }, 15000).unref())]);
    tellCaught();
    if (process.env.EACH) { console.log(lines.splice(0).join('\n')); }
  }
  console.log(lines.join('\n'));
  setTimeout(() => process.exit(), 5000).unref();
})();
