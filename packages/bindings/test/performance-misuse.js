'use strict';
// The performance binding misused: wrong receivers and arguments (where Node aborts or crashes, this must throw),
// huge histograms, histograms added to themselves, event-loop histograms dropped while they run, closed twice or
// torn down with their worker, observers that re-enter, the shared buffer detached, and memory over many rounds.
// Run with --expose-internals --expose-gc. Prints "performance misuse: ok".
const assert = require('assert');
const { internalBinding } = require('internal/test/binding');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const b = internalBinding('performance');
const H = b.Histogram;

if (!isMainThread) {
  const hs = [];
  for (let i = 0; i < 20; i++) {
    const h = new H(1, 2 ** 40, 1 + (i % 5));
    for (let j = 1; j < 2000; j++) h.record(j * (i + 1));
    hs.push(h);
    const e = b.createELDHistogram(1);
    e.start();
    if (i % 2) e.close();
  }
  const map = new Map();
  hs[3].percentiles(map);
  parentPort.postMessage(map.size);
  if (workerData.spin) { const end = Date.now() + 1000; while (Date.now() < end); }
  return;
}

function throws(fn, check) {
  let error;
  try { fn(); } catch (e) { error = e; }
  assert(error, `expected a throw from ${fn}`);
  if (check) check(error);
  return error;
}
const illegal = (e) => assert(e instanceof TypeError && e.message === 'Illegal invocation', e.stack);
const typeError = (e) => assert(e instanceof TypeError, e.stack);
const rangeError = (e) => assert(e instanceof RangeError && e.code === 'ERR_OUT_OF_RANGE', e.stack);
const rss = () => process.memoryUsage().rss;

const h = new H(1, 1e6, 3);
const e = b.createELDHistogram(10);
const handleProto = Object.getPrototypeOf(Object.getPrototypeOf(e));
const strangers = [{}, [], () => {}, new Proxy({}, {}), Object.create(h), new Map(), 1, 'x', null, undefined,
  Symbol('s'), 1n, b.milestones];

// Every method on objects that are not its own.
const methods = [
  ...Object.getOwnPropertyNames(h).map((k) => h[k]),
  ...Object.getOwnPropertyNames(H.prototype).filter((k) => k !== 'constructor').map((k) => H.prototype[k]),
  ...Object.getOwnPropertyNames(e).map((k) => e[k]),
  ...Object.getOwnPropertyNames(handleProto).filter((k) => k !== 'constructor').map((k) => handleProto[k]),
];
for (const method of methods) {
  for (const stranger of strangers) throws(() => method.call(stranger, 50, new Map()), illegal);
}
// Histogram-only methods on the event-loop histogram, and the reverse.
for (const k of ['record', 'recordDelta']) throws(() => h[k].call(e, 5), illegal);
throws(() => H.prototype.add.call(e, h), illegal);
for (const k of ['start', 'stop']) throws(() => e[k].call(h), illegal);
for (const k of ['close', 'ref', 'unref', 'hasRef']) throws(() => handleProto[k].call(h), illegal);
// Both have the shared ones.
assert.strictEqual(e.count.call(h), h.count());
assert.strictEqual(h.percentile.call(e, 50), e.percentile(50));

// The constructor's arguments.
throws(() => H(1, 10, 1), typeError);
for (const bad of ['1', {}, null, undefined, Symbol('s'), [], true]) {
  throws(() => new H(bad, 10, 3), typeError);
  throws(() => new H(1, bad, 3), typeError);
}
for (const fig of [1.5, -1, -0, 2 ** 32, NaN, '3', 3n, undefined, Infinity]) throws(() => new H(1, 1e6, fig), typeError);
for (const [lo, hi, fig] of [[0, 10, 3], [-5, 10, 3], [1, 10, 0], [1, 10, 6], [6, 10, 3], [1, 1, 1], [2 ** 62, 2 ** 63, 5],
  [NaN, 10, 3], [1, NaN, 3], [Infinity, 10, 3], [1, 10, 2 ** 31], [-1n, 10n, 3],
  [1, 2 ** 63, 3], [4611686018427387904n, 9223372036854775807n, 1], [1, 1e6, 4294967295]]) {
  throws(() => new H(lo, hi, fig), rangeError);
}
// What Node takes: a lossy BigInt keeps its low 64 bits.
assert.strictEqual(new H(2n ** 64n + 1n, 10n, 1).count(), 0);
assert.strictEqual(new H(1.9, 10.5, 1).count(), 0);

// percentile and percentiles.
for (const p of [0, -1, 100.0001, NaN, -Infinity, Infinity]) {
  throws(() => h.percentile(p), rangeError);
  throws(() => h.percentileBigInt(p), rangeError);
}
for (const p of ['50', 50n, undefined, {}, null]) throws(() => h.percentile(p), typeError);
for (const notMap of [{}, new Set(), new WeakMap(), new Proxy(new Map(), {}), [], 1, undefined, null]) {
  throws(() => h.percentiles(notMap), typeError);
  throws(() => h.percentilesBigInt(notMap), typeError);
}
class SubMap extends Map { set() { throw new Error('not called'); } }
const sub = new SubMap();
h.record(5);
h.percentiles(sub);
assert(sub.size > 0);

// record.
for (const v of [0, -1, NaN, Infinity, -Infinity, 2 ** 63, 0n, -1n, 2n ** 63n, -(2n ** 70n)]) throws(() => h.record(v), rangeError);
for (const v of ['5', undefined, null, {}, Symbol('s'), [5]]) throws(() => h.record(v), typeError);

// add.
for (const other of [{}, e, null, undefined, 5, Object.create(h)]) throws(() => h.add(other), typeError);
const self = new H(1, 1e6, 3);
self.record(10);
self.record(1000);
for (let i = 0; i < 70; i++) self.add(self);
self.min(); self.max(); self.mean(); self.stddev(); self.percentile(50); self.percentiles(new Map());
const small = new H(5, 10, 1), wide = new H(1, 2 ** 50, 2);
for (let i = 1; i < 1000; i++) wide.record(i * 1e9);
assert.strictEqual(small.add(wide), 999);
assert.strictEqual(small.count(), 999);

// Huge histograms: 48 MB of counts each, zeroed by the allocator, made and dropped.
const start = rss();
for (let i = 0; i < 40; i++) {
  const big = new H(1, 9223372036854775807n, 5);
  big.record(9223372036854775807n);
  big.record(1);
  if (i % 10 === 0) { big.percentiles(new Map()); big.stddev(); big.add(big); big.reset(); }
  if (i % 5 === 0) globalThis.gc();
}
globalThis.gc();
assert(rss() - start < 600e6, `huge histograms kept ${rss() - start} bytes`);

// Many values.
const many = new H(1, 2 ** 53, 3);
for (let i = 1; i <= 1e6; i++) many.record(i * 37);
assert.strictEqual(many.count(), 1e6);
many.percentiles(new Map());

// The event-loop histogram's constructor, which Node leaves without a callback.
const Interval = e.constructor;
const made = new Interval(5);
made.start(); made.stop(); made.close();
for (const bad of [undefined, '5', {}, 5n, null]) throws(() => new Interval(bad), typeError);
for (const bad of [0, -5, NaN, -Infinity, 0.5]) throws(() => new Interval(bad), rangeError);
new Interval(2 ** 31).start();
new Interval(2 ** 40);
new handleProto.constructor();
throws(() => b.createELDHistogram('10'), typeError);
throws(() => b.createELDHistogram(0), rangeError);

// Dropped while running, closed twice, used after closing.
for (let round = 0; round < 5; round++) {
  for (let i = 0; i < 400; i++) {
    const x = b.createELDHistogram(1 + (i % 3));
    if (i % 2) x.start();
    if (i % 3 === 0) { x.close(); x.close(() => assert.fail('a second close')); }
    if (i % 5 === 0) x.ref();
    if (i % 7 === 0) x.start(true);
  }
  globalThis.gc();
}

// The observer function: re-entered, throwing, replaced; and the shared buffer detached under it all.
const o = b.observerCounts;
const NET = b.constants.NODE_PERFORMANCE_ENTRY_TYPE_NET;
let depth = 0;
b.setupObservers(() => { if (++depth < 50) b.notify('net', {}); });
o[NET] = 1;
b.notify('net', {});
assert.strictEqual(depth, 50);
b.setupObservers(() => { throw new Error('observer'); });
throws(() => b.notify('net', {}), (err) => assert.strictEqual(err.message, 'observer'));
for (const bad of [undefined, {}, 5, 'f', null]) throws(() => b.setupObservers(bad), typeError);
o[NET] = 0xffffffff;
b.setupObservers(() => {});
b.notify('net', {});
o[NET] = 0;

// Memory over many small rounds, with a turn of the loop after each for the close callbacks: until its callback, a
// closing handle keeps its object, as in Node, and an event-loop histogram's counts are 368 KB.
async function rounds() {
  const turn = () => new Promise((resolve) => setTimeout(resolve, 1));
  let before;
  for (let round = 0; round < 30; round++) {
    for (let i = 0; i < 500; i++) {
      const s = new H(1, 1000, 1);
      s.record(5);
      s.percentiles(new Map());
      b.createELDHistogram(5).close();
      if (i % 2) b.createELDHistogram(5).start();
    }
    await turn();
    globalThis.gc();
    await turn();
    if (round === 9) before = rss();
  }
  assert(rss() - before < 100e6, `rounds kept ${rss() - before} bytes`);
}

const finish = () => {
  // Detached: marks and observer counts go nowhere, and nothing reads freed memory.
  structuredClone(b.milestones.buffer, { transfer: [b.milestones.buffer] });
  assert.strictEqual(b.milestones.length, 0);
  b.markBootstrapComplete();
  b.notify('net', {});
  b.now();
  performance.now();
  globalThis.gc();
  console.log('performance misuse: ok');
};

// Workers that make histograms and running timers, then end, are terminated, or are torn down while they spin.
let left = 16;
const timer = b.createELDHistogram(1);
timer.start();
for (let i = 0; i < 16; i++) {
  const w = new Worker(__filename, { workerData: { spin: i % 4 === 3 } });
  w.on('message', (size) => assert(size > 0));
  if (i % 2) setTimeout(() => w.terminate(), i * 7);
  w.on('error', (err) => assert.fail(err));
  w.on('exit', () => {
    if (--left > 0) return;
    timer.stop();
    assert(timer.count() > 0);
    rounds().then(finish);
  });
}
