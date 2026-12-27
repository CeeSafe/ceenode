'use strict';
// The life of a stream handle misused: HandleWrap's and AsyncWrap's methods on the wrong objects and with the wrong
// arguments, where Node stops the process and this throws; async hooks that use, close and reset the resource they
// are told of; closes and resets from inside every callback; a close callback that cannot be kept, is replaced, or
// throws; objects whose symbols' properties throw; handles dropped open, closing and never made, with the collector
// run; workers that end, exit and are terminated with handles in every state; and memory and descriptors over many
// rounds.
// Run with --expose-internals --expose-gc. Prints "handle life misuse: ok".
const assert = require('assert');
const async_hooks = require('async_hooks');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const { internalBinding } = require('internal/test/binding');
const { WriteWrap, ShutdownWrap, streamBaseState, kLastWriteWasAsync } = internalBinding('stream_wrap');
const { TCP, TCPConnectWrap, constants } = internalBinding('tcp_wrap');
const { Pipe, PipeConnectWrap, constants: PipeConstants } = internalBinding('pipe_wrap');
const { TTY } = internalBinding('tty_wrap');
const { handle_onclose, owner_symbol, resource_symbol } = internalBinding('symbols');

const EINVAL = -22;
const badType = { name: 'TypeError' };
const tick = () => new Promise((resolve) => setImmediate(resolve));
const closed = (handle) => new Promise((resolve) => handle.close(resolve));
const later = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};
const until = async (test, what = 'a condition') => {
  const start = Date.now();
  while (!test()) {
    assert(Date.now() - start < 60000, `waited too long for ${what}`);
    await tick();
  }
};
const gone = (handle) => until(() => handle.getAsyncId() === -1, 'a handle to be gone');
const descriptors = () => fs.readdirSync('/proc/self/fd').length;
const say = (what) => { if (process.env.HANDLE_MISUSE_SAY) console.log(`  ${what}`); };
let files = 0;
const socketPath = () => path.join(os.tmpdir(), `handle-life-${process.pid}-${require('worker_threads').threadId}-${files++}.sock`);

const makers = [
  () => new TCP(constants.SOCKET),
  () => new TCP(constants.SERVER),
  () => new Pipe(PipeConstants.SOCKET),
  () => new Pipe(PipeConstants.SERVER),
  () => new Pipe(PipeConstants.IPC),
];

// A handle that libuv would not make: a TTY of a file.
function unmade() {
  const fd = fs.openSync(__filename, 'r');
  const context = {};
  const tty = new TTY(fd, context);
  fs.closeSync(fd);
  assert.strictEqual(context.code, 'EINVAL');
  return tty;
}

// A client connected to a server's end of the connection.
async function pair() {
  const server = new TCP(constants.SERVER);
  server.bind('127.0.0.1', 0);
  server.listen(8);
  const name = {};
  server.getsockname(name);
  const arrived = later();
  server.onconnection = (status, handle) => arrived.resolve(handle);
  const client = new TCP(constants.SOCKET);
  const req = new TCPConnectWrap();
  const connected = later();
  req.oncomplete = connected.resolve;
  assert.strictEqual(client.connect(req, '127.0.0.1', name.port), 0);
  await connected.promise;
  const peer = await arrived.promise;
  return { server, client, peer, port: name.port, end: () => Promise.all([client, peer, server].map((h) => (h.getAsyncId() === -1 ? null : closed(h)))) };
}

function send(handle, data) {
  const req = new WriteWrap();
  const done = later();
  req.oncomplete = () => done.resolve();
  const error = handle.writeLatin1String(req, data);
  assert.strictEqual(error, 0);
  return streamBaseState[kLastWriteWasAsync] ? done.promise : Promise.resolve();
}

async function calls() {
  const handleWrap = Object.getPrototypeOf(Object.getPrototypeOf(TCP.prototype));
  const asyncWrap = Object.getPrototypeOf(handleWrap);
  const live = new TCP(constants.SOCKET);
  const wrong = [undefined, null, 1, 'x', {}, [], () => {}, Object.create(TCP.prototype), new Proxy(live, {}), Symbol('s')];
  for (const name of ['close', 'hasRef', 'ref', 'unref']) {
    assert.strictEqual(typeof handleWrap[name], 'function', name);
    for (const receiver of wrong) assert.throws(() => handleWrap[name].call(receiver, () => {}), badType, `${name} of ${String(receiver)}`);
    assert.throws(() => handleWrap[name].call(new WriteWrap(), () => {}), badType, `${name} of a request`);
  }
  for (const name of ['getAsyncId', 'getProviderType', 'asyncReset']) {
    assert.strictEqual(typeof asyncWrap[name], 'function', name);
    for (const receiver of wrong) assert.throws(() => asyncWrap[name].call(receiver, {}), badType, `${name} of ${String(receiver)}`);
  }
  assert.throws(() => TCP.prototype.reset.call(new Pipe(PipeConstants.SOCKET)), badType);
  // Only an object is a resource; the handle keeps its own when it is refused.
  const id = live.getAsyncId();
  for (const resource of [undefined, null, 1, 'x', Symbol('s'), 10n, true]) assert.throws(() => live.asyncReset(resource), badType, `asyncReset(${String(resource)})`);
  assert.throws(() => live.asyncReset(), badType);
  assert.strictEqual(live.getAsyncId(), id);
  for (const resource of [{}, [], () => {}, live, new Proxy({}, {}), Object.create(null), new WriteWrap()]) {
    const before = live.getAsyncId();
    assert.strictEqual(live.asyncReset(resource), undefined);
    assert(live.getAsyncId() > before);
  }
  // close() takes anything; only a function is kept.
  for (const given of [undefined, null, 0, 'x', {}, [], Symbol('s'), 10n, new Proxy(() => {}, {})]) {
    const h = new TCP(constants.SOCKET);
    assert.strictEqual(h.close(given), undefined);
    assert.strictEqual(typeof h[handle_onclose], typeof given === 'function' ? 'function' : 'undefined');
    await gone(h);
  }
  // Every method, and every getter, in every state: open, closing, in the close callback, gone, and never made.
  const everything = (h) => {
    const answers = [];
    for (let proto = Object.getPrototypeOf(h); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
      for (const key of Reflect.ownKeys(proto)) {
        if (key === 'constructor' || key === 'close' || key === 'reset') continue;
        const descriptor = Object.getOwnPropertyDescriptor(proto, key);
        if (descriptor.get) { answers.push(descriptor.get.call(h)); continue; }
        if (typeof descriptor.value !== 'function') continue;
        for (const args of [[], [{}], [new WriteWrap(), Buffer.alloc(1)], [1, 2, 3]]) {
          try { answers.push(descriptor.value.apply(h, args)); } catch (e) { assert(e instanceof TypeError || e instanceof RangeError || e instanceof Error, String(key)); }
        }
      }
    }
    return answers.length;
  };
  for (const make of makers) {
    const h = make();
    everything(h);
    const inside = later();
    h.close(function() { inside.resolve(everything(this)); });
    everything(h);
    assert(await inside.promise > 10);
    everything(h);
    await gone(h);
    everything(h);
    assert.strictEqual(h.hasRef(), undefined);
    assert.strictEqual(h.getProviderType(), 0);
  }
  const never = unmade();
  assert(never.getAsyncId() > 0);
  assert.strictEqual(never.hasRef(), false);
  assert.strictEqual(never.readStart(), EINVAL);
  assert.strictEqual(never.close(() => assert.fail('a handle that was never made does not close')), undefined);
  assert.strictEqual(never.ref(), undefined);
  assert.strictEqual(never.unref(), undefined);
  assert(!process._getActiveHandles().includes(never));
  everything(never);
  const neverId = never.getAsyncId();
  assert.strictEqual(never.asyncReset({}), undefined);
  assert(never.getAsyncId() > neverId);
  // reset() of a handle that is closing, gone, and of one with no connection.
  const idle = new TCP(constants.SOCKET);
  assert.strictEqual(typeof idle.reset(() => {}), 'number');
  assert.strictEqual(idle.reset(() => assert.fail('reset twice')), 0);
  await gone(idle);
  assert.strictEqual(idle.reset(), -9);
  await closed(live);
}

async function hooks() {
  // Hooks that use the resource they are told of, close it, and reset it, at each of their four calls.
  const mine = new Map();
  let depth = 0;
  let mode = 'use';
  let seen = 0;
  const act = (id, resource) => {
    if (depth > 0 || !resource || typeof resource.getAsyncId !== 'function' || typeof resource.close !== 'function') return;
    depth++;
    seen++;
    try {
      resource.getAsyncId();
      resource.getProviderType();
      resource.hasRef();
      resource.ref();
      resource.readStart();
      resource.readStop();
      resource.fd;
      resource.bytesRead;
      resource.writeQueueSize;
      process._getActiveHandles();
      if (mode === 'reset') resource.asyncReset({});
      if (mode === 'close') resource.close();
      if (mode === 'gc') global.gc();
    } finally {
      depth--;
    }
  };
  const hook = async_hooks.createHook({
    init(id, type, trigger, resource) {
      if (!/^(TCP|PIPE|TTY)/.test(type)) return;
      mine.set(id, resource);
      if (this.at === 'init') act(id, resource);
    },
    before(id) { if (hook.at === 'before' && mine.has(id)) act(id, mine.get(id)); },
    after(id) { if (hook.at === 'after' && mine.has(id)) act(id, mine.get(id)); },
    destroy(id) { if (hook.at === 'destroy' && mine.has(id)) act(id, mine.get(id)); mine.delete(id); },
  });
  hook.enable();
  for (const at of ['init', 'before', 'after', 'destroy']) {
    for (const how of ['use', 'reset', 'close', 'gc']) {
      hook.at = at;
      mode = how;
      say(`hooks: ${how} at ${at}`);
      for (const make of makers) {
        const h = make();
        // A handle that an init hook met before it was made is made all the same.
        assert(h.getAsyncId() > 0 || how === 'close');
        if (h.getAsyncId() !== -1) { h.close(() => {}); await gone(h); }
      }
      const tty = unmade();
      assert.strictEqual(tty.readStart(), EINVAL);
      // A connection, a read and the closes, with the hooks at work.
      const server = new TCP(constants.SERVER);
      server.bind('127.0.0.1', 0);
      server.listen(8);
      const name = {};
      server.getsockname(name);
      let peer = null;
      server.onconnection = (status, handle) => { peer = handle || null; if (peer) { peer.onread = () => {}; peer.readStart(); } };
      const client = new TCP(constants.SOCKET);
      const req = new TCPConnectWrap();
      let connected = false;
      req.oncomplete = () => { connected = true; };
      const error = client.connect(req, '127.0.0.1', name.port);
      if (error === 0) {
        const start = Date.now();
        while (!(connected && peer) && Date.now() - start < 300 && server.getAsyncId() !== -1 && client.getAsyncId() !== -1) await tick();
        if (connected && client.getAsyncId() !== -1 && client.hasRef() !== undefined) {
          const write = new WriteWrap();
          write.oncomplete = () => {};
          client.writeLatin1String(write, 'x');
        }
      }
      for (let i = 0; i < 4; i++) await tick();
      for (const h of [client, peer, server]) if (h && h.getAsyncId() !== -1) h.close();
      for (const h of [client, peer, server]) if (h) await gone(h);
      for (let i = 0; i < 3; i++) await tick();
    }
  }
  hook.disable();
  assert(seen > 100, `the hooks acted ${seen} times`);
  // A handle has its id when the hooks are told of it, and a reset from the init hook is the handle's: the resource
  // that the hook was told of ends.
  for (const make of [...makers, unmade]) {
    const inits = [];
    const destroyed = [];
    const heard = [];
    let once = true;
    const nested = async_hooks.createHook({
      init(id, type, trigger, resource) {
        if (!/^(TCP|PIPE|TTY)/.test(type)) return;
        inits.push(id);
        if (!once) return;
        once = false;
        heard.push(resource.getAsyncId() === id, resource.getProviderType() > 0);
        resource.asyncReset({});
        heard.push(resource.getAsyncId() === inits[1]);
      },
      destroy(id) { destroyed.push(id); },
    }).enable();
    const h = make();
    nested.disable();
    assert.strictEqual(inits.length, 2);
    assert.deepStrictEqual(heard, [true, true, true]);
    assert.strictEqual(h.getAsyncId(), inits[1]);
    const before = h.getAsyncId();
    h.asyncReset(h);
    assert(h.getAsyncId() > before);
    nested.enable();
    for (let i = 0; i < 3; i++) await tick();
    assert(destroyed.includes(inits[0]) && destroyed.includes(inits[1]), 'the two that ended');
    assert(!destroyed.includes(h.getAsyncId()));
    nested.disable();
    if (h.hasRef()) await closed(h);
  }
}

async function callbacks() {
  // A close, a reset and an asyncReset from inside each of a handle's callbacks.
  for (const what of ['close', 'reset', 'asyncReset', 'closeAll']) {
    for (const where of ['onconnection', 'onread', 'write', 'connect', 'onclose']) {
      say(`callbacks: ${what} in ${where}`);
      const server = new TCP(constants.SERVER);
      server.bind('127.0.0.1', 0);
      server.listen(8);
      const name = {};
      server.getsockname(name);
      const client = new TCP(constants.SOCKET);
      const all = [server, client];
      const act = (h) => {
        if (what === 'close') h.close(() => {});
        if (what === 'reset' && typeof h.reset === 'function') h.reset(() => {});
        if (what === 'asyncReset') { const id = h.getAsyncId(); h.asyncReset({}); assert(h.getAsyncId() > id); }
        if (what === 'closeAll') for (const each of all) each.close(() => {});
      };
      let acted = 0;
      server.onconnection = function(status, peer) {
        if (!peer) return;
        all.push(peer);
        peer.onread = function() { if (where === 'onread') { acted++; act(this); } };
        peer.readStart();
        if (where === 'onconnection') { acted++; act(this); act(peer); }
      };
      const req = new TCPConnectWrap();
      req.oncomplete = function(status, handle) {
        if (where === 'connect') { acted++; act(handle); }
        if (status !== 0 || handle.getAsyncId() === -1 || !handle.hasRef()) return;
        // More than libuv takes at once, so that the write has a callback.
        const write = new WriteWrap();
        write.oncomplete = function(s, h) { if (where === 'write') { acted++; act(h); } };
        handle.writeBuffer(write, Buffer.alloc(where === 'write' ? 16 << 20 : 5, 'h'));
      };
      assert.strictEqual(client.connect(req, '127.0.0.1', name.port), 0);
      if (where !== 'onclose') await until(() => acted > 0, `${what} in ${where}`);
      for (let i = 0; i < 6; i++) await tick();
      if (where === 'onclose') {
        const done = later();
        client.close(function() { acted++; act(this); done.resolve(); });
        await done.promise;
      }
      assert(acted > 0, `${what} in ${where} did not run`);
      for (const h of all) if (h.getAsyncId() !== -1) h.close();
      for (const h of all) await gone(h);
    }
  }

  // An object that takes no new property keeps no close callback, and closes all the same.
  for (const seal of [Object.preventExtensions, Object.seal, Object.freeze]) {
    const h = new TCP(constants.SOCKET);
    seal(h);
    assert.strictEqual(h.close(() => assert.fail('a callback that could not be kept')), undefined);
    assert.strictEqual(h[handle_onclose], undefined);
    await gone(h);
  }
  // The callback is the object's: what is there when libuv is done is what runs.
  {
    const h = new TCP(constants.SOCKET);
    const done = later();
    h.close(() => assert.fail('replaced'));
    h[handle_onclose] = function() { done.resolve(this === h); };
    assert.strictEqual(await done.promise, true);
    const h2 = new TCP(constants.SOCKET);
    h2.close(() => assert.fail('removed'));
    h2[handle_onclose] = 5;
    await gone(h2);
    const h3 = new TCP(constants.SOCKET);
    h3.close(() => assert.fail('deleted'));
    delete h3[handle_onclose];
    await gone(h3);
    // One that is there without any close() is not called before a close, and is after.
    const h4 = new TCP(constants.SOCKET);
    let called = 0;
    h4[handle_onclose] = () => { called++; };
    await tick();
    assert.strictEqual(called, 0);
    h4.close();
    await gone(h4);
    assert.strictEqual(called, 1);
  }
  // Properties under the symbols that throw.
  {
    const h = new TCP(constants.SOCKET);
    Object.defineProperty(h, handle_onclose, { get() { throw new Error('from the getter'); }, set() { throw new Error('from the setter'); }, configurable: true });
    assert.throws(() => h.close(() => {}), /from the setter/);
    await gone(h);
    const h2 = new TCP(constants.SOCKET);
    Object.defineProperty(h2, handle_onclose, { get() { throw new Error('from the getter'); }, configurable: true });
    h2.close();
    await gone(h2);
    const h3 = new TCP(constants.SOCKET);
    Object.defineProperty(h3, owner_symbol, { get() { throw new Error('from the owner'); }, configurable: true });
    try { process._getActiveHandles(); } catch (e) { assert.match(e.message, /from the owner/); }
    try { process.getActiveResourcesInfo(); } catch (e) { assert.match(e.message, /from the owner/); }
    await closed(h3);
    const h4 = new TCP(constants.SOCKET);
    const id = h4.getAsyncId();
    Object.defineProperty(h4, resource_symbol, { set() { throw new Error('from the resource'); }, configurable: true });
    assert.throws(() => h4.asyncReset({}), /from the resource/);
    assert.throws(() => h4.asyncReset(h4), /from the resource/);
    assert.strictEqual(h4.getAsyncId(), id);
    delete h4[resource_symbol];
    assert.strictEqual(h4.asyncReset(h4), undefined);
    assert.strictEqual(h4[resource_symbol], h4);
    const other = {};
    assert.strictEqual(h4.asyncReset(other), undefined);
    assert.strictEqual(h4[resource_symbol], other);
    await closed(h4);
    const h5 = new TCP(constants.SOCKET);
    Object.freeze(h5);
    const id5 = h5.getAsyncId();
    assert.strictEqual(h5.asyncReset({}), undefined);
    assert(h5.getAsyncId() > id5);
    assert.strictEqual(h5[resource_symbol], undefined);
    h5.close();
    await gone(h5);
  }
  // A close callback that throws, many times over; each handle is gone, and the process hears each.
  let heard = 0;
  const hear = (e) => { if (e && e.message === 'from a close callback') heard++; };
  process.on('uncaughtException', hear);
  for (let i = 0; i < 20; i++) {
    const h = makers[i % makers.length]();
    h.close(() => { throw new Error('from a close callback'); });
    await gone(h);
  }
  await tick();
  process.removeListener('uncaughtException', hear);
  assert.strictEqual(heard, 20);
  // A close callback that makes handles, closes them, and runs the collector.
  {
    const done = later();
    const h = new TCP(constants.SOCKET);
    h.close(function() {
      const more = makers.map((make) => make());
      global.gc();
      for (const each of more) each.close();
      this.close();
      global.gc();
      done.resolve(more);
    });
    for (const each of await done.promise) await gone(each);
  }
}

async function dropped() {
  // Handles dropped while they are open stay among the active ones, which is where they are found again to close.
  const before = process._getActiveHandles().length;
  for (let i = 0; i < 50; i++) makers[i % makers.length]();
  global.gc();
  await tick();
  global.gc();
  const found = process._getActiveHandles().filter((h) => h instanceof TCP || h instanceof Pipe);
  assert(found.length >= 50, `found ${found.length}`);
  for (const h of found) h.close();
  for (const h of found) await gone(h);
  assert(process._getActiveHandles().length <= before);
  // Dropped while closing, with and without a callback; dropped once gone; and never made.
  for (let i = 0; i < 200; i++) {
    let h = makers[i % makers.length]();
    if (i % 3 === 0) h.close(() => {}); else h.close();
    if (i % 4 === 0) await gone(h);
    h = null;
    let t = unmade();
    if (i % 5 === 0) t.asyncReset({});
    t = null;
    if (i % 10 === 0) { global.gc(); await tick(); }
  }
  global.gc();
  await tick();
  global.gc();
  await tick();
  // Connections dropped in every order while they read and write.
  for (let i = 0; i < 30; i++) {
    let { server, client, peer } = await pair();
    peer.onread = () => {};
    peer.readStart();
    await send(client, 'dropped');
    if (i % 2 === 0) client.shutdown(new ShutdownWrap());
    if (i % 3 === 0) { peer.close(); peer = null; global.gc(); }
    client.close();
    client = null;
    global.gc();
    if (peer) peer.close();
    peer = null;
    await closed(server);
    server = null;
    global.gc();
    await tick();
  }
}

async function workers() {
  // A worker with handles in every state, which ends by itself, exits, exits from a close callback, or is terminated.
  for (const how of ['end', 'exit', 'terminate', 'exitInClose', 'terminate', 'end', 'exit', 'terminate']) {
    say(`workers: ${how}`);
    const worker = new Worker(__filename, { workerData: { how } });
    const done = new Promise((resolve, reject) => { worker.on('exit', resolve); worker.on('error', reject); });
    if (how === 'terminate') {
      await new Promise((resolve) => worker.once('message', resolve));
      await worker.terminate();
    }
    await done;
  }
}

async function inWorker() {
  const how = workerData.how;
  const kept = [];
  for (let i = 0; i < 6; i++) {
    const { server, client, peer } = await pair();
    peer.onread = () => {};
    peer.readStart();
    client.onread = () => {};
    client.readStart();
    await send(client, 'w');
    kept.push(server, client, peer);
  }
  for (const make of makers) kept.push(make(), make());
  kept.push(unmade(), unmade());
  // A pipe that listens, and a connection to it that is under way.
  const file = socketPath();
  const listening = new Pipe(PipeConstants.SERVER);
  assert.strictEqual(listening.bind(file), 0);
  assert.strictEqual(listening.listen(8), 0);
  listening.onconnection = (status, handle) => { if (handle) kept.push(handle); };
  const connecting = new Pipe(PipeConstants.SOCKET);
  const req = new PipeConnectWrap();
  req.oncomplete = () => {};
  connecting.connect(req, file);
  kept.push(listening, connecting, req);
  // Some are closing as the worker goes, with callbacks that have not run.
  for (let i = 0; i < 6; i++) { const h = makers[i % makers.length](); h.close(() => {}); kept.push(h); }
  for (const h of kept) if (how !== 'terminate' && typeof h.asyncReset === 'function' && h.getAsyncId() > 0 && kept.indexOf(h) % 3 === 0) h.asyncReset({});
  if (how === 'end') {
    // Nothing keeps the loop: the worker ends with every handle open.
    for (const h of kept) if (typeof h.unref === 'function') h.unref();
    return;
  }
  if (how === 'exit') process.exit(0);
  if (how === 'exitInClose') {
    const h = new TCP(constants.SOCKET);
    h.close(() => process.exit(0));
    return;
  }
  parentPort.postMessage('ready');
}

async function memory() {
  // Many rounds of handles made, reset and closed, of connections, and of handles never made; the memory and the
  // descriptors stay as they were.
  const round = async (count) => {
    for (let i = 0; i < count; i++) {
      const made = makers.map((make) => make());
      made[i % made.length].asyncReset({});
      made[(i + 1) % made.length][owner_symbol] = { owner: i };
      let left = made.length;
      const all = later();
      const one = () => { if (--left === 0) all.resolve(); };
      for (const h of made) {
        // A socket with no connection is not reset: libuv's error, and no callback.
        if (h instanceof TCP && i % 2 === 0) { if (h.reset(one) !== 0) one(); } else h.close(one);
      }
      await all.promise;
      for (const h of made) await gone(h);
      unmade();
      if (i % 4 === 0) {
        const { end, client, peer } = await pair();
        peer.onread = () => {};
        peer.readStart();
        await send(client, 'memory');
        await end();
      }
      if (i % 200 === 199) { global.gc(); await tick(); }
    }
    global.gc();
    await tick();
    global.gc();
    await tick();
  };
  // The first rounds grow the process by what the collector and the allocator keep for the next. What is kept every
  // round grows every batch of rounds, so a batch that grew is measured again, and one that did not is enough.
  await round(3000);
  const descriptorsBefore = descriptors();
  let grown = Infinity;
  for (let batch = 0; batch < 4 && grown >= 800; batch++) {
    const before = process.memoryUsage().rss;
    await round(3000);
    grown = Math.min(grown, (process.memoryUsage().rss - before) / 3000);
  }
  assert(grown < 800, `LEAK ${grown.toFixed(1)} bytes kept per round`);
  assert(descriptors() <= descriptorsBefore, `descriptors left open: ${descriptors()} after ${descriptorsBefore}`);
}

async function main() {
  // A loop that runs out of work before the end is a failure too.
  let finished = false;
  process.on('exit', () => {
    if (finished) return;
    console.log('handle life misuse: FAILED, ended early');
    process.exitCode = 1;
  });
  // What callbacks throw arrives here: only what this test throws is let by.
  const expected = ['from a close callback', 'from the getter'];
  const unexpected = [];
  process.on('uncaughtException', (e) => { if (!expected.includes(e && e.message)) unexpected.push(e); });
  const only = process.env.HANDLE_MISUSE_PARTS ? process.env.HANDLE_MISUSE_PARTS.split(',') : null;
  for (const part of [calls, hooks, callbacks, dropped, workers, memory]) {
    if (only && !only.includes(part.name)) continue;
    if (process.env.HANDLE_MISUSE_SAY) console.log(`part: ${part.name}`);
    await part();
  }
  // What is left as the process ends: handles open, closing, and never made.
  const last = await pair();
  last.peer.onread = () => {};
  last.peer.readStart();
  makers.map((make) => make());
  makers[0]().close(() => {});
  unmade();
  await tick();
  assert.deepStrictEqual(unexpected, []);
  finished = true;
  console.log('handle life misuse: ok');
  process.exit(0);
}

if (isMainThread) {
  main().catch((e) => {
    console.log('handle life misuse: FAILED');
    console.log(e);
    process.exitCode = 1;
    process.exit(1);
  });
} else {
  inWorker().catch((e) => { throw e; });
}
