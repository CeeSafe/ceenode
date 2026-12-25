'use strict';
// What a program could do to internalBinding('symbols'), which takes no arguments: make it in a thread whose
// Object.prototype has setters and getters for its keys, in Workers that are terminated as they start, and many times
// over. Run with --expose-internals --expose-gc. Prints "symbols misuse: ok".
const assert = require('assert');
const { Worker } = require('worker_threads');
const { internalBinding } = require('internal/test/binding');

const symbols = internalBinding('symbols');
const keys = Reflect.ownKeys(symbols);
assert.strictEqual(keys.length, 21);

const worker = (source) => new Promise((resolve, reject) => {
  const w = new Worker(source, { eval: true });
  const messages = [];
  w.on('message', (m) => messages.push(m));
  w.on('error', reject);
  w.on('exit', (code) => resolve({ code, messages }));
});

async function main() {
  // Setters on Object.prototype for every key, and a poisoned Symbol: the binding is still whole, and its symbols
  // are the ones lib/ has.
  const trapped = await worker(`
    const calls = [];
    for (const key of ${JSON.stringify(keys)}) {
      Object.defineProperty(Object.prototype, key, { set(v) { calls.push(key); }, get() { return 'proto'; }, configurable: true });
    }
    globalThis.Symbol = function () { throw new Error('used'); };
    const s = require('internal/test/binding').internalBinding('symbols');
    const own = Reflect.ownKeys(s);
    const lib = require('internal/async_hooks').symbols;
    require('worker_threads').parentPort.postMessage([calls.length, own.length,
      own.every((k) => typeof Object.getOwnPropertyDescriptor(s, k).value === 'symbol'),
      lib.async_id_symbol === Object.getOwnPropertyDescriptor(s, 'async_id_symbol').value]);
  `);
  assert.deepStrictEqual(trapped.messages, [[0, 21, true, true]]);

  // Workers terminated as they make the binding.
  const ends = [];
  for (let i = 0; i < 24; i++) {
    const w = new Worker(`
      const { internalBinding } = require('internal/test/binding');
      for (;;) { internalBinding('symbols'); }
    `, { eval: true });
    ends.push(new Promise((resolve) => {
      w.on('error', resolve);
      w.on('exit', resolve);
      setTimeout(() => w.terminate(), i * 3);
    }));
  }
  await Promise.all(ends);

  // Memory: many Workers, each with its own symbols, leave nothing behind.
  const rss = [];
  for (let round = 0; round < 4; round++) {
    const batch = [];
    for (let i = 0; i < 12; i++) {
      batch.push(worker(`
        const s = require('internal/test/binding').internalBinding('symbols');
        require('worker_threads').parentPort.postMessage(Object.values(s).filter((v) => typeof v === 'symbol').length);
      `));
    }
    for (const r of await Promise.all(batch)) assert.deepStrictEqual(r.messages, [21]);
    globalThis.gc();
    rss.push(process.memoryUsage().rss);
  }
  assert(rss[3] - rss[1] < 40 * 1024 * 1024, `rss grew from ${rss[1]} to ${rss[3]}`);

  // The object is made once per thread: changing it changes what a later internalBinding returns, as in Node.
  assert.strictEqual(internalBinding('symbols'), symbols);
  console.log('symbols misuse: ok');
}

main().catch((e) => { console.error(e); process.exit(1); });
