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
  assert.throws(() => c.add.call({}, 1), { code: 'ERR_NAPI' });
  assert.throws(() => c.add.call(undefined, 1), { code: 'ERR_NAPI' });

  // One object, one state, one type.
  const o = {};
  a.attachOther(o);
  assert.strictEqual(a.otherOf(o), 7);
  assert.throws(() => c.add.call(o, 1), { code: 'ERR_NAPI' });
  assert.throws(() => a.otherOf(c), { code: 'ERR_NAPI' });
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
