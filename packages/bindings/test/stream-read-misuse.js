'use strict';
// A stream's reading misused: the calls where Node stops the process (arguments of the wrong kinds), which throw
// here; methods on the wrong objects and on handles that are closed; reads with no onread; an onread that throws,
// closes, stops, starts, replaces itself or turns to a buffer of the user's; a user's buffer that is dropped,
// detached, resized, empty or shared, and answers of onread that are no buffers; a pendingHandle that cannot be set;
// handles dropped and closed while they read; workers torn down while they read; and memory and descriptors over
// many rounds.
// Run with --expose-internals --expose-gc. Prints "stream reading misuse: ok".
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const { internalBinding } = require('internal/test/binding');
const { WriteWrap, ShutdownWrap, streamBaseState, kReadBytesOrError, kArrayBufferOffset, kLastWriteWasAsync } = internalBinding('stream_wrap');
const { TCP, TCPConnectWrap, constants } = internalBinding('tcp_wrap');
const { Pipe, constants: PipeConstants } = internalBinding('pipe_wrap');
const { Process } = internalBinding('process_wrap');

const ENOBUFS = -105;
const EOF = -4095;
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
const descriptors = () => fs.readdirSync('/proc/self/fd').length;
const nread = () => streamBaseState[kReadBytesOrError];
const say = (what) => { if (process.env.STREAM_MISUSE_SAY) console.log(`  ${what}`); };

// The child at the other end of a pipe made for IPC: it sends a TCP server with each message it is asked for.
if (process.env.STREAM_READ_MISUSE_CHILD) {
  const channel = new Pipe(PipeConstants.IPC);
  channel.open(3);
  const tcp = new TCP(constants.SERVER);
  tcp.bind('127.0.0.1', 0);
  const send = () => {
    const req = new WriteWrap();
    req.oncomplete = () => {};
    channel.writeUtf8String(req, 'handle', tcp);
  };
  channel.onread = (buffer) => {
    if (!buffer) { channel.close(); tcp.close(); return; }
    send();
  };
  channel.readStart();
  send();
  return;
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
  return { server, client, peer, end: () => Promise.all([client, peer, server].map(closed)) };
}

// Writes to the handle; done when libuv has taken it all.
function send(handle, data) {
  const req = new WriteWrap();
  const done = later();
  req.oncomplete = () => done.resolve();
  const error = typeof data === 'string' ? handle.writeLatin1String(req, data) : handle.writeBuffer(req, data);
  assert.strictEqual(error, 0);
  return streamBaseState[kLastWriteWasAsync] ? done.promise : Promise.resolve();
}

async function calls() {
  const { client, peer, end } = await pair();
  const proto = Object.getPrototypeOf(TCP.prototype);
  for (const name of ['readStart', 'readStop', 'useUserBuffer']) {
    for (const receiver of [undefined, null, 1, 'x', {}, [], () => {}, Object.create(TCP.prototype), new Proxy(peer, {}), new WriteWrap()]) {
      assert.throws(() => proto[name].call(receiver, Buffer.alloc(1)), badType, `${name} of ${String(receiver)}`);
    }
  }
  for (const name of ['bytesRead', 'onread']) {
    const { get, set } = Object.getOwnPropertyDescriptor(proto, name);
    for (const receiver of [undefined, null, 1, {}, Object.create(TCP.prototype), new WriteWrap()]) {
      assert.throws(() => get.call(receiver), badType, `${name} of ${String(receiver)}`);
      if (set) assert.throws(() => set.call(receiver, () => {}), badType);
    }
  }
  // Only a view takes reads.
  for (const value of [undefined, null, 1, 'x', {}, [], () => {}, new ArrayBuffer(8), new SharedArrayBuffer(8), Symbol('s'), 10n]) {
    assert.throws(() => peer.useUserBuffer(value), badType, `useUserBuffer(${String(value)})`);
  }
  assert.throws(() => peer.useUserBuffer(), badType);
  // Only a function is an onread.
  const first = () => {};
  peer.onread = first;
  for (const value of [undefined, null, 1, 'x', {}, [], Symbol('s')]) {
    assert.throws(() => { peer.onread = value; }, badType);
    assert.strictEqual(peer.onread, first);
  }
  // Arguments are not looked at.
  assert.strictEqual(peer.readStart({}, 1, 'x'), 0);
  assert.strictEqual(peer.readStart(), -114);
  assert.strictEqual(peer.readStop(Symbol('s')), 0);
  assert.strictEqual(peer.readStop(), 0);
  assert.throws(() => { peer.bytesRead = 5; }, badType);
  assert.strictEqual(peer.bytesRead, 0);

  // Reads that come before there is an onread are counted and dropped.
  const quiet = await pair();
  assert.strictEqual(quiet.peer.onread, undefined);
  assert.strictEqual(quiet.peer.readStart(), 0);
  await send(quiet.client, 'dropped');
  await until(() => quiet.peer.bytesRead === 7, 'the dropped read');
  let heard = '';
  quiet.peer.onread = (buffer) => { if (buffer) heard += Buffer.from(buffer).toString(); };
  await send(quiet.client, 'heard');
  await until(() => heard === 'heard', 'the read that is heard');
  // And so is the end.
  const silent = await pair();
  silent.peer.readStart();
  silent.client.shutdown(new ShutdownWrap());
  await tick();
  await tick();
  await silent.end();
  await quiet.end();

  // A closed handle, once its close callback is over.
  await end();
  await tick();
  for (const handle of [client, peer]) {
    assert.strictEqual(handle.readStart(), undefined);
    assert.strictEqual(handle.readStop(), undefined);
    assert.strictEqual(handle.useUserBuffer(Buffer.alloc(4)), undefined);
    assert.strictEqual(handle.bytesRead, 0);
    handle.onread = () => {};
    assert.strictEqual(typeof handle.onread, 'function');
  }
  // One that is closing.
  const closing = await pair();
  const done = closed(closing.peer);
  assert.strictEqual(closing.peer.readStart(), -22);
  assert.strictEqual(closing.peer.readStop(), 0);
  assert.strictEqual(closing.peer.useUserBuffer(Buffer.alloc(4)), 0);
  await done;
  await closed(closing.client);
  await closed(closing.server);
}

async function hostile() {
  // An onread that throws each time, and what it leaves.
  {
    say('An onread that throws each time, and what it leaves.');
    const { client, peer, end } = await pair();
    let calls = 0;
    peer.onread = () => { calls++; throw new Error('from onread'); };
    peer.readStart();
    for (let i = 0; i < 20; i++) {
      await send(client, 'x');
      await until(() => calls === i + 1, 'an onread that throws');
    }
    assert.strictEqual(peer.bytesRead, 20);
    await end();
  }
  // An onread that answers with what is no buffer, with nothing asked of it.
  {
    say('An onread that answers with what is no buffer, with nothing ');
    const { client, peer, end } = await pair();
    const answers = [5, 'x', {}, null, [], new ArrayBuffer(8), Buffer.alloc(8), () => {}, Symbol('s'), Promise.reject(new Error('from onread')).catch(() => {}) && 1];
    let at = 0;
    let got = 0;
    peer.onread = (buffer) => { got += buffer.byteLength; return answers[at++ % answers.length]; };
    peer.readStart();
    for (let i = 0; i < answers.length * 2; i++) {
      await send(client, 'ab');
      await until(() => got === (i + 1) * 2, 'a read');
    }
    await end();
  }
  // An onread that stops, starts, closes, replaces itself and turns to a buffer of the user's.
  {
    say('An onread that stops, starts, closes, replaces itself and tu');
    const { server, client, peer } = await pair();
    const seen = [];
    const user = Buffer.alloc(8, '.');
    const second = function() { seen.push(`second ${nread()}`); assert.strictEqual(this.useUserBuffer(user), 0); this.onread = third; };
    const third = function(buffer) { seen.push(`third ${nread()} ${buffer === undefined} ${user.toString('latin1', 0, Math.max(0, nread()))}`); };
    peer.onread = function(buffer) {
      seen.push(`first ${nread()}`);
      assert.strictEqual(this.readStop(), 0);
      assert.strictEqual(this.readStop(), 0);
      assert.strictEqual(this.readStart(), 0);
      assert.strictEqual(this.readStart(), -114);
      this.onread = second;
      new Uint8Array(buffer).fill(0);
    };
    peer.readStart();
    await send(client, 'one');
    await until(() => seen.length === 1, 'the first onread');
    await send(client, 'two');
    await until(() => seen.length === 2, 'the second onread');
    await send(client, 'three');
    await until(() => seen.length === 3, 'the third onread');
    assert.deepStrictEqual(seen, ['first 3', 'second 3', 'third 5 true three']);
    const gone = later();
    peer.onread = function() {
      this.close(() => gone.resolve());
      assert.strictEqual(this.readStart(), -22);
      assert.strictEqual(this.useUserBuffer(Buffer.alloc(2)), 0);
      global.gc();
    };
    await send(client, 'last');
    await gone.promise;
    await closed(client);
    await closed(server);
  }
  // A buffer of the user's that nothing else holds, with the collector run between reads.
  {
    say("A buffer of the user's that nothing else holds, with the col");
    const { client, peer, end } = await pair();
    const counts = [];
    peer.onread = () => { counts.push(nread()); };
    assert.strictEqual(peer.useUserBuffer(Buffer.alloc(64)), 0);
    assert.strictEqual(peer.useUserBuffer(new Uint8Array(new ArrayBuffer(4096), 100, 50)), 0);
    peer.readStart();
    for (let i = 0; i < 10; i++) {
      global.gc();
      await send(client, 'held');
      await until(() => counts.length === i + 1, 'a read into a buffer that only the handle holds');
      // The next buffer is dropped by its maker as well.
      if (i % 2 === 0) peer.onread = () => { counts.push(nread()); return new Uint8Array(32); };
    }
    assert.deepStrictEqual(counts, new Array(10).fill(4));
    await end();
  }
  // A handle that has closed holds its buffer no more, though its object is still there.
  {
    say('A closed handle holds its buffer no more.');
    const { client, peer, end } = await pair();
    let buffer = new Uint8Array(1 << 16);
    const weak = new WeakRef(buffer.buffer);
    peer.onread = () => {};
    peer.useUserBuffer(buffer);
    buffer = null;
    peer.readStart();
    await send(client, 'kept');
    await until(() => peer.bytesRead === 4, 'a read into the buffer that the handle holds');
    await tick();
    global.gc();
    assert(weak.deref() !== undefined, 'the buffer of a handle that reads was collected');
    await end();
    for (let i = 0; i < 20 && weak.deref() !== undefined; i++) { await tick(); global.gc(); }
    assert.strictEqual(weak.deref(), undefined, 'the buffer of a closed handle is still held');
    assert.strictEqual(typeof peer.onread, 'function');
  }
  // Answers that are no buffers leave the buffer as it is; a view of any kind takes its place.
  {
    say('Answers that are no buffers leave the buffer as it is; a vie');
    const { client, peer, end } = await pair();
    const first = Buffer.alloc(8, '.');
    const answers = [5, 'x', {}, null, [], new ArrayBuffer(8), () => {}, Symbol('s'), undefined];
    let at = 0;
    let count = 0;
    peer.onread = () => { count++; return answers[at++]; };
    peer.useUserBuffer(first);
    peer.readStart();
    for (let i = 0; i < answers.length; i++) {
      await send(client, String(i));
      await until(() => count === i + 1, 'a read into the first buffer');
      assert.strictEqual(first.toString('latin1', 0, 1), String(i));
    }
    const words = new Uint32Array(2);
    peer.onread = () => { count++; return words; };
    await send(client, 'q');
    await until(() => count === answers.length + 1, 'the read before the words');
    await send(client, 'ABCDEFGH');
    await until(() => peer.bytesRead === answers.length + 9, 'the read into the words');
    assert.strictEqual(Buffer.from(words.buffer).toString('latin1'), 'ABCDEFGH');
    await end();
  }
  // A buffer that is detached: the read is told that there is no room, and nothing is written anywhere.
  {
    say('A buffer that is detached: the read is told that there is no');
    const { client, peer, end } = await pair();
    const seen = [];
    let buffer = new Uint8Array(new ArrayBuffer(16));
    let moved = null;
    peer.onread = function() {
      seen.push(nread());
      if (nread() === ENOBUFS) {
        assert.strictEqual(this.readStop(), 0);
        return Buffer.alloc(4);
      }
    };
    peer.useUserBuffer(buffer);
    peer.readStart();
    await send(client, 'abcd');
    await until(() => seen.length === 1, 'a read before the buffer is detached');
    moved = buffer.buffer.transfer();
    assert.strictEqual(buffer.byteLength, 0);
    await send(client, 'efgh');
    await until(() => seen.length === 2, 'a read after the buffer is detached');
    assert.deepStrictEqual(seen, [4, ENOBUFS]);
    assert.strictEqual(Buffer.from(moved).toString('latin1', 0, 4), 'abcd');
    assert(new Uint8Array(moved).subarray(4).every((byte) => byte === 0));
    // Detached inside onread, and the answer of onread a detached one too.
    const fresh = Buffer.alloc(8, '.');
    assert.strictEqual(peer.useUserBuffer(fresh), 0);
    const gone = new Uint8Array(new ArrayBuffer(8));
    gone.buffer.transfer();
    let step = 0;
    peer.onread = function() {
      seen.push(nread());
      step++;
      if (step === 1) return gone;
      if (nread() === ENOBUFS) {
        assert.strictEqual(this.useUserBuffer(fresh), 0);
        fresh.fill('.');
      }
    };
    seen.length = 0;
    assert.strictEqual(peer.readStart(), 0);
    await until(() => seen.length === 1, 'the read before a detached answer');
    await send(client, 'ijkl');
    await until(() => fresh.toString('latin1', 0, 4) === 'ijkl', 'a read after the buffer is given again');
    assert.deepStrictEqual(seen, [4, ENOBUFS, 4]);
    await end();
  }
  // A buffer that shrinks, grows and empties under the reads.
  {
    say('A buffer that shrinks, grows and empties under the reads.');
    const { client, peer, end } = await pair();
    const memory = new ArrayBuffer(16, { maxByteLength: 64 });
    const view = new Uint8Array(memory);
    const seen = [];
    peer.onread = function() {
      seen.push(nread());
      if (nread() === ENOBUFS) memory.resize(32);
    };
    peer.useUserBuffer(view);
    peer.readStart();
    await send(client, 'abcd');
    await until(() => seen.length === 1, 'a read into the buffer that can be resized');
    memory.resize(2);
    await send(client, 'efghi');
    await until(() => peer.bytesRead === 9, 'reads into the buffer that shrank');
    assert.deepStrictEqual(seen.filter((n) => n > 0), [4, 2, 2, 1]);
    memory.resize(0);
    seen.length = 0;
    await send(client, 'jklmnopqrstuvwxyz');
    await until(() => peer.bytesRead === 26, 'reads into the buffer that grew');
    assert.strictEqual(seen[0], ENOBUFS);
    assert.strictEqual(Buffer.from(memory).toString('latin1', 0, 17), 'jklmnopqrstuvwxyz');
    await end();
  }
  // Shared memory, and a buffer with no room from the start.
  {
    say('Shared memory, and a buffer with no room from the start.');
    const { client, peer, end } = await pair();
    const shared = new Uint8Array(new SharedArrayBuffer(8));
    let count = 0;
    peer.onread = () => { count++; };
    assert.strictEqual(peer.useUserBuffer(shared), 0);
    peer.readStart();
    await send(client, 'shared');
    await until(() => count === 1, 'a read into shared memory');
    assert.strictEqual(Buffer.from(shared).toString('latin1', 0, 6), 'shared');
    const seen = [];
    peer.onread = function() { seen.push(nread()); this.readStop(); };
    assert.strictEqual(peer.useUserBuffer(new Uint8Array(0)), 0);
    await send(client, 'none');
    await until(() => seen.length === 1, 'a read with no room');
    assert.deepStrictEqual(seen, [ENOBUFS]);
    await end();
  }
  // The state array is the script's to write: what onread leaves in it is not believed.
  {
    say("The state array is the script's to write: what onread leaves");
    const { client, peer, end } = await pair();
    let total = 0;
    peer.onread = (buffer) => {
      total += buffer.byteLength;
      streamBaseState[kReadBytesOrError] = 1 << 30;
      streamBaseState[kArrayBufferOffset] = 1 << 30;
    };
    peer.readStart();
    await send(client, Buffer.alloc(1 << 20));
    await until(() => total === 1 << 20, 'reads with the state overwritten');
    assert.strictEqual(peer.bytesRead, 1 << 20);
    await end();
  }
}

async function ipc() {
  // A pendingHandle that cannot be set: the handle that came is not kept, and the read is still told.
  const channel = new Pipe(PipeConstants.IPC);
  const child = new Process();
  const exited = later();
  child.onexit = () => exited.resolve();
  const envPairs = Object.entries(process.env).map(([key, value]) => `${key}=${value}`);
  envPairs.push('STREAM_READ_MISUSE_CHILD=1');
  assert.strictEqual(child.spawn({
    file: process.execPath,
    args: [process.execPath, '--no-warnings', '--expose-internals', __filename],
    envPairs,
    stdio: [{ type: 'ignore' }, { type: 'ignore' }, { type: 'fd', fd: 2 }, { type: 'pipe', handle: channel }],
  }), 0);
  const before = descriptors();
  const seen = [];
  const ask = (handle) => {
    const req = new WriteWrap();
    req.oncomplete = () => {};
    assert.strictEqual(handle.writeUtf8String(req, 'k'), 0);
  };
  const kept = [];
  const steps = [
    () => Object.defineProperty(channel, 'pendingHandle', { configurable: true, set() { throw new Error('from the setter'); }, get() { return undefined; } }),
    () => { delete channel.pendingHandle; Object.defineProperty(channel, 'pendingHandle', { configurable: true, writable: false, value: 1 }); },
    () => { delete channel.pendingHandle; Object.defineProperty(channel, 'pendingHandle', { configurable: true, get() { return 'got'; } }); },
    () => {},
  ];
  channel.onread = function(buffer) {
    if (!buffer) return;
    const pending = this.pendingHandle;
    seen.push(pending && typeof pending === 'object' ? pending.constructor.name : typeof pending);
    if (pending && typeof pending === 'object') kept.push(pending);
    const step = steps.shift();
    if (step) { step(); ask(this); }
  };
  channel.readStart();
  await until(() => seen.length === 5, 'the handles of the child');
  // The first is kept. The others could not be: they are open handles that only the list of handles knows.
  assert.deepStrictEqual(seen, ['TCP', 'undefined', 'number', 'string', 'string']);
  await closed(channel);
  await exited.promise;
  for (const handle of process._getActiveHandles()) {
    if (handle instanceof TCP && !kept.includes(handle)) kept.push(handle);
  }
  assert.strictEqual(kept.length, 5);
  await Promise.all(kept.map(closed));
  await closed(child);
  for (let i = 0; i < 5; i++) { global.gc(); await tick(); }
  assert(descriptors() <= before, `descriptors left open: ${descriptors()} after ${before}`);
}

async function dropped() {
  // Handles that read, dropped with their buffers and closed in every order, with the collector run.
  for (let i = 0; i < 40; i++) {
    let { server, client, peer } = await pair();
    peer.onread = i % 3 === 0 ? () => {} : function() { if (i % 3 === 1) this.close(); };
    if (i % 2 === 0) peer.useUserBuffer(new Uint8Array(1 + (i % 7)));
    peer.readStart();
    client.onread = () => {};
    client.readStart();
    await send(client, Buffer.alloc(1000, 'd'));
    if (i % 4 === 0) client.shutdown(new ShutdownWrap());
    if (i % 5 === 0) { peer.close(); peer.readStart(); peer.readStop(); }
    peer = null;
    global.gc();
    await tick();
    client.close();
    client = null;
    global.gc();
    await closed(server);
    server = null;
    global.gc();
    await tick();
  }
}

async function workers() {
  // A worker torn down while its streams read, by its own exit and by terminate().
  for (const how of ['exit', 'terminate', 'exit', 'terminate', 'terminate']) {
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
  const kept = [];
  let flowing = 0;
  for (let i = 0; i < 4; i++) {
    const { client, peer, server } = await pair();
    // Each end answers what it reads, so reads keep coming until the worker goes.
    const answer = (handle) => function(buffer) {
      flowing++;
      if (nread() <= 0) return;
      const req = new WriteWrap();
      req.oncomplete = () => {};
      handle.writeBuffer(req, Buffer.alloc(i % 2 === 0 ? 100 : 70000, 'w'));
    };
    client.onread = answer(client);
    peer.onread = answer(peer);
    if (i % 2 === 1) peer.useUserBuffer(Buffer.alloc(4096));
    client.readStart();
    peer.readStart();
    const req = new WriteWrap();
    req.oncomplete = () => {};
    client.writeBuffer(req, Buffer.alloc(100, 'w'));
    kept.push(client, peer, server, req);
  }
  await until(() => flowing > 50, 'the reads of a worker');
  parentPort.postMessage('ready');
  if (workerData.how === 'exit') process.exit(0);
}

async function memory() {
  // Many rounds of reads of every kind; the memory and the descriptors stay as they were.
  const big = Buffer.alloc(256 << 10, 'm');
  const round = async (count) => {
    for (let i = 0; i < count; i++) {
      const { server, client, peer } = await pair();
      let total = 0;
      let ended = false;
      const user = i % 2 === 1;
      peer.onread = function(buffer) {
        const n = nread();
        if (n > 0) total += n;
        if (n === EOF) ended = true;
        if (user && i % 6 === 1) return new Uint8Array(8192);
        if (i % 50 === 7 && n > 0) throw new Error('from onread');
      };
      if (user) peer.useUserBuffer(new Uint8Array(i % 4 === 1 ? 65536 : 1000));
      peer.readStart();
      await send(client, i % 10 === 0 ? big : big.subarray(0, 3000));
      const want = i % 10 === 0 ? big.length : 3000;
      await until(() => total === want, 'the reads of a round');
      if (i % 3 === 0) {
        client.shutdown(new ShutdownWrap());
        await until(() => ended, 'the end of a round');
      }
      if (i % 7 === 0) peer.readStop();
      client.close();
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
  const before = process.memoryUsage().rss;
  await round(3000);
  const grown = (process.memoryUsage().rss - before) / 3000;
  assert(grown < 800, `LEAK ${grown.toFixed(1)} bytes kept per round`);
  assert(descriptors() <= descriptorsBefore, `descriptors left open: ${descriptors()} after ${descriptorsBefore}`);
}

async function main() {
  // What callbacks throw arrives here: only what this test throws is let by.
  const expected = ['from onread', 'from the setter'];
  const unexpected = [];
  process.on('uncaughtException', (e) => { if (!expected.includes(e && e.message)) unexpected.push(e); });
  const only = process.env.STREAM_MISUSE_PARTS ? process.env.STREAM_MISUSE_PARTS.split(',') : null;
  for (const part of [calls, hostile, ipc, dropped, workers, memory]) {
    if (only && !only.includes(part.name)) continue;
    if (process.env.STREAM_MISUSE_SAY) console.log(`part: ${part.name}`);
    await part();
  }
  // What is left as the process ends: streams that read, one into a buffer of the user's.
  const last = await pair();
  last.peer.onread = () => {};
  last.peer.useUserBuffer(Buffer.alloc(16));
  last.peer.readStart();
  last.client.onread = () => {};
  last.client.readStart();
  await send(last.client, 'left');
  await tick();
  assert.deepStrictEqual(unexpected, []);
  console.log('stream reading misuse: ok');
  process.exit(0);
}

if (isMainThread) {
  main().catch((e) => {
    console.log('stream reading misuse: FAILED');
    console.log(e);
    process.exit(1);
  });
} else {
  inWorker().catch((e) => { throw e; });
}
