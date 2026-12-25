'use strict';
// The fs_dir binding misused: too few arguments, paths and requests of the wrong kind, bufferSizes Node would not take,
// handles read and closed after their close or while a request on them runs, wrong receivers, re-entrant and throwing
// callbacks, large directories, handles dropped open, workers torn down mid-request, and memory over many rounds.
// Run with --expose-internals --expose-gc. Prints "fs_dir misuse: ok".
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { internalBinding } = require('internal/test/binding');
const { Worker, isMainThread, workerData } = require('worker_threads');
const binding = internalBinding('fs_dir');
const { DirHandle } = binding;
const { FSReqCallback } = internalBinding('fs');

function request(oncomplete) {
  const req = new FSReqCallback();
  req.oncomplete = oncomplete;
  return req;
}

if (!isMainThread) {
  // Requests in flight, and handles left open, while the worker is terminated.
  const handles = [];
  const again = () => {
    for (let i = 0; i < 4; i++) {
      binding.opendir(workerData.dir, 'utf8', request((err, h) => {
        if (err) return;
        handles.push(h);
        h.read('buffer', 3, request(() => { if (handles.length % 2) h.close(request(again)); else again(); }));
      }));
    }
    binding.opendirSync(workerData.dir);
  };
  again();
  if (workerData.spin) { const end = Date.now() + 200; while (Date.now() < end); }
  return;
}

function throws(fn, check) {
  let caught;
  try { fn(); } catch (e) { caught = e; }
  assert(caught, `no throw from ${fn}`);
  for (const [key, value] of Object.entries(check)) assert.strictEqual(caught[key], value, `${key} of ${caught.stack}`);
  return caught;
}

const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const rss = () => process.memoryUsage().rss;
const roots = [];
function fresh(count = 0) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-dir-misuse-'));
  roots.push(dir);
  for (let i = 0; i < count; i++) fs.writeFileSync(path.join(dir, `f${i}`), '');
  return dir;
}
const readAll = (handle, size, encoding = 'utf8') => {
  const names = [];
  for (let batch; (batch = handle.read(encoding, size)) !== null;) {
    assert(batch.length > 0 && batch.length <= size * 2);
    for (let i = 0; i < batch.length; i += 2) names.push(batch[i]);
  }
  return names;
};
const readAsync = (handle, size, encoding = 'utf8') => new Promise((resolve, reject) => {
  const names = [];
  const next = () => handle.read(encoding, size, request((err, batch) => {
    if (err) return reject(err);
    if (batch === null) return resolve(names);
    for (let i = 0; i < batch.length; i += 2) names.push(batch[i]);
    next();
  }));
  next();
});

async function main() {
  const dir = fresh(10);

  // Too few arguments, and paths that are neither a string nor a Buffer, where Node stops the process.
  for (const call of [() => binding.opendir(), () => binding.opendir(dir), () => binding.opendirSync()]) {
    throws(call, { name: 'TypeError', code: 'ERR_MISSING_ARGS' });
  }
  for (const bad of [1, null, undefined, {}, [], Symbol('x'), () => {}]) {
    throws(() => binding.opendirSync(bad), { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' });
    throws(() => binding.opendir(bad, 'utf8'), { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' });
  }
  // A zero byte ends the path, as libuv reads it.
  assert.strictEqual(readAll(binding.opendirSync(Buffer.from(`${dir}\0junk`)), 4).length, 10);
  // A Uint8Array is a path's bytes too.
  assert.strictEqual(readAll(binding.opendirSync(new TextEncoder().encode(dir)), 4).length, 10);

  // Requests that are not FSReqCallbacks: refused before anything starts.
  let called = 0;
  const fakes = [{}, { oncomplete() { called++; } }, 1, 'req', Symbol('req'), null, Object.create(FSReqCallback.prototype),
                 new (internalBinding('block_list').BlockList)(), binding.opendirSync(dir), new DirHandle(), () => {}];
  for (const fake of fakes) {
    if (fake === null) continue;
    throws(() => binding.opendir(dir, 'utf8', fake), { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' });
    const h = binding.opendirSync(dir);
    throws(() => h.read('utf8', 4, fake), { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' });
    throws(() => h.close(fake), { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' });
    assert.strictEqual(readAll(h, 4).length, 10);
    h.close();
  }
  // null is a request that is not undefined: refused too.
  throws(() => binding.opendir(dir, 'utf8', null), { code: 'ERR_INVALID_ARG_TYPE' });
  // A subclass of FSReqCallback is one.
  class Sub extends FSReqCallback {}
  await new Promise((resolve) => {
    const req = new Sub();
    req.oncomplete = (err, h) => { assert.strictEqual(err, null); assert(h instanceof DirHandle); h.close(); resolve(); };
    binding.opendir(dir, 'utf8', req);
  });
  await later(5);
  assert.strictEqual(called, 0);

  // bufferSize: a number, 0 to 2^32 - 1.
  {
    const h = binding.opendirSync(dir);
    throws(() => h.read('utf8'), { name: 'TypeError', code: 'ERR_MISSING_ARGS' });
    for (const bad of ['4', null, undefined, {}, 4n]) throws(() => h.read('utf8', bad), { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' });
    for (const bad of [NaN, -1, -Infinity, Infinity, 2 ** 32, 1e300]) throws(() => h.read('utf8', bad), { name: 'RangeError', code: 'ERR_OUT_OF_RANGE' });
    // 0 before any other size is libuv's EINVAL, as in Node; after one, a read of nothing, which ends nothing.
    throws(() => h.read('utf8', 0), { code: 'EINVAL', syscall: 'readdir' });
    assert.strictEqual(h.read('utf8', 2.9).length, 4);
    assert.strictEqual(h.read('utf8', 0), null);
    assert.strictEqual(h.read('utf8', 0.5), null);
    assert.strictEqual(readAll(h, 3).length, 8);
    h.close();
    // Async, 0 first: the error comes back at once, through oncomplete, as Node's AsyncCall gives it.
    const h2 = binding.opendirSync(dir);
    let early;
    h2.read('utf8', 0, request((err) => { early = err; }));
    assert.strictEqual(early && early.code, 'EINVAL');
    assert.strictEqual((await readAsync(h2, 100)).length, 10);
    h2.close();
  }

  // After the close, and while a request runs.
  {
    const h = binding.opendirSync(dir);
    h.close();
    throws(() => h.read('utf8', 4), { code: 'ERR_DIR_CLOSED' });
    throws(() => h.read('utf8', 4, request(() => assert.fail())), { code: 'ERR_DIR_CLOSED' });
    throws(() => h.close(), { code: 'ERR_DIR_CLOSED' });
    throws(() => h.close(request(() => assert.fail())), { code: 'ERR_DIR_CLOSED' });

    const busy = binding.opendirSync(dir);
    const done = new Promise((resolve) => busy.read('utf8', 2, request((err, batch) => resolve(batch))));
    throws(() => busy.read('utf8', 2), { code: 'ERR_DIR_CONCURRENT_OPERATION' });
    throws(() => busy.read('utf8', 5, request(() => assert.fail())), { code: 'ERR_DIR_CONCURRENT_OPERATION' });
    throws(() => busy.close(), { code: 'ERR_DIR_CONCURRENT_OPERATION' });
    throws(() => busy.close(request(() => assert.fail())), { code: 'ERR_DIR_CONCURRENT_OPERATION' });
    assert.strictEqual((await done).length, 4);
    const closing = new Promise((resolve) => busy.close(request(resolve)));
    throws(() => busy.read('utf8', 2), { code: 'ERR_DIR_CLOSED' });
    assert.strictEqual(await closing, null);
    throws(() => busy.close(), { code: 'ERR_DIR_CLOSED' });
  }

  // Wrong receivers: nothing, as Node's methods do for an object with no directory.
  for (const receiver of [new DirHandle(), {}, Object.create(DirHandle.prototype), new (internalBinding('block_list').BlockList)()]) {
    assert.strictEqual(DirHandle.prototype.read.call(receiver, 'utf8', 4), undefined);
    assert.strictEqual(DirHandle.prototype.close.call(receiver), undefined);
  }
  for (const receiver of [undefined, null, 1, 'x']) {
    assert.strictEqual(DirHandle.prototype.read.call(receiver, 'utf8', 4), undefined);
  }

  // The handle's class is the one the binding was made with, whatever is set on the binding since.
  {
    const saved = binding.DirHandle;
    binding.DirHandle = function Fake() { throw new Error('not this'); };
    const h = binding.opendirSync(dir);
    assert(h instanceof saved);
    await new Promise((resolve) => binding.opendir(dir, 'utf8', request((err, h2) => { assert(h2 instanceof saved); h2.close(); resolve(); })));
    binding.DirHandle = saved;
    h.close();
  }

  // Re-entrant callbacks: the next request, a sync read, and a close, from inside oncomplete.
  {
    const h = binding.opendirSync(dir);
    const seen = await new Promise((resolve) => {
      h.read('utf8', 1, request((err, batch) => {
        assert.strictEqual(batch.length, 2);
        const more = h.read('utf8', 2);
        assert.strictEqual(more.length, 4);
        h.read('utf8', 3, request((err2, batch2) => {
          assert.strictEqual(batch2.length, 6);
          h.close();
          resolve(1 + 2 + 3);
        }));
      }));
    });
    assert.strictEqual(seen, 6);
    throws(() => h.close(), { code: 'ERR_DIR_CLOSED' });
  }

  // A throwing oncomplete goes to 'uncaughtException'; the binding goes on.
  {
    const caught = new Promise((resolve) => process.once('uncaughtException', resolve));
    binding.opendir(dir, 'utf8', request((err, h) => { h.close(); throw new Error('thrown from oncomplete'); }));
    assert.strictEqual((await caught).message, 'thrown from oncomplete');
    const h = binding.opendirSync(dir);
    const caught2 = new Promise((resolve) => process.once('uncaughtException', resolve));
    h.read('utf8', 100, request(() => { throw new Error('thrown from read'); }));
    assert.strictEqual((await caught2).message, 'thrown from read');
    assert.strictEqual(h.read('utf8', 100), null);
    h.close();
  }

  // oncomplete gone, or not a function, by the time the request ends: no call, and the directory is left right.
  {
    const req = request(() => assert.fail());
    binding.opendir(dir, 'utf8', req);
    delete req.oncomplete;
    const h = binding.opendirSync(dir);
    const req2 = request(() => assert.fail());
    h.read('utf8', 4, req2);
    req2.oncomplete = 42;
    await later(20);
    assert.strictEqual(readAll(h, 100).length, 6);
    const req3 = request(() => assert.fail());
    h.close(req3);
    req3.oncomplete = undefined;
    await later(20);
    throws(() => h.close(), { code: 'ERR_DIR_CLOSED' });
  }

  // Large directories, every size and encoding, sync and async.
  {
    const big = fresh(2500);
    for (const size of [1, 7, 32, 1000, 5000]) {
      assert.strictEqual(new Set(readAll(binding.opendirSync(big), size)).size, 2500);
      const h = binding.opendirSync(big);
      assert.strictEqual(new Set(await readAsync(h, size, 'hex')).size, 2500);
      h.close();
    }
    const h = binding.opendirSync(big);
    const sizes = [];
    for (let i = 0, batch; (batch = h.read('buffer', 1 + (i % 50))) !== null; i++) sizes.push(batch.length / 2);
    assert.strictEqual(sizes.reduce((a, b) => a + b, 0), 2500);
    h.close();
  }

  // Dropped open: closed on garbage collection, each with a warning, sync and async handles alike.
  {
    const warnings = [];
    const onWarning = (w) => warnings.push(w.message);
    process.on('warning', onWarning);
    (() => {
      for (let i = 0; i < 50; i++) binding.opendirSync(dir).read('utf8', 2);
    })();
    await new Promise((resolve) => {
      let left = 50;
      for (let i = 0; i < 50; i++) binding.opendir(dir, 'utf8', request(() => { if (--left === 0) resolve(); }));
    });
    for (let i = 0; i < 20 && warnings.length < 100; i++) {
      globalThis.gc();
      await later(10);
    }
    process.off('warning', onWarning);
    // And those dropped by the tests above.
    assert(warnings.length >= 100, `${warnings.length} warnings`);
    assert(warnings.every((w) => w === 'Closing directory handle on garbage collection'));
  }

  // A handle is kept while a request on it runs, though nothing else holds it.
  {
    const results = await Promise.all(Array.from({ length: 100 }, () => new Promise((resolve) => {
      binding.opendirSync(dir).read('utf8', 100, request((err, batch) => resolve(batch.length)));
      globalThis.gc();
    })));
    assert(results.every((n) => n === 20));
  }

  // Workers torn down mid-request, with handles open, spinning or not.
  const wdir = fresh(50);
  for (let i = 0; i < 24; i++) {
    const worker = new Worker(__filename, { workerData: { dir: wdir, spin: i % 3 === 0 } });
    await later(i % 4 * 5);
    await worker.terminate();
  }

  // Memory over many rounds of open, read and close, and of handles dropped open.
  let before;
  const quiet = () => {};
  process.on('warning', quiet);
  for (let round = 0; round < 40; round++) {
    if (round === 10) { globalThis.gc(); before = rss(); }
    await Promise.all(Array.from({ length: 100 }, (_, i) => new Promise((resolve) => {
      binding.opendir(dir, i % 2 ? 'buffer' : 'utf8', request((err, h) => {
        h.read('latin1', 1 + (i % 5), request(() => {
          if (i % 3) h.close(request(resolve)); else resolve();
        }));
      }));
    })));
    for (let i = 0; i < 100; i++) {
      const h = binding.opendirSync(dir);
      readAll(h, 1 + (i % 7));
      if (i % 4) h.close();
    }
    globalThis.gc();
    await later(5);
  }
  await later(20);
  globalThis.gc();
  process.off('warning', quiet);
  assert(rss() - before < 40e6, `rounds kept ${rss() - before} bytes`);

  for (const root of roots) fs.rmSync(root, { recursive: true });
  // Left open at the end: the env's teardown closes it, with no warning after the exit.
  binding.opendirSync(os.tmpdir());
  console.log('fs_dir misuse: ok');
}

main();
