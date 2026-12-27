'use strict';
// The tty_wrap binding misused: the calls where Node stops the process (arguments of the wrong kinds, counts or
// values), which throw or answer here; a TTY whose descriptor is no terminal, which has no handle; values whose
// valueOf or setters throw, close the handle or make another; callbacks that throw, close the
// handle or reset its async resource; handles dropped open, reading or with writes waiting; an HTTP parser consuming
// a TTY; workers torn down with TTYs open; and memory and descriptors over many rounds.
// It runs itself again in a pseudo-terminal, which `script` makes, and types into it.
// Run with --expose-internals --expose-gc. Prints "tty_wrap misuse: ok".
const assert = require('assert');
const fs = require('fs');
const { spawn } = require('child_process');
const { Worker, isMainThread } = require('worker_threads');

if (isMainThread && process.argv[2] !== 'inside') {
  const command = [process.execPath, ...process.execArgv, __filename, 'inside'].map((x) => `'${x}'`).join(' ');
  const child = spawn('script', ['-qec', command, '/dev/null'], { stdio: ['pipe', 'pipe', 'inherit'] });
  let text = '';
  let typed = 0;
  child.stdout.setEncoding('latin1');
  child.stdout.on('data', (chunk) => {
    text += chunk;
    while (text.includes(`ready to read ${typed}\r\n`)) child.stdin.write(`line ${typed++}\n`);
  });
  const limit = setTimeout(() => { text += "\nthe test took too long"; child.kill("SIGKILL"); }, Number(process.env.TTY_MISUSE_LIMIT || 240) * 1000);
  child.on('close', (code, signal) => {
    clearTimeout(limit);
    const lines = text.replace(/\r/g, '').trimEnd().split('\n');
    if (code !== 0 || lines.at(-1) !== 'inside: ok') {
      console.log(lines.filter((line) => !/^x*$/.test(line)).slice(-40).join('\n'));
      console.log('tty_wrap misuse: FAILED', code, signal);
      process.exitCode = 1;
      return;
    }
    console.log('tty_wrap misuse: ok');
  });
  return;
}

const { internalBinding } = require('internal/test/binding');
const { TTY, isTTY } = internalBinding('tty_wrap');
const { UDP } = internalBinding('udp_wrap');
const { HTTPParser } = internalBinding('http_parser');
const { WriteWrap, ShutdownWrap, streamBaseState, kReadBytesOrError } = internalBinding('stream_wrap');

const LibuvStreamWrap = Object.getPrototypeOf(TTY.prototype).constructor;
const HandleWrap = Object.getPrototypeOf(LibuvStreamWrap.prototype).constructor;
const AsyncWrap = Object.getPrototypeOf(HandleWrap.prototype).constructor;
const badType = { name: 'TypeError' };
const badRange = { name: 'RangeError' };
const say = (text) => fs.writeSync(1, `${text}\n`);
const tick = () => new Promise((resolve) => setImmediate(resolve));
const closed = (handle) => new Promise((resolve) => handle.close(resolve));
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
const file = fs.openSync(__filename, 'r');
const descriptors = () => fs.readdirSync('/proc/self/fd').length;
const methods = ['setBlocking', 'readStart', 'readStop', 'shutdown', 'useUserBuffer', 'writev', 'writeBuffer', 'writeAsciiString', 'writeUtf8String',
  'writeUcs2String', 'writeLatin1String'];
const getters = ['writeQueueSize', 'fd', '_externalStream', 'bytesRead', 'bytesWritten', 'onread'];
const request = () => { const req = new WriteWrap(); req.oncomplete = () => {}; return req; };
let reads = 0;
// What is typed next, as `handle` reads it: the outside types a line when it sees the mark.
function typed(handle, onread) {
  return new Promise((resolve) => {
    handle.onread = function(buffer) { resolve(streamBaseState[kReadBytesOrError]); return onread && onread.call(this, buffer); };
    assert([0, -114].includes(handle.readStart()));
    say(`ready to read ${reads++}`);
  });
}

function calls() {
  // Where Node stops the process.
  assert.throws(() => TTY(1, {}), badType);
  for (const fd of [-1, -(2 ** 31), -1.5, '-3', 2 ** 32 - 1]) {
    assert.throws(() => isTTY(fd), badRange, `isTTY(${fd})`);
    assert.throws(() => new TTY(fd, {}), badRange, `new TTY(${fd})`);
  }
  const handle = new TTY(1, {});
  for (const size of [undefined, null, {}, 'ab', 5, new Uint8Array(2), { length: 2 }]) assert.throws(() => handle.getWindowSize(size), badType);
  assert.throws(() => handle.getWindowSize(), badType);
  assert.throws(() => handle.setBlocking(), badType);
  for (const resource of [undefined, null, 5, 'x', Symbol('s')]) assert.throws(() => handle.asyncReset(resource), badType);
  for (const req of [undefined, null, 5, 'x', true, Symbol('s')]) {
    assert.throws(() => handle.shutdown(req), badType);
    assert.throws(() => handle.writeBuffer(req, Buffer.from('x')), badType);
    assert.throws(() => handle.writev(req, [Buffer.from('x')], true), badType);
    for (const m of methods.slice(7)) assert.throws(() => handle[m](req, 'x'), badType, m);
  }
  for (const chunks of [undefined, null, 5, 'ab', {}, { length: 1, 0: Buffer.from('x') }, new Uint8Array(2)]) {
    assert.throws(() => handle.writev(request(), chunks, true), badType);
  }
  for (const text of [undefined, null, 5, {}, Buffer.from('x'), Symbol('s'), new String('x')]) {
    for (const m of methods.slice(7)) assert.throws(() => handle[m](request(), text), badType, m);
  }
  for (const buffer of [undefined, null, 'x', 5, {}, new ArrayBuffer(4), new Uint16Array(4), new DataView(new ArrayBuffer(4))]) {
    // A view of any kind takes reads, as in Node; only a Uint8Array is written.
    if (!ArrayBuffer.isView(buffer)) assert.throws(() => handle.useUserBuffer(buffer), badType);
    assert.throws(() => handle.writeBuffer(request(), buffer), badType);
  }
  const before = function before() {};
  handle.onread = before;
  for (const callback of [undefined, null, 5, 'x', {}, Symbol('s')]) assert.throws(() => { handle.onread = callback; }, badType);
  assert.strictEqual(handle.onread, before);

  // A write of no chunks: nothing is written.
  for (const args of [[[], true], [[], false], [[]], [['only a string'], false]]) assert.strictEqual(handle.writev(request(), ...args), 0);
  // Chunks that are no strings or buffers, and encodings that are none: an error or an answer.
  for (const chunks of [[5, 'utf8'], ['a', 'nope'], ['a', 5], [Symbol('s'), 'utf8'], [{}, {}], [null, null], ['a', 'utf8', 'b']]) {
    try { assert.strictEqual(typeof handle.writev(request(), chunks, false), 'number'); } catch (e) { assert(e instanceof Error); }
  }
  for (const chunks of [[5], [null], ['x'], [{}], [new ArrayBuffer(2)], [Buffer.from(''), undefined]]) {
    try { assert.strictEqual(typeof handle.writev(request(), chunks, true), 'number'); } catch (e) { assert(e instanceof Error); }
  }
  // Requests of other kinds: plain, frozen, and one that throws when it is written to.
  assert.strictEqual(handle.writeUtf8String({}, ''), 0);
  assert.strictEqual(handle.writeUtf8String(Object.freeze({}), ''), 0);
  const hostile = new Proxy({}, { set() { throw new Error('boom'); }, defineProperty() { throw new Error('boom'); }, get() { throw new Error('boom'); } });
  for (const run of [() => handle.writeUtf8String(hostile, 'x'), () => handle.writeBuffer(hostile, Buffer.from('x')), () => handle.shutdown(hostile),
    () => handle.writev(hostile, [Buffer.from('x')], true)]) {
    try { run(); } catch (e) { assert(e instanceof Error); }
  }
  fs.writeSync(1, '\n');

  // A stream's methods on what is no handle.
  const udp = new UDP();
  for (const receiver of [new LibuvStreamWrap(), new HandleWrap(), new AsyncWrap(), Object.create(TTY.prototype), {}, udp, new WriteWrap(), TTY, null, undefined, 5]) {
    for (const m of ['getWindowSize', 'setRawMode']) assert.throws(() => TTY.prototype[m].call(receiver, []), badType, m);
    for (const m of methods) assert.throws(() => LibuvStreamWrap.prototype[m].call(receiver, request(), [Buffer.from('x')], true), badType, m);
    for (const g of getters) assert.throws(() => Object.getOwnPropertyDescriptor(LibuvStreamWrap.prototype, g).get.call(receiver), badType, g);
    assert.throws(() => Object.getOwnPropertyDescriptor(LibuvStreamWrap.prototype, 'onread').set.call(receiver, () => {}), badType);
    for (const m of ['close', 'hasRef', 'ref', 'unref']) assert.throws(() => HandleWrap.prototype[m].call(receiver, () => {}), badType, m);
    // A write's request is an async resource of its own, though no handle.
    if (receiver instanceof WriteWrap) {
      assert.deepStrictEqual([receiver.getAsyncId(), receiver.getProviderType(), receiver.asyncReset({})], [-1, 0, undefined]);
      continue;
    }
    for (const m of ['getAsyncId', 'getProviderType', 'asyncReset']) assert.throws(() => AsyncWrap.prototype[m].call(receiver, {}), badType, m);
  }
  // And another handle's methods on a TTY.
  for (const m of ['bind', 'send', 'recvStart', 'recvStop', 'getsockname', 'ref', 'unref', 'close', 'hasRef', 'getAsyncId']) {
    assert.throws(() => udp[m].call(handle, {}), badType, m);
  }
  udp.close();

  // A class of its own over TTY, and an object made with another prototype.
  class Sub extends TTY { size() { const size = []; return [this.getWindowSize(size), size.length]; } }
  const sub = new Sub(1, {});
  assert.deepStrictEqual(sub.size(), [0, 2]);
  sub.close();
  const other = Reflect.construct(TTY, [1, {}], function Other() {});
  assert.strictEqual(other.getWindowSize, undefined);
  assert.strictEqual(TTY.prototype.getWindowSize.call(other, []), 0);
  HandleWrap.prototype.close.call(other);
  handle.close();
}

function unmade() {
  // No terminal: the handle is never made, and the object answers with errors.
  for (const fd of [file, 999, 2 ** 31 - 1]) {
    const context = {};
    const handle = new TTY(fd, context);
    assert.strictEqual(context.code, fd === 2 ** 31 - 1 ? context.code : 'EINVAL');
    assert.strictEqual(typeof context.errno, 'number');
    assert.strictEqual(handle.getWindowSize([]), -9);
    assert.strictEqual(handle.setRawMode(true), -9);
    assert.strictEqual(handle.setRawMode(false), -9);
    assert.strictEqual(handle.writeQueueSize, 0);
    assert.strictEqual(handle.fd, -22);
    assert.strictEqual(handle.hasRef(), false);
    for (const m of methods.slice(0, 3)) assert.strictEqual(handle[m](true), -22, m);
    assert.strictEqual(handle.shutdown(new ShutdownWrap()), -22);
    assert.strictEqual(handle.writev(request(), [Buffer.from('x')], true), -22);
    assert.strictEqual(handle.writeBuffer(request(), Buffer.from('x')), -22);
    assert.strictEqual(handle.useUserBuffer(Buffer.alloc(4)), -22);
    assert.strictEqual(handle.onread, undefined);
    const onread = () => {};
    handle.onread = onread;
    assert.strictEqual(handle.onread, onread);
    handle.asyncReset({});
    handle.asyncReset(handle);
    assert(handle.getAsyncId() > 0);
    handle.ref();
    handle.unref();
    handle.close(() => assert.fail('a handle that was never made does not close'));
    handle.close();
    assert.throws(() => handle.getWindowSize(), badType);
    assert.strictEqual(handle.shutdown(), -22);
  }
  // The error goes on a context of any kind, or nowhere.
  for (const context of [undefined, null, 5, 'x', Object.freeze({}), [], () => {}]) assert(new TTY(file, context) instanceof TTY);
  const throwing = new Proxy({}, { set() { throw new Error('boom'); }, defineProperty() { throw new Error('boom'); } });
  assert.throws(() => new TTY(file, throwing), /boom/);
  assert(new TTY(1, throwing).close() === undefined);
}

async function hostile() {
  // Values that run code as they are read.
  assert.throws(() => isTTY({ valueOf() { throw new Error('boom'); } }), /boom/);
  assert.throws(() => new TTY({ valueOf() { throw new Error('boom'); } }, {}), /boom/);
  let inner;
  const outer = new TTY({ valueOf() { inner = new TTY(1, {}); return 1; } }, {});
  assert(outer.fd > 2 && inner.fd > 2 && outer.fd !== inner.fd);
  inner.close();

  // An array whose elements are setters: one throws, one closes the handle, one asks for the size again.
  const throws = Object.defineProperty([], 0, { set() { throw new Error('boom'); } });
  assert.throws(() => outer.getWindowSize(throws), /boom/);
  let depth = 0;
  const again = Object.defineProperty([], 1, { set() { if (depth++ < 3) outer.getWindowSize(again); } });
  assert.strictEqual(outer.getWindowSize(again), 0);
  const closes = Object.defineProperty([], 0, { set() { outer.close(); } });
  assert.strictEqual(outer.getWindowSize(closes), 0);
  assert.strictEqual(outer.getWindowSize([]), -9);
  assert.strictEqual(outer.getWindowSize(Object.freeze([])), -9);
  await gone(outer);
  assert.strictEqual(outer.getWindowSize([]), -9);
  // An array that is a proxy is an array to Array.isArray, and to Node it is none.
  const handle = new TTY(1, {});
  try { handle.getWindowSize(new Proxy([], {})); } catch (e) { assert.strictEqual(e.name, 'TypeError'); }
  assert.strictEqual(handle.getWindowSize(Object.freeze([])), 0);
  assert.strictEqual(handle.getWindowSize(Object.seal([1, 2])), 0);
  await closed(handle);
}

async function callbacks() {
  // A close callback that throws, one that closes again and uses every method, and one that is collected.
  const thrown = thrownWith('from the close callback');
  const first = new TTY(1, {});
  first.close(() => { throw new Error('from the close callback'); });
  assert.strictEqual((await thrown).message, 'from the close callback');
  await gone(first);

  const second = new TTY(1, {});
  await new Promise((resolve) => second.close(function() {
    assert.strictEqual(this, second);
    second.close(() => assert.fail('closed twice'));
    assert.strictEqual(second.getWindowSize([]), -9);
    assert.strictEqual(second.readStart(), -22);
    assert.strictEqual(second.writeUtf8String(request(), 'x'), -22);
    assert.strictEqual(second.shutdown(new ShutdownWrap()), -22);
    assert.strictEqual(second.hasRef(), false);
    second.ref();
    second.unref();
    second.asyncReset({});
    second.asyncReset(second);
    second.onread = () => {};
    resolve();
  }));
  await tick();
  assert.strictEqual(second.readStart(), undefined);
  assert.strictEqual(second.hasRef(), undefined);
  assert.strictEqual(second.asyncReset({}), undefined);
  assert.strictEqual(second.getAsyncId(), -1);
  assert.throws(() => second.asyncReset(), badType);
  assert.throws(() => { second.onread = 5; }, badType);

  // What a handle's own symbols hold is the callers': a close callback replaced or removed before it runs.
  const { handle_onclose: onclose } = internalBinding('symbols');
  for (const replacement of [undefined, null, 5, {}, () => {}]) {
    const handle = new TTY(1, {});
    handle.close(() => {});
    if (replacement === undefined) delete handle[onclose]; else handle[onclose] = replacement;
    await gone(handle);
  }

  // Reads: an onread that throws, one that closes the handle, one that stops and starts, and a close while reading.
  const reader = new TTY(0, {});
  const failed = thrownWith('from onread');
  assert(await typed(reader, () => { throw new Error('from onread'); }) > 0);
  assert.strictEqual((await failed).message, 'from onread');
  assert(await typed(reader, function() { assert.strictEqual(this.readStop(), 0); assert.strictEqual(this.readStart(), 0); this.readStop(); }) > 0);
  assert(await typed(reader, function() { this.close(); this.close(); assert.strictEqual(this.readStart(), -22); }) > 0);
  await gone(reader);
  assert.strictEqual(reader.readStop(), undefined);
  const user = new TTY(0, {});
  assert.strictEqual(user.useUserBuffer(Buffer.alloc(64)), 0);
  assert(await typed(user) > 0);
  user.readStop();
  assert([0, -22].includes(user.useUserBuffer(Buffer.alloc(0))));
  assert.strictEqual(user.readStart(), 0);
  user.close();
  user.readStart();
  await gone(user);

  // Writes: much at once and then a close, a request written twice, a shutdown twice, and writes after each.
  const writer = new TTY(1, {});
  const done = [];
  const req = new WriteWrap();
  req.oncomplete = (status) => { done.push(status); if (done.length === 1) writer.close(); };
  const much = Buffer.alloc(1 << 20, 'x');
  assert.strictEqual(writer.writeBuffer(req, much), 0);
  // A request that has not finished is none for another write that must wait: that throws, and nothing else does.
  const again = (object, call) => {
    const active = object.getAsyncId() > 0;
    try { return call(); } catch (e) { assert(active && e instanceof TypeError, `${e}`); }
  };
  again(req, () => writer.writeBuffer(req, much));
  again(req, () => writer.writev(req, [much, much], true));
  again(req, () => writer.writeLatin1String(req, 'x'.repeat(1 << 16)));
  const shut = new ShutdownWrap();
  // In its callback a request has not finished yet.
  shut.oncomplete = () => { writer.close(); again(shut, () => writer.shutdown(shut)); };
  writer.shutdown(shut);
  again(shut, () => writer.shutdown(shut));
  again(req, () => writer.writeUtf8String(req, 'x'));
  for (let i = 0; i < 3000 && writer.getAsyncId() !== -1; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  fs.writeSync(1, '\n');
  assert.strictEqual(writer.getAsyncId(), -1, `the writer closed, after ${done}`);
  assert.strictEqual(writer.writeUtf8String(req, 'x'), undefined);

  // The async resource reset in a callback, and by an HTTP parser that takes the handle's reads and gives them back.
  const consumed = new TTY(0, {});
  const parser = new HTTPParser();
  parser.initialize(HTTPParser.REQUEST, {});
  parser.consume(consumed);
  assert.throws(() => parser.consume(consumed), { code: 'ERR_INVALID_STATE' });
  parser.unconsume();
  parser.consume(consumed);
  consumed.close();
  await gone(consumed);
  parser.unconsume();
  parser.close();
  const kept = new TTY(0, {});
  const keeper = new HTTPParser();
  keeper.initialize(HTTPParser.REQUEST, {});
  keeper.consume(kept);
}

async function dropped() {
  // Handles dropped open, reading and with writes done: they stay open until the process ends, as Node's do, which
  // holds a handle until it is closed. Those never made and those closed are collected, with nothing left behind.
  global.gc();
  await tick();
  const before = descriptors();
  for (let round = 0; round < 40; round++) {
    new TTY(1, {});
    const started = new TTY(0, {});
    started.readStart();
    started.unref();
    const reading = new TTY(0, {});
    reading.onread = () => {};
    reading.readStart();
    reading.unref();
    const writing = new TTY(1, {});
    writing.writeBuffer(request(), Buffer.alloc(4096, 'x'));
    writing.shutdown(new ShutdownWrap());
    new TTY(file, {});
    new TTY(1, {}).close();
    new TTY(1, {}).close(() => {});
    const reset = new TTY(1, {});
    reset.asyncReset({});
    reset.setRawMode(true);
    reset.setRawMode(false);
    if (round % 8 === 7) { global.gc(); await tick(); }
  }
  for (let i = 0; i < 20 && descriptors() > before + 200; i++) { global.gc(); await tick(); await tick(); }
  fs.writeSync(1, '\n');
  assert(descriptors() <= before + 200, `descriptors left open: ${descriptors()} after ${before}, with 200 handles open`);
}

async function workers() {
  // Workers with TTYs open, reading and writing, torn down or ending by themselves.
  for (let round = 0; round < 6; round++) {
    const worker = new Worker(__filename, { workerData: null, stdout: false });
    await new Promise((resolve) => worker.once('message', resolve));
    if (round % 2 === 0) await worker.terminate();
    else { worker.postMessage('end'); await new Promise((resolve) => worker.once('exit', resolve)); }
  }
}

async function memory() {
  // Many rounds of everything a handle does; the memory and the descriptors stay as they were.
  const round = async (count) => {
    for (let i = 0; i < count; i++) {
      const handle = new TTY(1, {});
      const size = [];
      handle.getWindowSize(size);
      handle.setBlocking(true);
      handle.onread = () => {};
      handle.readStart();
      handle.readStop();
      handle.writeUtf8String(request(), '');
      handle.asyncReset({});
      handle.fd;
      handle._externalStream;
      new TTY(file, {});
      try { new TTY(-1, {}); } catch {}
      try { handle.getWindowSize(); } catch {}
      if (i % 3 === 0) handle.close(); else if (i % 3 === 1) await closed(handle); else handle.close(() => {});
      if (i % 200 === 199) { global.gc(); await tick(); }
    }
    global.gc();
    await tick();
    global.gc();
    await tick();
  };
  // The first thousands of rounds grow the process by what the collector and the allocator keep for the next.
  await round(7500);
  const descriptorsBefore = descriptors();
  const before = process.memoryUsage().rss;
  await round(6000);
  const grown = (process.memoryUsage().rss - before) / 6000;
  assert(grown < 400, `LEAK ${grown.toFixed(1)} bytes kept per round`);
  assert(descriptors() <= descriptorsBefore, `descriptors left open: ${descriptors()} after ${descriptorsBefore}`);
}

async function main() {
  // What callbacks throw arrives here: only what this test throws is let by.
  const unexpected = [];
  process.on('uncaughtException', (e) => { if (!['boom', 'from the close callback', 'from onread'].includes(e && e.message)) unexpected.push(e); });
  for (const part of [calls, unmade, hostile, callbacks, dropped, workers, memory]) {
    say(`part: ${part.name}`);
    await part();
  }
  // What is left open and reading as the process ends: its own streams, a raw terminal and a reading handle.
  const last = new TTY(0, {});
  last.onread = () => {};
  last.readStart();
  last.unref();
  process.stdin.setRawMode(true);
  process.stdin.setRawMode(false);
  new TTY(1, {}).setRawMode(true);
  await tick();
  assert.deepStrictEqual(unexpected, []);
  say('inside: ok');
}

if (!isMainThread) {
  const { parentPort } = require('worker_threads');
  const reading = new TTY(0, {});
  reading.onread = () => {};
  reading.readStart();
  const writing = new TTY(1, {});
  writing.writeBuffer(request(), Buffer.alloc(1 << 16, 'x'));
  writing.writeUtf8String(request(), '\n');
  new TTY(file, {});
  new TTY(1, {}).close();
  parentPort.once('message', () => { reading.unref(); parentPort.unref(); });
  parentPort.postMessage('started');
} else {
  main().catch((e) => { say(`FAILED ${e && e.stack}`); process.exit(1); });
}
