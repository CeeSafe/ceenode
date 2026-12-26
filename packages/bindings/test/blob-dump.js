'use strict';
// The blob binding's output, to compare with Node's: its exports and classes, blobs of bytes, views, blobs and files,
// their slices, each reader's pulls with what they give and return, async_hooks' view of a reader, concat, the blob
// URL store, detached sources, file blobs read whole, in parts, sliced and after the file changed, and Blob, File,
// fs.openAsBlob() and URL.createObjectURL() over it.
// Run with --expose-internals.
const fs = require('fs');
const os = require('os');
const path = require('path');
const asyncHooks = require('async_hooks');
const { internalBinding } = require('internal/test/binding');
const b = internalBinding('blob');

const out = [];
const log = (...a) => out.push(a.join(' '));
const show = (v) => {
  if (v instanceof ArrayBuffer) return `AB(${v.byteLength})[${Buffer.from(v).toString('latin1')}]`;
  if (Array.isArray(v)) return `[${v.map(show).join(',')}]`;
  if (v === null || v === undefined) return String(v);
  if (typeof v === 'object' || typeof v === 'function') return `${Object.getPrototypeOf(v)?.constructor?.name}`;
  return `${typeof v}:${String(v)}`;
};
const attempt = (label, f) => {
  try { log(label, '=', show(f())); } catch (e) { log(label, 'threw', e.name, e.code ?? ''); }
};
const enc = (s) => new TextEncoder().encode(s);

function drain(label, blob, limit = 40) {
  const r = blob.getReader();
  const steps = [];
  for (let i = 0; i < limit; i++) {
    let args;
    const ret = r.pull((...a) => { args = a; });
    steps.push(`${ret}:${args === undefined ? 'wait' : args.map(show).join('/')}`);
    if (ret === 0 || args === undefined) break;
  }
  log(label, steps.join(' '));
}

log('exports', Object.keys(b).sort().join(','));
for (const k of Object.keys(b).sort()) log(' ', k, typeof b[k], b[k].length, b[k].name);
const blob = b.createBlob([enc('hello')], 5);
log('blob', Object.getPrototypeOf(blob).constructor.name, Object.getOwnPropertyNames(Object.getPrototypeOf(blob)).join(','));
const reader = blob.getReader();
log('reader', Object.getPrototypeOf(reader).constructor.name, Object.getOwnPropertyNames(Object.getPrototypeOf(reader)).join(','));
log('own', Object.keys(blob).length, Object.keys(reader).length);

// Sources of each kind, nested and sliced.
const ab = new ArrayBuffer(6); new Uint8Array(ab).set(enc('abcdef'));
const dv = new DataView(new ArrayBuffer(4)); dv.setUint32(0, 0x77787980);
const nested = b.createBlob([enc('xy')], 2);
const kinds = b.createBlob([ab, dv, new Uint16Array([0x4142]), nested, enc(''), new ArrayBuffer(0), nested], 0);
drain('kinds', kinds);
log('detached', ab.byteLength, dv.buffer.byteLength, ab.detached, dv.buffer.detached);
drain('empty', b.createBlob([], 0));
drain('only empties', b.createBlob([enc(''), new ArrayBuffer(0)], 0));
const ten = b.createBlob([enc('hello'), enc('world')], 10);
for (const [s, e] of [[0, 10], [3, 7], [5, 5], [5, 6], [4, 5], [0, 0], [9, 100], [100, 200], [7, 3], [0, 4294967295]]) {
  drain(`slice ${s},${e}`, ten.slice(s, e));
}
drain('slice of slice', ten.slice(2, 9).slice(1, 5));
drain('nested slices', b.createBlob([ten.slice(8, 10), nested, ten.slice(0, 2)], 6).slice(1, 5));
const deep = b.createBlob([b.createBlob([b.createBlob([enc('d')], 1), enc('e')], 2), b.createBlob([], 0)], 2);
drain('deep', deep);

// After the end, and a reader per blob.
const twice = b.createBlob([enc('ab')], 2);
const r2 = twice.getReader();
for (let i = 0; i < 4; i++) {
  let args;
  const ret = r2.pull((...a) => { args = a; });
  log('again', i, ret, args.map(show).join('/'), args.length);
}
drain('fresh reader', twice);

// A callback's this, its return, and what it throws.
const r3 = b.createBlob([enc('q')], 1).getReader();
r3.pull({ m(...a) { log('this', this === r3, a.length); return 'ignored'; } }.m);
attempt('pull throws', () => r3.pull(() => { throw new Error('inner'); }));
attempt('pull after throw', () => r3.pull((s) => log('  status', s)));

// Arguments of the right kinds that Node takes.
attempt('slice floats', () => { drain('  slice 1,3 of ten', ten.slice(1, 3)); return ten.slice(1.0, 3.0) ? 'ok' : ''; });
attempt('concat', () => b.concat([enc('ab'), new ArrayBuffer(2), new DataView(new ArrayBuffer(1)), new Uint32Array([0x64636261])]));
attempt('concat empty', () => b.concat([]));

// The URL store.
attempt('get missing', () => b.getDataObject('nope'));
b.storeDataObject('id-1', ten, 10, 'text/plain');
attempt('get', () => b.getDataObject('id-1'));
log('same blob', b.getDataObject('id-1')[0] === ten);
b.storeDataObject('id-1', nested, 2, '');
attempt('replaced', () => b.getDataObject('id-1'));
b.storeDataObject('id-2', nested, 7, 'ä/ü');
attempt('type', () => b.getDataObject('id-2'));
for (const url of ['blob:nodedata:id-1', 'blob:x:id-2:extra', 'blob:id-2', 'not a url', 'blob:nodedata:id-2', 'blob:nodedata:']) {
  attempt(`revoke ${url}`, () => b.revokeObjectURL(url));
  log('  left', show(b.getDataObject('id-1')), show(b.getDataObject('id-2')));
}

// async_hooks: the reader's resource.
const seen = [];
const hook = asyncHooks.createHook({
  init(id, type, trigger, resource) { if (type === 'BLOBREADER') seen.push(`init ${type} ${resource === hookReader}`); },
  before() { seen.push('before'); },
  after() { seen.push('after'); },
});
hook.enable();
const hookBlob = b.createBlob([enc('h')], 1);
var hookReader = hookBlob.getReader();
hookReader.pull(() => seen.push(`callback ${asyncHooks.executionAsyncResource() === hookReader}`));
hook.disable();
log('hooks', seen.join(', '));

// Files.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blob-dump-'));
const file = path.join(dir, 'f.txt');
const big = 'a'.repeat(70000) + 'b'.repeat(70000);
fs.writeFileSync(file, big);
attempt('missing file', () => b.createBlobFromFilePath(path.join(dir, 'none')));
attempt('directory', () => { const [x, n] = b.createBlobFromFilePath(dir); return typeof n; });
const [fileBlob, fileSize] = b.createBlobFromFilePath(file);
log('file', show(fileBlob), fileSize);
const [bufBlob, bufSize] = b.createBlobFromFilePath(Buffer.from(file));
log('buffer path', show(bufBlob), bufSize);

function readAsync(blob) {
  return new Promise((resolve) => {
    const r = blob.getReader();
    const steps = [];
    let bytes = '';
    const next = () => {
      let sync = true;
      const ret = r.pull((status, buffer) => {
        steps.push(`${status}${sync ? 's' : 'a'}:${buffer === undefined ? 'u' : buffer.byteLength}`);
        if (buffer) bytes += Buffer.from(buffer).toString('latin1');
        if (status <= 0) return resolve({ steps, bytes });
        setImmediate(next);
      });
      sync = false;
      steps.push(`r${ret}`);
    };
    next();
  });
}

const parts = [
  ['whole file', () => fileBlob],
  ['file slice', () => fileBlob.slice(69990, 70020)],
  ['file slice across reads', () => fileBlob.slice(60000, 140000)],
  ['file slice at end', () => fileBlob.slice(140000, 140010)],
  ['file in a blob', () => b.createBlob([enc('<'), fileBlob.slice(5, 9), enc('>'), fileBlob.slice(139998, 140000)], 0)],
  ['empty file', () => { fs.writeFileSync(path.join(dir, 'e'), ''); return b.createBlobFromFilePath(path.join(dir, 'e'))[0]; }],
];

(async () => {
  for (const [label, make] of parts) {
    const { steps, bytes } = await readAsync(make());
    log(label, steps.join(' '), bytes.length, bytes.slice(0, 12), bytes.slice(-12));
  }
  // Changed files.
  const changing = path.join(dir, 'c.txt');
  fs.writeFileSync(changing, 'x'.repeat(100));
  const [before] = b.createBlobFromFilePath(changing);
  fs.writeFileSync(changing, 'x'.repeat(101));
  log('changed before read', (await readAsync(before)).steps.join(' '));
  log('changed, again', (await readAsync(before)).steps.join(' '));
  fs.writeFileSync(changing, 'y'.repeat(200000));
  const [during] = b.createBlobFromFilePath(changing);
  const r = during.getReader();
  await new Promise((resolve) => {
    const steps = [];
    const next = () => r.pull((status, buffer) => {
      steps.push(`${status}:${buffer === undefined ? 'u' : buffer.byteLength}`);
      if (steps.length === 1) fs.writeFileSync(changing, 'z'.repeat(5));
      if (status <= 0) { log('changed during read', steps.join(' ')); return resolve(); }
      setImmediate(next);
    });
    next();
  });
  fs.unlinkSync(changing);
  log('removed', (await readAsync(during)).steps.join(' '));

  // What Node's JavaScript makes of it.
  const { Blob, File } = require('buffer');
  const js = new Blob(['ab', enc('cd'), new Blob(['ef'])], { type: 'Text/Plain' });
  log('Blob', js.size, js.type, await js.text(), (await js.slice(1, -1).text()));
  log('Blob bytes', Buffer.from(await js.arrayBuffer()).toString());
  const chunks = [];
  for await (const c of new Blob(Array(5).fill('hi')).stream()) chunks.push(c.byteLength);
  log('stream', chunks.join(','));
  const f = new File(['file'], 'name.txt', { lastModified: 5 });
  log('File', f.name, f.size, f.lastModified, await f.text());
  const opened = await fs.openAsBlob(file, { type: 'x/y' });
  log('openAsBlob', opened.size, opened.type, (await opened.text()).length, await opened.slice(69998, 70002).text());
  const url = URL.createObjectURL(js);
  const { resolveObjectURL } = require('buffer');
  log('url', /^blob:nodedata:[0-9a-f-]{36}$/.test(url), await resolveObjectURL(url).text());
  URL.revokeObjectURL(url);
  log('revoked', resolveObjectURL(url));
  log('clone', await structuredClone(js).text());

  fs.rmSync(dir, { recursive: true });
  console.log(out.join('\n'));
})();
