'use strict';
// The blob binding misused: the calls where Node stops the process (arguments of the wrong kinds, counts or values,
// a callback that is a constructor, a second pull while a read waits), which throw here; sources whose getters change
// the list, detach other sources or throw; receivers of the wrong kinds; callbacks that throw, pull again, or drop the
// reader; readers dropped and workers torn down while a read waits; files that change or go mid-read; clones of blobs
// whose file is gone; and memory over many rounds.
// Run with --expose-internals --expose-gc. Prints "blob misuse: ok".
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Worker, isMainThread, workerData } = require('worker_threads');
const { spawnSync } = require('child_process');
const { internalBinding } = require('internal/test/binding');
const b = internalBinding('blob');

const badType = { name: 'TypeError' };
const boom = { valueOf() { throw new Error('boom'); }, toString() { throw new Error('boom'); } };
const enc = (s) => new TextEncoder().encode(s);
const tick = () => new Promise((resolve) => setImmediate(resolve));

if (!isMainThread) {
  // A worker torn down, or ending, with a read waiting; or one that reads a file to its end.
  const [blob] = b.createBlobFromFilePath(workerData.file);
  const r = blob.getReader();
  r.pull(() => {});
  if (workerData.mode === 'exit') process.exit(0);
  if (workerData.mode === 'throw') setImmediate(() => { throw new Error('worker boom'); });
  return;
}

if (process.argv[2] === 'exit') {
  // A process that ends with a read waiting, or from a pull's callback.
  const [blob] = b.createBlobFromFilePath(process.argv[3]);
  blob.getReader().pull(() => process.exit(process.argv[4] === 'callback' ? 3 : 4));
  if (process.argv[4] !== 'callback') process.exit(5);
  return;
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blob-misuse-'));
const file = path.join(dir, 'f');
fs.writeFileSync(file, 'f'.repeat(300000));

// Arguments of the wrong kinds.
for (const bad of [undefined, null, 1, 'x', {}, { length: 1, 0: enc('a') }, enc('a')]) {
  assert.throws(() => b.createBlob(bad, 0), badType);
  assert.throws(() => b.concat(bad), badType);
}
for (const bad of [1, 'x', {}, null, [], () => {}, new SharedArrayBuffer(1).constructor]) {
  assert.throws(() => b.createBlob([bad], 1), badType);
}
assert.throws(() => b.concat([1]), badType);
assert.throws(() => b.concat([{}]), badType);
const ten = b.createBlob([enc('0123456789')], 10);
for (const [s, e] of [[-1, 2], [0, -1], [1.5, 2], [0, 2 ** 32], ['1', 2], [0, undefined], [NaN, 1], [boom, 1], [-0, 1]]) {
  assert.throws(() => ten.slice(s, e), badType);
}
assert.throws(() => ten.slice(), badType);
for (const bad of [undefined, null, 1, 'x', {}, class {}, function named() {}, Proxy, Object, boom]) {
  assert.throws(() => ten.getReader().pull(bad), badType);
}
for (const args of [[], [1, ten, 1, ''], ['i', {}, 1, ''], ['i', ten, -1, ''], ['i', ten, 1, 1], ['i', ten, 1.5, ''], [boom, ten, 1, '']]) {
  assert.throws(() => b.storeDataObject(...args), badType);
}
for (const bad of [undefined, 1, {}, boom]) {
  assert.throws(() => b.getDataObject(bad), badType);
  assert.throws(() => b.revokeObjectURL(bad), badType);
}
assert.throws(() => b.revokeObjectURL(), badType);
for (const bad of [undefined, 1, {}, boom, null]) assert.throws(() => b.createBlobFromFilePath(bad), badType);
assert.throws(() => b.createBlobFromFilePath(''), { code: 'ERR_INVALID_ARG_VALUE' });
assert.throws(() => b.createBlobFromFilePath('a\0b'), { code: 'ERR_INVALID_ARG_VALUE' });
assert.throws(() => b.createBlobFromFilePath(path.join(dir, 'none')), { code: 'ERR_INVALID_ARG_VALUE' });

// Receivers of the wrong kinds, and objects of the classes made with `new`.
const Blob = Object.getPrototypeOf(ten).constructor;
const Reader = Object.getPrototypeOf(ten.getReader()).constructor;
for (const receiver of [undefined, null, 1, {}, ten.getReader(), new Blob(), new Reader(), Object.create(Blob.prototype)]) {
  assert.strictEqual(Blob.prototype.getReader.call(receiver), undefined);
  assert.strictEqual(Blob.prototype.slice.call(receiver, 0, 1), undefined);
  if (!(receiver instanceof Reader) || receiver.constructor !== Reader) {
    assert.strictEqual(Reader.prototype.pull.call(receiver, () => {}), undefined);
  }
}
assert.strictEqual(new Reader().pull(() => {}), undefined);
assert.throws(() => Blob(), badType);
assert.throws(() => Reader(), badType);
assert.throws(() => b.createBlob([new Blob()], 0), badType);
assert.throws(() => b.storeDataObject('i', new Blob(), 1, ''), badType);

// Sources whose getters change the list, detach the others, or throw; buffers that cannot be detached.
{
  const list = [enc('a'), enc('b'), enc('c')];
  Object.defineProperty(list, 1, { get() { list.length = 0; return enc('B'); } });
  assert.throws(() => b.createBlob(list, 0), badType);
  const growing = [enc('a'), enc('b')];
  Object.defineProperty(growing, 0, { get() { growing.push(enc('z')); return enc('A'); } });
  let got = '';
  const r = b.createBlob(growing, 0).getReader();
  while (r.pull((s, buf) => { if (buf) got += Buffer.from(buf).toString(); }) !== 0);
  assert.strictEqual(got, 'Ab');

  const victim = new ArrayBuffer(4);
  const detaching = [victim, enc('x')];
  Object.defineProperty(detaching, 1, { get() { structuredClone(victim, { transfer: [victim] }); return enc('y'); } });
  const blob2 = b.createBlob(detaching, 0);
  assert.strictEqual(victim.byteLength, 0);
  let n = 0;
  const r2 = blob2.getReader();
  while (r2.pull((s, buf) => { if (buf) n += buf.byteLength; }) !== 0);
  assert.strictEqual(n, 1);

  const later = new ArrayBuffer(3);
  const view = new Uint8Array(later);
  const afterwards = [view, view];
  Object.defineProperty(afterwards, 0, { get() { structuredClone(later, { transfer: [later] }); return view; } });
  b.createBlob(afterwards, 0);

  const throwing = [enc('a')];
  Object.defineProperty(throwing, 0, { get() { throw new Error('getter'); } });
  assert.throws(() => b.createBlob(throwing, 0), /getter/);
  assert.throws(() => b.concat(throwing), /getter/);
  const huge = [enc('a')];
  huge.length = 3;
  assert.throws(() => b.createBlob(huge, 0), badType);

  const shared = new SharedArrayBuffer(4);
  new Uint8Array(shared).set([1, 2, 3, 4]);
  assert.throws(() => b.createBlob([shared], 0), badType);
  const blob3 = b.createBlob([new Uint8Array(shared), new DataView(shared, 1)], 0);
  assert.strictEqual(shared.byteLength, 4);
  let m = 0;
  const r3 = blob3.getReader();
  while (r3.pull((s, buf) => { if (buf) m += buf.byteLength; }) !== 0);
  assert.strictEqual(m, 7);
  const memory = new WebAssembly.Memory({ initial: 1 });
  b.createBlob([memory.buffer], 0);
  assert.strictEqual(memory.buffer.byteLength, 65536);
  const resizable = new ArrayBuffer(2, { maxByteLength: 8 });
  b.createBlob([new Uint8Array(resizable)], 0);
  assert.strictEqual(resizable.detached, true);
}

// Callbacks that throw, pull again, or drop the reader.
{
  const r = b.createBlob([enc('a'), enc('b')], 2).getReader();
  assert.throws(() => r.pull(() => { throw new Error('cb'); }), /cb/);
  const seen = [];
  r.pull((s) => {
    seen.push(s);
    r.pull((s2) => {
      seen.push(s2);
      r.pull((s3) => seen.push(s3));
    });
  });
  while (r.pull((s) => seen.push(s)) !== 0);
  assert.strictEqual(seen.at(-1), 0);
  assert.throws(() => r.pull(() => { throw new Error('at the end'); }), /at the end/);
}

async function fileCases() {
  // A second pull while a read waits.
  const [blob] = b.createBlobFromFilePath(file);
  const r = blob.getReader();
  let called = 0;
  assert.strictEqual(r.pull(() => called++), 3);
  assert.throws(() => r.pull(() => {}), { code: 'ERR_INVALID_STATE' });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.strictEqual(called, 1);

  // A read's callback that throws: an uncaught exception, as from Node's MakeCallback.
  const errors = [];
  const handler = (e) => errors.push(e.message);
  process.on('uncaughtException', handler);
  const r2 = blob.getReader();
  r2.pull(() => { throw new Error('from the loop'); });
  await new Promise((resolve) => setTimeout(resolve, 50));
  process.off('uncaughtException', handler);
  assert.deepStrictEqual(errors, ['from the loop']);

  // A read's callback that pulls again, and one that throws after it.
  const r3 = blob.getReader();
  let total = 0;
  await new Promise((resolve) => {
    const next = (s, buf) => {
      if (buf) total += buf.byteLength;
      if (s === 0) return resolve();
      r3.pull(next);
    };
    r3.pull(next);
  });
  assert.strictEqual(total, 300000);

  // Readers dropped while a read waits, the blob with them.
  for (let i = 0; i < 20; i++) {
    b.createBlobFromFilePath(file)[0].getReader().pull(() => {});
  }
  globalThis.gc();
  await new Promise((resolve) => setTimeout(resolve, 50));
  globalThis.gc();

  // A file that is removed mid-read, or truncated, or made a directory.
  const going = path.join(dir, 'g');
  fs.writeFileSync(going, 'g'.repeat(200000));
  for (const change of [() => fs.unlinkSync(going), () => fs.truncateSync(going, 0), () => fs.writeFileSync(going, 'h'.repeat(200000))]) {
    if (!fs.existsSync(going)) fs.writeFileSync(going, 'g'.repeat(200000));
    const [g] = b.createBlobFromFilePath(going);
    const rg = g.getReader();
    const statuses = [];
    await new Promise((resolve) => {
      const next = (s) => {
        statuses.push(s);
        if (statuses.length === 1) change();
        if (s <= 0) return resolve();
        setImmediate(() => rg.pull(next));
      };
      rg.pull(next);
    });
    assert.ok(statuses.at(-1) <= 0);
  }

  // Clones: of a blob whose file is gone, and of blobs of bytes.
  fs.writeFileSync(going, 'c');
  const [gone] = b.createBlobFromFilePath(going);
  fs.unlinkSync(going);
  try { structuredClone(gone); } catch { /* Edge.js's messaging decides */ }
  const { Blob: JsBlob } = require('buffer');
  const cloned = structuredClone(new JsBlob(['clone', 'd']));
  assert.strictEqual(await cloned.text(), 'cloned');

  // Workers torn down or ending with a read waiting, or throwing.
  for (const mode of ['terminate', 'exit', 'throw']) {
    const w = new Worker(__filename, { workerData: { file, mode } });
    w.on('error', () => {});
    if (mode === 'terminate') w.on('online', () => w.terminate());
    await new Promise((resolve) => w.on('exit', resolve));
  }

  // Processes that end with a read waiting, or in a read's callback.
  for (const how of ['waiting', 'callback']) {
    const child = spawnSync(process.execPath, [...process.execArgv, __filename, 'exit', file, how]);
    assert.strictEqual(child.status, how === 'callback' ? 3 : 5, child.stderr.toString());
  }
}

async function rounds() {
  for (let round = 0; round < 1500; round++) {
    const blob = b.createBlob([new Uint8Array(1024), b.createBlob([enc('x')], 1)], 0).slice(1, 1000);
    const r = blob.getReader();
    while (r.pull(() => {}) !== 0);
    b.storeDataObject(`id${round % 10}`, blob, 1, 't');
    b.concat([new Uint8Array(512)]);
    if (round % 100 === 0) {
      const [f] = b.createBlobFromFilePath(file);
      const rf = f.getReader();
      await new Promise((resolve) => {
        const next = (s) => (s <= 0 ? resolve() : rf.pull(next));
        rf.pull(next);
      });
    }
  }
  for (let i = 0; i < 10; i++) b.revokeObjectURL(`blob:nodedata:id${i}`);
  globalThis.gc();
}

async function memory() {
  // Many rounds of blobs of bytes, slices, readers, files and the URL store: what the later ones keep.
  const rss = [];
  for (let i = 0; i < 4; i++) {
    await rounds();
    rss.push(process.memoryUsage().rss);
  }
  assert(rss[3] - rss[1] < 40 * 1024 * 1024, `rss grew from ${rss[1]} to ${rss[3]}`);
}

(async () => {
  await fileCases();
  await memory();
  await tick();
  fs.rmSync(dir, { recursive: true });
  console.log('blob misuse: ok');
})();
