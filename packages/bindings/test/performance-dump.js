'use strict';
// The performance binding, as Node 24 gives it: printed so that two builds can be diffed. Times are printed as the
// relations Node's tests check, not as values. Left out: what makes Node abort (a CHECK on a wrong argument, a
// percentile out of (0, 100], a method on another object), the event-loop histogram's AsyncWrap methods, and the
// `prototype` and `arguments` of functions, which N-API makes as plain functions.
const { internalBinding } = require('internal/test/binding');
const { Worker, isMainThread, parentPort } = require('worker_threads');
const perf = require('perf_hooks');
const b = internalBinding('performance');
const out = (...a) => console.log(a.map((x) => typeof x === 'string' ? x
  : JSON.stringify(x, (k, v) => typeof v === 'bigint' ? `${v}n` : v)).join(' '));
const c = b.constants;

if (!isMainThread) {
  const m = b.milestones;
  parentPort.postMessage({
    timeOrigin: performance.timeOrigin,
    nodeStart: m[c.NODE_PERFORMANCE_MILESTONE_NODE_START],
    v8Start: m[c.NODE_PERFORMANCE_MILESTONE_V8_START],
    environment: m[c.NODE_PERFORMANCE_MILESTONE_ENVIRONMENT],
    bootstrap: m[c.NODE_PERFORMANCE_MILESTONE_BOOTSTRAP_COMPLETE],
    loopStart: m[c.NODE_PERFORMANCE_MILESTONE_LOOP_START],
    own: Object.getOwnPropertyNames(new b.Histogram(1, 10, 1)),
  });
  return;
}

const desc = (o, k) => {
  const d = Object.getOwnPropertyDescriptor(o, k);
  return d && [typeof d.value, d.writable, d.enumerable, d.configurable].join(',');
};

// Shape.
out('keys', Object.keys(b));
out('all', Object.getOwnPropertyNames(b));
for (const k of Object.getOwnPropertyNames(b)) out('desc', k, desc(b, k));
for (const k of Object.getOwnPropertyNames(b)) {
  if (typeof b[k] === 'function') out('fn', k, b[k].name, b[k].length);
}
out('constants', Object.getOwnPropertyNames(c).map((k) => `${k}=${c[k]}:${desc(c, k)}`));
const m = b.milestones, o = b.observerCounts;
out('milestones', m.constructor.name, m.length, m.byteOffset, m.buffer.byteLength);
out('observerCounts', o.constructor.name, o.length, o.byteOffset, o.buffer === m.buffer, Array.from(o));

// Milestones, as Node's tests check them.
const M = (name) => m[c[`NODE_PERFORMANCE_MILESTONE_${name}`]];
out('timeOrigin', M('TIME_ORIGIN') > 0, Math.abs(M('TIME_ORIGIN_TIMESTAMP') / 1e3 - performance.timeOrigin) < 1,
    Math.abs(performance.timeOrigin + performance.now() - Date.now()) < 50);
out('order', M('NODE_START') > M('TIME_ORIGIN'), M('V8_START') > M('NODE_START'), M('ENVIRONMENT') > M('V8_START'),
    M('BOOTSTRAP_COMPLETE') > M('ENVIRONMENT'), M('LOOP_START'), M('LOOP_EXIT'));
const t = perf.performance.nodeTiming;
out('nodeTiming', t.name, t.entryType, t.startTime, t.nodeStart > 0, t.v8Start > t.nodeStart,
    t.environment > t.v8Start, t.bootstrapComplete > t.environment, t.loopStart, t.loopExit, t.idleTime);
out('uptime', Math.abs(Date.now() - performance.timeOrigin - process.uptime() * 1000 - t.nodeStart) < 50);
const metrics = b.uvMetricsInfo();
out('uvMetricsInfo', Array.isArray(metrics), metrics.length, metrics.every(Number.isInteger));
out('now', typeof b.now(), b.now() > 0, b.now() <= b.now(), typeof b.loopIdleTime(), b.loopIdleTime() >= 0);
out('elu', JSON.stringify(perf.performance.eventLoopUtilization()));

// Histogram.
const H = b.Histogram;
out('class', H.name, H.length, desc(H, 'prototype'), Object.getPrototypeOf(H.prototype) === Object.prototype);
out('proto', Object.getOwnPropertyNames(H.prototype), desc(H.prototype, 'constructor'), desc(H.prototype, 'add'));
const h1 = new H(1, 100, 3), h2 = new H(1, 100, 3);
out('own', Object.getOwnPropertyNames(h1), desc(h1, 'count'), h1.count === h2.count, h1.record === h2.record);
for (const k of Object.getOwnPropertyNames(h1)) out('method', k, h1[k].name, h1[k].length);
for (const k of Object.getOwnPropertyNames(H.prototype)) out('protomethod', k, H.prototype[k].name, H.prototype[k].length);

function show(label, h) {
  const map = new Map(), big = new Map();
  h.percentiles(map);
  h.percentilesBigInt(big);
  out(label, h.count(), h.countBigInt(), h.exceeds(), h.exceedsBigInt(), h.min(), h.minBigInt(), h.max(),
      h.maxBigInt(), h.mean(), h.stddev());
  out(label, 'pct', [0.001, 1, 25, 50, 75, 90, 99, 99.9, 99.999, 100].map((p) => [h.percentile(p), h.percentileBigInt(p)]));
  out(label, 'map', [...map], [...big]);
}

let seed = 12345;
const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
const configs = [
  [1, 100, 3], [1, 2, 1], [1, 1e6, 1], [1, 1e6, 2], [1, 1e6, 3], [1, 1e6, 4], [1, 1e6, 5],
  [1000, Number.MAX_SAFE_INTEGER, 3], [1, 2 ** 53, 5], [7, 1e9, 2], [2 ** 30, 2 ** 52, 3],
  [1n, 9223372036854775807n, 3], [1n, 9223372036854775807n, 5], [3, 7, 1], [1, 2 ** 40, 1],
];
for (const [lo, hi, fig] of configs) {
  const h = new H(lo, hi, fig);
  show(`empty ${lo}..${hi}/${fig}`, h);
  for (let i = 0; i < 2000; i++) {
    const r = next();
    h.record(1 + (i % 3 === 0 ? r : i % 3 === 1 ? r % 1000 : r * 977) % Math.min(Number(hi) * 2, 2 ** 53));
  }
  h.record(BigInt(lo));
  h.record(hi);
  show(`filled ${lo}..${hi}/${fig}`, h);
}

// record: what it takes and what it refuses.
const r = new H(1, 1000, 3);
for (const v of [1, 1.9, 1000, 1001, 5n, 999999999n, 2 ** 31, 0, -1, NaN, Infinity, -Infinity, 2 ** 63, 2 ** 64, 0n,
  -3n, 2n ** 63n, 2n ** 64n, 2n ** 63n - 1n, 0.5, 1e300]) {
  try { r.record(v); out('record', String(v), r.count(), r.exceeds()); } catch (e) {
    out('record', String(v), e.name, e.code, e.message);
  }
}
show('recorded', r);

// add: counts, exceeds, what does not fit, and a histogram added to itself.
const a = new H(1, 1000, 3), z = new H(1, 1e9, 3);
for (let i = 1; i < 500; i++) { a.record(i * 3); z.record(i * 7919); }
out('add', z.add(a), a.add(z));
show('added', a);
out('self', a.add(a));
show('self', a);
r.reset();
show('reset', r);
out('add other', a.add(new H(5, 10, 1)));

// recordDelta: nothing the first time.
const d = new H(1, 1e12, 3);
d.recordDelta(); out('delta', d.count());
d.recordDelta(); d.recordDelta(); out('delta', d.count(), d.min() > 0);
d.reset(); d.recordDelta(); out('delta reset', d.count());

// Map.prototype.set as bootstrap saw it, whatever the program has done since.
const setOriginal = Map.prototype.set;
Map.prototype.set = function() { throw new Error('patched'); };
const pm = new Map();
a.percentiles(pm);
Map.prototype.set = setOriginal;
out('patched set', pm.size > 0);

// The public API.
const ph = perf.createHistogram({ lowest: 1, highest: 1e6, figures: 3 });
for (let i = 1; i <= 100; i++) ph.record(i * i);
out('createHistogram', ph.count, ph.min, ph.max, ph.mean, ph.stddev, ph.exceeds, ph.percentile(50),
    [...ph.percentiles], ph.countBigInt, ph.minBigInt);
out('json', JSON.stringify(ph.toJSON()));
const th = perf.createHistogram();
const timed = perf.performance.timerify(function work(n) { let s = 0; for (let i = 0; i < n; i++) s += i; return s; },
  { histogram: th });
timed(1000); timed(10);
out('timerify', th.count, th.min > 0, th.exceeds);

// The event-loop histogram.
const e = b.createELDHistogram(10);
const chain = [];
for (let p = Object.getPrototypeOf(e); p !== null && chain.length < 2; p = Object.getPrototypeOf(p)) {
  chain.push([Object.getOwnPropertyNames(p), p.constructor.name, desc(p, 'constructor')]);
}
out('eld', Object.getOwnPropertyNames(e), e.count === h1.count, e.constructor.name, chain);
const e2 = b.createELDHistogram(5);
out('eld shared', e.count === e2.count, e.start === e2.start);
for (const k of Object.getOwnPropertyNames(e)) out('eldmethod', k, e[k].name, e[k].length);
out('eld new', e.count(), e.min(), e.max(), e.mean(), e.hasRef(), e.start(), e.hasRef(), e.stop());
out('eld ref', e.ref(), e.hasRef(), e.unref(), e.hasRef());
out('eld methods across', h1.count.call(e), e.count.call(h1));

const mon = perf.monitorEventLoopDelay({ resolution: 10 });
mon.enable();
e.start();
const until = Date.now() + 200;
const spin = () => {
  if (Date.now() < until) { setTimeout(spin, 2); return; }
  e.stop();
  mon.disable();
  out('eld ran', e.count() > 3, e.min() > 5e6, e.max() >= e.min(), e.mean() > 5e6, e.exceeds(), e.percentile(50) > 5e6);
  out('monitor', mon.count > 3, mon.min > 5e6, mon.exceeds, typeof mon.percentiles.get(100));
  const n = e.count();
  e.start(true);
  out('eld reset', e.count() <= 1, n > 0);
  e.stop();
  e.close(function() {
    out('closed', this === e, arguments.length, e.hasRef(), e.close(), e.ref(), e.unref());
    later();
  });
  out('closing', e.hasRef(), e.ref(), e.hasRef(), e.unref(), e.hasRef(), e.start(), e.stop(), e.close());
};
setTimeout(spin, 2);

function later() {
  const t2 = perf.performance.nodeTiming;
  out('loop', t2.loopStart >= t2.bootstrapComplete, t2.loopExit, t2.idleTime >= 0);
  const after = b.uvMetricsInfo();
  out('uvMetricsInfo later', after[0] > 0, after[1] > 0, after.every(Number.isInteger));

  // notify and setupObservers, last: they take the place of lib's observer function.
  const calls = [];
  b.setupObservers(function(...args) { calls.push([args.length, args[0], this === undefined || this === globalThis]); });
  const entry = { x: 1 };
  b.notify('net', entry);
  o[c.NODE_PERFORMANCE_ENTRY_TYPE_NET]++;
  b.notify('net', entry);
  b.notify('bogus', entry);
  b.notify({ toString() { return 'net'; } }, entry);
  try { b.notify(Symbol('s'), entry); } catch (err) { out('notify symbol', err.name); }
  o[c.NODE_PERFORMANCE_ENTRY_TYPE_NET]--;
  out('notify', calls);
  out('gc tracking', b.installGarbageCollectionTracking(), b.removeGarbageCollectionTracking());

  const w = new Worker(__filename);
  w.on('message', (msg) => {
    out('worker', msg.timeOrigin === performance.timeOrigin, msg.nodeStart === M('NODE_START'),
        msg.v8Start === M('V8_START'), msg.environment > M('ENVIRONMENT'), msg.bootstrap > msg.environment,
        msg.own);
  });
  w.on('exit', (code) => out('worker exit', code));
}

process.on('exit', () => {
  const t3 = perf.performance.nodeTiming;
  out('exit', t3.loopExit > 0, t3.loopExit >= t3.loopStart, M('LOOP_EXIT') > M('LOOP_START'));
  // An env's time starts with the env, so it is past 0 by the time that JavaScript asks for it, first in a new process too.
  for (const inside of ['', 'new (require("worker_threads").Worker)(code, { eval: true });']) {
    const code = 'const now = require("internal/test/binding").internalBinding("timers").getLibuvNow(); console.log("time", now > 0, now < 60000);';
    const run = inside ? `const code = ${JSON.stringify(code)}; ${inside}` : code;
    const r = require('child_process').spawnSync(process.execPath, ['--no-warnings', '--expose-internals', '-e', run], { encoding: 'utf8' });
    out(inside ? 'time in a worker' : 'time in a process', r.stdout.trim(), r.stderr, r.status);
  }
});
