// What internalBinding('tcp_wrap') gives, printed so that two runtimes' outputs can be compared: the binding's shape,
// a handle's life as a server, a connection and a client, what onconnection and a request's oncomplete get, reads and
// writes over it, its addresses and options, a reset, the answers of a handle that is closing and closed, the async
// hooks of handles and requests, the active-resource lists, and net and http over it.
// Run with --expose-internals.
'use strict';
const { internalBinding } = require('internal/test/binding');
const async_hooks = require('async_hooks');
const http = require('http');
const net = require('net');

const binding = internalBinding('tcp_wrap');
const { TCP, TCPConnectWrap, constants } = binding;
const { Pipe } = internalBinding('pipe_wrap');
const { WriteWrap, ShutdownWrap, kReadBytesOrError, kBytesWritten, kLastWriteWasAsync, streamBaseState } = internalBinding('stream_wrap');
const { Providers } = internalBinding('async_wrap');
const { async_id_symbol, trigger_async_id_symbol, owner_symbol } = internalBinding('symbols');

const lines = [];
const out = (...a) => lines.push(a.map((x) => typeof x === 'string' ? x : show(x)).join(' '));
function show(v) {
  if (typeof v === 'function') return `[function ${v.name}]`;
  if (Buffer.isBuffer(v)) return `<Buffer ${v.toString('hex')}>`;
  if (v instanceof Error) return `${v.name}: ${v.message}${v.code ? ` [${v.code}]` : ''}`;
  if (v === undefined) return 'undefined';
  try { return JSON.stringify(v, (key, value) => (value === undefined ? 'undefined' : value)); } catch { return String(v); }
}
function attempt(label, f) {
  try { out(label, '->', f()); } catch (e) { out(label, 'throws', e); }
}
const desc = (o, k) => {
  const x = Object.getOwnPropertyDescriptor(o, k);
  const flags = `${x.writable ? 'w' : ''}${x.enumerable ? 'e' : ''}${x.configurable ? 'c' : ''}`;
  if (!('value' in x)) return `get:${typeof x.get}:set:${typeof x.set}:${flags}`;
  const v = x.value;
  return `${v === null ? 'null' : typeof v}:${flags}${typeof v === 'function' ? `:${v.name}/${v.length}` : typeof v === 'number' || typeof v === 'boolean' ? `=${v}` : ''}`;
};
const keys = (o) => Reflect.ownKeys(o).map((k) => `${String(k)}(${desc(o, k)})`).join(' ');
// An object's own keys, but for the two ids that Edge.js's async hooks keep on a resource.
const own = (o) => Reflect.ownKeys(o).filter((k) => k !== async_id_symbol && k !== trigger_async_id_symbol).map(String);
const ownKeys = (o) => Reflect.ownKeys(o).filter((k) => k !== async_id_symbol && k !== trigger_async_id_symbol).map((k) => `${String(k)}(${desc(o, k)})`).join(' ');
const tick = () => new Promise((resolve) => setImmediate(resolve));
const later = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};
// The active resources that are TCP handles or their requests, but for those there were at the start.
let activeAtFirst = [];
const activeNow = () => process.getActiveResourcesInfo().filter((name) => /TCP|Connect/.test(name)).sort();
const active = () => {
  const names = activeNow();
  for (const name of activeAtFirst) {
    if (names.includes(name)) names.splice(names.indexOf(name), 1);
  }
  return names;
};

async function main() {
  // The shape.
  out('binding', keys(binding));
  out('constants', keys(constants), Object.getPrototypeOf(constants) === Object.prototype);
  for (let p = TCP.prototype, i = 0; p !== Object.prototype; p = Object.getPrototypeOf(p), i++) {
    out('TCP chain', i, p.constructor.name, keys(p));
  }
  for (let p = TCPConnectWrap.prototype, i = 0; p !== Object.prototype; p = Object.getPrototypeOf(p), i++) {
    out('TCPConnectWrap chain', i, p.constructor.name, keys(p));
  }
  out('TCP', TCP.name, TCP.length, Object.getPrototypeOf(TCP) === Function.prototype, ['length', 'name', 'prototype'].map((key) => desc(TCP, key)));
  out('TCPConnectWrap', TCPConnectWrap.name, TCPConnectWrap.length, Object.getPrototypeOf(TCPConnectWrap) === Function.prototype,
      ['length', 'name', 'prototype'].map((key) => desc(TCPConnectWrap, key)));
  const streamWrap = Object.getPrototypeOf(TCP.prototype);
  const asyncWrap = Object.getPrototypeOf(Object.getPrototypeOf(streamWrap));
  out('shared with Pipe', streamWrap === Object.getPrototypeOf(Pipe.prototype), 'and the request', Object.getPrototypeOf(TCPConnectWrap.prototype) === asyncWrap);
  out('providers', Providers.TCPWRAP, Providers.TCPSERVERWRAP, Providers.TCPCONNECTWRAP);

  out('process streams', [process.stdin, process.stdout, process.stderr].length);
  activeAtFirst = activeNow();

  // The hooks, from here on.
  const events = [];
  const ids = [];
  const named = (id) => (ids.includes(id) ? `#${ids.indexOf(id)}` : id === -1 ? -1 : 'another');
  const hook = async_hooks.createHook({
    init(id, type, trigger, resource) {
      if (!/^TCP|^WRITEWRAP$|^SHUTDOWNWRAP$/.test(type)) return;
      ids.push(id);
      events.push(`init ${type} ${named(id)} by ${trigger === async_hooks.executionAsyncId() ? 'here' : named(trigger)} ${resource.constructor.name}`);
    },
    before(id) { if (ids.includes(id)) events.push(`before ${named(id)}`); },
    after(id) { if (ids.includes(id)) events.push(`after ${named(id)}`); },
    destroy(id) { if (ids.includes(id)) events.push(`destroy ${named(id)}`); },
  }).enable();
  const told = () => events.splice(0);

  // A handle of each kind, fresh.
  for (const type of [constants.SOCKET, constants.SERVER]) {
    const tcp = new TCP(type);
    out('new TCP', type, ownKeys(tcp), Object.getPrototypeOf(tcp) === TCP.prototype, tcp.getProviderType(), tcp.fd, tcp.hasRef(),
        tcp.writeQueueSize, tcp.bytesRead, tcp.bytesWritten, typeof tcp._externalStream, tcp.onread, tcp.isStreamBase, tcp[owner_symbol],
        tcp.getAsyncId() === ids.at(-1), told());
    out('with no socket', tcp.getsockname({}), tcp.getpeername({}), tcp.setNoDelay(true), tcp.setKeepAlive(1, 5), tcp.setKeepAlive(1, 0), tcp.readStart(), tcp.readStop());
    const closed = later();
    tcp.close(closed.resolve);
    await closed.promise;
  }
  await tick();
  out('their ends', told());
  const idle = new TCPConnectWrap();
  out('new TCPConnectWrap', own(idle), idle.getAsyncId(), idle.getProviderType(), Object.getPrototypeOf(idle) === TCPConnectWrap.prototype, told());
  attempt('its asyncReset', () => idle.asyncReset({}));
  out('after it', idle.getAsyncId(), idle.getProviderType(), told());

  // A server.
  const server = new TCP(constants.SERVER);
  out('server', own(server), told());
  out('bind', server.bind('127.0.0.1', 0), 'again', server.bind('127.0.0.1', 0), 'listen', server.listen(8), 'again', server.listen(8), 'fd', server.fd > 2);
  const address = {};
  out('getsockname', server.getsockname(address), Object.keys(address), address.address, address.family, typeof address.port, address.port > 0,
      'getpeername', server.getpeername(address));
  const port = address.port;
  out('a server\'s stream', server.readStart(), server.readStop(), server.writeQueueSize, server.hasRef(), server.unref(), server.hasRef(), server.ref(), server.hasRef());
  out('active', active());

  // A connection.
  const arrived = later();
  server.onconnection = function(status, handle) {
    arrived.resolve({ self: this === server, status, handle, count: arguments.length, inside: async_hooks.executionAsyncId() === server.getAsyncId() });
  };
  const client = new TCP(constants.SOCKET);
  const request = new TCPConnectWrap();
  const completed = later();
  request.oncomplete = function(status, handle, req, readable, writable) {
    completed.resolve([this === request, status, handle === client, req === request, readable, writable, arguments.length,
                       request.getAsyncId() > 0, request.getProviderType(), async_hooks.executionAsyncId() === request.getAsyncId(),
                       async_hooks.triggerAsyncId() === client.getAsyncId()]);
  };
  out('client', own(client), told());
  out('connect', client.connect(request, '127.0.0.1', port), own(request), request.getAsyncId() === ids.at(-1), request.getProviderType(), told());
  out('a second request while one is made', client.connect(new TCPConnectWrap(), '127.0.0.1', port), told());
  out('active with a request', active());
  const [arrival, completion] = await Promise.all([arrived.promise, completed.promise]);
  const peer = arrival.handle;
  out('onconnection', arrival.self, arrival.status, arrival.count, arrival.inside, peer.constructor.name, ownKeys(peer),
      Object.getPrototypeOf(peer) === TCP.prototype, peer.getProviderType(), peer.fd > 2);
  out('oncomplete', completion);
  await tick();
  out('the request after', request.getAsyncId(), request.getProviderType(), own(request), active(), told().sort());

  // The addresses of the two ends, and their options.
  const names = { client: {}, clientPeer: {}, peer: {}, peerPeer: {} };
  out('names', client.getsockname(names.client), client.getpeername(names.clientPeer), peer.getsockname(names.peer), peer.getpeername(names.peerPeer),
      names.clientPeer.port === port, names.peer.port === port, names.peerPeer.port === names.client.port, names.clientPeer.address, names.clientPeer.family,
      Object.keys(names.peerPeer));
  const filled = { address: 'was', family: 'was', port: 'was', other: 'kept' };
  out('into an object with more', client.getpeername(filled), filled.address, filled.family, filled.port === port, filled.other);
  const into = function() {};
  out('into a function', client.getsockname(into), into.address, into.family);
  out('options', client.setNoDelay(true), client.setNoDelay(false), client.setNoDelay(), client.setNoDelay(1), client.setNoDelay('yes'),
      client.setKeepAlive(1, 3), client.setKeepAlive(true, 1), client.setKeepAlive('1', 2), client.setKeepAlive(0), client.setKeepAlive(0, 0),
      client.setKeepAlive(1, 0), client.setKeepAlive(1, 1.9), client.setKeepAlive({ valueOf() { return 1; } }, 4));
  attempt('setKeepAlive that throws', () => client.setKeepAlive({ valueOf() { throw new RangeError('no flag'); } }, 1));
  out('a connected handle', client.listen(1), client.bind('127.0.0.1', 0), client.bind6('::1', 0), client.open(999), client.open(-1));

  // Bytes over it.
  const got = [];
  let read = later();
  peer.onread = function(buffer) {
    got.push([this === peer, streamBaseState[kReadBytesOrError], buffer ? Buffer.from(buffer).toString() : buffer]);
    read.resolve();
  };
  out('readStart', peer.readStart(), peer.reading, 'again', peer.readStart());
  const write = new WriteWrap();
  write.oncomplete = () => out('a write that was done at once completes later: unexpected');
  out('writeUtf8String', client.writeUtf8String(write, 'over the socket'), streamBaseState[kBytesWritten], streamBaseState[kLastWriteWasAsync],
      client.bytesWritten, own(write));
  await read.promise;
  out('read', got.splice(0), peer.bytesRead, told());
  read = later();
  const second = new WriteWrap();
  out('writeBuffer with a handle that no TCP socket sends', peer.writeBuffer(second, Buffer.from('back'), server), streamBaseState[kBytesWritten], own(second));
  client.onread = function(buffer) {
    got.push([this === client, streamBaseState[kReadBytesOrError], buffer ? Buffer.from(buffer).toString() : buffer]);
    read.resolve();
  };
  out('the client reads', client.readStart());
  await read.promise;
  out('read', got.splice(0), client.bytesRead, client.readStop(), told());
  read = later();
  const several = new WriteWrap();
  out('writev', client.writev(several, [Buffer.from('a'), Buffer.from('bc')], true), streamBaseState[kBytesWritten], client.bytesWritten);
  await read.promise;
  out('read', got.splice(0), peer.bytesRead);

  // The end of one side.
  read = later();
  const shut = new ShutdownWrap();
  const shutDown = later();
  shut.oncomplete = function(status) { shutDown.resolve([this === shut, status, arguments.length]); };
  out('shutdown', client.shutdown(shut), told());
  out('shutdown\'s oncomplete', await shutDown.promise);
  await read.promise;
  out('the end read', got.splice(0), peer.reading);
  await tick();
  out('its hooks', told());

  // Closing, in the callback, and after it.
  const state = (tcp) => [tcp.bind('127.0.0.1', 0), tcp.bind6('::1', 0), tcp.listen(1), tcp.open(999), tcp.getsockname({}), tcp.getpeername({}),
                          tcp.setNoDelay(true), tcp.setKeepAlive(1, 1), tcp.fd > 2 ? 'a descriptor' : tcp.fd, tcp.getAsyncId() > 0,
                          tcp.getProviderType(), tcp.hasRef(), tcp.reading];
  const closed = later();
  out('open', state(client));
  client.close(function() { closed.resolve([this === client, arguments.length, state(client), client.reset()]); });
  out('closing', state(client), client.reset());
  out('in the callback', await closed.promise);
  await tick();
  out('gone', state(client), client.reset(), client.connect(new TCPConnectWrap(), '127.0.0.1', port), client.connect6(new TCPConnectWrap(), '::1', port),
      client.readStart(), client.close(), ownKeys(client), told());

  // A reset: the other end reads the error.
  const second2 = new TCP(constants.SOCKET);
  const again = new TCPConnectWrap();
  const connected = later();
  const accepted = later();
  again.oncomplete = (status) => connected.resolve(status);
  server.onconnection = (status, handle) => accepted.resolve(handle);
  out('connect again', second2.connect(again, '127.0.0.1', port), await connected.promise);
  const other = await accepted.promise;
  read = later();
  second2.onread = function(buffer) {
    got.push([streamBaseState[kReadBytesOrError], buffer]);
    read.resolve();
  };
  out('the client reads', second2.readStart());
  const wasReset = later();
  out('reset', other.reset(function() { wasReset.resolve([this === other, arguments.length, other.reset(), other.getAsyncId() > 0]); }), 'again', other.reset(),
      other.close(() => out('a close after a reset: unexpected')), state(other));
  out('reset\'s callback', await wasReset.promise);
  await read.promise;
  out('the reset read', got.splice(0));
  await tick();
  out('after the reset', other.reset(), other.getAsyncId(), other.getProviderType());
  const others = later();
  second2.close(() => peer.close(() => server.close(others.resolve)));
  await others.promise;
  await tick();
  told();
  out('all closed', active());

  // Connections that cannot be.
  const nowhere = new TCP(constants.SOCKET);
  const refused = new TCPConnectWrap();
  const failed = later();
  refused.oncomplete = function(status, handle, req, readable, writable) { failed.resolve([status, handle === nowhere, req === refused, readable, writable]); };
  out('connect to a closed port', nowhere.connect(refused, '127.0.0.1', port), refused.getAsyncId() > 0, told());
  out('its oncomplete', await failed.promise);
  await tick();
  out('its hooks', told());
  nowhere.close();
  const fresh = (f) => {
    const tcp = new TCP(constants.SOCKET);
    let result;
    try { result = f(tcp); } catch (e) { result = show(e); }
    tcp.close();
    return result;
  };
  const noRequest = new TCPConnectWrap();
  out('connect to no address', fresh((tcp) => tcp.connect(noRequest, 'x', 1)), noRequest.getAsyncId(), noRequest.getProviderType(), own(noRequest),
      fresh((tcp) => tcp.connect(new TCPConnectWrap(), '::1', 1)), fresh((tcp) => tcp.connect6(new TCPConnectWrap(), '127.0.0.1', 1)),
      fresh((tcp) => tcp.connect(new TCPConnectWrap(), '', 1)), fresh((tcp) => tcp.connect(new TCPConnectWrap(), '127.0.0.1\0x', 1)), told());
  const six = new TCP(constants.SOCKET);
  const sixth = new TCPConnectWrap();
  const sixDone = later();
  sixth.oncomplete = (status) => sixDone.resolve(status);
  out('connect6 to a closed port', six.connect6(sixth, '::1', port), await sixDone.promise);
  six.close();
  await tick();
  await tick();
  told();

  // What bind, listen and open make of their arguments.
  out('bind', fresh((tcp) => tcp.bind()), fresh((tcp) => tcp.bind('x', 0)), fresh((tcp) => tcp.bind('127.0.0.1')), fresh((tcp) => tcp.bind('127.0.0.1', 'x')),
      fresh((tcp) => tcp.bind('127.0.0.1', 65536 + 0)), fresh((tcp) => tcp.bind('::1', 0)), fresh((tcp) => tcp.bind(5, 0)),
      fresh((tcp) => tcp.bind({ toString() { return '127.0.0.1'; } }, { valueOf() { return 0; } })),
      fresh((tcp) => tcp.bind('127.0.0.1', 0, constants.UV_TCP_IPV6ONLY)), fresh((tcp) => tcp.bind('127.0.0.1', 0, 'x')), fresh((tcp) => tcp.bind('127.0.0.1', 0, -1)),
      fresh((tcp) => tcp.bind('127.0.0.1', 0, constants.UV_TCP_REUSEPORT)));
  out('bind6', fresh((tcp) => tcp.bind6('::1', 0)), fresh((tcp) => tcp.bind6('127.0.0.1', 0)), fresh((tcp) => tcp.bind6('::', 0, constants.UV_TCP_IPV6ONLY)),
      fresh((tcp) => tcp.bind6('::', 0, constants.UV_TCP_REUSEPORT)), fresh((tcp) => tcp.bind6()));
  out('bind that throws', fresh((tcp) => tcp.bind({ toString() { throw new RangeError('no address'); } }, 0)), fresh((tcp) => tcp.bind(Symbol('s'), 0)),
      fresh((tcp) => tcp.bind('127.0.0.1', { valueOf() { throw new RangeError('no port'); } })), fresh((tcp) => tcp.bind('127.0.0.1', 1n)));
  out('the address bound', fresh((tcp) => { const o = {}; return [tcp.bind('127.0.0.1', 0), tcp.getsockname(o), o.address, o.family, o.port > 0, tcp.getpeername(o)]; }),
      fresh((tcp) => { const o = {}; return [tcp.bind6('::1', 0), tcp.getsockname(o), o.address, o.family, o.port > 0]; }),
      fresh((tcp) => { const o = {}; return [tcp.bind6('::', 0), tcp.getsockname(o), o.address, o.family]; }));
  out('listen', fresh((tcp) => tcp.listen()), fresh((tcp) => tcp.listen('x')), fresh((tcp) => [tcp.bind('127.0.0.1', 0), tcp.listen(-1), tcp.listen({ valueOf() { return 1; } })]));
  out('listen that throws', fresh((tcp) => tcp.listen({ valueOf() { throw new RangeError('no backlog'); } })), fresh((tcp) => tcp.listen(Symbol('s'))));
  out('open', fresh((tcp) => tcp.open(999)), fresh((tcp) => tcp.open(-1)), fresh((tcp) => tcp.open(2 ** 31 + 999)), fresh((tcp) => tcp.open(Infinity)),
      fresh((tcp) => tcp.open({ valueOf() { return 999; } })), fresh((tcp) => tcp.open({ valueOf() { throw new RangeError('no descriptor'); } })));
  out('other receivers', ['open', 'bind', 'listen', 'connect', 'bind6', 'connect6', 'getsockname', 'getpeername', 'setNoDelay', 'setKeepAlive', 'reset'].map((name) => {
    const results = [];
    for (const receiver of [{}, Object.create(TCP.prototype), new TCPConnectWrap()]) {
      try { results.push(TCP.prototype[name].call(receiver, {}, '127.0.0.1', 1)); } catch (e) { results.push(`${e.name}: ${e.message}`); }
    }
    return new Set(results).size === 1 ? results[0] : results;
  }));
  await tick();
  await tick();
  told();

  // A listening handle that is asked to connect, and one that listens while it connects.
  const both = new TCP(constants.SERVER);
  out('a server', both.bind('127.0.0.1', 0), both.listen(1));
  both.onconnection = (status, handle) => handle.close();
  const bothName = {};
  both.getsockname(bothName);
  const out2 = new TCP(constants.SOCKET);
  const toBoth = new TCPConnectWrap();
  const toBothDone = later();
  toBoth.oncomplete = (status) => toBothDone.resolve(status);
  out('connect, then listen', out2.connect(toBoth, '127.0.0.1', bothName.port), out2.listen(1), await toBothDone.promise);
  await tick();
  out2.close();
  both.close();
  await tick();
  await tick();
  told();

  // net over it.
  const netServer = net.createServer({ allowHalfOpen: true });
  const netDone = later();
  netServer.on('connection', (socket) => {
    const chunks = [];
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('end', () => {
      out('net server socket', socket._handle.constructor.name, socket.remoteAddress, socket.remoteFamily, socket.localAddress, socket.localPort === netServer.address().port,
          chunks.join(''), socket.bytesRead, socket.setNoDelay() === socket, socket.setKeepAlive(true, 1000) === socket);
      socket.end('and back');
    });
  });
  await new Promise((resolve) => netServer.listen(0, '127.0.0.1', resolve));
  out('net server', netServer._handle.constructor.name, netServer._handle.getProviderType(), netServer.address().address, netServer.address().family, netServer.address().port > 0);
  const netClient = net.connect(netServer.address().port, '127.0.0.1');
  netClient.setEncoding('utf8');
  let back = '';
  netClient.on('data', (chunk) => { back += chunk; });
  netClient.on('connect', () => {
    out('net client', netClient._handle.constructor.name, netClient._handle.getProviderType(), netClient.remotePort === netServer.address().port, netClient._handle.reading);
    netClient.end('over net');
  });
  netClient.on('close', (hadError) => netDone.resolve(hadError));
  out('net client closed', await netDone.promise, back, netClient.bytesWritten, netClient.bytesRead);
  out('connections', await new Promise((resolve) => netServer.getConnections((error, count) => resolve([error, count]))));

  // A reset through net.
  const resetSeen = later();
  netServer.removeAllListeners('connection');
  netServer.on('connection', (socket) => {
    socket.on('error', (error) => resetSeen.resolve(error.code));
    socket.resume();
  });
  const resetting = net.connect(netServer.address().port, '127.0.0.1');
  const resetClosed = later();
  resetting.on('connect', () => resetting.resetAndDestroy());
  resetting.on('close', (hadError) => resetClosed.resolve(hadError));
  out('resetAndDestroy', await resetClosed.promise, await resetSeen.promise, resetting.destroyed);

  // A refused connection through net, and an address that is none.
  const refusedPort = await new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => { const { port: free } = probe.address(); probe.close(() => resolve(free)); });
  });
  out('net refused', await new Promise((resolve) => net.connect(refusedPort, '127.0.0.1').on('error', (error) => resolve([error.code, error.syscall, error.address, error.port === refusedPort]))));
  await new Promise((resolve) => netServer.close(resolve));

  // http over it.
  const httpServer = http.createServer((request2, response) => {
    response.setHeader('X-Handle', request2.socket._handle.constructor.name);
    response.end(`${request2.method} ${request2.url}`);
  });
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  out('http', await new Promise((resolve) => {
    http.get({ port: httpServer.address().port, host: '127.0.0.1', path: '/over-tcp', agent: false }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => resolve([response.statusCode, response.headers['x-handle'], body]));
    });
  }));
  await new Promise((resolve) => httpServer.close(resolve));

  hook.disable();
  await tick();
  out('at the end', active());
  console.log(lines.join('\n'));
}

main();
