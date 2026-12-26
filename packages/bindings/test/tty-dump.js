// What internalBinding('tty_wrap') gives, printed so that two runtimes' outputs can be compared: the binding's shape,
// isTTY, a TTY's life from its constructor to after its close, raw mode as the terminal sees it, writes of every
// kind and what the terminal got, a read of what is typed, the async hooks, the active-resource list, and tty and
// process.stdout over it. It runs itself again in a pseudo-terminal, which `script` makes, and types into it.
// Run with --expose-internals. It leaves out what Node answers by stopping the process (arguments of the wrong
// kinds, counts or values), and the window's size, the raw mode and the write queue of a TTY whose descriptor is no
// terminal, which has no handle to ask.
'use strict';
const { spawn, spawnSync } = require('child_process');

if (process.argv[2] !== 'inside') {
  // The outside: the terminal's other end. `script` gives the child a terminal and passes on what is typed here.
  const command = [process.execPath, ...process.execArgv, __filename, 'inside'].map((x) => `'${x}'`).join(' ');
  const child = spawn('script', ['-qec', command, '/dev/null'], { stdio: ['pipe', 'pipe', 'inherit'] });
  let text = '';
  let typed = false;
  child.stdout.setEncoding('latin1');
  child.stdout.on('data', (chunk) => {
    text += chunk;
    if (!typed && text.includes('ready to read')) {
      typed = true;
      child.stdin.write('typed line\n');
    }
  });
  child.on('close', (code, signal) => {
    process.stdout.write(Buffer.from(text.replace(/\r/g, ''), 'latin1'));
    console.log('the terminal ended with', code, signal);
  });
  return;
}

const { internalBinding } = require('internal/test/binding');
const async_hooks = require('async_hooks');
const fs = require('fs');
const tty = require('tty');
const binding = internalBinding('tty_wrap');
const { TTY, isTTY } = binding;
const { WriteWrap, ShutdownWrap, streamBaseState, kReadBytesOrError, kArrayBufferOffset, kBytesWritten, kLastWriteWasAsync } =
  internalBinding('stream_wrap');
const { async_id_symbol, trigger_async_id_symbol, owner_symbol } = internalBinding('symbols');

// Straight to the terminal: the lines stay in order with what the handles under test write there.
const out = (...a) => fs.writeSync(1, a.map((x) => typeof x === 'string' ? x : show(x)).join(' ') + '\n');
function show(v) {
  if (typeof v === 'function') return `[function ${v.name}]`;
  if (typeof v === 'symbol') return String(v);
  if (v instanceof Error) return `${v.name}: ${v.message}${v.code ? ` [${v.code}]` : ''}`;
  try { return JSON.stringify(v) ?? String(v); } catch { return String(v); }
}
function attempt(label, f) {
  try { out(label, '->', f()); } catch (e) { out(label, 'throws', e); }
}
const desc = (o, k) => {
  const x = Object.getOwnPropertyDescriptor(o, k);
  const flags = `${x.writable ? 'w' : ''}${x.enumerable ? 'e' : ''}${x.configurable ? 'c' : ''}`;
  if (!('value' in x)) return `get:${typeof x.get}:${JSON.stringify(x.get.name)}:set:${typeof x.set}:${flags}`;
  const v = x.value;
  return `${typeof v}:${flags}${typeof v === 'function' ? `:${v.name}/${v.length}` : typeof v === 'number' ? `=${v}` : ''}`;
};
const keys = (o) => Reflect.ownKeys(o).map((k) => `${String(k)}(${desc(o, k)})`).join(' ');
// An object's own keys, but for the two ids that Edge.js's async hooks keep on a resource.
const own = (o) => Reflect.ownKeys(o).filter((k) => k !== async_id_symbol && k !== trigger_async_id_symbol).map(String);
const tick = () => new Promise((resolve) => setImmediate(resolve));
const mode = () => {
  const text = spawnSync('stty', ['-a'], { stdio: ['inherit', 'pipe', 'pipe'], encoding: 'utf8' }).stdout;
  return ['icanon', 'echo', 'isig', 'icrnl', 'opost'].map((flag) => (new RegExp(`-${flag}\\b`).test(text) ? `-${flag}` : flag)).join(' ');
};

async function main() {
  spawnSync('stty', ['cols', '100', 'rows', '30'], { stdio: 'inherit' });
  // The shape.
  out('binding', keys(binding));
  for (let p = TTY.prototype, i = 0; p !== Object.prototype; p = Object.getPrototypeOf(p), i++) {
    out('TTY chain', i, p.constructor.name, keys(p));
  }
  out('TTY', TTY.name, TTY.length, typeof TTY.prototype, Object.getPrototypeOf(TTY) === Function.prototype);
  const LibuvStreamWrap = Object.getPrototypeOf(TTY.prototype).constructor;
  const HandleWrap = Object.getPrototypeOf(LibuvStreamWrap.prototype).constructor;
  const AsyncWrap = Object.getPrototypeOf(HandleWrap.prototype).constructor;
  for (const C of [LibuvStreamWrap, HandleWrap, AsyncWrap]) {
    attempt(`new ${C.name}`, () => { const o = new C(); return [Object.getPrototypeOf(o) === C.prototype, own(o)]; });
  }

  // Methods on other receivers.
  const getter = (name) => Object.getOwnPropertyDescriptor(LibuvStreamWrap.prototype, name).get;
  for (const [name, receiver] of [['plain', {}], ['proto', Object.create(TTY.prototype)]]) {
    for (const m of ['getWindowSize', 'setRawMode']) attempt(`${m} on ${name}`, () => TTY.prototype[m].call(receiver, []));
    for (const m of ['setBlocking', 'readStart', 'readStop', 'shutdown', 'useUserBuffer', 'writev', 'writeBuffer', 'writeUtf8String']) {
      attempt(`${m} on ${name}`, () => LibuvStreamWrap.prototype[m].call(receiver, {}, []));
    }
    for (const g of ['writeQueueSize', 'fd', '_externalStream', 'bytesRead', 'bytesWritten', 'onread']) attempt(`${g} of ${name}`, () => getter(g).call(receiver));
    attempt(`set onread of ${name}`, () => Object.getOwnPropertyDescriptor(LibuvStreamWrap.prototype, 'onread').set.call(receiver, () => {}));
    for (const m of ['close', 'hasRef', 'ref', 'unref']) attempt(`${m} on ${name}`, () => HandleWrap.prototype[m].call(receiver));
    for (const m of ['getAsyncId', 'getProviderType']) attempt(`${m} on ${name}`, () => AsyncWrap.prototype[m].call(receiver));
    out('isStreamBase of', name, receiver.isStreamBase);
  }

  // isTTY.
  const file = fs.openSync(__filename, 'r');
  for (const fd of [0, 1, 2, file, 999, 1.9, '1', '0x1', true, null, undefined, NaN, {}, [2], 2 ** 32 + 1]) {
    attempt(`isTTY(${typeof fd === 'number' && fd === file ? 'a file' : show(fd)})`, () => isTTY(fd));
  }
  attempt('isTTY of a throwing number', () => isTTY({ valueOf() { throw new RangeError('fd'); } }));
  attempt('isTTY of a symbol', () => isTTY(Symbol('fd')));
  out('tty.isatty', [0, 1, 2, file, 999, -1, 1.5, '1', null].map((fd) => tty.isatty(fd)));

  // A TTY from its constructor on. The process's own three streams are made first, out of the hooks' sight.
  out('process streams', [process.stdin, process.stdout, process.stderr].map((stream) => stream.constructor.name));
  const events = [];
  const ids = [];
  const named = (id) => (ids.includes(id) ? `#${ids.indexOf(id)}` : id === -1 ? -1 : 'another');
  const hook = async_hooks.createHook({
    init(id, type, trigger, resource) {
      if (type !== 'TTYWRAP' && type !== 'WRITEWRAP' && type !== 'SHUTDOWNWRAP') return;
      ids.push(id);
      events.push(`init ${type} ${named(id)} by ${trigger === async_hooks.executionAsyncId() ? 'here' : named(trigger)} ${resource.constructor.name}`);
    },
    before(id) { if (ids.includes(id)) events.push(`before ${named(id)}`); },
    after(id) { if (ids.includes(id)) events.push(`after ${named(id)}`); },
    destroy(id) { if (ids.includes(id)) events.push(`destroy ${named(id)}`); },
  }).enable();
  const told = () => events.splice(0);

  const activeBefore = process.getActiveResourcesInfo().filter((name) => name === 'TTYWrap').length;
  const context = {};
  const handle = new TTY(1, context);
  out('new TTY(1)', context, own(handle), Object.getPrototypeOf(handle) === TTY.prototype, told());
  out('fresh', handle.fd > 2, handle.bytesRead, handle.bytesWritten, handle.writeQueueSize, typeof handle._externalStream, handle.onread,
      handle.isStreamBase, handle.reading, handle.hasRef(), handle.getProviderType(), handle.getAsyncId() === ids[0], handle[owner_symbol]);
  // One more than before: Edge.js leaves the process's own three streams out of the active resources, and Node does not.
  out('active', process.getActiveResourcesInfo().filter((name) => name === 'TTYWrap').length - activeBefore, process._getActiveHandles().includes(handle));
  for (const args of [[[]], [[9, 9, 9]], [new Array(5)]]) {
    attempt(`getWindowSize(${show(args)})`, () => { const r = handle.getWindowSize(...args); return [r, args[0]]; });
  }
  const frozen = Object.freeze([]);
  attempt('getWindowSize of a frozen array', () => [handle.getWindowSize(frozen), frozen]);
  const size = [];
  handle.getWindowSize(size);
  out('the size is the terminal\'s', size[0] === process.stdout.columns, size[1] === process.stdout.rows);

  // Raw mode, as the terminal has it.
  out('mode at first', mode());
  for (const flag of [true, false, 1, 'true', {}, undefined, true, true, null]) {
    attempt(`setRawMode(${show(flag)})`, () => [handle.setRawMode(flag), mode()]);
  }
  attempt('setRawMode()', () => [handle.setRawMode(), mode()]);
  for (const flag of [true, false, 1, 0, 'x', undefined]) attempt(`setBlocking(${show(flag)})`, () => handle.setBlocking(flag));

  // References.
  out('ref', handle.hasRef(), handle.unref(), handle.hasRef(), handle.unref(), handle.hasRef(), handle.ref(), handle.hasRef(), handle.ref(), handle.hasRef());

  // Writes: what each call answers, the state it leaves, and what the terminal got, on the lines between.
  const write = (label, method, ...args) => {
    const req = new WriteWrap();
    const done = [];
    req.oncomplete = function(status, h, error) { done.push([status, h === handle, error, this === req]); };
    let result;
    try { result = handle[method](req, ...args); } catch (e) { result = `throws ${show(e)}`; }
    fs.writeSync(1, '\n');
    out(label, result, 'wrote', streamBaseState[kBytesWritten], 'async', streamBaseState[kLastWriteWasAsync], 'total', handle.bytesWritten, 'queue', handle.writeQueueSize,
        own(req), done);
    return { req, done };
  };
  write('utf8', 'writeUtf8String', 'utf8: é 漢 😀 end');
  write('latin1', 'writeLatin1String', 'latin1: caf\u00e9 \u0141 end');
  write('ascii', 'writeAsciiString', 'ascii: plain end');
  write('ucs2', 'writeUcs2String', 'u');
  write('buffer', 'writeBuffer', Buffer.from('buffer: bytes end'));
  write('a Uint8Array', 'writeBuffer', new Uint8Array(Buffer.from('uint8array end')));
  write('an empty string', 'writeUtf8String', '');
  write('an empty buffer', 'writeBuffer', Buffer.alloc(0));
  write('writev of buffers', 'writev', [Buffer.from('one '), Buffer.from('two '), Buffer.from('three')], true);
  write('writev of strings', 'writev', ['four ', 'utf8', 'f\u00fcnf ', 'latin1', 'six', 'ascii']);
  write('writev mixed', 'writev', [Buffer.from('seven '), 'buffer', 'eight', 'utf8']);
  write('a long string', 'writeUtf8String', 'long '.repeat(200) + 'end');
  write('a lone surrogate', 'writeUtf8String', 'lone \ud83d end');
  for (const [label, method, ...args] of [['writeBuffer of a string', 'writeBuffer', 'text'], ['writeBuffer of a DataView', 'writeBuffer', new DataView(new ArrayBuffer(2))],
    ['writeBuffer of an ArrayBuffer', 'writeBuffer', new ArrayBuffer(2)], ['writeBuffer of a Uint16Array', 'writeBuffer', new Uint16Array(2)]]) {
    write(label, method, ...args);
  }
  await tick();
  out('after the writes', told());

  // A read: the outside types a line once it sees the next one.
  const read = new TTY(0, {});
  const got = new Promise((resolve) => {
    read.onread = function(buffer) {
      const nread = streamBaseState[kReadBytesOrError];
      resolve([this === read, nread, buffer && Buffer.from(buffer, streamBaseState[kArrayBufferOffset], nread).toString(), buffer && buffer.constructor.name]);
    };
  });
  out('onread', typeof read.onread, read.readStart(), read.readStart(), read.reading);
  out('ready to read');
  out('read', await got, 'bytesRead', read.bytesRead, read.readStop(), read.readStop());
  out('the read\'s hooks', told());
  attempt('useUserBuffer', () => read.useUserBuffer(Buffer.alloc(16)));
  read.close();

  // shutdown.
  const shut = new ShutdownWrap();
  const shutDone = new Promise((resolve) => { shut.oncomplete = function(status) { resolve([status, this === shut]); }; });
  const second = new TTY(2, {});
  attempt('shutdown', () => second.shutdown(shut));
  out('shutdown done', await Promise.race([shutDone, tick().then(tick).then(() => 'not yet')]), shut.error);
  second.close();

  // What is no terminal: the error goes on the context, and the object answers with errors.
  for (const [label, fd] of [['a file', file], ['nothing open', 999]]) {
    const ctx = {};
    const failed = new TTY(fd, ctx);
    out(`new TTY(${label})`, ctx, own(failed), failed.fd, failed.hasRef(), failed.readStart(), failed.readStop(), failed.setBlocking(true), failed.bytesRead,
        typeof failed._externalStream, failed.getAsyncId() > 0, failed.getProviderType(), failed.close(), failed.ref(), failed.unref(),
        failed.writeUtf8String(new WriteWrap(), 'x'), failed.shutdown(new ShutdownWrap()));
  }
  attempt('new TTY(1) with no context', () => typeof new TTY(1).close());
  attempt('new TTY(a file) with no context', () => typeof new TTY(file));
  attempt('new TTY("1")', () => { const h = new TTY('1', {}); const r = h.fd > 2; h.close(); return r; });
  attempt('new TTY(1.9)', () => { const h = new TTY(1.9, {}); const r = h.fd > 2; h.close(); return r; });
  attempt('new TTY of a throwing number', () => new TTY({ valueOf() { throw new RangeError('fd'); } }, {}));
  await tick();
  out('their hooks', told());

  // The close: while it closes, in its callback, and after.
  const all = () => [handle.fd > 2 ? 'an fd' : handle.fd, handle.hasRef(), handle.getWindowSize([]), handle.setRawMode(false), handle.readStart(), handle.readStop(), named(handle.getAsyncId()),
    handle.getProviderType(), handle.writeQueueSize, handle.bytesRead, handle.bytesWritten > 0, typeof handle._externalStream, handle.setBlocking(true),
    typeof handle.onread, handle.ref(), handle.unref(), handle.shutdown(new ShutdownWrap()), handle.writeUtf8String(new WriteWrap(), 'x'),
    handle.writeBuffer(new WriteWrap(), Buffer.from('x')), handle.writev(new WriteWrap(), [Buffer.from('v')], true), handle.useUserBuffer(Buffer.alloc(1)), handle.asyncReset({})]
    .map(String).join(' ');
  handle.onread = function onread() {};
  out('open', all());
  handle.ref();
  const closed = new Promise((resolve) => {
    out('close', handle.close(function(...args) { out('in the callback', this === handle, args.length, all()); resolve(); }));
  });
  out('closing', all(), 'active', process._getActiveHandles().includes(handle));
  out('close again', handle.close(() => out('never')));
  await closed;
  await tick();
  out('gone', all(), 'active', process._getActiveHandles().includes(handle));
  attempt('onread once gone', () => { handle.onread = function later() {}; return handle.onread.name; });
  out('close once gone', handle.close(() => out('never')), own(handle));
  await tick();
  out('the close\'s hooks', told());

  // asyncReset: the old resource ends and a new one begins.
  const again = new TTY(1, {});
  const before = again.getAsyncId();
  attempt('asyncReset({})', () => [again.asyncReset({}), again.getAsyncId() > before]);
  again.close();
  await tick();
  await tick();
  out('asyncReset\'s hooks', told(), own(again));
  hook.disable();

  // A close callback that is no function, and one that throws.
  for (const callback of [undefined, null, 5, 'x', {}]) {
    const h = new TTY(1, {});
    attempt(`close(${show(callback)})`, () => h.close(callback));
  }
  await tick();

  // tty and process over the binding.
  out('process', process.stdin.isTTY, process.stdout.isTTY, process.stderr.isTTY, process.stdout._handle.constructor.name, process.stdin.constructor.name,
      process.stdout.constructor.name, process.stdout._type, process.stdout.columns > 0, process.stdout.rows > 0, process.stdout.getWindowSize().length);
  out('colors', typeof process.stdout.getColorDepth(), typeof process.stdout.hasColors());
  attempt('new tty.ReadStream(a file)', () => new tty.ReadStream(file));
  attempt('new tty.WriteStream(a file)', () => new tty.WriteStream(file));
  attempt('new tty.WriteStream(-1)', () => new tty.WriteStream(-1));
  const stream = new tty.WriteStream(1);
  out('tty.WriteStream', stream.isTTY, stream.columns === process.stdout.columns, stream._handle instanceof TTY, stream.fd);
  await new Promise((resolve) => stream.write('through a tty.WriteStream\n', resolve));
  stream.destroy();
  const input = new tty.ReadStream(0);
  out('tty.ReadStream', input.isTTY, input.isRaw, input.setRawMode(true) === input, input.isRaw, mode(), input.setRawMode(false) === input, input.isRaw, mode());
  input.destroy();
  await tick();
  await new Promise((resolve) => process.stdout.write('through process.stdout\n', resolve));
  out('done');
}

main().catch((e) => { out('FAILED', e && e.stack); process.exitCode = 1; });
