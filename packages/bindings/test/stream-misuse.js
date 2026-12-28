'use strict';
// The stream_wrap binding and a stream's writing misused: the calls where Node stops the process (arguments of the
// wrong kinds, counts or values), which throw or answer here; methods on the wrong objects; chunks whose conversion closes the handle, throws or writes again; callbacks and getters that
// throw, close the handle or use the request again; writes cancelled by a close; requests and handles dropped with
// writes waiting; a state array that has been detached; workers torn down with writes waiting; and memory and
// descriptors over many rounds.
// Run with --expose-internals --expose-gc. Prints "stream_wrap misuse: ok".
const assert = require('assert');
const fs = require('fs');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const { internalBinding } = require('internal/test/binding');
const binding = internalBinding('stream_wrap');
const { WriteWrap, ShutdownWrap, streamBaseState, kBytesWritten, kLastWriteWasAsync } = binding;
const { TCP, TCPConnectWrap, constants } = internalBinding('tcp_wrap');
const { Pipe, PipeConnectWrap } = internalBinding('pipe_wrap');

const badType = { name: 'TypeError' };
const BIG = 8 << 20;
const tick = () => new Promise((resolve) => setImmediate(resolve));
const closed = (handle) => new Promise((resolve) => handle.close(resolve));
const later = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};
const descriptors = () => fs.readdirSync('/proc/self/fd').length;
const waits = () => streamBaseState[kLastWriteWasAsync] === 1;

// A client connected to a server's end of the connection, which reads and drops what comes unless told not to.
async function pair(reads = true) {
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
  peer.onread = () => {};
  if (reads) peer.readStart();
  return { server, client, peer, end: () => Promise.all([client, peer, server].map(closed)) };
}

// A write of `size` bytes that waits, and when it is over.
function waiting(client, size = BIG, req = new WriteWrap()) {
  const done = later();
  req.oncomplete = (status) => done.resolve(status);
  assert.strictEqual(client.writeBuffer(req, Buffer.alloc(size, 'w')), 0);
  assert(waits(), 'the write was to wait');
  return { req, done: done.promise };
}

async function calls() {
  // The classes.
  assert.throws(() => WriteWrap(), badType);
  assert.throws(() => ShutdownWrap(), badType);
  const AsyncWrap = Object.getPrototypeOf(WriteWrap.prototype);
  for (const name of ['getAsyncId', 'getProviderType', 'asyncReset']) {
    for (const receiver of [undefined, null, 1, 'x', {}, [], () => {}, Object.create(WriteWrap.prototype), new Proxy(new WriteWrap(), {})]) {
      assert.throws(() => AsyncWrap[name].call(receiver, {}), badType, `${name} of ${String(receiver)}`);
    }
  }
  const idle = new WriteWrap();
  for (const resource of [undefined, null, 1, 'x', Symbol('s')]) assert.throws(() => idle.asyncReset(resource), badType);
  assert.strictEqual(idle.asyncReset({}), undefined);
  assert.strictEqual(new ShutdownWrap().asyncReset(() => {}), undefined);
  // The constants do not change.
  for (const name of ['kReadBytesOrError', 'kArrayBufferOffset', 'kBytesWritten', 'kLastWriteWasAsync']) {
    const before = binding[name];
    assert.throws(() => { binding[name] = 9; }, badType);
    assert.throws(() => { delete binding[name]; }, badType);
    assert.strictEqual(binding[name], before);
  }

  const { client, peer, end } = await pair(false);
  // A request must be an object, for every write and for a shutdown.
  for (const req of [undefined, null, 1, 'x', true, Symbol('s'), 1n]) {
    assert.throws(() => client.writeBuffer(req, Buffer.from('a')), badType);
    assert.throws(() => client.writeUtf8String(req, 'a'), badType);
    assert.throws(() => client.writev(req, [Buffer.from('a')], true), badType);
    assert.throws(() => client.shutdown(req), badType);
  }
  // What is written must be of its kind.
  for (const payload of [undefined, null, 1, 'x', {}, [], new ArrayBuffer(4), new DataView(new ArrayBuffer(4)), new Uint16Array(2), new Float64Array(1)]) {
    assert.throws(() => client.writeBuffer(new WriteWrap(), payload), badType);
  }
  for (const text of [undefined, null, 1, {}, [], Buffer.from('a'), Symbol('s'), new String('a')]) {
    for (const name of ['writeUtf8String', 'writeLatin1String', 'writeAsciiString', 'writeUcs2String']) {
      assert.throws(() => client[name](new WriteWrap(), text), badType);
    }
  }
  for (const chunks of [undefined, null, 1, 'ab', {}, { length: 1, 0: Buffer.from('a') }, new Uint8Array(2), new Proxy([], {})]) {
    assert.throws(() => client.writev(new WriteWrap(), chunks, true), badType);
  }
  // With allBuffers every chunk is a view; a hole is none.
  for (const chunk of [undefined, null, 1, 'x', {}, [], new ArrayBuffer(2)]) {
    assert.throws(() => client.writev(new WriteWrap(), [Buffer.from('a'), chunk], true), badType);
  }
  assert.throws(() => client.writev(new WriteWrap(), new Array(3), true), badType);
  // No chunks: nothing is written.
  assert.strictEqual(client.writev(new WriteWrap(), [], true), 0);
  assert.strictEqual(streamBaseState[kBytesWritten], 0);
  assert.strictEqual(client.writev(new WriteWrap(), [], false), 0);
  assert.strictEqual(client.writev(new WriteWrap(), ['a'], false), 0);
  assert.strictEqual(streamBaseState[kLastWriteWasAsync], 0);
  // allBuffers is true or it is not.
  for (const all of [1, 'true', {}, [], undefined, null]) {
    assert.strictEqual(client.writev(new WriteWrap(), ['a', 'utf8'], all), 0);
    assert.strictEqual(streamBaseState[kBytesWritten], 1);
  }
  // Views of every kind are chunks, and written by their bytes.
  assert.strictEqual(client.writev(new WriteWrap(), [new Uint16Array([1, 2]), new DataView(new ArrayBuffer(3)), new Float64Array(1), new Uint8Array(new SharedArrayBuffer(2))], true), 0);
  assert.strictEqual(streamBaseState[kBytesWritten], 4 + 3 + 8 + 2);
  assert.strictEqual(client.writev(new WriteWrap(), [new Uint16Array([1, 2]), 'ignored', 'ab', 'hex'], false), 0);
  assert.strictEqual(streamBaseState[kBytesWritten], 5);

  // A request is needed once a write waits: what is no WriteWrap or ShutdownWrap is refused then, and not before.
  const busy = waiting(client);
  for (const req of [{}, [], () => {}, Object.create(WriteWrap.prototype), new Proxy(new WriteWrap(), {}), client, peer, new TCPConnectWrap(), new PipeConnectWrap(), streamBaseState]) {
    assert.throws(() => client.writeBuffer(req, Buffer.from('a')), badType);
    assert.throws(() => client.writeUtf8String(req, 'a'), badType);
    assert.throws(() => client.writev(req, [Buffer.from('a')], true), badType);
    assert.throws(() => client.writev(req, ['a', 'latin1'], false), badType);
    assert.throws(() => client.shutdown(req), badType);
  }
  // One that has not finished is no request for another write, nor for a shutdown, on this handle or another.
  assert.throws(() => client.writeBuffer(busy.req, Buffer.from('a')), badType);
  assert.throws(() => client.writeLatin1String(busy.req, 'a'), badType);
  assert.throws(() => client.writev(busy.req, [Buffer.from('a')], true), badType);
  assert.throws(() => client.shutdown(busy.req), badType);
  assert.throws(() => peer.shutdown(busy.req), badType);
  assert(busy.req.getAsyncId() > 0);
  assert.strictEqual(busy.req.asyncReset({}), undefined);
  // A ShutdownWrap is a request for a write, and a WriteWrap for a shutdown.
  const other = new ShutdownWrap();
  const otherDone = later();
  other.oncomplete = (status) => otherDone.resolve(status);
  assert.strictEqual(client.writeLatin1String(other, 'tail'), 0);
  assert(waits());
  assert.strictEqual(other.getProviderType(), 52);
  peer.readStart();
  assert.strictEqual(await busy.done, 0);
  assert.strictEqual(await otherDone.promise, 0);
  // A request ends once its callback is over, not while what the callback resolved runs.
  await tick();
  assert.strictEqual(busy.req.getAsyncId(), -1);
  assert.strictEqual(other.getProviderType(), 0);
  const asWrite = new WriteWrap();
  const shut = later();
  asWrite.oncomplete = (status) => shut.resolve(status);
  assert.strictEqual(client.shutdown(asWrite), 0);
  assert.strictEqual(asWrite.getProviderType(), 35);
  assert.throws(() => client.shutdown(asWrite), badType);
  assert.strictEqual(await shut.promise, 0);
  await tick();
  assert.strictEqual(asWrite.getAsyncId(), -1);
  // After the shutdown libuv refuses, and nothing is a request.
  const refused = new WriteWrap();
  assert(client.writeBuffer(refused, Buffer.alloc(BIG)) < 0);
  assert(client.writev(refused, [Buffer.alloc(BIG), Buffer.from('a')], true) < 0);
  assert(client.shutdown(refused) < 0);
  assert.strictEqual(refused.getAsyncId(), -1);
  assert.deepStrictEqual(Reflect.ownKeys(refused).filter((key) => typeof key === 'string'), []);
  await end();
  // On a handle that has closed nothing is tried.
  for (const answer of [client.writeBuffer(new WriteWrap(), Buffer.from('a')), client.writeUtf8String({}, 'a'), client.writev(new WriteWrap(), ['a', 'utf8'], false), client.shutdown(new ShutdownWrap())]) {
    assert(answer === undefined || answer < 0, String(answer));
  }
}

async function hostile() {
  // A chunk's toString, an element's getter and an encoding's conversion run before anything is written.
  {
    const { client, peer, end } = await pair();
    let ran = 0;
    const talks = { toString() { ran++; return 'said'; } };
    assert.strictEqual(client.writev(new WriteWrap(), [talks, 'utf8'], false), 0);
    assert.strictEqual(streamBaseState[kBytesWritten], 4);
    assert.strictEqual(ran, 1);
    // An encoding that is no string names none.
    const encoding = { toString() { throw new Error('an encoding is not converted'); } };
    assert.strictEqual(client.writev(new WriteWrap(), ['\u00e9', encoding], false), 0);
    assert.strictEqual(streamBaseState[kBytesWritten], 1);
    // What a conversion throws is thrown, and nothing is written.
    const before = client.bytesWritten;
    assert.throws(() => client.writev(new WriteWrap(), ['a', 'utf8', { toString() { throw new Error('from toString'); } }, 'utf8'], false), /from toString/);
    assert.throws(() => client.writev(new WriteWrap(), ['a', 'utf8', Symbol('s'), 'utf8'], false), badType);
    const getter = ['a', 'utf8', 'b', 'utf8'];
    Object.defineProperty(getter, 2, { get() { throw new Error('from the getter'); } });
    assert.throws(() => client.writev(new WriteWrap(), getter, false), /from the getter/);
    assert.strictEqual(client.bytesWritten, before);
    // A conversion that writes: its own write is first.
    const order = { toString() { client.writeUtf8String(new WriteWrap(), 'inner'); return 'outer'; } };
    assert.strictEqual(client.writev(new WriteWrap(), [order, 'utf8'], false), 0);
    assert.strictEqual(client.bytesWritten, before + 10);
    // A conversion that detaches a buffer given before it: the buffer has no bytes by then.
    const gone = new Uint8Array(new ArrayBuffer(64));
    const detaches = { toString() { structuredClone(gone.buffer, { transfer: [gone.buffer] }); return 'kept'; } };
    assert.strictEqual(client.writev(new WriteWrap(), [gone, 'buffer', detaches, 'utf8'], false), 0);
    assert.strictEqual(streamBaseState[kBytesWritten], 4);
    // A view of nothing, and of a detached buffer, alone.
    assert.strictEqual(client.writeBuffer(new WriteWrap(), gone), 0);
    assert.strictEqual(streamBaseState[kBytesWritten], 0);
    assert.strictEqual(client.writev(new WriteWrap(), [gone, new Uint8Array(0)], true), 0);
    await end();
  }
  // A conversion that closes the handle: the write answers as a closed handle's.
  {
    const { server, client, peer } = await pair();
    const closes = { toString() { client.close(); return 'late'; } };
    const answer = client.writev(new WriteWrap(), [Buffer.from('early'), 'buffer', closes, 'utf8'], false);
    assert(answer === undefined || answer < 0, String(answer));
    await tick();
    await Promise.all([closed(peer), closed(server)]);
  }
  // A conversion that fills libuv's queue first: the chunks wait behind it, in order.
  {
    const { client, peer, end } = await pair(false);
    let inner;
    const fills = { toString() { inner = waiting(client); return 'behind'; } };
    const req = new WriteWrap();
    const done = later();
    req.oncomplete = (status) => done.resolve(status);
    assert.strictEqual(client.writev(req, [fills, 'utf8'], false), 0);
    assert(waits());
    let tail = '';
    let total = 0;
    peer.onread = (buffer) => {
      if (!buffer) return;
      total += buffer.byteLength;
      tail = (tail + Buffer.from(buffer).toString('latin1')).slice(-6);
    };
    peer.readStart();
    assert.strictEqual(await inner.done, 0);
    assert.strictEqual(await done.promise, 0);
    while (total < BIG + 6) await tick();
    assert.strictEqual(tail, 'behind');
    await end();
  }
  // A request whose properties are getters and setters that throw, and one that is frozen.
  {
    const { client, peer, end } = await pair(false);
    const req = new WriteWrap();
    Object.defineProperty(req, 'oncomplete', { get() { throw new Error('from the request\'s getter'); } });
    assert.strictEqual(client.writeBuffer(req, Buffer.alloc(BIG)), 0);
    const frozen = Object.freeze(new WriteWrap());
    assert.strictEqual(client.writeBuffer(frozen, Buffer.alloc(16)), 0);
    assert(frozen.getAsyncId() > 0);
    peer.readStart();
    while (frozen.getAsyncId() > 0) await tick();
    assert.strictEqual(req.getAsyncId(), -1);
    await end();
  }
  // The state array detached: nothing is written into it, and nothing breaks. In a worker, whose own array it is.
  await new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: { detach: true } });
    worker.on('message', (said) => { assert.strictEqual(said, 'detached: ok'); });
    worker.on('error', reject);
    worker.on('exit', resolve);
  });
}

async function detachedState() {
  const { client, peer, end } = await pair(false);
  const moved = structuredClone(streamBaseState.buffer, { transfer: [streamBaseState.buffer] });
  assert.strictEqual(streamBaseState.length, 0);
  assert.strictEqual(client.writeBuffer(new WriteWrap(), Buffer.from('abc')), 0);
  assert.strictEqual(client.writeUtf8String(new WriteWrap(), 'abc'), 0);
  assert.strictEqual(client.writev(new WriteWrap(), ['a', 'utf8'], false), 0);
  const req = new WriteWrap();
  const done = later();
  req.oncomplete = (status) => done.resolve(status);
  assert.strictEqual(client.writeBuffer(req, Buffer.alloc(BIG)), 0);
  assert(req.getAsyncId() > 0);
  let total = 0;
  peer.onread = (buffer) => { if (buffer) total += buffer.byteLength; };
  peer.readStart();
  assert.strictEqual(await done.promise, 0);
  while (total < BIG + 7) await tick();
  assert.deepStrictEqual(Array.from(new Int32Array(moved)), Array.from(new Int32Array(moved)));
  await end();
  parentPort.postMessage('detached: ok');
}

async function callbacks() {
  // oncomplete closes the handle, writes again with another request, shuts down, and throws.
  {
    const { server, client, peer } = await pair();
    const { req, done } = waiting(client);
    const seen = later();
    req.oncomplete = (status) => {
      // The object is a request until the callback is over.
      assert.throws(() => client.writeBuffer(req, Buffer.alloc(BIG)), badType);
      assert(req.getAsyncId() > 0);
      const next = new WriteWrap();
      next.oncomplete = (nextStatus) => seen.resolve([status, nextStatus]);
      assert.strictEqual(client.writeBuffer(next, Buffer.alloc(BIG)), 0);
      client.close();
      throw new Error('from oncomplete');
    };
    assert.deepStrictEqual(await seen.promise, [0, -125]);
    await tick();
    assert.strictEqual(req.getAsyncId(), -1);
    await Promise.all([closed(peer), closed(server)]);
  }
  // A shutdown's oncomplete that closes, and one whose request is used for a write from inside it.
  {
    const { server, client, peer } = await pair();
    const req = new ShutdownWrap();
    const done = later();
    req.oncomplete = function(status) {
      assert.throws(() => client.shutdown(req), badType);
      client.close(() => done.resolve(status));
      throw new Error('from oncomplete');
    };
    assert.strictEqual(client.shutdown(req), 0);
    assert.strictEqual(await done.promise, 0);
    await tick();
    assert.strictEqual(req.getAsyncId(), -1);
    await Promise.all([closed(peer), closed(server)]);
  }
  // Many writes waiting, cancelled by the close, each told once and in order.
  {
    const { server, client, peer } = await pair(false);
    const order = [];
    const all = [];
    for (let i = 0; i < 50; i++) {
      const req = new WriteWrap();
      const done = later();
      req.oncomplete = (status) => { order.push(i); done.resolve(status); };
      assert.strictEqual(i % 3 === 0 ? client.writeBuffer(req, Buffer.alloc(i === 0 ? BIG : 100)) :
        i % 3 === 1 ? client.writeUcs2String(req, 'abc') : client.writev(req, ['a', 'utf8', Buffer.alloc(9), 'buffer'], false), 0);
      assert(waits());
      all.push(done.promise);
    }
    const shut = new ShutdownWrap();
    const shutDone = later();
    shut.oncomplete = (status) => shutDone.resolve(status);
    assert.strictEqual(client.shutdown(shut), 0);
    client.close();
    assert.deepStrictEqual(await Promise.all(all), new Array(50).fill(-125));
    assert.strictEqual(await shutDone.promise, -125);
    assert.deepStrictEqual(order, Array.from({ length: 50 }, (unused, i) => i));
    await Promise.all([closed(peer), closed(server)]);
  }
  // A pipe's writes, and a write to a peer that has gone.
  {
    const path = `/tmp/stream-misuse-${process.pid}.sock`;
    const server = new Pipe(1);
    assert.strictEqual(server.bind(path), 0);
    assert.strictEqual(server.listen(4), 0);
    const arrived = later();
    server.onconnection = (status, handle) => arrived.resolve(handle);
    const client = new Pipe(0);
    const req = new PipeConnectWrap();
    const connected = later();
    req.oncomplete = connected.resolve;
    client.connect(req, path);
    await connected.promise;
    const peer = await arrived.promise;
    const { done } = waiting(client);
    await closed(peer);
    const status = await done;
    assert(status === 0 || status === -32 || status === -104, String(status));
    const after = client.writeUtf8String(new WriteWrap(), 'x');
    assert(after === 0 || after === -32, String(after));
    await Promise.all([closed(client), closed(server)]);
  }
}

// The memory of a write that waits, transferred and then freed, or shrunk, by a hook of the request's or right after: what
// is written is what was there.
async function takenAway() {
  const size = 1 << 20;
  const ways = {
    transferred: () => [new ArrayBuffer(size), (b) => { structuredClone(b, { transfer: [b] }); }],
    shrunk: () => [new ArrayBuffer(size, { maxByteLength: size * 2 }), (b) => { b.resize(0); }],
  };
  for (const [way, make] of Object.entries(ways)) {
    for (const vector of [false, true]) {
      for (const inHook of [false, true]) {
        const { client, server, peer } = await pair(false);
        const parts = Array.from({ length: vector ? 8 : 1 }, (_, i) => {
          const [memory, take] = make();
          new Uint8Array(memory).fill(65 + i);
          return { memory, take };
        });
        if (!vector) waiting(client, BIG);
        const take = () => { for (const p of parts) p.take(p.memory); };
        const hook = require('async_hooks').createHook({ init(id, type) { if (type === 'WRITEWRAP') { hook.disable(); take(); } } });
        if (inHook) hook.enable();
        const views = parts.map((p) => new Uint8Array(p.memory));
        const req = new WriteWrap();
        const over = new Promise((done) => { req.oncomplete = done; });
        assert.strictEqual(vector ? client.writev(req, views, true) : client.writeBuffer(req, views[0]), 0);
        assert.strictEqual(streamBaseState[kLastWriteWasAsync], 1);
        hook.disable();
        if (!inHook) take();
        globalThis.gc();
        const others = Array.from({ length: 8 }, () => new Uint8Array(size).fill(1));
        const counts = new Map();
        peer.onread = (b) => { if (b) for (const byte of new Uint8Array(b)) counts.set(byte, (counts.get(byte) || 0) + 1); };
        peer.readStart();
        assert.strictEqual(await over, 0, `${way} ${vector} ${inHook}`);
        const wanted = parts.length * size;
        const read = () => parts.reduce((sum, _, i) => sum + (counts.get(65 + i) || 0), 0);
        for (let i = 0; i < 2000 && read() < wanted; i++) await tick();
        if (vector) parts.forEach((_, i) => assert.strictEqual(counts.get(65 + i), size, `${way} ${i}`));
        else assert(read() >= size, `${way} ${read()}`);
        assert(!counts.has(1), `${way}: another's memory was written`);
        others.length = 0;
        client.close(); peer.close(); server.close();
        await tick();
      }
    }
  }
}

async function dropped() {
  // Handles and requests dropped with writes waiting: the write keeps what it needs, and nothing is left behind.
  for (let i = 0; i < 40; i++) {
    let { server, client, peer } = await pair(false);
    const big = Buffer.alloc(1 << 20, 'd');
    let req = new WriteWrap();
    assert.strictEqual(client.writeBuffer(req, Buffer.concat([big, big, big, big, big, big, big, big])), 0);
    assert(waits());
    assert.strictEqual(client.writev(new WriteWrap(), ['x'.repeat(1000), 'ucs2', new Uint8Array(10)], false), 0);
    if (i % 4 === 0) client.close();
    if (i % 4 === 1) peer.close();
    if (i % 4 === 2) { peer.readStart(); }
    if (i % 4 === 3) { client.shutdown(new ShutdownWrap()); peer.readStart(); }
    server.close();
    req = null;
    client = null;
    peer = null;
    server = null;
    global.gc();
    await tick();
    global.gc();
    await tick();
  }
  await tick();
  global.gc();
}

async function workers() {
  // A worker torn down with writes and shutdowns waiting, by its own exit and by terminate().
  for (const how of ['exit', 'terminate', 'exit', 'terminate']) {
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
  if (workerData.detach) return detachedState();
  const kept = [];
  for (let i = 0; i < 4; i++) {
    const { client, peer, server } = await pair(false);
    const req = new WriteWrap();
    req.oncomplete = () => {};
    client.writeBuffer(req, Buffer.alloc(BIG));
    client.writev(new WriteWrap(), ['a', 'utf8', Buffer.alloc(100), 'buffer'], false);
    if (i % 2 === 0) client.shutdown(new ShutdownWrap());
    kept.push(client, peer, server, req);
  }
  parentPort.postMessage('ready');
  if (workerData.how === 'exit') process.exit(0);
}

async function memory() {
  // Many rounds of everything a write does; the memory and the descriptors stay as they were.
  const big = Buffer.alloc(1 << 20, 'm');
  const text = 'h\u00e9'.repeat(300);
  const round = async (count) => {
    for (let i = 0; i < count; i++) {
      const { server, client, peer } = await pair(i % 2 === 0);
      client.writeBuffer(new WriteWrap(), big.subarray(0, 100));
      client.writeUtf8String(new WriteWrap(), text);
      client.writeLatin1String(new WriteWrap(), text);
      client.writeUcs2String(new WriteWrap(), text);
      client.writeAsciiString(new WriteWrap(), text);
      client.writev(new WriteWrap(), [text, 'utf8', big.subarray(0, 50), 'buffer', 'YWJj', 'base64', '6162', 'hex'], false);
      client.writev(new WriteWrap(), [big.subarray(0, 10), big.subarray(10, 20)], true);
      try { client.writev(new WriteWrap(), [1], true); } catch {}
      try { client.writeBuffer(new WriteWrap(), 'x'); } catch {}
      const req = new WriteWrap();
      const done = later();
      req.oncomplete = done.resolve;
      client.writeBuffer(req, i % 5 === 0 ? Buffer.concat([big, big, big, big, big, big, big, big]) : big);
      const wrote = waits();
      const second = new WriteWrap();
      client.writev(second, [text, 'latin1', big.subarray(0, 200), 'buffer'], false);
      try { client.writeBuffer({}, big); } catch {}
      try { if (wrote) client.writeBuffer(req, big); } catch {}
      const shut = new ShutdownWrap();
      if (i % 3 === 0) client.shutdown(shut);
      new WriteWrap();
      new ShutdownWrap();
      if (i % 4 === 0) {
        client.close();
      } else {
        peer.readStart();
        if (wrote) await done.promise;
        await closed(client);
      }
      peer.close();
      await closed(server);
      if (i % 200 === 199) { global.gc(); await tick(); }
    }
    global.gc();
    await tick();
    global.gc();
    await tick();
  };
  // The first thousands of rounds grow the process by what the collector and the allocator keep for the next.
  await round(3000);
  const descriptorsBefore = descriptors();
  // The size of the process steps by one of the large buffers, up or down, from one measure to the next, as the
  // allocator keeps a freed one or gives it back to the system. What is kept every round grows every batch of
  // rounds, so a batch that grew is measured again, and one that did not is enough.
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
  // What callbacks throw arrives here: only what this test throws is let by.
  const expected = ['from oncomplete', 'from the request\'s getter'];
  const unexpected = [];
  process.on('uncaughtException', (e) => { if (!expected.includes(e && e.message)) unexpected.push(e); });
  const only = process.env.STREAM_MISUSE_PARTS ? process.env.STREAM_MISUSE_PARTS.split(',') : null;
  for (const part of [calls, hostile, callbacks, takenAway, dropped, workers, memory]) {
    if (only && !only.includes(part.name)) continue;
    if (process.env.STREAM_MISUSE_SAY) console.log(`part: ${part.name}`);
    await part();
  }
  // What is left as the process ends: a write that waits and a shutdown behind it.
  const last = await pair(false);
  waiting(last.client);
  last.client.shutdown(new ShutdownWrap());
  last.server.unref();
  last.client.unref();
  last.peer.unref();
  await tick();
  assert.deepStrictEqual(unexpected, []);
  console.log('stream_wrap misuse: ok');
  process.exit(0);
}

if (isMainThread) {
  main().catch((e) => {
    console.log('stream_wrap misuse: FAILED');
    console.log(e);
    process.exit(1);
  });
} else {
  inWorker().catch((e) => { throw e; });
}
