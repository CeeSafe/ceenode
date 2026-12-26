'use strict';
// The tcp_wrap binding misused: the calls where Node stops the process (arguments of the wrong kinds, counts or
// values), which throw or answer here; methods on the wrong objects; values whose conversion closes the handle,
// throws or makes another; callbacks and getters that throw, close the server or the handle, or use the request
// again; connections cancelled by a close; requests used twice at once; resets that libuv refuses; handles dropped
// open; workers torn down with handles open; and memory and descriptors over many rounds.
// Run with --expose-internals --expose-gc. Prints "tcp_wrap misuse: ok".
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const { internalBinding } = require('internal/test/binding');
const { TCP, TCPConnectWrap, constants } = internalBinding('tcp_wrap');
const { Pipe, PipeConnectWrap } = internalBinding('pipe_wrap');
const { TTY } = internalBinding('tty_wrap');
const { UDP } = internalBinding('udp_wrap');
const { WriteWrap, ShutdownWrap, streamBaseState, kReadBytesOrError } = internalBinding('stream_wrap');

const LibuvStreamWrap = Object.getPrototypeOf(TCP.prototype).constructor;
const HandleWrap = Object.getPrototypeOf(LibuvStreamWrap.prototype).constructor;
const badType = { name: 'TypeError' };
const badRange = { name: 'RangeError' };
const own = ['open', 'bind', 'listen', 'connect', 'bind6', 'connect6', 'getsockname', 'getpeername', 'setNoDelay', 'setKeepAlive', 'reset'];
const tick = () => new Promise((resolve) => setImmediate(resolve));
const closed = (handle) => new Promise((resolve) => handle.close(resolve));
const later = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};
// Waits for a handle that is closing to be done with: its close callback has run.
async function gone(handle) {
  for (let i = 0; i < 100 && handle.getAsyncId() !== -1; i++) await tick();
  assert.strictEqual(handle.getAsyncId(), -1);
}
// The error with this message, when a callback has thrown it.
const thrownWith = (message) => new Promise((resolve) => {
  const seen = (e) => { if (e && e.message === message) { process.off('uncaughtException', seen); resolve(e); } };
  process.on('uncaughtException', seen);
});
const descriptors = () => fs.readdirSync('/proc/self/fd').length;
const request = () => { const req = new WriteWrap(); req.oncomplete = () => {}; return req; };

if (!isMainThread) { inWorker(); return; }

// A server on a port of its own, which keeps what connects to it, and closes it all.
function listener() {
  const server = new TCP(constants.SERVER);
  assert.strictEqual(server.bind('127.0.0.1', 0), 0);
  assert.strictEqual(server.listen(511), 0);
  const name = {};
  assert.strictEqual(server.getsockname(name), 0);
  const peers = [];
  let waiting = [];
  server.onconnection = (status, peer) => {
    assert.strictEqual(status, 0);
    peers.push(peer);
    for (const resolve of waiting.splice(0)) resolve(peer);
  };
  return {
    server, port: name.port, peers,
    next: () => new Promise((resolve) => waiting.push(resolve)),
    async end() {
      for (const peer of peers) if (peer.getAsyncId() !== -1) peer.close();
      if (server.getAsyncId() !== -1) await closed(server);
    },
  };
}
// A handle connected to the port: its status, when its request is done.
function connecting(tcp, port, req = new TCPConnectWrap()) {
  return new Promise((resolve) => {
    req.oncomplete = (status) => resolve(status);
    const started = tcp.connect(req, '127.0.0.1', port);
    if (started !== 0) resolve(started);
  });
}
// A port that nothing listens on.
async function closedPort() {
  const up = listener();
  await up.end();
  return up.port;
}

async function calls() {
  // The constructors.
  assert.throws(() => TCP(constants.SOCKET), badType);
  assert.throws(() => TCPConnectWrap(), badType);
  for (const bad of [undefined, null, '0', 1.5, NaN, -0, 2 ** 31, {}, [], true, 1n, Symbol('s'), { valueOf() { throw new Error('never asked'); } }]) {
    assert.throws(() => new TCP(bad), badType, String(typeof bad));
  }
  assert.throws(() => new TCP(), badType);
  for (const bad of [2, 3, -1, 99, -(2 ** 31), 2 ** 31 - 1]) assert.throws(() => new TCP(bad), badRange);
  assert.strictEqual(Reflect.ownKeys(new TCPConnectWrap(1, 2, 3)).length, 0);
  class Mine extends TCP {}
  const mine = new Mine(constants.SOCKET);
  assert.strictEqual(mine.getProviderType(), 41);
  await closed(mine);
  // A handle made for another class's prototype is a TCP handle all the same.
  const odd = Reflect.construct(TCP, [0], Object);
  assert.strictEqual(Object.getPrototypeOf(odd), Object.prototype);
  assert.strictEqual(TCP.prototype.bind.call(odd, 'x'.repeat(5000), 0), -22);
  HandleWrap.prototype.close.call(odd);

  // connect, getsockname and getpeername, whose arguments Node asserts.
  const tcp = new TCP(constants.SOCKET);
  const req = new TCPConnectWrap();
  for (const method of ['connect', 'connect6']) {
    const address = method === 'connect' ? '127.0.0.1' : '::1';
    for (const bad of [undefined, null, '80', 1.5, -1, -0, NaN, 2 ** 32, {}, [], true, 1n, { valueOf() { throw new Error('never asked'); } }]) {
      assert.throws(() => tcp[method](req, address, bad), badType);
    }
    for (const bad of [undefined, null, 5, 'req', {}, [], new WriteWrap(), new ShutdownWrap(), tcp, Object.create(req), new Proxy(req, {})]) {
      assert.throws(() => tcp[method](bad, address, 1), badType);
    }
    for (const bad of [undefined, null, 5, {}, [address], Buffer.from(address), { toString() { throw new Error('never asked'); } }]) {
      assert.throws(() => tcp[method](req, bad, 1), badType);
    }
    assert.throws(() => tcp[method](), badType);
    assert.throws(() => tcp[method](req), badType);
    assert.throws(() => tcp[method](req, address), badType);
  }
  assert.strictEqual(req.getAsyncId(), -1);
  for (const method of ['getsockname', 'getpeername']) {
    for (const bad of [undefined, null, 5, 'out', true, 1n, Symbol('s')]) assert.throws(() => tcp[method](bad), badType);
    assert.throws(() => tcp[method](), badType);
    assert.strictEqual(tcp[method]({}), -9);
    assert.strictEqual(tcp[method](new Proxy({}, { set() { throw new Error('never set'); } })), -9);
  }
  // A delay that is no number is none, and one that is no whole number is cut.
  for (const delay of [undefined, null, '5', {}, [], true, NaN, -1, 2 ** 32, 1.5, Infinity]) assert.strictEqual(typeof tcp.setKeepAlive(1, delay), 'number');
  for (const delay of [undefined, null, '5', {}]) assert.strictEqual(tcp.setKeepAlive(0, delay), 0);
  assert.throws(() => tcp.setKeepAlive(Symbol('s'), 1), badType);
  assert.throws(() => tcp.setKeepAlive(1n, 1), badType);
  // An address with a zero byte in it ends there, and one too long is none.
  assert.strictEqual(tcp.bind('127.0.0.1\0nothing', 0), 0);
  assert.strictEqual(tcp.bind6('x'.repeat(100000), 0), -22);
  assert.strictEqual(tcp.connect(req, '1'.repeat(100000), 1), -22);
  assert.strictEqual(tcp.connect(req, '\0', 1), -22);
  await closed(tcp);

  // Methods on the wrong objects: another class's handle, a request, a prototype, and what is no object.
  const pipe = new Pipe(0);
  const udp = new UDP();
  const strangers = [pipe, udp, new TCPConnectWrap(), new PipeConnectWrap(), TCP.prototype, Object.create(TCP.prototype), LibuvStreamWrap.prototype, {}, [], () => {},
                     undefined, null, 5, 'tcp', Symbol('s'), new Proxy(new TCPConnectWrap(), {})];
  for (const name of own) {
    for (const stranger of strangers) {
      assert.throws(() => TCP.prototype[name].call(stranger, {}, '127.0.0.1', 1), badType, `${name} on ${typeof stranger}`);
    }
  }
  const mineToo = new TCP(constants.SOCKET);
  for (const name of ['bind', 'listen', 'connect', 'open', 'fchmod']) assert.throws(() => Pipe.prototype[name].call(mineToo, new PipeConnectWrap(), 'x'), badType);
  for (const name of ['getWindowSize', 'setRawMode']) assert.throws(() => TTY.prototype[name].call(mineToo, []), badType);
  // The shared methods take it.
  assert.strictEqual(LibuvStreamWrap.prototype.readStop.call(mineToo), 0);
  assert.strictEqual(typeof Object.getOwnPropertyDescriptor(LibuvStreamWrap.prototype, 'fd').get.call(mineToo), 'number');
  await closed(mineToo);
  pipe.close();
  udp.close();

  // A request's asyncReset, with and without an object; a request has none of a handle's methods.
  const idle = new TCPConnectWrap();
  assert.strictEqual(idle.asyncReset({}), undefined);
  for (const bad of [undefined, null, 5, 'x']) assert.throws(() => idle.asyncReset(bad), badType);
  for (const name of ['close', 'ref', 'unref', 'hasRef']) assert.throws(() => HandleWrap.prototype[name].call(idle), badType);
  for (const name of ['readStart', 'readStop', 'shutdown', 'writev']) assert.throws(() => LibuvStreamWrap.prototype[name].call(idle, {}), badType);
}

async function hostile() {
  // Values whose conversion closes the handle, throws, or makes another.
  const closing = (use) => {
    const tcp = new TCP(constants.SOCKET);
    const result = use(tcp, () => { tcp.close(); });
    return [result, tcp];
  };
  const made = [];
  for (const [result, tcp] of [
    closing((tcp, shut) => tcp.bind({ toString() { shut(); return '127.0.0.1'; } }, 0)),
    closing((tcp, shut) => tcp.bind('127.0.0.1', { valueOf() { shut(); return 0; } })),
    closing((tcp, shut) => tcp.bind6({ toString() { shut(); return '::1'; } }, { valueOf() { made.push(new TCP(0)); return 0; } })),
    closing((tcp, shut) => tcp.listen({ valueOf() { shut(); return 1; } })),
    closing((tcp, shut) => tcp.open({ valueOf() { shut(); return 999; } })),
    closing((tcp, shut) => tcp.setKeepAlive({ valueOf() { shut(); return 1; } }, 5)),
  ]) {
    assert.strictEqual(typeof result, 'number');
    assert.notStrictEqual(result, undefined);
    await gone(tcp);
  }
  for (const other of made) await closed(other);
  const up = listener();
  const tcp = new TCP(constants.SOCKET);
  assert.strictEqual(await connecting(tcp, up.port), 0);
  // An object whose setters throw, or close the handle, as the address is set on it.
  assert.throws(() => tcp.getsockname({ set address(value) { throw new RangeError('no address'); } }), { message: 'no address' });
  assert.throws(() => tcp.getpeername(Object.freeze(Object.create({ set family(value) { throw new RangeError('no family'); } }))), { message: 'no family' });
  const shutting = { set port(value) { tcp.close(); } };
  assert.strictEqual(tcp.getpeername(shutting), 0);
  // What a handle that is closing answers, and one that has closed.
  const state = () => [tcp.bind('127.0.0.1', 0), tcp.bind6('::1', 0), tcp.listen(1), tcp.open(999), tcp.getsockname({}), tcp.getpeername({}), tcp.setNoDelay(true),
                       tcp.setKeepAlive(1, 1), tcp.reset(), tcp.connect(new TCPConnectWrap(), '127.0.0.1', up.port), tcp.connect6(new TCPConnectWrap(), '::1', up.port)];
  assert.deepStrictEqual(state(), [-22, -22, -22, -9, -9, -9, 0, 0, 0, -22, -22]);
  await gone(tcp);
  assert.deepStrictEqual(state(), [-9, -9, -9, -9, -9, -9, -9, -9, -9, -9, -9]);
  // As on Node, a handle that has gone does not look at its arguments, but for connect's port.
  const never = { toString() { throw new Error('never asked'); }, valueOf() { throw new Error('never asked'); } };
  assert.deepStrictEqual([tcp.bind(never, never), tcp.bind6(never, never), tcp.listen(never), tcp.open(never), tcp.getsockname(5), tcp.getpeername(), tcp.setKeepAlive(never, never),
                          tcp.connect(5, 5, 1), tcp.connect6(undefined, undefined, 1)], [-9, -9, -9, -9, -9, -9, -9, -9, -9]);
  assert.throws(() => tcp.connect(new TCPConnectWrap(), '127.0.0.1'), badType);

  // Descriptors that are none, one that another handle has, and one that is no socket.
  const fd = new TCP(constants.SOCKET);
  for (const bad of [-1, 999, 2 ** 31 - 1, -(2 ** 31), 2 ** 32 - 1, Infinity, 1e300, -1.5]) assert(fd.open(bad) < 0, `open(${bad})`);
  // libuv knows a descriptor that it watches.
  up.peers[0].onread = () => {};
  assert.strictEqual(up.peers[0].readStart(), 0);
  assert.strictEqual(fd.open(up.peers[0].fd), -17);
  assert.strictEqual(fd.open(up.server.fd), -17);
  assert.throws(() => fd.open(Symbol('s')), badType);
  assert.throws(() => fd.open(1n), badType);
  await closed(fd);

  // A server that is none yet; a listening handle is no stream to read or write, and takes no address again.
  const server = new TCP(constants.SERVER);
  assert.strictEqual(typeof server.listen(1), 'number');
  await closed(server);
  assert.strictEqual(up.server.readStart(), -107);
  assert(up.server.writeUtf8String(request(), 'to nobody') < 0);
  const shut = new ShutdownWrap();
  shut.oncomplete = () => {};
  assert(up.server.shutdown(shut) < 0);
  assert.strictEqual(up.server.bind('127.0.0.1', 0), -22);
  // A listening handle that is asked to connect: libuv's answer, whatever it is, and the handle listens on.
  const toSelf = new TCPConnectWrap();
  const asked = later();
  toSelf.oncomplete = (status) => asked.resolve(status);
  const started = up.server.connect(toSelf, '127.0.0.1', up.port);
  assert.strictEqual(typeof started, 'number');
  if (started === 0) assert.strictEqual(typeof await asked.promise, 'number');
  const still = new TCP(constants.SOCKET);
  assert.strictEqual(await connecting(still, up.port), 0);
  await closed(still);
  await up.end();
}

async function callbacks() {
  // onconnection that throws, closes the server, or is no function; a getter for it that throws or closes.
  let up = listener();
  up.server.onconnection = () => { throw new Error('from onconnection'); };
  let thrown = thrownWith('from onconnection');
  let tcp = new TCP(constants.SOCKET);
  assert.strictEqual(await connecting(tcp, up.port), 0);
  await thrown;
  up.server.onconnection = function(status, peer) { peer.close(); this.close(); };
  const second = new TCP(constants.SOCKET);
  assert.strictEqual(await connecting(second, up.port), 0);
  await gone(up.server);
  await closed(tcp);
  await closed(second);

  up = listener();
  up.server.onconnection = 5;
  tcp = new TCP(constants.SOCKET);
  assert.strictEqual(await connecting(tcp, up.port), 0);
  await tick();
  Object.defineProperty(up.server, 'onconnection', { configurable: true, get() { throw new Error('from the getter'); } });
  thrown = thrownWith('from the getter');
  const third = new TCP(constants.SOCKET);
  assert.strictEqual(await connecting(third, up.port), 0);
  await thrown;
  Object.defineProperty(up.server, 'onconnection', { configurable: true, get() { up.server.close(); return () => { throw new Error('after the close'); }; } });
  thrown = thrownWith('after the close');
  const fourth = new TCP(constants.SOCKET);
  assert.strictEqual(await connecting(fourth, up.port), 0);
  await thrown;
  await gone(up.server);
  for (const each of [tcp, third, fourth]) await closed(each);

  // oncomplete that throws, closes the handle, or connects again with the same request; a getter that throws.
  up = listener();
  tcp = new TCP(constants.SOCKET);
  let req = new TCPConnectWrap();
  req.oncomplete = () => { throw new Error('from oncomplete'); };
  thrown = thrownWith('from oncomplete');
  assert.strictEqual(tcp.connect(req, '127.0.0.1', up.port), 0);
  await thrown;
  await tick();
  assert.strictEqual(req.getAsyncId(), -1);
  await closed(tcp);

  tcp = new TCP(constants.SOCKET);
  req = new TCPConnectWrap();
  const reused = later();
  const next = new TCP(constants.SOCKET);
  req.oncomplete = function(status, handle) {
    handle.close();
    // The request is one still while its callback runs: Node asserts that it is none; here another is made of it.
    this.oncomplete = (again) => reused.resolve(again);
    let started;
    try { started = next.connect(this, '127.0.0.1', up.port); } catch (e) { started = e; }
    if (started !== 0) reused.resolve(started);
  };
  assert.strictEqual(tcp.connect(req, '127.0.0.1', up.port), 0);
  await reused.promise;
  await gone(tcp);
  await closed(next);

  tcp = new TCP(constants.SOCKET);
  req = new TCPConnectWrap();
  Object.defineProperty(req, 'oncomplete', { get() { throw new Error('from the request\'s getter'); } });
  thrown = thrownWith('from the request\'s getter');
  assert.strictEqual(tcp.connect(req, '127.0.0.1', up.port), 0);
  await thrown;
  await closed(tcp);

  // No oncomplete at all, and one that is no function: nothing is called.
  for (const value of [undefined, 5, {}]) {
    tcp = new TCP(constants.SOCKET);
    req = new TCPConnectWrap();
    if (value !== undefined) req.oncomplete = value;
    assert.strictEqual(tcp.connect(req, '127.0.0.1', up.port), 0);
    await up.next();
    await tick();
    assert.strictEqual(req.getAsyncId(), -1);
    await closed(tcp);
  }

  // A connection cancelled by its handle's close, and one request for two handles at once.
  const nowhere = await closedPort();
  tcp = new TCP(constants.SOCKET);
  req = new TCPConnectWrap();
  const cancelled = later();
  req.oncomplete = (status, handle, self, readable, writable) => cancelled.resolve([status, handle === tcp, readable, writable]);
  assert.strictEqual(tcp.connect(req, '127.0.0.1', up.port), 0);
  tcp.close();
  assert.deepStrictEqual(await cancelled.promise, [-125, true, false, false]);
  const first = new TCP(constants.SOCKET);
  const other = new TCP(constants.SOCKET);
  req = new TCPConnectWrap();
  let completions = 0;
  req.oncomplete = () => { completions++; };
  assert.strictEqual(first.connect(req, '127.0.0.1', up.port), 0);
  assert.strictEqual(other.connect(req, '127.0.0.1', nowhere), 0);
  for (let i = 0; i < 20 && completions < 2; i++) await tick();
  assert.strictEqual(completions, 2);
  assert.strictEqual(req.getAsyncId(), -1);
  await closed(first);
  await closed(other);

  // A handle that is connecting takes no second request, and no listen; one that is connected takes what the system
  // makes of another connection.
  tcp = new TCP(constants.SOCKET);
  const done = connecting(tcp, up.port);
  const spare = new TCPConnectWrap();
  assert.strictEqual(tcp.connect(spare, '127.0.0.1', up.port), -114);
  assert.strictEqual(spare.getAsyncId(), -1);
  assert.strictEqual(tcp.listen(1), -22);
  assert.strictEqual(await done, 0);
  for (let i = 0; i < 3; i++) assert.strictEqual(typeof await connecting(tcp, up.port), 'number');

  // Reading with callbacks that reset or close everything; a write to a handle whose other end has been reset.
  const peer = up.peers.at(-1);
  const read = later();
  peer.onread = function() {
    assert.strictEqual(this.reset(() => read.resolve(streamBaseState[kReadBytesOrError])), 0);
    this.close();
    up.server.close();
  };
  assert.strictEqual(peer.readStart(), 0);
  assert.strictEqual(tcp.writeUtf8String(request(), 'to a handle that resets'), 0);
  await read.promise;
  await gone(peer);
  await gone(up.server);
  await tick();
  const late = new WriteWrap();
  const lateDone = later();
  late.oncomplete = (status) => lateDone.resolve(status);
  const wrote = tcp.writeUtf8String(late, 'to nobody');
  if (wrote === 0 && streamBaseState[2] === 1) assert(await lateDone.promise <= 0);
  await closed(tcp);
  await up.end();
}

async function resets() {
  const up = listener();
  // A reset that libuv refuses, of a handle with no socket: its error, no callback, and the handle closes all the
  // same.
  const bare = new TCP(constants.SOCKET);
  assert.strictEqual(bare.reset(() => { throw new Error('a callback of a reset that failed'); }), -9);
  assert.strictEqual(bare.reset(), 0);
  assert.strictEqual(bare.close(), undefined);
  await gone(bare);
  assert.strictEqual(bare.reset(), -9);
  // One of a handle that is shutting down.
  let tcp = new TCP(constants.SOCKET);
  assert.strictEqual(await connecting(tcp, up.port), 0);
  const shut = new ShutdownWrap();
  const shutDone = later();
  shut.oncomplete = (status) => shutDone.resolve(status);
  assert.strictEqual(tcp.shutdown(shut), 0);
  const result = tcp.reset();
  assert(result === 0 || result === -22, `reset while shutting down: ${result}`);
  assert.strictEqual(typeof await shutDone.promise, 'number');
  await gone(tcp);
  // A callback that is none, that throws, and that uses the handle.
  for (const callback of [undefined, null, 5, {}, 'cb']) {
    tcp = new TCP(constants.SOCKET);
    assert.strictEqual(await connecting(tcp, up.port), 0);
    assert.strictEqual(tcp.reset(callback), 0);
    await gone(tcp);
  }
  tcp = new TCP(constants.SOCKET);
  assert.strictEqual(await connecting(tcp, up.port), 0);
  const thrown = thrownWith('from reset\'s callback');
  assert.strictEqual(tcp.reset(() => { throw new Error('from reset\'s callback'); }), 0);
  await thrown;
  await gone(tcp);
  tcp = new TCP(constants.SOCKET);
  assert.strictEqual(await connecting(tcp, up.port), 0);
  const used = later();
  assert.strictEqual(tcp.reset(function() {
    used.resolve([this.reset(), this.close(), this.readStart(), this.writeUtf8String(request(), 'x'), this.getsockname({}), this.setNoDelay(true), this.fd]);
  }), 0);
  assert.deepStrictEqual(await used.promise, [0, undefined, -22, -22, -9, 0, -22]);
  // A reset while a connection is being made, and of a server; writes that are queued go with it.
  const nowhere = await closedPort();
  tcp = new TCP(constants.SOCKET);
  const req = new TCPConnectWrap();
  const cancelled = later();
  req.oncomplete = (status) => cancelled.resolve(status);
  assert.strictEqual(tcp.connect(req, '127.0.0.1', nowhere), 0);
  const early = tcp.reset();
  assert.strictEqual(typeof early, 'number');
  assert.strictEqual(typeof await cancelled.promise, 'number');
  await gone(tcp);
  const server = new TCP(constants.SERVER);
  assert.strictEqual(server.bind('127.0.0.1', 0), 0);
  assert.strictEqual(server.listen(1), 0);
  assert.strictEqual(typeof server.reset(), 'number');
  await gone(server);
  tcp = new TCP(constants.SOCKET);
  assert.strictEqual(await connecting(tcp, up.port), 0);
  const big = Buffer.alloc(4 << 20, 'x');
  const statuses = [];
  for (let i = 0; i < 8; i++) {
    const write = new WriteWrap();
    write.oncomplete = (status) => statuses.push(status);
    assert.strictEqual(tcp.writeBuffer(write, big), 0);
  }
  assert.strictEqual(tcp.reset(), 0);
  await gone(tcp);
  await tick();
  assert(statuses.length >= 1 && statuses.every((status) => status <= 0), `queued writes: ${statuses}`);
  // net's own way to it.
  const through = later();
  const socket = net.connect(up.port, '127.0.0.1', () => { socket.resetAndDestroy(); });
  socket.on('close', through.resolve);
  await through.promise;
  const unconnected = new net.Socket();
  const refusedReset = later();
  unconnected.on('error', (error) => refusedReset.resolve(error.code));
  unconnected.resetAndDestroy();
  assert.strictEqual(await refusedReset.promise, 'ERR_SOCKET_CLOSED');
  await up.end();
}

async function dropped() {
  // Handles and requests dropped: a server listening, a handle connecting, connected and reading. They stay open
  // until the process ends, as Node's do, and a connection completes with nobody holding its request.
  const up = listener();
  const before = descriptors();
  for (let i = 0; i < 50; i++) {
    const server = new TCP(constants.SERVER);
    server.bind('127.0.0.1', 0);
    server.listen(1);
    const tcp = new TCP(constants.SOCKET);
    const req = new TCPConnectWrap();
    req.oncomplete = function(status, handle) { handle.onread = () => {}; handle.readStart(); };
    tcp.connect(req, '127.0.0.1', up.port);
    new TCP(constants.SOCKET);
    new TCPConnectWrap();
  }
  for (let i = 0; i < 400 && up.peers.length < 50; i++) { global.gc(); await tick(); }
  assert.strictEqual(up.peers.length, 50);
  assert(descriptors() <= before + 200, `descriptors: ${descriptors()} after ${before}`);
  for (const peer of up.peers) assert.strictEqual(peer.writeUtf8String(request(), 'still there'), 0);
  // A handle that has closed is collected, also one that its own onread and close callback reach, and one whose
  // reset libuv refused.
  const weak = [];
  for (let i = 0; i < 20; i++) {
    const tcp = new TCP(constants.SOCKET);
    assert.strictEqual(await connecting(tcp, up.port), 0);
    tcp.onread = () => tcp;
    assert.strictEqual(tcp.readStart(), 0);
    weak.push(new WeakRef(tcp));
    if (i % 2 === 0) await closed(tcp);
    else await new Promise((resolve) => tcp.reset(() => resolve(tcp)));
    const bare = new TCP(constants.SOCKET);
    bare.onread = () => bare;
    bare.reset(() => bare);
    weak.push(new WeakRef(bare));
  }
  for (let i = 0; i < 6; i++) { global.gc(); await tick(); }
  assert.strictEqual(weak.filter((ref) => ref.deref() !== undefined).length, 0);
  await up.end();
  for (let i = 0; i < 4; i++) { global.gc(); await tick(); }
}

async function workers() {
  // Workers with handles listening, connected, reading and connecting, torn down or ending by themselves.
  for (let round = 0; round < 6; round++) {
    const worker = new Worker(__filename, { workerData: {} });
    await new Promise((resolve) => worker.once('message', resolve));
    if (round % 2 === 0) await worker.terminate();
    else { worker.postMessage('end'); await new Promise((resolve) => worker.once('exit', resolve)); }
  }
}

function inWorker() {
  const server = new TCP(constants.SERVER);
  assert.strictEqual(server.bind('127.0.0.1', 0), 0);
  assert.strictEqual(server.listen(8), 0);
  const name = {};
  server.getsockname(name);
  const all = [server];
  server.onconnection = (status, peer) => {
    all.push(peer);
    peer.onread = () => {};
    peer.readStart();
    peer.writeUtf8String(request(), 'to the worker\'s client');
    if (all.length === 4) {
      // More connections are on their way as the worker says it is ready.
      for (let i = 0; i < 3; i++) {
        const tcp = new TCP(constants.SOCKET);
        const req = new TCPConnectWrap();
        req.oncomplete = () => {};
        tcp.connect(req, '127.0.0.1', name.port);
      }
      new TCP(constants.SERVER);
      parentPort.postMessage('ready');
    }
  };
  for (let i = 0; i < 2; i++) {
    const tcp = new TCP(constants.SOCKET);
    const req = new TCPConnectWrap();
    req.oncomplete = (status, handle) => { handle.onread = () => {}; handle.readStart(); };
    assert.strictEqual(tcp.connect(req, '127.0.0.1', name.port), 0);
    all.push(tcp);
  }
  parentPort.on('message', () => process.exit(0));
}

async function memory() {
  // Many rounds of everything a handle does; the memory and the descriptors stay as they were.
  const nowhere = await closedPort();
  const round = async (count) => {
    for (let i = 0; i < count; i++) {
      const server = new TCP(constants.SERVER);
      server.bind('127.0.0.1', 0);
      server.listen(8);
      const name = {};
      server.getsockname(name);
      const peers = [];
      const arrived = later();
      server.onconnection = (status, peer) => { peers.push(peer); arrived.resolve(); };
      const tcp = new TCP(constants.SOCKET);
      const done = connecting(tcp, name.port);
      const cancelled = new TCP(constants.SOCKET);
      const req = new TCPConnectWrap();
      req.oncomplete = () => {};
      cancelled.connect(req, '127.0.0.1', nowhere);
      cancelled.close();
      await done;
      await arrived.promise;
      peers[0].onread = () => {};
      peers[0].readStart();
      tcp.writeUtf8String(request(), 'x');
      tcp.asyncReset({});
      tcp.fd;
      tcp.getpeername({});
      tcp.setNoDelay(true);
      tcp.setKeepAlive(1, 1);
      tcp.connect(new TCPConnectWrap(), 'none', 1);
      tcp.connect(new TCPConnectWrap(), '127.0.0.1', name.port);
      try { tcp.connect({}, '127.0.0.1', 1); } catch {}
      try { new TCP(9); } catch {}
      try { tcp.getsockname(); } catch {}
      new TCPConnectWrap();
      new TCP(constants.SOCKET).reset();
      for (const peer of peers) { if (i % 2 === 0) peer.close(); else peer.reset(() => {}); }
      if (i % 3 === 0) tcp.close(); else if (i % 3 === 1) await closed(tcp); else await new Promise((resolve) => tcp.reset(resolve));
      await closed(server);
      if (i % 200 === 199) { global.gc(); await tick(); }
    }
    global.gc();
    await tick();
    global.gc();
    await tick();
  };
  // The first thousands of rounds grow the process by what the collector and the allocator keep for the next.
  await round(5000);
  const descriptorsBefore = descriptors();
  const before = process.memoryUsage().rss;
  await round(4000);
  const grown = (process.memoryUsage().rss - before) / 4000;
  assert(grown < 600, `LEAK ${grown.toFixed(1)} bytes kept per round`);
  assert(descriptors() <= descriptorsBefore, `descriptors left open: ${descriptors()} after ${descriptorsBefore}`);
}

async function main() {
  // What callbacks throw arrives here: only what this test throws is let by.
  const expected = ['from onconnection', 'from the getter', 'after the close', 'from oncomplete', 'from the request\'s getter', 'from reset\'s callback'];
  const unexpected = [];
  process.on('uncaughtException', (e) => { if (!expected.includes(e && e.message)) unexpected.push(e); });
  const only = process.env.TCP_MISUSE_PARTS ? process.env.TCP_MISUSE_PARTS.split(',') : null;
  for (const part of [calls, hostile, callbacks, resets, dropped, workers, memory]) {
    if (only && !only.includes(part.name)) continue;
    if (process.env.TCP_MISUSE_SAY) console.log(`part: ${part.name}`);
    await part();
  }
  // What is left open as the process ends: a server, a handle connecting to it, and one reading.
  const last = listener();
  const tcp = new TCP(constants.SOCKET);
  const req = new TCPConnectWrap();
  req.oncomplete = () => {};
  tcp.connect(req, '127.0.0.1', last.port);
  last.server.unref();
  await tick();
  assert.deepStrictEqual(unexpected, []);
  console.log('tcp_wrap misuse: ok');
  process.exit(0);
}

main().catch((e) => {
  console.log('tcp_wrap misuse: FAILED');
  console.log(e);
  process.exit(1);
});
