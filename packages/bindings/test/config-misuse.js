'use strict';
// What a program could do to internalBinding('config'): call getDefaultLocale with any receiver and arguments, with
// new, from many threads at once and many times over; and the two values that say how Edge.js is built. Run with
// --expose-internals --expose-gc. Prints "config misuse: ok".
const assert = require('assert');
const { Worker } = require('worker_threads');
const { internalBinding } = require('internal/test/binding');

const config = internalBinding('config');
const f = config.getDefaultLocale;
const locale = f();
assert.strictEqual(typeof locale, 'string');
assert.strictEqual(locale, navigator.language);

// Edge.js is built with a small ICU and no inspector (config-dump.js prints these as "build").
assert.strictEqual(config.hasSmallICU, true);
assert.strictEqual(config.hasInspector, false);
assert.strictEqual(process.features.inspector, false);
assert.strictEqual(Object.keys(config).indexOf('hasSmallICU'), Object.keys(config).indexOf('hasIntl') + 1);

// Any receiver, any arguments, and new: the arguments are not read.
const weird = [undefined, null, 0, -0, NaN, '', 'x'.repeat(1 << 20), Symbol('s'), 10n, {}, [], () => {},
  new Proxy({}, { get() { throw new Error('read'); } }), Object.create(null)];
for (const receiver of weird) {
  assert.strictEqual(Reflect.apply(f, receiver, weird), locale);
}
let made;
try { made = new f(); } catch (e) { made = e; }
assert(made instanceof TypeError || typeof made === 'object', String(made));
const bound = f.bind(null, 1, 2);
assert.strictEqual(bound(), locale);
// A receiver whose getters run code that changes the environment: the locale was fixed as the process started.
process.env.LANG = 'de_DE';
process.env.LC_ALL = 'ja_JP';
assert.strictEqual(f(), locale);

// Many calls keep nothing.
for (let i = 0; i < 2e5; i++) f();
globalThis.gc();
const before = process.memoryUsage().rss;
for (let i = 0; i < 1e6; i++) f();
globalThis.gc();
const grown = process.memoryUsage().rss - before;
assert(grown < 16 * 1024 * 1024, `rss grew by ${grown}`);

// Threads that make the binding and call it at once, some terminated as they run.
async function main() {
  const runs = [];
  for (let i = 0; i < 16; i++) {
    const w = new Worker(`
      const { parentPort } = require('worker_threads');
      const c = require('internal/test/binding').internalBinding('config');
      let last;
      for (let i = 0; i < 20000; i++) last = c.getDefaultLocale();
      parentPort.postMessage([last, c.bits, c.hasIntl, Object.isExtensible(c)]);
      if (${i % 4 === 0}) for (;;) c.getDefaultLocale();
    `, { eval: true });
    runs.push(new Promise((resolve, reject) => {
      w.on('message', (m) => {
        try { assert.deepStrictEqual(m, [locale, 64, true, true]); } catch (e) { reject(e); }
        if (i % 4 === 0) w.terminate();
      });
      w.on('error', reject);
      w.on('exit', resolve);
    }));
  }
  await Promise.all(runs);
  assert.strictEqual(f(), locale);
  console.log('config misuse: ok');
}

main().catch((e) => { console.error(e); process.exit(1); });
