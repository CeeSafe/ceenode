'use strict';
// The encoding binding misused: the arguments that Node CHECKs and aborts on, buffers detached, resized or shared while
// in use, getters that run in the middle, very large inputs, many envs (workers) with their own results, and memory
// over many rounds. Run with --expose-internals --expose-gc. Prints "encoding misuse: ok".
const assert = require('assert');
const { internalBinding } = require('internal/test/binding');
const { Worker, isMainThread, parentPort } = require('worker_threads');
const b = internalBinding('encoding_binding');

if (!isMainThread) {
  // Each env has its results of its own.
  const out = new Uint8Array(4);
  for (let i = 0; i < 2000; i++) {
    b.encodeInto('é😀', out);
    assert.deepStrictEqual([...b.encodeIntoResults], [1, 2]);
  }
  parentPort.postMessage(b.decodeUTF8(new Uint8Array([0xe2, 0x82, 0xac]), false, true));
  return;
}

function throws(fn, check) {
  let error;
  try { fn(); } catch (e) { error = e; }
  assert(error, `expected a throw from ${fn}`);
  if (check) check(error);
}
const typeError = (e) => assert(e instanceof TypeError, e.stack);
const rss = () => process.memoryUsage().rss;
const results = b.encodeIntoResults;

// What Node CHECKs, and aborts on: these throw.
for (const bad of [undefined, null, 5, {}, [], Symbol('s'), 1n, new String('x'), () => 'x']) {
  throws(() => b.encodeInto(bad, new Uint8Array(4)), typeError);
  throws(() => b.encodeUtf8String(bad), typeError);
  throws(() => b.toASCII(bad), typeError);
  throws(() => b.toUnicode(bad), typeError);
}
for (const bad of [undefined, null, 'x', [], new Uint16Array(2), new Int8Array(2), new Uint8ClampedArray(2),
  new DataView(new ArrayBuffer(2)), new ArrayBuffer(2), {}, Buffer.prototype]) {
  throws(() => b.encodeInto('x', bad), typeError);
}
throws(() => b.encodeInto(), typeError);
throws(() => b.encodeUtf8String(), typeError);
throws(() => b.decodeUTF8(), typeError);
throws(() => b.toASCII(), typeError);
throws(() => b.toUnicode(), typeError);

// The functions on other receivers, and called with new.
for (const name of ['encodeInto', 'encodeUtf8String', 'decodeUTF8', 'toASCII', 'toUnicode']) {
  const f = b[name];
  assert.doesNotThrow(() => { try { f.call({}, 'x', new Uint8Array(2)); } catch (e) { if (!(e instanceof TypeError)) throw e; } });
}

// Buffers that change under the call: detached, zero-length, resizable, shared, and getters on the way.
const detached = new ArrayBuffer(8);
const view = new Uint8Array(detached);
structuredClone(detached, { transfer: [detached] });
b.encodeInto('abc', view);
assert.deepStrictEqual([...results], [0, 0]);
assert.strictEqual(b.decodeUTF8(view, false, true), '');
const growing = new ArrayBuffer(4, { maxByteLength: 1 << 20 });
const tracking = new Uint8Array(growing);
b.encodeInto('abcdefgh', tracking);
assert.deepStrictEqual([...results], [4, 4]);
growing.resize(1 << 20);
b.encodeInto('x'.repeat(1 << 20), tracking);
assert.deepStrictEqual([...results], [1 << 20, 1 << 20]);
growing.resize(0);
b.encodeInto('abc', tracking);
assert.deepStrictEqual([...results], [0, 0]);
const sharedView = new Uint8Array(new SharedArrayBuffer(16));
b.encodeInto('shared', sharedView);
assert.strictEqual(b.decodeUTF8(sharedView.buffer, false, false).slice(0, 6), 'shared');
const tricky = new Uint8Array(4);
Object.defineProperty(tricky, 'length', { get() { throw new Error('not read'); } });
Object.defineProperty(tricky, 'buffer', { get() { throw new Error('not read'); } });
b.encodeInto('ab', tricky);
assert.deepStrictEqual([...results], [2, 2]);
// A SharedArrayBuffer whose byteLength getter is replaced, and a global SharedArrayBuffer taken away.
const sab = new SharedArrayBuffer(3);
new Uint8Array(sab).set([0x61, 0x62, 0x63]);
const saved = Object.getOwnPropertyDescriptor(SharedArrayBuffer.prototype, 'byteLength');
Object.defineProperty(SharedArrayBuffer.prototype, 'byteLength', { get() { return 1e9; }, configurable: true });
const afterPatch = (() => { try { return b.decodeUTF8(sab, false, false); } catch (e) { return e; } })();
Object.defineProperty(SharedArrayBuffer.prototype, 'byteLength', saved);
assert(afterPatch === 'abc' || afterPatch instanceof TypeError, String(afterPatch));
const savedShared = globalThis.SharedArrayBuffer;
globalThis.SharedArrayBuffer = undefined;
const without = (() => { try { return b.decodeUTF8(sab, false, false); } catch (e) { return e; } })();
globalThis.SharedArrayBuffer = savedShared;
assert(without === 'abc' || without instanceof TypeError, String(without));
for (const spoof of [Object.create(SharedArrayBuffer.prototype), { [Symbol.toStringTag]: 'SharedArrayBuffer' },
  new Proxy(sab, {}), Object.setPrototypeOf({}, sab)]) {
  throws(() => b.decodeUTF8(spoof, false, false), typeError);
}
// Flags that are not booleans count as false, and nothing is read from them.
const flag = { valueOf() { throw new Error('not read'); }, [Symbol.toPrimitive]() { throw new Error('not read'); } };
assert.strictEqual(b.decodeUTF8(new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0xff]), flag, flag), 'a\ufffd');

// Large inputs.
const huge = 'é'.repeat(1 << 24);
const encoded = b.encodeUtf8String(huge);
assert.strictEqual(encoded.length, 1 << 25);
assert.strictEqual(b.decodeUTF8(encoded, false, true).length, 1 << 24);
const into = new Uint8Array((1 << 25) - 1);
b.encodeInto(huge, into);
assert.deepStrictEqual([...results], [(1 << 24) - 1, (1 << 25) - 2]);
const tooLong = new Uint8Array(0x20000000);
throws(() => b.decodeUTF8(tooLong, false, false), (e) => assert.strictEqual(e.code, 'ERR_STRING_TOO_LONG'));
throws(() => b.decodeUTF8(tooLong, false, true), (e) => assert.strictEqual(e.code, 'ERR_STRING_TOO_LONG'));
for (const length of [0, 1, 63, 64, 253, 254, 255, 256, 1 << 16, 1 << 20]) {
  for (const unit of ['a', 'ü', '😀', '-', '.', 'xn--', '\ud800', '\u0000']) {
    const domain = unit.repeat(length);
    assert.strictEqual(typeof b.toASCII(domain), 'string');
    assert.strictEqual(typeof b.toUnicode(domain), 'string');
  }
}

// Workers, each with its own results, and ended while they encode.
let left = 8;
for (let i = 0; i < 8; i++) {
  const w = new Worker(__filename);
  w.on('message', (m) => assert.strictEqual(m, '€'));
  w.on('error', (e) => assert.fail(e));
  if (i % 2) setTimeout(() => w.terminate(), i);
  w.on('exit', () => { if (--left === 0) rounds(); });
}

// Memory over many rounds.
function rounds() {
  globalThis.gc();
  const before = rss();
  const dest = new Uint8Array(64);
  for (let round = 0; round < 30; round++) {
    for (let i = 0; i < 20000; i++) {
      b.encodeInto('é😀ab', dest);
      b.encodeUtf8String('héllo wörld 😀');
      b.decodeUTF8(dest, i % 2 === 0, i % 3 === 0);
      if (i % 50 === 0) { b.toASCII('münchen.de'); b.toUnicode('xn--mnchen-3ya.de'); }
    }
    globalThis.gc();
  }
  globalThis.gc();
  assert(rss() - before < 60e6, `rounds kept ${rss() - before} bytes`);
  console.log('encoding misuse: ok');
}
