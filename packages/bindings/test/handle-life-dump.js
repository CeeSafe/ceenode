// The life of a handle that is a libuv stream (a TCP socket or server, a pipe of each kind, a TTY that could not be
// made), printed so that two runtimes' outputs can be compared: what async_hooks is told of it and when, its async id
// and provider in each state, ref and unref, its place among the active handles, close() and its callback, the
// contexts its callbacks run in, asyncReset(), a close callback that throws, reset(), the order of several closes, and
// what a tick throws after a callback.
// Run with --expose-internals.
'use strict';
const { internalBinding } = require('internal/test/binding');
const async_hooks = require('async_hooks');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { TCP, TCPConnectWrap, constants: TcpConstants } = internalBinding('tcp_wrap');
const { Pipe, constants: PipeConstants } = internalBinding('pipe_wrap');
const { TTY } = internalBinding('tty_wrap');
const { WriteWrap, streamBaseState, kReadBytesOrError } = internalBinding('stream_wrap');
const { handle_onclose, owner_symbol, resource_symbol } = internalBinding('symbols');
const { Providers } = internalBinding('async_wrap');

const lines = [];
const out = (...a) => { lines.push(a.map((x) => typeof x === 'string' ? x : show(x)).join(' ')); if (process.env.HANDLE_DUMP_LIVE) process._rawDebug(lines[lines.length - 1].slice(0, 300)); };
function show(v) {
  if (typeof v === 'function') return `[function ${v.name}]`;
  if (v instanceof Error) return `${v.name}: ${v.message}${v.code ? ` [${v.code}]` : ''}`;
  if (v === undefined) return 'undefined';
  try { return JSON.stringify(v, (key, value) => (value === undefined ? 'undefined' : value)); } catch { return String(v); }
}
const attempt = (label, f) => { try { out(label, f()); } catch (e) { out(label, 'throws', e); } };
const tick = () => new Promise((resolve) => setImmediate(resolve));
const later = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};
const providerName = (n) => Object.keys(Providers).find((k) => Providers[k] === n) || n;
const desc = (o, k) => {
  const x = Object.getOwnPropertyDescriptor(o, k);
  if (!x) return 'none';
  return `${typeof x.value}:${x.writable ? 'w' : ''}${x.enumerable ? 'e' : ''}${x.configurable ? 'c' : ''}`;
};

// The process's own streams are made first: a runtime may make them when it is first asked for the active resources.
const own = [process.stdin, process.stdout, process.stderr].length;

// The hooks: every resource of a handle's type, numbered as it is made.
const events = [];
const ids = [];
const named = (id) => (ids.includes(id) ? `#${ids.indexOf(id)}` : id === -1 ? -1 : id === 0 ? 0 : 'another');
async_hooks.createHook({
  init(id, type, trigger, resource) {
    if (!/^(TCP|PIPE|TTY)/.test(type)) return;
    ids.push(id);
    events.push(`init ${type} ${named(id)} by ${trigger === async_hooks.executionAsyncId() ? 'here' : named(trigger)} ${resource.constructor.name}`);
  },
  before(id) { if (ids.includes(id)) events.push(`before ${named(id)}`); },
  after(id) { if (ids.includes(id)) events.push(`after ${named(id)}`); },
  destroy(id) { if (ids.includes(id)) events.push(`destroy ${named(id)}`); },
}).enable();
const told = () => events.splice(0);
const where = () => `in ${named(async_hooks.executionAsyncId())} by ${named(async_hooks.triggerAsyncId())}`;
const listed = (name) => process.getActiveResourcesInfo().filter((n) => n === name).length;
const state = (h) => [named(h.getAsyncId()), providerName(h.getProviderType()), h.hasRef(), process._getActiveHandles().includes(h)];

const socketPath = (tag) => path.join(os.tmpdir(), `handle-life-${process.pid}-${tag}.sock`);

async function main() {
  // Each kind: made, referenced, listed, closed, gone.
  const kinds = [
    ['TCP socket', () => new TCP(TcpConstants.SOCKET), 'TCPSocketWrap'],
    ['TCP server', () => new TCP(TcpConstants.SERVER), 'TCPServerWrap'],
    ['Pipe socket', () => new Pipe(PipeConstants.SOCKET), 'PipeWrap'],
    ['Pipe server', () => new Pipe(PipeConstants.SERVER), 'PipeWrap'],
    ['Pipe for IPC', () => new Pipe(PipeConstants.IPC), 'PipeWrap'],
  ];
  for (const [label, make, name] of kinds) {
    const before = listed(name);
    const h = make();
    out(label, told(), state(h), 'listed', listed(name) - before);
    out(' refs', h.unref(), h.hasRef(), listed(name) - before, process._getActiveHandles().includes(h), h.ref(), h.hasRef(), listed(name) - before);
    const owner = { owner: label };
    h[owner_symbol] = owner;
    out(' owner', process._getActiveHandles().includes(owner), process._getActiveHandles().includes(h));
    h[owner_symbol] = null;
    out(' no owner', process._getActiveHandles().includes(h), desc(h, handle_onclose), h[resource_symbol]);
    const closed = later();
    const first = function() {
      closed.resolve([this === h, arguments.length, where(), state(h), async_hooks.executionAsyncResource() === h, h.readStart(), h.ref(), h.unref(),
                      h.close(() => out('NOT THIS')), h.fd, h.bytesRead, h.bytesWritten, h.writeQueueSize, typeof h._externalStream]);
    };
    out(' close', h.close(first), state(h), 'listed', listed(name) - before, desc(h, handle_onclose), h[handle_onclose] === first);
    out(' close again', h.close(() => out('NOT THIS')), h[handle_onclose] === first, h.unref(), h.hasRef(), h.ref(), h.hasRef(), told());
    out(' in its callback', await closed.promise);
    out(' gone', state(h), 'listed', listed(name) - before, h[handle_onclose] === first, h.ref(), h.unref(), h.close(), h.fd, h.bytesRead, h.bytesWritten,
        h.writeQueueSize, h._externalStream, h.readStart(), h.readStop());
    await tick();
    await tick();
    out(' told', told());
  }

  // A close with no callback, and with what is no function.
  for (const given of [undefined, null, 5, 'x', {}]) {
    const h = new TCP(TcpConstants.SOCKET);
    attempt(`close(${show(given)})`, () => [h.close(given), desc(h, handle_onclose)]);
    await tick();
    await tick();
    out(' after', state(h), told());
  }

  // A server, a connection, what is read, and the contexts of their callbacks.
  const server = new TCP(TcpConstants.SERVER);
  server.bind('127.0.0.1', 0);
  server.listen(8);
  const name = {};
  server.getsockname(name);
  out('server', told());
  const arrived = later();
  server.onconnection = function(status, handle) {
    arrived.resolve([this === server, status, where(), async_hooks.executionAsyncResource() === server, handle]);
  };
  const client = new TCP(TcpConstants.SOCKET);
  const request = new TCPConnectWrap();
  const connected = later();
  request.oncomplete = () => connected.resolve();
  out('connect', client.connect(request, '127.0.0.1', name.port), told());
  const [self, status, context, resource, peer] = await arrived.promise;
  await connected.promise;
  out('onconnection', self, status, context, resource, state(peer), told());
  const got = later();
  peer.onread = function(buffer) {
    got.resolve([this === peer, where(), async_hooks.executionAsyncResource() === peer, buffer.byteLength]);
  };
  peer.readStart();
  const write = new WriteWrap();
  write.oncomplete = () => {};
  client.writeUtf8String(write, 'hello');
  out('onread', await got.promise, told());

  // asyncReset: the old resource ends and a new one begins, which is the given object to the hooks.
  const other = { other: true };
  const old = peer.getAsyncId();
  out('asyncReset(other)', peer.asyncReset(other), named(old), state(peer), peer[resource_symbol] === other, told());
  const again = later();
  peer.onread = function(buffer) {
    again.resolve([where(), async_hooks.executionAsyncResource() === other, async_hooks.executionAsyncResource() === peer, buffer.byteLength]);
  };
  const write2 = new WriteWrap();
  write2.oncomplete = () => {};
  client.writeUtf8String(write2, 'again');
  out(' onread after it', await again.promise);
  await tick();
  out(' told', told());
  out('asyncReset(itself)', client.asyncReset(client), state(client), client[resource_symbol], told());

  // asyncReset in a close callback, and the end that the peer reads.
  const ended = later();
  peer.onread = function(buffer) {
    ended.resolve([where(), buffer === undefined]);
  };
  const closedClient = later();
  client.close(function() {
    const inside = where();
    const reset = this.asyncReset({ late: true });
    closedClient.resolve([inside, reset, where(), state(this)]);
  });
  out('close, with asyncReset in its callback', await closedClient.promise);
  out(' the end', await ended.promise);
  await tick();
  await tick();
  out(' gone', state(client), told());

  // A close callback that throws: the process hears of it, and the handle is gone all the same.
  const thrown = later();
  process.once('uncaughtException', (error) => thrown.resolve(error));
  peer.close(function() { throw new Error('from a close callback'); });
  out('a close callback that throws', await thrown.promise);
  await tick();
  await tick();
  out(' gone', state(peer), told());

  // reset(): a close with a reset of the connection, and its callback.
  const client2 = new TCP(TcpConstants.SOCKET);
  const request2 = new TCPConnectWrap();
  const connected2 = later();
  const arrived2 = later();
  server.onconnection = (status, handle) => arrived2.resolve(handle);
  request2.oncomplete = () => connected2.resolve();
  client2.connect(request2, '127.0.0.1', name.port);
  const peer2 = await arrived2.promise;
  await connected2.promise;
  told();
  const resetDone = later();
  const peerRead = later();
  peer2.onread = function(buffer) {
    peerRead.resolve([buffer === undefined, streamBaseState[kReadBytesOrError] === -os.constants.errno.ECONNRESET]);
  };
  peer2.readStart();
  const resetCallback = function() { resetDone.resolve([this === client2, arguments.length, where(), state(client2)]); };
  out('reset', client2.reset(resetCallback), state(client2), client2[handle_onclose] === resetCallback, 'again', client2.reset(() => out('NOT THIS')), client2.close(() => out('NOT THIS')));
  out(' in its callback', await resetDone.promise);
  out(' the peer reads', await peerRead.promise);
  await tick();
  out(' gone', state(client2), told());

  // Several closes: their callbacks' order, and each in its own context.
  const order = [];
  const all = later();
  const three = [peer2, server, new Pipe(PipeConstants.SOCKET)];
  told();
  three.forEach((h, i) => h.close(() => { order.push(`${i} ${where() === `in ${named(h.getAsyncId())} by ${named(async_hooks.triggerAsyncId())}`}`); if (order.length === 3) all.resolve(); }));
  await all.promise;
  out('three closes', order);
  await tick();
  await tick();
  out(' told', told().length);

  // A pipe that is a server and its connection: the contexts again.
  const file = socketPath('p');
  const pipeServer = new Pipe(PipeConstants.SERVER);
  out('pipe server', pipeServer.bind(file), pipeServer.listen(8), told());
  const pipeArrived = later();
  pipeServer.onconnection = function(status, handle) { pipeArrived.resolve([this === pipeServer, status, where(), handle]); };
  const pipeClient = new Pipe(PipeConstants.SOCKET);
  const { PipeConnectWrap } = internalBinding('pipe_wrap');
  const pipeRequest = new PipeConnectWrap();
  const pipeConnected = later();
  pipeRequest.oncomplete = () => pipeConnected.resolve();
  pipeClient.connect(pipeRequest, file);
  const [pipeSelf, pipeStatus, pipeContext, pipePeer] = await pipeArrived.promise;
  await pipeConnected.promise;
  out(' onconnection', pipeSelf, pipeStatus, pipeContext, state(pipePeer), told());
  const pipeClosed = later();
  let left = 3;
  for (const h of [pipePeer, pipeClient, pipeServer]) h.close(() => { if (--left === 0) pipeClosed.resolve(); });
  await pipeClosed.promise;
  await tick();
  await tick();
  out(' closed', told().filter((e) => e.startsWith('destroy')).length);

  // A handle that libuv would not make: async_hooks is told of it, and it is nothing to close.
  const fd = fs.openSync(__filename, 'r');
  const failure = {};
  const tty = new TTY(fd, failure);
  fs.closeSync(fd);
  out('a TTY that is not one', failure.code, failure.syscall, told(), named(tty.getAsyncId()), providerName(tty.getProviderType()), tty.hasRef(),
      process._getActiveHandles().includes(tty), tty.close(() => out('NOT THIS')), desc(tty, handle_onclose), tty.readStart(), tty.fd, tty.ref(), tty.unref());
  attempt(' its asyncReset', () => [tty.asyncReset({}), named(tty.getAsyncId()), told()]);
  await tick();
  await tick();
  out(' later', named(tty.getAsyncId()), tty.hasRef());

  // What process.nextTick's queue throws when a callback of one handle has ended is the process's to catch, and the
  // callbacks of the other handles run all the same.
  {
    const many = 8;
    let caught = 0;
    let reads = 0;
    let connects = 0;
    const hear = (error) => { if (error.message === 'from a tick') caught++; else out('NOT THIS', error); };
    process.on('uncaughtException', hear);
    const listener = new TCP(TcpConstants.SERVER);
    listener.bind('127.0.0.1', 0);
    listener.listen(16);
    const at = {};
    listener.getsockname(at);
    const all = [listener];
    listener.onconnection = (status, peer) => {
      all.push(peer);
      peer.onread = () => {
        if (streamBaseState[kReadBytesOrError] <= 0) return;
        reads++;
        process.nextTick(() => { throw new Error('from a tick'); });
      };
      peer.readStart();
    };
    for (let i = 0; i < many; i++) {
      const client = new TCP(TcpConstants.SOCKET);
      all.push(client);
      const request = new TCPConnectWrap();
      request.oncomplete = () => {
        connects++;
        process.nextTick(() => { throw new Error('from a tick'); });
        const write = new WriteWrap();
        write.oncomplete = () => {};
        client.writeLatin1String(write, 'x');
      };
      client.connect(request, '127.0.0.1', at.port);
    }
    const start = Date.now();
    while ((reads < many || caught < 2 * many) && Date.now() - start < 5000) await tick();
    out('ticks that throw', 'connects', connects, 'reads', reads, 'caught', caught);
    process.removeListener('uncaughtException', hear);
    const over = later();
    let open = all.length;
    for (const h of all) h.close(() => { if (--open === 0) over.resolve(); });
    await over.promise;
    events.splice(0);
  }
}

main().then(() => {
  console.log(lines.join('\n'));
}, (error) => {
  console.log(lines.join('\n'));
  console.log('FAILED', error && error.stack);
  process.exitCode = 1;
});
