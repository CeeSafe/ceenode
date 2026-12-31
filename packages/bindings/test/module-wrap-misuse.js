'use strict';
// What a program could do to internalBinding('module_wrap') and to modules: call everything with anything, on anything and
// in any order, link modules in rings and leave them, end the process, link and evaluate from inside the callbacks that V8
// makes, stop modules from everywhere, in the main thread and in workers; and what the port answers in its own way, where
// Node stops the process. Run with --expose-internals --expose-gc. Prints "module_wrap misuse: ok".
const assert = require('assert');
const { spawnSync } = require('child_process');
const { Worker, isMainThread, workerData } = require('worker_threads');
const vm = require('vm');
const { internalBinding } = require('internal/test/binding');
const binding = internalBinding('module_wrap');
const { ModuleWrap } = binding;
const symbols = internalBinding('symbols');
const tryIt = (fn) => { try { return fn(); } catch { /* as it may */ } };
const boom = () => { throw new Error('boom'); };
const all = new Proxy({}, { get: (t, k) => (k === 'then' ? undefined : boom) });
const hostile = new Proxy(function() {}, all);
const source = (text, name = 'm', ...more) => new ModuleWrap(name, undefined, text, 0, 0, ...more);
const synthetic = (names, steps = () => {}, name = 's', context) => new ModuleWrap(name, context, names, steps);
const ready = (wrap, ...deps) => { wrap.link(deps); wrap.instantiate(); return wrap; };
const weird = () => [undefined, null, 0, -1, 1.5, NaN, Infinity, 2 ** 31, 2 ** 53, '', 'util', 'x'.repeat(70000), '\ud800', Symbol('s'), 10n, {}, [], [1, , 'a'], ['a', 'b'], Object.create(null), true, boom, hostile, Object.freeze({}), new Uint8Array(3), Buffer.from('cache'), new Proxy([], all), { valueOf: boom, toString: boom },
  { get length() { return boom(); } }, Promise.resolve(1), new DataView(new ArrayBuffer(1)), process, globalThis, vm.createContext({}), vm.createContext(vm.constants.DONT_CONTEXTIFY), source(''), source('import "x"'), synthetic(['a']), ready(source('export default 1')), ready(source('await 0')), Object.create(source('')), [source('')], [synthetic(['a'])]];
const states = () => {
  const ran = ready(source('export default 1')); ran.evaluateSync();
  const failed = ready(source('throw 1')); tryIt(() => failed.evaluateSync());
  const awaits = ready(source('await 0')); awaits.evaluate(-1, false);
  const linked = source('import "x"'); linked.link([synthetic([])]);
  return [source(''), source('import "x"'), linked, synthetic(['a']), ready(source('')), ready(synthetic(['a'])), ran, failed, awaits];
};
const heap = () => { gc(); gc(); return process.memoryUsage().heapUsed; };

// Each in a process of its own.
const children = {
  anything() {
    process.on('unhandledRejection', () => {});
    const good = { link: [[]], evaluate: [-1, false], evaluateSync: ['f', 'p'], setExport: ['a', 1], setModuleSourceObject: [{}], createRequiredModuleFacade: [ready(source('export default 1'))], throwIfPromiseRejected: [Promise.reject(1)] };
    const calls = Object.keys(good).concat(Object.getOwnPropertyNames(ModuleWrap.prototype).filter((k) => k !== 'constructor' && !(k in good)));
    for (const key of calls) {
      const own = key in ModuleWrap.prototype; const fn = own ? ModuleWrap.prototype[key] : binding[key]; const fine = good[key] ?? [];
      for (const value of weird()) {
        for (const receiver of own ? states().concat([undefined, value]) : [binding]) for (const args of [[], [value], [value, value], fine, ...fine.map((_, i) => fine.with(i, value))]) if (!(key === 'evaluate' && typeof args[0] === 'number' && args[0] > 1e9)) tryIt(() => Reflect.apply(fn, receiver, args));
      }
      tryIt(() => new fn());
    }
    for (const fine of [['u', undefined, 'export default 1', 0, 0, Symbol('i')], ['u', undefined, ['a'], () => {}, {}]]) for (const value of weird()) for (let i = 0; i < fine.length; i++) {
      for (const args of [fine.with(i, value), fine.slice(0, i)]) { const m = tryIt(() => new ModuleWrap(...args)); if (m) { tryIt(() => m.link([])); tryIt(() => m.instantiate()); tryIt(() => m.evaluate(-1, false)); tryIt(() => m.hasAsyncGraph); } }
      tryIt(() => ModuleWrap(...fine)); tryIt(() => Reflect.construct(ModuleWrap, fine, value));
    }
    for (const key of ['setImportModuleDynamicallyCallback', 'setInitializeImportMetaObjectCallback']) for (const value of weird()) tryIt(() => binding[key](value));
  },
  // Every method in every state, one after another.
  orders() {
    process.on('unhandledRejection', () => {});
    const steps = [(m) => m.link([]), (m) => m.link([synthetic(['a'])]), (m) => m.link([m]), (m) => m.instantiate(), (m) => m.evaluate(-1, false), (m) => m.evaluate(5, true), (m) => m.evaluateSync(), (m) => m.getNamespace(), (m) => m.getError(), (m) => m.getStatus(), (m) => m.createCachedData(), (m) => m.setExport('a', 1), (m) => m.hasAsyncGraph, (m) => m.getModuleSourceObject(), (m) => m.setModuleSourceObject({}), (m) => binding.createRequiredModuleFacade(m), (m) => m.getModuleRequests()];
    const texts = ['', 'import "x"', 'export default 1; await 0', 'throw 1', 'import source s from "x"', 'export * from "x"', 'await new Promise(() => {})'];
    let seed = 7; const next = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let i = 0; i < 6000; i++) { const m = i % 7 === 0 ? synthetic(['a']) : source(texts[next(texts.length)]); for (let j = 0; j < 8; j++) tryIt(() => steps[next(steps.length)](m)); }
  },
  // The steps of a synthetic module, import(), import.meta and a module's body do all there is, on themselves too.
  within() {
    process.on('unhandledRejection', () => {});
    const deeds = (m) => [() => m().evaluate(-1, false), () => m().evaluateSync(), () => m().instantiate(), () => m().link([]), () => m().link([m()]), () => m().getNamespace(), () => m().getError(), () => m().createCachedData(), () => m().setExport('a', 5), () => binding.createRequiredModuleFacade(m()), () => { gc(); }, () => { throw m(); }, () => process.memoryUsage()];
    for (let i = 0; i < 13; i++) {
      let one; one = synthetic(['a'], function() { deeds(() => one)[i](); }); one.instantiate(); tryIt(() => one.evaluate(-1, false)); tryIt(() => one.evaluateSync());
      let two; const user = source('import { a } from "s"; export default a'); two = synthetic(['a'], () => { deeds(() => user)[i](); }); user.link([two]); user.instantiate(); tryIt(() => user.evaluate(-1, false));
      let three; const late = source('import { a } from "s"; export default a'); three = synthetic(['a'], () => { late.instantiate(); deeds(() => late)[i](); }); late.link([three]); three.instantiate(); tryIt(() => three.evaluate(-1, false));
      globalThis.deed = () => deeds(() => globalThis.self)[i](); globalThis.self = source('deed(); await 0; deed()'); ready(globalThis.self); tryIt(() => globalThis.self.evaluate(-1, false));
      const deep = source('import "a"'); const between = source('import "b"'); deep.link([between]); between.link([synthetic([], () => { deeds(() => deep)[i](); })]); deep.instantiate(); tryIt(() => deep.evaluate(-1, false));
      let fresh; globalThis.deed = () => { fresh = source('import "self"; export default 1'); fresh.link([globalThis.self]); fresh.instantiate(); deeds(() => fresh)[i](); }; globalThis.self = source('deed(); await 0; deed()'); ready(globalThis.self); tryIt(() => globalThis.self.evaluate(-1, false));
    }
    assert.throws(() => { const m = synthetic([], () => m.evaluate(-1, false)); m.instantiate(); m.evaluate(-1, false); }, { code: 'ERR_VM_MODULE_STATUS' });
    binding.setInitializeImportMetaObjectCallback((id, meta, wrap) => { wrap.evaluate(-1, false); }); tryIt(() => ready(source('import.meta')).evaluateSync());
    binding.setImportModuleDynamicallyCallback(function(...args) { gc(); return args; }); ready(source('import("x")')).evaluateSync();
    binding.setImportModuleDynamicallyCallback(() => ({ get then() { throw new Error('then'); } })); ready(source('import("x")')).evaluateSync();
    // Whoever tampers with arrays and objects changes nothing.
    Object.defineProperty(Array.prototype, 0, { get: boom, set: boom, configurable: true }); Object.defineProperty(Object.prototype, 'specifier', { set: boom, configurable: true });
    const requests = source('import { a } from "s"').getModuleRequests(); const m = source('import { a } from "s"; export { a }'); const given = Object.setPrototypeOf([1], null); Object.defineProperty(given, 0, { value: synthetic(['a'], function() { this.setExport('a', 1); }) });
    m.link(given); m.instantiate(); const { a } = m.evaluateSync(); delete Array.prototype[0]; assert.strictEqual(requests[0].specifier, 's'); assert.strictEqual(a, 1);
  },
  // Modules go when nobody has them, whatever they import, export or wait for.
  goes() {
    process.on('unhandledRejection', () => {});
    const big = () => new Array(20000).fill(1.5);
    const kinds = {
      source: () => { globalThis.v = big(); const m = ready(source('export const v = globalThis.v; await 0')); m.evaluate(-1, false); },
      unlinked: () => { const m = source('import "x"'); m.v = big(); },
      ring: () => { const a = source('import * as b from "b"; export const x = globalThis.v; export { b }'); const b = source('import * as a from "a"; export { a }'); globalThis.v = big(); a.link([b]); b.link([a]); a.instantiate(); a.evaluateSync(); a.back = b; b.back = a; },
      synthetic: () => { const v = big(); const m = synthetic(['a'], function() { this.setExport('a', [v, m]); }); m.instantiate(); m.evaluate(-1, false); },
      steps: () => { const v = big(); const m = synthetic(['a'], () => [v, m]); m.mine = m; },
      sourceObject: () => { const m = source(''); m.setModuleSourceObject({ m, v: big() }); },
      stalled: () => { globalThis.v = big(); ready(source('const v = globalThis.v; await new Promise(() => {}); v')).evaluate(-1, false); },
      context: () => { ready(new ModuleWrap('m', vm.createContext({ v: big() }, { microtaskMode: 'afterEvaluate' }), 'await 0; v', 0, 0)).evaluate(-1, false); },
      facade: () => { globalThis.v = big(); const m = ready(source('export default globalThis.v')); m.evaluateSync(); binding.createRequiredModuleFacade(m); },
      asked: () => { const m = source('export default 1'); ready(m); m.hasAsyncGraph; m.v = big(); },
      failing: () => { globalThis.v = big(); tryIt(() => ready(source('throw Object.assign(new Error("x"), { v: globalThis.v })')).evaluateSync()); tryIt(() => source('const = 1')); },
      cache: () => { const text = 'export default 1'; const m = source(text, 'c', source(text, 'c').createCachedData()); m.v = big(); tryIt(() => source(text, 'c', Buffer.alloc(100000))); },
    };
    const rest = () => new Promise((r) => setTimeout(r, 1));
    return (async () => {
      for (const [name, make] of Object.entries(kinds)) {
        for (let i = 0; i < 20; i++) make(); globalThis.v = undefined; await rest(); const before = heap(); const rss = process.memoryUsage().external;
        for (let i = 0; i < 300; i++) { make(); if (i % 50 === 0) await rest(); } globalThis.v = undefined; await rest(); await rest();
        const grew = heap() - before; assert(grew < 6e6, `${name}: ${grew}`); assert(process.memoryUsage().external - rss < 6e6, `${name}: external`);
      }
    })();
  },
  limits() {
    const stops = (fn, code = 'ERR_SCRIPT_EXECUTION_TIMEOUT') => assert.throws(fn, { code });
    for (let i = 0; i < 40; i++) stops(() => ready(source('for (;;);')).evaluate(1 + i % 3, i % 2 === 0));
    for (let i = 0; i < 300; i++) ready(source('')).evaluate(1000 + i, i % 2 === 0);
    stops(() => ready(source('for (;;);')).evaluate(0, false)); ready(source('')).evaluate(1e300, false); ready(source('')).evaluate(Number.MAX_SAFE_INTEGER, false);
    const own = () => vm.createContext({}, { microtaskMode: 'afterEvaluate' });
    stops(() => ready(new ModuleWrap('m', own(), 'const again = () => Promise.resolve().then(again); again()', 0, 0)).evaluate(5, false));
    stops(() => ready(synthetic([], () => { ready(source('for (;;);')).evaluate(100000, false); })).evaluate(10, false));
    stops(() => ready(synthetic([], () => { new vm.Script('for (;;);').runInThisContext({ timeout: 100000 }); })).evaluate(10, false));
  },
  interrupted() {
    setTimeout(() => assert.fail('not stopped'), 20000).unref();
    const killer = () => spawnSync('sh', ['-c', `(sleep 0.2; kill -INT ${process.pid}) > /dev/null 2>&1 &`]);
    killer(); assert.throws(() => ready(source('for (;;);')).evaluate(-1, true), { code: 'ERR_SCRIPT_EXECUTION_INTERRUPTED' });
    killer(); assert.throws(() => ready(source('for (;;);')).evaluate(100000, true), { code: 'ERR_SCRIPT_EXECUTION_INTERRUPTED' });
  },
  exits() { const m = ready(synthetic([], () => { process.on('exit', () => { tryIt(() => m.evaluate(-1, false)); tryIt(() => ready(source('1')).evaluateSync()); process._rawDebug('last'); }); process.exit(0); })); m.evaluate(50000, false); },
};

const own = () => {
  // Where Node stops the process, or asks nothing.
  const refused = (fn, code = 'ERR_INVALID_ARG_TYPE') => assert.throws(fn, { code });
  assert.throws(() => ModuleWrap('u', undefined, '', 0, 0), TypeError);
  refused(() => new ModuleWrap('u')); refused(() => new ModuleWrap(5, undefined, '', 0, 0)); refused(() => new ModuleWrap('u', {}, '', 0, 0)); refused(() => new ModuleWrap('u', undefined, 5, 0, 0)); refused(() => new ModuleWrap('u', undefined, '', '0', 0));
  refused(() => new ModuleWrap('u', undefined, ['a'])); refused(() => new ModuleWrap('u', undefined, [1], () => {}));
  const m = source('import "a"; import "b"'); refused(() => m.link()); refused(() => m.link([])); refused(() => m.link([source('')])); refused(() => m.link('ab')); assert.throws(() => m.link([1, 2]), /Illegal invocation/); assert.throws(() => m.link([source(''), {}]), /Illegal invocation/);
  refused(() => source('').evaluate(-1, false), 'ERR_MODULE_NOT_INSTANTIATED'); refused(() => source('').evaluateSync(), 'ERR_MODULE_NOT_INSTANTIATED'); refused(() => ready(source('')).evaluate()); refused(() => ready(source('')).evaluate(1, 1));
  refused(() => source('').getError()); refused(() => source('').setExport('a', 1)); refused(() => synthetic(['a']).setExport('a')); refused(() => synthetic([]).createCachedData()); const ran = ready(source('')); ran.evaluateSync(); refused(() => ran.createCachedData());
  refused(() => ran.setModuleSourceObject(1)); ran.setModuleSourceObject({}); refused(() => ran.setModuleSourceObject({})); refused(() => binding.setImportModuleDynamicallyCallback()); refused(() => binding.setInitializeImportMetaObjectCallback(1));
  refused(() => binding.createRequiredModuleFacade(ready(source('export default 1')))); const waits = ready(source('export default 1; await 0')); waits.evaluate(-1, false); refused(() => binding.createRequiredModuleFacade(waits)); assert.throws(() => binding.createRequiredModuleFacade({}), /Illegal invocation/);
  assert.throws(() => binding.createRequiredModuleFacade(ran), SyntaxError);
  // The array that a module was linked with is the caller's again.
  const user = source('import { a } from "s"; export { a }'); const deps = [synthetic(['a'], function() { this.setExport('a', 1); })]; user.link(deps); deps[0] = 5; deps.length = 0; user.instantiate(); assert.strictEqual(user.evaluateSync().a, 1);
  // The default loader's id does not have a cache kept of what is no file.
  source('1', 'no file', symbols.source_text_module_default_hdo); source('1', 'file:///nowhere%', symbols.source_text_module_default_hdo); source('1', 'file://%zz', symbols.source_text_module_default_hdo);
};

const workers = (n) => Promise.all(Array.from({ length: n }, (_, i) => new Promise((resolve, reject) => {
  const w = new Worker(__filename, { workerData: { kind: ['works', 'loops', 'exits', 'stalls'][i % 4] }, execArgv: ['--expose-internals', '--no-warnings'], stderr: true });
  w.on('error', reject); w.on('exit', resolve); w.on('message', () => { if (i % 4 === 1 || i % 4 === 3) w.terminate(); });
})));
const inWorker = () => {
  const { parentPort } = require('worker_threads'); const m = ready(source('export default 1')); m.evaluateSync(); globalThis.kept = m;
  if (workerData.kind === 'exits') ready(synthetic([], () => process.exit(3))).evaluate(100000, false);
  if (workerData.kind === 'loops') { parentPort.postMessage(1); ready(source('for (;;);')).evaluate(100000, true); }
  if (workerData.kind === 'stalls') { parentPort.postMessage(1); parentPort.on('message', () => {}); ready(source('for (;;) await 0;')).evaluate(-1, false); }
  import('fs').then((fs) => assert(fs.readFileSync)); assert.throws(() => ready(source('for (;;);')).evaluate(5, false), { code: 'ERR_SCRIPT_EXECUTION_TIMEOUT' });
};

const main = async () => {
  own();
  for (const name of Object.keys(children)) { const r = spawnSync(process.execPath, ['--expose-internals', '--no-warnings', '--expose-gc', __filename, name], { encoding: 'utf8', timeout: 600000 }); assert.strictEqual(r.status, 0, `${name}: ${r.status} ${r.signal} ${r.stderr.slice(-3000)}`); if (name === 'exits') assert.match(r.stderr, /last/); }
  for (let i = 0; i < 4; i++) await workers(8);
  console.log('module_wrap misuse: ok');
};
if (!isMainThread) inWorker(); else if (process.argv[2] in children) Promise.resolve(children[process.argv[2]]()).catch((e) => { console.error(e); process.exit(1); }); else main().catch((e) => { console.error(e); process.exit(1); });
