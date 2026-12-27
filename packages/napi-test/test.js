// node --expose-gc test.js <addon.node>: the napi package, seen from JavaScript.
'use strict';
const assert = require('node:assert');
const { setImmediate: turn } = require('node:timers/promises');
const a = require(require('node:path').resolve(process.argv[2]));

async function main() {
  // Classes, and state that belongs to an object.
  const c = new a.Counter(5);
  assert.strictEqual(c.add(3), 8);
  assert.strictEqual(a.Counter.name, 'Counter');
  assert.ok(c instanceof a.Counter);
  assert.throws(() => a.Counter(1), { name: 'TypeError', code: 'ERR_CONSTRUCT_CALL_REQUIRED' });
  assert.throws(() => new a.Counter('x'), { name: 'TypeError', code: 'ERR_NAPI', message: 'a number was expected' });
  const illegal = (e) => e instanceof TypeError && e.message === 'Illegal invocation' && e.code === undefined;
  assert.throws(() => c.add.call({}, 1), illegal);
  assert.throws(() => c.add.call(undefined, 1), illegal);
  assert.throws(() => c.add.call(5, 1), illegal);

  // One object, one state, one type.
  const o = {};
  a.attachOther(o);
  assert.strictEqual(a.otherOf(o), 7);
  assert.throws(() => c.add.call(o, 1), illegal);
  assert.throws(() => a.otherOf(c), illegal);
  const before = a.live();
  assert.throws(() => a.attachCounter(o), { code: 'ERR_NAPI' });
  assert.throws(() => a.attachCounter(c), { code: 'ERR_NAPI' });
  assert.strictEqual(a.live(), before, 'a refused state is dropped');
  assert.strictEqual(a.otherOf(o), 7);
  assert.strictEqual(c.add(1), 9);

  // References, and calls that nest.
  let heard;
  c.listen((n) => { heard = n; c.add(1); return 'ok'; });
  global.gc();
  assert.strictEqual(c.notify(), 'ok');
  assert.strictEqual(heard, 9);
  assert.strictEqual(c.add(0), 10);
  assert.strictEqual(c.notify(), undefined);

  // Values.
  for (const s of ['', 'a', 'é€😀', 'x'.repeat(100000), 'a\0b']) assert.strictEqual(a.echo(s), s);
  assert.strictEqual(a.echo('\ud800'), '\ufffd');
  assert.throws(() => a.echo(1), { name: 'TypeError', message: 'a string was expected' });
  assert.deepStrictEqual(a.bufferTwice(Buffer.from('ab')), Buffer.from('abab'));
  assert.deepStrictEqual(a.bufferTwice(Buffer.alloc(0)), Buffer.alloc(0));
  assert.strictEqual(a.latin1(Buffer.from([0x61, 0, 0x80, 0xff])), 'a\0\x80\xff');
  assert.strictEqual(a.latin1(Buffer.alloc(0)), '');
  assert.strictEqual(a.utf16([0x61, 0, 0xd83d, 0xde00, 0xdc00]), 'a\0😀\udc00');
  assert.strictEqual(a.utf16([]), '');
  const block = Buffer.from('abcdef');
  assert.strictEqual(a.overwrite(block, Buffer.from('XY')).toString(), 'XYcdef');
  assert.strictEqual(a.overwrite(block.subarray(1, 3), Buffer.from('12')).toString(), '12');
  assert.throws(() => a.overwrite(block.subarray(1, 3), Buffer.from('123')), { code: 'ERR_NAPI' });
  assert.strictEqual(a.overwrite(block, block.subarray(2)).toString(), '2defef'); // the same memory
  a.overwrite(Buffer.alloc(0), Buffer.alloc(0));
  assert.strictEqual(block.toString(), '2defef');
  for (const wrong of [{}, 'ab', null, new ArrayBuffer(4)]) assert.throws(() => a.overwrite(wrong, block), { code: 'ERR_NAPI' });
  const kinds = [undefined, null, true, 1, 's', Symbol('s'), {}, () => {}, 1n];
  assert.deepStrictEqual(kinds.map(a.kindOf),
    ['undefined', 'null', 'boolean', 'number', 'string', 'symbol', 'object', 'function', 'bigint']);
  assert.strictEqual(a.kindOf(), 'undefined');
  assert.strictEqual(a.countArguments(), 0);
  assert.strictEqual(a.countArguments(1, 2, 3), 3);
  assert.strictEqual(a.countArguments(...Array(16).fill(0)), 16);
  a.countArguments(...Array(40).fill(0)); // more than a scope holds

  // Exceptions pass through.
  assert.throws(a.fail, { name: 'Error', code: 'ERR_TEST', message: 'as asked' });
  const thrown = new RangeError('mine');
  assert.throws(() => a.callIt(() => { throw thrown; }), (e) => e === thrown);
  assert.strictEqual(a.callIt((x) => x * 2, 21), 42);
  assert.throws(() => a.callIt(5), { name: 'TypeError', code: 'ERR_NAPI' });

  // Numbers as V8 converts them.
  assert.deepStrictEqual(['12', { valueOf: () => 7 }, 2 ** 32 + 3, NaN, undefined, null, true, [4]].map(a.toInt32),
    [12, 7, 3, 0, 0, 0, 1, 4]);
  assert.throws(() => a.toInt32(Symbol('s')), TypeError);
  assert.throws(() => a.toInt32({ valueOf() { throw thrown; } }), (e) => e === thrown);

  // Callbacks as from the event loop: async_hooks sees them, and what they throw is uncaught.
  const ah = require('node:async_hooks');
  const events = [];
  const ids = new Set();
  const hooks = ah.createHook({
    init(id, type, trigger, resource) { if (type === 'TESTCALL') { ids.add(id); events.push(`init ${resource.tag}`); } },
    before(id) { if (ids.has(id)) events.push('before'); },
    after(id) { if (ids.has(id)) events.push('after'); },
    destroy(id) { if (ids.has(id)) events.push('destroy'); },
  }).enable();
  const resource = { tag: 'r' };
  assert.strictEqual(a.callBack(function(x) {
    events.push(`call ${this === resource} ${x} ${ah.executionAsyncResource() === resource}`);
    return x + 1;
  }, resource, 41), 42);
  await turn(); await turn();
  assert.deepStrictEqual(events.splice(0), ['init r', 'before', 'call true 41 true', 'after', 'destroy']);
  let caught = [];
  const uncaught = (e) => { caught.push(e); events.push('uncaught'); };
  process.on('uncaughtException', uncaught);
  assert.strictEqual(a.callBack(() => { throw thrown; }, resource, 0), undefined);
  // Edge.js closes the scope as failed, as Node's own callbacks do; Node's N-API cannot, and emits after again.
  const edge = require('node:path').basename(process.execPath).startsWith('edge');
  await turn(); await turn();
  assert.deepStrictEqual(events.splice(0), ['init r', 'before', 'uncaught', 'after', ...(edge ? [] : ['after']), 'destroy']);
  a.enterRaise();
  process.removeListener('uncaughtException', uncaught);
  hooks.disable();
  assert.strictEqual(caught[0], thrown);
  assert.deepStrictEqual([caught.length, caught[1].code, caught[1].message], [2, 'ERR_ENTERED', 'from an entry']);

  // Calls in a context, as Node's parser makes them: a throw stays pending for the caller, or goes to uncaughtException.
  events.splice(0);
  hooks.enable();
  assert.strictEqual(a.callIn(function(x) { events.push(`call ${this === resource} ${x}`); return x * 2; }, resource, 4), 8);
  assert.throws(() => a.callIn(() => { throw thrown; }, resource, 0), (e) => e === thrown);
  process.on('uncaughtException', uncaught);
  caught = [];
  assert.strictEqual(a.callIn(() => { throw thrown; }, resource, 0, true), 'reported');
  assert.strictEqual(a.callIn((x) => x, resource, 'after', true), 'after');
  process.removeListener('uncaughtException', uncaught);
  await turn(); await turn();
  hooks.disable();
  assert.deepStrictEqual(caught, [thrown]);
  // Node's N-API runs after hooks where Edge.js's closes the scope as failed, as above.
  assert.deepStrictEqual(events.splice(0).filter((e) => !e.startsWith('init') && e !== 'destroy'),
    ['before', 'call true 4', 'after', 'before', ...(edge ? [] : ['after']), 'before', 'uncaught', 'after',
      ...(edge ? [] : ['after']), 'before', 'after']);
  // A pending exception taken; an entry's throw left pending for the call beneath it.
  assert.strictEqual(a.takeThrown(() => { throw thrown; }), thrown);
  assert.strictEqual(a.takeThrown(() => { throw undefined; }), undefined);
  assert.strictEqual(a.takeThrown(() => {}), 'none');
  assert.throws(() => a.reenterRaise(), { code: 'ERR_ENTERED', message: 'from an entry' });
  // A weak reference gives its object until the engine collects it.
  const holder = {};
  let target = { t: 1 };
  a.attachWeak(holder, target);
  assert.strictEqual(a.weakTarget(holder), target);
  target = null;
  for (let i = 0; i < 10 && a.weakTarget(holder) !== null; i++) { globalThis.gc(); await turn(); }
  assert.strictEqual(a.weakTarget(holder), null);
  // ToNumber, as JavaScript's Number() but for BigInt.
  assert.strictEqual(a.toNumber('12'), 12);
  assert.strictEqual(a.toNumber({ valueOf() { return 3.5; } }), 3.5);
  assert(Number.isNaN(a.toNumber(undefined)));
  assert.strictEqual(a.toNumber(null), 0);
  assert.throws(() => a.toNumber(Symbol('s')), TypeError);
  assert.throws(() => a.toNumber(1n), TypeError);
  assert.throws(() => a.toNumber({ valueOf() { throw thrown; } }), (e) => e === thrown);
  assert.strictEqual(a.hasLoop(), true);

  // String(value), a property by any key, read-only properties, errors with properties, arrays, the env's id.
  assert.deepStrictEqual([5, -0, null, undefined, true, 10n, 'x\0y', '\u{1F600}', [1, [2]], { toString: () => 'own' }].map(a.text),
    ['5', '0', 'null', 'undefined', 'true', '10', 'x\0y', '\u{1F600}', '1,2', 'own']);
  assert.throws(() => a.text(Symbol('s')), TypeError);
  assert.throws(() => a.text({ toString() { throw thrown; } }), (e) => e === thrown);
  const key = Symbol('key');
  // (On a primitive, Node's N-API converts it to an object and Edge.js's refuses: not asked here.)
  assert.deepStrictEqual([a.lookup({ k: 1 }, 'k'), a.lookup({ [key]: 2 }, key), a.lookup([7, 8], 1), a.lookup({}, 'none')],
    [1, 2, 8, undefined]);
  assert.throws(() => a.lookup({ get k() { throw thrown; } }, 'k'), (e) => e === thrown);
  assert.throws(() => a.lookup(undefined, 'k'), TypeError);
  const fixed = a.readOnly();
  assert.deepStrictEqual(Object.getOwnPropertyDescriptor(fixed, 'fixed'), { value: 7, writable: false, enumerable: true, configurable: true });
  assert.throws(() => { 'use strict'; fixed.fixed = 8; }, TypeError);
  delete fixed.fixed;
  assert.strictEqual('fixed' in fixed, false);
  assert.throws(() => a.raiseWith('with extra'), (e) => e instanceof Error && e.constructor === Error &&
    e.message === 'with extra' && e.extra === 5 && !('code' in e));
  // V8's IsArray, which a Proxy is not, unlike Array.isArray.
  assert.deepStrictEqual([[], [1], new Array(3), {}, 'a', null, new Proxy([], {}), { length: 0 }].map(a.isArray),
    [true, true, true, false, false, false, false, false]);
  const id = a.envId();
  assert.ok(id > 0 && a.envId() === id);
  const otherId = await new Promise((resolve, reject) => {
    const w = new (require('node:worker_threads').Worker)(`require('worker_threads').parentPort.postMessage(
      require(${JSON.stringify(require('node:path').resolve(process.argv[2]))}).envId())`, { eval: true });
    w.once('message', resolve); w.once('error', reject);
  });
  assert.ok(otherId > 0 && otherId !== id, 'a worker has an env of its own');

  // BigInts.
  assert.deepStrictEqual(a.bigints(5), [-5n, 18446744073709551615n]);
  assert.deepStrictEqual(a.int64(-7n), [-7, true]);
  assert.deepStrictEqual(a.int64(2n ** 64n + 3n), [3, false]);
  assert.deepStrictEqual(a.int64(2n ** 63n), [-(2 ** 63), false]);
  assert.throws(() => a.int64(5), { code: 'ERR_NAPI', message: 'a BigInt was expected' });

  // Typed arrays over one buffer, and their elements.
  const [f64, u32] = a.views();
  assert.ok(f64 instanceof Float64Array && u32 instanceof Uint32Array && f64.buffer === u32.buffer);
  assert.deepStrictEqual([f64.length, u32.length, u32.byteOffset, f64.buffer.byteLength], [2, 3, 16, 32]);
  assert.deepStrictEqual([...f64, ...u32], [0, 0, 0, 0, 0]);
  assert.strictEqual(a.setFloat64(f64, 1, -2.5), true);
  assert.strictEqual(a.setFloat64(f64, 2, 1), false);
  assert.strictEqual(f64[1], -2.5);
  u32[2] = 4294967295;
  assert.strictEqual(a.getUint32(u32, 2), 4294967295);
  assert.strictEqual(a.getUint32(u32, 3), null);
  assert.strictEqual(a.getUint32(f64, 0), null, 'another kind of view');
  assert.strictEqual(a.setFloat64(u32, 0, 1), false);
  for (const other of [{}, [1], new ArrayBuffer(8), new DataView(new ArrayBuffer(8)), 1, null]) {
    assert.strictEqual(a.getUint32(other, 0), null);
    assert.strictEqual(a.setFloat64(other, 0, 1), false);
  }
  structuredClone(f64.buffer, { transfer: [f64.buffer] });
  assert.strictEqual(a.setFloat64(f64, 0, 1), false, 'detached');
  assert.strictEqual(a.getUint32(u32, 0), null, 'detached');
  assert.throws(() => a.badView(16, 3, 0), { name: 'RangeError', code: 'ERR_NAPI_INVALID_TYPEDARRAY_LENGTH' });
  assert.throws(() => a.badView(16, 1, 4), { name: 'RangeError', code: 'ERR_NAPI_INVALID_TYPEDARRAY_ALIGNMENT' });

  // Properties defined, removed, compared; classes constructed; state found without a throw.
  for (const [w, e, c] of [[false, false, false], [true, false, true], [false, true, false], [true, true, true]]) {
    const o = {};
    a.define(o, w, e, c);
    const d = Object.getOwnPropertyDescriptor(o, 'x');
    assert.deepStrictEqual([d.value, d.writable, d.enumerable, d.configurable], [1, w, e, c]);
    assert.strictEqual(a.removeX(o), c);
    assert.strictEqual('x' in o, !c);
  }
  const symbol = Symbol('k');
  for (const [key, w, e, c] of [['k', false, true, false], [symbol, true, false, true], ['', true, true, true],
    ['\u00e9\u{1F600}', false, false, false]]) {
    const o = {};
    a.defineKey(o, key, 7, w, e, c);
    const d = Object.getOwnPropertyDescriptor(o, key);
    assert.deepStrictEqual([d.value, d.writable, d.enumerable, d.configurable], [7, w, e, c]);
  }
  // Node's N-API throws a TypeError here; Edge.js's fails the call, which is an Error.
  assert.throws(() => a.defineKey(Object.freeze({}), 'k', 1, true, true, true));
  assert.throws(() => a.defineKey({}, 5, 1, true, true, true));
  assert.strictEqual(a.rawEnv(), true);
  for (const v of [0, -0, NaN, '', null, undefined, false, 0n]) assert.strictEqual(a.truthy(v), false);
  for (const v of [1, 'x', {}, [], () => {}, Symbol('s'), 1n, new Boolean(false)]) assert.strictEqual(a.truthy(v), true);
  for (const v of [Buffer.alloc(1), new Uint8Array(1), new Float64Array(1), new DataView(new ArrayBuffer(2))]) {
    assert.strictEqual(a.isView(v), true);
  }
  for (const v of [new ArrayBuffer(1), [], {}, 'x', null]) assert.strictEqual(a.isView(v), false);
  for (const n of [0, 1, 300]) {
    const b = a.filledBuffer(n);
    assert(Buffer.isBuffer(b));
    assert.strictEqual(b.length, n);
    assert.deepStrictEqual([...b], Array.from({ length: n }, (_, i) => i & 255));
  }
  for (const n of [0, -1, 1, 2147483647, 2147483648, 2147485776, 4294967296, -2147483649, 2 ** 53, -(2 ** 53), 2 ** 62]) {
    assert.strictEqual(a.numberInt64(n), n);
  }
  assert.strictEqual(a.numberInt64(1.9), 1);
  assert.strictEqual(a.numberInt64(-1.9), -1);
  assert.strictEqual(a.numberInt64(2 ** 63), 2 ** 63);
  assert.strictEqual(a.numberInt64(-(2 ** 64)), -(2 ** 63));
  assert.strictEqual(a.numberInt64(Infinity), 2 ** 63);
  assert.strictEqual(a.numberInt64(NaN), 0);
  assert(Object.is(a.numberInt64(-0), 0));
  assert.strictEqual(a.removeX(Object.freeze({ x: 1 })), false);
  assert.strictEqual(a.same(c, c), true);
  assert.strictEqual(a.same(NaN, NaN), false);
  assert.strictEqual(a.same('a', 'a'), true);
  assert.strictEqual(a.same({}, {}), false);
  const made = a.construct(a.Counter, 9);
  assert.ok(made instanceof a.Counter);
  assert.strictEqual(made.add(1), 10);
  assert.throws(() => a.construct(a.Counter, 'x'), { code: 'ERR_NAPI' });
  assert.throws(() => a.construct(() => {}, 1), TypeError);
  assert.strictEqual(a.isCounter(made), true);
  // null is left out: Node's N-API throws converting it to an object, where Edge.js's refuses it.
  for (const other of [o, {}, 1, 'x', Object.create(made)]) assert.strictEqual(a.isCounter(other), false);
  assert.throws(() => a.raiseRange(), { name: 'RangeError', code: 'ERR_TEST_RANGE', message: 'out of range' });

  // Strings as UTF-16 and UTF-8; the bytes of buffers and views; Uint8Arrays; a pending exception cleared.
  const [list, utf8] = a.units('a\u00e9\ud83d\ude00\ud800');
  assert.deepStrictEqual(list, [0x61, 0xe9, 0xd83d, 0xde00, 0xd800]);
  assert.ok(utf8 instanceof Uint8Array && !Buffer.isBuffer(utf8) && utf8.buffer.byteLength === utf8.length);
  assert.deepStrictEqual([...utf8], [0x61, 0xc3, 0xa9, 0xf0, 0x9f, 0x98, 0x80, 0xef, 0xbf, 0xbd]);
  assert.deepStrictEqual(a.units(''), [[], new Uint8Array(0)]);
  const ab = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer;
  assert.deepStrictEqual(a.contentsOf(ab), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepStrictEqual(a.contentsOf(new Uint16Array(ab, 2, 2)), [3, 4, 5, 6]);
  assert.deepStrictEqual(a.contentsOf(new DataView(ab, 7)), [8]);
  assert.deepStrictEqual(a.contentsOf(new Float64Array(ab)), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepStrictEqual(a.contentsOf(Buffer.from('hi')), [0x68, 0x69]);
  assert.deepStrictEqual(a.contentsOf(new ArrayBuffer(0)), []);
  assert.deepStrictEqual(a.contentsOf(new Uint8Array(new SharedArrayBuffer(2))), [0, 0]);
  for (const other of [{}, [1], 'ab', 5, null, new SharedArrayBuffer(2)]) assert.strictEqual(a.contentsOf(other), null);
  const shared = new SharedArrayBuffer(3);
  new Uint8Array(shared).set([7, 8, 9]);
  assert.deepStrictEqual(a.anyContentsOf(shared), [7, 8, 9]);
  assert.deepStrictEqual(a.anyContentsOf(new SharedArrayBuffer(0)), []);
  assert.deepStrictEqual(a.anyContentsOf(new DataView(shared, 1)), [8, 9]);
  assert.deepStrictEqual(a.anyContentsOf(ab), [1, 2, 3, 4, 5, 6, 7, 8]);
  for (const other of [{}, [1], 'ab', 5, null]) assert.strictEqual(a.anyContentsOf(other), null);

  // Values kept for the env, under a type each; a Worker's env has its own, which go with it.
  assert.strictEqual(a.keptFirst(), null);
  const first = { first: true };
  a.keepFirst(first);
  assert.strictEqual(a.keptFirst(), first);
  assert.strictEqual(a.keptSecond(), null);
  const again = () => {};
  a.keepFirst(again);
  assert.strictEqual(a.keptFirst(), again);
  a.keepFirst(first);
  {
    const { Worker } = require('node:worker_threads');
    const w = new Worker(`const a = require(${JSON.stringify(require('node:path').resolve(process.argv[2]))});
      const { parentPort } = require('node:worker_threads');
      const before = a.keptFirst();
      for (let i = 0; i < 1000; i++) a.keepFirst({ i });
      parentPort.postMessage([before, a.keptFirst().i]);`, { eval: true });
    const [before, last] = await new Promise((resolve) => w.once('message', resolve));
    assert.deepStrictEqual([before, last], [null, 999]);
    await new Promise((resolve) => w.once('exit', resolve));
  }
  global.gc();
  assert.strictEqual(a.keptFirst(), first);
  assert.strictEqual(a.isUint8(new Uint8Array(0)), true);
  assert.strictEqual(a.isUint8(Buffer.alloc(1)), true);
  for (const other of [new Int8Array(1), new Uint8ClampedArray(1), new ArrayBuffer(1), {}, null]) assert.strictEqual(a.isUint8(other), false);
  const words = new Uint32Array(2);
  assert.strictEqual(a.setUint32(words, 1, 4294967295), true);
  assert.strictEqual(a.setUint32(words, 2, 1), false);
  assert.strictEqual(a.setUint32(new Int32Array(2), 0, 1), false);
  assert.deepStrictEqual([...words], [0, 4294967295]);
  assert.strictEqual(a.caught(() => { throw new Error('x'); }), 'cleared');
  assert.strictEqual(a.caught(() => {}), 'none');
  assert.throws(() => a.typeErrorWith(5), (e) => e instanceof TypeError && e.code === 'ERR_TEST' &&
    e.message === 'made' && e.extra === 5 && Object.keys(e).join() === 'code,extra');

  // Cleanup hooks run at the env's teardown, unless taken back.
  const { Worker } = require('node:worker_threads');
  const cleanedBefore = a.cleaned();
  const w = new Worker(`const a = require(${JSON.stringify(require('node:path').resolve(process.argv[2]))});
    a.hook(1, true); a.hook(100, false); a.hook(1000, true);`, { eval: true });
  await new Promise((resolve) => w.once('exit', resolve));
  assert.strictEqual(a.cleaned() - cleanedBefore, 1001);

  // Work on the pool.
  assert.strictEqual(await a.sum(1000), 500500);
  await assert.rejects(a.sum(13), { code: 'ERR_UNLUCKY', message: 'thirteen' });
  assert.deepStrictEqual(await Promise.all(Array.from({ length: 200 }, (_, i) => a.sum(i + 14))),
    Array.from({ length: 200 }, (_, i) => ((i + 14) * (i + 15)) / 2));

  // Promises, settled once.
  assert.strictEqual(await a.promised(5, false), 5);
  await assert.rejects(a.promised(new Error('no'), true), { message: 'no' });

  // Collected objects drop their state.
  const kept = a.live();
  (() => { for (let i = 0; i < 5000; i++) new a.Counter(i).listen(() => i); })();
  for (let i = 0; i < 20 && a.live() > kept + 5; i++) { global.gc(); await turn(); }
  assert.ok(a.live() <= kept + 5, `${a.live() - kept} counters were not dropped`);
  console.log('napi: ok');
}
main().catch((e) => { console.error(e); process.exit(1); });
