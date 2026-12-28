'use strict';
// The fs binding misused: arguments of the wrong kinds, counts and values for every function, which must throw and never
// stop the process; requests used twice, borrowed or without a callback; callbacks, getters and async hooks that throw,
// call back in, or take away the memory that is being read or written; memory that is transferred, shared, shrunk or grown
// while libuv has it; StatWatchers closed, dropped and started at the wrong times; trees that change while they are
// removed; deep and wide ones; workers ended in the middle of it all; and memory and descriptors over many rounds.
// Run with --expose-internals --expose-gc. Prints "fs misuse: ok".
const assert = require('assert');
const asyncHooks = require('async_hooks');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { internalBinding } = require('internal/test/binding');
const { Worker, isMainThread, workerData } = require('worker_threads');
const b = internalBinding('fs');
const { FSReqCallback, StatWatcher, FileHandle, kUsePromises } = b;

const request = (oncomplete, bigint) => { const req = new FSReqCallback(bigint); req.oncomplete = oncomplete; return req; };
const ask = (f, bigint) => new Promise((resolve) => f(request((...a) => resolve(a), bigint)));

if (!isMainThread) {
  // Every kind of request in flight, watchers and descriptors open, while the worker ends.
  const { dir, how } = workerData;
  const buffer = Buffer.alloc(1 << 16);
  const again = () => {
    b.stat(dir, false, request(again));
    b.stat(dir, false, kUsePromises).then(() => {});
    b.readdir(dir, 'utf8', true, request(() => {}));
    b.mkdir(`${dir}/w/${Math.random()}/a/b/c`, 0o777, true, kUsePromises).catch(() => {});
    b.open(`${dir}/f0`, 0, 0, request((err, fd) => { if (!err) b.read(fd, buffer, 0, buffer.length, -1, request(() => fs.closeSync(fd))); }));
    b.openFileHandle(`${dir}/f0`, 0, 0, kUsePromises).then((h) => h.close(), () => {});
    b.writeString(9999, 'x', 0, 'utf8', kUsePromises).catch(() => {});
  };
  for (let i = 0; i < 6; i++) again();
  for (let i = 0; i < 5; i++) { const w = new StatWatcher(i % 2 === 0); w.onchange = () => {}; if (i) w.start(`${dir}/none`, 1); if (i === 3) w.close(); }
  if (how === 'spin') { const end = Date.now() + 100; while (Date.now() < end); }
  if (how === 'exit') setTimeout(() => process.exit(), 20);
  if (how === 'throw') setTimeout(() => { throw new Error('on purpose'); }, 20);
  return;
}

const throws = (f, code) => {
  let caught;
  try { f(); } catch (e) { caught = e; }
  assert(caught, `no throw from ${f}`);
  if (code) assert.strictEqual(caught.code, code, `${f}: ${caught.stack}`);
  return caught;
};
const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const fds = () => fs.readdirSync('/proc/self/fd').length;
const rss = () => process.memoryUsage().rss;
const uncaught = (f) => new Promise((resolve) => {
  process.once('uncaughtException', resolve);
  f();
});

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-misuse-'));
  process.chdir(dir);
  for (let i = 0; i < 50; i++) fs.writeFileSync(`f${i}`, 'x'.repeat(i));
  const text = Buffer.from('0123456789');

  // Every function with every kind of thing in every place. What they do to the disk stays in an empty directory.
  fs.mkdirSync('junk'); process.chdir('junk');
  const strange = () => [
    undefined, null, true, false, 0, 1, -1, 3.5, NaN, Infinity, -Infinity, 2 ** 31, 2 ** 53, -(2 ** 60), 1e300, 10n, -(2n ** 70n), '', 'a', 'a\0b', 'é\ud800',
    Symbol('s'), kUsePromises, {}, [], [1], [Buffer.alloc(2)], () => {}, Object.create(null), new Proxy({}, {}), new Proxy(() => {}, {}), Buffer.alloc(0), Buffer.from('a'),
    new Float64Array(2), new DataView(new ArrayBuffer(3)), new ArrayBuffer(4), new Uint8Array(new SharedArrayBuffer(4)), new Date(), /x/, new FSReqCallback(), new StatWatcher(), new Error('x'),
    { get constructor() { throw new Error('constructor'); } }, { constructor: { name: 5 } }, new Proxy({}, { get() { throw new Error('trap'); } }),
  ];
  const quiet = () => {};
  process.on('unhandledRejection', quiet);
  const functions = Object.entries(b).filter(([, v]) => typeof v === 'function' && !v.prototype?.constructor?.name.match(/^(FSReq|Stat|File)/)).map(([k]) => k);
  assert(functions.length >= 45, String(functions.length));
  const mine = (name, args) => {
    // Descriptors that are the test's own, 0 to 2 and those that are open, are left alone, as is the root.
    if (/^(close|ftruncate|fch|futimes)/.test(name) && typeof args[0] === 'number' && args[0] >= 0) args[0] = 100000;
    if (/^(read$|readBuffers|readFileUtf8|write)/.test(name) && typeof args[0] === 'number' && args[0] >= 0) args[0] = 100000;
    if (name === 'rmSync' && typeof args[1] === 'number' && args[1] > 2) args[1] = 2;
    if (name === 'rmSync' && typeof args[3] === 'number') args[3] = 0;
    return args;
  };
  const kinds = strange().length;
  for (const name of functions) {
    for (let count = 0; count <= 8; count++) {
      for (let i = 0; i < kinds; i++) {
        const args = [];
        for (let k = 0; k < count; k++) { const list = strange(); args.push(list[(i * (k * 7 + 1) + k * 5) % list.length]); }
        try { const r = b[name](...mine(name, args)); if (r instanceof FileHandle) r.close().catch(quiet); else if (r instanceof Promise) r.catch(quiet); } catch { /* as it should */ }
      }
    }
    // Good arguments, but for one.
    const good = { access: ['a', 0], open: ['a', 0, 0], openFileHandle: ['a', 0, 0], read: [100000, text, 0, 1, 0], writeBuffer: [100000, text, 0, 1, 0], writeString: [100000, 's', 0, 'utf8'], mkdir: ['a/b', 0, true], readdir: ['.', 'utf8', true], stat: ['a', false, undefined], symlink: ['a', 'c', 0], copyFile: ['a', 'c', 0], utimes: ['a', 0, 0], futimes: [100000, 0, 0], chown: ['a', -1, -1], cpSyncCopyDir: ['a', 'c', true, true, true, true, true], cpSyncCheckPaths: ['a', 'c', true, true], cpSyncOverrideFile: ['a', 'c', 0, true], legacyMainResolve: [dir, 'x', 'file:///x'], readBuffers: [100000, [text], 0], writeBuffers: [100000, [text], 0] }[name];
    for (let k = 0; good && k <= good.length; k++) {
      for (const odd of strange()) {
        const args = [...good]; args[k] = odd;
        try { const r = b[name](...mine(name, args)); if (r instanceof Promise) r.catch(quiet); } catch { /* as it should */ }
      }
    }
  }
  await later(100);
  process.off('unhandledRejection', quiet);
  process.chdir(dir); fs.rmSync('junk', { recursive: true, force: true });

  // Requests: used twice, not one, borrowed, without a callback.
  const once = request(() => {});
  b.stat('f0', false, once);
  throws(() => b.stat('f0', false, once), 'ERR_INVALID_STATE');
  await later(20);
  throws(() => b.stat('f0', false, once), 'ERR_INVALID_STATE');
  throws(() => internalBinding('fs_dir').opendir('.', 'utf8', once), 'ERR_INVALID_STATE');
  for (const not of [{}, Object.create(FSReqCallback.prototype), new Proxy(new FSReqCallback(), {}), () => {}, Object.create(new FSReqCallback()), 5, 'x', null]) throws(() => b.stat('f0', false, not), 'ERR_INVALID_ARG_TYPE');
  throws(() => FSReqCallback());
  throws(() => FSReqCallback.prototype.getAsyncId.call({}));
  b.stat('f0', false, new FSReqCallback());
  b.stat('f0', false, request(5));
  // The object of a promise's request is no request to use again.
  let resource;
  const hook = asyncHooks.createHook({ init(id, type, trigger, object) { if (type === 'FSREQPROMISE') resource = object; } }).enable();
  await b.stat('f0', false, kUsePromises);
  hook.disable();
  assert(resource.promise instanceof Promise);
  throws(() => b.stat('f0', false, resource), 'ERR_INVALID_ARG_TYPE');
  throws(() => new resource.constructor().getAsyncId());

  // Callbacks that throw, and one that is a getter that does.
  assert.strictEqual((await uncaught(() => b.stat('f0', false, request(() => { throw new Error('one'); })))).message, 'one');
  assert.strictEqual((await uncaught(() => { const r = new FSReqCallback(); Object.defineProperty(r, 'oncomplete', { get() { throw new Error('two'); } }); b.stat('f0', false, r); })).message, 'two');
  assert.strictEqual((await uncaught(() => b.open('none', 0, 0, request((e) => { throw e; })))).code, 'ENOENT');

  // A callback that does more, deep in, and at once.
  await new Promise((resolve) => {
    let left = 60;
    const step = () => { if (--left < 0) return resolve(); b.stat('f1', left % 2 === 0, request(step)); b.lstat('f1', false, undefined, true); gc(); };
    step();
  });

  // Memory that goes away: before the operation, in a getter or in a hook; and while libuv has it.
  const fd = fs.openSync('data', 'w+');
  b.writeBuffer(fd, text, 0, 10, 0, undefined, {});
  const gone = () => { const u = new Uint8Array(8); structuredClone(u.buffer, { transfer: [u.buffer] }); return u; };
  throws(() => b.read(fd, gone(), 0, 1, 0)); throws(() => b.writeBuffer(fd, gone(), 0, 1, 0, undefined, {})); throws(() => b.read(fd, new Uint8Array(4), 4, 0, 0)); throws(() => b.read(fd, new Uint8Array(4), 0, 5, 0)); throws(() => b.read(fd, new Uint8Array(4), 3, 2, 0)); throws(() => b.read(fd, new Uint8Array(4), -1, 1, 0));
  const taker = asyncHooks.createHook({ init(id, type) { if (type === 'FSREQPROMISE' && victim) { const v = victim; victim = null; structuredClone(v.buffer, { transfer: [v.buffer] }); } } }).enable();
  let victim = new Uint8Array(1 << 16);
  throws(() => b.read(fd, victim, 0, 10, 0, kUsePromises)); victim = new Uint8Array(1 << 16);
  throws(() => b.writeBuffer(fd, victim, 0, 10, 0, kUsePromises)); victim = new Uint8Array(1 << 16);
  await b.writeBuffers(fd, [victim, text], 0, kUsePromises).then(() => {}, () => {});
  taker.disable(); victim = null;
  const trick = [text, text]; Object.defineProperty(trick, 1, { get() { trick.length = 0; trick[0] = null; return text; } });
  assert.strictEqual(b.writeBuffers(fd, trick, 0), 20);
  const big = 1 << 20;
  fs.writeFileSync('big', Buffer.alloc(big, 'z'));
  const source = fs.openSync('big', 'r');
  for (let i = 0; i < 30; i++) {
    const u = new Uint8Array(big);
    const done = ask((r) => b.read(source, u, 0, big, 0, r));
    const taken = structuredClone(u.buffer, { transfer: [u.buffer] });
    assert.strictEqual(u.length, 0);
    const [err, n] = await done;
    assert(err === null && n === big, String(err)); assert(taken.byteLength === big);
  }
  gc();
  for (let i = 0; i < 20; i++) {
    const buffer = new ArrayBuffer(big, { maxByteLength: big }); const u = new Uint8Array(buffer);
    const read = i % 2 ? ask((r) => b.read(source, u, 10, big - 10, 0, r)) : ask((r) => b.readBuffers(source, [new Uint8Array(buffer, 0, 100), u], 0, r));
    if (i % 3) buffer.resize(i % 3 === 1 ? 5 : 0);
    const [err] = await read; assert.strictEqual(err, null);
    if (i % 3 === 0) assert.strictEqual(u[50], 0x7a);
  }
  const shared = new Uint8Array(new SharedArrayBuffer(100)); assert.strictEqual(await b.read(source, shared, 0, 100, 0, kUsePromises), 100); assert.strictEqual(shared[99], 0x7a);
  const wasm = new WebAssembly.Memory({ initial: 1, maximum: 100 }); const inside = new Uint8Array(wasm.buffer);
  const reading = b.read(source, inside, 0, 65536, 0, kUsePromises); wasm.grow(5); assert.strictEqual(await reading, 65536);
  { const u = new Uint8Array(new ArrayBuffer(big, { maxByteLength: big })).fill(0x61); const w = b.writeBuffer(fd, u, 0, big, 0, kUsePromises); u.buffer.resize(0); assert.strictEqual(await w, big); assert.strictEqual(fs.readFileSync('data', 'latin1').slice(-3), 'aaa'); }
  const reads = []; for (let i = 0; i < 40; i++) reads.push(b.read(source, new Uint8Array(big), 0, big, 0, kUsePromises)); gc(); assert((await Promise.all(reads)).every((n) => n === big));

  // The arrays that stats go to, taken away: nothing is written, and nothing breaks.
  for (const name of ['statValues', 'bigintStatValues', 'statFsValues', 'bigintStatFsValues']) assert(b[name].length >= 7);
  await new Promise((resolve, reject) => new Worker(`
    const { internalBinding } = require('internal/test/binding'); const b = internalBinding('fs');
    for (const a of [b.statValues, b.bigintStatValues, b.statFsValues, b.bigintStatFsValues]) structuredClone(a.buffer, { transfer: [a.buffer] });
    b.stat('.', false, undefined, true); b.stat('.', true, undefined, true); b.statfs('.', false); b.statfs('.', true);
    const r = new b.FSReqCallback(); r.oncomplete = () => {}; b.stat('.', false, r);
    delete globalThis.Float64Array; globalThis.BigInt64Array = function() { return 5; };
    b.stat('.', false, b.kUsePromises).then((s) => { if (s.length !== 18) process.exit(3); }); b.stat('.', true, b.kUsePromises).then((s) => { if (typeof s[0] !== 'bigint') process.exit(4); });
  `, { eval: true }).on('error', reject).on('exit', (code) => code ? reject(new Error(`exit ${code}`)) : resolve()));

  // StatWatchers.
  throws(() => StatWatcher()); throws(() => new StatWatcher().start.call({}, 'f0', 1)); throws(() => StatWatcher.prototype.close.call(new FSReqCallback()));
  const w = new StatWatcher(false);
  throws(() => w.start()); throws(() => w.start('f0')); throws(() => w.start('f0', -1)); throws(() => w.start('f0', 1.5)); throws(() => w.start(5, 5)); throws(() => w.start('f0', 5, 5));
  assert.strictEqual(w.start('f0', 5), undefined); throws(() => w.start('f0', 5), 'ERR_INVALID_STATE');
  w.close(5); w.close(); assert(w.start('f0', 5) < 0); assert.strictEqual(w.hasRef(), true);
  await later(10); assert.strictEqual(w.start('f0', 5), undefined); w.ref(); w.unref();
  assert.strictEqual((await uncaught(() => { const s = new StatWatcher(false); s.onchange = () => { s.close(); throw new Error('three'); }; s.start('missing', 5); })).message, 'three');
  assert.strictEqual((await uncaught(() => { const s = new StatWatcher(false); s.close(() => { throw new Error('four'); }); })).message, 'four');
  for (let i = 0; i < 300; i++) { const s = new StatWatcher(i % 2); s.onchange = () => {}; s.start('f0', 1000); s.close(); if (i % 100 === 0) { gc(); await later(1); } }
  { const s = new StatWatcher(false); s.start('missing', 5); await later(30); s.close(); } // no onchange

  // Trees: deep, wide, and changed by others while they go. What is outside stays.
  fs.mkdirSync('outside'); for (let i = 0; i < 20; i++) fs.writeFileSync(`outside/${i}`, '');
  let deep = 'deep'; for (let i = 0; i < 900; i++) deep += '/d'; fs.mkdirSync(deep, { recursive: true });
  const before = fds();
  try { b.cpSyncCopyDir('deep', 'deep2', true, false, false, false, false); assert(fs.existsSync(deep.replace('deep', 'deep2'))); } catch (e) { assert(/EMFILE/.test(e.message), e.message); }
  for (const d of ['deep', 'deep2']) { try { b.rmSync(d, 0, true, 0); assert(!fs.existsSync(d)); } catch (e) { assert(/Too many open files/.test(e.message), e.message); } }
  assert.strictEqual(fds(), before);
  const swapper = new Worker(`
    const fs = require('fs'); const { workerData: { dir } } = require('worker_threads');
    for (;;) for (let i = 0; i < 10; i++) { const p = dir + '/swap/' + i; try { fs.renameSync(p, p + 'x'); fs.symlinkSync(dir + '/outside', p); } catch {} }
  `, { eval: true, workerData: { dir } });
  await new Promise((resolve) => swapper.once('online', resolve));
  for (let round = 0; round < 60; round++) {
    for (let i = 0; i < 10; i++) { try { fs.mkdirSync(`swap/${i}/sub`, { recursive: true }); fs.writeFileSync(`swap/${i}/sub/f`, ''); } catch { /* a link by now */ } }
    try { b.rmSync('swap', 3, true, 0); } catch { /* it filled again */ }
  }
  await swapper.terminate();
  assert.strictEqual(fs.readdirSync('outside').filter((n) => n !== 'sub').length, 20);
  fs.mkdirSync('wide'); for (let i = 0; i < 5000; i++) fs.writeFileSync(`wide/${i}`, '');
  assert.strictEqual(b.readdir('wide', 'utf8', false).length, 5000); assert.strictEqual((await b.readdir('wide', 'buffer', true, kUsePromises))[1].length, 5000);
  b.cpSyncCopyDir('wide', 'wide2', true, false, false, false, true); assert.strictEqual(fs.readdirSync('wide2').length, 5000); b.rmSync('wide', 0, true, 0); b.rmSync('wide2', 0, true, 0);
  await Promise.all(Array.from({ length: 20 }, (_, i) => b.mkdir(`many/a/b/c/d/${i % 3}`, 0o777, true, kUsePromises)));
  const long = Array.from({ length: 400 }, () => 'n').join('/'); b.mkdir(`long/${long}`, 0o777, true); assert((await b.mkdir(`long2/${long}`, 0o777, true, kUsePromises)).endsWith('long2')); assert(fs.existsSync(`long2/${long}`));

  // Workers that end meanwhile, however they do.
  for (const how of ['terminate', 'spin', 'exit', 'throw']) {
    for (let i = 0; i < 6; i++) {
      await new Promise((resolve) => {
        const worker = new Worker(__filename, { workerData: { dir, how } });
        worker.on('error', (e) => assert.strictEqual(e.message, 'on purpose', e.stack));
        worker.on('exit', resolve);
        if (how === 'terminate' || how === 'spin') setTimeout(() => worker.terminate(), 10 + i * 15);
      });
    }
  }
  await later(100);

  // Memory and descriptors, over many rounds.
  fs.closeSync(fd); fs.closeSync(source);
  const round = async () => {
    for (let i = 0; i < 300; i++) {
      await Promise.all([
        ask((r) => b.stat('f1', true, r)), b.stat('f1', false, kUsePromises), b.stat('none', false, kUsePromises).catch(() => {}), b.readdir('.', 'utf8', true, kUsePromises), b.access('none', 0, kUsePromises).catch(() => {}),
        b.open('f1', 0, 0, kUsePromises).then((f) => b.read(f, Buffer.alloc(100), 0, 100, -1, kUsePromises).then(() => b.close(f, kUsePromises))),
        b.openFileHandle('f1', 0, 0, kUsePromises).then((h) => h.close()), b.mkdir('r/a/b', 0o777, true, kUsePromises),
      ]);
      b.cpSyncCopyDir('r', 'r2', true, false, false, false, false); b.rmSync('r', 0, true, 0); b.rmSync('r2', 0, true, 0);
      b.readFileUtf8('f1', 0); b.writeFileUtf8('f3', 'text', 0o1101, 0o600); try { b.readFileUtf8('none', 0); } catch { /* none */ }
      try { b.legacyMainResolve(dir, 'x', 'file:///x'); } catch { /* none */ }
    }
    for (let i = 0; i < 200; i++) await new Promise((resolve) => { const s = new StatWatcher(false); s.start('f1', 1000); s.close(resolve); });
    gc(); await later(20); gc();
  };
  for (let i = 0; i < 3; i++) await round();
  const [memory, open] = [rss(), fds()];
  for (let i = 0; i < 4; i++) await round();
  assert.strictEqual(fds(), open);
  // A sanitizer keeps freed memory for a while.
  assert(process.env.ASAN_OPTIONS || rss() - memory < 30 << 20, `${(rss() - memory) >> 10} KB more`);
  process.chdir('/'); fs.rmSync(dir, { recursive: true, force: true });
  console.log('fs misuse: ok');
}
main().catch((e) => { console.error(e); process.exit(1); });
