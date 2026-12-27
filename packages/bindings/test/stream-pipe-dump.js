// A pipe between two streams (StreamPipe), printed so that two runtimes' outputs can be compared: its prototype and
// links, what it asks of its source and its sink and in which order, back-pressure, the end, errors on either side,
// unpipe() in each state, its own async resource, and pipes between sockets and streams in JavaScript.
// Run with --expose-internals.
'use strict';
const { internalBinding } = require('internal/test/binding');
const async_hooks = require('async_hooks');
const { JSStream } = internalBinding('js_stream');
const { StreamPipe } = internalBinding('stream_pipe');
const { WriteWrap, streamBaseState } = internalBinding('stream_wrap');
const { TCP, TCPConnectWrap, constants: TcpConstants } = internalBinding('tcp_wrap');

const lines = [];
const out = (...a) => lines.push(a.map((x) => (typeof x === 'string' ? x : show(x))).join(' '));
function show(v) {
  if (typeof v === 'function') return `[function ${v.name}]`;
  if (v instanceof Error) return `${v.name}: ${v.message}`;
  if (v === undefined) return 'undefined';
  if (v instanceof ArrayBuffer) return `ArrayBuffer(${Buffer.from(v).toString('latin1')})`;
  if (Array.isArray(v)) return `[${v.map(show).join(', ')}]`;
  try { return JSON.stringify(v); } catch { return String(v); }
}
const attempt = (label, f) => { try { out(label, f()); } catch (e) { out(label, 'throws', e); } };
const tick = () => new Promise((resolve) => setImmediate(resolve));

const own = [process.stdin, process.stdout, process.stderr].length;
const held = [];
const ids = [];
const events = [];
const named = (id) => { const at = ids.indexOf(id); return at === -1 ? (id === -1 ? '-1' : id === 0 ? '0' : 'another') : `#${at}`; };
async_hooks.createHook({
  init(id, type, trigger, resource) {
    if (!/^(JSSTREAM|STREAMPIPE|WRITEWRAP|SHUTDOWNWRAP)$/.test(type)) return;
    ids.push(id);
    held.push(resource);
    events.push(`init ${type} ${named(id)} by ${trigger === async_hooks.executionAsyncId() ? 'here' : named(trigger)}`);
  },
  before(id) { if (ids.includes(id)) events.push(`before ${named(id)}`); },
  after(id) { if (ids.includes(id)) events.push(`after ${named(id)}`); },
}).enable();
const told = () => events.splice(0);
const where = () => `in ${named(async_hooks.executionAsyncId())} by ${named(async_hooks.triggerAsyncId())}`;
process.on('uncaughtException', (e) => out('CAUGHT', e));

const log = [];
const logged = () => log.splice(0);
// A stream in JavaScript whose functions note their calls and answer `answers`.
function stream(name, answers = {}) {
  const h = new JSStream();
  h.name = name;
  h.requests = [];
  h.onreadstart = () => { log.push(`${name}.readStart`); return answers.readStart || 0; };
  h.onreadstop = () => { log.push(`${name}.readStop`); return answers.readStop || 0; };
  h.onshutdown = (req) => { log.push(`${name}.shutdown ${req.constructor.name} ${typeof req.oncomplete}`); h.ending = req; return answers.shutdown || 0; };
  h.onwrite = (req, bufs) => { log.push(`${name}.write ${req.constructor.name} ${bufs.map((b) => b.length > 20 ? b.length : b.toString()).join('+')}`); if (!answers.write) h.requests.push(req); return answers.write || 0; };
  h.onread = (buffer) => { log.push(`${name}.onread ${streamBaseState[0]} ${show(buffer)}`); };
  return h;
}
const links = (p, a, b) => [p.source === a, p.sink === b, a.pipeTarget === p, b.pipeSource === p, p.source === null, p.sink === null, a.pipeTarget === null, b.pipeSource === null].map(Number).join('');
function piped(source, sink) {
  const p = new StreamPipe(source, sink);
  p.onunpipe = function(...args) { log.push(`onunpipe ${this === p} ${args.length} ${where()} ${links(p, source, sink)}`); };
  p.oncomplete = function(...args) { log.push(`oncomplete ${this === p} ${args.length} ${where()} ${p.isClosed()} ${p.pendingWrites()}`); };
  return p;
}
const state = (p) => [p.isClosed(), p.pendingWrites()];

async function main() {
  out('binding', Object.keys(internalBinding('stream_pipe')));
  let proto = StreamPipe.prototype;
  for (let depth = 0; proto && proto !== Object.prototype; depth++) {
    out(` ${depth}`, Reflect.ownKeys(proto).map((k) => { const d = Object.getOwnPropertyDescriptor(proto, k); return `${String(k)}:${d.writable ? 'w' : ''}${d.enumerable ? 'e' : ''}${d.configurable ? 'c' : ''}:${typeof d.value === 'function' ? d.value.length : typeof d.value}`; }));
    proto = Object.getPrototypeOf(proto);
  }
  {
    const a = stream('a');
    const b = stream('b');
    told();
    const p = new StreamPipe(a, b);
    out('made', Object.keys(p), Object.keys(a).slice(-2), Object.keys(b).slice(-2), links(p, a, b), state(p), named(p.getAsyncId()), p.getProviderType(), told(), logged());
    attempt(' unpipe before start', () => [p.unpipe(), state(p), logged()]);
    await tick();
    out(' later', links(p, a, b), logged());
    p.start();
    p.unpipe();
    await tick();
    out(' started and unpiped', links(p, a, b), state(p), logged());
    told();
  }
  // A whole run: reads, a write at a time, and the end.
  {
    const a = stream('a');
    const b = stream('b');
    const p = piped(a, b);
    told();
    attempt('start', () => [p.start(), state(p), logged(), told()]);
    attempt(' data', () => [a.readBuffer(Buffer.from('one')), state(p), logged(), told()]);
    attempt(' written', () => [b.finishWrite(b.requests.shift(), 0), state(p), logged(), told()]);
    attempt(' more', () => [a.readBuffer(Buffer.from('two')), state(p), logged()]);
    attempt(' the end while it writes', () => [a.emitEOF(), state(p), logged()]);
    attempt(' written', () => [b.finishWrite(b.requests.shift(), 0), state(p), logged(), links(p, a, b)]);
    told();
    await tick();
    out(' later', links(p, a, b), logged(), told());
    attempt(' shut down', () => [b.finishShutdown(b.ending, 0), logged()]);
    attempt(' unpipe again', () => [p.unpipe(), logged()]);
    a.readBuffer(Buffer.from('after'));
    b.readBuffer(Buffer.from('after'));
    out(' reads after', logged());
  }
  // The end with nothing to write.
  {
    const a = stream('a');
    const b = stream('b');
    const p = piped(a, b);
    p.start();
    logged();
    attempt('the end at once', () => [a.emitEOF(), state(p), logged()]);
    await tick();
    out(' later', links(p, a, b), logged());
  }
  // A large read comes in the pieces that the pipe wants.
  {
    const a = stream('a', {});
    const b = stream('b', { write: 0 });
    const p = piped(a, b);
    p.start();
    logged();
    attempt('large', () => [a.readBuffer(Buffer.alloc(65536, 'x')), state(p), logged()]);
    p.unpipe();
    attempt(' unpipe while it writes', () => [state(p), logged(), links(p, a, b)]);
    await tick();
    out(' later', links(p, a, b), logged(), state(p));
    told();
    attempt(' written', () => [b.finishWrite(b.requests.shift(), 0), state(p), logged(), told()]);
    b.readBuffer(Buffer.from('mine'));
    out(' sink reads', logged());
  }
  // The sink fails the write, or refuses the shutdown.
  {
    const a = stream('a');
    const b = stream('b');
    const p = piped(a, b);
    p.start();
    a.readBuffer(Buffer.from('one'));
    logged();
    const r = b.requests.shift();
    r.oncomplete = function(status, handle) { log.push(`the request ${status} ${handle === b} ${where()}`); };
    attempt('write fails', () => [b.finishWrite(r, -32), state(p), logged()]);
    await tick();
    out(' later', links(p, a, b), logged());
  }
  {
    const a = stream('a');
    const b = stream('b', { shutdown: -107 });
    const p = piped(a, b);
    p.start();
    logged();
    attempt('shutdown refused', () => [a.emitEOF(), state(p), logged()]);
    await tick();
    out(' later', logged());
  }
  // The source will not start.
  {
    const a = stream('a', { readStart: -5 });
    const b = stream('b');
    const p = piped(a, b);
    attempt('readStart refused', () => [p.start(), state(p), logged()]);
    await tick();
    out(' later', links(p, a, b), logged());
    p.unpipe();
    await tick();
    out(' unpiped', links(p, a, b), logged());
  }
  // onunpipe: missing, and one that throws.
  {
    const a = stream('a');
    const b = stream('b');
    const p = new StreamPipe(a, b);
    p.start();
    p.unpipe();
    await tick();
    out('no onunpipe', links(p, a, b));
    const q = piped(stream('c'), stream('d'));
    q.onunpipe = () => { process.nextTick(() => log.push('a tick')); throw new Error('from onunpipe'); };
    q.start();
    logged();
    q.unpipe();
    process.nextTick(() => log.push('the tick after unpipe'));
    await tick();
    await tick();
    out('onunpipe throws', logged(), q.source === null, q.sink === null);
  }
  // Restarted after unpipe is not a pipe any more; two started at once.
  {
    const a = stream('a');
    const b = stream('b');
    const c = stream('c');
    const first = piped(a, b);
    const second = piped(a, c);
    first.start();
    second.start();
    logged();
    attempt('two of one source', () => [a.readBuffer(Buffer.from('x')), state(first), state(second), logged()]);
    second.unpipe();
    logged();
    attempt(' one unpiped', () => [a.readBuffer(Buffer.from('y')), state(first), state(second), logged()]);
    b.finishWrite(b.requests.shift(), 0);
    c.finishWrite(c.requests.shift(), 0);
    first.unpipe();
    await tick();
    out(' both', state(first), state(second), logged());
  }
  // Between sockets.
  {
    const server = new TCP(TcpConstants.SERVER);
    server.bind('127.0.0.1', 0);
    server.listen(8);
    const at = {};
    server.getsockname(at);
    const connect = () => new Promise((resolve) => {
      const client = new TCP(TcpConstants.SOCKET);
      let peer;
      let done = 0;
      const both = () => { if (++done === 2) resolve({ client, peer }); };
      server.onconnection = (status, handle) => { peer = handle; both(); };
      const req = new TCPConnectWrap();
      req.oncomplete = both;
      client.connect(req, '127.0.0.1', at.port);
    });
    const from = await connect();
    const to = await connect();
    const p = new StreamPipe(from.peer, to.client);
    let unpiped = 0;
    p.onunpipe = () => { unpiped++; };
    p.start();
    const got = [];
    const over = new Promise((resolve) => {
      to.peer.onread = (buffer) => { if (streamBaseState[0] > 0) got.push(Buffer.from(buffer)); else resolve(streamBaseState[0]); };
    });
    to.peer.readStart();
    from.peer.onread = () => { log.push(`source onread ${streamBaseState[0]}`); };
    const data = Buffer.alloc(3 << 20);
    for (let i = 0; i < data.length; i += 4) data.writeUInt32LE(i, i);
    const req = new WriteWrap();
    req.oncomplete = () => { from.client.close(); };
    if (from.client.writeBuffer(req, data) !== 0 || !streamBaseState[3]) from.client.close();
    const end = await over;
    const all = Buffer.concat(got);
    await tick();
    await tick();
    out('sockets', all.equals(data), all.length, end, unpiped, state(p), logged(), p.source, p.sink, from.peer.bytesRead === data.length, to.client.bytesWritten === data.length);
    // Closing the sink of a pipe that runs.
    for (const side of ['sink']) {
      const x = await connect();
      const y = await connect();
      const q = new StreamPipe(x.peer, y.client);
      q.onunpipe = () => { log.push('onunpipe'); };
      q.start();
      x.peer.onread = () => { log.push(`source onread ${streamBaseState[0]}`); };
      const closing = y.client;
      await new Promise((resolve) => closing.close(() => { log.push('closed'); resolve(); }));
      await tick();
      await tick();
      out(`the ${side} closed`, logged(), state(q), q.source, q.sink);
      for (const h of [x.client, x.peer, y.client, y.peer]) h.close();
    }
    for (const h of [from.peer, to.client, to.peer, server]) h.close();
  }
}

main().then(() => { console.log(lines.join('\n')); }, (e) => { console.log(lines.join('\n')); console.log('FAILED', e.stack); process.exitCode = 1; });
