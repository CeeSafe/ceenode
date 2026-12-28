// What FileHandle does where Node stops the process, which is not its to match, and what may not crash: misuse throws,
// JavaScript that runs in the middle of a read or a close closes, reads and drops things there, buffers go away while they
// are read into, handles are collected, transferred and left behind by workers that end.
// Run with --expose-internals --expose-gc.
'use strict';
const assert = require('assert');
const async_hooks = require('async_hooks');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { isMainThread, parentPort, Worker, MessageChannel, workerData } = require('worker_threads');
const { internalBinding } = require('internal/test/binding');
const { FileHandle } = internalBinding('fs');
const { WriteWrap, ShutdownWrap } = internalBinding('stream_wrap');
const { JSStream } = internalBinding('js_stream');
const { StreamPipe } = internalBinding('stream_pipe');

const file = isMainThread ? path.join(os.tmpdir(), `file-handle-misuse-${process.pid}`) : workerData.file;
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise((resolve) => setTimeout(resolve, 2)); };
const openHandles = [];
const make = (...args) => {
  const h = new FileHandle(fs.openSync(file, 'r'), ...args);
  h.onread = () => {};
  openHandles.push(h);
  return h;
};
const drop = async () => {
  for (const h of openHandles.splice(0)) {
    if (h.fd < 0) continue;
    h.readStop();
    await h.close();
  }
};
const quiet = (f) => { try { return f(); } catch { return undefined; } };

const worker = async () => {
  const { how } = workerData;
  if (how === 'reads') {
    for (let i = 0; i < 20; i++) { const h = make(); h.readStart(); }
    parentPort.postMessage('go');
    process.exit();
  }
  if (how === 'buffers') {
    for (let i = 0; i < 20; i++) { const h = make(); h.useUserBuffer(Buffer.alloc(1 << 20)); h.readStart(); }
    parentPort.postMessage('go');
    process.exit();
  }
  if (how === 'closes') {
    for (let i = 0; i < 20; i++) { const h = make(); if (i & 1) h.close(); else h.shutdown(new ShutdownWrap()); }
    process.exit();
  }
  if (how === 'exits within') {
    const h = make();
    h.onread = () => process.exit();
    h.readStart();
    return;
  }
  if (how === 'left') {
    for (let i = 0; i < 50; i++) make();
    return;
  }
  if (how === 'busy') {
    const h = make();
    h.onread = () => { h.readStop(); h.readStart(); };
    h.readStart();
    parentPort.postMessage('go');
  }
};

const main = async () => {
  fs.writeFileSync(file, Buffer.alloc(300000, 'abcdefghij'));
  const warnings = [];
  process.removeAllListeners('warning');
  process.on('warning', (w) => warnings.push(`${w.name} ${w.code ?? ''} ${w.message}`));

  // Arguments.
  assert.throws(() => FileHandle(3), { code: 'ERR_CONSTRUCT_CALL_REQUIRED' });
  for (const fd of [undefined, null, '3', {}, 1.5 * 2 ** 31, -1, 3n]) {
    assert.throws(() => new FileHandle(fd), { code: 'ERR_INVALID_ARG_TYPE' });
  }
  const a = make();
  assert.throws(() => { a.onread = 5; }, { code: 'ERR_INVALID_ARG_TYPE' });
  assert.throws(() => a.useUserBuffer({}), { code: 'ERR_INVALID_ARG_TYPE' });
  assert.throws(() => a.shutdown(), { code: 'ERR_INVALID_ARG_TYPE' });
  assert.throws(() => a.shutdown({}), { code: 'ERR_INVALID_ARG_TYPE' });
  assert.throws(() => a.writeBuffer({}, Buffer.from('a')), { code: 'ERR_INVALID_ARG_TYPE' });
  assert.throws(() => a.writeBuffer(new WriteWrap(), 'a'), { code: 'ERR_INVALID_ARG_TYPE' });
  assert.throws(() => a.writeUtf8String(new WriteWrap(), 5), { code: 'ERR_INVALID_ARG_TYPE' });
  assert.throws(() => a.asyncReset(5), { code: 'ERR_INVALID_ARG_TYPE' });
  assert.throws(() => a.close.call(new JSStream()), TypeError);
  assert.throws(() => JSStream.prototype.readStart.call(a), TypeError);
  assert.throws(() => a.readStart.call(new JSStream()), TypeError);

  // No onread: nothing is told, and nothing stops.
  const plain = new FileHandle(fs.openSync(file, 'r'), 0, 5);
  plain.readStart();
  await settle(3);
  plain.readStop();
  await settle(2);
  await plain.close();

  // A close of what is read, closed or released.
  const b = make();
  b.readStart();
  assert.throws(() => b.close(), { code: 'ERR_INVALID_STATE' });
  b.readStop();
  const closing = b.close();
  assert.strictEqual(b.close(), closing);
  await closing;
  assert.strictEqual(b.close(), closing);
  const c = make();
  const cfd = c.fd;
  c.releaseFD();
  assert.throws(() => c.close(), { code: 'ERR_INVALID_STATE' });
  fs.closeSync(cfd);

  // A shutdown while the file closes is done at once, and answers 1; so is what follows a releaseFD().
  const d = make();
  const order = [];
  const [r1, r2] = [new ShutdownWrap(), new ShutdownWrap()];
  r1.oncomplete = (status) => order.push(`r1 ${status}`);
  r2.oncomplete = (status) => order.push(`r2 ${status}`);
  assert.strictEqual(d.shutdown(r1), 0);
  assert.throws(() => d.shutdown(r1), { code: 'ERR_INVALID_ARG_TYPE' });
  assert.strictEqual(d.shutdown(r2), 1);
  assert.throws(() => d.close(), { code: 'ERR_INVALID_STATE' });
  await settle(3);
  assert.deepStrictEqual(order, ['r2 0', 'r1 0']);
  const e = make();
  const efd = e.fd;
  const p = e.close();
  e.releaseFD();
  assert.strictEqual(e.fd, -22);
  await p;
  assert.throws(() => fs.fstatSync(efd), { code: 'EBADF' });

  // Hooks that close, release, read and stop the handle as its requests begin.
  for (const act of ['close', 'releaseFD', 'readStop', 'readStart', 'shutdown', 'throw']) {
    let h = null;
    let depth = 0;
    const hook = async_hooks.createHook({ init(id, type, trigger, resource) {
      if (h === null || depth > 0 || !/FSREQCALLBACK|CLOSEREQ/.test(type)) return;
      depth++;
      if (act === 'shutdown') quiet(() => h.shutdown(new ShutdownWrap()));
      else if (act !== 'throw') quiet(() => h[act]()?.catch?.(() => {}));
      depth--;
    } }).enable();
    const target = make();
    const fd = target.fd;
    h = target;
    quiet(() => h.readStart());
    await settle(3);
    h.readStop();
    quiet(() => h.close()?.catch?.(() => {}));
    await settle(3);
    h = null;
    hook.disable();
    if (act === 'releaseFD') quiet(() => fs.closeSync(fd));
  }

  // Things done within onread.
  for (const act of [
    (h) => { h.readStop(); h.close(); },
    (h) => { h.shutdown(new ShutdownWrap()); },
    (h) => { const { fd } = h; h.onread = () => {}; h.releaseFD(); h.readStop(); fs.closeSync(fd); },
    (h) => { h.readStop(); h.readStart(); if (h.bytesRead > 200000) h.readStop(); },
    (h) => { h.useUserBuffer(Buffer.alloc(3)); if (h.bytesRead > 200) h.readStop(); },
    (h) => { h.readStop(); globalThis.gc(); },
  ]) {
    const h = make();
    h.onread = () => { act(h); };
    h.readStart();
    await settle(4);
    if (h.fd >= 0) h.readStop();
    await settle(2);
  }

  // The user's buffer, taken away while it is read into, or none at all.
  for (let i = 0; i < 30; i++) {
    const h = make();
    let buffer = new Uint8Array(new ArrayBuffer(200000));
    h.useUserBuffer(buffer);
    h.readStart();
    if (i % 3 === 0) h.useUserBuffer(Buffer.alloc(10));
    if (i % 3 === 1) { buffer = null; h.useUserBuffer(Buffer.alloc(10)); globalThis.gc(); }
    h.readStop();
    await settle(1);
    if (i % 3 === 2) {
      structuredClone(buffer.buffer, { transfer: [buffer.buffer] });
      h.onread = () => { h.readStop(); };
      h.readStart();
      await settle(1);
    }
  }
  await drop();

  // Transferred, or given back, while libuv reads into it.
  for (let i = 0; i < 40; i++) {
    const h = make();
    const memory = i % 2 ? new ArrayBuffer(1 << 20) : new ArrayBuffer(1 << 20, { maxByteLength: 1 << 21 });
    h.useUserBuffer(new Uint8Array(memory));
    h.onread = () => { h.readStop(); };
    h.readStart();
    if (i % 2) structuredClone(memory, { transfer: [memory] }); else memory.resize(0);
    globalThis.gc();
    const others = Array.from({ length: 4 }, () => new Uint8Array(1 << 20));
    await settle(1);
    for (const other of others) assert(other.every((byte) => byte === 0), 'a read went into memory that was freed');
  }
  await drop();

  // A pipe from a file, whose handle closes, is released or is collected meanwhile.
  for (const act of ['none', 'releaseFD', 'shutdown', 'drop']) {
    let h = make();
    openHandles.pop();
    const sink = new JSStream();
    const waiting = [];
    sink.onwrite = (req, buffers) => { waiting.push(req); return 0; };
    sink.onshutdown = (req) => { waiting.push(req); return 0; };
    sink.onread = () => {};
    let pipe = new StreamPipe(h, sink);
    pipe.oncomplete = () => {};
    pipe.onunpipe = () => {};
    pipe.start();
    await settle(2);
    const fd = h.fd;
    if (act === 'releaseFD') { h.releaseFD(); fs.closeSync(fd); }
    if (act === 'shutdown') h.shutdown(new ShutdownWrap());
    if (act === 'drop') { h = null; pipe = null; globalThis.gc(); }
    for (let i = 0; i < 8; i++) { while (waiting.length) sink.finishWrite(waiting.shift(), 0); await settle(1); }
    if (act === 'none') { h.readStop(); pipe.unpipe(); await settle(1); await h.close(); }
  }
  globalThis.gc();
  await settle();

  // Collected with its file open: closed, with a warning each and one deprecation; a read under way keeps its handle.
  const lost = (() => { const h = new FileHandle(fs.openSync(file, 'r')); return h.fd; })();
  const more = (() => { const h = new FileHandle(fs.openSync(file, 'r')); return h.fd; })();
  let reads = 0;
  (() => {
    const h = new FileHandle(fs.openSync(file, 'r'), 0, 200000);
    h.onread = () => { reads++; globalThis.gc(); if (reads === 4) { h.readStop(); h.close(); } };
    h.readStart();
  })();
  for (let i = 0; i < 10; i++) { globalThis.gc(); await settle(2); }
  await settle();
  assert.strictEqual(reads >= 4 || reads === 0, true, `${reads} reads`);
  assert.strictEqual(reads, 4);
  for (const fd of [lost, more]) assert.ok(warnings.includes(`Warning  Closing file descriptor ${fd} on garbage collection`), warnings.join('\n'));
  assert.strictEqual(warnings.filter((w) => /^DeprecationWarning DEP0137 Closing a FileHandle object/.test(w)).length, 1, warnings.join('\n'));
  assert.throws(() => fs.fstatSync(lost), { code: 'EBADF' });

  // Collected with a descriptor that does not close: an error, for the process.
  const failed = new Promise((resolve) => process.once('uncaughtException', resolve));
  (() => { new FileHandle(9999); })();
  for (let i = 0; i < 5; i++) { globalThis.gc(); await settle(1); }
  const error = await failed;
  assert.strictEqual(error.message, 'EBADF: Closing file descriptor 9999 on garbage collection failed, close');
  assert.strictEqual(error.syscall, 'close');

  // Transferred: the descriptor goes, and a handle in use is refused.
  const { port1, port2 } = new MessageChannel();
  const { open } = fs.promises;
  const t = await open(file);
  const tfd = t.fd;
  port1.postMessage(t, [t]);
  assert.strictEqual(t.fd, -1);
  const got = await new Promise((resolve) => port2.once('message', resolve));
  assert.strictEqual(got.fd, tfd);
  assert.strictEqual((await got.read(Buffer.alloc(10), 0, 10, 0)).bytesRead, 10);
  await got.close();
  port1.close();

  // Workers that end with files open, read and closing.
  for (const how of ['reads', 'buffers', 'closes', 'exits within', 'left', 'busy']) {
    for (let i = 0; i < 4; i++) {
      const w = new Worker(__filename, { workerData: { file, how } });
      if (how === 'busy' || (how === 'reads' && i & 1)) w.once('message', () => setTimeout(() => w.terminate(), i));
      const [code] = await new Promise((resolve, reject) => { w.once('exit', (...args) => resolve(args)); w.once('error', reject); });
      assert.ok(code === 0 || code === 1, `${how} ${code}`);
    }
  }

  // Many at once, more than the requests that are kept.
  const many = Array.from({ length: 150 }, () => make(0, 100000));
  let ends = 0;
  for (const h of many) { h.onread = () => { if (h.bytesRead >= 100000) { h.readStop(); ends++; } }; h.readStart(); }
  while (ends < many.length) await settle(1);
  await drop();
  assert.ok(process._getActiveRequests().length <= 110, `${process._getActiveRequests().length} requests are kept`);
  fs.unlinkSync(file);
  console.log('file_handle misuse: ok');
};
(isMainThread ? main() : worker()).catch((e) => { console.error(e); process.exit(1); });
