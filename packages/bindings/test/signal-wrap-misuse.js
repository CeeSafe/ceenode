'use strict';
// internalBinding('signal_wrap') used as Node would not let it be (Node stops the process), and its memory: open handles
// keep their objects, closed ones let them go, an env's teardown closes what is left, and nothing grows.
// Run with --expose-internals --expose-gc.
const { internalBinding } = require('internal/test/binding');
const { Signal } = internalBinding('signal_wrap');
const assert = require('assert');
const { Worker } = require('worker_threads');

const later = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
const keep = setInterval(() => {}, 1000);
const SIGWINCH = 28; // ignored by default, so a signal no handle takes does nothing

async function collected(make) {
  let gone = false;
  const registry = new FinalizationRegistry(() => { gone = true; });
  (() => registry.register(make(), 'x'))();
  for (let i = 0; i < 20 && !gone; i++) { globalThis.gc(); await later(5); }
  return gone;
}

(async () => {
  // A second start throws, and the handle goes on working.
  const s = new Signal();
  s.unref();
  let got = 0;
  s.onsignal = () => { got++; };
  assert.strictEqual(s.start(SIGWINCH), 0);
  assert.throws(() => s.start(SIGWINCH), { code: 'ERR_INVALID_STATE' });
  assert.throws(() => s.start(10), { code: 'ERR_INVALID_STATE' });
  process.kill(process.pid, 'SIGWINCH');
  await later();
  assert.strictEqual(got, 1);
  assert.strictEqual(s.stop(), 0);
  assert.strictEqual(s.start(SIGWINCH), 0);

  // While closing and in the close callback, start and stop are refused.
  let inClose;
  s.close(() => { inClose = [s.start(SIGWINCH), s.stop(), s.hasRef(), s.ref(), s.unref(), s.close()]; });
  assert.deepStrictEqual([s.start(SIGWINCH), s.stop(), s.hasRef()], [-22, -22, false]);
  process.kill(process.pid, 'SIGWINCH');
  await later();
  assert.strictEqual(got, 1);
  assert.deepStrictEqual(inClose, [-22, -22, false, undefined, undefined, undefined]);
  assert.deepStrictEqual([s.start(SIGWINCH), s.stop(), s.hasRef(), s.close()], [undefined, undefined, undefined, undefined]);

  // Closing from inside onsignal, and collecting garbage there and in onclose.
  const t = new Signal();
  let closedT = false;
  t.onsignal = () => { t.close(() => { globalThis.gc(); closedT = true; }); globalThis.gc(); t.close(); };
  t.start(SIGWINCH);
  process.kill(process.pid, 'SIGWINCH');
  process.kill(process.pid, 'SIGWINCH');
  await later();
  assert(closedT);

  // An open handle keeps its object, started or not; a closed one lets it go, and so does one never made.
  assert.strictEqual(await collected(() => { const u = new Signal(); u.unref(); return u; }), false);
  assert.strictEqual(await collected(() => { const u = new Signal(); u.unref(); u.start(SIGWINCH); return u; }), false);
  assert.strictEqual(await collected(() => { const u = new Signal(); u.close(); return u; }), true);
  assert.strictEqual(await collected(() => { const u = new Signal(); u.start(SIGWINCH); u.close(() => {}); return u; }),
    true);

  // The wrong receivers are refused.
  for (const m of ['start', 'stop', 'close', 'ref', 'unref', 'hasRef']) {
    assert.throws(() => Signal.prototype[m].call({}), TypeError);
    assert.throws(() => Signal.prototype[m].call(new (internalBinding('block_list').SocketAddress)('1.2.3.4', 1, 2, 0)),
      TypeError);
    assert.throws(() => Signal.prototype[m].call(Object.create(Signal.prototype)), TypeError);
  }

  // Many handles, started and closed, and many signals: no growth.
  const round = async () => {
    for (let i = 0; i < 2000; i++) {
      const u = new Signal();
      u.onsignal = () => {};
      u.start(SIGWINCH);
      if (i % 100 === 0) process.kill(process.pid, 'SIGWINCH');
      u.close(i % 2 ? () => {} : undefined);
    }
    await later(10);
    for (let i = 0; i < 5; i++) { globalThis.gc(); await later(2); }
  };
  for (let i = 0; i < 3; i++) await round();
  const before = process.memoryUsage().rss;
  for (let i = 0; i < 10; i++) await round();
  const grown = (process.memoryUsage().rss - before) / 2 ** 20;
  assert(grown < 8, `grew ${grown.toFixed(1)} MB over 20000 handles`);

  // Workers that end with handles open, started or not, and some closing: their teardown closes them. A worker ends by
  // terminate(), by process.exit(), or, with every handle unref'd, by running out of work.
  const code = (how) => `
    const { internalBinding } = require('internal/test/binding');
    const { Signal } = internalBinding('signal_wrap');
    const { parentPort } = require('worker_threads');
    const open = [];
    for (let i = 0; i < 50; i++) {
      const s = new Signal(); s.onsignal = () => {};
      if (i % 2) s.start(${SIGWINCH});
      if (i % 3 || '${how}' === 'done') s.unref();
      if (i % 5 === 0) s.close(() => {});
      open.push(s);
    }
    if ('${how}' === 'exit') parentPort.once('message', () => process.exit(0));
    if ('${how}' === 'done') parentPort.unref();
    parentPort.postMessage('made');
  `;
  for (let i = 0; i < 30; i++) {
    const how = ['terminate', 'exit', 'done'][i % 3];
    const w = new Worker(code(how), { eval: true }); // it inherits --expose-internals
    const exit = new Promise((resolve) => w.once('exit', resolve));
    await new Promise((resolve) => w.once('message', resolve));
    if (how === 'terminate') await w.terminate();
    if (how === 'exit') w.postMessage('');
    process.kill(process.pid, 'SIGWINCH');
    await exit;
  }

  clearInterval(keep);
  console.log('signal_wrap misuse: ok');
})().catch((e) => { console.error(e); process.exit(1); });
