'use strict';
// What a program could do to internalBinding('timers') and internalBinding('task_queue'): call everything with anything
// and on anything, write anything into the arrays that the native side shares, take them away, put functions of its own in
// place of lib/'s, from within them too, throw from each, let the env end in every kind of callback, and have native code
// add immediates as the env ends. Run with --expose-internals --expose-gc. Prints "task_queue misuse: ok".
const assert = require('assert');
const fs = require('fs');
const { spawnSync } = require('child_process');
const { Worker, isMainThread, workerData } = require('worker_threads');
const { internalBinding } = require('internal/test/binding');
const timers = internalBinding('timers');
const queue = internalBinding('task_queue');
const tryIt = (fn) => { try { return fn(); } catch { /* as it may */ } };
// Keeps the timer going, whatever it was told: a callback that needs nothing of the queues.
const drive = () => { let n = 0; (function on() { fs.stat('/', () => { tryIt(() => { timers.scheduleTimer(1); timers.toggleTimerRef(true); }); if (n++ > 20000) process.exit(8); on(); }); })(); };
const turn = () => new Promise((done) => setImmediate(done));
const weird = [undefined, null, 0, -1, 1.5, NaN, Infinity, -Infinity, 2 ** 31, 2 ** 53, -(2 ** 63), 2 ** 63, 2 ** 64, '', '7', 'x', Symbol('s'), 10n, {}, [], Object.create(null), true, false,
  new Proxy({}, { get() { throw new Error('read'); } }), { valueOf() { throw new Error('valueOf'); } }, { valueOf() { timers.scheduleTimer(1); return 3; } }];

// Each in a process of its own.
const children = {
  anything() {
    for (const object of [timers, queue]) for (const key of Object.keys(object)) {
      if (typeof object[key] !== 'function') continue;
      if (/^set/.test(key)) for (const value of weird) assert.throws(() => object[key](value, value), { code: 'ERR_INVALID_ARG_TYPE' });
      for (const value of weird) for (const receiver of [object, undefined, value]) for (const args of [[], [value], [value, value]]) tryIt(() => Reflect.apply(object[key], receiver, args));
      tryIt(() => new object[key](Symbol('s')));
    }
    assert.throws(() => queue.enqueueMicrotask({}), { code: 'ERR_INVALID_ARG_TYPE' });
    timers.toggleTimerRef(true);
    timers.toggleImmediateRef(false);
    setTimeout(() => {}, 5);
  },
  // Whatever stands in the arrays, native code reads and writes no further than them.
  arrays() {
    const native = () => internalBinding('performance').createELDHistogram(10);
    const values = [0, 1, 2, 3];
    let left = 40;
    (function on() {
      timers.immediateInfo[1] = values[left % 4];
      timers.timeoutInfo[0] = [0, 1, 2, -1][left % 4];
      tryIt(() => process.getActiveResourcesInfo().length);
      native();
      queue.tickInfo.fill(left % 3);
      if (left-- > 0) setImmediate(on); else { timers.immediateInfo[1] = 0; timers.toggleImmediateRef(false); queue.tickInfo.fill(0); process.exit(0); }
    })();
  },
  taken() {
    const keep = [timers.immediateInfo, timers.timeoutInfo, queue.tickInfo].map((a) => a.buffer.transfer());
    gc();
    setImmediate(() => {});
    process.nextTick(() => {});
    new Uint8Array(keep[2]).fill(255);
    Promise.reject(1).catch(() => {});
    setTimeout(() => process.exit(0), 20);
    drive();
    for (let i = 0; i < 50; i++) new ArrayBuffer(1 << 20);
    gc();
  },
  // The callbacks are changed, called and thrown from while they run.
  replaced() {
    let calls = 0;
    process.on('uncaughtException', () => { calls++; });
    const immediate = () => { calls++; timers.immediateInfo[0] = 0; timers.immediateInfo[2] = 0; timers.setupTimers(() => { timers.immediateInfo[0] = 0; calls++; gc(); throw new Error('a'); }, expire); gc(); timers.immediateInfo[0] = 1; };
    let expired = 0;
    const expire = (now) => {
      assert.strictEqual(typeof now, 'number');
      timers.setupTimers(immediate, expire);
      gc();
      if (expired++ < 3) throw new Error('again');
      if (expired < 10) return [1, -1, NaN, 1e300, -1e300, { valueOf() { return 5; } }][expired - 4];
      process.exit(calls > 3 ? 0 : 9);
    };
    timers.setupTimers(immediate, expire);
    timers.immediateInfo[0] = 1;
    timers.toggleImmediateRef(true);
    timers.toggleTimerRef(true);
    timers.scheduleTimer(1);
    let more = 0;
    queue.setTickCallback(() => { queue.tickInfo.fill(0); timers.scheduleTimer(1); if (more++ < 5) throw new Error('tick'); queue.setTickCallback(() => { queue.tickInfo.fill(0); timers.scheduleTimer(1); }); });
    process.nextTick(() => {});
    drive();
  },
  result() {
    const odd = [Symbol('s'), 10n, { valueOf() { throw new Error('x'); } }, undefined, null, {}];
    let i = 0;
    process.on('uncaughtException', () => {});
    timers.setupTimers(() => {}, () => { if (i < odd.length) return odd[i++]; process.exit(0); });
    drive();
  },
  // Rejections as deep as the stack goes, from within the callback, and with ids that are no ids.
  rejected() {
    const { async_id_symbol: id, trigger_async_id_symbol: trigger } = internalBinding('symbols');
    let depth = 0;
    queue.setPromiseRejectCallback((event, promise, value) => {
      if (depth++ < 50) { Promise.reject(depth); queue.runMicrotasks(); gc(); }
      if (depth === 60) throw new Error('told');
    });
    for (let i = 0; i < 100; i++) Promise.reject(i).catch(() => {});
    for (const value of weird) for (const other of [value, 1]) {
      const p = new Promise((_, reject) => { setImmediate(() => reject(1)); });
      tryIt(() => { p[id] = value; p[trigger] = other; });
    }
    const hostile = new Promise((_, reject) => { setImmediate(() => reject(2)); });
    Object.defineProperty(hostile, id, { get() { gc(); throw new Error('id'); } });
    const swaps = new Promise((_, reject) => { setImmediate(() => reject(2)); });
    Object.defineProperty(swaps, id, { get() { queue.setPromiseRejectCallback(() => { require('async_hooks').createHook({ before() {} }).enable(); }); gc(); return 7; } });
    swaps[trigger] = 8;
    (function deep() { try { deep(); } catch { Promise.reject(1).catch(() => {}); } })();
    setTimeout(() => process.exit(0), 50);
  },
  // Hooks that look on, thrown from within, with immediates that throw too.
  watched() {
    const hooks = require('async_hooks');
    hooks.executionAsyncResource();
    let seen = 0;
    hooks.createHook({ before() { hooks.executionAsyncResource(); }, after() {} }).enable();
    process.on('uncaughtException', () => { seen++; });
    for (let i = 0; i < 30; i++) setImmediate(() => { hooks.executionAsyncResource(); if (i % 3 === 0) throw new Error('i'); if (i % 3 === 1) process.nextTick(() => { throw new Error('t'); }); });
    setTimeout(() => { process.exit(seen === 20 ? 0 : 9); }, 50);
  },
  endless() {
    // Microtasks and ticks that never end are ended from outside.
    const { Worker: W } = require('worker_threads');
    const sources = [
      'setImmediate(() => { (function on() { queueMicrotask(on); })(); });',
      'setTimeout(() => { (function on() { process.nextTick(on); })(); }, 1);',
      '(function on() { setImmediate(on); })();',
      'setInterval(() => { for (;;); }, 1);',
      'setInterval(() => { throw 1; }, 1); process.on("uncaughtException", () => {});',
      'process.on("unhandledRejection", () => { Promise.reject(1); }); Promise.reject(1);',
      'setImmediate(() => { throw 1; }); process.on("uncaughtException", () => { for (;;); });',
    ];
    let left = sources.length;
    for (const source of sources) {
      const w = new W(source, { eval: true });
      w.on('error', () => {});
      w.on('online', () => setTimeout(() => w.terminate(), 60));
      w.on('exit', () => { if (--left === 0) process.exit(0); });
    }
  },
};

const inWorker = {
  // What native code queued has nowhere to go as the env ends.
  queued() {
    const dns = require('dns');
    for (let i = 0; i < 20; i++) { new dns.Resolver().resolve4('a.invalid', () => {}); dns.lookup('localhost', () => {}); }
    const { PerformanceObserver } = require('perf_hooks');
    new PerformanceObserver(() => {}).observe({ entryTypes: ['gc'] });
    for (let i = 0; i < 20; i++) gc();
    setImmediate(() => {});
    process.nextTick(() => process.exit(0));
  },
  exits() {
    const ways = [() => process.exit(0), () => { throw 1; }, () => process.nextTick(() => process.exit(0)), () => queueMicrotask(() => process.exit(0)), () => { process.on('unhandledRejection', () => process.exit(0)); Promise.reject(1); }];
    const from = [(f) => setImmediate(f), (f) => setTimeout(f, 1), (f) => process.nextTick(f), (f) => queueMicrotask(f)];
    from[workerData.n % 4](ways[workerData.n % 5]);
    setImmediate(() => setImmediate(() => {}));
  },
  bindings() {
    for (const key of ['timers', 'task_queue']) assert.ok(internalBinding(key));
    timers.scheduleTimer(1);
    timers.toggleTimerRef(true);
    timers.toggleImmediateRef(true);
    process.on('exit', () => { setImmediate(() => {}); setTimeout(() => {}, 1); process.nextTick(() => {}); Promise.reject(1); queueMicrotask(() => { throw 1; }); });
    setTimeout(() => process.exit(), 5);
  },
};

if (!isMainThread) {
  inWorker[workerData.name]();
} else if (process.argv[2]) {
  children[process.argv[2]]();
} else {
  (async () => {
    for (const name of Object.keys(children)) {
      const r = spawnSync(process.execPath, [...process.execArgv, __filename, name], { encoding: 'utf8', timeout: 120000 });
      assert.strictEqual(r.status, 0, `${name}: ${r.status} ${r.signal}\n${r.stdout}${r.stderr}`);
    }
    for (let round = 0; round < 20; round++) {
      await Promise.all(Object.keys(inWorker).map((name) => new Promise((done) => {
        const w = new Worker(__filename, { workerData: { name, n: round } });
        w.on('error', () => {});
        w.on('exit', done);
        if (round % 4 === 3) setTimeout(() => w.terminate(), round);
      })));
    }
    await turn();
    console.log('task_queue misuse: ok');
  })();
}
