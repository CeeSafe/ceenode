// States that lib/string_decoder.js never makes, but that JavaScript can: an error or a short string, never a crash or
// bytes that are not the decoder's.
//   edge --expose-internals --expose-gc string-decoder-misuse.js
'use strict';
const assert = require('node:assert');
const { decode, flush, kSize } = require('internal/test/binding').internalBinding('string_decoder');
const KEPT = 'KEPT';
let refused = 0, answered = 0;
const attempt = (f, bound) => {
  let s;
  try { s = f(); } catch (e) { assert.strictEqual(e.code, 'ERR_INVALID_STATE'); refused++; return; }
  assert.strictEqual(typeof s, 'string');
  assert.ok(s.length <= bound, `${s.length} characters`);
  answered++;
};
const inputs = [0, 1, 2, 3, 4, 55, 300].flatMap((n) => [0x80, 0x61, 0xf0, 0xd8].map((byte) => Buffer.alloc(n, byte)));
for (let encoding = 0; encoding < 256; encoding = encoding < 9 ? encoding + 1 : encoding * 2 + 1) {
  for (let missing = 0; missing < 256; missing += missing < 8 ? 1 : 31) {
    for (let buffered = 0; buffered < 256; buffered += buffered < 8 ? 1 : 31) {
      const make = () => Buffer.from([...Buffer.from(KEPT), missing, buffered, encoding]);
      attempt(() => flush(make()), 8);
      for (const input of inputs) {
        const state = make(), after = [];
        attempt(() => decode(state, input), (input.length + 4) * 2 + 4);
        assert.strictEqual(state.length, kSize);
        attempt(() => flush(state), 8);
      }
    }
  }
}
assert.ok(refused > 1000 && answered > 1000);
const good = Buffer.from([0, 0, 0, 0, 0, 0, 1]);
for (const wrong of [Buffer.alloc(0), Buffer.alloc(6)]) {
  assert.throws(() => decode(wrong, good), { code: 'ERR_INVALID_STATE' });
  assert.throws(() => flush(wrong), { code: 'ERR_INVALID_STATE' });
}
for (const wrong of [undefined, null, {}, 'abcdefg', 7]) {
  assert.throws(() => decode(wrong, good), { code: 'ERR_NAPI' });
  assert.throws(() => decode(good, wrong), { code: 'ERR_NAPI' });
  assert.throws(() => flush(wrong), { code: 'ERR_NAPI' });
}
assert.strictEqual(decode(good, good.subarray(0, 0)), '');

// Memory does not grow.
const data = Buffer.from('añ€😀'.repeat(50)).subarray(0, 497);
const run = (n) => { for (let i = 0; i < n; i++) { const s = Buffer.from([0, 0, 0, 0, 0, 0, i % 6]); decode(s, data); flush(s); } global.gc(); global.gc(); return process.memoryUsage.rss(); };
run(30000);
const before = run(30000), kept = (run(90000) - before) / 90000;
assert.ok(kept < 64, `${kept} bytes kept for each call`);
console.log(`string_decoder: ok (${refused} states refused, ${answered} answered, ${kept.toFixed(1)} bytes kept for each call)`);
