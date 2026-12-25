'use strict';
// What a program could do to internalBinding('constants'), which takes no arguments: make it in contexts that have
// setters on Object.prototype, in Workers that are terminated as they start, and many times over. Run with
// --expose-internals --expose-gc. Prints "constants misuse: ok".
const assert = require('assert');
const { Worker } = require('worker_threads');
const { internalBinding } = require('internal/test/binding');

const binding = internalBinding('constants');

// The objects have no prototype, so a setter on Object.prototype is never called as they are filled.
const worker = (source) => new Promise((resolve, reject) => {
  const w = new Worker(source, { eval: true });
  const messages = [];
  w.on('message', (m) => messages.push(m));
  w.on('error', reject);
  w.on('exit', (code) => resolve({ code, messages }));
});

async function main() {
  const trapped = await worker(`
    const calls = [];
    for (const key of ['os', 'fs', 'crypto', 'zlib', 'trace', 'internal', 'errno', 'signals', 'priority', 'dlopen',
                       'EINTR', 'SIGINT', 'O_RDONLY', 'Z_OK', 'UV_UDP_REUSEADDR', 'defaultCoreCipherList']) {
      Object.defineProperty(Object.prototype, key, { set(v) { calls.push(key); }, get() { return 'proto'; }, configurable: true });
    }
    const c = require('internal/test/binding').internalBinding('constants');
    require('worker_threads').parentPort.postMessage([calls.length, typeof c.os, c.os.errno.EINTR, c.zlib.Z_OK,
      Object.getPrototypeOf(c.fs), c.crypto.defaultCoreCipherList.length]);
  `);
  assert.deepStrictEqual(trapped.messages, [[0, 'object', 4, 0, null, binding.crypto.defaultCoreCipherList.length]]);

  // A frozen Object.prototype and a poisoned Object: the binding uses neither.
  const frozen = await worker(`
    Object.freeze(Object.prototype);
    globalThis.Object = function () { throw new Error('used'); };
    const c = require('internal/test/binding').internalBinding('constants');
    require('worker_threads').parentPort.postMessage(Reflect.ownKeys(c).join());
  `);
  assert.deepStrictEqual(frozen.messages, ['os,fs,crypto,zlib,trace,internal']);

  // Each Worker has its own objects, and changing the main thread's (the groups are writable) does not reach them.
  const fs = binding.fs;
  binding.fs = { replaced: true };
  const own = await worker(`
    const c = require('internal/test/binding').internalBinding('constants');
    require('worker_threads').parentPort.postMessage([c.fs.O_RDONLY, 'replaced' in c.fs]);
  `);
  binding.fs = fs;
  assert.deepStrictEqual(own.messages, [[0, false]]);

  // Workers terminated as they make the binding: none must take the process down.
  const ends = [];
  for (let i = 0; i < 24; i++) {
    const w = new Worker(`
      const { internalBinding } = require('internal/test/binding');
      for (;;) { internalBinding('constants'); }
    `, { eval: true });
    ends.push(new Promise((resolve) => {
      w.on('error', resolve);
      w.on('exit', resolve);
      setTimeout(() => w.terminate(), i * 3);
    }));
  }
  await Promise.all(ends);

  // Memory: many Workers, each making the binding, leave nothing behind.
  const rss = [];
  for (let round = 0; round < 4; round++) {
    const batch = [];
    for (let i = 0; i < 12; i++) {
      batch.push(worker(`
        const c = require('internal/test/binding').internalBinding('constants');
        let n = 0;
        const count = (o) => { for (const k of Reflect.ownKeys(o)) { if (k === 'defaultCipherList') continue; n++; if (o[k] && typeof o[k] === 'object') count(o[k]); } };
        count(c);
        require('worker_threads').parentPort.postMessage(n);
      `));
    }
    for (const r of await Promise.all(batch)) assert.deepStrictEqual(r.messages, [443]);
    globalThis.gc();
    rss.push(process.memoryUsage().rss);
  }
  assert(rss[3] - rss[1] < 40 * 1024 * 1024, `rss grew from ${rss[1]} to ${rss[3]}`);

  // The values are numbers that cannot be changed, and the object is made once per thread.
  assert.strictEqual(internalBinding('constants'), binding);
  assert.throws(() => { binding.os.signals.SIGINT = 0; }, TypeError);
  assert.strictEqual(binding.os.signals.SIGINT, 2);
  for (const group of ['fs', 'zlib', 'trace', 'internal']) {
    for (const key of Reflect.ownKeys(binding[group])) {
      const d = Object.getOwnPropertyDescriptor(binding[group], key);
      assert.strictEqual(typeof d.value, 'number', `${group}.${key}`);
      assert(!d.writable && d.enumerable && !d.configurable, `${group}.${key}`);
    }
  }
  console.log('constants misuse: ok');
}

main().catch((e) => { console.error(e); process.exit(1); });
