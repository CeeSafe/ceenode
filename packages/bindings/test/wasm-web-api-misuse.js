'use strict';
// What a program could do to internalBinding('wasm_web_api') and to WebAssembly.compileStreaming(): call everything with
// anything, on anything and in any order, keep a stream after its end, drop one before it, end the process or the worker
// while V8 compiles; and what the port answers in its own way, where Node stops the process. Run with --expose-internals
// --expose-gc. Prints "wasm_web_api misuse: ok".
const assert = require('assert');
const vm = require('vm');
const { spawnSync } = require('child_process');
const { once } = require('events');
const { Worker } = require('worker_threads');
const { internalBinding } = require('internal/test/binding');
const { wasmStreamingCallback } = require('internal/wasm_web_api');
const binding = internalBinding('wasm_web_api');
const empty = Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
const typed = { headers: { 'Content-Type': 'application/wasm' } };
const tryIt = (fn) => { try { return fn(); } catch { /* as it may */ } };
const boom = () => { throw new Error('boom'); };
const hostile = new Proxy(function() {}, new Proxy({}, { get: (t, k) => (k === 'then' ? undefined : boom) }));
const weird = () => [undefined, null, 0, -1, NaN, 2 ** 53, '', 'x'.repeat(70000), '\ud800', Symbol('s'), 10n, {}, [], Object.create(null), true, boom, hostile, empty, empty.buffer, new Uint8Array(0), new DataView(new ArrayBuffer(3), 1), new Float64Array(2), new SharedArrayBuffer(8), { valueOf: boom, toString: boom }, Promise.resolve(1), globalThis, new Response(empty, typed)];
const quiet = (promise) => { promise?.catch?.(() => {}); return promise; };
const stream = (start = () => WebAssembly.compileStreaming(1)) => new Promise((resolve) => {
  let promise;
  binding.setImplementation((s) => { binding.setImplementation(wasmStreamingCallback); resolve({ s, promise }); });
  promise = quiet(start());
});
const heap = () => { gc(); gc(); return process.memoryUsage().rss; };
const states = async () => {
  const [fresh, finished, aborted, failed] = [await stream(), await stream(), await stream(), await stream()];
  finished.s.push(empty); finished.s.finish(); aborted.s.abort(1); failed.s.push(new Uint8Array(9));
  return [fresh.s, finished.s, aborted.s, failed.s, new (fresh.s.constructor)(), Object.create(fresh.s)];
};

(async () => {
  process.on('unhandledRejection', () => {});
  // Where Node stops the process.
  for (const value of [undefined, null, 1, 'x', {}]) assert.throws(() => binding.setImplementation(value), { code: 'ERR_INVALID_ARG_TYPE' });
  assert.throws(() => binding.setImplementation(), { code: 'ERR_INVALID_ARG_TYPE' });
  {
    const { s, promise } = await stream(); const C = s.constructor;
    assert.throws(() => C(), TypeError);
    for (const value of [undefined, 1, {}, Symbol('x')]) assert.throws(() => s.setURL(value), TypeError);
    assert.throws(() => s.setURL(), TypeError); assert.throws(() => s.setURL('a', 'b'), TypeError);
    assert.throws(() => s.push(), TypeError); assert.throws(() => s.push(empty, 1), TypeError);
    assert.throws(() => s.finish(1), TypeError); assert.throws(() => s.abort(), TypeError);
    s.push(empty); s.finish();
    assert.ok(await promise instanceof WebAssembly.Module);
    for (const [key, ...args] of [['setURL', 'x'], ['push', empty], ['finish'], ['abort', 1]]) {
      assert.throws(() => s[key](...args), { code: 'ERR_INVALID_STATE' });
      assert.throws(() => new C()[key](...args), { code: 'ERR_INVALID_STATE' });
    }
  }
  {
    const { s, promise } = await stream(); s.abort(new RangeError('mine'));
    assert.throws(() => s.abort(2), { code: 'ERR_INVALID_STATE' }); assert.throws(() => s.finish(), { code: 'ERR_INVALID_STATE' });
    await assert.rejects(promise, { name: 'RangeError' });
  }
  // Bytes after V8 has found the first ones wrong.
  { const { s, promise } = await stream(); for (let i = 0; i < 50; i++) { s.push(new Uint8Array(1000)); if (i % 9 === 0) await new Promise(setImmediate); } s.finish(); await assert.rejects(promise, WebAssembly.CompileError); }

  const proto = Object.getPrototypeOf((await stream()).s);
  // Everything with anything, in every state and in any order.
  for (const key of ['setURL', 'push', 'finish', 'abort']) for (const value of weird()) for (const args of [[], [value], [value, value]]) for (const own of (await states()).concat([value])) tryIt(() => Reflect.apply(proto[key], own, args));
  let seed = 7; const next = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const steps = [(s) => s.setURL('u' + next(9)), (s) => s.push(empty), (s) => s.push(empty.subarray(0, next(9))), (s) => s.push(new Uint8Array(next(5000))), (s) => s.finish(), (s) => s.abort(next(3)), () => gc({ type: 'minor' })];
  for (let i = 0; i < 1500; i++) { const { s } = await stream(i % 2 ? undefined : () => WebAssembly.instantiateStreaming(1, hostile)); for (let j = 0; j < 6; j++) { tryIt(() => steps[next(steps.length)](s)); if (next(4) === 0) await null; } }
  for (const value of weird()) { quiet(tryIt(() => WebAssembly.compileStreaming(value))); quiet(tryIt(() => WebAssembly.instantiateStreaming(new Response(empty, typed), value))); quiet(tryIt(() => WebAssembly.compileStreaming(new Response(empty, typed), value))); }
  for (const value of weird()) tryIt(() => Reflect.construct(proto.constructor, [], value));

  // A reader that throws, calls back, or puts another in its place.
  for (const reader of [boom, (s) => { s.finish(); throw 1; }, (s) => { binding.setImplementation(boom); quiet(WebAssembly.compileStreaming(1)); s.abort(1); }, (s) => { s.abort(s); }, (s) => { gc(); s.push(empty); gc(); s.finish(); gc(); }, async () => { throw 1; }]) {
    binding.setImplementation(reader); for (let i = 0; i < 20; i++) quiet(WebAssembly.compileStreaming(1)); await new Promise((r) => setTimeout(r, 5));
  }
  binding.setImplementation(wasmStreamingCallback);
  // Contexts that go while they wait.
  for (let i = 0; i < 60; i++) { quiet(vm.runInNewContext('WebAssembly.compileStreaming(r)', { r: i % 2 ? new Response(empty, typed) : new Promise(() => {}) })); if (i % 10 === 0) gc(); }
  await new Promise((r) => setTimeout(r, 20));

  // Streams that have ended go.
  const round = async (n) => { for (let i = 0; i < n; i++) { const { s } = await stream(); s.push(new Uint8Array(20000)); if (i % 2) s.abort(1); else s.finish(); if (i % 200 === 0) { gc(); await new Promise(setImmediate); } } };
  await round(3000); let least = Infinity;
  for (let i = 0; i < 4; i++) { const before = heap(); await round(3000); least = Math.min(least, heap() - before); }
  assert.ok(least < 25e6, `streams are kept: ${least}`);

  // The end while V8 compiles, or while a source is awaited.
  const big = "const leb=(n)=>{const o=[];do{let b=n&127;n>>>=7;if(n)b|=128;o.push(b);}while(n);return o;};const sec=(id,b)=>[id,...leb(b.length),...b];const N=4000;const f=[];for(let i=0;i<N;i++)f.push(5,0,0x41,...leb(i&63),0x1a,0xb);const m=Uint8Array.from([0,97,115,109,1,0,0,0,...sec(1,[1,0x60,0,0]),...sec(3,[...leb(N),...Array(N).fill(0)]),...sec(10,[...leb(N),...f])]);const typed={headers:{'Content-Type':'application/wasm'}};for(let i=0;i<30;i++){m[m.length-3]=i;WebAssembly.compile(m);WebAssembly.compileStreaming(new Response(m.slice(),typed));}WebAssembly.compileStreaming(new Promise(()=>{}));";
  for (const [end, status] of [['', 0], ['process.exit(4)', 4], ['setImmediate(() => process.exit(4))', 4], ['setTimeout(() => process.exit(4), 3)', 4], ['process.on("beforeExit", () => process.exit(4))', 4], ['setImmediate(() => { throw 1; })', 1]]) {
    const child = spawnSync(process.execPath, ['-e', big + end], { encoding: 'utf8' });
    assert.deepStrictEqual([child.status, child.signal], [status, null], child.stderr);
  }
  for (let i = 0; i < 12; i++) {
    const worker = new Worker(big + ['', 'process.exit(0)', 'require("worker_threads").parentPort.postMessage(1); setInterval(() => {}, 1)', 'require("worker_threads").parentPort.postMessage(1); for (;;);'][i % 4], { eval: true });
    const exit = once(worker, 'exit');
    if (i % 4 > 1) { await once(worker, 'message'); await worker.terminate(); }
    await exit;
  }
  await Promise.all(Array.from({ length: 8 }, async (_, i) => { const worker = new Worker(big + (i % 2 ? '' : 'setTimeout(() => process.exit(0), 5)'), { eval: true }); await once(worker, 'exit'); }));
  console.log('wasm_web_api misuse: ok');
})().catch((e) => { console.error(e); process.exit(1); });
