'use strict';
// The pipe_wrap binding misused: the calls where Node stops the process (arguments of the wrong kinds, counts or
// values), which throw or answer here; methods on the wrong objects; values whose conversion closes the pipe, throws
// or makes another; callbacks and getters that throw, close the server or the pipe, or use the request again;
// connections cancelled by a close; requests used twice at once; handles dropped open; what is not a handle sent over
// an IPC channel, and children that go while handles are sent; workers torn down with pipes open; and memory and
// descriptors over many rounds.
// Run with --expose-internals --expose-gc. Prints "pipe_wrap misuse: ok".
const assert = require('assert');
const child_process = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const { internalBinding } = require('internal/test/binding');
const { Pipe, PipeConnectWrap, constants } = internalBinding('pipe_wrap');
const { TTY } = internalBinding('tty_wrap');
const { UDP } = internalBinding('udp_wrap');
const { WriteWrap, ShutdownWrap, streamBaseState, kReadBytesOrError } = internalBinding('stream_wrap');

const LibuvStreamWrap = Object.getPrototypeOf(Pipe.prototype).constructor;
const HandleWrap = Object.getPrototypeOf(LibuvStreamWrap.prototype).constructor;
const AsyncWrap = Object.getPrototypeOf(HandleWrap.prototype).constructor;
const badType = { name: 'TypeError' };
const badRange = { name: 'RangeError' };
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
const file = fs.openSync(__filename, 'r');

if (!isMainThread) { inWorker(); return; }
if (process.argv[2] === 'child') { child(); return; }

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pipe-misuse-'));
let names = 0;
const fresh = () => path.join(dir, `p${names++}`);

// A server on a new path, which keeps what connects to it, and closes it all.
function listener() {
  const server = new Pipe(constants.SERVER);
  const name = fresh();
  assert.strictEqual(server.bind(name), 0);
  assert.strictEqual(server.listen(128), 0);
  const peers = [];
  let waiting = [];
  server.onconnection = (status, peer) => {
    assert.strictEqual(status, 0);
    peers.push(peer);
    for (const resolve of waiting.splice(0)) resolve(peer);
  };
  return {
    server, name, peers,
    next: () => new Promise((resolve) => waiting.push(resolve)),
    async end() {
      for (const peer of peers) if (peer.getAsyncId() !== -1) peer.close();
      if (server.getAsyncId() !== -1) await closed(server);
    },
  };
}
// A pipe connected to the path: its status, when its request is done.
function connecting(pipe, name, req = new PipeConnectWrap()) {
  return new Promise((resolve) => {
    req.oncomplete = (status) => resolve(status);
    const started = pipe.connect(req, name);
    if (started !== 0) resolve(started);
  });
}

async function calls() {
  // The constructors.
  assert.throws(() => Pipe(constants.SOCKET), badType);
  assert.throws(() => PipeConnectWrap(), badType);
  for (const bad of [undefined, null, '0', 1.5, NaN, -0, 2 ** 31, {}, [], true, 1n, Symbol('s'), { valueOf() { throw new Error('never asked'); } }]) {
    assert.throws(() => new Pipe(bad), badType, String(typeof bad));
  }
  assert.throws(() => new Pipe(), badType);
  for (const bad of [3, -1, 99, -(2 ** 31), 2 ** 31 - 1]) assert.throws(() => new Pipe(bad), badRange);
  assert.strictEqual(Reflect.ownKeys(new PipeConnectWrap(1, 2, 3)).length, 0);
  class Mine extends Pipe {}
  const mine = new Mine(constants.SOCKET);
  assert.strictEqual(mine.getProviderType(), 25);
  await closed(mine);
  // A pipe made for another class's prototype is a pipe all the same.
  const odd = Reflect.construct(Pipe, [0], Object);
  assert.strictEqual(Object.getPrototypeOf(odd), Object.prototype);
  assert.strictEqual(Pipe.prototype.bind.call(odd, 'x'.repeat(5000)), -22);
  HandleWrap.prototype.close.call(odd);

  // fchmod and connect, whose arguments Node asserts.
  const pipe = new Pipe(constants.SOCKET);
  for (const bad of [undefined, null, '3', 1.5, {}, 2 ** 32, 1n, NaN]) assert.throws(() => pipe.fchmod(bad), badType);
  assert.throws(() => pipe.fchmod(), badType);
  const req = new PipeConnectWrap();
  const name = fresh();
  for (const bad of [undefined, null, 5, 'req', () => {}, {}, [], new WriteWrap(), new ShutdownWrap(), pipe, Object.create(req), new Proxy(req, {})]) {
    assert.throws(() => pipe.connect(bad, name), badType);
  }
  for (const bad of [undefined, null, 5, {}, [name], Buffer.from(name), { toString() { throw new Error('never asked'); } }]) {
    assert.throws(() => pipe.connect(req, bad), badType);
  }
  assert.throws(() => pipe.connect(), badType);
  assert.throws(() => pipe.connect(req), badType);
  assert.strictEqual(req.getAsyncId(), -1);
  assert.strictEqual(req.getProviderType(), 0);
  // A name with a zero byte in it, and one too long for an address.
  assert.strictEqual(typeof pipe.connect(new PipeConnectWrap(), 'a\0b'), 'number');
  assert.strictEqual(pipe.connect(new PipeConnectWrap(), 'x'.repeat(5000)), -22);
  assert.strictEqual(pipe.bind('x'.repeat(5000)), -22);
  await tick();
  await closed(pipe);

  // Methods on the wrong objects: another class's handle, a request, a prototype, and what is no object.
  const tty = new TTY(file, {});
  const other = new Pipe(constants.SOCKET);
  const wrong = [undefined, null, 1, 'pipe', {}, [], () => {}, Pipe.prototype, LibuvStreamWrap.prototype, Object.create(other), new Proxy(other, {}), tty,
    new PipeConnectWrap(), new WriteWrap(), new UDP()];
  for (const receiver of wrong) {
    for (const method of ['bind', 'listen', 'connect', 'open', 'fchmod']) {
      assert.throws(() => Pipe.prototype[method].call(receiver, 0, 'x'), badType, `${method} on ${typeof receiver}`);
    }
  }
  assert.throws(() => TTY.prototype.getWindowSize.call(other, []), badType);
  assert.throws(() => TTY.prototype.setRawMode.call(other, true), badType);
  for (const receiver of [undefined, null, 1, {}, AsyncWrap.prototype, Object.create(new WriteWrap()), Object.create(new PipeConnectWrap())]) {
    for (const method of ['getAsyncId', 'getProviderType']) assert.throws(() => AsyncWrap.prototype[method].call(receiver), badType);
    assert.throws(() => AsyncWrap.prototype.asyncReset.call(receiver, {}), badType);
  }
  // A write's request has them, and is none until a write waits.
  assert.strictEqual(AsyncWrap.prototype.getAsyncId.call(new WriteWrap()), -1);
  assert.strictEqual(AsyncWrap.prototype.getProviderType.call(new WriteWrap()), 0);
  assert.strictEqual(AsyncWrap.prototype.asyncReset.call(new WriteWrap(), {}), undefined);
  // A request's asyncReset, with and without an object; a request has none of a handle's methods.
  const idle = new PipeConnectWrap();
  for (const bad of [undefined, null, 1, 'x']) assert.throws(() => idle.asyncReset(bad), badType);
  assert.strictEqual(idle.asyncReset({}), undefined);
  assert.strictEqual(idle.asyncReset(idle), undefined);
  for (const method of ['close', 'ref', 'unref', 'hasRef']) assert.throws(() => HandleWrap.prototype[method].call(idle), badType);
  for (const method of ['readStart', 'readStop', 'setBlocking']) assert.throws(() => LibuvStreamWrap.prototype[method].call(idle, true), badType);
  await closed(other);
  (new UDP()).close();
}

async function hostile() {
  // Values whose conversion closes the pipe, throws, or makes another.
  let pipe = new Pipe(constants.SERVER);
  assert.strictEqual(pipe.bind({ toString() { pipe.close(); return fresh(); } }), -22);
  await gone(pipe);
  pipe = new Pipe(constants.SERVER);
  assert.strictEqual(pipe.bind(fresh()), 0);
  assert.strictEqual(pipe.listen({ valueOf() { pipe.close(); return 4; } }), -22);
  await gone(pipe);
  pipe = new Pipe(constants.SOCKET);
  const descriptor = fs.openSync('/dev/null', 'r');
  assert.strictEqual(pipe.open({ valueOf() { pipe.close(); return descriptor; } }), -9);
  await gone(pipe);
  fs.closeSync(descriptor);
  pipe = new Pipe(constants.SERVER);
  assert.throws(() => pipe.bind({ toString() { throw new RangeError('boom'); } }), badRange);
  assert.throws(() => pipe.listen({ valueOf() { throw new RangeError('boom'); } }), badRange);
  assert.throws(() => pipe.open({ valueOf() { throw new RangeError('boom'); } }), badRange);
  assert.throws(() => pipe.bind(Symbol('s')), badType);
  assert.throws(() => pipe.listen(Symbol('s')), badType);
  assert.throws(() => pipe.open(1n), badType);
  let inner;
  assert.strictEqual(pipe.bind({ toString() { inner = new Pipe(constants.SERVER); inner.bind(fresh()); global.gc(); return fresh(); } }), 0);
  await closed(inner);
  await closed(pipe);
  // What a closed pipe answers, and one that is closing.
  pipe = new Pipe(constants.SOCKET);
  pipe.close();
  assert.strictEqual(pipe.bind(fresh()), -22);
  assert.strictEqual(pipe.listen(1), -22);
  assert.strictEqual(pipe.open(file), -9);
  assert.strictEqual(pipe.fchmod(3), -9);
  assert.strictEqual(pipe.connect(new PipeConnectWrap(), fresh()), -22);
  await gone(pipe);
  for (const method of ['bind', 'listen', 'open', 'fchmod']) assert.strictEqual(pipe[method](3), undefined);
  assert.strictEqual(pipe.connect(new PipeConnectWrap(), fresh()), undefined);
  // As on Node, a pipe that has gone does not look at its arguments.
  assert.strictEqual(pipe.connect({}, fresh()), undefined);
  assert.strictEqual(pipe.fchmod('3'), undefined);
  // Descriptors that are none, and one given twice.
  pipe = new Pipe(constants.SOCKET);
  for (const bad of [-1, 9999, 2 ** 31 - 1, -(2 ** 31)]) assert.strictEqual(pipe.open(bad), -9);
  await closed(pipe);
  // A server that is none yet, and one whose path goes.
  pipe = new Pipe(constants.SERVER);
  assert.strictEqual(pipe.listen(1), -22);
  const name = fresh();
  assert.strictEqual(pipe.bind(name), 0);
  fs.unlinkSync(name);
  assert.strictEqual(pipe.listen(0), 0);
  assert.strictEqual(pipe.fchmod(3), -2);
  await closed(pipe);
  // A listening pipe is no stream to read or write.
  const up = listener();
  assert.strictEqual(typeof up.server.readStart(), 'number');
  assert.strictEqual(typeof up.server.writeUtf8String(request(), 'x'), 'number');
  assert.strictEqual(typeof up.server.shutdown(new ShutdownWrap()), 'number');
  assert.strictEqual(up.server.connect(new PipeConnectWrap(), up.name), -22);
  await tick();
  await up.end();
}

async function callbacks() {
  // onconnection that throws, closes the server, or is no function; a getter for it that throws or closes.
  let up = listener();
  up.server.onconnection = () => { throw new Error('from onconnection'); };
  let thrown = thrownWith('from onconnection');
  let pipe = new Pipe(constants.SOCKET);
  assert.strictEqual(await connecting(pipe, up.name), 0);
  await thrown;
  up.server.onconnection = function(status, peer) { peer.close(); this.close(); };
  const second = new Pipe(constants.SOCKET);
  assert.strictEqual(await connecting(second, up.name), 0);
  await gone(up.server);
  await closed(pipe);
  await closed(second);

  up = listener();
  up.server.onconnection = 5;
  pipe = new Pipe(constants.SOCKET);
  assert.strictEqual(await connecting(pipe, up.name), 0);
  await tick();
  Object.defineProperty(up.server, 'onconnection', { configurable: true, get() { throw new Error('from the getter'); } });
  thrown = thrownWith('from the getter');
  const third = new Pipe(constants.SOCKET);
  assert.strictEqual(await connecting(third, up.name), 0);
  await thrown;
  Object.defineProperty(up.server, 'onconnection', { configurable: true, get() { up.server.close(); return () => { throw new Error('after the close'); }; } });
  thrown = thrownWith('after the close');
  const fourth = new Pipe(constants.SOCKET);
  assert.strictEqual(await connecting(fourth, up.name), 0);
  await thrown;
  await gone(up.server);
  for (const each of [pipe, third, fourth]) await closed(each);

  // oncomplete that throws, closes the pipe, or connects again with the same request; a getter that throws.
  up = listener();
  pipe = new Pipe(constants.SOCKET);
  let req = new PipeConnectWrap();
  req.oncomplete = () => { throw new Error('from oncomplete'); };
  thrown = thrownWith('from oncomplete');
  assert.strictEqual(pipe.connect(req, up.name), 0);
  await thrown;
  await tick();
  assert.strictEqual(req.getAsyncId(), -1);
  await closed(pipe);

  pipe = new Pipe(constants.SOCKET);
  req = new PipeConnectWrap();
  let again = later();
  const next = new Pipe(constants.SOCKET);
  req.oncomplete = function(status, handle) {
    handle.close();
    if (handle === pipe) {
      assert.strictEqual(this.getProviderType(), 23);
      assert.strictEqual(next.connect(this, up.name), 0);
      assert(this.getAsyncId() > 0);
    } else {
      again.resolve(status);
    }
  };
  assert.strictEqual(pipe.connect(req, up.name), 0);
  assert.strictEqual(await again.promise, 0);
  await tick();
  assert.strictEqual(req.getAsyncId(), -1);
  await gone(pipe);
  await gone(next);

  pipe = new Pipe(constants.SOCKET);
  req = new PipeConnectWrap();
  Object.defineProperty(req, 'oncomplete', { get() { pipe.close(); throw new Error('from the request\'s getter'); } });
  thrown = thrownWith('from the request\'s getter');
  assert.strictEqual(pipe.connect(req, up.name), 0);
  await thrown;
  await gone(pipe);
  await tick();
  assert.strictEqual(req.getProviderType(), 0);

  // No oncomplete at all, and one that is no function: nothing is called.
  pipe = new Pipe(constants.SOCKET);
  assert.strictEqual(pipe.connect(new PipeConnectWrap(), up.name), 0);
  req = new PipeConnectWrap();
  req.oncomplete = 'no function';
  const also = new Pipe(constants.SOCKET);
  assert.strictEqual(also.connect(req, up.name), 0);
  for (let i = 0; i < 5; i++) await tick();
  assert.strictEqual(req.getAsyncId(), -1);
  await closed(pipe);
  await closed(also);

  // A connection cancelled by its pipe's close, and one request for two pipes at once.
  pipe = new Pipe(constants.SOCKET);
  req = new PipeConnectWrap();
  const cancelled = later();
  req.oncomplete = function(status, handle, self, readable, writable) { cancelled.resolve([status, handle === pipe, self === req, readable, writable]); };
  assert.strictEqual(pipe.connect(req, up.name), 0);
  pipe.close();
  assert.deepStrictEqual(await cancelled.promise, [-125, true, true, false, false]);
  await gone(pipe);
  const one = new Pipe(constants.SOCKET);
  const two = new Pipe(constants.SOCKET);
  req = new PipeConnectWrap();
  const seen = [];
  const both = later();
  req.oncomplete = (status, handle) => { seen.push([status, handle === one ? 'one' : 'two']); if (seen.length === 2) both.resolve(); };
  assert.strictEqual(one.connect(req, up.name), 0);
  const first = req.getAsyncId();
  assert.strictEqual(two.connect(req, up.name), 0);
  assert(req.getAsyncId() > first);
  await both.promise;
  assert.deepStrictEqual(seen.sort(), [[0, 'one'], [0, 'two']]);
  // A pipe that is connecting takes no second request, and no listen; one that is connected fails its next.
  const busy = new Pipe(constants.SOCKET);
  const busyDone = connecting(busy, up.name);
  assert.strictEqual(busy.connect(new PipeConnectWrap(), up.name), -114);
  assert.strictEqual(busy.listen(1), -22);
  assert.strictEqual(await busyDone, 0);
  await closed(busy);
  const repeat = await connecting(one, up.name);
  assert(repeat < 0, `a connected pipe connected again: ${repeat}`);
  await closed(one);
  await closed(two);

  // Reading with callbacks that close everything; a write to a pipe whose other end has gone.
  pipe = new Pipe(constants.SOCKET);
  const arriving = up.next();
  assert.strictEqual(await connecting(pipe, up.name), 0);
  const peer = await arriving;
  const read = later();
  peer.onread = function() { this.close(); up.server.close(); read.resolve(streamBaseState[kReadBytesOrError]); };
  assert.strictEqual(peer.readStart(), 0);
  assert.strictEqual(pipe.writeUtf8String(request(), 'x'), 0);
  assert.strictEqual(await read.promise, 1);
  await gone(peer);
  await gone(up.server);
  const late = pipe.writeUtf8String(request(), 'to nobody');
  assert([0, -32].includes(late), `a write to a closed end: ${late}`);
  await tick();
  await closed(pipe);
  await up.end();
}

async function dropped() {
  // Handles and requests dropped: a server listening, a pipe connecting, connected and reading. They stay open until
  // the process ends, as Node's do, and a connection completes with nobody holding its request.
  const up = listener();
  const before = descriptors();
  for (let i = 0; i < 50; i++) {
    const server = new Pipe(constants.SERVER);
    server.bind(fresh());
    server.listen(1);
    const pipe = new Pipe(constants.SOCKET);
    const req = new PipeConnectWrap();
    req.oncomplete = function(status, handle) { handle.onread = () => {}; handle.readStart(); };
    pipe.connect(req, up.name);
    new Pipe(constants.IPC);
    new PipeConnectWrap();
  }
  // libuv takes one connection each time round its loop.
  for (let i = 0; i < 400 && up.peers.length < 50; i++) { global.gc(); await tick(); }
  assert.strictEqual(up.peers.length, 50);
  assert(descriptors() <= before + 200, `descriptors: ${descriptors()} after ${before}`);
  for (const peer of up.peers) assert.strictEqual(peer.writeUtf8String(request(), 'still there'), 0);
  // A pipe that has closed is collected, also one that its own onread reaches.
  const weak = [];
  for (let i = 0; i < 20; i++) {
    const pipe = new Pipe(constants.SOCKET);
    assert.strictEqual(await connecting(pipe, up.name), 0);
    pipe.onread = () => pipe;
    assert.strictEqual(pipe.readStart(), 0);
    weak.push(new WeakRef(pipe));
    await closed(pipe);
  }
  for (let i = 0; i < 6; i++) { global.gc(); await tick(); }
  assert.strictEqual(weak.filter((ref) => ref.deref() !== undefined).length, 0);
  await up.end();
  for (let i = 0; i < 4; i++) { global.gc(); await tick(); }
}

async function ipc() {
  // What is no open handle, sent over an IPC channel by its handle's own writes: UV_EINVAL, and nothing is written.
  const forked = child_process.fork(__filename, ['child'], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const channel = forked[Object.getOwnPropertySymbols(forked).find((symbol) => symbol.description === 'kChannelHandle')];
  assert.strictEqual(channel.constructor, Pipe);
  const replies = [];
  let waiting = null;
  forked.on('message', (message, handle) => { replies.push([message, handle]); if (waiting) waiting(); });
  const reply = async () => {
    while (replies.length === 0) await new Promise((resolve) => { waiting = resolve; });
    return replies.shift();
  };
  const shut = new Pipe(constants.SOCKET);
  await closed(shut);
  const closing = new Pipe(constants.SOCKET);
  closing.close();
  const unmade = new TTY(file, {});
  // A line the child's channel reads and makes nothing of.
  const line = '{"cmd":"NODE_PIPE_MISUSE"}\n';
  for (const none of [{}, [], new PipeConnectWrap(), new WriteWrap(), shut, closing, unmade, Pipe.prototype, new Proxy(channel, {}), Object.create(channel), () => {}]) {
    for (const method of ['writeUtf8String', 'writeAsciiString', 'writeLatin1String', 'writeUcs2String']) {
      const req = request();
      assert.strictEqual(channel[method](req, method === 'writeUcs2String' ? '' : line, none), -22, `${method} with ${none.constructor?.name}`);
    }
    assert.strictEqual(channel.writeBuffer(request(), Buffer.from(line), none), -22);
  }
  // Values that are no objects are no handles to send: the write is a plain one.
  for (const plain of [undefined, null, 5, 'handle', true]) assert.strictEqual(channel.writeUtf8String(request(), line, plain), 0);
  // A handle sent by the channel's own write: the request keeps it.
  const up = listener();
  const sent = request();
  assert.strictEqual(channel.writeUtf8String(sent, `${JSON.stringify({ say: 'raw' })}\n`, up.server), 0);
  assert.strictEqual(sent.handle, up.server);
  assert.deepStrictEqual((await reply())[0], { heard: 'raw' });
  const udp = new UDP();
  assert.strictEqual(udp.bind('127.0.0.1', 0, 0), 0);
  assert.strictEqual(channel.writeBuffer(request(), Buffer.from(`${JSON.stringify({ say: 'raw' })}\n`), udp), 0);
  assert.deepStrictEqual((await reply())[0], { heard: 'raw' });
  udp.close();
  // Handles sent and closed at once, and the same one many times.
  for (let i = 0; i < 20; i++) {
    const server = net.createServer();
    await new Promise((resolve) => server.listen(fresh(), resolve));
    forked.send({ say: 'keep' }, server);
    forked.send({ say: 'keep' }, server);
    server.close();
    // The second waits for the first to be taken, and by then its server has closed: it goes without one.
    assert.strictEqual((await reply())[0].handle, 'Pipe');
    assert([undefined, 'Pipe'].includes((await reply())[0].handle));
  }
  // The child sends handles back, and goes while more are on their way to it.
  forked.send({ say: 'send some back', path: fresh() });
  for (let i = 0; i < 5; i++) {
    const [message, handle] = await reply();
    assert.strictEqual(message.heard, 'send some back');
    assert.strictEqual(handle.constructor, net.Server);
    assert.strictEqual(handle._handle.constructor, Pipe);
    handle.close();
  }
  const exited = new Promise((resolve) => forked.once('exit', resolve));
  forked.on('error', () => {});
  forked.send({ say: 'go' });
  for (let i = 0; i < 50 && forked.connected; i++) {
    const server = net.createServer();
    await new Promise((resolve) => server.listen(fresh(), resolve));
    forked.send({ say: 'keep' }, server, () => {});
    server.close();
  }
  await exited;
  await up.end();
  for (let i = 0; i < 5; i++) await tick();
  // The channel after its child: its writes answer and do nothing.
  const after = channel.writeUtf8String(request(), line, up.server);
  assert(after === undefined || after < 0, `a write on a closed channel: ${after}`);

  // A pipe made for IPC that is connected by hand: a handle goes out with its bytes.
  const hand = listener();
  const own = new Pipe(constants.IPC);
  const arriving = hand.next();
  assert.strictEqual(await connecting(own, hand.name), 0);
  const peer = await arriving;
  const read = later();
  peer.onread = (buffer) => read.resolve(buffer ? Buffer.from(buffer).toString() : streamBaseState[kReadBytesOrError]);
  peer.readStart();
  const carried = request();
  assert.strictEqual(own.writeUtf8String(carried, 'with a handle', hand.server), 0);
  assert.strictEqual(carried.handle, hand.server);
  assert.strictEqual(await read.promise, 'with a handle');
  assert.strictEqual(own.writeUtf8String(request(), 'x', {}), -22);
  assert.strictEqual(peer.writeUtf8String(request(), 'x', {}), 0);
  await closed(own);
  await hand.end();
}

// The child of the IPC part: says what it heard, keeps or closes what it is given, and sends servers back.
function child() {
  const kept = [];
  process.on('disconnect', () => process.exit(0));
  process.on('message', (message, handle) => {
    const reply = { heard: message.say };
    if (handle !== undefined) reply.handle = (handle._handle ?? handle).constructor.name;
    if (message.say === 'go') process.exit(0);
    if (message.say === 'send some back') {
      const server = net.createServer();
      // One after another: a send waits for the one before it to be taken, and takes its handle only then.
      let left = 5;
      const one = () => { if (left-- > 0) process.send(reply, server, one); else server.close(); };
      server.listen(message.path, one);
      return;
    }
    if (message.say === 'keep' && handle !== undefined) { if (kept.length % 2 === 0) kept.push(handle); else { kept.push(null); handle.close(); } }
    process.send(reply);
  });
}

async function workers() {
  // Workers with pipes listening, connected, reading and connecting, torn down or ending by themselves.
  for (let round = 0; round < 6; round++) {
    const worker = new Worker(__filename, { workerData: { name: fresh() } });
    await new Promise((resolve) => worker.once('message', resolve));
    if (round % 2 === 0) await worker.terminate();
    else { worker.postMessage('end'); await new Promise((resolve) => worker.once('exit', resolve)); }
  }
}

function inWorker() {
  const server = new Pipe(constants.SERVER);
  assert.strictEqual(server.bind(workerData.name), 0);
  assert.strictEqual(server.listen(8), 0);
  const all = [server];
  server.onconnection = (status, peer) => {
    all.push(peer);
    peer.onread = () => {};
    peer.readStart();
    peer.writeUtf8String(request(), 'to the worker\'s client');
    if (all.length === 4) {
      // More connections are on their way as the worker says it is ready.
      for (let i = 0; i < 3; i++) {
        const pipe = new Pipe(constants.SOCKET);
        const req = new PipeConnectWrap();
        req.oncomplete = () => {};
        pipe.connect(req, workerData.name);
      }
      new Pipe(constants.IPC);
      parentPort.postMessage('ready');
    }
  };
  for (let i = 0; i < 2; i++) {
    const pipe = new Pipe(constants.SOCKET);
    const req = new PipeConnectWrap();
    req.oncomplete = (status, handle) => { handle.onread = () => {}; handle.readStart(); };
    assert.strictEqual(pipe.connect(req, workerData.name), 0);
    all.push(pipe);
  }
  parentPort.on('message', () => process.exit(0));
}

async function memory() {
  // Many rounds of everything a pipe does; the memory and the descriptors stay as they were.
  const name = fresh();
  const round = async (count) => {
    for (let i = 0; i < count; i++) {
      const server = new Pipe(constants.SERVER);
      server.bind(name);
      server.listen(8);
      server.fchmod(3);
      const peers = [];
      const arrived = later();
      server.onconnection = (status, peer) => { peers.push(peer); if (peers.length === 2) arrived.resolve(); };
      const pipe = new Pipe(i % 2 === 0 ? constants.SOCKET : constants.IPC);
      const done = connecting(pipe, name);
      const cancelled = new Pipe(constants.SOCKET);
      const req = new PipeConnectWrap();
      req.oncomplete = () => {};
      cancelled.connect(req, name);
      cancelled.close();
      await done;
      await arrived.promise;
      peers[0].onread = () => {};
      peers[0].readStart();
      pipe.writeUtf8String(request(), 'x', server);
      pipe.asyncReset({});
      pipe.fd;
      pipe.connect(new PipeConnectWrap(), '');
      try { pipe.connect({}, name); } catch {}
      try { new Pipe(9); } catch {}
      try { pipe.fchmod(); } catch {}
      new PipeConnectWrap();
      for (const peer of peers) peer.close();
      if (i % 3 === 0) pipe.close(); else if (i % 3 === 1) await closed(pipe); else pipe.close(() => {});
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
  const expected = ['from onconnection', 'from the getter', 'after the close', 'from oncomplete', 'from the request\'s getter'];
  const unexpected = [];
  process.on('uncaughtException', (e) => { if (!expected.includes(e && e.message)) unexpected.push(e); });
  const only = process.env.PIPE_MISUSE_PARTS ? process.env.PIPE_MISUSE_PARTS.split(',') : null;
  for (const part of [calls, hostile, callbacks, dropped, ipc, workers, memory]) {
    if (only && !only.includes(part.name)) continue;
    if (process.env.PIPE_MISUSE_SAY) console.log(`part: ${part.name}`);
    await part();
  }
  // What is left open as the process ends: a server, a pipe connecting to it, and one reading.
  const last = listener();
  const pipe = new Pipe(constants.SOCKET);
  const req = new PipeConnectWrap();
  req.oncomplete = () => {};
  pipe.connect(req, last.name);
  last.server.unref();
  await tick();
  assert.deepStrictEqual(unexpected, []);
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('pipe_wrap misuse: ok');
  process.exit(0);
}

main().catch((e) => {
  console.log('pipe_wrap misuse: FAILED');
  console.log(e);
  process.exit(1);
});
