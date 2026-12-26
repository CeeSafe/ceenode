'use strict';
// The buffer binding misused: the calls where Node stops the process (arguments of the wrong kinds, counts or
// values), which throw here; offsets and counts past the end; indices whose valueOf detaches, shrinks or throws;
// values and views that share memory with their target; views of every kind, over detached, resizable and shared
// memory; sizes that cannot be had; and memory over many rounds.
// Run with --expose-internals --expose-gc. Prints "buffer misuse: ok".
const assert = require('assert');
const fs = require('fs');
const { internalBinding } = require('internal/test/binding');
const b = internalBinding('buffer');

const threw = (f, what) => {
  let error;
  try { f(); } catch (e) { error = e; }
  assert(error instanceof Error, `${what}: did not throw`);
  return error;
};
const hexOf = (v) => Array.from(new Uint8Array(v.buffer, v.byteOffset, v.byteLength), (x) => x.toString(16).padStart(2, '0')).join('');
const boom = { valueOf() { throw new RangeError('boom'); } };
const slices = ['asciiSlice', 'base64Slice', 'base64urlSlice', 'latin1Slice', 'hexSlice', 'ucs2Slice', 'utf8Slice'];
const writes = ['base64Write', 'base64urlWrite', 'hexWrite', 'ucs2Write', 'asciiWriteStatic', 'latin1WriteStatic', 'utf8WriteStatic'];
const junk = [undefined, null, true, 0, 1, -1, 1.5, NaN, Infinity, 2 ** 32, 2 ** 53, 10n, 'x', '', Symbol('s'), {}, [], () => {}, new ArrayBuffer(8),
  new SharedArrayBuffer(8), new Uint8Array(8), new Uint16Array(3), new DataView(new ArrayBuffer(8)), new Date(0), /x/, boom, Object.create(null),
  new Proxy({}, {}), new Proxy(new Uint8Array(4), {})];

// Every function with nothing, and with every kind of value in every place: an answer or an error, never a stop.
{
  let calls = 0;
  const names = Object.keys(b).filter((k) => typeof b[k] === 'function' && k !== 'setBufferPrototype');
  for (const name of names) {
    try { b[name](); } catch {}
    for (const x of junk) {
      for (const args of [[x], [x, x], [new Uint8Array(8), x], [x, new Uint8Array(8)], [new Uint8Array(8), 'YWJj', x], [new Uint8Array(8), 'YWJj', 0, x],
        [new Uint8Array(8), x, x, x, x, x], [new Uint8Array(8), new Uint8Array(8), x, x, x, x], [new Uint8Array(8), 'ab', x, x, x],
        [new ArrayBuffer(8), x, new ArrayBuffer(8), x, x], [x, 0, x, 0, 1], [new Uint8Array(8), 1, x, true], [new Uint8Array(8), 'a', 0, x, true],
        [new Uint8Array(8), 'a', 0, 1, x], [new Uint8Array(8), x, 0, 1, true], [x, x, x, x, x, x, x]]) {
        try { b[name](...args); } catch {}
        calls++;
      }
    }
  }
  assert(calls > 10000);
  // Buffer.prototype is the one bootstrap gave; another value is refused, and nothing takes its place.
  for (const x of [undefined, null, 1, 'x', Symbol('s')]) {
    if (b.setBufferPrototype) threw(() => b.setBufferPrototype(x), 'setBufferPrototype');
  }
  assert.strictEqual(b.setBufferPrototype, undefined);
  assert(fs.readFileSync(__filename) instanceof Buffer);
  assert.strictEqual(Object.getPrototypeOf(Buffer.allocUnsafe(4)), Buffer.prototype);
}

// Offsets and counts past the end: errors, with the memory as it was.
{
  for (const name of writes) {
    for (const offset of [5, 6, 100, 2 ** 31, 2 ** 32 + 1, 2 ** 53, Infinity]) {
      const room = new Uint8Array(4).fill(0x2e);
      const e = threw(() => b[name](room, 'YWJjZGVm', offset), `${name} ${offset}`);
      assert.strictEqual(e.name, 'RangeError');
      assert.strictEqual(hexOf(room), '2e2e2e2e');
    }
    for (const offset of [-1, -Infinity, -(2 ** 40)]) {
      assert.strictEqual(threw(() => b[name](new Uint8Array(4), 'YWJj', offset), name).code, 'ERR_OUT_OF_RANGE');
      assert.strictEqual(threw(() => b[name](new Uint8Array(4), 'YWJj', 0, offset), name).code, 'ERR_OUT_OF_RANGE');
    }
    // A length past the room is the room's.
    const room = new Uint8Array(4).fill(0x2e);
    assert(b[name](room, '6162636465666768', 2, 2 ** 40) <= 2);
    assert.strictEqual(hexOf(room).slice(0, 4), '2e2e');
    assert.strictEqual(b[name](room, 'YWJj', 4), 0);
  }
  const source = Uint8Array.from([1, 2, 3, 4]);
  for (const args of [[0, 0, 5], [1, 0, 4], [0, 1, 4], [5, 0, 0], [0, 5, 0], [4, 4, 1], [0, 0, 2 ** 32 - 1], [2 ** 32 - 1, 0, 1], [0, 2 ** 32 - 1, 2 ** 32 - 1]]) {
    const target = new Uint8Array(4);
    threw(() => b.copy(source, target, ...args), `copy ${args}`);
    assert.strictEqual(hexOf(target), '00000000');
    const to = new ArrayBuffer(4);
    threw(() => b.copyArrayBuffer(to, args[0], source.buffer, args[1], args[2]), `copyArrayBuffer ${args}`);
    assert.strictEqual(hexOf(new Uint8Array(to)), '00000000');
  }
  for (const args of [[-1, 0, 0], [0, -1, 0], [0, 0, -1], [0.5, 0, 0], ['0', 0, 1], [0, 0, 2 ** 32], [undefined, 0, 1], [0, 0]]) {
    threw(() => b.copy(source, new Uint8Array(4), ...args), `copy ${args}`);
    threw(() => b.copyArrayBuffer(new ArrayBuffer(4), args[0], source.buffer, args[1], args[2]), `copyArrayBuffer ${args}`);
  }
  threw(() => b.copyArrayBuffer(new Uint8Array(4), 0, new ArrayBuffer(4), 0, 1), 'copyArrayBuffer view');
  threw(() => b.copyArrayBuffer(new ArrayBuffer(4), 0, new Uint8Array(4), 0, 1), 'copyArrayBuffer view');
  // A comparison's ends past the buffers compare what there is.
  const x = Uint8Array.from([1, 2, 3, 4]);
  const y = Uint8Array.from([1, 2, 3, 4]);
  assert.strictEqual(b.compareOffset(x, y, 0, 0, 2 ** 40, 2 ** 40), 0);
  assert.strictEqual(b.compareOffset(x, y, 0, 0, 100, 4), -1);
  assert.strictEqual(b.compareOffset(x, y, 0, 0, 4, 100), 1);
  assert.strictEqual(b.compareOffset(x, y, 2, 0, 1000, 2), -1);
  assert.strictEqual(b.compareOffset(x, y.subarray(0, 2), 0, 0, 4, 4), 0);
  assert.strictEqual(b.compareOffset(x, Uint8Array.from([1, 2, 9, 9]).subarray(0, 2), 0, 0, 4, 4), 0);
  threw(() => b.compareOffset(x, y, 5, 0, 9, 4), 'targetStart');
  threw(() => b.compareOffset(x, y, 0, 5, 4, 9), 'sourceStart');
  // Fills of ranges that are not the buffer's.
  for (const [start, end] of [[0, 5], [5, 5], [3, 2], [2 ** 40, 2 ** 41], [0, 2 ** 53]]) {
    const room = new Uint8Array(4);
    assert.strictEqual(b.fill(room, 7, start, end), -2);
    assert.strictEqual(b.fill(room, 'ab', start, end), -2);
    assert.strictEqual(b.fill(room, x, start, end), -2);
    assert.strictEqual(hexOf(room), '00000000');
  }
  for (const [name, size] of [['swap16', 2], ['swap32', 4], ['swap64', 8]]) {
    for (const length of [1, 3, 5, 7, 9, 15].filter((n) => n % size !== 0)) {
      const v = Uint8Array.from({ length }, (_, i) => i);
      const before = hexOf(v);
      assert.strictEqual(threw(() => b[name](v), `${name} ${length}`).name, 'RangeError');
      assert.strictEqual(hexOf(v), before);
    }
  }
}

// Arguments of the wrong kinds.
{
  const hay = Uint8Array.from([97, 98, 99, 97, 98, 99]);
  for (const args of [[hay, 'x', 0, true], [hay, -1, 0, true], [hay, 1.5, 0, true], [hay, 2 ** 32, 0, true], [hay, 97, '0', true], [hay, 97, undefined, true],
    [hay, 97, 0, 1], [hay, 97, 0], [hay, 97], [hay], [{}, 97, 0, true], [hay.buffer, 97, 0, true]]) {
    threw(() => b.indexOfNumber(...args), 'indexOfNumber');
  }
  for (const args of [[hay, 97, 0, 1, true], [hay, hay, 0, 1, true], [hay, 'a', '0', 1, true], [hay, 'a', 0, 1.5, true], [hay, 'a', 0, '1', true], [hay, 'a', 0, 2 ** 32, true],
    [hay, 'a', 0, -0, true], [hay, 'a', 0, 1, 1], [hay, 'a', 0, 1], [hay, 'a', 0, 8, true], [hay, 'a', 0, -1, true], [hay, 'a', 0, 99, true], [hay.buffer, 'a', 0, 1, true]]) {
    threw(() => b.indexOfString(...args), `indexOfString ${String(args[3])}`);
  }
  for (const args of [[hay, 'abc', 0, 1, true], [hay, 97, 0, 1, true], [hay, hay.buffer, 0, 1, true], [hay, hay, '0', 1, true], [hay, hay, 0, 1.5, true], [hay, hay, 0, 1, 'x'],
    [hay, hay, 0, 1], [hay.buffer, hay, 0, 1, true], [hay, {}, 0, 1, true], [hay, null, 0, 1, true]]) {
    threw(() => b.indexOfBuffer(...args), 'indexOfBuffer');
  }
  // An encoding that is no search's finds nothing, and one that is none at all is an answer too.
  for (const code of [0, 2, 5, 6, 7, 8, 99, -1]) assert.strictEqual(typeof b.indexOfBuffer(hay, hay, 0, code, true), 'number');
  // A string with a lone surrogate is searched for as U+FFFD, which is what its UTF-8 is.
  const text = Uint8Array.from([97, 0xef, 0xbf, 0xbd, 98, 0xef, 0xbf, 0xbd]);
  assert.strictEqual(b.indexOfString(text, '\ud800', 0, 1, true), 1);
  assert.strictEqual(b.indexOfString(text, '\udc00', -1, 1, false), 5);
  assert.strictEqual(b.indexOfString(text, 'a\ud83d', 0, 1, true), 0);
  assert.strictEqual(b.indexOfString(hay, '\ud800', 0, 1, true), -1);
  assert.strictEqual(Buffer.from(text).indexOf('\udfff'), 1);
  assert.strictEqual(Buffer.from(text).lastIndexOf('\udfffb'), 1);
  assert.strictEqual(Buffer.from(text).includes('b\ud800'), true);
  // UCS-2 over an odd count of bytes: the last byte is no unit, and an answer is -1 or a unit's place, as Node's is.
  const odd = Uint8Array.from([1, 0, 2, 0, 3]);
  for (const needle of [[3], [3, 0], [9, 9], [2, 0, 3], [1, 0, 2, 0, 3], [0, 2]]) {
    for (const offset of [0, 1, 2, 3, 4, -1, -2, -5]) {
      for (const forward of [true, false]) {
        const r = b.indexOfBuffer(odd, Uint8Array.from(needle), offset, 3, forward);
        assert(r === -1 || (r >= 0 && r % 2 === 0 && r <= 4), `ucs2 ${needle} ${offset} ${forward}: ${r}`);
        const s = b.indexOfString(odd, String.fromCharCode(...needle), offset, 3, forward);
        assert(s === -1 || (s >= 0 && s % 2 === 0 && s <= 4), `ucs2 string ${needle} ${offset} ${forward}: ${s}`);
      }
    }
  }
  for (const f of [b.isUtf8, b.isAscii]) {
    for (const args of [[], [hay, hay], [1], ['abc'], [null], [{}], [[]], [new DataView(hay.buffer)], [hay, undefined]]) threw(() => f(...args), 'isUtf8');
  }
  for (const args of [[], [1, 2], ['8'], [-1], [NaN], [-Infinity], [null], [{}], [2 ** 53], [Infinity], [2 ** 52], [2 ** 48]]) {
    assert.strictEqual(threw(() => b.createUnsafeArrayBuffer(...args), `createUnsafeArrayBuffer ${String(args)}`).name, 'RangeError');
  }
  for (const f of [b.atob, b.btoa]) {
    for (const args of [[], ['YQ==', 'YQ=='], [1], [null], [undefined], [{}], [hay], [Symbol('s')]]) threw(() => f(...args), 'atob');
  }
  for (const x of [1, null, undefined, {}, hay, Symbol('s')]) threw(() => b.byteLengthUtf8(x), 'byteLengthUtf8');
  threw(() => b.byteLengthUtf8(), 'byteLengthUtf8');
  for (const name of ['swap16', 'swap32', 'swap64', 'compare', 'compareOffset', 'fill', 'copy', ...slices, ...writes]) {
    for (const x of [undefined, null, 1, 'abcdefgh', {}, [], new ArrayBuffer(8), new SharedArrayBuffer(8)]) {
      assert.strictEqual(threw(() => b[name](x, 'YWJj'), name).name, 'TypeError');
    }
  }
}

// Indices that detach, shrink or throw as they are read: an error or an answer about the memory as it then is.
{
  const detachedBy = (make) => {
    const buffer = new ArrayBuffer(16);
    const view = new Uint8Array(buffer).fill(0x41);
    return [view, make(() => { if (!buffer.detached) structuredClone(buffer, { transfer: [buffer] }); })];
  };
  const shrunkBy = (make, to = 2) => {
    const buffer = new ArrayBuffer(16, { maxByteLength: 32 });
    const view = new Uint8Array(buffer).fill(0x41);
    return [view, make(() => { buffer.resize(to); })];
  };
  const index = (n) => (act) => ({ valueOf() { act(); return n; } });
  for (const setup of [detachedBy, shrunkBy]) {
    for (const name of slices) {
      for (const at of [1, 2]) {
        const [view, evil] = setup(index(at === 1 ? 0 : 12));
        const args = at === 1 ? [view, evil, 12] : [view, 0, evil];
        let r;
        try { r = b[name](...args); } catch (e) { r = e; }
        assert(r instanceof RangeError || (typeof r === 'string' && r.length <= 8), `${name} ${setup.name} ${at}: ${String(r)}`);
      }
      const [view, evil] = setup(index(1));
      if (setup === shrunkBy) assert.strictEqual(typeof b[name](view, 0, evil), 'string');
      else assert.strictEqual(threw(() => b[name](view, 0, evil), name).name, 'RangeError');
    }
    for (const name of writes) {
      for (const at of [2, 3]) {
        const [view, evil] = setup(index(at === 2 ? 4 : 10));
        const args = at === 2 ? [view, 'YWJjZGVmYWJjZGVm', evil] : [view, 'YWJjZGVmYWJjZGVm', 3, evil];
        let r;
        try { r = b[name](...args); } catch (e) { r = e; }
        assert(r instanceof RangeError || r === 0, `${name} ${setup.name} ${at}: ${String(r)}`);
        assert(view.length <= 2);
      }
    }
    for (const at of [1, 2, 3, 4]) {
      const [view, evil] = setup(index(at === 1 ? 7 : at === 2 ? 4 : 12));
      const args = [view, at === 1 ? evil : at === 4 ? 'ab' : 7, at === 2 ? evil : 0, at === 3 ? evil : 12, 'utf8'];
      if (at === 4) args[4] = evil;
      let r;
      try { r = b.fill(...args); } catch (e) { r = e; }
      assert(r === -2 || r === undefined || r instanceof Error, `fill ${setup.name} ${at}: ${String(r)}`);
    }
    for (const at of [2, 3, 4, 5]) {
      const [view, evil] = setup(index(at < 4 ? 3 : 12));
      const other = new Uint8Array(16).fill(0x41);
      for (const pair of [[view, other], [other, view]]) {
        const args = [...pair, 0, 0, 12, 12];
        args[at] = evil;
        let r;
        try { r = b.compareOffset(...args); } catch (e) { r = e; }
        assert(r instanceof RangeError || [-1, 0, 1].includes(r), `compareOffset ${setup.name} ${at}: ${String(r)}`);
      }
    }
  }
  // An index that throws, with the buffer as it was.
  const view = new Uint8Array(8).fill(0x2e);
  for (const name of slices) {
    assert.strictEqual(threw(() => b[name](view, boom), name).message, 'boom');
    assert.strictEqual(threw(() => b[name](view, 0, boom), name).message, 'boom');
  }
  for (const name of writes) {
    assert.strictEqual(threw(() => b[name](view, 'YWJj', boom), name).message, 'boom');
    assert.strictEqual(threw(() => b[name](view, 'YWJj', 0, boom), name).message, 'boom');
  }
  assert.strictEqual(threw(() => b.fill(view, boom, 0, 8), 'fill').message, 'boom');
  assert.strictEqual(threw(() => b.fill(view, 1, boom, 8), 'fill').message, 'boom');
  assert.strictEqual(threw(() => b.fill(view, 1, 0, boom), 'fill').message, 'boom');
  for (let at = 2; at < 6; at++) {
    const args = [view, view, 0, 0, 8, 8];
    args[at] = boom;
    assert.strictEqual(threw(() => b.compareOffset(...args), 'compareOffset').message, 'boom');
  }
  assert.strictEqual(hexOf(view), '2e2e2e2e2e2e2e2e');
  // A view that grows with its buffer, and one of a buffer that shrank under it.
  const buffer = new ArrayBuffer(4, { maxByteLength: 16 });
  const tracking = new Uint8Array(buffer);
  const fixed = new Uint8Array(buffer, 0, 4);
  tracking.set([1, 2, 3, 4]);
  buffer.resize(8);
  assert.strictEqual(b.hexSlice(tracking), '0102030400000000');
  assert.strictEqual(b.hexSlice(fixed), '01020304');
  buffer.resize(2);
  assert.strictEqual(b.hexSlice(tracking), '0102');
  assert.strictEqual(b.hexSlice(fixed), '');
  assert.strictEqual(b.utf8WriteStatic(fixed, 'abcd'), 0);
  assert.strictEqual(b.fill(fixed, 1, 0, 4), -2);
  assert.strictEqual(b.compare(fixed, tracking), -1);
  assert.strictEqual(b.indexOfNumber(fixed, 1, 0, true), -1);
  assert.strictEqual(b.isUtf8(fixed), true);
  assert.strictEqual(b.swap16(tracking), tracking);
  assert.strictEqual(hexOf(tracking), '0201');
}

// Values that share memory with their target: as memmove leaves them.
{
  const expect = (make, run) => {
    const mine = make();
    run(mine);
    return hexOf(mine);
  };
  for (let from = 0; from < 6; from++) {
    for (let to = 0; to < 6; to++) {
      for (let count = 0; count <= 6 - Math.max(from, to); count++) {
        const got = expect(() => Uint8Array.from([1, 2, 3, 4, 5, 6]), (v) => b.copy(v, v, to, from, count));
        const want = Uint8Array.from([1, 2, 3, 4, 5, 6]);
        want.copyWithin(to, from, from + count);
        assert.strictEqual(got, hexOf(want), `copy ${from} ${to} ${count}`);
        const ab = Uint8Array.from([1, 2, 3, 4, 5, 6]);
        b.copyArrayBuffer(ab.buffer, to, ab.buffer, from, count);
        assert.strictEqual(hexOf(ab), hexOf(want), `copyArrayBuffer ${from} ${to} ${count}`);
      }
    }
  }
  // A fill from the buffer itself takes the bytes as they were, then repeats them.
  for (let from = 0; from < 5; from++) {
    for (let size = 1; size <= 6 - from; size++) {
      for (let start = 0; start < 6; start++) {
        const v = Uint8Array.from([1, 2, 3, 4, 5, 6]);
        const pattern = Array.from(v.subarray(from, from + size));
        b.fill(v, v.subarray(from, from + size), start, 6);
        const want = [1, 2, 3, 4, 5, 6];
        for (let i = start; i < 6; i++) want[i] = pattern[(i - start) % size];
        assert.strictEqual(hexOf(v), hexOf(Uint8Array.from(want)), `fill ${from} ${size} ${start}`);
      }
    }
  }
  const v = Uint8Array.from([1, 2, 3, 4]);
  assert.strictEqual(b.compare(v, v), 0);
  assert.strictEqual(b.compareOffset(v, v, 1, 0, 4, 3), -1);
  assert.strictEqual(b.indexOfBuffer(v, v, 0, 1, true), 0);
  assert.strictEqual(b.indexOfBuffer(v, v.subarray(2), -1, 1, false), 2);
  // Shared memory, and views of every kind.
  const shared = new Uint8Array(new SharedArrayBuffer(8));
  assert.strictEqual(b.utf8WriteStatic(shared, 'h\u00e9llo'), 6);
  assert.strictEqual(b.utf8Slice(shared, 0, 6), 'h\u00e9llo');
  assert.strictEqual(b.fill(shared, 'ab', 0, 8), undefined);
  assert.strictEqual(b.indexOfString(shared, 'ba', 0, 1, true), 1);
  assert.strictEqual(b.isAscii(shared), true);
  assert.strictEqual(b.swap32(shared), shared);
  assert.strictEqual(b.latin1Slice(shared), 'babababa');
  for (const kind of [Int8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array]) {
    const view = new kind(new ArrayBuffer(32), 8, 16 / kind.BYTES_PER_ELEMENT);
    assert.strictEqual(b.fill(view, 0x61, 0, 16), undefined);
    assert.strictEqual(b.asciiSlice(view), 'a'.repeat(16));
    assert.strictEqual(b.hexWrite(view, '62'.repeat(40), 4), 12);
    assert.strictEqual(b.latin1Slice(view, 2, 6), 'aabb');
    assert.strictEqual(hexOf(new Uint8Array(view.buffer, 0, 8)), '00'.repeat(8));
    assert.strictEqual(hexOf(new Uint8Array(view.buffer, 24, 8)), '00'.repeat(8));
  }
}

// Text that is no base64 or hex, and strings of every shape: bytes within the room, and Buffer's answers.
{
  const room = new Uint8Array(6);
  for (const text of ['=', '==', '====', 'A', 'A=', 'A===', '=A', '=AAAA', 'AA=A', 'AAA=AAAA', '\u0100\u0101\u0102\u0103', '\u0141\u0141\u0141\u0141', 'A\u0000AA', '\n\n\n\n', 'AAAA\n',
    ' A A A A ', 'AAAAAAA', 'AAAAAAAAA', '-_-_', '+/+/', 'A'.repeat(1000), '='.repeat(1000), '\ud800'.repeat(9)]) {
    for (const name of ['base64Write', 'base64urlWrite', 'hexWrite']) {
      for (let size = 0; size <= 6; size++) {
        room.fill(0x2e);
        const n = b[name](room, text, 0, size);
        assert(n >= 0 && n <= size, `${name} ${JSON.stringify(text.slice(0, 12))} ${size}: ${n}`);
        assert.strictEqual(hexOf(room.subarray(size)), '2e'.repeat(6 - size));
      }
    }
    const r = b.atob(text);
    assert(typeof r === 'string' || r === -1 || r === -2);
    assert(typeof b.btoa(text) === 'string' || b.btoa(text) === -1);
  }
  // What base64 of any length decodes to is what was encoded.
  for (let n = 0; n < 70; n++) {
    const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + n) & 255);
    for (const [slice, write] of [['base64Slice', 'base64Write'], ['base64urlSlice', 'base64urlWrite'], ['hexSlice', 'hexWrite'], ['latin1Slice', 'latin1WriteStatic'], ['ucs2Slice', 'ucs2Write']]) {
      const text = b[slice](bytes);
      const back = new Uint8Array(n + 3).fill(0x2e);
      const size = slice === 'ucs2Slice' ? n & ~1 : n;
      assert.strictEqual(b[write](back, text), size, `${write} ${n}`);
      assert.strictEqual(hexOf(back), hexOf(bytes.subarray(0, size)) + '2e'.repeat(n + 3 - size));
    }
    const latin1 = b.latin1Slice(bytes);
    assert.strictEqual(b.atob(b.btoa(latin1)), latin1);
    assert.strictEqual(b.btoa(latin1), b.base64Slice(bytes));
  }
  // A string too long to make.
  const big = new Uint8Array(0x1fffffe8 + 1);
  assert.strictEqual(threw(() => b.latin1Slice(big), 'latin1Slice').code, 'ERR_STRING_TOO_LONG');
  assert.strictEqual(threw(() => b.utf8Slice(big), 'utf8Slice').code, 'ERR_STRING_TOO_LONG');
  assert.strictEqual(threw(() => b.hexSlice(big, 0, 0x10000000), 'hexSlice').code, 'ERR_STRING_TOO_LONG');
  assert.strictEqual(threw(() => b.base64Slice(big), 'base64Slice').code, 'ERR_STRING_TOO_LONG');
  assert.strictEqual(b.asciiSlice(big, 0, 0x1fffffe8).length, 0x1fffffe8);
  assert.strictEqual(b.ucs2Slice(big, 1, 0x1001).length, 0x800);
  assert.strictEqual(b.indexOfNumber(big, 1, -1, false), -1);
  assert.strictEqual(b.isAscii(big), true);
}

// Memory that createUnsafeArrayBuffer gives is zeroed, its own, and given back.
function memory() {
  for (let round = 0; round < 50; round++) {
    const ab = b.createUnsafeArrayBuffer(1 << 16);
    const view = new Uint8Array(ab);
    assert(view.every((x) => x === 0));
    view.fill(0xa5);
  }
  const rss = [];
  for (let round = 0; round < 4; round++) {
    for (let i = 0; i < 300; i++) {
      const ab = b.createUnsafeArrayBuffer(1 << 20);
      new Uint8Array(ab, 0, 64).fill(i);
      const view = new Uint8Array(ab, 0, 4096);
      const text = b.base64Slice(view) + b.hexSlice(view) + b.utf8Slice(view) + b.ucs2Slice(view);
      b.base64Write(view, text);
      b.fill(view, text.slice(0, 100), 0, 4096, 'utf8');
      b.indexOfString(view, text.slice(50, 90), 0, 1, true);
      b.atob(b.btoa(b.latin1Slice(view)));
    }
    globalThis.gc();
    rss.push(process.memoryUsage().rss);
  }
  assert(rss[3] - rss[1] < 40 * 1024 * 1024, `rss grew from ${rss[1]} to ${rss[3]}`);
}
memory();

console.log('buffer misuse: ok');
