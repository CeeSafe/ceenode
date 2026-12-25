// What internalBinding('udp_wrap') gives, printed so that two runtimes' outputs can be compared: the binding's shape,
// a handle's life, sends at once and sends that wait (in a child with --test-udp-no-try-send), what onmessage gets,
// the async hooks of handles and requests, the active-resource lists, and dgram over it. Run with --expose-internals.
'use strict';
const { internalBinding } = require('internal/test/binding');
const { spawnSync } = require('child_process');
const async_hooks = require('async_hooks');
const dgram = require('dgram');
const binding = internalBinding('udp_wrap');
const { UDP, SendWrap, constants } = binding;

const lines = [];
const out = (...a) => lines.push(a.map((x) => typeof x === 'string' ? x : show(x)).join(' '));
function show(v) {
  if (typeof v === 'bigint') return `${v}n`;
  if (typeof v === 'function') return `[function ${v.name}]`;
  if (Buffer.isBuffer(v)) return `<Buffer ${v.toString('hex')}>`;
  if (v instanceof Error) return `${v.name}: ${v.message}${v.code ? ` [${v.code}]` : ''}`;
  try { return JSON.stringify(v); } catch { return String(v); }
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

if (process.argv[2] === 'waiting') { waiting(); return; }

// The shape.
out('binding', keys(binding));
out('constants', keys(constants), Object.getPrototypeOf(constants) === Object.prototype);
for (let p = UDP.prototype, i = 0; p !== Object.prototype; p = Object.getPrototypeOf(p), i++) {
  out('UDP chain', i, p.constructor.name, keys(p));
}
for (let p = SendWrap.prototype, i = 0; p !== Object.prototype; p = Object.getPrototypeOf(p), i++) {
  out('SendWrap chain', i, p.constructor.name, keys(p));
}
out('UDP', UDP.name, UDP.length, typeof UDP.prototype, Object.getPrototypeOf(UDP) === Function.prototype);
const HandleWrap = Object.getPrototypeOf(UDP.prototype).constructor;
const AsyncWrap = Object.getPrototypeOf(HandleWrap.prototype).constructor;
out('same AsyncWrap', Object.getPrototypeOf(SendWrap.prototype) === AsyncWrap.prototype);
attempt('new HandleWrap', () => Object.getPrototypeOf(new HandleWrap()) === HandleWrap.prototype);
attempt('new AsyncWrap', () => Object.getPrototypeOf(new AsyncWrap()) === AsyncWrap.prototype);

// Methods on other receivers.
const fdGetter = Object.getOwnPropertyDescriptor(UDP.prototype, 'fd').get;
for (const receiver of [{}, new SendWrap(), Object.create(UDP.prototype)]) {
  const name = receiver instanceof SendWrap ? 'sendwrap' : Object.getPrototypeOf(receiver) === UDP.prototype ? 'proto' : 'plain';
  attempt(`fd on ${name}`, () => fdGetter.call(receiver));
  for (const m of ['bind', 'send', 'recvStart', 'recvStop', 'getsockname', 'bufferSize', 'getSendQueueSize', 'setTTL']) {
    attempt(`${m} on ${name}`, () => UDP.prototype[m].call(receiver));
  }
  for (const m of ['close', 'hasRef', 'ref', 'unref']) attempt(`${m} on ${name}`, () => HandleWrap.prototype[m].call(receiver));
  for (const m of ['getAsyncId', 'getProviderType']) attempt(`${m} on ${name}`, () => AsyncWrap.prototype[m].call(receiver));
  attempt(`asyncReset on ${name}`, () => AsyncWrap.prototype.asyncReset.call(receiver, {}));
}

// A handle's life, before any socket.
{
  const u = new UDP();
  out('new: fd', u.fd, 'hasRef', u.hasRef(), 'id', u.getAsyncId() > 0, 'provider', u.getProviderType());
  out('new: queue', u.getSendQueueSize(), u.getSendQueueCount());
  const o = {};
  out('new: getsockname', u.getsockname(o), o, 'getpeername', u.getpeername(o), o);
  out('new: recvStop', u.recvStop(), 'disconnect', u.disconnect());
  out('new: setTTL', u.setTTL(5), 'setBroadcast', u.setBroadcast(1));
  const ctx = {};
  out('new: bufferSize', u.bufferSize(0, true, ctx), ctx);
  u.unref();
  out('unref: hasRef', u.hasRef());
  u.ref();
  out('ref: hasRef', u.hasRef());
  u.close();
}

// Bound, and its options.
const a = new UDP();
out('bind', a.bind('127.0.0.1', 0, 0), 'again', a.bind('127.0.0.1', 0, 0));
out('fd', typeof a.fd, a.fd >= 0);
const aAddress = {};
out('getsockname', a.getsockname(aAddress), aAddress.address, aAddress.family, aAddress.port > 0);
out('getpeername', a.getpeername({}));
out('setTTL', a.setTTL(64), a.setTTL(0), a.setTTL('7'), a.setTTL(300));
out('setMulticastTTL', a.setMulticastTTL(2), a.setMulticastTTL(256));
out('setMulticastLoopback', a.setMulticastLoopback(1), a.setMulticastLoopback(0));
out('setBroadcast', a.setBroadcast(true), a.setBroadcast(0));
out('setMulticastInterface', a.setMulticastInterface('127.0.0.1'), a.setMulticastInterface('nonsense'));
out('addMembership', a.addMembership('224.0.0.114', null), a.dropMembership('224.0.0.114', undefined));
out('addMembership bad', a.addMembership('1.2.3.4', null), a.addMembership('nonsense', '127.0.0.1'));
out('source membership', a.addSourceSpecificMembership('127.0.0.1', '232.1.1.1', null),
    a.dropSourceSpecificMembership('127.0.0.1', '232.1.1.1', undefined),
    a.addSourceSpecificMembership('127.0.0.1', '1.1.1.1', null));
for (const [size, recv] of [[0, true], [0, false], [65536, true], [2 ** 31, true], [2 ** 31 - 1, false]]) {
  const ctx = {};
  const r = a.bufferSize(size, recv, ctx);
  out('bufferSize', size, recv, typeof r, r === undefined ? ctx : r > 0);
}
{
  const ctx = function ctx() {};
  a.bufferSize(2 ** 32 - 1, false, ctx);
  out('bufferSize on a function', ctx.code, ctx.syscall, ctx.errno);
  out('bufferSize on a primitive', a.bufferSize(2 ** 31, true, 5));
}
attempt('getsockname setters', () => {
  const seen = [];
  const target = {};
  for (const k of ['address', 'family', 'port']) {
    Object.defineProperty(target, k, { set(v) { seen.push(k); }, configurable: true });
  }
  return [a.getsockname(target), seen];
});
attempt('getsockname throwing setter', () => {
  const target = {};
  Object.defineProperty(target, 'family', { set() { throw new Error('no family'); } });
  return a.getsockname(target);
});
{
  const b = new UDP();
  out('bind6', b.bind6('::1', 0, constants.UV_UDP_IPV6ONLY));
  const o = {};
  out('bind6 getsockname', b.getsockname(o), o.address, o.family, o.port > 0);
  out('bind6 v4 address', new UDP().bind6('127.0.0.1', 0, 0), 'bind v6 address', new UDP().bind('::1', 0, 0));
  out('bind bad', new UDP().bind('nonsense', 0, 0), new UDP().bind('127.0.0.1', 65536 + 1, 0) === 0);
  out('bind conversions', new UDP().bind({ toString: () => '127.0.0.1' }, { valueOf: () => 0 }, '0'));
  attempt('bind throwing toString', () => new UDP().bind({ toString() { throw new Error('no text'); } }, 0, 0));
  attempt('bind throwing valueOf', () => new UDP().bind('127.0.0.1', { valueOf() { throw new Error('no port'); } }, 0));
  b.close();
}

// Sends at once, to itself, and what onmessage gets.
const aPort = aAddress.port;
const got = [];
a.onmessage = function(nread, handle, buf, rinfo) {
  got.push({ nread, same: handle === a, self: this === a, buf: Buffer.isBuffer(buf) ? buf.toString('latin1') : buf,
             length: buf && buf.length, own: buf && buf.buffer.byteLength === buf.length && buf.byteOffset === 0,
             rinfo: rinfo && { ...rinfo, port: rinfo.port === aPort } });
};
out('recvStart', a.recvStart(), 'again', a.recvStart());
const plainReq = {};
out('send one', a.send(plainReq, [Buffer.from('hello')], 1, aPort, '127.0.0.1', false));
out('send chunks', a.send(new SendWrap(), [Buffer.from('ab'), new Uint8Array([99, 100]), new DataView(new Uint8Array([101, 102]).buffer)],
                          3, aPort, '127.0.0.1', true));
out('send fewer', a.send(new SendWrap(), [Buffer.from('xy'), Buffer.from('zz')], 1, aPort, '127.0.0.1', false));
out('send empty', a.send(new SendWrap(), [], 0, aPort, '127.0.0.1', false));
out('send empty chunk', a.send(new SendWrap(), [Buffer.alloc(0)], 1, aPort, '127.0.0.1', false));
out('send sliced', a.send(new SendWrap(), [Buffer.from('0123456789').subarray(3, 6)], 1, aPort, '127.0.0.1', false));
out('send port wraps', a.send(new SendWrap(), [Buffer.from('wrap')], 1, aPort + 65536, '127.0.0.1', false));
out('send bad address', a.send(new SendWrap(), [Buffer.from('x')], 1, aPort, 'nonsense', false));
out('send v6 address', a.send(new SendWrap(), [Buffer.from('x')], 1, aPort, '::1', false));
out('send6 to v4', a.send6(new SendWrap(), [Buffer.from('x')], 1, aPort, '127.0.0.1', false));
out('send big', a.send(new SendWrap(), [Buffer.alloc(70000)], 1, aPort, '127.0.0.1', false));
out('plain req', keys(plainReq));
{
  const list = [Buffer.from('get')];
  let reads = 0;
  Object.defineProperty(list, 1, { get() { reads++; return Buffer.from('ter'); }, enumerable: true });
  out('send getter', a.send(new SendWrap(), list, 2, aPort, '127.0.0.1', false), 'reads', reads);
}

// Connected.
const c = new UDP();
out('connect', c.connect('127.0.0.1', aPort), 'again', c.connect('127.0.0.1', aPort));
{
  const o = {};
  out('connected peer', c.getpeername(o), o.address, o.family, o.port === aPort);
  out('connected send', c.send(new SendWrap(), [Buffer.from('conn')], 1, false));
  out('connected sendto', c.send(new SendWrap(), [Buffer.from('to')], 1, aPort, '127.0.0.1', false));
  out('disconnect', c.disconnect(), 'again', c.disconnect(), 'peer', c.getpeername({}));
  out('disconnected send', c.send(new SendWrap(), [Buffer.from('x')], 1, false));
  out('connect bad', c.connect('nonsense', 1), c.connect6('127.0.0.1', 1));
}

setTimeout(afterSends, 200);

function afterSends() {
  got.sort((x, y) => (x.buf < y.buf ? -1 : x.buf > y.buf ? 1 : 0));
  for (const g of got) out('message', g);
  out('recvStop', a.recvStop(), 'again', a.recvStop());
  closing();
}

// Closing, and after.
function closing() {
  const u = new UDP();
  u.bind('127.0.0.1', 0, 0);
  const id = u.getAsyncId();
  const order = [];
  u.close(function(...args) {
    order.push(`onclose this:${this === u} args:${args.length}`);
    order.push(`in onclose: hasRef ${u.hasRef()} fd ${u.fd} id ${u.getAsyncId() === id} provider ${u.getProviderType()}`);
    setImmediate(afterClose);
  });
  u.close(() => order.push('second close callback'));
  out('closing: fd', u.fd, 'hasRef', u.hasRef(), 'id', u.getAsyncId() === id, 'provider', u.getProviderType());
  out('closing: send', u.send(new SendWrap(), [Buffer.from('x')], 1, aPort, '127.0.0.1', false));
  out('closing: recvStart', u.recvStart(), 'recvStop', u.recvStop());
  out('closing: queue', u.getSendQueueSize(), u.getSendQueueCount());
  u.unref();
  out('closing: unref hasRef', u.hasRef());
  function afterClose() {
    for (const o of order) out(o);
    out('closed: fd', u.fd, 'hasRef', u.hasRef(), 'id', u.getAsyncId(), 'provider', u.getProviderType(), 'close', u.close());
    out('closed: bind', u.bind('127.0.0.1', 0, 0), 'send', u.send(new SendWrap(), [Buffer.from('x')], 1, aPort, '127.0.0.1', false));
    out('closed: getsockname', u.getsockname({}), 'queue', u.getSendQueueSize(), u.getSendQueueCount());
    out('closed: setTTL', u.setTTL(1), 'bufferSize', u.bufferSize(0, true, {}), 'ref', u.ref(), u.unref());
    waitingChild();
  }
}

// Sends that wait, in a child, since --test-udp-no-try-send is a process flag.
function waitingChild() {
  const r = spawnSync(process.execPath, ['--expose-internals', '--no-warnings', '--test-udp-no-try-send', __filename, 'waiting'],
                      { encoding: 'utf8', env: process.env });
  out('child status', r.status, r.signal);
  for (const line of r.stdout.split('\n').filter(Boolean)) out('child', line);
  if (r.stderr) out('child stderr', r.stderr.split('\n').filter((l) => l && !l.startsWith('(node:')).slice(0, 5));
  hooksAndLists();
}

function waiting() {
  const say = (...a) => console.log(a.map((x) => typeof x === 'string' ? x : show(x)).join(' '));
  const events = [];
  const types = new Map();
  async_hooks.createHook({
    init(id, type, trigger) { if (type.startsWith('UDP')) { types.set(id, type); events.push(`init ${type} trigger:${trigger}`); } },
    before(id) { if (types.has(id)) events.push(`before ${types.get(id)}`); },
    after(id) { if (types.has(id)) events.push(`after ${types.get(id)}`); },
  }).enable();
  const u = new UDP();
  const uid = u.getAsyncId();
  u.bind('127.0.0.1', 0, 0);
  const o = {};
  u.getsockname(o);
  const port = o.port;
  const req = new SendWrap();
  const seen = [];
  req.oncomplete = function(status, size) {
    seen.push(`oncomplete this:${this === req} status:${status} size:${size} id:${req.getAsyncId() > 0} ` +
              `provider:${req.getProviderType()} exec:${async_hooks.executionAsyncId() === req.getAsyncId()} ` +
              `active:${process.getActiveResourcesInfo().filter((x) => x === 'SendWrap').length}`);
  };
  say('send waits', u.send(req, [Buffer.from('abc'), Buffer.from('de')], 2, port, '127.0.0.1', true));
  say('req', req.getAsyncId() > 0, req.getProviderType(), 'trigger is the handle', events.includes(`init UDPSENDWRAP trigger:${uid}`));
  say('queue', u.getSendQueueSize(), u.getSendQueueCount());
  say('active', process.getActiveResourcesInfo().filter((x) => x === 'SendWrap' || x === 'UDPWrap'));
  const quiet = new SendWrap();
  quiet.oncomplete = () => seen.push('quiet oncomplete');
  say('send no callback', u.send(quiet, [Buffer.from('q')], 1, port, '127.0.0.1', false));
  const thrower = new SendWrap();
  thrower.oncomplete = () => { throw new Error('from oncomplete'); };
  u.send(thrower, [Buffer.from('t')], 1, port, '127.0.0.1', true);
  const getter = new SendWrap();
  Object.defineProperty(getter, 'oncomplete', { get() { throw new Error('from the getter'); } });
  u.send(getter, [Buffer.from('g')], 1, port, '127.0.0.1', true);
  const errors = [];
  process.on('uncaughtException', (e) => errors.push(e.message));
  u.onmessage = (nread, handle, buf) => seen.push(`message ${nread} ${buf && buf.toString()}`);
  u.recvStart();
  setTimeout(() => {
    say('after', req.getAsyncId(), req.getProviderType(), 'quiet', quiet.getAsyncId());
    for (const s of seen.sort()) say(s);
    say('uncaught', errors.sort());
    // A close with sends waiting: their callbacks come first, then the close's.
    const v = new UDP();
    v.bind('127.0.0.1', 0, 0);
    const order = [];
    for (let i = 0; i < 3; i++) {
      const r = new SendWrap();
      r.oncomplete = (status) => order.push(`send ${i} ${status === 0 || status === -125 ? 'done' : status}`);
      v.send(r, [Buffer.from('c')], 1, port, '127.0.0.1', true);
    }
    v.close(() => {
      order.push('closed');
      say('close order', order);
      u.close();
      setImmediate(() => say('events', events.filter((e) => !e.startsWith('init'))));
    });
  }, 200);
}

// Async hooks of handles, the active lists, and process._getActiveHandles().
function hooksAndLists() {
  const events = [];
  const destroys = [];
  const types = new Map();
  const hook = async_hooks.createHook({
    init(id, type, trigger, resource) {
      if (type.startsWith('UDP')) { types.set(id, type); events.push(`init ${type} resource:${resource.constructor.name}`); }
    },
    before(id) { if (types.has(id)) events.push(`before ${types.get(id)}`); },
    after(id) { if (types.has(id)) events.push(`after ${types.get(id)}`); },
    destroy(id) { if (types.has(id)) destroys.push(types.get(id)); },
  }).enable();
  const count = (name) => process.getActiveResourcesInfo().filter((x) => x === name).length;
  const before = count('UDPWrap');
  const u = new UDP();
  out('active after new', count('UDPWrap') - before);
  u.unref();
  out('active after unref', count('UDPWrap') - before, 'handles', process._getActiveHandles().includes(u));
  u.ref();
  out('active after ref', count('UDPWrap') - before, 'handles', process._getActiveHandles().includes(u));
  const resource = { name: 'reset' };
  const oldId = u.getAsyncId();
  attempt('asyncReset', () => u.asyncReset(resource));
  out('asyncReset id', u.getAsyncId() > oldId, 'provider', u.getProviderType());
  u.bind('127.0.0.1', 0, 0);
  const o = {};
  u.getsockname(o);
  u.onmessage = function() {
    events.push(`onmessage exec is the handle's:${async_hooks.executionAsyncId() === u.getAsyncId()}`);
    events.push(`resource:${async_hooks.executionAsyncResource() === resource}`);
    u.close(() => {
      events.push('onclose');
      out('active after close', count('UDPWrap') - before);
      setTimeout(() => {
        hook.disable();
        for (const e of events) out(e);
        out('destroys', destroys.sort());
        dgramApi();
      }, 100);
    });
  };
  u.recvStart();
  u.send(new SendWrap(), [Buffer.from('hook')], 1, o.port, '127.0.0.1', false);
  out('active while closing?', count('UDPWrap') - before);
}

// dgram over it.
function dgramApi() {
  const s = dgram.createSocket('udp4');
  const before = process.getActiveResourcesInfo().filter((x) => x === 'UDPWrap').length;
  s.on('error', (e) => out('dgram error', e));
  s.bind(0, '127.0.0.1', () => {
    const { address, family, port } = s.address();
    out('dgram bound', address, family, port > 0);
    out('dgram handles', process._getActiveHandles().includes(s), 'info', process.getActiveResourcesInfo().filter((x) => x === 'UDPWrap').length - before);
    s.setTTL(10);
    s.setBroadcast(true);
    s.setMulticastTTL(3);
    s.setMulticastLoopback(true);
    out('dgram buffer sizes', s.getRecvBufferSize() > 0, s.getSendBufferSize() > 0);
    attempt('dgram setRecvBufferSize bad', () => s.setRecvBufferSize(-1));
    attempt('dgram setTTL bad', () => s.setTTL(1000));
    attempt('dgram setMulticastInterface', () => s.setMulticastInterface('nonsense'));
    out('dgram queue', s.getSendQueueSize(), s.getSendQueueCount());
    const messages = [];
    s.on('message', (msg, rinfo) => {
      messages.push(`${msg.toString()} ${rinfo.address} ${rinfo.family} ${rinfo.size} ${rinfo.port === port}`);
      if (messages.length === 3) {
        for (const m of messages.sort()) out('dgram message', m);
        connected(port, () => s.close(() => { out('dgram closed'); attempt('dgram send after close', () => s.send('x', port)); v6(); }));
      }
    });
    s.send('first', port, '127.0.0.1', (err, bytes) => out('dgram sent', err, bytes));
    s.send(['sec', Buffer.from('ond')], port, 'localhost', (err, bytes) => out('dgram sent list', err, bytes));
    s.send(Buffer.from('xthirdx'), 1, 5, port, '127.0.0.1');
  });
}

function connected(port, then) {
  const c = dgram.createSocket('udp4');
  c.connect(port, '127.0.0.1', () => {
    out('dgram remote', c.remoteAddress().port === port, c.remoteAddress().family);
    c.send('via connect', (err, bytes) => {
      out('dgram connected sent', err, bytes);
      c.disconnect();
      attempt('dgram remote after disconnect', () => c.remoteAddress());
      c.close(then);
    });
  });
}

function v6() {
  const s = dgram.createSocket({ type: 'udp6', ipv6Only: true });
  s.on('error', (e) => { out('v6 error', e.code); s.close(); end(); });
  s.bind(0, '::1', () => {
    const { port, family, address } = s.address();
    out('v6 bound', address, family);
    s.on('message', (msg, rinfo) => {
      out('v6 message', msg.toString(), rinfo.address, rinfo.family, rinfo.port === port);
      s.close(end);
    });
    s.send('six', port, '::1');
  });
}

function end() {
  a.close();
  c.close();
  setImmediate(() => { for (const l of lines) console.log(l); });
}
