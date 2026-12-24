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

  // Collected objects drop their state.
  const kept = a.live();
  (() => { for (let i = 0; i < 5000; i++) new a.Counter(i).listen(() => i); })();
  for (let i = 0; i < 20 && a.live() > kept + 5; i++) { global.gc(); await turn(); }
  assert.ok(a.live() <= kept + 5, `${a.live() - kept} counters were not dropped`);
  console.log('napi: ok');
}
main().catch((e) => { console.error(e); process.exit(1); });
