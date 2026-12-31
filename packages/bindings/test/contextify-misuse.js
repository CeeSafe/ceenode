'use strict';
// What a program could do to internalBinding('contextify') and vm: call everything with anything and on anything, end the
// process, free things or make contexts from inside the callbacks that V8 makes to a sandbox, send signals, stop scripts
// from everywhere, and leave contexts and scripts behind, in the main thread and in workers; and what the port answers in
// its own way. Run with --expose-internals --expose-gc. Prints "contextify misuse: ok".
const assert = require('assert');
const { spawnSync } = require('child_process');
const { Worker, isMainThread, workerData } = require('worker_threads');
const vm = require('vm');
const { internalBinding } = require('internal/test/binding');
const contextify = internalBinding('contextify');
const { ContextifyScript } = contextify;
const { privateSymbols } = internalBinding('util');
const tryIt = (fn) => { try { return fn(); } catch { /* as it may */ } };
const boom = () => { throw new Error('boom'); };
const all = new Proxy({}, { get: (t, k) => (k === 'then' ? undefined : boom) });
const hostile = new Proxy(function() {}, all);
const weird = [undefined, null, 0, -1, 1.5, NaN, Infinity, 2 ** 31, 2 ** 53, -(2 ** 63), '', 'util', 'x'.repeat(70000), '\ud800', Symbol('s'), 10n, {}, [], [1, , 'a'], Object.create(null), true, boom, hostile, Object.freeze({}), new Uint8Array(3), Buffer.from('cache'), new Map([[1, 2]]).entries(),
  new Proxy([], all), { valueOf: boom, toString: boom }, { get length() { return boom(); } }, Promise.resolve(1), new DataView(new ArrayBuffer(1)), new WeakMap(), process, globalThis, vm.createContext({}), vm.createContext(vm.constants.DONT_CONTEXTIFY), new vm.Script('1')];
const traps = ['get', 'has', 'set', 'deleteProperty', 'defineProperty', 'getOwnPropertyDescriptor', 'ownKeys', 'getPrototypeOf', 'setPrototypeOf', 'isExtensible', 'preventExtensions'];
const everything = 'a; typeof b; a = 1; b = 2; this.c = 3; delete this.a; var d = 1; function e() {} "a" in this; Object.keys(this); for (const k in this); Object.defineProperty(this, "f", { get() { return 1 }, configurable: true }); Object.getOwnPropertyDescriptor(this, "f"); this[0] = 1; this[0]; delete this[0]; Object.getOwnPropertyNames(this); this[Symbol.iterator]; f';
const lines = everything.split(';');

// Each in a process of its own.
const children = {
  anything() {
    const methods = [...Object.keys(contextify).filter((k) => typeof contextify[k] === 'function' && k !== 'ContextifyScript').map((k) => [contextify, k]), ...['createCachedData', 'runInContext'].map((k) => [ContextifyScript.prototype, k])];
    const good = { makeContext: [{}, 'n', undefined, true, true, false, Symbol('i')], compileFunction: ['return 1', 'f', 0, 0, undefined, false, undefined, [], [], Symbol('i')], measureMemory: [0, 0], compileFunctionForCJSLoader: ['1', 'f', false, false], containsModuleSyntax: ['1', 'f', 'g', 'h'], runInContext: [null, -1, true, false, false] };
    for (const [object, key] of methods) {
      const fine = good[key] ?? [];
      for (const value of weird) {
        for (const receiver of [object, undefined, value, new vm.Script('2')]) for (const args of [[], [value], [value, value], fine]) tryIt(() => Reflect.apply(object[key], receiver, args));
        for (let i = 0; i < fine.length; i++) tryIt(() => Reflect.apply(object[key], key === 'runInContext' ? new vm.Script('3') : object, fine.with(i, value)));
      }
      tryIt(() => new object[key]('1', 'f'));
    }
    const fine = ['1', 'f', 0, 0, undefined, false, undefined, Symbol('i')];
    for (const value of weird) for (let i = 0; i < fine.length; i++) { const s = tryIt(() => new ContextifyScript(...fine.with(i, value))); if (s) tryIt(() => s.runInContext(null, -1, true, false, false)); tryIt(() => ContextifyScript(value)); tryIt(() => Reflect.construct(ContextifyScript, fine, value)); }
    for (let i = 0; i < 40 && contextify.watchdogHasPendingSigint() !== 1; i++) contextify.stopSigintWatchdog();
  },
  // A script or a context is only what the binding made one.
  disguised() {
    const bare = Object.create(ContextifyScript.prototype);
    for (const thing of [bare, {}, new Proxy(new vm.Script('1'), {}), Object.create(new vm.Script('1'))]) { assert.throws(() => ContextifyScript.prototype.runInContext.call(thing, null, -1, true, false, false)); assert.throws(() => ContextifyScript.prototype.createCachedData.call(thing)); }
    const key = privateSymbols.contextify_context_private_symbol;
    for (const value of [{}, 1, new vm.Script('1'), vm.createContext({})]) { const fake = {}; fake[key] = value; tryIt(() => vm.runInContext('1', fake)); tryIt(() => new vm.Script('1').runInContext(fake)); }
    const real = vm.createContext({ x: 5 }); const stolen = {}; stolen[key] = real[key]; tryIt(() => vm.runInContext('x', stolen)); assert.strictEqual(vm.runInContext('x', real), 5);
    const script = new vm.Script('7'); tryIt(() => Reflect.construct(ContextifyScript, ['8', 'f', 0, 0, undefined, false, undefined, Symbol('i')], script.constructor)); assert.strictEqual(script.runInThisContext(), 7);
  },
  // Every callback of a sandbox that throws, collects, or uses vm itself.
  traps() {
    for (const trap of traps) for (const act of [boom, () => gc(), () => vm.runInNewContext('1'), () => 5, () => null, () => ({}), () => vm.createContext(new Proxy({}, {}))]) {
      const sandbox = new Proxy({ a: 1 }, { [trap](...args) { const got = act(); return got === undefined ? Reflect[trap](...args) : got; } });
      const c = tryIt(() => vm.createContext(sandbox)); if (!c) continue;
      for (const strict of ['', '"use strict";']) for (const text of lines) tryIt(() => vm.runInContext(strict + text, c));
      tryIt(() => vm.runInContext(everything, c));
    }
    let depth = 0;
    const deep = new Proxy({}, { get(t, k) { return depth++ < 50 ? vm.runInContext(String(typeof k === 'string' && /^\w+$/.test(k) ? k : 'x'), deep) : 1; } }); tryIt(() => vm.createContext(deep)); tryIt(() => vm.runInContext('q', deep));
    const endless = new Proxy({}, { has() { return vm.runInContext('typeof q', endless); }, get() { return vm.runInContext('q', endless); } }); tryIt(() => vm.createContext(endless)); tryIt(() => vm.runInContext('q', endless));
    const looped = {}; Object.setPrototypeOf(looped, new Proxy({}, { get: (t, k) => looped[Symbol.for(String(k))], has: () => false })); tryIt(() => vm.createContext(looped)); tryIt(() => vm.runInContext('q', looped));
  },
  // Names behind a proxy are there for a script, and can be written to in strict code.
  proxied() {
    const target = { a: 1 }; const c = vm.createContext(new Proxy(target, {}));
    assert.strictEqual(vm.runInContext('"use strict"; a = 6; a', c), 6); assert.strictEqual(target.a, 6);
    assert.strictEqual(vm.runInContext('"a" in this && Object.hasOwn(this, "a") && !("nowhere" in this)', c), true);
    assert.strictEqual(vm.runInContext('JSON.stringify(this)', c), '{"a":6}'); assert.strictEqual(vm.runInContext('delete a', c), true); assert.deepStrictEqual(target, {});
    assert.throws(() => vm.runInContext('"use strict"; n = 5', c), { name: 'ReferenceError' });
    assert.throws(() => vm.compileFunction('', ['a a']), SyntaxError);
  },
  // What nobody has any more goes, also when it has itself.
  released() {
    const { setFlagsFromString, getHeapStatistics } = require('v8'); void setFlagsFromString;
    const rounds = (make) => { for (let i = 0; i < 30; i++) { for (let j = 0; j < 10; j++) make(); gc(); } };
    const makes = {
      context: () => vm.createContext({ big: new Array(100) }), self: () => { const s = { s: null }; s.s = vm.createContext(s); s.g = vm.runInContext('globalThis', s); s.f = vm.runInContext('() => s', s); }, bare: () => { const g = vm.createContext(vm.constants.DONT_CONTEXTIFY); g.g = g; },
      script: () => { const s = new vm.Script('var f = () => f; f'); s.self = s; s.runInContext(vm.createContext({ s })); }, function: () => { const f = vm.compileFunction('return c', ['a'], { parsingContext: vm.createContext({}), contextExtensions: [{ c: 1 }] }); f.f = f; },
      queue: () => vm.runInContext('Promise.resolve().then(() => 1)', vm.createContext({}, { microtaskMode: 'afterEvaluate' })), failed: () => { tryIt(() => new vm.Script('let 1')); tryIt(() => vm.runInNewContext('nowhere')); }, late: () => tryIt(() => vm.runInNewContext('1', {}, { timeout: 1000 })),
      cached: () => { const s = new vm.Script('1', { produceCachedData: true }); new vm.Script('1', { cachedData: s.cachedData }); },
    };
    for (const [name, make] of Object.entries(makes)) {
      rounds(make); const contexts = getHeapStatistics().number_of_native_contexts; const before = process.memoryUsage().heapUsed;
      rounds(make); rounds(make); const more = getHeapStatistics().number_of_native_contexts - contexts; const grown = process.memoryUsage().heapUsed - before;
      assert.ok(more < 30, `${name}: ${more} contexts more`); assert.ok(grown < 3e6, `${name}: ${grown} bytes more`);
    }
    const kept = vm.runInContext('() => x', vm.createContext({ x: 9 })); const text = new vm.Script('({ get: () => y })'); const { get } = text.runInContext(vm.createContext({ y: 8 }));
    for (let i = 0; i < 5; i++) { gc(); assert.strictEqual(kept(), 9); assert.strictEqual(get(), 8); }
    const g = vm.runInContext('globalThis', vm.createContext({ z: 7 })); gc(); gc(); assert.strictEqual(g.z, 7); g.n = 1; assert.strictEqual(g.n, 1);
  },
  // Scripts that are stopped in the middle of others', by time and by signals.
  stopped() {
    const nest = (n) => { if (n === 0) for (;;); return vm.runInNewContext('nest(n)', { nest, n: n - 1 }, { timeout: 30 + (n % 3) * 10, breakOnSigint: n % 2 === 0 }); };
    for (let n = 1; n < 8; n++) assert.throws(() => nest(n), { code: 'ERR_SCRIPT_EXECUTION_TIMEOUT' });
    for (let i = 0; i < 300; i++) tryIt(() => vm.runInThisContext('for (let i = 0; i < 1e5; i++);', { timeout: 1 }));
    for (let i = 0; i < 200; i++) vm.runInThisContext('1', { timeout: 1000, breakOnSigint: true });
    let caught = 0; for (let i = 0; i < 50; i++) try { vm.runInThisContext('process.kill(process.pid, "SIGINT"); for (;;);', { breakOnSigint: true, timeout: 5000 }); } catch (e) { caught += e.code === 'ERR_SCRIPT_EXECUTION_INTERRUPTED'; } assert.strictEqual(caught, 50);
    for (const timeout of [2 ** 32 - 1, 2 ** 53, 1e300, NaN, 0]) for (let i = 0; i < 3; i++) tryIt(() => new ContextifyScript('4', 'f', 0, 0, undefined, false, undefined, Symbol('i')).runInContext(null, timeout, true, true, false)); assert.strictEqual(vm.runInThisContext('4', { timeout: 2 ** 32 - 1 }), 4);
    for (let i = 0; i < 20; i++) contextify.startSigintWatchdog(); process.kill(process.pid, 'SIGINT'); for (let i = 0; i < 25; i++) contextify.stopSigintWatchdog();
    assert.strictEqual(vm.runInThisContext('5', { breakOnSigint: true }), 5);
    assert.throws(() => vm.runInNewContext('stop(); for (;;);', { stop: () => { gc(); vm.runInNewContext('1', {}, { timeout: 5000 }); } }, { timeout: 50 }), { code: 'ERR_SCRIPT_EXECUTION_TIMEOUT' });
  },
  // Code caches of any bytes.
  caches() {
    const code = 'function f(a) { return a * 2 } f(21)'; const good = new vm.Script(code).createCachedData();
    for (let i = 0; i < good.length; i += 7) { const bad = Buffer.from(good); bad[i] ^= 0xff; const s = new vm.Script(code, { cachedData: bad }); if (s.cachedDataRejected) assert.strictEqual(s.runInThisContext(), 42); }
    for (let n = 0; n < good.length; n += 5) assert.strictEqual(new vm.Script(code, { cachedData: good.subarray(0, n) }).runInThisContext(), 42);
    const shared = new Uint8Array(new SharedArrayBuffer(good.length)); shared.set(good); assert.strictEqual(new vm.Script(code, { cachedData: shared }).runInThisContext(), 42);
    const gone = new Uint8Array(good); structuredClone(gone.buffer, { transfer: [gone.buffer] }); assert.strictEqual(new vm.Script(code, { cachedData: gone }).runInThisContext(), 42);
  },
  // Errors of every kind, with what is to be shown before them.
  errors() {
    for (const text of ['throw null', 'throw 1', 'throw Symbol()', 'throw new Proxy(new Error("p"), {})', 'throw new Proxy({}, { get() { throw 1 } })', 'throw Object.create(null)', 'throw Object.freeze(new Error("f"))', 'throw Object.defineProperty(new Error("s"), "stack", { get() { throw 2 } })', 'throw Object.defineProperty(new Error("s"), "stack", { value: 5 })', '\ud800', `${'x'.repeat(1e6)} y`, `"${'\u{1F600}'.repeat(5000)}"; nope()`, '\n'.repeat(1e5) + 'nope', 'Error.prepareStackTrace = () => { throw 3 }; nope', 'Error.stackTraceLimit = 0; nope']) for (const displayErrors of [true, false]) for (const lineOffset of [0, -5, 2 ** 31 - 1, -(2 ** 31)]) tryIt(() => vm.runInNewContext(text, {}, { displayErrors, lineOffset, columnOffset: lineOffset }));
    function deep() { try { deep(); } catch { tryIt(() => vm.runInNewContext('nope')); tryIt(() => vm.createContext({})); tryIt(() => new vm.Script('let 1')); } } deep();
  },
  // The process ends inside a callback, and a promise of memory is left.
  leaving() {
    vm.measureMemory({ execution: 'default' }); vm.measureMemory({ mode: 'detailed', execution: 'eager' });
    process.on('exit', () => { process.exitCode = 0; }); setImmediate(() => vm.runInContext('a', vm.createContext({ get a() { process.exit(); } }), { timeout: 5000, breakOnSigint: true }));
  },
  async workers() {
    const text = `const vm = require('vm'); const c = vm.createContext({ n: 0 }); for (let i = 0; i < 200; i++) { vm.runInContext('n++', c, { breakOnSigint: true, timeout: 5000 }); vm.runInNewContext('1'); } vm.measureMemory({ execution: 'eager' }); require('worker_threads').parentPort.postMessage(c.n); `;
    const run = (code, stop) => new Promise((done, fail) => { const w = new Worker(code, { eval: true, execArgv: ['--no-warnings'] }); let got; w.on('message', (m) => { got = m; if (stop) w.terminate(); }); w.on('error', fail); w.on('exit', () => done(got)); });
    for (let i = 0; i < 4; i++) assert.deepStrictEqual(await Promise.all(Array.from({ length: 4 }, () => run(text))), [200, 200, 200, 200]);
    // One that is ended in the middle of a script.
    await Promise.all(Array.from({ length: 6 }, (_, i) => run(`const vm = require('vm'); require('worker_threads').parentPort.postMessage(1); vm.runInNewContext('for (;;);', {}, ${i % 2 ? '{ timeout: 60000, breakOnSigint: true }' : '{}'})`, true)));
    const inside = new Worker(__filename, { workerData: 'inside' }); assert.strictEqual(await new Promise((r) => inside.on('exit', r)), 0);
  },
};

if (!isMainThread) { if (workerData === 'inside') for (const name of ['traps', 'proxied', 'caches', 'errors', 'disguised']) children[name](); return; }
if (process.argv[2]) { Promise.resolve(children[process.argv[2]]()).then(() => console.log('done'), (e) => { console.error(e); process.exitCode = 1; }); return; }
let bad = 0;
for (const name of Object.keys(children)) {
  const child = spawnSync(process.execPath, ['--expose-internals', '--expose-gc', '--no-warnings', __filename, name], { encoding: 'utf8', timeout: 300000 });
  if (child.status !== 0 || (name !== 'leaving' && !child.stdout.endsWith('done\n'))) { bad++; console.log(`${name}: ${child.status} ${child.signal}\n${child.stderr.slice(0, 1500)}`); }
}
if (bad === 0) console.log('contextify misuse: ok'); else process.exitCode = 1;
