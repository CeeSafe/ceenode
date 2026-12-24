// Arguments that lib/ never passes to `credentials` (where Node stops the process), values and names of every size,
// workers reading at once, and memory: an error or an answer, never a crash, and nothing kept.
//   edge --expose-internals --expose-gc credentials-misuse.js
'use strict';
const assert = require('node:assert');
const { Worker } = require('node:worker_threads');
const c = require('internal/test/binding').internalBinding('credentials');

const typeError = (f) => assert.throws(f, (e) => e instanceof TypeError && e.code === 'ERR_INVALID_ARG_TYPE');
const notIds = [undefined, null, true, -1, 0.5, -0, NaN, Infinity, 2 ** 32, 10n, Symbol('s'), {}, [], () => 0,
  new Proxy({}, { get() { throw new Error('proxy'); } })];

function wrongArguments() {
  for (const v of notIds) {
    for (const name of ['setuid', 'seteuid', 'setgid', 'setegid']) typeError(() => c[name](v));
    typeError(() => c.initgroups(v, 0));
    typeError(() => c.initgroups(0, v));
    if (!Array.isArray(v)) typeError(() => c.setgroups(v));
    if (typeof v !== 'string') typeError(() => c.safeGetenv(v));
  }
  typeError(() => c.setuid());
  typeError(() => c.initgroups('x'));
  typeError(() => c.safeGetenv());
  // Elements of setgroups are converted as Node converts them: what toString throws is thrown, and a Symbol cannot be.
  assert.throws(() => c.setgroups([Symbol('g')]), TypeError);
  assert.throws(() => c.setgroups([{ toString() { throw new RangeError('r'); } }]), RangeError);
  assert.strictEqual(c.setgroups([10n ** 30n, 'nosuchgroup-misuse']), 1);
  // Called on anything, with anything after: they read no receiver.
  assert.strictEqual(c.getuid.call(null, 1, 2), process.getuid());
  assert.strictEqual(Reflect.apply(c.safeGetenv, 5, ['NO_SUCH_VARIABLE_MISUSE']), undefined);
}

function sizes() {
  for (const n of [0, 1, 255, 256, 257, 1023, 1024, 4095, 4096, 4097, 8191, 8192, 8193, 65536, 1 << 20]) {
    const value = 'v'.repeat(n);
    process.env.CRED_SIZED = value;
    assert.strictEqual(c.safeGetenv('CRED_SIZED'), n === 0 ? '' : value, `a value of ${n} bytes`);
    process.env.TMPDIR = value + '/';
    assert.strictEqual(c.getTempDir(), n === 0 ? '/' : value);
    const name = 'x'.repeat(n);
    assert.strictEqual(c.setuid(name || 'nosuchuser-misuse'), 1, `a user name of ${n} bytes`);
    assert.strictEqual(c.setgid(name || 'nosuchgroup-misuse'), 1);
    assert.strictEqual(c.safeGetenv(name), undefined);
  }
  delete process.env.CRED_SIZED;
  delete process.env.TMPDIR;
  // Bytes that are not UTF-8 in the process's environment come out as U+FFFD, as V8 decodes them for Node.
  process.env.CRED_UNICODE = '\u{10FFFF}\uFFFD\u0000after';
  assert.strictEqual(c.safeGetenv('CRED_UNICODE'), '\u{10FFFF}\uFFFD');
  // Each name is a lookup: the first that no group has ends the call.
  assert.strictEqual(c.setgroups(['x'.repeat(5), ...Array(70000).fill(0)]), 1);
  assert.strictEqual(c.setgroups([...Array(70000).fill(0), 'nosuchgroup-misuse']), 70001);
  // More groups than the system allows: refused by the system, or for the first name.
  const many = Array(70000).fill(c.getgid());
  assert.throws(() => c.setgroups(many), (e) => ['EPERM', 'EINVAL'].includes(e.code) && e.syscall === 'setgroups');
}

async function workers() {
  // Workers read their own environments while the main thread changes its own and reads it.
  const script = `
    const { parentPort, workerData } = require('worker_threads');
    const c = require('internal/test/binding').internalBinding('credentials');
    for (let i = 0; i < 20000; i++) {
      if (c.safeGetenv('CRED_WORKER') !== workerData) throw new Error('wrong value ' + c.safeGetenv('CRED_WORKER'));
      if (i % 100 === 0) { process.env.CRED_WORKER = workerData; c.getgroups(); c.getTempDir(); c.setuid('nosuchuser-misuse'); }
    }
    parentPort.postMessage('done');
  `;
  const running = Array.from({ length: 8 }, (_, i) => new Promise((resolve, reject) => {
    const w = new Worker(script, { eval: true, workerData: `w${i}`, env: { CRED_WORKER: `w${i}` } });
    w.once('message', resolve);
    w.once('error', reject);
  }));
  // And some that are stopped while they read.
  const stopped = Array.from({ length: 8 }, () => {
    const w = new Worker(`
      const c = require('internal/test/binding').internalBinding('credentials');
      require('worker_threads').parentPort.postMessage('go');
      for (let i = 0; ; i++) { c.safeGetenv('HOME'); c.getTempDir(); c.getgroups(); if (i % 50 === 0) c.setuid('nosuchuser-misuse'); }
    `, { eval: true });
    return new Promise((resolve) => w.once('message', () => w.terminate().then(resolve)));
  });
  for (let i = 0; i < 20000; i++) {
    process.env.CRED_WORKER = `main${i % 7}`;
    assert.strictEqual(c.safeGetenv('CRED_WORKER'), `main${i % 7}`);
    if (i % 1000 === 0) await new Promise(setImmediate);
  }
  assert.deepStrictEqual(await Promise.all(running), Array(8).fill('done'));
  await Promise.all(stopped);
  assert.strictEqual(c.safeGetenv('CRED_WORKER'), `main${19999 % 7}`);
}

function memory() {
  process.env.CRED_KEPT = 'k'.repeat(100);
  process.env.CRED_LARGE = 'l'.repeat(5000);
  // Calls that read no file, many times; the ones that look a name up or change an id, fewer.
  const round = () => {
    for (let i = 0; i < 20000; i++) {
      c.safeGetenv('CRED_KEPT'); c.safeGetenv('CRED_LARGE'); c.safeGetenv('NO_SUCH_VARIABLE_MISUSE'); c.getTempDir();
      c.getgroups();
      if (i % 10 === 0) { c.setuid('nosuchuser-misuse'); c.setgroups(['nosuchgroup-misuse']); c.initgroups(4000000, 0); }
      // A real change of ids is slow: glibc has every thread of the process make it.
      if (i % 200 === 0) {
        c.setuid(c.getuid());
        try { c.setgroups([0]); } catch { /* EPERM unless root */ }
      }
    }
    globalThis.gc();
  };
  round();
  const before = process.memoryUsage().rss;
  for (let i = 0; i < 5; i++) round();
  const kept = (process.memoryUsage().rss - before) / (5 * 20000);
  assert.ok(kept < 64, `${kept.toFixed(1)} bytes kept for each round of calls`);
  return kept;
}

(async () => {
  wrongArguments();
  sizes();
  await workers();
  const kept = memory();
  console.log(`credentials misuse: ok (${kept.toFixed(1)} bytes kept for each round of calls)`);
})().catch((e) => { console.error(e); process.exit(1); });
