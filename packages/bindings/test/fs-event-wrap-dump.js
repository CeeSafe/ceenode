'use strict';
// Prints what internalBinding('fs_event_wrap') does, for a diff between Node and Edge.js: the class, its prototypes
// and its getter, misuse that Node survives, start()'s arguments, the events and their file names in each encoding,
// errors, close, ref, async_hooks, and a worker that ends while it watches. Run with --expose-internals.
// Left out: AsyncWrap's prototype (async-owners-dump.js has it), and, as this binding has none of it, the binding object's
// prototype, and the class's own `arguments` and `caller`.
const { internalBinding } = require('internal/test/binding');
const fs = require('fs');
const os = require('os');
const path = require('path');
const async_hooks = require('async_hooks');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const { FSEvent } = internalBinding('fs_event_wrap');

if (!isMainThread) {
  const h = new FSEvent();
  h.onchange = (status, type, name) => parentPort.postMessage([status, type, name]);
  parentPort.postMessage(['started', h.start(workerData, true, false, 'utf8')]);
  return;
}

const lines = [];
const out = (...a) => {
  const line = a.map((x) => typeof x === 'string' ? x : Buffer.isBuffer(x) ? `<Buffer ${x.toString('hex')}>` :
    typeof x === 'function' ? `[function ${x.name}]` : JSON.stringify(x)).join(' ');
  lines.push(line);
  console.log(line);
};
const attempt = (fn) => { try { return fn(); } catch (e) { return `${e.constructor.name}: ${e.message}`; } };
const later = (ms = 300) => new Promise((resolve) => setTimeout(resolve, ms));
const describe = (o) => Object.getOwnPropertyNames(o).map((k) => {
  const d = Object.getOwnPropertyDescriptor(o, k);
  const kind = d.get ? `get(${JSON.stringify(d.get.name)},${d.get.length},${typeof d.get.prototype})` : typeof d.value;
  return `${k}:${kind}${d.writable ? 'w' : ''}${d.enumerable ? 'e' : ''}${d.configurable ? 'c' : ''}`;
}).join(' ');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fsevent-'));
process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }));
let dirs = 0;
const fresh = () => { const d = path.join(root, `d${dirs++}`); fs.mkdirSync(d); return d; };

async function main() {
  out('-- shape');
  out('binding', describe(internalBinding('fs_event_wrap')));
  out('class', FSEvent.name, FSEvent.length, typeof FSEvent);
  out('prototype', describe(FSEvent.prototype));
  const handleProto = Object.getPrototypeOf(FSEvent.prototype);
  out('handle wrap', describe(handleProto), handleProto.constructor.name, handleProto.constructor.length);
  for (const k of ['start', 'close', 'hasRef', 'ref', 'unref']) {
    const f = FSEvent.prototype[k] ?? handleProto[k];
    out('method', k, f.name, f.length);
  }
  const getter = Object.getOwnPropertyDescriptor(FSEvent.prototype, 'initialized').get;
  // V8 words it as a read-only property for Node's template and as a getter alone for ours: the class is the same.
  out('set initialized', attempt(() => { 'use strict'; const h = new FSEvent(); h.initialized = 5; return h.initialized; }).split(':')[0]);
  out('delete initialized', attempt(() => delete FSEvent.prototype.initialized));
  out('own of new', describe(new FSEvent()));
  out('new with arguments', describe(new FSEvent(1, 2, 3)));
  out('subclass', attempt(() => { class Sub extends FSEvent {} const s = new Sub(); return [s instanceof FSEvent, s.initialized, s.hasRef()]; }));

  out('-- wrong receivers');
  const strangers = [{}, [], Object.create(FSEvent.prototype), new Map(), 1, 'x', null, undefined];
  for (const s of strangers) {
    out('receiver', typeof s, attempt(() => getter.call(s)), attempt(() => FSEvent.prototype.start.call(s, root, true, false, 'utf8')),
      attempt(() => handleProto.close.call(s)), attempt(() => handleProto.hasRef.call(s)),
      attempt(() => handleProto.ref.call(s)), attempt(() => handleProto.unref.call(s)));
  }

  out('-- unstarted');
  const u = new FSEvent();
  out('unstarted', u.initialized, u.hasRef(), u.ref(), u.hasRef(), u.unref(), u.hasRef(), u.close(), u.close(() => out('never')));
  out('after close', u.initialized, u.hasRef());
  const ustart = u.start(fresh(), true, false, 'utf8');
  out('start after an unstarted close', ustart, u.initialized, u.hasRef());
  u.close();

  out('-- start');
  const dir = fresh();
  for (const persistent of [true, false, 1, 'true', undefined, null, {}]) {
    const h = new FSEvent();
    out('persistent', JSON.stringify(persistent) ?? 'undefined', h.start(dir, persistent, false, 'utf8'), h.initialized, h.hasRef());
    h.close();
  }
  for (const recursive of [true, false, 1]) {
    const h = new FSEvent();
    out('recursive', recursive, h.start(dir, true, recursive, 'utf8'), h.initialized);
    h.close();
  }
  for (const extra of [[], [1, 2, 3]]) {
    const h = new FSEvent();
    out('extra arguments', extra.length, h.start(dir, true, false, 'utf8', ...extra));
    h.close();
  }
  for (const p of [Buffer.from(dir), new Uint8Array(Buffer.from(dir)), `${dir}\0junk`, Buffer.from(`${dir}\0junk`),
    `${dir}/`, `${dir}/.`, '', 5, {}, [], true, null, undefined]) {
    const h = new FSEvent();
    const shown = typeof p === 'string' ? p.replace(root, '<root>').replace('\0', '\\0') :
      Buffer.isBuffer(p) ? 'Buffer' : p instanceof Uint8Array ? 'Uint8Array' : JSON.stringify(p) ?? 'undefined';
    if (typeof p === 'string' || p instanceof Uint8Array) {
      const r = h.start(p, true, false, 'utf8');
      out('path', shown, r, h.initialized, h.hasRef());
      h.close();
    } else {
      out('path', shown, 'skipped: Node aborts');
    }
  }
  const missing = path.join(dir, 'missing');
  const notDir = path.join(dir, 'file');
  fs.writeFileSync(notDir, 'x');
  for (const [name, p] of [['missing', missing], ['under a file', path.join(notDir, 'x')], ['a file', notDir]]) {
    const h = new FSEvent();
    const r = h.start(p, true, false, 'utf8');
    out('start', name, r, h.initialized, h.hasRef(), h.unref(), h.hasRef(), h.ref(), h.hasRef());
    // A start() on the closing handle is left to the misuse test: Node's reuses the handle, and libuv aborts.
    out('then', h.close(() => out('close after a failed start')), h.initialized);
  }
  await later(50);

  out('-- events');
  const watched = fresh();
  const seen = [];
  const h = new FSEvent();
  h.onchange = function (...args) {
    seen.push([this === h, args.length, args[0], args[1], args[2]]);
  };
  out('start', h.start(watched, true, false, 'utf8'), h.initialized, h.hasRef());
  const step = async (name, act) => {
    seen.length = 0;
    act();
    await later(150);
    const unique = [...new Set(seen.map((s) => JSON.stringify(s)))].sort();
    out('event', name, unique.join(' '));
  };
  await step('create', () => fs.writeFileSync(path.join(watched, 'a.txt'), '1'));
  await step('append', () => fs.appendFileSync(path.join(watched, 'a.txt'), '2'));
  await step('rename', () => fs.renameSync(path.join(watched, 'a.txt'), path.join(watched, 'b.txt')));
  await step('chmod', () => fs.chmodSync(path.join(watched, 'b.txt'), 0o600));
  await step('mkdir', () => fs.mkdirSync(path.join(watched, 'sub')));
  await step('in a subdirectory', () => fs.writeFileSync(path.join(watched, 'sub', 'c.txt'), '1'));
  await step('unlink', () => fs.unlinkSync(path.join(watched, 'b.txt')));
  await step('unicode', () => fs.writeFileSync(path.join(watched, 'é😀.txt'), '1'));
  await step('bad UTF-8', () => fs.writeFileSync(Buffer.concat([Buffer.from(watched + '/'), Buffer.from([0x66, 0xff, 0xc3, 0x28])]), '1'));
  h.onchange = 5;
  await step('onchange not a function', () => fs.writeFileSync(path.join(watched, 'd.txt'), '1'));
  h.onchange = undefined;
  await step('onchange removed', () => fs.writeFileSync(path.join(watched, 'e.txt'), '1'));
  Object.defineProperty(h, 'onchange', { get() { out('onchange read'); return () => {}; }, configurable: true });
  await step('onchange getter', () => fs.writeFileSync(path.join(watched, 'f.txt'), '1'));
  delete h.onchange;
  h.close();

  out('-- encodings');
  const names = ['plain.txt', 'é😀.txt', Buffer.from([0x66, 0xff, 0xc3, 0x28]), 'ab'];
  const encodings = ['utf8', 'UTF-8', 'Utf8', 'utf-16le', 'UCS2', 'ucs-2', 'latin1', 'binary', 'BINARY', 'buffer',
    'Buffer', 'base64', 'base64url', 'BASE64URL', 'ascii', 'hex', 'HEX', 'utf8\0hex', 'hex\0junk', 'nope', '', 'utf16',
    5, null, undefined, {}, ['hex'], { toString() { return 'hex'; } }];
  for (const encoding of encodings) {
    const d = fresh();
    const got = [];
    const e = new FSEvent();
    e.onchange = (status, type, name) => got.push(name);
    const label = typeof encoding === 'string' ? JSON.stringify(encoding) :
      typeof encoding === 'object' && encoding !== null && !Array.isArray(encoding) && encoding.toString !== Object.prototype.toString ? 'toString' :
      JSON.stringify(encoding) ?? 'undefined';
    e.start(d, true, false, encoding);
    for (const n of names) {
      fs.writeFileSync(Buffer.isBuffer(n) ? Buffer.concat([Buffer.from(d + '/'), n]) : path.join(d, n), '1');
    }
    await later(100);
    const unique = [];
    for (const g of got) if (!unique.some((x) => Buffer.isBuffer(x) ? Buffer.isBuffer(g) && x.equals(g) : x === g)) unique.push(g);
    out('encoding', label, ...unique.map((g) => Buffer.isBuffer(g) ? g : typeof g === 'string' ? `${typeof g}:${JSON.stringify(g)}` : String(g)));
    e.close();
  }

  out('-- the watched path itself');
  const file = path.join(fresh(), 'self.txt');
  fs.writeFileSync(file, '1');
  const fileEvents = [];
  const fe = new FSEvent();
  fe.onchange = (status, type, name) => fileEvents.push([status, type, name]);
  out('start on a file', fe.start(file, true, false, 'utf8'));
  fs.appendFileSync(file, '2');
  await later(150);
  fs.renameSync(file, file + '.moved');
  await later(150);
  fs.unlinkSync(file + '.moved');
  await later(150);
  out('file events', [...new Set(fileEvents.map((x) => JSON.stringify(x)))].sort().join(' '));
  fe.close();
  const dirEvents = [];
  const gone = fresh();
  const ge = new FSEvent();
  ge.onchange = (status, type, name) => dirEvents.push([status, type, name]);
  out('start on a directory to remove', ge.start(gone, true, false, 'utf8'));
  fs.rmdirSync(gone);
  await later(150);
  out('removed directory events', [...new Set(dirEvents.map((x) => JSON.stringify(x)))].sort().join(' '), ge.initialized, ge.hasRef());
  ge.close();

  out('-- close');
  const c = new FSEvent();
  const cdir = fresh();
  c.start(cdir, true, false, 'utf8');
  const closedWith = [];
  c.onchange = () => out('onchange after close');
  out('close', c.close(function (...args) {
    closedWith.push([this === c, args.length, c.initialized, c.hasRef(), c.close(), c.ref(), c.unref()]);
  }), c.initialized, c.hasRef(), c.ref(), c.hasRef(), c.unref(), c.hasRef(), c.ref());
  out('close again', c.close(() => out('second close callback')), c.initialized);
  fs.writeFileSync(path.join(cdir, 'x'), '1');
  await later(100);
  out('closed with', closedWith);
  // `initialized` and start() are left to the misuse test: Node's CHECK their wrap, which is gone, and abort.
  out('after the close callback', c.hasRef(), c.close(), c.ref(), c.unref());
  for (const cb of [5, 'x', {}, null]) {
    const k = new FSEvent();
    k.start(cdir, true, false, 'utf8');
    out('close with', JSON.stringify(cb), k.close(cb));
  }
  const inside = new FSEvent();
  const idir = fresh();
  let count = 0;
  inside.onchange = () => { count++; inside.close(() => out('closed inside onchange', count)); };
  inside.start(idir, true, false, 'utf8');
  for (let i = 0; i < 5; i++) fs.writeFileSync(path.join(idir, `f${i}`), '1');
  await later(150);
  out('events after closing inside onchange', count);

  out('-- exceptions');
  const thrower = new FSEvent();
  const tdir = fresh();
  thrower.onchange = () => { throw new Error('from onchange'); };
  const caught = [];
  const onUncaught = (e) => caught.push(e.message);
  process.on('uncaughtException', onUncaught);
  thrower.start(tdir, true, false, 'utf8');
  fs.writeFileSync(path.join(tdir, 'x'), '1');
  await later(150);
  out('uncaught', [...new Set(caught)], thrower.initialized);
  process.off('uncaughtException', onUncaught);
  thrower.close();
  const ticks = [];
  const ticker = new FSEvent();
  const kdir = fresh();
  ticker.onchange = () => { ticks.push('onchange'); process.nextTick(() => ticks.push('tick')); Promise.resolve().then(() => ticks.push('microtask')); };
  ticker.start(kdir, true, false, 'utf8');
  fs.writeFileSync(path.join(kdir, 'x'), '1');
  setTimeout(() => ticks.push('timer'), 100);
  await later(150);
  out('ticks', [...new Set(ticks)]);
  ticker.close();

  out('-- async_hooks');
  const hooked = [];
  const ids = new Map();
  const name = (id) => ids.get(id) ?? '?';
  const hook = async_hooks.createHook({
    init(id, type) { if (type === 'FSEVENTWRAP') { ids.set(id, `w${ids.size}`); hooked.push(`init ${name(id)}`); } },
    before(id) { if (ids.has(id)) hooked.push(`before ${name(id)}`); },
    after(id) { if (ids.has(id)) hooked.push(`after ${name(id)}`); },
    destroy(id) { if (ids.has(id)) hooked.push(`destroy ${name(id)}`); },
  }).enable();
  const a = new FSEvent();
  const adir = fresh();
  a.onchange = () => {
    hooked.push(`onchange in ${name(async_hooks.executionAsyncId())}, trigger ${async_hooks.triggerAsyncId() === 1 || ids.has(async_hooks.triggerAsyncId()) ? 'ok' : 'other'}`);
    if (!a.closing) { a.closing = true; a.close(() => hooked.push(`close callback in ${name(async_hooks.executionAsyncId())}`)); }
  };
  a.start(adir, true, false, 'utf8');
  const b = new FSEvent();
  b.start(fresh(), false, false, 'utf8');
  b.close();
  fs.writeFileSync(path.join(adir, 'x'), '1');
  await later(150);
  hook.disable();
  out('hooks', hooked);

  out('-- ref');
  const r = new FSEvent();
  r.start(fresh(), true, false, 'utf8');
  out('ref', r.hasRef(), r.unref(), r.hasRef(), r.unref(), r.hasRef(), r.ref(), r.hasRef());
  r.unref();
  globalThis.unrefWatcher = r;

  out('-- worker');
  const wdir = fresh();
  const worker = new Worker(__filename, { workerData: wdir });
  const messages = [];
  await new Promise((resolve) => {
    worker.on('message', (m) => {
      messages.push(m);
      if (m[0] === 'started') fs.writeFileSync(path.join(wdir, 'from-main'), '1');
      else if (messages.length === 2) worker.terminate();
    });
    worker.on('exit', resolve);
  });
  out('worker', messages[0], messages.length >= 2, messages[1]?.[2]);

  out('-- owner, from lib');
  const watcher = fs.watch(fresh());
  out('owner', describe(FSEvent.prototype), watcher._handle.owner === watcher);
  watcher.close();
  out('done');
}

main();
process.on('exit', () => out('exit, with an unref\'d watcher open', globalThis.unrefWatcher.initialized));
