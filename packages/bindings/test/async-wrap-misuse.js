'use strict';
// What a program could do to internalBinding('async_wrap'), 'async_context_frame' and 'types', to async_hooks and to the
// objects that are async resources: call everything with anything and on anything, write anything into the arrays that
// the native side shares, take them away, reset or close an object from the hook that hears of it, let objects go in
// great numbers, and throw from every hook. Run with --expose-internals --expose-gc. Prints "async_wrap misuse: ok".
const assert = require('assert');
const async_hooks = require('async_hooks');
const fs = require('fs');
const { spawnSync } = require('child_process');
const { Worker, isMainThread, workerData } = require('worker_threads');
const { promiseHooks } = require('v8');
const { internalBinding } = require('internal/test/binding');
const binding = internalBinding('async_wrap');
const frames = internalBinding('async_context_frame');
const types = internalBinding('types');
const tryIt = (fn) => { try { return fn(); } catch { /* as it may */ } };
const settle = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise(setImmediate); };
const weird = [undefined, null, 0, -1, 1.5, NaN, Infinity, 2 ** 32, 2 ** 53, '', 'x', Symbol('s'), 10n, {}, [], () => {}, Object.create(null), Buffer.alloc(3), new Proxy({}, { get() { throw new Error('read'); }, getPrototypeOf() { throw new Error('proto'); } }), { valueOf() { throw new Error('valueOf'); } }];

const { Signal } = internalBinding('signal_wrap'), { Process } = internalBinding('process_wrap'), { FSEvent } = internalBinding('fs_event_wrap');
const { HTTPParser } = internalBinding('http_parser'), { Zlib } = internalBinding('zlib'), cares = internalBinding('cares_wrap');
const { opendirSync } = internalBinding('fs_dir'), { createELDHistogram } = internalBinding('performance'), { TCP } = internalBinding('tcp_wrap'), { UDP } = internalBinding('udp_wrap');
const zlibMade = () => { const z = new Zlib(1); z.init(15, 6, 8, 0, new Uint32Array(2), () => {}, undefined); return z; };
const parserMade = () => { const p = new HTTPParser(); p.initialize(HTTPParser.REQUEST, {}); return p; };
const make = { signal: () => new Signal(), process: () => new Process(), event: () => new FSEvent(), histogram: () => createELDHistogram(10), parser: parserMade, zlib: zlibMade,
  directory: () => opendirSync('.'), channel: () => new cares.ChannelWrap(100, 1, 0), tcp: () => new TCP(0), udp: () => new UDP(),
  address: () => new cares.GetAddrInfoReqWrap(), query: () => new cares.QueryReqWrap() };
const close = (o) => tryIt(() => o.close());

// In a process of its own, where the ids are of no use to anyone after.
const children = {
  // Everything with anything. A pop of what is not on the stack ends the process unless the checks are off.
  anything() {
    binding.async_hook_fields[binding.constants.kCheck] = 0;
    for (const object of [binding, frames, types]) for (const key of Object.keys(object)) {
      if (typeof object[key] !== 'function') continue;
      for (const value of weird) for (const receiver of [object, undefined, value]) for (const args of [[], [value], [value, value], [{}, 1, value], [value, 1, {}], [() => {}, value, () => {}, value]]) {
        if (key === 'setupHooks' || key === 'setCallbackTrampoline') continue;
        tryIt(() => Reflect.apply(object[key], receiver, args));
      }
      tryIt(() => new object[key]());
    }
    binding.setPromiseHooks();
    for (const value of weird) { tryIt(() => binding.setupHooks(value)); tryIt(() => binding.setupHooks({ init: value, before: value, after: value, destroy: value, promise_resolve: value })); }
    binding.clearAsyncIdStack();
  },
  // What the native side reads, written.
  written() {
    for (const name of ['async_id_fields', 'async_ids_stack']) for (const value of [0xffffffff, 1e9, -1, NaN, 17, 0]) {
      const array = binding[name];
      for (let i = 0; i < Math.min(array.length, 40); i++) {
        const was = array[i]; array[i] = value;
        binding.async_hook_fields[binding.constants.kCheck] = 0;
        tryIt(() => binding.pushAsyncContext(1, 1)); tryIt(() => binding.popAsyncContext(1)); tryIt(() => binding.executionAsyncResource(value));
        tryIt(() => new TCP(0).close()); tryIt(() => async_hooks.executionAsyncResource());
        binding.clearAsyncIdStack(); array[i] = was;
      }
    }
  },
  // A length of the stack that is not one: the stack is corrupted, and the process ends, or it is ignored.
  length() {
    binding.async_hook_fields[binding.constants.kCheck] = 0; binding.async_hook_fields[binding.constants.kStackLength] = Number(process.argv[3]);
    for (let i = 0; i < 40; i++) { tryIt(() => binding.pushAsyncContext(1, 1)); tryIt(() => binding.executionAsyncResource(i)); tryIt(() => async_hooks.executionAsyncResource()); }
    tryIt(() => binding.popAsyncContext(1)); tryIt(() => new TCP(0).close());
  },
  // And taken away.
  taken() {
    for (const name of ['async_hook_fields', 'async_id_fields', 'async_ids_stack']) {
      const buffer = binding[name].buffer;
      tryIt(() => structuredClone(buffer, { transfer: [buffer] })); gc();
      for (let i = 0; i < 100; i++) { tryIt(() => binding.pushAsyncContext(i, 1)); tryIt(() => new Signal()); }
      tryIt(() => binding.clearAsyncIdStack());
    }
    process.reallyExit(0);
  },
  deep() {
    for (let i = 0; i < 1e5; i++) binding.pushAsyncContext(i, 1);
    for (let i = 1e5 - 1; i >= 0; i--) binding.popAsyncContext(i);
    for (let i = 0; i < 1e5; i++) binding.pushAsyncContext(i, 1);
    binding.clearAsyncIdStack();
    const down = (n) => { if (n > 0) new async_hooks.AsyncResource('D').runInAsyncScope(down, null, n - 1); else gc(); };
    for (const depth of [100, 1000, 1e6]) tryIt(() => down(depth));
  },
  // Every hook throws, from native code, promises and microtasks, and the process goes on.
  throwing() {
    let heard = 0; process.on('uncaughtException', () => { heard++; });
    const stops = ['onInit', 'onSettled', 'onBefore', 'onAfter'].map((name) => promiseHooks[name](() => { throw new Error(name); }));
    const p = Promise.resolve(1).then(() => 2); async function f() { await p; await null; } f();
    setTimeout(() => {
      stops.forEach((stop) => stop()); assert(heard > 10, String(heard));
      const wrong = { init: null }; for (const name of ['onInit', 'onSettled']) { const stop = promiseHooks[name](() => { stop(); wrong.init.x; }); }
      Promise.resolve(); queueMicrotask(() => { throw null; }); queueMicrotask(() => { throw new Proxy({}, { get() { throw new Error('read'); } }); });
      new Promise((resolve, reject) => { resolve(); reject(new Error('late')); });
    }, 5);
  },
  // Promise hooks within each other.
  within() { let n = 0; const stop = promiseHooks.onInit(() => { if (n++ < 100) Promise.resolve(); else stop(); }); Promise.resolve(); stop(); },
  collected() {
    let told = 0; const hook = async_hooks.createHook({ init() {}, destroy() { told++; if (told % 1000 === 0) gc(); } }).enable();
    for (let i = 0; i < 40000; i++) { new async_hooks.AsyncResource('X'); if (i % 9000 === 0) gc(); }
    for (let i = 0; i < 1000; i++) { const bag = { destroyed: i % 2 === 0 }; binding.registerDestroyHook({}, i + 1e6, bag); if (i % 3 === 0) Object.freeze(bag); }
    for (let i = 0; i < 100; i++) binding.registerDestroyHook({}, 5, new Proxy({}, { get() { throw new Error('read'); } }));
    process.on('uncaughtException', () => {});
    gc(); setTimeout(() => { gc(); setTimeout(() => { hook.disable(); assert(told > 30000, String(told)); }, 5); }, 5);
  },
};

// The hook that hears of an object resets it, closes it, asks it everything, or throws.
async function within() {
  for (const [name, made] of Object.entries(make)) for (const what of ['reset', 'close', 'ask', 'free']) {
    let depth = 0;
    const hook = async_hooks.createHook({ init(id, type, trigger, resource) {
      if (depth++ > 3) return;
      if (what === 'reset') tryIt(() => resource.asyncReset(resource)); else if (what === 'close') close(resource);
      else if (what === 'free') tryIt(() => resource.free()); else for (const key of ['getAsyncId', 'getProviderType', 'hasRef', 'ref', 'unref']) tryIt(() => resource[key]());
      gc();
    } }).enable();
    let o = tryIt(made); hook.disable();
    if (o === undefined) continue;
    tryIt(() => o.getAsyncId()); tryIt(() => o.asyncReset({})); close(o); tryIt(() => o.asyncReset(o)); tryIt(() => o.getProviderType());
    o = null; gc(); await settle(2);
  }
}

// AsyncWrap's methods of each object with anything, on anything and on each other's.
async function methods() {
  const all = Object.values(make).map((made) => made());
  for (const o of all) for (const key of ['getAsyncId', 'asyncReset', 'getProviderType']) for (const value of [...weird, ...all]) { tryIt(() => o[key](value)); tryIt(() => Reflect.apply(o[key], value, [value])); tryIt(() => Reflect.apply(o[key], value, [{}])); }
  assert.throws(() => new HTTPParser().asyncReset({}));
  for (const o of all) { close(o); close(o); }
  await settle();
  for (const o of all) { tryIt(() => o.asyncReset({})); tryIt(() => o.getAsyncId()); }
}

// A parser whose resource nothing else keeps, initialized again, freed and closed from its own callbacks.
async function parsers() {
  const message = Buffer.from('GET / HTTP/1.1\r\nHost: a\r\nContent-Length: 1\r\n\r\nx');
  const { kOnMessageBegin, kOnHeadersComplete, kOnBody, kOnMessageComplete } = HTTPParser;
  for (const at of [kOnMessageBegin, kOnHeadersComplete, kOnBody, kOnMessageComplete]) for (const what of [(p) => p.initialize(HTTPParser.RESPONSE, {}), (p) => p.free(), (p) => p.close(), (p) => p.asyncReset({}), (p) => { p.free(); p.initialize(HTTPParser.REQUEST, p); p.execute(message); }]) {
    let n = 0; const p = parserMade(); gc();
    p[at] = () => { if (n++ < 3) what(p); gc(); async_hooks.executionAsyncResource(); return 0; };
    tryIt(() => p.execute(message)); gc(); tryIt(() => p.execute(message)); close(p);
  }
  await settle();
}

// Requests that a reused object has more than one of.
async function requests() {
  const channel = new cares.ChannelWrap(100, 1, 0); channel.setServers([[4, '127.0.0.1', 1]]);
  const query = new cares.QueryReqWrap(), address = new cares.GetAddrInfoReqWrap(); let told = 0; query.oncomplete = address.oncomplete = () => { told++; gc(); };
  for (let i = 0; i < 5; i++) { channel.queryA(query, 'a.test'); cares.getaddrinfo(address, '127.0.0.1', 4, 0, 0); cares.getaddrinfo(query, '127.0.0.1', 4, 0, 0); channel.queryA(address, 'b.test'); assert(query.getAsyncId() > 0); }
  assert.strictEqual(channel.getHostByAddr(query, 'none'), -22);
  channel.cancel(); while (told < 20) await settle(1);
  assert.strictEqual(query.getAsyncId(), -1);
}

async function main() {
  if (!isMainThread) {
    // Left as they are, for the thread's end.
    globalThis.left = Object.values(make).map((made) => made());
    async_hooks.createHook({ init() {}, destroy() {} }).enable(); promiseHooks.onInit(() => {});
    globalThis.kept = Array.from({ length: 2000 }, () => new async_hooks.AsyncResource('K')); for (let i = 0; i < 2000; i++) new async_hooks.AsyncResource('L');
    if (workerData === 1) process.exit(0);
    if (workerData === 2) { for (;;) new async_hooks.AsyncResource('M'); }
    for (const o of left) close(o);
    return;
  }
  const run = (...args) => spawnSync(process.execPath, ['--expose-internals', '--no-warnings', '--expose-gc', __filename, ...args], { encoding: 'utf8', timeout: 600000 });
  for (const length of [1, 16, 17, 1e6, 1e9, 2 ** 31, 2 ** 32 - 1]) { const { status, signal, stderr } = run('length', String(length)); assert(signal === null && (status === 0 || (status === 1 && stderr.includes('corrupted'))), `${length} ${status} ${signal} ${stderr}`); }
  for (const name of Object.keys(children)) {
    if (name === 'length') continue;
    const { status, signal, stderr } = run(name);
    assert.deepStrictEqual([name, status, signal, status === 0 ? '' : stderr], [name, 0, null, '']);
  }
  await within(); await methods(); await parsers(); await requests();
  for (let i = 0; i < 9; i++) await new Promise((resolve, reject) => { const w = new Worker(__filename, { workerData: i % 3 }); w.on('exit', resolve); w.on('error', reject); if (i % 3 === 2) setTimeout(() => w.terminate(), 300); });
  gc(); await settle();
  console.log('async_wrap misuse: ok');
}
if (process.argv[2] !== undefined && isMainThread) children[process.argv[2]](); else main().catch((error) => { console.log('failed', error); process.exit(1); });
