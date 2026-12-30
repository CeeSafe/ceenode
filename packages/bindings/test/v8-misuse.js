'use strict';
// What a program could do to internalBinding('v8'), 'heap_utils' and 'serdes', and to v8.queryObjects(): call everything with
// anything and on anything, let objects go while V8 has their addresses, take memory that is being read, and throw or
// come back in from within the hooks and the streams. Run with --expose-internals --expose-gc. Prints "v8 misuse: ok".
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const v8 = require('v8');
const { spawnSync } = require('child_process');
const { Worker } = require('worker_threads');
const { PerformanceObserver } = require('perf_hooks');
const { internalBinding } = require('internal/test/binding');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ceenode-v8-'));
process.chdir(dir);
const binding = internalBinding('v8');
const heap = internalBinding('heap_utils');
const { Serializer, Deserializer } = internalBinding('serdes');
const performance = internalBinding('performance');
const tryIt = (fn) => { try { return fn(); } catch { /* as it may */ } };
const weird = [undefined, null, 0, -1, 1.5, NaN, 2 ** 32, '', 'x', 'a\0b', Symbol('s'), 10n, {}, [], () => {}, Object.create(null), Buffer.alloc(0), Buffer.alloc(3), new ArrayBuffer(2), new Proxy({}, { get() { throw new Error('read'); }, getPrototypeOf() { throw new Error('proto'); } }), { toString() { throw new Error('text'); }, valueOf() { throw new Error('value'); } }];

const flags = (value) => ArrayBuffer.isView(value) && value.length === 2;

// Everything with anything. What is limited to one flag's text or a count of snapshots is left out for the good ones.
for (const [name, object] of [['v8', binding], ['heap', heap]]) {
  for (const key of Object.keys(object)) {
    if (typeof object[key] !== 'function') continue;
    if (key === 'setHeapSnapshotNearHeapLimit') { for (const value of [undefined, 0, -1, 'x', {}, 1.5]) assert.throws(() => object[key](value)); continue; }
    for (const value of weird) {
      if (key === 'setFlagsFromString' && typeof value === 'string') continue;
      for (const receiver of [object, undefined, value]) for (const args of [[], [value], [value, value], [new Uint8Array(2), value], [value, new Uint8Array(2)]]) {
        if (name === 'heap' && flags(args[1])) continue;
        if (name === 'heap' && flags(args[0]) && receiver !== object) continue;
        tryIt(() => Reflect.apply(object[key], receiver, args));
      }
    }
    tryIt(() => new object[key]());
  }
}
for (const text of ['', 'x', '--\0', '\ud800', 'x'.repeat(1e5), '--stack-size', '--no-']) tryIt(() => binding.setFlagsFromString(text));

// The numbers' arrays, taken away.
for (const [name, fill] of [['heapStatisticsBuffer', () => binding.updateHeapStatisticsBuffer()], ['heapCodeStatisticsBuffer', () => binding.updateHeapCodeStatisticsBuffer()], ['heapSpaceStatisticsBuffer', () => binding.updateHeapSpaceStatisticsBuffer(0)]]) {
  gc();
  fill();
  if (name !== 'heapSpaceStatisticsBuffer') assert(binding[name].some((n) => n > 0));
  structuredClone(binding[name].buffer, { transfer: [binding[name].buffer] });
  tryIt(fill);
  assert.strictEqual(binding[name].length, 0);
}

// Profilers that run as they are let go of, and those that are never stopped.
const churn = () => { for (let i = 0; i < 4; i++) { const p = new binding.GCProfiler(); p.start(); if (i % 2) p.start(); } };
for (let i = 0; i < 20; i++) { churn(); gc(); }
for (const key of ['start', 'stop']) for (const value of weird) assert.throws(() => Reflect.apply(binding.GCProfiler.prototype[key], value, []));
assert.throws(() => binding.GCProfiler());
globalThis.left = new binding.GCProfiler(); left.start();
// The calls above began some.
for (let id = 0; id < 1000; id++) tryIt(() => binding.stopCpuProfile(id));
const ids = []; for (let i = 0; i < 30; i++) ids.push(binding.startCpuProfile());
for (const id of ids.slice(5).reverse()) JSON.parse(binding.stopCpuProfile(id));
assert.throws(() => binding.stopCpuProfile(ids[10]), { code: 'ERR_CPU_PROFILE_NOT_STARTED' });

// Entries of collections: the watch put on twice, taken off twice, and off while an entry waits.
for (let i = 0; i < 10; i++) { performance.installGarbageCollectionTracking(); performance.installGarbageCollectionTracking(); gc(); performance.removeGarbageCollectionTracking(); performance.removeGarbageCollectionTracking(); }
const observer = new PerformanceObserver(() => { gc(); });
observer.observe({ entryTypes: ['gc'] });
gc();
setTimeout(() => observer.disconnect(), 20);

// Objects by a prototype that is odd.
for (const value of [Object.prototype, Function.prototype, new Proxy({}, {}), globalThis, null, 5]) { function Odd() {} Odd.prototype = value; v8.queryObjects(Odd, { format: 'count' }); }

// Streams: closed, read twice, let go of, and their listeners throwing.
for (let i = 0; i < 3; i++) heap.createHeapSnapshotStream(new Uint8Array(2));
gc();
const raw = heap.createHeapSnapshotStream(new Uint8Array([1, 1]));
for (const key of Object.keys(Object.getPrototypeOf(Object.getPrototypeOf(raw)))) if (key !== 'readStart') for (const value of weird) tryIt(() => raw[key](value, value));
tryIt(() => new raw.constructor().readStart());
{
  const { streamBaseState, kReadBytesOrError } = internalBinding('stream_wrap');
  const stream = heap.createHeapSnapshotStream(new Uint8Array(2));
  let reads = 0;
  stream.onread = () => { reads++; if (streamBaseState[kReadBytesOrError] > 0) { stream.readStart(); gc(); } };
  stream.readStart();
  assert(reads > 2);
  const throwing = heap.createHeapSnapshotStream(new Uint8Array(2));
  throwing.onread = () => { throw new Error('mine'); };
  const seen = [];
  process.setUncaughtExceptionCaptureCallback((e) => seen.push(e.message));
  tryIt(() => throwing.readStart());
  tryIt(() => throwing.readStart());
  process.setUncaughtExceptionCaptureCallback(null);
  assert(seen.length === 0 || seen.every((m) => m === 'mine'));
}
const half = v8.getHeapSnapshot();
half.once('data', () => half.destroy());

// Serializers.
for (const C of [Serializer, Deserializer]) {
  for (const key of Object.keys(C.prototype).filter((name) => name !== '_getDataCloneError')) {
    for (const value of weird) {
      assert.throws(() => Reflect.apply(C.prototype[key], value, [value, value]));
      if (key === '_readRawBytes' || C === Serializer) tryIt(() => new C(Buffer.alloc(9))[key](value, value));
      tryIt(() => new C(Buffer.alloc(9))[key](value, value));
    }
    tryIt(() => Reflect.apply(C.prototype[key], new (C === Serializer ? Deserializer : Serializer)(Buffer.alloc(1)), [1, 1]));
  }
  for (const value of weird) tryIt(() => new C(value));
  assert.throws(() => C.call(new C(Buffer.alloc(1)), Buffer.alloc(1)));
  tryIt(() => Reflect.construct(C, [Buffer.alloc(1)], Object));
}
const port = new (internalBinding('messaging').MessageChannel)().port1;
// Within the hooks: releasing, writing on, serializing with the same one, throwing, letting go.
for (const act of [(s) => s.releaseBuffer(), (s) => s.writeValue({ a: 1 }), (s) => { for (let i = 0; i < 1e4; i++) s.writeDouble(i); }, () => { throw null; }, () => gc(), (s) => s.writeRawBytes(Buffer.alloc(1 << 20)), (s) => { delete s._writeHostObject; }, (s) => s.writeHeader()]) {
  const s = new Serializer();
  s._writeHostObject = function() { act(this); };
  tryIt(() => s.writeValue([port, port, { port }]));
  tryIt(() => s.releaseBuffer());
  const e = new Serializer();
  e._getDataCloneError = function(message) { act(this); return message; };
  tryIt(() => e.writeValue([1, () => {}]));
  tryIt(() => e.releaseBuffer());
  const b = new Serializer();
  b._getSharedArrayBufferId = function() { act(this); return 1; };
  tryIt(() => b.writeValue([new SharedArrayBuffer(1), new SharedArrayBuffer(2)]));
  tryIt(() => b.releaseBuffer());
}
{
  let depth = 0;
  const s = new Serializer();
  s._writeHostObject = function() { if (depth++ < 200) this.writeValue([port]); };
  tryIt(() => s.writeValue(port));
  s.releaseBuffer();
  const nested = { get deeper() { return depth++ < 5000 ? nested : 1; } };
  tryIt(() => s.writeValue(nested));
}
for (const hook of [() => { gc(); return {}; }, function() { return this.readValue(); }, function() { this.readUint32(); return {}; }, () => { throw undefined; }, () => new Proxy({}, {})]) {
  const d = new Deserializer(Buffer.from('ff0f6f22016122015c5c5c5c7b00', 'hex'));
  d._readHostObject = hook;
  tryIt(() => d.readHeader()); tryIt(() => d.readValue()); tryIt(() => d.readValue());
}
// Memory that goes while it is read: detached, shrunk, shared, and of a view that nobody holds.
const text = v8.serialize({ a: 'x'.repeat(1 << 16), b: [1, 2, 3] });
{
  const copy = new Uint8Array(text); const d = new Deserializer(copy);
  structuredClone(copy.buffer, { transfer: [copy.buffer] });
  gc();
  assert(d.readHeader()); assert.strictEqual(d.readValue().a.length, 1 << 16);
  const growing = new ArrayBuffer(text.length, { maxByteLength: 1 << 24 }); new Uint8Array(growing).set(text);
  const r = new Deserializer(new Uint8Array(growing)); growing.resize(0);
  assert(r.readHeader()); assert.strictEqual(r.readValue().a.length, 1 << 16);
  const shared = new SharedArrayBuffer(text.length); new Uint8Array(shared).set(text);
  const h = new Deserializer(new Uint8Array(shared)); assert(h.readHeader()); h.readValue();
  const lonely = (() => { const own = new Deserializer(new Uint8Array(text)); own.buffer = null; return own; })();
  gc(); gc();
  assert(lonely.readHeader()); assert.strictEqual(lonely.readValue().b[2], 3);
}
// Bytes of any kind.
let seed = 12345; const random = () => (seed = (seed * 1103515245 + 12345) >>> 0) >>> 16;
const good = v8.serialize([{ a: 1, m: new Map([[1, 2]]), s: new Set([1]), d: new Date(0), r: /x/g, t: new Uint8Array(9), n: 5n, w: 'жж' }]);
for (let i = 0; i < 20000; i++) {
  const bytes = Buffer.from(good); for (let j = random() % 4; j >= 0; j--) bytes[2 + random() % (bytes.length - 2)] = random();
  tryIt(() => v8.deserialize(bytes));
  const d = new Deserializer(bytes.subarray(0, random() % bytes.length));
  tryIt(() => d.readHeader()); tryIt(() => d.readDouble()); tryIt(() => d._readRawBytes(random())); tryIt(() => d.readUint64()); tryIt(() => d.readValue());
}
// What is not given back.
const before = process.memoryUsage.rss();
for (let i = 0; i < 300; i++) { const s = new Serializer(); s.writeRawBytes(Buffer.alloc(1 << 20)); if (i % 2) s.releaseBuffer(); if (i % 20 === 0) gc(); }
gc();
assert(process.memoryUsage.rss() - before < 200 << 20, 'serializers keep their memory');
// Nor by many that a loop makes and lets go of before the event loop turns.
{
  let most = 0;
  for (let i = 0; i < 400; i++) { const d = new Deserializer(new Uint8Array(4 << 20).fill(1)); d.readUint32(); if (i % 20 === 0) { gc(); most = Math.max(most, process.memoryUsage.rss() - before); } }
  assert(most < 600 << 20, `deserializers keep their memory: ${most}`);
}

// The heap that fills: with a profiler and an observer on, and snapshots that cannot be written.
const run = (flags, code) => spawnSync(process.execPath, [...flags, '-e', code], { encoding: 'utf8', timeout: 120000, cwd: dir });
const fill = 'const all = []; while (true) all.push(new Array(1000).fill({}).map(() => ({ x: Math.random() })));';
const out = run(['--max-old-space-size=40', '--heapsnapshot-near-heap-limit=1', '--diagnostic-dir=/nowhere/at/all'], `new (require('v8').GCProfiler)().start(); new (require('perf_hooks').PerformanceObserver)(() => {}).observe({ entryTypes: ['gc'] }); ${fill}`);
assert.match(out.stderr, /Failed to write snapshot to \/nowhere\/at\/all\/Heap\./);
assert.match(out.stderr, /heap out of memory/);
// Ends: with all of it on, in the process and in workers that are stopped at any point.
const on = `const v8 = require('v8'); v8.setHeapSnapshotNearHeapLimit(1); const p = new v8.GCProfiler(); p.start(); v8.startCpuProfile(); new (require('perf_hooks').PerformanceObserver)(() => {}).observe({ entryTypes: ['gc'] }); globalThis.s = v8.getHeapSnapshot(); globalThis.d = new v8.Serializer(); for (let i = 0; i < 1e5; i++) globalThis.x = new Array(20);`;
for (const end of ['', 'process.exit(0)', 'process.reallyExit(0)']) { const { status, signal, stderr } = run([], on + end); assert.strictEqual(status, 0, `${end}: ${signal} ${stderr}`); }
let live = 6;
for (let i = 0; i < 6; i++) {
  const worker = new Worker(on + (i % 2 ? 'while (true) globalThis.x = new Array(20);' : ''), { eval: true });
  worker.on('error', (e) => { throw e; });
  if (i % 2) worker.on('online', () => setTimeout(() => worker.terminate(), i * 15));
  worker.on('exit', () => {
    if (--live) return;
    process.chdir('/');
    fs.rmSync(dir, { recursive: true });
    console.log('v8 misuse: ok');
  });
}
