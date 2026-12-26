// What internalBinding('stream_wrap') gives, printed so that two runtimes' outputs can be compared: the binding's
// shape, a WriteWrap and a ShutdownWrap before, during and after a request, what a write leaves in streamBaseState
// when it finishes at once and when it waits, each string encoding's bytes, writev's chunks, what oncomplete gets,
// a shutdown, writes that fail, a close under a write that waits, the async hooks of the requests, and net over it.
// Run with --expose-internals.
'use strict';
const { internalBinding } = require('internal/test/binding');
const async_hooks = require('async_hooks');
const net = require('net');

const binding = internalBinding('stream_wrap');
const { WriteWrap, ShutdownWrap, kReadBytesOrError, kArrayBufferOffset, kBytesWritten, kLastWriteWasAsync, streamBaseState } = binding;
const { TCP, TCPConnectWrap } = internalBinding('tcp_wrap');
const { Pipe } = internalBinding('pipe_wrap');
const { Providers } = internalBinding('async_wrap');
const { async_id_symbol, trigger_async_id_symbol } = internalBinding('symbols');

const lines = [];
const out = (...a) => { lines.push(a.map((x) => typeof x === 'string' ? x : show(x)).join(' ')); if (process.env.STREAM_DUMP_LIVE) process._rawDebug(lines[lines.length - 1].slice(0, 300)); };
function show(v) {
  if (typeof v === 'function') return `[function ${v.name}]`;
  if (Buffer.isBuffer(v)) return `<Buffer ${v.toString('hex')}>`;
  if (v instanceof Error) return `${v.name}: ${v.message}${v.code ? ` [${v.code}]` : ''}`;
  if (v === undefined) return 'undefined';
  try { return JSON.stringify(v, (key, value) => (value === undefined ? 'undefined' : value)); } catch { return String(v); }
}
const desc = (o, k) => {
  const x = Object.getOwnPropertyDescriptor(o, k);
  const flags = `${x.writable ? 'w' : ''}${x.enumerable ? 'e' : ''}${x.configurable ? 'c' : ''}`;
  if (!('value' in x)) return `get:${typeof x.get}:set:${typeof x.set}:${flags}`;
  const v = x.value;
  return `${v === null ? 'null' : typeof v}:${flags}${typeof v === 'function' ? `:${v.name}/${v.length}` : typeof v === 'number' || typeof v === 'boolean' ? `=${v}` : ''}`;
};
const keys = (o) => Reflect.ownKeys(o).map((k) => `${String(k)}(${desc(o, k)})`).join(' ');
// An object's own keys, but for the two ids that Edge.js's async hooks keep on a resource.
const own = (o) => Reflect.ownKeys(o).filter((k) => k !== async_id_symbol && k !== trigger_async_id_symbol).map((k) => `${String(k)}(${desc(o, k)})`).join(' ');
const tick = () => new Promise((resolve) => setImmediate(resolve));
const later = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};
const state = () => `bytes ${streamBaseState[kBytesWritten]} async ${streamBaseState[kLastWriteWasAsync]}`;
const about = (req) => `id ${req.getAsyncId() > 0 ? 'set' : req.getAsyncId()} provider ${req.getProviderType()}`;

// The async hooks of streams and their requests, each resource named by the order it was made in.
const events = [];
const ids = [];
const named = (id) => (ids.includes(id) ? `#${ids.indexOf(id)}` : 'another');
let watching = false;
async_hooks.createHook({
  init(id, type, trigger, resource) {
    if (!watching || !/^(TCP|PIPE|WRITE|SHUTDOWN)/.test(type)) return;
    ids.push(id);
    events.push(`init ${type} ${named(id)} by ${named(trigger)} ${resource.constructor.name}`);
  },
  before(id) { if (ids.includes(id)) events.push(`before ${named(id)}`); },
  after(id) { if (ids.includes(id)) events.push(`after ${named(id)}`); },
  destroy(id) { if (ids.includes(id)) events.push(`destroy ${named(id)}`); },
}).enable();
const seen = () => events.splice(0).join(', ');

// A server, a client connected to it, and the server's end of the connection.
async function pair() {
  const server = new TCP(1);
  server.bind('127.0.0.1', 0);
  server.listen(8);
  const name = {};
  server.getsockname(name);
  const arrived = later();
  server.onconnection = (status, handle) => arrived.resolve(handle);
  const client = new TCP(0);
  const req = new TCPConnectWrap();
  const connected = later();
  req.oncomplete = connected.resolve;
  client.connect(req, '127.0.0.1', name.port);
  await connected.promise;
  const peer = await arrived.promise;
  await tick();
  return { server, client, peer };
}

// What the peer reads, as one buffer, once `length` bytes have come or the stream has ended.
function reading(peer, length) {
  const done = later();
  const chunks = [];
  let total = 0;
  let ended = null;
  peer.onread = (buffer) => {
    const nread = streamBaseState[kReadBytesOrError];
    if (buffer) {
      chunks.push(Buffer.from(buffer, streamBaseState[kArrayBufferOffset], nread));
      total += nread;
    } else {
      ended = nread;
    }
    if (total >= length || ended !== null) done.resolve({ bytes: Buffer.concat(chunks), ended });
  };
  peer.readStart();
  return done.promise;
}
// What the peer reads of a write that finished at once: as many bytes as the stream says it wrote.
async function written(peer, answer) {
  const count = streamBaseState[kBytesWritten];
  if (answer !== 0 || count === 0 || streamBaseState[kLastWriteWasAsync] !== 0) return Buffer.alloc(0);
  const { bytes } = await reading(peer, count);
  peer.readStop();
  return bytes;
}
const close = (...handles) => Promise.all(handles.map((handle) => new Promise((resolve) => handle.close(resolve))));

(async () => {
  out('--- shape');
  out('binding', keys(binding));
  for (const C of [WriteWrap, ShutdownWrap]) {
    out(C.name, C.length, ['length', 'name', 'prototype'].map((k) => desc(C, k)));
    out(C.name, 'prototype', keys(C.prototype));
    const parent = Object.getPrototypeOf(C.prototype);
    out(C.name, 'under', parent.constructor.name, keys(parent), Object.getPrototypeOf(parent) === Object.prototype);
  }
  out('one AsyncWrap', Object.getPrototypeOf(WriteWrap.prototype) === Object.getPrototypeOf(ShutdownWrap.prototype),
      Object.getPrototypeOf(WriteWrap.prototype) === Object.getPrototypeOf(TCPConnectWrap.prototype),
      Object.getPrototypeOf(WriteWrap.prototype) === Object.getPrototypeOf(Object.getPrototypeOf(Object.getPrototypeOf(TCP.prototype))));
  out('state', Object.prototype.toString.call(streamBaseState), streamBaseState.length, streamBaseState.byteOffset,
      streamBaseState.buffer.byteLength, Object.prototype.toString.call(streamBaseState.buffer),
      internalBinding('stream_wrap') === binding, internalBinding('stream_wrap').streamBaseState === streamBaseState);
  out('providers', Providers.WRITEWRAP, Providers.SHUTDOWNWRAP);

  out('--- fresh');
  {
    const w = new WriteWrap();
    const s = new ShutdownWrap();
    out('WriteWrap', own(w), about(w), Object.getPrototypeOf(w) === WriteWrap.prototype, String(w));
    out('ShutdownWrap', own(s), about(s), Object.getPrototypeOf(s) === ShutdownWrap.prototype);
    out('asyncReset', show(w.asyncReset({})), show(s.asyncReset({})), about(w), about(s));
    out('with arguments', own(new WriteWrap(1, 2)), own(new ShutdownWrap('a')));
    const sub = new (class extends WriteWrap {})();
    out('subclass', own(sub), about(sub), sub instanceof WriteWrap);
  }

  out('--- writes that finish at once');
  {
    const { server, client, peer } = await pair();
    watching = true;
    const cases = [
      ['buffer', (req) => client.writeBuffer(req, Buffer.from('abc'))],
      ['Uint8Array', (req) => client.writeBuffer(req, new Uint8Array([1, 2, 3, 4]))],
      ['a view of part', (req) => client.writeBuffer(req, Buffer.from('0123456789').subarray(2, 5))],
      ['utf8', (req) => client.writeUtf8String(req, 'a\u00e9\u20ac\u{1f600}\ud800b')],
      ['latin1', (req) => client.writeLatin1String(req, 'a\u00e9\u20ac\u{1f600}')],
      ['ascii', (req) => client.writeAsciiString(req, 'a\u00e9\u20ac')],
      ['ucs2', (req) => client.writeUcs2String(req, 'a\u00e9\u20ac\u{1f600}\ud800')],
      ['utf8 of 20000', (req) => client.writeUtf8String(req, '\u00e9'.repeat(20000))],
      ['latin1 of 20000', (req) => client.writeLatin1String(req, 'x'.repeat(20000))],
      ['ucs2 of 20000', (req) => client.writeUcs2String(req, 'y'.repeat(20000))],
    ];
    for (const [label, write] of cases) {
      const req = new WriteWrap();
      const answer = write(req);
      const said = state();
      const bytes = await written(peer, answer);
      out(label, answer, said, own(req), about(req), bytes.length,
          bytes.length > 40 ? `${bytes.subarray(0, 6).toString('hex')}..${bytes.subarray(-4).toString('hex')}` : bytes.toString('hex'), seen());
    }
    for (const [label, write] of [
      ['empty buffer', (req) => client.writeBuffer(req, Buffer.alloc(0))],
      ['empty string', (req) => client.writeUtf8String(req, '')],
      ['empty ucs2', (req) => client.writeUcs2String(req, '')],
      ['a plain object for a request', () => client.writeBuffer({}, Buffer.from('q'))],
      ['a function for a request', () => client.writeUtf8String(() => {}, 'q')],
      ['a ShutdownWrap for a request', () => client.writeLatin1String(new ShutdownWrap(), 'q')],
    ]) {
      const req = new WriteWrap();
      const answer = write(req);
      out(label, answer, state(), own(req), about(req));
      await tick();
      out(label, 'later', about(req), seen());
    }
    await reading(peer, 3);
    peer.readStop();

    out('--- writev that finishes at once');
    for (const [label, chunks, all] of [
      ['buffers', [Buffer.from('ab'), new Uint8Array([99]), Buffer.alloc(0), Buffer.from('de')], true],
      ['strings', ['a', 'utf8', '\u00e9', 'latin1', '\u00e9', 'utf8', 'hi', 'ucs2', 'YWJj', 'base64', '6465', 'hex', 'x\u00e9', 'ascii', Buffer.from('!'), 'buffer'], false],
      ['other encodings', ['\u00e9', 'binary', 'f', 'utf16le', 'g', 'ucs-2', 'YWI', 'base64url', '\u00e9', 'UTF-8', '\u00e9', 'nothing', '\u00e9', undefined, '\u20ac', 'nothing', '\u20ac', 7, 'k', null], false],
      ['an odd count', ['a', 'utf8', 'b'], false],
      ['a number for a string', [12, 'utf8', null, 'latin1'], false],
    ]) {
      const req = new WriteWrap();
      const answer = client.writev(req, chunks, all);
      const said = state();
      const bytes = await written(peer, answer);
      out(label, answer, said, own(req), about(req), bytes.toString('hex'), seen());
    }

    out('--- a write that waits');
    const big = Buffer.alloc(8 << 20, 'x');
    {
      const req = new WriteWrap();
      const done = later();
      req.oncomplete = function(status, handle, error) {
        done.resolve([this === req, status, handle === client, show(error), arguments.length, about(req),
                      async_hooks.executionAsyncId() === req.getAsyncId(), async_hooks.triggerAsyncId() === client.getAsyncId(),
                      async_hooks.executionAsyncResource() === req]);
      };
      out('writeBuffer', client.writeBuffer(req, big), state(), own(req), about(req), client.writeQueueSize > 0, seen());
      const { bytes } = await reading(peer, big.length);
      peer.readStop();
      out('read', bytes.length, bytes.equals(big));
      out('oncomplete', await done.promise);
      out('at once after', about(req));
      await tick();
      out('later', about(req), own(req), seen());

      // The object is a request again.
      const again = later();
      req.oncomplete = (status) => again.resolve(status);
      out('again', client.writeBuffer(req, big), state(), about(req), seen());
      await reading(peer, big.length);
      peer.readStop();
      out('again oncomplete', await again.promise, about(req));
      await tick();
      out('again later', about(req), seen());
    }
    {
      const req = new WriteWrap();
      const done = later();
      req.oncomplete = (status) => done.resolve(status);
      const text = 'z\u00e9'.repeat(3 << 20);
      out('writeUtf8String', client.writeUtf8String(req, text), state(), own(req), about(req), seen());
      const { bytes } = await reading(peer, 9 << 20);
      peer.readStop();
      out('read', bytes.length, bytes.equals(Buffer.from(text)), await done.promise);
      await tick();
      out('later', about(req), seen());
    }
    {
      const req = new WriteWrap();
      const done = later();
      req.oncomplete = (status, handle, error) => done.resolve([status, handle === client, show(error)]);
      out('writev', client.writev(req, ['a', 'utf8', big, 'buffer', '\u00e9', 'latin1'], false), state(), own(req), about(req), seen());
      const { bytes } = await reading(peer, big.length + 2);
      peer.readStop();
      out('read', bytes.length, bytes[0], bytes[1], bytes[bytes.length - 1], await done.promise);
      await tick();
      out('later', about(req), seen());
    }
    {
      const req = new WriteWrap();
      const done = later();
      req.oncomplete = (status) => done.resolve(status);
      out('writev of buffers', client.writev(req, [Buffer.from('ab'), big, Buffer.from('c')], true), state(), about(req), seen());
      const { bytes } = await reading(peer, big.length + 3);
      peer.readStop();
      out('read', bytes.length, bytes.subarray(0, 3).toString(), bytes.subarray(-2).toString(), await done.promise);
      await tick();
      out('later', about(req), seen());
    }
    {
      // No oncomplete: the request ends all the same.
      const req = new WriteWrap();
      out('no oncomplete', client.writeBuffer(req, big), state(), about(req), seen());
      await reading(peer, big.length);
      peer.readStop();
      await tick();
      await tick();
      out('later', about(req), own(req), seen());
    }
    {
      // Two that wait at once, and what oncomplete throws.
      const first = new WriteWrap();
      const second = new WriteWrap();
      const order = [];
      const done = later();
      first.oncomplete = (status) => { order.push(`first ${status}`); };
      second.oncomplete = (status) => { order.push(`second ${status}`); done.resolve(); };
      out('two', client.writeBuffer(first, big), state(), client.writeLatin1String(second, 'tail'), state(), about(first), about(second), seen());
      const { bytes } = await reading(peer, big.length + 4);
      peer.readStop();
      await done.promise;
      await tick();
      out('two done', bytes.length, bytes.subarray(-4).toString(), order, about(first), about(second), seen());
    }

    {
      // What oncomplete throws goes to the process, and the request ends all the same.
      const req = new WriteWrap();
      const thrown = later();
      process.once('uncaughtException', (error) => thrown.resolve(`${error.message} ${about(req)}`));
      req.oncomplete = () => { throw new Error('from oncomplete'); };
      out('one that throws', client.writeBuffer(req, big), state(), about(req), client.bytesWritten, seen());
      await reading(peer, big.length);
      peer.readStop();
      out('thrown', await thrown.promise);
      await tick();
      out('later', about(req), seen());
    }

    out('--- shutdown');
    {
      const req = new ShutdownWrap();
      const done = later();
      req.oncomplete = function(status, handle, error) {
        done.resolve([this === req, status, handle === client, show(error), arguments.length, about(req),
                      async_hooks.executionAsyncId() === req.getAsyncId(), async_hooks.triggerAsyncId() === client.getAsyncId()]);
      };
      const ended = reading(peer, 1);
      out('shutdown', client.shutdown(req), own(req), about(req), seen());
      out('oncomplete', await done.promise);
      out('the peer', (await ended).ended);
      peer.readStop();
      await tick();
      out('later', about(req), seen());

      const after = new WriteWrap();
      const before = client.bytesWritten;
      out('write after it', client.writeUtf8String(after, 'x'), state(), own(after), about(after), client.bytesWritten - before);
      out('a longer string after it', client.writeUtf8String(after, 'x'.repeat(6000)), state(), client.bytesWritten - before,
          client.writeLatin1String(after, 'x'.repeat(16384)), client.bytesWritten - before, client.writeLatin1String(after, 'x'.repeat(16385)), client.bytesWritten - before,
          client.writeUcs2String(after, 'x'.repeat(8192)), client.bytesWritten - before, client.writeUcs2String(after, 'x'.repeat(8193)), client.bytesWritten - before);
      out('a buffer and chunks after it', client.writeBuffer(after, Buffer.from('xy')), state(), client.bytesWritten - before,
          client.writev(after, ['abc', 'utf8'], false), state(), client.bytesWritten - before);
      const big2 = new WriteWrap();
      out('a big write after it', client.writeBuffer(big2, big), state(), own(big2), about(big2), client.bytesWritten - before);
      const twice = new ShutdownWrap();
      out('shutdown again', client.shutdown(twice), own(twice), about(twice));
      const asWrite = new WriteWrap();
      out('a WriteWrap for a shutdown', peer.shutdown(asWrite), own(asWrite), about(asWrite));
      await tick();
      await tick();
      out('later', about(after), about(big2), about(twice), about(asWrite), seen());
    }
    await close(client, peer, server);
    await tick();
    seen();
  }

  out('--- a close under a write that waits');
  {
    const { server, client, peer } = await pair();
    const order = [];
    const req = new WriteWrap();
    const done = later();
    req.oncomplete = (status, handle) => { order.push(`oncomplete ${status} ${handle === client} ${about(req)}`); done.resolve(); };
    out('write', client.writeBuffer(req, Buffer.alloc(8 << 20)), state(), about(req));
    const sreq = new ShutdownWrap();
    const sdone = later();
    sreq.oncomplete = (status) => { order.push(`shutdown ${status}`); sdone.resolve(); };
    out('shutdown behind it', client.shutdown(sreq), about(sreq));
    client.close(() => order.push('closed'));
    await done.promise;
    await sdone.promise;
    await tick();
    await tick();
    out('order', order, about(req), about(sreq), own(req), own(sreq));
    await close(peer, server);
    await tick();
    out('hooks', seen());
  }

  out('--- handles that cannot write');
  {
    const fresh = new TCP(0);
    const req = new WriteWrap();
    out('not connected', fresh.writeBuffer(req, Buffer.from('x')), state(), own(req), about(req));
    const sreq = new ShutdownWrap();
    out('shutdown not connected', fresh.shutdown(sreq), own(sreq), about(sreq));
    const server = new TCP(1);
    server.bind('127.0.0.1', 0);
    server.listen(1);
    out('a server', server.writeUtf8String(new WriteWrap(), 'x'), state(), server.writev(new WriteWrap(), [Buffer.from('x')], true), state());
    const pipe = new Pipe(0);
    out('a pipe not connected', pipe.writeLatin1String(new WriteWrap(), 'x'), state(), pipe.shutdown(new ShutdownWrap()));
    await close(fresh, server, pipe);
    out('closed', fresh.writeBuffer(new WriteWrap(), Buffer.from('x')), fresh.shutdown(new ShutdownWrap()), fresh.writev(new WriteWrap(), [], true));
    await tick();
    out('hooks', seen());
  }
  watching = false;

  out('--- net over it');
  {
    const types = [];
    const hook = async_hooks.createHook({
      init(id, type, trigger, resource) { if (/WRITE|SHUTDOWN/.test(type)) types.push(`${type} ${resource.constructor.name}`); },
    }).enable();
    const server = net.createServer((socket) => {
      let total = 0;
      socket.on('data', (chunk) => { total += chunk.length; });
      socket.on('end', () => socket.end(String(total)));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const socket = net.connect(server.address().port, '127.0.0.1');
    await new Promise((resolve) => socket.on('connect', resolve));
    const flushed = later();
    out('write', socket.write(Buffer.alloc(4 << 20, 'n'), () => flushed.resolve()), socket.writableLength > 0);
    socket.cork();
    socket.write('a');
    socket.write('\u00e9', 'latin1');
    socket.write(Buffer.from('c'));
    socket.uncork();
    await flushed.promise;
    let answer = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => { answer += chunk; });
    const ended = new Promise((resolve) => socket.on('close', resolve));
    socket.end('bye');
    await ended;
    out('answer', answer, socket.bytesWritten, socket.bytesRead);
    await new Promise((resolve) => server.close(resolve));
    await tick();
    hook.disable();
    out('requests', [...new Set(types)].sort());
  }

  console.log(lines.join('\n'));
})().catch((error) => {
  console.log(lines.join('\n'));
  console.log('FAILED', error && error.stack);
  process.exitCode = 1;
});
