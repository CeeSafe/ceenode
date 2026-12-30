'use strict';
// What a program could do to internalBinding('util') and internalBinding('errors'): call everything with anything and on
// anything, from proxies' traps and getters that throw or end the process, and set functions of its own where lib/ sets
// its own, in the main thread and in workers. Run with --expose-internals --expose-gc. Prints "util misuse: ok".
const assert = require('assert');
const { spawnSync } = require('child_process');
const { Worker, isMainThread, workerData } = require('worker_threads');
const { internalBinding } = require('internal/test/binding');
const util = internalBinding('util');
const errors = internalBinding('errors');
const tryIt = (fn) => { try { return fn(); } catch { /* as it may */ } };
const boom = () => { throw new Error('boom'); };
const all = new Proxy({}, { get: (t, k) => (k === 'then' ? undefined : boom), });
const hostile = new Proxy(function() {}, all);
const weird = [undefined, null, 0, -1, 1.5, NaN, Infinity, 2 ** 31, 2 ** 53, -(2 ** 63), '', 'util', 'x'.repeat(70000), '\ud800', Symbol('s'), 10n, {}, [], [1, , 'a'], Object.create(null), true, boom, hostile, Object.freeze({}), new Uint8Array(3), new Map([[1, 2]]).entries(),
  new Proxy([], all), { valueOf: boom, toString: boom }, { get length() { return boom(); } }, new Proxy({}, { ownKeys() { gc(); return ['a', 'a']; } }), Promise.resolve(1), new DataView(new ArrayBuffer(1)), new WeakMap(), process, globalThis];
const ends = new Set(['triggerUncaughtException', 'sleep', 'setPrepareStackTraceCallback', 'setGetSourceMapErrorSource', 'setMaybeCacheGeneratedSourceMap', 'setEnhanceStackForFatalException', 'constructSharedArrayBuffer']);

// Each in a process of its own.
const children = {
  anything() {
    for (const object of [util, errors]) for (const key of Object.keys(object)) {
      if (typeof object[key] !== 'function' || ends.has(key)) continue;
      for (const value of weird) for (const receiver of [object, undefined, value]) for (const args of [[], [value], [value, value], [value, value, value], [{}, value, value], [{}, 'util', value], [{}, value, ['a']], [value, 'util', ['inspect']], [new Map([[1, 2]]), value], [new Proxy({}, {}), value]]) tryIt(() => Reflect.apply(object[key], receiver, args));
      tryIt(() => new object[key](Symbol('s')));
    }
  },
  refused() {
    for (const key of ['setPrepareStackTraceCallback', 'setGetSourceMapErrorSource', 'setMaybeCacheGeneratedSourceMap', 'setEnhanceStackForFatalException']) for (const value of [undefined, null, 1, {}, 'f', []]) assert.throws(() => errors[key](value, value), { code: 'ERR_INVALID_ARG_TYPE' });
    for (const value of [undefined, 1, 'true', {}]) assert.throws(() => errors.setSourceMapsEnabled(value), { code: 'ERR_INVALID_ARG_TYPE' });
    for (const args of [[], [1, 'util', ['a']], [{}, 1, ['a']], [{}, 'util', 'a'], [{}, 'util', [1]], [{}, 'util', {}]]) assert.throws(() => util.defineLazyProperties(...args), { code: 'ERR_INVALID_ARG_TYPE' });
    for (const value of [undefined, null, 'x', {}, NaN, -5]) tryIt(() => util.sleep(value));
  },
  lazy() {
    const target = {};
    util.defineLazyProperties(target, 'util', Array.from({ length: 5000 }, (_, i) => `key${i}`)); gc();
    for (const key in target) assert.strictEqual(target[key], undefined);
    const keys = ['inspect']; keys.length = 100000; tryIt(() => util.defineLazyProperties({}, 'util', keys));
    tryIt(() => util.defineLazyProperties({}, 'util', new Proxy(['format', 'inspect'], { get(t, k) { gc(); t.length = 0; return t[k]; } })));
    let held = {}; util.defineLazyProperties(held, 'internal/util/colors', ['blue']); const under = Object.create(held); held = null; gc(); assert.strictEqual(typeof under.blue, 'string');
    // Asked for from many contexts, and for a value whose module throws as it loads.
    const context = require('vm').createContext({}); const far = {}; util.defineLazyProperties(far, 'util', ['format']); context.far = far; assert.strictEqual(require('vm').runInContext('typeof far.format', context), 'function');
    for (let i = 0; i < 3; i++) { const o = {}; util.defineLazyProperties(o, 'no/such', ['x']); assert.throws(() => o.x); }
  },
  frames() {
    const sites = (n) => (n === 0 ? util.getCallSites(200) : sites(n - 1));
    assert(sites(190).length > 100); (function deep() { try { deep(); } catch { tryIt(() => util.getCallSites(200)); tryIt(() => util.isInsideNodeModules(200)); tryIt(() => util.getCallerLocation()); } })();
    Error.prepareStackTrace = boom; Error.stackTraceLimit = 0; assert(util.getCallSites(3).length === 3); assert(util.getCallerLocation() !== null);
  },
  prepareThrows() { errors.setPrepareStackTraceCallback(boom); tryIt(() => new Error('x').stack); tryIt(() => { null.x; }); errors.setPrepareStackTraceCallback(() => { gc(); return new Error('again').stack; }); tryIt(() => new Error('x').stack); },
  prepareExits() { errors.setPrepareStackTraceCallback(() => process.exit(0)); void new Error('x').stack; },
  mapsThrow() { errors.setSourceMapsEnabled(true); errors.setGetSourceMapErrorSource(boom); process.on('exit', () => { process.exitCode = 0; }); throw new Error('x'); },
  mapsExit() { errors.setSourceMapsEnabled(true); errors.setGetSourceMapErrorSource(() => process.reallyExit(0)); throw new Error('x'); },
  mapsWeird() { errors.setSourceMapsEnabled(true); for (const value of weird) { errors.setGetSourceMapErrorSource(() => value); tryIt(() => errors.getErrorSourcePositions(new Error('x'))); process.once('uncaughtException', () => {}); errors.triggerUncaughtException(new Error('y'), false); } },
  enhanceThrows() { errors.setEnhanceStackForFatalException(boom, boom); process.on('exit', () => { process.exitCode = 0; }); throw new Error('x'); },
  enhanceExits() { errors.setEnhanceStackForFatalException(() => process.reallyExit(0), boom); throw new Error('x'); },
  enhanceAgain() { let n = 0; errors.setEnhanceStackForFatalException(() => { if (n++ < 50) errors.triggerUncaughtException(new Error('in it'), false); }, () => Symbol('s')); process.on('exit', () => { process.exitCode = 0; }); throw new Error('x'); },
  trigger() { process.on('uncaughtException', () => { gc(); }); for (const value of weird) for (const flag of weird) tryIt(() => errors.triggerUncaughtException(value, flag)); setImmediate(() => { throw hostile; }); },
  triggerDeep() { let n = 0; process.on('uncaughtException', () => { if (n++ < 3000) errors.triggerUncaughtException(new Error('more'), false); }); errors.triggerUncaughtException(new Error('x'), false); },
  hostileEnd() { process.on('exit', () => { process.exitCode = 0; }); throw hostile; },
  exitCodeThrows() { process._fatalException = () => { Object.defineProperty(process, 'exitCode', { get: boom }); return false; }; process.on('exit', boom); throw new Error('x'); },
  noProcess() { const real = process; delete globalThis.process; globalThis.process = undefined; real.on('exit', () => {}); throw new Error('x'); },
  shared() { for (const size of [NaN, -1, 2 ** 53, 2 ** 40, 1e300]) tryIt(() => util.constructSharedArrayBuffer(size)); for (let i = 0; i < 200; i++) util.constructSharedArrayBuffer(1 << 20); gc(); util.sleep(1); },
  toggle() { const { buffer } = util.shouldAbortOnUncaughtToggle; tryIt(() => structuredClone(buffer, { transfer: [buffer] })); gc(); process.on('exit', () => { process.exitCode = 0; }); process.setUncaughtExceptionCaptureCallback(boom); throw new Error('x'); },
};
const anyEnd = new Set(['mapsThrow', 'mapsExit', 'enhanceThrows', 'exitCodeThrows', 'noProcess', 'hostileEnd', 'enhanceAgain', 'toggle', 'prepareThrows', 'triggerDeep']);
if (!isMainThread) children[workerData]();
else if (process.argv[2]) children[process.argv[2]]();
else {
  for (const name of Object.keys(children)) {
    const flags = ['--expose-internals', '--expose-gc', '--no-warnings', ...(name === 'toggle' ? [] : [])];
    const r = spawnSync(process.execPath, [...flags, __filename, name], { encoding: 'utf8' });
    assert(r.signal === null && (r.status === 0 || (anyEnd.has(name) && r.status < 128)), `${name}: ${r.status} ${r.signal} ${r.stderr.slice(-2000)}`);
  }
  // In workers, some of them stopped in the middle of it.
  const names = Object.keys(children).filter((n) => !/noProcess|Exits?$/.test(n));
  const next = (i) => {
    if (i === names.length * 2) { console.log('util misuse: ok'); return; }
    const worker = new Worker(__filename, { workerData: names[i >> 1], stderr: true, stdout: true });
    worker.on('error', () => {}).on('exit', () => next(i + 1));
    if (i % 2) worker.on('online', () => setTimeout(() => worker.terminate(), (i * 3) % 23));
  };
  next(0);
}
