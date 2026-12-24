// Wrong objects given to `block_list`, small prefixes and nested calls: an error or an answer, never a crash or a made-up address.
//   edge --expose-internals --expose-gc block-list-misuse.js
'use strict';
const assert = require('node:assert');
const { SocketAddress, BlockList, AF_INET, AF_INET6 } = require('internal/test/binding').internalBinding('block_list');
const { setImmediate: turn } = require('node:timers/promises');
const at = (text) => new SocketAddress(text, 0, text.includes(':') ? AF_INET6 : AF_INET, 0);
// As V8 refuses a method on the wrong object; Node aborts for some of these instead, on a CHECK.
const refused = (f) => assert.throws(f, (e) => e instanceof TypeError && e.message === 'Illegal invocation');

async function main() {
  const list = new BlockList();
  const address = at('1.1.1.1');
  // The other class's object, no native object, and none at all.
  for (const wrong of [list, {}, null, undefined, 5, new Date()]) {
    refused(() => list.addAddress(wrong));
    refused(() => list.addRange(address, wrong));
    refused(() => list.addSubnet(wrong, 8));
    refused(() => list.check(wrong));
    refused(() => address.detail.call(wrong, {}));
    refused(() => address.flowlabel.call(wrong));
  }
  for (const wrong of [address, {}, undefined]) {
    refused(() => list.addAddress.call(wrong, address));
    refused(() => list.check.call(wrong, address));
    refused(() => list.getRules.call(wrong));
  }
  assert.deepStrictEqual(list.getRules(), []);
  for (const prefix of [33, 129, 2 ** 31, -1]) assert.throws(() => list.addSubnet(address, prefix), { code: 'ERR_OUT_OF_RANGE' });
  assert.throws(() => SocketAddress('1.1.1.1', 0, AF_INET, 0), { code: 'ERR_CONSTRUCT_CALL_REQUIRED' });
  assert.throws(() => new SocketAddress('1.1.1.1', 0, 99, 0), { code: 'ERR_INVALID_ADDRESS' });

  // JavaScript that runs in the middle of getRules and changes the list.
  list.addAddress(address);
  list.addAddress(at('2.2.2.2'));
  let ran = 0;
  Object.defineProperty(Array.prototype, 0, { configurable: true, set() { ran++; list.addAddress(at('3.3.3.3')); } });
  try { list.getRules(); } finally { delete Array.prototype[0]; }
  assert.strictEqual(list.getRules().length, 2 + ran);

  // Objects and their rules go when they are collected.
  const grow = async (n) => {
    for (let i = 0; i < n; i++) { const l = new BlockList(); for (let j = 0; j < 50; j++) l.addAddress(address); l.getRules(); if (i % 500 === 0) await turn(); }
    for (let i = 0; i < 5; i++) { global.gc(); await turn(); }
    return process.memoryUsage.rss();
  };
  await grow(10000);
  const before = await grow(10000);
  const kept = (await grow(30000) - before) / 30000;
  assert.ok(kept < 100, `${kept} bytes kept for each list`);
  console.log(`block_list: ok (${kept.toFixed(1)} bytes kept for each list, setter ran ${ran} times)`);
}
main().catch((e) => { console.error(e); process.exit(1); });
