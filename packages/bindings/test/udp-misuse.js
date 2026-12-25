'use strict';
// The udp_wrap binding misused: the calls where Node stops the process (arguments of the wrong kinds, counts or
// values), which throw here; values whose toString, valueOf or getters throw; a list whose getters close the handle
// or change its chunks; callbacks that throw, are getters that throw, close the handle, send again or reset the async
// resource; handles dropped open; sends waiting while the handle closes, a worker is torn down or a process ends; a
// socket sent to a child; and memory over many rounds.
// Run with --expose-internals --expose-gc. Prints "udp_wrap misuse: ok".
const assert = require('assert');
const dgram = require('dgram');
const { Worker, isMainThread, workerData } = require('worker_threads');
const { spawnSync, fork } = require('child_process');
const { internalBinding } = require('internal/test/binding');
const { UDP, SendWrap } = internalBinding('udp_wrap');

const badType = { name: 'TypeError' };
const boom = { valueOf() { throw new Error('boom'); }, toString() { throw new Error('boom'); } };
const waiting = process.execArgv.includes('--test-udp-no-try-send');
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

function bound() {
  const u = new UDP();
  assert.strictEqual(u.bind('127.0.0.1', 0, 0), 0);
  const o = {};
  u.getsockname(o);
  return [u, o.port];
}

function closed(u) {
  return new Promise((resolve) => u.close(resolve));
}

function calls() {
  // Where Node stops the process.
  assert.throws(() => UDP(), badType);
  assert.throws(() => SendWrap(), badType);
  const u = new UDP();
  for (const args of [[], ['127.0.0.1'], ['127.0.0.1', 0], ['127.0.0.1', 0, 0, 0]]) {
    assert.throws(() => u.bind(...args), badType, `bind ${args.length}`);
    assert.throws(() => u.bind6(...args), badType, `bind6 ${args.length}`);
  }
  for (const args of [[], ['127.0.0.1'], ['127.0.0.1', 1, 2]]) {
    assert.throws(() => u.connect(...args), badType);
    assert.throws(() => u.connect6(...args), badType);
  }
  assert.throws(() => u.disconnect(1), badType);
  for (const fd of [undefined, '3', 1.5, 2 ** 31, -0.5, {}]) assert.throws(() => u.open(fd), badType, String(fd));
  for (const out of [undefined, 5, 'x', null]) {
    assert.throws(() => u.getsockname(out), badType);
    assert.throws(() => u.getpeername(out), badType);
  }
  for (const args of [[], ['224.0.0.1'], ['224.0.0.1', null, null]]) {
    assert.throws(() => u.addMembership(...args), badType);
    assert.throws(() => u.dropMembership(...args), badType);
  }
  for (const args of [[], ['127.0.0.1', '232.1.1.1'], ['127.0.0.1', '232.1.1.1', null, null]]) {
    assert.throws(() => u.addSourceSpecificMembership(...args), badType);
    assert.throws(() => u.dropSourceSpecificMembership(...args), badType);
  }
  for (const args of [[], [5], ['a', 'b'], [null]]) assert.throws(() => u.setMulticastInterface(...args), badType);
  for (const m of ['setTTL', 'setMulticastTTL', 'setMulticastLoopback', 'setBroadcast']) {
    assert.throws(() => u[m](), badType);
    assert.throws(() => u[m](1, 2), badType);
    assert.throws(() => u[m](boom), /boom/);
  }
  for (const args of [[], ['1', true, {}], [-1, true, {}], [1.5, true, {}], [2 ** 32, true, {}], [1, 'true', {}], [1, 1, {}]]) {
    assert.throws(() => u.bufferSize(...args), badType, String(args));
  }
  // Conversions that throw.
  assert.throws(() => u.bind(boom, 0, 0), /boom/);
  assert.throws(() => u.bind('127.0.0.1', boom, 0), /boom/);
  assert.throws(() => u.bind('127.0.0.1', 0, boom), /boom/);
  assert.throws(() => u.connect(boom, 0), /boom/);
  assert.throws(() => u.addMembership(boom, null), /boom/);
  assert.throws(() => u.addMembership('224.0.0.1', boom), /boom/);
  assert.throws(() => u.addSourceSpecificMembership('127.0.0.1', boom, null), /boom/);
  assert.throws(() => u.addMembership(Symbol('s'), null), badType);
  // send's arguments.
  const req = new SendWrap();
  const one = [Buffer.from('x')];
  for (const args of [
    [], [req], [req, one, 1], [req, one, 1, 1, '127.0.0.1'], [req, one, 1, 1, '127.0.0.1', true, 0],
    [5, one, 1, false], [req, 'x', 1, false], [req, one, -1, false], [req, one, 1.5, false], [req, one, '1', false],
    [req, one, 1, 'false'], [req, one, 1, -1, '127.0.0.1', false], [req, one, 1, 2 ** 32, '127.0.0.1', false],
    [req, one, 1, 1, 5, false], [req, one, 1, 1, '127.0.0.1', 0], [req, one, 1, 1, { toString: () => '127.0.0.1' }, false],
    [req, [new ArrayBuffer(1)], 1, 1, '127.0.0.1', false], [req, ['x'], 1, 1, '127.0.0.1', false],
    [req, one, 2, 1, '127.0.0.1', false], [req, [null], 1, 1, '127.0.0.1', false], [req, [{}], 1, 1, '127.0.0.1', false],
  ]) {
    assert.throws(() => u.send(...args), badType, String(args.length));
    assert.throws(() => u.send6(...args), badType, String(args.length));
  }
  // asyncReset's resource.
  for (const r of [undefined, 5, 'x', null]) assert.throws(() => u.asyncReset(r), badType);
  u.close();
}

async function lists() {
  const [u, port] = bound();
  const got = [];
  u.onmessage = (nread, handle, buf) => got.push(buf && buf.toString());
  u.recvStart();
  // A getter that throws.
  const throwing = [Buffer.from('a')];
  Object.defineProperty(throwing, 1, { get() { throw new Error('getter'); } });
  assert.throws(() => u.send(new SendWrap(), throwing, 2, port, '127.0.0.1', false), /getter/);
  // A getter that detaches the chunk before it: its memory is read after every getter, so it is empty by then.
  const first = new Uint8Array([1, 2, 3, 4]);
  const detaching = [first];
  Object.defineProperty(detaching, 1, { get() { structuredClone(first.buffer, { transfer: [first.buffer] }); return Buffer.from('b'); } });
  const r = u.send(new SendWrap(), detaching, 2, port, '127.0.0.1', false);
  assert(r === 2 || r === 0, `detached send ${r}`);
  // A getter that closes the handle.
  const [v, vport] = bound();
  const closing = [Buffer.from('c')];
  Object.defineProperty(closing, 1, { get() { v.close(); return Buffer.from('d'); } });
  assert.strictEqual(v.send(new SendWrap(), closing, 2, port, '127.0.0.1', false), -9);
  // A list that grows and shrinks under its getters.
  const shrinking = [Buffer.from('e'), Buffer.from('f'), Buffer.from('g')];
  Object.defineProperty(shrinking, 0, { get() { shrinking.length = 1; return Buffer.from('h'); }, configurable: true });
  assert.throws(() => u.send(new SendWrap(), shrinking, 3, port, '127.0.0.1', false), badType);
  // A SharedArrayBuffer's view, and a view of a resizable buffer that shrinks.
  assert.strictEqual(u.send(new SendWrap(), [new Uint8Array(new SharedArrayBuffer(3))], 1, port, '127.0.0.1', false), 4);
  const resizable = new ArrayBuffer(8, { maxByteLength: 16 });
  const view = new Uint8Array(resizable);
  resizable.resize(2);
  assert.strictEqual(u.send(new SendWrap(), [view], 1, port, '127.0.0.1', false), 3);
  await tick();
  await closed(u);
}

async function callbacks() {
  const errors = [];
  const onError = (e) => errors.push(e.message);
  process.on('uncaughtException', onError);
  // onmessage that throws, then one that is a getter that throws, then one that closes the handle while more wait.
  const [u, port] = bound();
  u.onmessage = () => { throw new Error('from onmessage'); };
  u.recvStart();
  u.send(new SendWrap(), [Buffer.from('1')], 1, port, '127.0.0.1', false);
  await tick();
  Object.defineProperty(u, 'onmessage', { get() { throw new Error('from the getter'); }, configurable: true });
  u.send(new SendWrap(), [Buffer.from('2')], 1, port, '127.0.0.1', false);
  await tick();
  let seen = 0;
  Object.defineProperty(u, 'onmessage', { value() { seen++; u.close(); u.close(); u.recvStart(); }, configurable: true });
  for (let i = 0; i < 5; i++) u.send(new SendWrap(), [Buffer.from('3')], 1, port, '127.0.0.1', false);
  await tick();
  assert.strictEqual(seen, 1);
  assert.deepStrictEqual(errors.sort(), ['from onmessage', 'from the getter']);
  // asyncReset from inside onmessage, many times.
  const [w, wport] = bound();
  let resets = 0;
  w.onmessage = () => {
    for (let i = 0; i < 10; i++) w.asyncReset({});
    resets++;
    if (resets === 3) w.close();
  };
  w.recvStart();
  for (let i = 0; i < 3; i++) w.send(new SendWrap(), [Buffer.from('r')], 1, wport, '127.0.0.1', false);
  await tick();
  assert.strictEqual(resets, 3);
  // onclose that throws, and close in onclose.
  const x = new UDP();
  x.close(() => { x.close(); x.ref(); throw new Error('from onclose'); });
  await tick();
  assert(errors.includes('from onclose'));
  process.off('uncaughtException', onError);
}

// With --test-udp-no-try-send: requests.
async function requests() {
  const errors = [];
  const onError = (e) => errors.push(e.message);
  process.on('uncaughtException', onError);
  const [u, port] = bound();
  // A request object that is no SendWrap.
  assert.throws(() => u.send({}, [Buffer.from('p')], 1, port, '127.0.0.1', true), badType);
  assert.throws(() => u.send(Object.create(SendWrap.prototype), [Buffer.from('p')], 1, port, '127.0.0.1', true), badType);
  // One SendWrap sent twice at once.
  const twice = new SendWrap();
  let done = 0;
  twice.oncomplete = () => done++;
  assert.strictEqual(u.send(twice, [Buffer.from('1')], 1, port, '127.0.0.1', true), 0);
  assert.strictEqual(u.send(twice, [Buffer.from('2')], 1, port, '127.0.0.1', true), 0);
  // oncomplete that throws, that is a getter that throws, that sends again, that closes the handle.
  const thrower = new SendWrap();
  thrower.oncomplete = () => { throw new Error('from oncomplete'); };
  u.send(thrower, [Buffer.from('t')], 1, port, '127.0.0.1', true);
  const getter = new SendWrap();
  Object.defineProperty(getter, 'oncomplete', { get() { throw new Error('from the getter'); } });
  u.send(getter, [Buffer.from('g')], 1, port, '127.0.0.1', true);
  let again = 0;
  const resend = new SendWrap();
  resend.oncomplete = () => { if (++again < 5) u.send(resend, [Buffer.from('a')], 1, port, '127.0.0.1', true); };
  u.send(resend, [Buffer.from('a')], 1, port, '127.0.0.1', true);
  await tick();
  assert.strictEqual(done, 2);
  assert.strictEqual(again, 5);
  assert.deepStrictEqual(errors.sort(), ['from oncomplete', 'from the getter']);
  // Sends waiting when the handle closes, whose oncomplete closes it again and sends.
  const [v] = bound();
  let after = 0;
  for (let i = 0; i < 20; i++) {
    const r = new SendWrap();
    r.oncomplete = (status) => {
      after++;
      v.close();
      assert.strictEqual(v.send(new SendWrap(), [Buffer.from('z')], 1, port, '127.0.0.1', true), -9);
    };
    v.send(r, [Buffer.alloc(1000)], 1, port, '127.0.0.1', true);
  }
  v.close();
  await tick();
  assert.strictEqual(after, 20);
  // A request whose object is collected while it waits is held: its oncomplete still runs.
  let held = 0;
  (() => {
    const r = new SendWrap();
    r.oncomplete = () => held++;
    u.send(r, [Buffer.from('h')], 1, port, '127.0.0.1', true);
  })();
  globalThis.gc();
  await tick();
  assert.strictEqual(held, 1);
  await closed(u);
  process.off('uncaughtException', onError);
}

async function dropped() {
  // Handles dropped open are held, as Node holds them, until the env ends; ones closed and dropped are freed.
  for (let i = 0; i < 50; i++) {
    const u = new UDP();
    u.bind('127.0.0.1', 0, 0);
    u.recvStart();
    u.unref();
  }
  for (let i = 0; i < 200; i++) new UDP().close();
  globalThis.gc();
  await tick();
}

// A socket sent to a child, which receives on it and answers.
async function sent() {
  const s = dgram.createSocket('udp4');
  await new Promise((resolve) => s.bind(0, '127.0.0.1', resolve));
  const port = s.address().port;
  const child = fork(__filename, ['child'], { execArgv: ['--expose-internals', '--no-warnings'] });
  await new Promise((resolve) => child.on('message', (m) => { if (m === 'ready') resolve(); }));
  child.send('socket', s);
  const answer = await new Promise((resolve) => child.on('message', (m) => { if (m !== 'ready') resolve(m); }));
  assert.strictEqual(answer, `ok ${port}`);
  await new Promise((resolve) => child.on('exit', resolve));
  s.close();
}

function child() {
  process.on('message', (m, socket) => {
    if (m !== 'socket') return;
    process.send(`ok ${socket.address().port}`);
    socket.close();
    process.disconnect();
  });
  process.send('ready');
}

async function ending() {
  // Processes that end with sockets open, receiving, and sends waiting.
  for (const how of ['exit', 'return', 'throw']) {
    const r = spawnSync(process.execPath, ['--expose-internals', '--no-warnings', '--test-udp-no-try-send', '-e', `
      const { UDP, SendWrap } = require('internal/test/binding').internalBinding('udp_wrap');
      const u = new UDP(); u.bind('127.0.0.1', 0, 0); const o = {}; u.getsockname(o);
      u.onmessage = () => {}; u.recvStart();
      for (let i = 0; i < 100; i++) { const r = new SendWrap(); r.oncomplete = () => {}; u.send(r, [Buffer.alloc(100)], 1, o.port, '127.0.0.1', true); }
      u.unref();
      if ('${how}' === 'exit') process.exit(3);
      if ('${how}' === 'throw') throw new Error('ends');
    `], { encoding: 'utf8' });
    assert.strictEqual(r.signal, null, `${how}: ${r.stderr}`);
    assert.strictEqual(r.status, how === 'exit' ? 3 : how === 'throw' ? 1 : 0, `${how}: ${r.stderr}`);
  }
  // Workers torn down with sockets receiving and sends waiting, and workers that end by themselves with them open.
  for (let i = 0; i < 6; i++) {
    const worker = new Worker(__filename, { workerData: { mode: i % 2 } });
    await new Promise((resolve) => worker.on('message', resolve));
    if (i % 2 === 0) await worker.terminate();
    else await new Promise((resolve) => worker.on('exit', resolve));
  }
}

async function memory() {
  const round = async () => {
    const [u, port] = bound();
    let left = 200;
    const done = new Promise((resolve) => {
      u.onmessage = () => { if (--left === 0) resolve(); };
    });
    u.recvStart();
    for (let i = 0; i < 200; i++) {
      const r = new SendWrap();
      r.oncomplete = () => {};
      u.send(r, [Buffer.alloc(512), Buffer.alloc(512)], 2, port, '127.0.0.1', true);
    }
    await Promise.race([done, tick().then(tick).then(tick)]);
    for (let i = 0; i < 20; i++) u.asyncReset({});
    await closed(u);
  };
  for (let i = 0; i < 5; i++) await round();
  globalThis.gc();
  const before = process.memoryUsage.rss();
  for (let i = 0; i < 20; i++) await round();
  globalThis.gc();
  const grew = process.memoryUsage.rss() - before;
  assert(grew < 32 * 1024 * 1024, `rss grew by ${grew}`);
}

async function main() {
  if (waiting) {
    await requests();
    console.log('requests: ok');
    return;
  }
  calls();
  await lists();
  await callbacks();
  await dropped();
  await sent();
  await ending();
  const r = spawnSync(process.execPath, ['--expose-internals', '--expose-gc', '--no-warnings', '--test-udp-no-try-send', __filename],
                      { encoding: 'utf8' });
  assert.strictEqual(r.stdout, 'requests: ok\n', r.stderr);
  await memory();
  console.log('udp_wrap misuse: ok');
}

if (!isMainThread) {
  const { parentPort } = require('worker_threads');
  const u = new UDP();
  u.bind('127.0.0.1', 0, 0);
  const o = {};
  u.getsockname(o);
  u.onmessage = () => {};
  u.recvStart();
  for (let i = 0; i < 50; i++) {
    const r = new SendWrap();
    r.oncomplete = () => {};
    u.send(r, [Buffer.alloc(200)], 1, o.port, '127.0.0.1', true);
  }
  parentPort.postMessage('started');
  if (workerData.mode === 1) u.unref();
} else if (process.argv[2] === 'child') {
  child();
} else {
  main();
}
