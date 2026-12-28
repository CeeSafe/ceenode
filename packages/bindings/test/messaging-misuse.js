'use strict';
// The messaging binding misused: wrong receivers and arguments (where Node aborts or crashes, this must throw), ports
// closed, moved or transferred by what their own messages run, messages that never arrive, with the ports, files and
// memory in them, channels and names shared by many threads, workers that end in the middle, and memory over many rounds.
// Run with --expose-internals --expose-gc. Prints "messaging misuse: ok".
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const net = require('net');
const crypto = require('crypto');
const async_hooks = require('async_hooks');
const { internalBinding } = require('internal/test/binding');
const { markTransferMode, kClone, kDeserialize, kTransfer, kTransferList } = require('internal/worker/js_transferable');
const wt = require('worker_threads');
const { Worker, isMainThread, parentPort, workerData } = wt;
const b = internalBinding('messaging');
const { handle_onclose: onclose, no_message_symbol: none, oninit } = internalBinding('symbols');
const tick = () => new Promise((r) => setImmediate(r));
const ticks = async (n) => { for (let i = 0; i < n; i++) await tick(); };

if (!isMainThread) {
  const { kind, name, buffer } = workerData;
  if (kind === 'flood') {
    // Every thread posts to all, and ends at a time of its own.
    const c = new BroadcastChannel(name);
    let seen = 0;
    let open = true;
    const end = () => { open = false; c.close(); parentPort.close(); };
    c.onmessage = () => { if (++seen > 400) end(); };
    const counter = new Int32Array(buffer);
    const more = () => {
      if (!open) return;
      if (Atomics.add(counter, 0, 1) > 40) { end(); return; }
      for (let i = 0; i < 25; i++) c.postMessage({ i, data: new Uint8Array(100) });
      setImmediate(more);
    };
    more();
  } else if (kind === 'sink') {
    parentPort.on('message', () => {});
  } else if (kind === 'late') {
    // Ends with ports open, messages waiting, and one being handled.
    const { port1, port2 } = new MessageChannel();
    port2.on('message', (m) => { port1.postMessage(m); if (m.end) process.exit(3); });
    for (let i = 0; i < 50; i++) port1.postMessage({ i, end: i === 40, blob: new Blob(['x']) });
    parentPort.postMessage(new MessageChannel().port1, undefined);
  } else if (kind === 'share') {
    const { list, histogram } = workerData;
    for (let i = 0; i < 2000; i++) {
      list.addAddress(`10.${workerData.n}.${i >> 8}.${i & 255}`);
      list.check('10.0.0.1');
      histogram.record(1 + i);
      if (i % 100 === 0) { histogram.percentile(50); void list.rules; }
    }
    parentPort.postMessage('done');
  } else if (kind === 'spin') {
    parentPort.on('message', (m) => { for (;;) m.port?.postMessage({ data: new Uint8Array(64) }); });
    parentPort.postMessage('up');
  }
  return;
}

const throws = (fn, check) => {
  let error;
  try { fn(); } catch (e) { error = e; }
  assert(error, `did not throw: ${fn}`);
  if (typeof check === 'string') assert(error.code === check || error.name === check, `${error.code} ${error.name} ${error.message}: ${fn}`);
  return error;
};
const fds = () => fs.readdirSync('/proc/self/fd').length;

(async () => {
  // A port with no listener does not hold the loop.
  const alive = setInterval(() => {}, 1000);
  // Wrong receivers and arguments.
  const { MessagePort: Port, MessageChannel: Channel } = b;
  const odd = [undefined, null, 0, 1.5, 'x', Symbol('s'), 1n, {}, [], () => {}, new Channel(), new Uint8Array(1), new Proxy({}, {}),
               Object.create(Port.prototype), new net.BlockList(), globalThis];
  for (const x of odd) {
    for (const k of ['postMessage', 'start', 'close', 'hasRef', 'ref', 'unref']) {
      throws(() => Reflect.apply(Port.prototype[k], x, [1]));
    }
    for (const f of ['stopMessagePort', 'drainMessagePort', 'receiveMessageOnPort', 'moveMessagePortToContext']) {
      throws(() => b[f](x, vm.createContext()), 'ERR_INVALID_ARG_TYPE');
    }
    throws(() => new Port(x), 'ERR_CONSTRUCT_CALL_INVALID');
    if (typeof x !== 'string') throws(() => b.broadcastChannel(x), 'ERR_INVALID_ARG_TYPE');
    if (typeof x !== 'function') throws(() => b.setDeserializerCreateObjectFunction(x), 'ERR_INVALID_ARG_TYPE');
    if (x === null || (typeof x !== 'object' && typeof x !== 'function')) throws(() => b.exposeLazyDOMExceptionProperty(x), 'ERR_INVALID_ARG_TYPE');
    throws(() => b.structuredClone(1, x), 'ERR_INVALID_ARG_TYPE');
    throws(() => b.structuredClone(1, { transfer: x === odd[8] ? 1 : [x] }));
    const { port1 } = new Channel();
    throws(() => b.moveMessagePortToContext(port1, x === globalThis ? 1 : x), 'ERR_INVALID_ARG_TYPE');
    port1.close();
  }
  throws(() => b.structuredClone(), 'ERR_INVALID_ARG_TYPE');
  throws(() => b.moveMessagePortToContext(), 'ERR_INVALID_ARG_TYPE');
  throws(() => Reflect.construct(Port, [], Object));
  throws(() => Reflect.construct(Channel, [], undefined));
  const made = Reflect.construct(Channel, [], class Other {});
  assert(made.port1 instanceof MessagePort);
  made.port1.close();
  throws(() => b.exposeLazyDOMExceptionProperty(Object.freeze({})));

  // A message received in the port's own close callback, and in every state after.
  {
    const { port1, port2 } = new Channel();
    let got;
    port1.on('close', () => {
      got = [b.receiveMessageOnPort(port1) === none, port1.postMessage(1), port1.hasRef()];
      b.drainMessagePort(port1); b.stopMessagePort(port1);
      port1.start(); port1.ref(); port1.unref(); port1.close(() => assert.fail('closed twice'));
      throws(() => b.moveMessagePortToContext(port1, vm.createContext()), 'ERR_CLOSED_MESSAGE_PORT');
      throws(() => structuredClone(port1, { transfer: [port1] }), 'DataCloneError');
    });
    port1.close();
    await ticks(4);
    assert.deepStrictEqual(got, [true, undefined, false]);
    assert.strictEqual(port1.hasRef(), undefined === port1.hasRef() ? undefined : false);
    port2.close();
  }

  // The source port closed, moved or transferred by what writing its message runs.
  for (const act of [(p) => p.close(), (p) => structuredClone(p, { transfer: [p] }).close(),
                     (p) => b.moveMessagePortToContext(p, vm.createContext()).close(), (p) => p.postMessage({ again: 1 }),
                     (p) => b.drainMessagePort(p), (p) => { while (b.receiveMessageOnPort(p) !== none); }]) {
    const { port1, port2 } = new Channel();
    port2.postMessage('for port1');
    port1.on('message', () => {});
    // Gone the second time, which may throw.
    const once = (port) => { try { act(port); } catch (e) { assert(e.name === 'DataCloneError' || e.code === 'ERR_CLOSED_MESSAGE_PORT', e); } };
    port1.postMessage({ get x() { once(port1); return 1; } });
    port1.postMessage({ get x() { once(port2); return 1; } });
    port1.postMessage(1, { get transfer() { once(port1); return []; } });
    port1.postMessage(1, { * [Symbol.iterator]() { once(port1); } });
    port1.close(); port2.close();
    await tick();
  }
  // A port in the transfer list that goes while the value is written: nothing is sent, or thrown.
  {
    const { port1, port2 } = new Channel(); const c = new Channel();
    assert.strictEqual(port1.postMessage({ get x() { c.port1.close(); return 1; } }, [c.port1]), undefined);
    const d = new Channel();
    throws(() => port1.postMessage({ get x() { d.port1.close(); return 1; }, p: d.port1 }, [d.port1]), 'DataCloneError');
    const e = new Channel();
    assert.strictEqual(port1.postMessage({ get x() { port1.postMessage(e.port1, [e.port1]); return 1; } }, [e.port1]), undefined);
    assert(b.receiveMessageOnPort(port2) instanceof MessagePort);
    assert.strictEqual(b.receiveMessageOnPort(port2), none);
    // A buffer that is detached, or shrunk, while the value is written.
    const ab = new ArrayBuffer(8);
    port1.postMessage({ get x() { structuredClone(ab, { transfer: [ab] }); return 1; } }, [ab]);
    const small = new ArrayBuffer(8, { maxByteLength: 16 });
    port1.postMessage({ view: new Uint8Array(small), get x() { small.resize(2); return 1; }, small }, [small]);
    while (b.receiveMessageOnPort(port2) !== none);
    port1.close();
  }

  // Objects of lib/'s that misbehave.
  {
    const { port1, port2 } = new Channel();
    class Odd {
      constructor(mode, given) { markTransferMode(this, mode === 'clone', mode === 'transfer'); this[mode === 'clone' ? kClone : kTransfer] = () => given; }
    }
    const info = 'internal/test/transfer:F';
    for (const given of [undefined, null, 1, 'x', () => {}, {}, { data: 1 }, { deserializeInfo: info }, { data: {}, deserializeInfo: {} },
                         { data: Symbol('s'), deserializeInfo: info }, { get data() { throw new Error('data'); } },
                         { data: 1, deserializeInfo: 'x'.repeat(1e5) }, { data: 1, deserializeInfo: '\0\ud800' },
                         { data: 1, get deserializeInfo() { port1.postMessage('nested'); return info; } }]) {
      for (const mode of ['clone', 'transfer']) {
        const o = new Odd(mode, given);
        try { port1.postMessage([o, o], mode === 'transfer' ? [o] : []); } catch { /* It may. */ }
        for (let i = 0; i < 3; i++) { try { b.receiveMessageOnPort(port2); } catch { /* It may. */ } }
      }
    }
    // Data that holds more objects, which hold more.
    class Deep {
      constructor(n) { markTransferMode(this, true, false); this.n = n; }
      [kClone]() { return { data: { b: this.n > 0 ? new Deep(this.n - 1) : 'bottom' }, deserializeInfo: info }; }
    }
    let at = structuredClone(new Deep(300));
    let depth = 0;
    while (typeof at.b === 'object') { at = at.b; depth++; }
    assert.strictEqual(depth, 300);
    assert.strictEqual(at.b, 'bottom');
    // One that lists itself, others without end or that throw.
    class Lists {
      constructor(list) { markTransferMode(this, false, true); this.list = list; }
      [kTransferList]() { return typeof this.list === 'function' ? this.list() : this.list; }
      [kTransfer]() { return { data: {}, deserializeInfo: info }; }
    }
    const self = new Lists(); self.list = [self, self];
    structuredClone(self, { transfer: [self] });
    let left = 500;
    const more = () => left-- > 0 ? [new Lists(more)] : [];
    const chain = new Lists(more);
    structuredClone(chain, { transfer: [chain] });
    for (const list of [5, null, [5, null, {}], () => { throw new Error('list'); }, new Proxy([], { get() { throw new Error('proxy'); } })]) {
      const o = new Lists(list);
      try { structuredClone(o, { transfer: [o] }); } catch (e) { assert(/list|proxy/.test(e.message), e); }
    }
    // [kDeserialize] that closes what it came by, and that throws, with ports in the message.
    const F = require('internal/test/transfer').F;
    const own = F.prototype[kDeserialize];
    const c = new Channel();
    let closed = 0;
    c.port2.on('close', () => closed++);
    F.prototype[kDeserialize] = function() { port2.close(); throw new Error('deserialize'); };
    port1.postMessage([new F(1), c.port1], [c.port1]);
    let error;
    for (let i = 0; i < 40 && !error; i++) { try { b.receiveMessageOnPort(port2); } catch (e) { error = e; } }
    F.prototype[kDeserialize] = own;
    assert.strictEqual(error?.message, 'deserialize');
    await ticks(5);
    assert.strictEqual(closed, 1);
  }

  // Ports that act on themselves as they receive.
  for (const act of ['close', 'closeOther', 'transfer', 'move', 'drain', 'receive', 'stop', 'post', 'gc']) {
    const { port1, port2 } = new Channel();
    let seen = 0;
    port2.on('message', () => {
      if (++seen > 20) return port2.close();
      if (act === 'close') port2.close();
      else if (act === 'closeOther') port1.close();
      else if (act === 'transfer') { if (seen === 1) structuredClone(port2, { transfer: [port2] }).close(); }
      else if (act === 'move') { if (seen === 1) b.moveMessagePortToContext(port2, vm.createContext()).close(); }
      else if (act === 'drain') b.drainMessagePort(port2);
      else if (act === 'receive') b.receiveMessageOnPort(port2);
      else if (act === 'stop') { b.stopMessagePort(port2); setImmediate(() => port2.start()); }
      else if (act === 'post') port1.postMessage('more');
      else gc();
    });
    for (let i = 0; i < 10; i++) port1.postMessage({ i, x: new Uint8Array(10) });
    await ticks(30);
    assert(seen > 0, act);
    port1.close(); port2.close();
  }
  // The init hook has the port before it is whole.
  {
    const hook = async_hooks.createHook({ init(id, type, trigger, port) {
      if (type !== 'MESSAGEPORT') return;
      assert.strictEqual(port.hasRef(), false);
      port.ref(); port.unref(); port.start(); port.postMessage(1);
      b.receiveMessageOnPort(port); b.drainMessagePort(port); b.stopMessagePort(port);
    } }).enable();
    const { port1, port2 } = new Channel();
    hook.disable();
    port1.postMessage(1);
    assert.strictEqual(b.receiveMessageOnPort(port2), 1);
    port1.close();
    const closer = async_hooks.createHook({ init(id, type, trigger, port) { if (type === 'MESSAGEPORT') port.close(); } }).enable();
    new Channel(); // eslint-disable-line no-new
    closer.disable();
  }
  // lib/'s hooks on the prototype replaced.
  {
    const saved = [oninit, onclose].map((k) => [k, Object.getOwnPropertyDescriptor(MessagePort.prototype, k)]);
    assert(saved.every(([, d]) => d));
    const { port1, port2 } = new Channel();
    Object.defineProperty(port1, onclose, { value: 5, configurable: true });
    Object.defineProperty(port2, onclose, { get() { throw new Error('onclose getter'); }, configurable: true });
    const errors = [];
    process.once('uncaughtException', (e) => errors.push(e.message));
    port1.close();
    await ticks(5);
    assert(errors.length <= 1);
    process.removeAllListeners('uncaughtException');
  }

  // Messages that never arrive: what is in them goes with them.
  {
    const before = fds();
    for (let i = 0; i < 20; i++) {
      const handle = await fs.promises.open(__filename);
      const { port1, port2 } = new Channel();
      const inner = new Channel();
      const closed = new Promise((r) => inner.port2.on('close', r));
      port1.postMessage([handle, inner.port1], [handle, inner.port1]);
      // The other end's close comes after the message, which nobody receives.
      if (i % 2) port1.close();
      port2.close();
      await closed;
    }
    await ticks(5);
    assert(fds() <= before + 1, `${fds()} descriptors, ${before} before`);
    // Read, but not kept: a FileHandle that is collected closes, too. One that cannot be made does not leak either.
    const handle = await fs.promises.open(__filename);
    const { port1, port2 } = new Channel();
    port1.postMessage(handle, [handle]);
    const moved = b.moveMessagePortToContext(port2, vm.createContext());
    throws(() => b.receiveMessageOnPort(moved));
    port1.close();
    await ticks(5);
    assert(fds() <= before + 1);
  }
  // Ports within ports within ports.
  {
    let { port1, port2 } = new Channel();
    const first = port1;
    for (let i = 0; i < 200; i++) {
      const next = new Channel();
      port1 = next.port1;
      port1.postMessage(port2, [port2]);
      port2 = next.port2;
    }
    const closed = new Promise((r) => first.on('close', r));
    port2.close();
    await closed;
  }

  // Structures shared between threads.
  {
    const list = new net.BlockList();
    const histogram = require('perf_hooks').createHistogram();
    const workers = Array.from({ length: 4 }, (_, n) => new Worker(__filename, { workerData: { kind: 'share', n, list, histogram } }));
    await Promise.all(workers.map((w) => new Promise((r, j) => { w.on('exit', r); w.on('error', j); })));
    assert.strictEqual(list.rules.length, 8000);
    assert.strictEqual(histogram.count, 8000);
    const mine = structuredClone(histogram);
    histogram.add(mine);
    assert.strictEqual(mine.count, 16000);
  }
  // A name in many threads, which come and go.
  for (let round = 0; round < 3; round++) {
    const buffer = new SharedArrayBuffer(4);
    const workers = Array.from({ length: 6 }, () => new Worker(__filename, { workerData: { kind: 'flood', name: `n${round}`, buffer } }));
    const own = new BroadcastChannel(`n${round}`);
    let seen = 0;
    own.onmessage = () => seen++;
    if (round === 2) setTimeout(() => workers[0].terminate(), 60);
    await Promise.all(workers.map((w) => new Promise((r, j) => { w.on('exit', r); w.on('error', j); })));
    await ticks(3);
    assert(seen > 0);
    own.close();
  }
  // Workers that end with all of it under way.
  for (let i = 0; i < 6; i++) {
    const w = new Worker(__filename, { workerData: { kind: 'late' } });
    w.on('error', () => {});
    await new Promise((r) => w.on('exit', r));
  }
  for (let i = 0; i < 6; i++) {
    const w = new Worker(__filename, { workerData: { kind: 'sink' } });
    const { port1, port2 } = new Channel();
    const closed = new Promise((r) => port2.on('close', r));
    for (let j = 0; j < 200; j++) w.postMessage({ j, key: crypto.createSecretKey(Buffer.alloc(16)), blob: new Blob(['b']) });
    w.postMessage(port1, [port1]);
    setTimeout(() => w.terminate(), i * 5);
    await new Promise((r) => w.on('exit', r));
    await closed;
  }
  for (let i = 0; i < 3; i++) {
    const w = new Worker(__filename, { workerData: { kind: 'spin' } });
    await new Promise((r) => w.once('message', r));
    const { port1, port2 } = new Channel();
    let seen = 0;
    port2.on('message', () => seen++);
    w.postMessage({ port: port1 }, [port1]);
    await new Promise((r) => setTimeout(r, 30));
    await w.terminate();
    port2.close();
    await ticks(3);
    assert(seen > 0);
  }

  // Memory: channels, messages and what is in them.
  const key = crypto.createSecretKey(Buffer.alloc(32));
  const context = vm.createContext();
  const round = async () => {
    for (let i = 0; i < 400; i++) {
      const { port1, port2 } = new Channel();
      port1.postMessage({ s: 'x'.repeat(1000), ab: new ArrayBuffer(20000), key, blob: new Blob(['blob']), list: new net.BlockList() });
      b.receiveMessageOnPort(port2);
      port1.postMessage(new ArrayBuffer(20000));
      const ab = new ArrayBuffer(20000);
      port1.postMessage(ab, [ab]);
      try { port1.postMessage([ab.slice(0, 0), () => {}]); } catch { /* It does. */ }
      // Each is closed: the messages that wait would hold them, as in Node.
      const moved = b.moveMessagePortToContext(port2, context);
      moved.postMessage(1);
      port1.close(); port2.close(); moved.close();
      if (i % 100 === 0) await tick();
    }
    await ticks(3); gc(); await ticks(3); gc();
    return process.memoryUsage().rss;
  };
  const rss = [];
  for (let i = 0; i < 14; i++) rss.push(await round());
  const grown = rss.at(-1) - Math.max(...rss.slice(3, 7));
  assert(grown < 12e6, `grew ${grown}: ${rss.map((x) => Math.round(x / 1e6))}`);
  assert(process._getActiveHandles().filter((h) => h instanceof MessagePort).length === 0);

  clearInterval(alive);
  console.log('messaging misuse: ok');
})().catch((e) => { console.error(e); process.exit(1); });
