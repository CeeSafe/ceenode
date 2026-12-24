'use strict';
// The fs_event_wrap binding misused: wrong receivers and arguments, starts where Node aborts or reuses a closing handle,
// reads after the close callback, re-entrant and throwing callbacks, floods of events, directories removed under a
// watcher, many watchers dropped unstarted, workers torn down while they watch, and memory over many rounds.
// Run with --expose-internals --expose-gc. Prints "fs_event_wrap misuse: ok".
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { internalBinding } = require('internal/test/binding');
const { Worker, isMainThread, workerData } = require('worker_threads');
const { FSEvent } = internalBinding('fs_event_wrap');
const UV_EINVAL = -22;

if (!isMainThread) {
  // Watchers that see events while the worker is terminated, or that it leaves open, unref'd, at its end.
  const hs = [];
  for (let i = 0; i < 20; i++) {
    const h = new FSEvent();
    h.onchange = () => { for (let j = 0; j < 1000; j++); };
    h.start(workerData.dir, i % 2 === 1, false, i % 2 ? 'buffer' : 'hex');
    if (i % 3 === 0) h.close();
    hs.push(h);
  }
  if (workerData.spin) { const end = Date.now() + 500; while (Date.now() < end); }
  setTimeout(() => { for (const h of hs) if (h.hasRef()) h.close(); }, 200);
  return;
}

function throws(fn, check) {
  let error;
  try { fn(); } catch (e) { error = e; }
  assert(error, `expected a throw from ${fn}`);
  if (check) check(error);
}
const illegal = (e) => assert(e instanceof TypeError && e.message === 'Illegal invocation', e.stack);
const typeError = (e) => assert(e instanceof TypeError, e.stack);
const later = (ms = 100) => new Promise((resolve) => setTimeout(resolve, ms));
const rss = () => process.memoryUsage().rss;

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fsevent-misuse-'));
process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }));
let dirs = 0;
const fresh = () => { const d = path.join(root, `d${dirs++}`); fs.mkdirSync(d); return d; };

async function main() {
  const handleProto = Object.getPrototypeOf(FSEvent.prototype);
  const getter = Object.getOwnPropertyDescriptor(FSEvent.prototype, 'initialized').get;
  const methods = [FSEvent.prototype.start, getter, handleProto.close, handleProto.ref, handleProto.unref, handleProto.hasRef];
  const signal = new (internalBinding('signal_wrap').Signal)();
  const eld = internalBinding('performance').createELDHistogram(10);
  for (const m of methods) {
    for (const s of [{}, [], () => {}, new Proxy({}, {}), Object.create(new FSEvent()), signal, eld, 1, 'x', null, undefined,
      Symbol('s'), 1n]) {
      throws(() => m.call(s, root, true, false, 'utf8'), illegal);
    }
  }
  // HandleWrap's methods of another binding refuse an FSEvent.
  const fe = new FSEvent();
  for (const k of ['close', 'ref', 'unref', 'hasRef']) {
    throws(() => Object.getPrototypeOf(Object.getPrototypeOf(eld))[k].call(fe), illegal);
    throws(() => signal[k].call(fe), illegal);
  }
  signal.close();
  eld.close();
  throws(() => FSEvent(), typeError);

  // start()'s arguments, where Node aborts.
  const dir = fresh();
  for (const count of [0, 1, 2, 3]) {
    throws(() => new FSEvent().start(...[dir, true, false, 'utf8'].slice(0, count)), typeError);
  }
  for (const bad of [5, {}, [], true, null, undefined, Symbol('s'), 1n, () => {}, new ArrayBuffer(4), new Map()]) {
    const h = new FSEvent();
    throws(() => h.start(bad, true, false, 'utf8'), typeError);
    assert.strictEqual(h.initialized, false);
    assert.strictEqual(h.start(dir, true, false, 'utf8'), 0, 'a refused start leaves the handle unmade');
    h.close();
  }
  for (const p of ['', '\0', '\0\0\0', 'x'.repeat(1 << 20), '/'.repeat(5000), '\ud800', Buffer.alloc(0), Buffer.alloc(70000, 0x61)]) {
    const h = new FSEvent();
    const r = h.start(p, true, false, 'utf8');
    assert(typeof r === 'number', `start(${String(p).slice(0, 10)}) gave ${r}`);
    h.close();
  }
  for (const encoding of [Symbol('e'), 'x'.repeat(1 << 20), '\0', 'hex'.padEnd(1000, '\0'), new String('hex'), 1n]) {
    const h = new FSEvent();
    assert.strictEqual(h.start(dir, false, true, encoding), 0);
    h.close();
  }

  // A second start, where Node aborts; and starts on a closing or closed handle, where Node's reuses the handle.
  const twice = new FSEvent();
  assert.strictEqual(twice.start(dir, true, false, 'utf8'), 0);
  throws(() => twice.start(dir, true, false, 'utf8'), (e) => assert.strictEqual(e.code, 'ERR_INVALID_STATE'));
  let closed = false;
  twice.close(() => { closed = true; });
  assert.strictEqual(twice.start(dir, true, false, 'utf8'), UV_EINVAL);
  assert.strictEqual(twice.initialized, false);
  const failed = new FSEvent();
  assert.strictEqual(failed.start(path.join(dir, 'missing'), true, false, 'utf8'), -2);
  assert.strictEqual(failed.start(dir, true, false, 'utf8'), UV_EINVAL);
  assert.strictEqual(failed.hasRef(), true);
  await later(20);
  assert(closed);
  // After the close callback, where Node CHECKs its gone wrap and aborts, everything is undefined.
  for (const h of [twice, failed]) {
    assert.strictEqual(h.initialized, undefined);
    assert.strictEqual(h.start(dir, true, false, 'utf8'), undefined);
    assert.strictEqual(h.hasRef(), undefined);
    assert.strictEqual(h.close(), undefined);
  }

  // Callbacks that re-enter: onchange that closes others, starts more, and throws; close callbacks that throw.
  const busy = fresh();
  const watchers = [];
  const errors = [];
  const onUncaught = (e) => errors.push(e.message);
  process.on('uncaughtException', onUncaught);
  for (let i = 0; i < 30; i++) {
    const h = new FSEvent();
    h.onchange = () => {
      const other = watchers[(i + 7) % watchers.length];
      if (other.initialized) other.close(() => { throw new Error('from close'); });
      if (i % 5 === 0) {
        const more = new FSEvent();
        more.onchange = () => { throw new Error('from onchange'); };
        more.start(busy, false, false, 'base64');
      }
      if (i % 4 === 0) h.close();
      h.onchange = i % 2 ? null : h.onchange;
    };
    h.start(busy, true, false, ['utf8', 'buffer', 'hex', 'latin1', 'ucs2'][i % 5]);
    watchers.push(h);
  }
  for (let i = 0; i < 200; i++) fs.writeFileSync(path.join(busy, `f${i}`), 'x');
  await later(200);
  assert(errors.includes('from close'));
  for (const h of watchers) h.close();

  // A flood of events, and the directory removed under its watchers.
  const flood = fresh();
  let events = 0;
  const fl = new FSEvent();
  fl.onchange = (status, type, name) => { events++; assert.strictEqual(typeof name, 'string'); };
  fl.start(flood, true, false, 'hex');
  for (let i = 0; i < 5000; i++) fs.writeFileSync(path.join(flood, `${i}`.padStart(200, 'n')), 'x');
  const removed = new FSEvent();
  removed.onchange = () => {};
  removed.start(flood, true, false, 'utf8');
  fs.rmSync(flood, { recursive: true });
  await later(300);
  assert(events > 0);
  fl.close();
  removed.close();
  process.off('uncaughtException', onUncaught);

  // Watchers never started, made and collected: each has an async resource of its own.
  let before = rss();
  for (let round = 0; round < 10; round++) {
    for (let i = 0; i < 20000; i++) new FSEvent();
    globalThis.gc();
    await later(5);
  }
  globalThis.gc();
  assert(rss() - before < 150e6, `unstarted watchers kept ${rss() - before} bytes`);

  // Workers that watch and end, are terminated, or are torn down while they spin.
  const wdir = fresh();
  await Promise.all(Array.from({ length: 12 }, (_, i) => new Promise((resolve) => {
    const w = new Worker(__filename, { workerData: { dir: wdir, spin: i % 3 === 2 } });
    w.on('error', (e) => assert.fail(e));
    w.on('exit', resolve);
    w.on('online', () => {
      for (let j = 0; j < 50; j++) fs.writeFileSync(path.join(wdir, `w${i}-${j}`), 'x');
      if (i % 2) setTimeout(() => w.terminate(), i * 5);
    });
  })));

  // Memory over many rounds of start, events and close.
  const mdir = fresh();
  for (let round = 0; round < 40; round++) {
    if (round === 10) { globalThis.gc(); before = rss(); }
    const hs = [];
    for (let i = 0; i < 200; i++) {
      const h = new FSEvent();
      h.onchange = () => {};
      h.start(mdir, i % 2 === 0, false, i % 3 ? 'utf8' : 'buffer');
      hs.push(h);
    }
    fs.writeFileSync(path.join(mdir, 'x'), `${round}`);
    await later(5);
    for (const h of hs) h.close(() => {});
    await later(5);
    globalThis.gc();
  }
  await later(20);
  globalThis.gc();
  assert(rss() - before < 60e6, `rounds kept ${rss() - before} bytes`);

  // Left open at the end, ref'd or not: the env's teardown closes them.
  const open = new FSEvent();
  open.start(fresh(), false, false, 'utf8');
  console.log('fs_event_wrap misuse: ok');
}

main();
