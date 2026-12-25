'use strict';
// Prints what internalBinding('fs_dir') does: its shape, the entries it reads in each encoding, its errors, the async
// resources async_hooks sees for each request, and the warning when a handle is closed on garbage collection.
// Compared with Node's output. Run with --expose-internals (and --expose-gc for the last part).
const { internalBinding } = require('internal/test/binding');
const asyncHooks = require('async_hooks');
const fs = require('fs');
const os = require('os');
const path = require('path');

let root = '\0';
const out = (...parts) => console.log(parts.map(String).join(' ').split(root).join('<root>'));
const flags = (d) => `${d.writable ? 'w' : '-'}${d.enumerable ? 'e' : '-'}${d.configurable ? 'c' : '-'}`;
const show = (e) => e == null ? String(e) :
  [e.constructor.name, e.message, e.errno, e.code, e.syscall, e.path, Object.keys(e).join(',')].join(' | ');
const describe = (v) => typeof v === 'function' ? `function ${v.name} ${v.length}` : typeof v;

const binding = internalBinding('fs_dir');
const { FSReqCallback } = internalBinding('fs');
out('same object', internalBinding('fs_dir') === binding);
for (const key of Reflect.ownKeys(binding)) {
  const d = Object.getOwnPropertyDescriptor(binding, key);
  out('binding', String(key), describe(d.value), flags(d));
}
const { DirHandle } = binding;
// Under it Node has AsyncWrap's prototype, which this binding does not give (see the README).
for (const key of Reflect.ownKeys(DirHandle.prototype)) {
  const d = Object.getOwnPropertyDescriptor(DirHandle.prototype, key);
  out('prototype', String(key), describe(d.value), flags(d));
}
out('DirHandle', describe(DirHandle));

// A directory with a file, a directory, a link and names in other scripts.
root = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-dir-dump-'));
const names = ['plain.txt', 'été', '日本', 'ab\u{1F600}'];
for (const name of names) fs.writeFileSync(path.join(root, name), name);
fs.mkdirSync(path.join(root, 'sub'));
fs.symlinkSync('plain.txt', path.join(root, 'link'));
fs.writeFileSync(Buffer.concat([Buffer.from(`${root}/`), Buffer.from([0x66, 0xe9, 0x6f])]), 'latin1 name');

const pairs = (array) => {
  const list = [];
  for (let i = 0; i < array.length; i += 2) {
    const name = Buffer.isBuffer(array[i]) ? `<Buffer ${array[i].toString('hex')}>` : JSON.stringify(array[i]);
    list.push(`${name}:${array[i + 1]}`);
  }
  return list;
};

// Sync: every entry, in batches of bufferSize, in each encoding.
for (const encoding of ['utf8', 'buffer', 'latin1', 'hex', 'base64', 'ucs2', 'UTF-8', 'nonsense', undefined]) {
  const handle = binding.opendirSync(root);
  const all = [];
  const sizes = [];
  for (;;) {
    const batch = handle.read(encoding, 3);
    if (batch === null) break;
    sizes.push(batch.length);
    all.push(...pairs(batch));
  }
  out('read', String(encoding), sizes.join(','), all.sort().join(' '));
  out('closed', handle.close());
}
{
  const handle = binding.opendirSync(Buffer.from(root));
  out('buffer path', handle.read('utf8', 100).length, handle.read('utf8', 100));
  handle.close();
  const viaSync = binding.opendir(root, 'utf8');
  out('opendir without req', Object.getPrototypeOf(viaSync) === DirHandle.prototype, viaSync.read('utf8', 100).length);
  viaSync.close();
  out('bufferSize changes', (() => {
    const h = binding.opendirSync(root);
    const seen = [h.read('utf8', 1).length, h.read('utf8', 2).length, h.read('utf8', 1).length, h.read('utf8', 50).length];
    h.close();
    return seen.join(',');
  })());
}
out('handle', Object.getPrototypeOf(binding.opendirSync(root)) === DirHandle.prototype);

// Errors, sync.
const sync = (label, fn) => { try { out(label, 'returned', describe(fn())); } catch (e) { out(label, show(e)); } };
sync('opendirSync missing', () => binding.opendirSync(path.join(root, 'missing')));
sync('opendirSync file', () => binding.opendirSync(path.join(root, 'plain.txt')));
sync('opendir sync missing', () => binding.opendir(path.join(root, 'missing'), 'utf8'));
sync('fs.opendirSync missing', () => fs.opendirSync(path.join(root, 'missing')));
sync('fs.opendirSync file', () => fs.opendirSync(path.join(root, 'plain.txt')));
{
  const dir = fs.opendirSync(root);
  dir.closeSync();
  sync('readSync closed', () => dir.readSync());
  sync('closeSync closed', () => dir.closeSync());
}
sync('new DirHandle', () => new DirHandle());

// The fs API itself.
{
  const dir = fs.opendirSync(root, { bufferSize: 2 });
  const seen = [];
  let entry;
  while ((entry = dir.readSync()) !== null) {
    seen.push(`${entry.name}:${entry.isFile()}${entry.isDirectory()}${entry.isSymbolicLink()}:${entry.parentPath === root}`);
  }
  dir.closeSync();
  out('fs.Dir', dir.path === root, seen.sort().join(' '));
  const recursive = fs.readdirSync(root, { recursive: true }).sort();
  out('readdir recursive', recursive.length);
}

// Async, with the async resources async_hooks sees.
const events = [];
const types = new Map();
const ids = new Map();
const label = (id) => `${types.get(id)}#${ids.get(id)}`;
const hook = asyncHooks.createHook({
  init(id, type, trigger) {
    if (type !== 'FSREQCALLBACK' && type !== 'DIRHANDLE') return;
    types.set(id, type);
    ids.set(id, ids.size + 1);
    // The FSReqCallback's trigger is Edge.js's fs binding's to give; a DirHandle's is this binding's.
    const from = types.has(trigger) ? label(trigger) : trigger === asyncHooks.executionAsyncId() ? 'current' : 'other';
    events.push(`init ${label(id)}${type === 'DIRHANDLE' ? ` trigger ${from}` : ''}`);
  },
  before(id) { if (types.has(id)) events.push(`before ${label(id)}`); },
  after(id) { if (types.has(id)) events.push(`after ${label(id)}`); },
  destroy(id) { if (types.has(id)) events.push(`destroy ${label(id)}`); },
});

const current = () => {
  const id = asyncHooks.executionAsyncId();
  return types.has(id) ? label(id) : 'other';
};

function step(name, run) {
  return new Promise((resolve) => {
    const req = new FSReqCallback();
    req.oncomplete = function(...args) {
      events.push(`${name} oncomplete this=${this === req} in ${current()} args ${args.length} ` +
        args.map((a) => a === null ? 'null' : Array.isArray(a) ? `array ${a.length}` : a instanceof DirHandle ? 'DirHandle' :
          a instanceof Error ? show(a) : typeof a).join(' / '));
      resolve(args);
    };
    const returned = run(req);
    events.push(`${name} returned ${describe(returned)}`);
  });
}

async function asynchronous() {
  hook.enable();
  const [, handle] = await step('opendir', (req) => binding.opendir(root, 'utf8', req));
  out('active', process.getActiveResourcesInfo().filter((r) => r === 'FSReqCallback').length);
  const [, batch] = await step('read', (req) => handle.read('utf8', 100, req));
  events.push(`entries ${pairs(batch).sort().join(' ')}`);
  await step('read at end', (req) => handle.read('utf8', 100, req));
  await step('close', (req) => handle.close(req));
  await step('opendir missing', (req) => binding.opendir(path.join(root, 'missing'), 'utf8', req));
  await step('opendir file', (req) => binding.opendir(path.join(root, 'plain.txt'), 'buffer', req));
  const [, other] = await step('opendir buffer', (req) => binding.opendir(Buffer.from(root), 'buffer', req));
  const [, names] = await step('read buffer', (req) => other.read('buffer', 2, req));
  events.push(`buffer entries ${names.filter((n, i) => i % 2 === 0).every(Buffer.isBuffer)}`);
  await step('close buffer', (req) => other.close(req));
  const sync = binding.opendirSync(root);
  sync.close();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  hook.disable();
  for (const event of events) out(event);

  // The fs API: callbacks and promises.
  await new Promise((resolve) => fs.opendir(path.join(root, 'missing'), (e) => { out('fs.opendir missing', show(e)); resolve(); }));
  await fs.promises.opendir(path.join(root, 'plain.txt')).catch((e) => out('promises.opendir file', show(e)));
  const dir = await fs.promises.opendir(root, { bufferSize: 1 });
  const seen = [];
  for await (const entry of dir) seen.push(entry.name);
  out('for await', seen.length, seen.sort().join(','));
  await dir.close().catch((e) => out('close after iteration', show(e)));
  const dir2 = await fs.promises.opendir(root);
  out('first read', (await dir2.read()) !== null);
  await dir2.close();
  await new Promise((resolve) => fs.cp(root, `${root}-copy`, { recursive: true, verbatimSymlinks: true }, (e) => {
    out('fs.cp', e, fs.readdirSync(`${root}-copy`).sort().join(','));
    resolve();
  }));

  // A handle that is dropped open: closed on garbage collection, with a warning.
  if (typeof globalThis.gc === 'function') {
    const warnings = [];
    process.on('warning', (w) => warnings.push(`${w.name}: ${w.message}`));
    (() => { binding.opendirSync(root); fs.opendirSync(root); })();
    for (let i = 0; i < 10 && warnings.length < 2; i++) {
      globalThis.gc();
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    out('gc warnings', warnings.length, [...new Set(warnings)].join(' / '));
  }
  fs.rmSync(root, { recursive: true });
  fs.rmSync(`${root}-copy`, { recursive: true });
}
asynchronous();
