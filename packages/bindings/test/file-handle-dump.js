// What internalBinding('fs').FileHandle, the class under fs.promises' FileHandle, is and does, printed line by line, to
// compare with Node's own output: the class and its prototypes, the stream base's methods on a file, the reading with an
// offset and a length, close(), releaseFD() and shutdown(), the async resources of all of it as async_hooks sees them, and
// the active requests. What ends Node's process is in file-handle-misuse.js.
// Run with --expose-internals.
'use strict';
const async_hooks = require('async_hooks');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { internalBinding } = require('internal/test/binding');
const { FileHandle, openFileHandle, kUsePromises, FSReqCallback } = internalBinding('fs');
const { WriteWrap, ShutdownWrap, streamBaseState } = internalBinding('stream_wrap');

const file = path.join(os.tmpdir(), `file-handle-dump-${process.pid}`);
fs.writeFileSync(file, Buffer.from(Array.from({ length: 200000 }, (_, i) => 97 + (i % 26))));
process.on('exit', () => { try { fs.unlinkSync(file); } catch {} });

const show = (v) => {
  if (typeof v === 'function') return `function ${v.name}/${v.length}`;
  if (v instanceof Error) return `${v.name} ${v.code} ${v.errno} ${v.syscall} ${v.message}`;
  if (v instanceof ArrayBuffer) return `ArrayBuffer(${v.byteLength}) ${Buffer.from(v).subarray(0, 8)}`;
  if (v instanceof Promise) return 'Promise';
  if (typeof v === 'symbol') return String(v);
  if (typeof v === 'object' && v !== null && !Array.isArray(v)) return v.constructor?.name ?? 'object';
  return Array.isArray(v) ? `[${v.map(show).join(', ')}]` : JSON.stringify(v) ?? 'undefined';
};
const out = (...args) => { fs.writeSync(1, `${args.map((a) => (typeof a === 'string' ? a : show(a))).join(' ')}\n`); };
const attempt = (f) => { try { return show(f()); } catch (e) { return `throws ${e.name}: ${e.message}`; } };
const tick = () => new Promise((resolve) => setImmediate(resolve));

// The async resources, by the order they began in.
const names = new Map();
const events = [];
const held = [];
const watched = /^(FILEHANDLE|FILEHANDLECLOSEREQ|FSREQCALLBACK|FSREQPROMISE|WRITEWRAP|SHUTDOWNWRAP)$/;
const nameOf = (id) => (names.has(id) ? `#${names.get(id)}` : 'other');
const hook = async_hooks.createHook({
  init(id, type, trigger, resource) {
    if (!watched.test(type)) return;
    held.push(resource);
    names.set(id, names.size);
    events.push(`init ${type} ${nameOf(id)} by ${trigger === async_hooks.executionAsyncId() ? 'here' : nameOf(trigger)} ${resource.constructor?.name}${resource.handle ? ` of ${resource.handle.constructor?.name}` : ''}`);
  },
  before(id) { if (names.has(id)) events.push(`before ${nameOf(id)}`); },
  after(id) { if (names.has(id)) events.push(`after ${nameOf(id)}`); },
  destroy(id) { if (names.has(id)) events.push(`destroy ${nameOf(id)}`); },
});
// When destroy comes is the event loop's matter: they are told of last.
const told = () => {
  const all = events.splice(0);
  return `[${[...all.filter((e) => !/^d/.test(e)), ...all.filter((e) => /^d/.test(e))].join(', ')}]`;
};
const active = () => process._getActiveRequests().map((r) => r.constructor.name).join() || 'none';
const resources = () => process.getActiveResourcesInfo().filter((n) => !/Immediate|Timeout/.test(n)).join() || 'none';
const make = (...args) => {
  const h = new FileHandle(fs.openSync(file, 'r'), ...args);
  held.push(h);
  return h;
};
const reader = (h, reads, each) => {
  h.onread = function(buffer) {
    reads.push(`${streamBaseState[0]} ${streamBaseState[1]} ${show(buffer)} ${this === h} ${async_hooks.executionAsyncId() === h.getAsyncId()}`);
    const count = streamBaseState[0];
    each?.(count);
    if (count < 0) h.readStop();  // Node reads on at the end, and says so each time.
  };
};
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setTimeout(resolve, 2)); };

(async () => {
  // What onread throws: the process's from the event loop, and the caller's when a call of its own is told at once.
  {
    const h = make(0, 200000);
    let left = 2;
    process.on('uncaughtException', (e) => { out('uncaught', e.message, async_hooks.executionAsyncId() === h.getAsyncId()); });
    h.onread = () => { if (--left === 0) h.readStop(); throw new Error('from onread'); };
    out('throws later', h.readStart());
    await settle();
    out('throws later', left, h.bytesRead);
    const z = make(0, 0);
    z.onread = () => { throw new Error('at once'); };
    out('throws at once', attempt(() => z.readStart()));
    z.readStop();
    const q = make();
    q.onread = () => { throw new Error('at release'); };
    q.readStart();
    const fd = q.fd;
    out('throws at release', attempt(() => q.releaseFD()), q.fd);
    q.readStop();
    q.onread = () => {};
    // What is thrown by a handle that another tells from within its own.
    const inner = make(0, 0);
    inner.onread = () => { throw new Error('inner'); };
    const outer = make(0, 5);
    outer.onread = () => { outer.readStop(); out('throws within', attempt(() => inner.readStart())); };
    outer.readStart();
    await settle();
    inner.readStop();
    const shut = make();
    const req = new ShutdownWrap();
    req.oncomplete = () => { throw new Error('from oncomplete'); };
    out('throws after', shut.shutdown(req));
    await settle();
    fs.closeSync(fd);
    await Promise.all([h.close(), z.close(), inner.close(), outer.close()]);
    await settle();
    process.removeAllListeners('uncaughtException');
  }
  hook.enable();

  // The class.
  out('class', show(FileHandle), Reflect.ownKeys(FileHandle).map(String).filter((k) => !/arguments|caller/.test(k)));
  for (let p = FileHandle.prototype, n = 0; p && p !== Object.prototype; p = Object.getPrototypeOf(p), n++) {
    for (const key of Reflect.ownKeys(p)) {
      const d = Object.getOwnPropertyDescriptor(p, key);
      out('proto', String(n), String(key), 'value' in d ? show(d.value) : `get ${show(d.get)} set ${show(d.set)}`, `${d.writable} ${d.enumerable} ${d.configurable}`);
    }
  }
  out('binding', Object.getOwnPropertyDescriptor(internalBinding('fs'), 'FileHandle').enumerable, attempt(() => FileHandle.prototype.fd));
  const a = make();
  out('new', Reflect.ownKeys(a).filter((k) => !/async_id/.test(String(k))).map(String), Object.prototype.toString.call(a), typeof a.fd, a.fd > 2, a.bytesRead, a.bytesWritten, a.isStreamBase, show(a.onread), typeof a._externalStream, a.getProviderType(), nameOf(a.getAsyncId()), told());
  for (const args of [[a.fd, 5], [a.fd, 5, 6], [a.fd, '5', '6'], [a.fd, 5n], [a.fd, null, undefined], [a.fd, NaN, 1.7], [a.fd, 0, 0], [a.fd, -1, -1], [a.fd, 1e300]]) {
    out('new with', args.length, attempt(() => { const h = new FileHandle(...args); const r = Reflect.ownKeys(h).filter((k) => !/async_id/.test(String(k))).length; h.releaseFD(); return r; }));
  }
  told();
  for (const key of ['close', 'releaseFD', 'readStart', 'readStop', 'shutdown', 'useUserBuffer', 'writev', 'writeBuffer', 'writeUtf8String']) {
    out('wrong receiver', key, attempt(() => FileHandle.prototype[key].call({})), attempt(() => FileHandle.prototype[key].call(new WriteWrap())));
  }
  for (const key of ['fd', 'bytesRead', 'bytesWritten', '_externalStream', 'onread']) {
    const get = Object.getOwnPropertyDescriptor(FileHandle.prototype, key).get;
    out('wrong receiver', key, attempt(() => get.call({})));
  }

  // Writes are not for files.
  const w = new WriteWrap();
  out('write', a.writeBuffer(w, Buffer.from('abc')), Array.from(streamBaseState).slice(2), a.bytesWritten, told());
  out('write string', a.writeUtf8String(new WriteWrap(), 'h\u00e9'), Array.from(streamBaseState).slice(2), a.writeLatin1String(new WriteWrap(), 'h\u00e9'), a.writeUcs2String(new WriteWrap(), 'ab'), a.writeAsciiString(new WriteWrap(), 'ab'), a.bytesWritten, told());
  out('writev', a.writev(new WriteWrap(), [Buffer.from('ab'), Buffer.from('c')], true), a.writev(new WriteWrap(), ['ab', 'utf8', Buffer.from('c'), 'buffer']), Array.from(streamBaseState).slice(2), a.bytesWritten, told());
  out('write request', w.oncomplete === undefined, w.error, w.getAsyncId(), w.getProviderType(), active());

  // Reading: in turns until the end, in the handle's context.
  let reads = [];
  reader(a, reads);
  out('readStart', a.readStart(), a.readStart(), active(), resources(), told());
  while (!reads.some((line) => /^-/.test(line))) await tick();
  await settle();
  out('reads', reads.join(' | '));
  out('hooks', told());
  // At the end, until it is told to stop.
  let ends = 0;
  a.onread = () => { if (++ends === 3) a.readStop(); };
  a.readStart();
  await settle();
  out('ends', ends, told());
  reader(a, reads);
  out('after', a.bytesRead, active(), a.readStop(), a.readStart());
  await settle();
  out('again', reads.slice(-1).join(), told());
  a.readStop();
  out('closing', a.close());
  await settle();
  told();

  // An offset and a length.
  for (const args of [[10, 5], [199990], [0, 70000], [5, 0], [-1, 3], [199998, 100], [300000, 5], [1.9, 2.9], [3, -5]]) {
    const h = make(...args);
    reads = [];
    reader(h, reads);
    told();
    out('range', args.join(), h.readStart(), reads.join(), `sync ${told()}`);
    while (!reads.some((line) => /^-/.test(line))) await tick();
    out('range reads', reads.join(' | '), h.bytesRead);
    h.readStop();
    await settle();
    told();
    await h.close();
    await settle();
    told();
  }

  // Stopped from inside, and started again.
  {
    const h = make(0, 200000);
    reads = [];
    let left = 2;
    reader(h, reads, () => { if (--left === 0) h.readStop(); });
    h.readStart();
    await settle();
    out('stopped', reads.length, h.bytesRead);
    h.readStart();
    out('stopped before it reads', h.readStop());
    await settle();
    out('one more', reads.length, h.bytesRead);
    left = 100;
    h.readStart();
    await settle();
    out('rest', reads.join(' | '), h.bytesRead);
    // The user's buffer.
    const u = make(0, 25);
    const buffer = Buffer.alloc(10);
    reads = [];
    reader(u, reads, (n) => { reads.push(buffer.toString('latin1', 0, Math.max(n, 0))); });
    out('user buffer', u.useUserBuffer(buffer), u.readStart());
    await settle();
    out('user reads', reads.join(' | '));
    h.readStop();
    u.readStop();
    await h.close();
    await u.close();
  }
  told();

  // close(): its promise, once.
  {
    const h = make();
    told();
    const p = h.close();
    out('close', show(p), p === h.close(), h.fd > 2, h.bytesRead, h.readStart(), h.readStop(), active(), resources(), told());
    out('closed', await p, told());
    await settle();
    out('closed', h.fd, h.close() === p, h.readStart(), h.readStop(), h.shutdown(new ShutdownWrap()), h.writeBuffer(new WriteWrap(), Buffer.from('a')), h.useUserBuffer(Buffer.alloc(1)), h.bytesRead, typeof h._externalStream, h.getProviderType(), nameOf(h.getAsyncId()), told());
    // A descriptor that is not open.
    const bad = new FileHandle(9999);
    held.push(bad);
    told();
    await bad.close().then((v) => out('close bad', v), (e) => out('close bad', e, Object.keys(e)));
    await settle();
    out('closed bad', bad.fd, told());
    reads = [];
    const gone = new FileHandle(9999);
    held.push(gone);
    reader(gone, reads);
    out('read bad', gone.readStart(), reads.length);
    gone.readStop();
    await settle();
    out('read bad', reads.join());
    gone.releaseFD();
    const dir = new FileHandle(fs.openSync(os.tmpdir(), 'r'));
    held.push(dir);
    reads = [];
    reader(dir, reads, () => dir.readStop());
    dir.readStart();
    await settle();
    out('read directory', reads.join());
    await dir.close();
  }
  await settle();
  told();

  // releaseFD().
  {
    const h = make();
    const fd = h.fd;
    out('releaseFD', h.releaseFD(), h.fd, h.readStart(), h.releaseFD(), told());
    out('still open', fs.fstatSync(fd).size);
    fs.closeSync(fd);
    const r = make();
    reads = [];
    reader(r, reads);
    r.readStart();
    const rfd = r.fd;
    r.releaseFD();
    out('released while reading', reads.join());
    await settle();
    out('released while reading', reads.join(' | '), r.fd);
    fs.closeSync(rfd);
  }
  await settle();
  told();

  // shutdown(req) closes the file.
  {
    const h = make();
    told();
    const req = new ShutdownWrap();
    req.oncomplete = function(...args) { out('shut', args.length, args[0], args[1] === h, args[2], this === req, req.getProviderType(), async_hooks.executionAsyncId() === req.getAsyncId()); };
    out('shutdown', h.shutdown(req), h.fd > 2, h.readStart(), active(), resources(), told());
    await settle();
    out('shutdown', h.fd, h.shutdown(new ShutdownWrap()), req.getAsyncId(), told());
    const bad = new FileHandle(9999);
    held.push(bad);
    told();
    const breq = new ShutdownWrap();
    breq.oncomplete = (status) => out('shut bad', status);
    out('shutdown bad', bad.shutdown(breq));
    await settle();
    out('shutdown bad', bad.fd, told());
  }

  // asyncReset().
  {
    const h = make();
    told();
    const resource = { mine: true };
    out('asyncReset', h.asyncReset(resource), h.getProviderType(), told());
    out('close', await h.close());
    await settle();
    out('close', told());
  }

  // openFileHandle, and what is thrown by onread.
  {
    const h = await openFileHandle(file, fs.constants.O_RDONLY, 0o666, kUsePromises);
    held.push(h);
    out('openFileHandle', h.constructor === FileHandle, h.fd > 2, Reflect.ownKeys(h).filter((k) => !/async_id/.test(String(k))).map(String));
    const req = new FSReqCallback();
    const g = await new Promise((resolve) => { req.oncomplete = (e, v) => resolve(v); openFileHandle(file, fs.constants.O_RDONLY, 0o666, req); });
    held.push(g);
    out('openFileHandle', g.constructor === FileHandle, g !== h);
    await Promise.all([h.close(), g.close()]);
  }

})();
