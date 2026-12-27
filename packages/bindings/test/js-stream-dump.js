// A stream in JavaScript (JSStream), printed so that two runtimes' outputs can be compared: its prototypes, what its
// reads, writes and shutdowns call and with what, what streamBaseState has after each, how requests finish, where what
// its functions throw goes, the buffer of the user's, and its async resource and those of its requests.
// Run with --expose-internals.
'use strict';
const { internalBinding } = require('internal/test/binding');
const async_hooks = require('async_hooks');
const { JSStream } = internalBinding('js_stream');
const { WriteWrap, ShutdownWrap, streamBaseState } = internalBinding('stream_wrap');
const { Pipe, constants: PipeConstants } = internalBinding('pipe_wrap');
const { Providers } = internalBinding('async_wrap');
const { resource_symbol } = internalBinding('symbols');

const lines = [];
const out = (...a) => lines.push(a.map((x) => (typeof x === 'string' ? x : show(x))).join(' '));
function show(v) {
  if (typeof v === 'function') return `[function ${v.name}]`;
  if (v instanceof Error) return `${v.name}: ${v.message}${v.code ? ` [${v.code}]` : ''}`;
  if (v === undefined) return 'undefined';
  if (v instanceof ArrayBuffer) return `ArrayBuffer(${Buffer.from(v).toString('latin1')})`;
  if (ArrayBuffer.isView(v)) return `${v.constructor.name}(${Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('hex')})`;
  if (Array.isArray(v)) return `[${v.map(show).join(', ')}]`;
  try { return JSON.stringify(v); } catch { return String(v); }
}
const attempt = (label, f) => { try { out(label, f()); } catch (e) { out(label, 'throws', e); } };
const tick = () => new Promise((resolve) => setImmediate(resolve));
const providerName = (n) => Object.keys(Providers).find((k) => Providers[k] === n) || n;
const base = () => Array.from(streamBaseState).join(',');

const own = [process.stdin, process.stdout, process.stderr].length;
// Every resource is held, so that the collector's destroys are not told.
const held = [];

// What a callback throws, for a read and for a request that is over, is its caller's.
{
  const h = new JSStream();
  h.onwrite = () => 0;
  h.onshutdown = () => 0;
  h.onread = () => { throw new Error('from onread'); };
  const w = new WriteWrap();
  const q = new ShutdownWrap();
  w.oncomplete = q.oncomplete = () => { throw new Error('from oncomplete'); };
  h.writeBuffer(w, Buffer.from('a'));
  h.shutdown(q);
  attempt('a write whose oncomplete throws', () => h.finishWrite(w, 0));
  attempt(' a shutdown', () => h.finishShutdown(q, 0));
  attempt(' after', () => [w.getAsyncId(), q.getAsyncId()]);
  attempt(' a read', () => h.readBuffer(Buffer.from('abc')));
  attempt(' the end', () => h.emitEOF());
  out(' read', h.bytesRead);
}

const ids = [];
const events = [];
const named = (id) => { const at = ids.indexOf(id); return at === -1 ? (id === -1 ? '-1' : id === 0 ? '0' : 'another') : `#${at}`; };
async_hooks.createHook({
  init(id, type, trigger, resource) {
    if (!/^(JSSTREAM|WRITEWRAP|SHUTDOWNWRAP)$/.test(type)) return;
    ids.push(id);
    held.push(resource);
    events.push(`init ${type} ${named(id)} by ${trigger === async_hooks.executionAsyncId() ? 'here' : named(trigger)} ${resource.constructor.name}`);
  },
  before(id) { if (ids.includes(id)) events.push(`before ${named(id)}`); },
  after(id) { if (ids.includes(id)) events.push(`after ${named(id)}`); },
  destroy(id) { if (ids.includes(id)) events.push(`destroy ${named(id)}`); },
}).enable();
const told = () => events.splice(0);
const where = () => `in ${named(async_hooks.executionAsyncId())} by ${named(async_hooks.triggerAsyncId())}`;
const caught = [];
process.on('uncaughtException', (e) => caught.push(`${show(e)} ${where()}`));

function describe(object) {
  return Reflect.ownKeys(object).map((key) => {
    const d = Object.getOwnPropertyDescriptor(object, key);
    const flags = `${d.writable ? 'w' : ''}${d.enumerable ? 'e' : ''}${d.configurable ? 'c' : ''}`;
    const kind = d.get || d.set ? `${d.get ? `get ${d.get.name}/${d.get.length}` : ''}${d.set ? ` set ${d.set.name}/${d.set.length}` : ''}`
      : typeof d.value === 'function' ? `${d.value.name}/${d.value.length}` : show(d.value);
    return `${String(key)}:${flags}:${kind}`;
  });
}

async function main() {
  // The classes.
  out('binding', describe(internalBinding('js_stream')).join(' | '));
  let proto = JSStream.prototype;
  for (let depth = 0; proto && proto !== Object.prototype; depth++) {
    for (const line of describe(proto)) out(` ${depth}`, line);
    proto = Object.getPrototypeOf(proto);
  }
  out('shared AsyncWrap', Object.getPrototypeOf(JSStream.prototype) === Object.getPrototypeOf(WriteWrap.prototype));

  // A new one, with none of its functions.
  const s = new JSStream();
  out('new', describe(s).filter((line) => !line.startsWith('Symbol')), told());
  out(' getters', s.fd, s.bytesRead, s.bytesWritten, typeof s._externalStream, s.isStreamBase, s.onread, s.writeQueueSize);
  out(' async', named(s.getAsyncId()), providerName(s.getProviderType()), process.getActiveResourcesInfo().filter((n) => /JS/i.test(n)), process._getActiveHandles().includes(s));
  attempt(' readStart', () => s.readStart());
  attempt(' readStop', () => s.readStop());
  { const r = new ShutdownWrap(); attempt(' shutdown', () => [s.shutdown(r), named(r.getAsyncId()), told()]); }
  { const r = new WriteWrap(); attempt(' writeBuffer', () => [s.writeBuffer(r, Buffer.from('ab')), base(), named(r.getAsyncId()), Object.keys(r), told()]); }
  out(' written', s.bytesWritten);
  attempt(' onread = 5 stays', () => { try { return s.onread; } finally { s.onread = () => {}; } });

  // What the functions answer is the answer.
  let answer;
  let log = [];
  const functions = (h) => {
    for (const name of ['onreadstart', 'onreadstop', 'onshutdown', 'onwrite', 'isClosing']) {
      h[name] = function(...args) {
        log.push([name, this === h, where(), args.length, args.slice(1), args.length ? args[0].constructor.name : 'none']);
        return typeof answer === 'function' ? answer() : answer;
      };
    }
    return h;
  };
  const logged = () => log.splice(0);
  const h = functions(new JSStream());
  told();
  const answers = [0, 1, -5, 3.9, -114, '7', 'x', true, null, undefined, {}, { valueOf() { return 12; } }, 2 ** 32 + 6, NaN];
  for (const each of answers) {
    answer = each;
    const r = new WriteWrap();
    const q = new ShutdownWrap();
    attempt(`answer ${show(each)}`, () => [h.readStart(), h.readStop(), h.shutdown(q), h.writeBuffer(r, Buffer.from('abc')), base(), named(r.getAsyncId()), named(q.getAsyncId()), Object.keys(r), h.bytesWritten]);
    logged();
    told();
  }
  for (const [label, each] of [['throws', () => { throw new Error('from the function'); }], ['bad valueOf', () => ({ valueOf() { throw new Error('from valueOf'); } })], ['symbol', Symbol], ['bigint', () => 5n]]) {
    answer = each;
    const r = new WriteWrap();
    const q = new ShutdownWrap();
    attempt(label, () => [h.readStart(), h.readStop(), h.shutdown(q), h.writeBuffer(r, Buffer.from('abc')), base(), named(r.getAsyncId()), named(q.getAsyncId()), Object.keys(r)]);
    out(' caught', caught.splice(0));
    logged();
    out(' told', told());
  }

  // The writes: the pieces and the counts.
  answer = 0;
  const wrote = (label, f) => {
    const r = new WriteWrap();
    r.oncomplete = function(...args) { log.push(['oncomplete', this === r, where(), args.map((a) => (a === h ? 'the stream' : a)), named(r.getAsyncId())]); };
    attempt(label, () => [f(r), base(), h.bytesWritten]);
    out(' called', logged());
    const live = r.getAsyncId() !== -1;
    if (live) attempt(' finished', () => [h.finishWrite(r, -32), named(r.getAsyncId()), logged()]);
    told();
  };
  wrote('writeBuffer', (r) => h.writeBuffer(r, Buffer.from('hello')));
  wrote('writeBuffer empty', (r) => h.writeBuffer(r, Buffer.alloc(0)));
  wrote('writeBuffer Uint8Array', (r) => h.writeBuffer(r, new Uint8Array([1, 2, 3]).subarray(1)));
  wrote('utf8', (r) => h.writeUtf8String(r, 'h\u00e9\ud800'));
  wrote('utf8 empty', (r) => h.writeUtf8String(r, ''));
  wrote('ascii', (r) => h.writeAsciiString(r, 'h\u00e9'));
  wrote('latin1', (r) => h.writeLatin1String(r, 'h\u00e9'));
  wrote('ucs2', (r) => h.writeUcs2String(r, 'h\u00e9'));
  wrote('utf8 with a handle', (r) => h.writeUtf8String(r, 'x', {}));
  wrote('writev', (r) => h.writev(r, ['ab', 'utf8', Buffer.from('cd'), 'buffer', '6566', 'hex'], false));
  wrote('writev of buffers', (r) => h.writev(r, [Buffer.from('ab'), Buffer.from('')], true));
  wrote('writev of none', (r) => h.writev(r, [], true));
  {
    const big = 'x'.repeat(20000);
    const r = new WriteWrap();
    attempt('utf8 long', () => [h.writeUtf8String(r, big), base()]);
    const [, , , count, [bufs]] = logged()[0];
    out(' called', count, bufs.map((b) => b.length));
    h.finishWrite(r, 0);
  }
  {
    const given = Buffer.from('mine');
    const r = new WriteWrap();
    let got;
    h.onwrite = (req, bufs) => { got = bufs[0]; return 0; };
    h.writeBuffer(r, given);
    given[0] = 0x58;
    out('a copy', got !== given, got.toString(), got.constructor === Buffer, got.buffer.byteLength);
    h.finishWrite(r, 0);
    functions(h);
  }
  told();

  // How requests finish, and in which context.
  await tick();
  await tick();
  told();
  {
    const r = new WriteWrap();
    r.oncomplete = function(status, handle, error) { log.push(['oncomplete', status, handle === h, error, where(), named(r.getAsyncId())]); };
    h.writeBuffer(r, Buffer.from('a'));
    out('request', named(r.getAsyncId()), providerName(r.getProviderType()), logged(), told(), process._getActiveRequests().includes(r));
    attempt(' finish', () => [h.finishWrite(r, 0), named(r.getAsyncId()), logged()]);
    await tick();
    out(' told', told());
    const q = new ShutdownWrap();
    q.oncomplete = function(status, handle, error) { log.push(['oncomplete', status, handle === h, error, where()]); };
    h.shutdown(q);
    out('shutdown', named(q.getAsyncId()), providerName(q.getProviderType()), logged(), told());
    attempt(' finish', () => [h.finishShutdown(q, -125), named(q.getAsyncId()), logged()]);
    await tick();
    out(' told', told());
    // With no oncomplete, and one that throws: to whoever finished it.
    const n = new WriteWrap();
    h.writeBuffer(n, Buffer.from('a'));
    attempt('no oncomplete', () => [h.finishWrite(n, 0), named(n.getAsyncId())]);
    // Finished inside onwrite.
    const i = new WriteWrap();
    i.oncomplete = () => { log.push(['inside', named(i.getAsyncId())]); };
    h.onwrite = (req) => { h.finishWrite(req, 0); return 5; };
    attempt('finished inside onwrite', () => [h.writeBuffer(i, Buffer.from('a')), base(), named(i.getAsyncId()), logged()]);
    functions(h);
    logged();
    await tick();
    told();
  }

  // The reads.
  const reads = [];
  const r = functions(new JSStream());
  attempt('readBuffer with no onread', () => r.bytesRead);
  r.onread = function(buffer) { reads.push([this === r, buffer, base(), where()]); };
  told();
  attempt('readBuffer', () => [r.readBuffer(Buffer.from('some bytes')), r.bytesRead, reads.splice(0)]);
  attempt(' empty', () => [r.readBuffer(Buffer.alloc(0)), r.bytesRead, reads.splice(0)]);
  attempt(' a view', () => [r.readBuffer(new Uint16Array([0x6161, 0x6262]).subarray(1)), r.bytesRead, reads.splice(0)]);
  attempt(' a DataView', () => [r.readBuffer(new DataView(new ArrayBuffer(2))), r.bytesRead, reads.splice(0)]);
  attempt(' emitEOF', () => [r.emitEOF(), r.bytesRead, reads.splice(0)]);
  attempt(' again', () => [r.emitEOF(), r.readBuffer(Buffer.from('z')), r.bytesRead, reads.splice(0)]);
  {
    const large = Buffer.alloc(200000, 'q');
    r.onread = (buffer) => { reads.push(buffer.byteLength); };
    r.readBuffer(large);
    out(' large', reads.splice(0), r.bytesRead);
  }
  out(' told', told());
  // Into the user's buffer.
  const mine = Buffer.alloc(4);
  let next;
  r.onread = function(...args) { reads.push([args.length, args[0], base(), mine.toString('latin1')]); return next; };
  attempt('useUserBuffer', () => r.useUserBuffer(mine));
  attempt(' readBuffer', () => [r.readBuffer(Buffer.from('0123456789')), r.bytesRead, reads.splice(0)]);
  const other = Buffer.alloc(20);
  next = other;
  attempt(' another', () => [r.readBuffer(Buffer.from('abcdefgh')), reads.splice(0), other.toString('latin1', 0, 5)]);
  attempt(' emitEOF', () => [(next = undefined, r.emitEOF()), reads.splice(0)]);
  told();

  // Its async resource.
  attempt('asyncReset', () => { const before = r.getAsyncId(); const o = {}; r.asyncReset(o); return [r.getAsyncId() > before, r[resource_symbol] === o, told()]; });
  // A libuv stream's methods are not a stream in JavaScript's, nor the other way about.
  const pipe = new Pipe(PipeConstants.SOCKET);
  for (const name of ['readStart', 'readStop', 'writeBuffer', 'shutdown', 'useUserBuffer']) {
    attempt(`${name} of a pipe`, () => JSStream.prototype[name].call(pipe, new WriteWrap(), Buffer.alloc(1)));
    attempt(`${name} of a JSStream`, () => pipe[name].call(r, new WriteWrap(), Buffer.alloc(1)));
  }
  for (const name of ['finishWrite', 'finishShutdown', 'readBuffer', 'emitEOF']) attempt(`${name} of a pipe`, () => JSStream.prototype[name].call(pipe, new WriteWrap(), 0));
  for (const key of ['fd', 'bytesRead', 'bytesWritten', '_externalStream', 'onread']) {
    attempt(`${key} of a pipe`, () => typeof Object.getOwnPropertyDescriptor(JSStream.prototype, key).get.call(pipe));
  }
  pipe.close();
}

main().then(() => { console.log(lines.join('\n')); }, (e) => { console.log(lines.join('\n')); console.log('FAILED', e.stack); process.exitCode = 1; });
