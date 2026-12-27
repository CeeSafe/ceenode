// What a libuv stream handle reads, printed so that two runtimes' outputs can be compared: readStart and readStop,
// what onread is given and what it leaves in streamBaseState, bytesRead, reads larger than one buffer, the end and an
// error, the async context of onread, an onread that throws or closes, a buffer of the user's (useUserBuffer), a
// request whose oncomplete is no function, handles that arrive over a pipe made for IPC, and net over it.
// Run with --expose-internals.
'use strict';
const { internalBinding } = require('internal/test/binding');
const async_hooks = require('async_hooks');
const net = require('net');
const os = require('os');
const path = require('path');

const { WriteWrap, ShutdownWrap, kReadBytesOrError, kArrayBufferOffset, kLastWriteWasAsync, streamBaseState } = internalBinding('stream_wrap');
const { TCP, TCPConnectWrap } = internalBinding('tcp_wrap');
const { Pipe, constants: PipeConstants } = internalBinding('pipe_wrap');
const { UDP } = internalBinding('udp_wrap');
const { Process } = internalBinding('process_wrap');

// The other end of the pipe made for IPC: it sends a TCP server, a UDP socket, a pipe and a message with no handle,
// each once the one before is answered, and goes when the pipe ends.
if (process.env.STREAM_READ_CHILD) {
  const channel = new Pipe(PipeConstants.IPC);
  channel.open(3);
  const tcp = new TCP(1);
  tcp.bind('127.0.0.1', 0);
  const tcpName = {};
  tcp.getsockname(tcpName);
  const udp = new UDP();
  udp.bind('127.0.0.1', 0, 0);
  const udpName = {};
  udp.getsockname(udpName);
  const pipe = new Pipe(PipeConstants.SOCKET);
  const file = path.join(os.tmpdir(), `stream-read-${process.pid}.sock`);
  pipe.bind(file);
  require('fs').unlinkSync(file);
  const queue = [[`tcp:${tcpName.port}`, tcp], [`udp:${udpName.port}`, udp], ['pipe', pipe], ['none', undefined]];
  const next = () => {
    const item = queue.shift();
    if (!item) return;
    const req = new WriteWrap();
    req.oncomplete = () => {};
    const error = item[1] ? channel.writeUtf8String(req, item[0], item[1]) : channel.writeUtf8String(req, item[0]);
    if (error) process._rawDebug('child write', error);
  };
  channel.onread = function(buffer) {
    if (!buffer) { channel.close(); tcp.close(); udp.close(); pipe.close(); return; }
    next();
  };
  channel.readStart();
  next();
  return;
}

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
  if (!x) return 'none';
  const flags = `${x.writable ? 'w' : ''}${x.enumerable ? 'e' : ''}${x.configurable ? 'c' : ''}`;
  if (!('value' in x)) return `get:${typeof x.get}:set:${typeof x.set}:${flags}`;
  return `${x.value === null ? 'null' : typeof x.value}:${flags}`;
};
const tick = () => new Promise((resolve) => setImmediate(resolve));
const later = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};
const until = async (test) => { while (!test()) await tick(); };
const about = (req) => `id ${req.getAsyncId() > 0 ? 'set' : req.getAsyncId()} provider ${req.getProviderType()}`;
const close = (...handles) => Promise.all(handles.map((handle) => new Promise((resolve) => handle.close(resolve))));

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
// Writes the text to the handle; the write is done when the promise is.
function send(handle, text) {
  const req = new WriteWrap();
  const done = later();
  req.oncomplete = (status) => done.resolve(status);
  const error = handle.writeLatin1String(req, text);
  if (error !== 0) return Promise.resolve(error);
  return streamBaseState[kLastWriteWasAsync] ? done.promise : Promise.resolve(0);
}
// What onread is given, each call noted in `seen`.
function noting(handle, seen, also) {
  handle.onread = function(buffer) {
    const nread = streamBaseState[kReadBytesOrError];
    seen.push([nread, streamBaseState[kArrayBufferOffset], Object.prototype.toString.call(buffer),
               buffer === undefined ? 'none' : `${buffer.byteLength}:${Buffer.from(buffer).toString('latin1')}`,
               this === handle, arguments.length, async_hooks.executionAsyncId() === handle.getAsyncId()]);
    if (also) return also.call(this, buffer, nread);
  };
}

(async () => {
  out('--- a read');
  {
    const { server, client, peer } = await pair();
    const seen = [];
    out('fresh', peer.onread, peer.bytesRead, desc(peer, 'onread'), desc(peer, 'reading'));
    noting(peer, seen);
    out('onread', typeof peer.onread, peer.onread === peer.onread, desc(peer, 'onread'));
    out('readStart', peer.readStart(), peer.readStart(), peer.bytesRead, desc(peer, 'reading'));
    await send(client, 'hello');
    await until(() => seen.length > 0);
    out('read', seen.splice(0), peer.bytesRead, client.bytesRead);
    out('state after', streamBaseState[kReadBytesOrError], streamBaseState[kArrayBufferOffset]);
    out('readStop', peer.readStop(), peer.readStop());
    await send(client, 'more');
    for (let i = 0; i < 5; i++) await tick();
    out('stopped', seen.length, peer.bytesRead);
    out('readStart', peer.readStart());
    await until(() => seen.length > 0);
    out('read', seen.splice(0), peer.bytesRead);
    const buffers = [];
    peer.onread = (buffer) => { buffers.push(buffer); };
    await send(client, 'one');
    await until(() => buffers.length === 1);
    await send(client, 'two');
    await until(() => buffers.length === 2);
    out('buffers', buffers[0] !== buffers[1], buffers.map((b) => [b.byteLength, b.resizable, b.detached, b instanceof ArrayBuffer, Buffer.from(b).toString()]));
    new Uint8Array(buffers[0])[0] = 0x4f;
    out('its own', Buffer.from(buffers[0]).toString(), Buffer.from(buffers[1]).toString());

    out('--- a large read');
    const sizes = [];
    let exact = true;
    let total = 0;
    peer.onread = (buffer) => {
      const nread = streamBaseState[kReadBytesOrError];
      if (!buffer || buffer.byteLength !== nread || streamBaseState[kArrayBufferOffset] !== 0) exact = false;
      if (buffer && !Buffer.from(buffer).every((byte) => byte === 0x71)) exact = false;
      sizes.push(nread);
      total += nread;
    };
    const before = peer.bytesRead;
    const req = new WriteWrap();
    const flushed = later();
    req.oncomplete = (status) => flushed.resolve(status);
    const error = client.writeBuffer(req, Buffer.alloc(1 << 20, 'q'));
    out('written', error, streamBaseState[kLastWriteWasAsync] ? await flushed.promise : 0);
    await until(() => total >= 1 << 20);
    out('large', total, exact, Math.max(...sizes) <= 65536, sizes.length >= 16, peer.bytesRead - before, client.bytesWritten);

    out('--- the end');
    noting(peer, seen);
    const sreq = new ShutdownWrap();
    const shut = later();
    sreq.oncomplete = (status) => shut.resolve(status);
    out('shutdown', client.shutdown(sreq), await shut.promise);
    await until(() => seen.length > 0);
    await tick();
    out('end', seen.splice(0), peer.bytesRead === before + (1 << 20));
    out('readStop after', peer.readStop(), 'readStart', peer.readStart());
    await until(() => seen.length > 0);
    await tick();
    out('end again', seen.splice(0), peer.readStop());
    // The other way still flows.
    noting(client, seen);
    out('readStart', client.readStart());
    await send(peer, 'back');
    await until(() => seen.length > 0);
    out('back', seen.splice(0), client.bytesRead);
    await close(server, client, peer);
    out('closed', peer.bytesRead, typeof peer.onread, peer.readStart(), peer.readStop(), seen.length);
  }

  out('--- an error');
  {
    const { server, client, peer } = await pair();
    const seen = [];
    noting(peer, seen);
    out('readStart', peer.readStart());
    out('reset', client.reset(() => {}));
    await until(() => seen.length > 0);
    await tick();
    out('error', seen.splice(0), peer.bytesRead);
    out('after', peer.readStart(), peer.readStop());
    await close(server, peer);
  }

  out('--- the context of onread');
  {
    const { server, client, peer } = await pair();
    const events = [];
    const id = peer.getAsyncId();
    const hook = async_hooks.createHook({
      before(asyncId) { if (asyncId === id) events.push('before'); },
      after(asyncId) { if (asyncId === id) events.push('after'); },
    }).enable();
    peer.onread = () => {
      events.push(`onread ${async_hooks.executionAsyncId() === id} ${async_hooks.triggerAsyncId() > 0}`);
      process.nextTick(() => events.push(`tick ${async_hooks.triggerAsyncId() === id}`));
      Promise.resolve().then(() => events.push('microtask'));
    };
    peer.readStart();
    await send(client, 'x');
    await until(() => events.includes('after'));
    await tick();
    hook.disable();
    out('events', events);

    out('--- an onread that throws');
    const caught = [];
    const handler = (error) => { caught.push(error.message); };
    process.on('uncaughtException', handler);
    let calls = 0;
    peer.onread = () => { calls++; throw new Error('from onread'); };
    await send(client, 'y');
    await until(() => caught.length > 0);
    out('threw', caught.splice(0), calls, peer.bytesRead);
    const seen = [];
    noting(peer, seen);
    await send(client, 'z');
    await until(() => seen.length > 0);
    out('reads on', seen.splice(0), peer.bytesRead);
    process.removeListener('uncaughtException', handler);

    out('--- an onread that stops and one that closes');
    noting(peer, seen, function() { seen.push(['readStop', this.readStop()]); });
    await send(client, 'first');
    await until(() => seen.length > 0);
    await send(client, 'second');
    for (let i = 0; i < 5; i++) await tick();
    out('stopped inside', seen.splice(0));
    const gone = later();
    noting(peer, seen, function() { this.close(() => gone.resolve()); seen.push(['closing', this.readStart(), this.readStop()]); });
    out('readStart', peer.readStart());
    await gone.promise;
    out('closed inside', seen.splice(0), peer.bytesRead);
    await close(server, client);
  }

  out('--- a buffer of the user\'s');
  {
    const { server, client, peer } = await pair();
    const seen = [];
    const first = Buffer.alloc(8, '.');
    let current = first;
    let next = null;
    peer.onread = function(arg) {
      seen.push([streamBaseState[kReadBytesOrError], streamBaseState[kArrayBufferOffset], arg === undefined, arguments.length,
                 this === peer, async_hooks.executionAsyncId() === peer.getAsyncId(), Buffer.from(current.buffer, current.byteOffset, current.byteLength).toString('latin1')]);
      if (next) {
        const given = next;
        current = next;
        next = null;
        return given;
      }
    };
    out('useUserBuffer', peer.useUserBuffer(first), peer.readStart(), peer.bytesRead);
    await send(client, 'abc');
    await until(() => seen.length > 0);
    out('into it', seen.splice(0), peer.bytesRead);
    await send(client, 'ABCDEFGHIJKL');
    await until(() => peer.bytesRead === 15);
    out('in pieces', seen.splice(0));
    next = Buffer.alloc(4, '-');
    await send(client, 'm');
    await until(() => seen.length > 0);
    await send(client, 'xyz');
    await until(() => seen.length > 1);
    out('the next', seen.splice(0), first.toString('latin1'));
    const whole = new ArrayBuffer(8);
    new Uint8Array(whole).fill(0x5f);
    next = new Uint8Array(whole, 2, 3);
    await send(client, 'n');
    await until(() => seen.length > 0);
    await send(client, 'PQRSTU');
    await until(() => peer.bytesRead === 26);
    out('a part', seen.splice(0), Buffer.from(whole).toString('latin1'));
    next = new DataView(whole, 1, 2);
    await send(client, 'o');
    await until(() => seen.length > 0);
    await send(client, 'VW');
    await until(() => peer.bytesRead === 29);
    out('a DataView', seen.splice(0), Buffer.from(whole).toString('latin1'));
    const again = Buffer.alloc(6, '+');
    current = again;
    out('useUserBuffer again', peer.useUserBuffer(again), peer.useUserBuffer(new Uint16Array(2)), peer.useUserBuffer(new DataView(new ArrayBuffer(2))), peer.useUserBuffer(again));
    await send(client, 'late');
    await until(() => seen.length > 0);
    out('into the last', seen.splice(0));
    const sreq = new ShutdownWrap();
    sreq.oncomplete = () => {};
    client.shutdown(sreq);
    await until(() => seen.length > 0);
    await tick();
    out('end', seen.splice(0), peer.bytesRead);
    await close(server, client, peer);
  }
  {
    // No room in the buffer: libuv says so for as long as the stream reads.
    const { server, client, peer } = await pair();
    const seen = [];
    let empty = Buffer.alloc(0);
    peer.onread = function(arg) {
      seen.push([streamBaseState[kReadBytesOrError], arg === undefined, this.readStop()]);
    };
    out('no room', peer.useUserBuffer(empty), peer.readStart());
    await send(client, 'data');
    await until(() => seen.length > 0);
    await tick();
    out('told', seen.splice(0), peer.bytesRead);
    const room = Buffer.alloc(8, '.');
    peer.onread = function() { seen.push([streamBaseState[kReadBytesOrError], room.toString('latin1')]); };
    out('room', peer.useUserBuffer(room), peer.readStart());
    await until(() => seen.length > 0);
    out('read', seen.splice(0), peer.bytesRead);
    empty = null;
    await close(server, client, peer);
  }

  out('--- a request whose oncomplete is no function');
  {
    const { server, client, peer } = await pair();
    let total = 0;
    peer.onread = () => { total += Math.max(0, streamBaseState[kReadBytesOrError]); };
    for (const [label, value] of [['a number', 5], ['null', null], ['an object', {}], ['absent', undefined]]) {
      const req = new WriteWrap();
      if (label !== 'absent') req.oncomplete = value;
      // More than the kernel takes at once, so the write waits.
      const target = total + (16 << 20);
      const error = client.writeBuffer(req, Buffer.alloc(16 << 20, 'w'));
      const waits = streamBaseState[kLastWriteWasAsync];
      const during = about(req);
      peer.readStart();
      await until(() => total >= target);
      await tick();
      await tick();
      peer.readStop();
      out(label, error, waits, during, about(req), desc(req, 'oncomplete'));
    }
    const sreq = new ShutdownWrap();
    sreq.oncomplete = 'no';
    out('shutdown', client.shutdown(sreq), about(sreq));
    await tick();
    await tick();
    out('shutdown after', about(sreq));
    await close(server, client, peer);
  }

  out('--- handles over a pipe made for IPC');
  {
    const channel = new Pipe(PipeConstants.IPC);
    const child = new Process();
    const exited = later();
    child.onexit = (code, signal) => exited.resolve([code, signal]);
    const envPairs = Object.entries(process.env).map(([key, value]) => `${key}=${value}`);
    envPairs.push('STREAM_READ_CHILD=1');
    const error = child.spawn({
      file: process.execPath,
      args: [process.execPath, '--no-warnings', '--expose-internals', __filename],
      envPairs,
      stdio: [{ type: 'ignore' }, { type: 'ignore' }, { type: 'fd', fd: 2 }, { type: 'pipe', handle: channel }],
    });
    out('spawn', error, channel.fd > 0);
    const made = [];
    const hook = async_hooks.createHook({
      init(id, type, trigger) { if (/^(TCP|PIPE|UDP)/.test(type)) made.push(`${type} by channel ${trigger === channel.getAsyncId()}`); },
    }).enable();
    const got = [];
    const ended = later();
    const kept = [];
    channel.onread = function(buffer) {
      const nread = streamBaseState[kReadBytesOrError];
      if (!buffer) { ended.resolve(nread); return; }
      const text = Buffer.from(buffer).toString();
      const pending = this.pendingHandle;
      const line = [text.replace(/\d+/, 'N'), nread === text.length, desc(this, 'pendingHandle')];
      if (pending) {
        this.pendingHandle = undefined;
        kept.push(pending);
        const name = {};
        line.push(pending.constructor.name, pending.fd > 0, pending.getAsyncId() > 0, pending.getProviderType());
        if (pending.getsockname) line.push(pending.getsockname(name), `${text.split(':')[0]}:${name.port}` === text);
        if (pending instanceof TCP) line.push(pending.listen(1), typeof pending.onread, pending.bytesRead);
        if (pending instanceof Pipe) line.push(pending.listen(1));
      }
      line.push(made.splice(0));
      got.push(line);
      if (got.length === 4) { this.close(); return; }
      const req = new WriteWrap();
      req.oncomplete = () => {};
      this.writeUtf8String(req, 'k');
    };
    out('readStart', channel.readStart());
    await until(() => got.length === 4);
    hook.disable();
    for (const line of got) out('arrived', line);
    out('exit', await exited.promise, channel.bytesRead > 0);
    await close(...kept, child);
  }

  out('--- net over it');
  {
    const server = net.createServer((socket) => {
      socket.write('hello ');
      socket.once('data', () => socket.end('world'));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const chunks = [];
    const buffer = Buffer.alloc(4);
    const socket = net.connect({
      port: server.address().port,
      host: '127.0.0.1',
      onread: { buffer, callback(nread, given) { chunks.push([nread, given === buffer, given.toString('latin1', 0, nread)]); return true; } },
    });
    const ended = new Promise((resolve) => socket.on('end', resolve));
    await until(() => chunks.map((c) => c[2]).join('') === 'hello ');
    socket.write('go');
    await ended;
    out('onread option', chunks, socket.bytesRead);
    socket.destroy();

    const plain = net.connect(server.address().port, '127.0.0.1');
    let text = '';
    plain.setEncoding('utf8');
    plain.on('data', (chunk) => { text += chunk; if (text === 'hello ') { plain.pause(); setTimeout(() => { plain.write('go'); plain.resume(); }, 20); } });
    await new Promise((resolve) => plain.on('close', resolve));
    out('paused and resumed', text, plain.bytesRead, plain.bytesWritten);
    await new Promise((resolve) => server.close(resolve));

    const { spawn } = require('child_process');
    const sh = spawn('/bin/sh', ['-c', 'printf out; printf err >&2; cat'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    sh.stdout.on('data', (chunk) => { stdout += chunk; });
    sh.stderr.on('data', (chunk) => { stderr += chunk; });
    sh.stdin.end(' and in');
    const code = await new Promise((resolve) => sh.on('close', resolve));
    out('a child\'s pipes', code, stdout, stderr, sh.stdout.bytesRead, sh.stderr.bytesRead);
  }

  console.log(lines.join('\n'));
})().catch((error) => {
  console.log(lines.join('\n'));
  console.log('FAILED', error && error.stack);
  process.exitCode = 1;
});
