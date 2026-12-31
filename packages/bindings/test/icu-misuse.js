'use strict';
// The icu binding misused: the calls where Node stops the process (arguments of the wrong kinds, or missing), decode
// with what is not a converter, flags getters that detach, shrink or decode the input meanwhile, big inputs, many
// converters dropped, workers torn down mid-decode, and memory over many rounds. Run with --expose-internals
// --expose-gc. Prints "icu misuse: ok".
const assert = require('assert');
const { internalBinding } = require('internal/test/binding');
const { Worker, isMainThread } = require('worker_threads');
const icu = internalBinding('icu');

const badType = { name: 'TypeError' };
const FLUSH = 1;

async function main() {
  // Where Node CHECKs.
  for (const code of ['1', 1.5, undefined, 2 ** 31, -0]) assert.throws(() => icu.icuErrName(code), badType);
  assert.throws(() => icu.getStringWidth(), badType);
  assert.throws(() => icu.getStringWidth(1), badType);
  assert.throws(() => icu.getStringWidth({ toString() { return 'x'; } }), badType);
  for (const source of [undefined, 'x', {}, [1, 2], 1]) {
    assert.throws(() => icu.transcode(source, 'utf8', 'ucs2'), badType);
  }
  assert.throws(() => icu.hasConverter(), badType);
  assert.throws(() => icu.getConverter('utf-8'), badType);
  assert.throws(() => icu.getConverter(), badType);
  const conv = icu.getConverter('utf-8', 0);
  const input = Buffer.from('h\u00e9');
  assert.throws(() => icu.decode(conv, input, 0), badType);
  assert.throws(() => icu.decode(conv, input, 0, 1), badType);
  assert.throws(() => icu.decode(conv, input, 0, undefined), badType);
  assert.throws(() => icu.decode(conv, 'x', 0, 'utf-8'), { code: 'ERR_INVALID_ARG_TYPE' });

  // What is not a converter: Node unwraps nothing, and decode does nothing.
  const Converter = Object.getPrototypeOf(conv).constructor;
  assert.strictEqual(Converter.name, 'Converter');
  const empty = new Converter();
  for (const other of [{}, 1, null, undefined, empty, Object.create(conv), [], () => {}]) {
    assert.strictEqual(icu.decode(other, input, FLUSH, 'utf-8'), undefined);
  }
  assert.throws(() => Converter(), badType);
  assert.strictEqual(icu.decode(conv, input, FLUSH, 'utf-8'), 'h\u00e9');

  // Flags whose valueOf throws: nothing decoded, the converter as it was.
  assert.strictEqual(icu.decode(conv, Buffer.from([0xc3]), 0, 'utf-8'), '');
  assert.throws(() => icu.decode(conv, input, { valueOf() { throw new Error('flags'); } }, 'utf-8'), /flags/);
  assert.strictEqual(icu.decode(conv, Buffer.from([0xa9]), FLUSH, 'utf-8'), '\u00e9');

  // Flags whose valueOf detaches or shrinks the input: what is decoded is the input as it is after.
  {
    const buffer = new ArrayBuffer(8);
    new Uint8Array(buffer).fill(0x61);
    const detaching = { valueOf() { buffer.transfer(); return FLUSH; } };
    assert.strictEqual(icu.decode(conv, new Uint8Array(buffer), detaching, 'utf-8'), '');
    const resizable = new ArrayBuffer(8, { maxByteLength: 64 });
    new Uint8Array(resizable).fill(0x62);
    const shrinking = { valueOf() { resizable.resize(2); return FLUSH; } };
    assert.strictEqual(icu.decode(conv, new Uint8Array(resizable), shrinking, 'utf-8'), 'bb');
    const whole = new ArrayBuffer(4, { maxByteLength: 1 << 20 });
    new Uint8Array(whole).fill(0x63);
    const growing = { valueOf() { whole.resize(1 << 20); return FLUSH; } };
    assert.strictEqual(icu.decode(conv, whole, growing, 'utf-8').length, 1 << 20);
    assert.strictEqual(icu.decode(conv, buffer, FLUSH, 'utf-8'), '');
  }

  // Flags whose valueOf decodes with the same converter, or flushes it, in the middle.
  {
    const nested = icu.getConverter('utf-16le', 0);
    const flags = { valueOf() { assert.strictEqual(icu.decode(nested, Buffer.from([0x41]), FLUSH, 'utf-16le'), '\ufffd'); return 0; } };
    assert.strictEqual(icu.decode(nested, Buffer.from([0x41, 0x00, 0x42]), flags, 'utf-16le'), 'A');
    assert.strictEqual(icu.decode(nested, Buffer.from([0x00]), FLUSH, 'utf-16le'), 'B');
    const fatal = icu.getConverter('utf-8', 2);
    // The flush in the middle fails on the pending byte, and resets: what is left is not UTF-8 on its own.
    const flushing = {
      valueOf() {
        assert.throws(() => icu.decode(fatal, Buffer.alloc(0), FLUSH, 'utf-8'), { code: 'ERR_ENCODING_INVALID_ENCODED_DATA' });
        return FLUSH;
      },
    };
    assert.strictEqual(icu.decode(fatal, Buffer.from([0xe2]), 0, 'utf-8'), '');
    assert.throws(() => icu.decode(fatal, Buffer.from([0x82, 0xac]), flushing, 'utf-8'),
      { code: 'ERR_ENCODING_INVALID_ENCODED_DATA' });
    assert.strictEqual(icu.decode(fatal, Buffer.from([0xe2, 0x82, 0xac]), FLUSH, 'utf-8'), '\u20ac');
  }

  // Shared memory and views of every kind.
  {
    const shared = new SharedArrayBuffer(4);
    new Uint8Array(shared).set([0x68, 0x69, 0x21, 0x3f]);
    assert.strictEqual(icu.decode(conv, shared, FLUSH, 'utf-8'), 'hi!?');
    assert.strictEqual(icu.decode(conv, new DataView(shared, 1, 2), FLUSH, 'utf-8'), 'i!');
    assert.deepStrictEqual(icu.transcode(new Uint8Array(shared), 'latin1', 'ucs2'), Buffer.from('hi!?', 'utf16le'));
    assert.deepStrictEqual(icu.transcode(shared, 'utf8', 'latin1'), Buffer.from('hi!?'));
    assert.deepStrictEqual(icu.transcode(new Float64Array(1), 'latin1', 'utf8'), Buffer.alloc(8));
  }

  // Big inputs, each way.
  {
    const unit = 'h\u00e9llo \u4e16\u754c \u{1F600} ';
    const text = unit.repeat(1 << 18);
    const utf8 = Buffer.from(text);
    const ucs2 = Buffer.from(text, 'utf16le');
    assert.deepStrictEqual(icu.transcode(utf8, 'utf8', 'ucs2'), ucs2);
    assert.deepStrictEqual(icu.transcode(ucs2, 'ucs2', 'utf8'), utf8);
    assert.strictEqual(icu.transcode(ucs2, 'ucs2', 'latin1').length, ucs2.length / 2 - (1 << 18));
    let high = 0;
    for (const b of utf8) if (b >= 0x80) high++;
    assert.strictEqual(icu.transcode(utf8, 'latin1', 'utf8').length, utf8.length + high);
    assert.strictEqual(icu.decode(icu.getConverter('utf-8', 0), utf8, FLUSH, 'utf-8'), text);
    assert.strictEqual(icu.decode(icu.getConverter('utf-16le', 0), ucs2, FLUSH, 'utf-16le'), text);
    assert.strictEqual(icu.getStringWidth(text), (1 << 18) * icu.getStringWidth(unit));
    assert.strictEqual(new TextDecoder('gb18030').decode(Buffer.alloc(1 << 22, 0x41)).length, 1 << 22);
  }

  // Many converters dropped, of many encodings, some mid-sequence.
  const labels = ['utf-8', 'utf-16le', 'utf-16be', 'windows-1252', 'gb18030', 'big5', 'shift_jis', 'euc-kr', 'iso-2022-jp'];
  function churn() {
    for (let i = 0; i < 4000; i++) {
      const c = icu.getConverter(labels[i % labels.length], i & 6);
      try { icu.decode(c, Buffer.from([0xe2, 0x82, 0x1b, 0x24]), 0, 'x'); } catch {}
    }
  }
  churn();
  globalThis.gc();

  // Workers torn down while they decode.
  for (let i = 0; i < 8; i++) {
    const worker = new Worker(__filename);
    await new Promise((resolve) => worker.once('message', resolve));
    await worker.terminate();
  }

  // Memory over many rounds. What the collector took is freed once the loop turns.
  const collect = async () => { globalThis.gc(); await new Promise((resolve) => setTimeout(resolve, 2)); };
  for (let i = 0; i < 3; i++) { churn(); await collect(); }
  const before = process.memoryUsage.rss();
  for (let i = 0; i < 10; i++) {
    churn();
    const decoder = new TextDecoder('utf-8');
    for (let j = 0; j < 200; j++) decoder.decode(Buffer.alloc(4096, 0xe2), { stream: true });
    icu.transcode(Buffer.alloc(1 << 16, 0x61), 'latin1', 'utf8');
    await collect();
  }
  const grew = process.memoryUsage.rss() - before;
  assert(grew < 32 * 1024 * 1024, `rss grew by ${grew}`);
  console.log('icu misuse: ok');
}

if (isMainThread) {
  main().catch((e) => { console.error(e); process.exit(1); });
} else {
  // Decodes, of every kind, while the worker goes.
  const { parentPort } = require('worker_threads');
  const big = Buffer.alloc(1 << 20, 0x61);
  let started = false;
  (function round() {
    for (let i = 0; i < 4; i++) {
      icu.decode(icu.getConverter('gb18030', 0), big, 1, 'gb18030');
      icu.transcode(big, 'latin1', 'utf8');
      icu.getStringWidth('\u4e16'.repeat(1 << 16));
    }
    if (!started) { started = true; parentPort.postMessage('started'); }
    setImmediate(round);
  })();
}
