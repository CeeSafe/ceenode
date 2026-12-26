// What internalBinding('pipe_wrap') gives, printed so that two runtimes' outputs can be compared: the binding's shape,
// a pipe's life as a server, a connection and a client, what onconnection and a request's oncomplete get, reads and
// writes over it, the answers of a pipe that is closing and closed, the async hooks of handles and requests, the
// active-resource lists, net and child processes over it, and handles sent over a child's IPC channel both ways.
// Run with --expose-internals.
'use strict';
const { internalBinding } = require('internal/test/binding');
const async_hooks = require('async_hooks');
const child_process = require('child_process');
const dgram = require('dgram');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

if (process.argv[2] === 'child') { child(); return; }

const binding = internalBinding('pipe_wrap');
const { Pipe, PipeConnectWrap, constants } = binding;
const { TTY } = internalBinding('tty_wrap');
const { WriteWrap, ShutdownWrap, kReadBytesOrError, kBytesWritten, kLastWriteWasAsync, streamBaseState } = internalBinding('stream_wrap');
const { Providers } = internalBinding('async_wrap');
const { async_id_symbol, trigger_async_id_symbol } = internalBinding('symbols');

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
  if (!('value' in x)) return `get:${typeof x.get}:${JSON.stringify(x.get.name)}:set:${typeof x.set}:${flags}`;
  const v = x.value;
  return `${typeof v}:${flags}${typeof v === 'function' ? `:${v.name}/${v.length}` : typeof v === 'number' ? `=${v}` : ''}`;
};
const keys = (o) => Reflect.ownKeys(o).map((k) => `${String(k)}(${desc(o, k)})`).join(' ');
// An object's own keys, but for the two ids that Edge.js's async hooks keep on a resource.
const own = (o) => Reflect.ownKeys(o).filter((k) => k !== async_id_symbol && k !== trigger_async_id_symbol).map(String);
const tick = () => new Promise((resolve) => setImmediate(resolve));
const later = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};
const mode = (file) => (fs.statSync(file).mode & 0o777).toString(8);
// The active resources that are pipes or their requests, but for those there were at the start: the process's own
// streams may be pipes, which Node lists and Edge.js leaves out.
let activeAtFirst = [];
const activeNow = () => process.getActiveResourcesInfo().filter((name) => /Pipe|Connect/.test(name)).sort();
const active = () => {
  const names = activeNow();
  for (const name of activeAtFirst) {
    if (names.includes(name)) names.splice(names.indexOf(name), 1);
  }
  return names;
};

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pipe-dump-'));
  process.chdir(dir);
  const sock = path.join(dir, 's');

  // The shape.
  out('binding', keys(binding));
  out('constants', keys(constants), Object.getPrototypeOf(constants) === Object.prototype);
  for (let p = Pipe.prototype, i = 0; p !== Object.prototype; p = Object.getPrototypeOf(p), i++) {
    out('Pipe chain', i, p.constructor.name, keys(p));
  }
  for (let p = PipeConnectWrap.prototype, i = 0; p !== Object.prototype; p = Object.getPrototypeOf(p), i++) {
    out('PipeConnectWrap chain', i, p.constructor.name, keys(p));
  }
  out('Pipe', Pipe.name, Pipe.length, Object.getPrototypeOf(Pipe) === Function.prototype, ['length', 'name', 'prototype'].map((key) => desc(Pipe, key)));
  out('PipeConnectWrap', PipeConnectWrap.name, PipeConnectWrap.length, Object.getPrototypeOf(PipeConnectWrap) === Function.prototype,
      ['length', 'name', 'prototype'].map((key) => desc(PipeConnectWrap, key)));
  const streamWrap = Object.getPrototypeOf(Pipe.prototype);
  const asyncWrap = Object.getPrototypeOf(Object.getPrototypeOf(streamWrap));
  out('shared with TTY', streamWrap === Object.getPrototypeOf(TTY.prototype), 'and the request', Object.getPrototypeOf(PipeConnectWrap.prototype) === asyncWrap);
  out('providers', Providers.PIPEWRAP, Providers.PIPESERVERWRAP, Providers.PIPECONNECTWRAP);

  // The hooks, from here on. The process's own three streams are made first, out of their sight.
  out('process streams', [process.stdin, process.stdout, process.stderr].length);
  activeAtFirst = activeNow();
  const events = [];
  const ids = [];
  const named = (id) => (ids.includes(id) ? `#${ids.indexOf(id)}` : id === -1 ? -1 : 'another');
  const hook = async_hooks.createHook({
    init(id, type, trigger, resource) {
      if (!/^PIPE|^WRITEWRAP$|^SHUTDOWNWRAP$/.test(type)) return;
      ids.push(id);
      events.push(`init ${type} ${named(id)} by ${trigger === async_hooks.executionAsyncId() ? 'here' : named(trigger)} ${resource.constructor.name}`);
    },
    before(id) { if (ids.includes(id)) events.push(`before ${named(id)}`); },
    after(id) { if (ids.includes(id)) events.push(`after ${named(id)}`); },
    destroy(id) { if (ids.includes(id)) events.push(`destroy ${named(id)}`); },
  }).enable();
  const told = () => events.splice(0);

  // A pipe of each kind, fresh.
  for (const type of [constants.SOCKET, constants.SERVER, constants.IPC]) {
    const pipe = new Pipe(type);
    out('new Pipe', type, own(pipe), Object.getPrototypeOf(pipe) === Pipe.prototype, pipe.getProviderType(), pipe.fd, pipe.hasRef(),
        pipe.writeQueueSize, pipe.bytesRead, pipe.bytesWritten, typeof pipe._externalStream, pipe.onread, pipe.isStreamBase, pipe.reading,
        pipe.getAsyncId() === ids.at(-1), typeof pipe.getsockname, typeof pipe.getpeername, told());
    const closed = later();
    pipe.close(closed.resolve);
    await closed.promise;
  }
  await tick();
  out('their ends', told());
  const idle = new PipeConnectWrap();
  out('new PipeConnectWrap', own(idle), idle.getAsyncId(), idle.getProviderType(), Object.getPrototypeOf(idle) === PipeConnectWrap.prototype, told());
  attempt('its asyncReset', () => idle.asyncReset({}));
  out('after it', idle.getAsyncId(), idle.getProviderType(), told());

  // A server.
  const server = new Pipe(constants.SERVER);
  out('server', own(server), told());
  out('bind', server.bind(sock), 'again', server.bind(sock), 'listen', server.listen(8), 'again', server.listen(8), 'fd', server.fd > 2);
  out('fchmod', mode(sock), server.fchmod(constants.UV_READABLE | constants.UV_WRITABLE), mode(sock), server.fchmod(constants.UV_READABLE),
      server.fchmod(constants.UV_WRITABLE), server.fchmod(0), server.fchmod(4), server.fchmod(-1), mode(sock));
  out('a server\'s stream', server.readStart(), server.readStop(), server.writeQueueSize, server.hasRef(), server.unref(), server.hasRef(), server.ref(), server.hasRef());
  out('active', active());

  // A connection.
  const arrived = later();
  server.onconnection = function(status, handle) {
    arrived.resolve({ self: this === server, status, handle, count: arguments.length, inside: async_hooks.executionAsyncId() === server.getAsyncId() });
  };
  const client = new Pipe(constants.SOCKET);
  const request = new PipeConnectWrap();
  const completed = later();
  request.oncomplete = function(status, handle, req, readable, writable) {
    completed.resolve([this === request, status, handle === client, req === request, readable, writable, arguments.length,
                       request.getAsyncId() > 0, request.getProviderType(), async_hooks.executionAsyncId() === request.getAsyncId(),
                       async_hooks.triggerAsyncId() === client.getAsyncId()]);
  };
  out('client', own(client), told());
  out('connect', client.connect(request, sock), own(request), request.getAsyncId() === ids.at(-1), request.getProviderType(), told());
  out('active with a request', active());
  const [arrival, completion] = await Promise.all([arrived.promise, completed.promise]);
  const peer = arrival.handle;
  out('onconnection', arrival.self, arrival.status, arrival.count, arrival.inside, peer.constructor.name, own(peer),
      Object.getPrototypeOf(peer) === Pipe.prototype, peer.getProviderType(), peer.fd > 2, peer.reading);
  out('oncomplete', completion);
  await tick();
  out('the request after', request.getAsyncId(), request.getProviderType(), own(request), active(), told().sort());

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
  out('writeUtf8String', client.writeUtf8String(write, 'over the pipe'), streamBaseState[kBytesWritten], streamBaseState[kLastWriteWasAsync],
      client.bytesWritten, own(write));
  await read.promise;
  out('read', got.splice(0), peer.bytesRead, told());
  read = later();
  const second = new WriteWrap();
  out('writeBuffer with a handle that no IPC pipe sends', peer.writeBuffer(second, Buffer.from('back'), server), streamBaseState[kBytesWritten], own(second));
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
  const state = (pipe) => [pipe.bind(sock), pipe.listen(1), pipe.fchmod(3), pipe.fd > 2 ? 'a descriptor' : pipe.fd, pipe.getAsyncId() > 0, pipe.getProviderType(), pipe.hasRef()];
  const closed = later();
  out('open', state(client));
  client.close(function() { closed.resolve([this === client, arguments.length, state(client), client.open(999)]); });
  out('closing', state(client));
  out('in the callback', await closed.promise);
  await tick();
  out('gone', state(client), client.open(999), client.connect(new PipeConnectWrap(), sock), client.readStart(), client.close(), told());
  const others = later();
  peer.close(() => server.close(others.resolve));
  await others.promise;
  await tick();
  out('all closed', active(), told());

  // Connections that cannot be.
  const nowhere = new Pipe(constants.SOCKET);
  const refused = new PipeConnectWrap();
  const failed = later();
  refused.oncomplete = function(status, handle, req, readable, writable) { failed.resolve([status, handle === nowhere, req === refused, readable, writable]); };
  out('connect nowhere', nowhere.connect(refused, path.join(dir, 'none')), refused.getAsyncId() > 0);
  out('its oncomplete', await failed.promise);
  const empty = new PipeConnectWrap();
  out('connect to no name', nowhere.connect(empty, ''), empty.getAsyncId(), empty.getProviderType(), own(empty));
  const stale = new PipeConnectWrap();
  const staleDone = later();
  stale.oncomplete = (status) => staleDone.resolve(status);
  fs.writeFileSync(path.join(dir, 'file'), '');
  out('connect to a file', nowhere.connect(stale, path.join(dir, 'file')), await staleDone.promise);
  await tick();
  out('their hooks', told());
  nowhere.close();

  // What bind, listen and open make of their arguments.
  const fresh = (f) => {
    const pipe = new Pipe(constants.SERVER);
    try { return f(pipe); } catch (e) { return show(e); } finally { pipe.close(); }
  };
  out('bind', fresh((pipe) => pipe.bind()), fresh((pipe) => pipe.bind(5)), fresh((pipe) => pipe.bind('')), fresh((pipe) => pipe.bind(path.join(dir, 'none', 'x'))),
      fresh((pipe) => pipe.bind({ toString() { return 'named'; } })), fresh((pipe) => pipe.bind(sock)), fresh((pipe) => pipe.bind('x'.repeat(200))),
      fs.readdirSync(dir).sort());
  out('bind that throws', fresh((pipe) => pipe.bind({ toString() { throw new RangeError('no name'); } })), fresh((pipe) => pipe.bind(Symbol('s'))));
  out('listen', fresh((pipe) => pipe.listen()), fresh((pipe) => pipe.listen('x')), fresh((pipe) => [pipe.bind('l'), pipe.listen(-1), pipe.listen(2 ** 31)]),
      fresh((pipe) => pipe.listen({ valueOf() { throw new RangeError('no backlog'); } })), fresh((pipe) => pipe.listen(1n)));
  out('open', fresh((pipe) => pipe.open(999)), fresh((pipe) => pipe.open(-1)), fresh((pipe) => pipe.open(1.5e10)),
      fresh((pipe) => pipe.open({ valueOf() { throw new RangeError('no fd'); } })));
  const descriptor = fs.openSync('/dev/null', 'r+');
  const opened = new Pipe(constants.SOCKET);
  out('open a descriptor', opened.open(descriptor), opened.fd === descriptor, 'again', opened.open(descriptor));
  const openedClosed = later();
  opened.close(openedClosed.resolve);
  await openedClosed.promise;
  let gone = false;
  try { fs.fstatSync(descriptor); } catch { gone = true; }
  out('closed with the pipe', gone);
  await tick();
  told();
  hook.disable();

  // net over pipes.
  const netServer = net.createServer({ allowHalfOpen: true });
  const listening = later();
  netServer.listen(path.join(dir, 'net'), listening.resolve);
  await listening.promise;
  out('net server', path.basename(netServer.address()), netServer._handle.constructor.name, netServer._handle.getProviderType(), netServer.listening);
  const accepted = later();
  netServer.once('connection', accepted.resolve);
  const socket = net.connect(path.join(dir, 'net'));
  const connected = later();
  socket.once('connect', connected.resolve);
  await connected.promise;
  const inside = await accepted.promise;
  out('net socket', socket._handle.constructor.name, socket.remoteAddress, socket.remotePort, socket.localAddress, socket.address(), socket.readyState,
      inside._handle.constructor.name, inside.remoteAddress, inside.address());
  inside.setEncoding('utf8');
  const heard = later();
  let text = '';
  inside.on('data', (chunk) => { text += chunk; });
  inside.on('end', () => heard.resolve());
  socket.write('one, ');
  socket.write(Buffer.from('two, '));
  socket.cork();
  socket.write('three ');
  socket.write('and four');
  socket.uncork();
  socket.end();
  await heard.promise;
  out('net heard', text, socket.bytesWritten, inside.bytesRead);
  const big = Buffer.alloc(3 * 1024 * 1024, 'p');
  const echoed = later();
  let size = 0;
  socket.on('data', (chunk) => { size += chunk.length; });
  socket.on('end', echoed.resolve);
  inside.end(big);
  await echoed.promise;
  out('net big', size, inside.bytesWritten);
  const netClosed = later();
  netServer.close(netClosed.resolve);
  await netClosed.promise;
  const missing = later();
  net.connect(path.join(dir, 'none')).on('error', missing.resolve);
  const error = await missing.promise;
  out('net to nowhere', error.code, error.syscall, error.errno, path.basename(error.address));
  const taken = later();
  fs.writeFileSync(path.join(dir, 'taken'), '');
  net.createServer().on('error', taken.resolve).listen(path.join(dir, 'taken'));
  const inUse = await taken.promise;
  out('net on a taken path', inUse.code, inUse.syscall, inUse.errno);
  const modes = net.createServer();
  const modesUp = later();
  modes.listen({ path: path.join(dir, 'modes'), readableAll: true, writableAll: true }, modesUp.resolve);
  await modesUp.promise;
  out('net readableAll and writableAll', mode(path.join(dir, 'modes')));
  modes.close();

  // A child's stdio.
  const cat = child_process.spawn('cat', { stdio: ['pipe', 'pipe', 'pipe'] });
  out('stdio', cat.stdin._handle.constructor.name, cat.stdout._handle.constructor.name, cat.stdin._handle.getProviderType(), cat.stdin._handle.fd > 2);
  let catOut = '';
  cat.stdout.setEncoding('utf8').on('data', (chunk) => { catOut += chunk; });
  const catDone = later();
  cat.on('close', (code, signal) => catDone.resolve([code, signal]));
  cat.stdin.write('through cat\n');
  cat.stdin.end('and its end\n');
  out('cat', await catDone.promise, catOut);

  // A child's IPC channel, and handles over it both ways.
  const forked = child_process.fork(__filename, ['child'], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const channel = forked[Object.getOwnPropertySymbols(forked).find((symbol) => symbol.description === 'kChannelHandle')];
  out('channel', channel.constructor.name, channel.getProviderType(), own(channel).sort(), channel.reading, channel.fd > 2);
  let answer = later();
  forked.on('message', (message, handle) => answer.resolve([message, handle]));
  const ask = async (message, handle, options) => {
    answer = later();
    forked.send(message, handle, options);
    const [reply, back] = await answer.promise;
    return [reply, back];
  };
  out('ipc message', (await ask({ say: 'plain' }))[0]);
  const pipeServer = net.createServer((connection) => connection.end('from the parent\'s server'));
  const pipeUp = later();
  pipeServer.listen(path.join(dir, 'ipc'), pipeUp.resolve);
  await pipeUp.promise;
  out('ipc pipe server', (await ask({ say: 'pipe server' }, pipeServer))[0]);
  const tcpServer = net.createServer();
  const tcpUp = later();
  tcpServer.listen(0, '127.0.0.1', tcpUp.resolve);
  await tcpUp.promise;
  out('ipc tcp server', (await ask({ say: 'tcp server', port: tcpServer.address().port }, tcpServer))[0]);
  tcpServer.close();
  const udp = dgram.createSocket('udp4');
  const udpUp = later();
  udp.bind(0, '127.0.0.1', udpUp.resolve);
  await udpUp.promise;
  out('ipc udp socket', (await ask({ say: 'udp socket', port: udp.address().port }, udp))[0]);
  udp.close();
  const handed = later();
  pipeServer.removeAllListeners('connection');
  pipeServer.once('connection', handed.resolve);
  const caller = net.connect(path.join(dir, 'ipc'));
  let said = '';
  const callerDone = later();
  caller.setEncoding('utf8').on('data', (chunk) => { said += chunk; }).on('end', callerDone.resolve);
  const connection = await handed.promise;
  out('ipc pipe socket', (await ask({ say: 'pipe socket' }, connection))[0]);
  await callerDone.promise;
  out('what its other end heard', said);
  caller.destroy();
  const raw = new Pipe(constants.SERVER);
  out('a handle itself', raw.bind(path.join(dir, 'raw')), raw.listen(1));
  out('ipc handle', (await ask({ say: 'handle' }, raw))[0]);
  raw.close();
  const [reply, back] = await ask({ say: 'send one back', path: path.join(dir, 'back') });
  out('ipc from the child', reply, back.constructor.name, back._handle.constructor.name, back._handle.getProviderType(), back.listening, back.address());
  back.close();
  pipeServer.close();
  const exited = later();
  forked.on('exit', (code, signal) => exited.resolve([code, signal]));
  forked.send({ say: 'end' });
  out('the child ends', await exited.promise, forked.connected, channel.getProviderType(), channel.fd);

  process.chdir(os.tmpdir());
  fs.rmSync(dir, { recursive: true });
  console.log(lines.join('\n'));
}

// The child of the IPC part: says what each message and its handle were.
function child() {
  process.on('message', (message, handle) => {
    const reply = { heard: message.say };
    if (handle !== undefined) {
      reply.type = handle.constructor.name;
      const inner = handle._handle ?? handle;
      reply.handle = inner.constructor.name;
      reply.provider = inner.getProviderType();
      reply.descriptor = inner.fd > 2;
      if (handle instanceof net.Server) {
        reply.listening = handle.listening;
        const address = handle.address();
        reply.address = address === null || typeof address === 'string' ? address : [address.address, address.port === message.port];
      } else if (handle instanceof dgram.Socket) {
        reply.address = [handle.address().address, handle.address().port === message.port];
      }
    }
    if (message.say === 'pipe socket') {
      handle.end('from the child', () => process.send(reply));
      return;
    }
    if (message.say === 'send one back') {
      const server = net.createServer();
      server.listen(message.path, () => process.send(reply, server, () => server.close()));
      return;
    }
    if (message.say === 'end') { process.disconnect(); return; }
    process.send(reply, () => { if (handle !== undefined) handle.close(); });
  });
}

main();
