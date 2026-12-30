// The objects that are async resources of bindings of their own (signals, child processes, watched files, the event
// loop's histogram, HTTP parsers, compressors, directories, DNS channels and requests): their prototypes, and what
// AsyncWrap's methods and async_hooks say of each through its life. For a comparison with Node's: run by both with
// --expose-internals --no-warnings, the output is the same.
'use strict';
if (!globalThis.gc) { require('v8').setFlagsFromString('--expose-gc'); globalThis.gc = require('vm').runInNewContext('gc'); }
const { internalBinding } = require('internal/test/binding');
const async_hooks = require('async_hooks');
const fs = require('fs');
const path = require('path');
const { resource_symbol } = internalBinding('symbols');
const { Providers } = internalBinding('async_wrap');
const cares = internalBinding('cares_wrap'), zlib = internalBinding('zlib'), { HTTPParser, ConnectionsList } = internalBinding('http_parser');
const { Signal } = internalBinding('signal_wrap'), { Process } = internalBinding('process_wrap'), { FSEvent } = internalBinding('fs_event_wrap');
const performance = internalBinding('performance'), dirs = internalBinding('fs_dir'), { FSReqCallback } = internalBinding('fs');
const providers = Object.fromEntries(Object.entries(Providers).map(([name, value]) => [value, name]));

const out = (...a) => fs.writeSync(1, a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ') + '\n');
let names = new Map(), log = [];
const known = new Set('SIGNALWRAP PROCESSWRAP FSEVENTWRAP ELDHISTOGRAM HTTPINCOMINGMESSAGE HTTPCLIENTREQUEST ZLIB DIRHANDLE DNSCHANNEL QUERYWRAP GETADDRINFOREQWRAP GETNAMEINFOREQWRAP TCPCONNECTWRAP PIPECONNECTWRAP TCPWRAP PIPEWRAP TCPSERVERWRAP PIPESERVERWRAP WRITEWRAP SHUTDOWNWRAP UDPWRAP UDPSENDWRAP FILEHANDLE FILEHANDLECLOSEREQ BLOBREADER'.split(' '));
const named = (id) => (id === -1 ? 'none' : names.get(id) ?? 'other');
const hook = async_hooks.createHook({
  init(id, type, trigger, resource) {
    if (!known.has(type)) return;
    names.set(id, `${type}#${names.size}`);
    log.push(`init ${named(id)} of ${resource?.constructor?.name} id then ${typeof resource.getAsyncId === 'function' ? named(resource.getAsyncId()) : '-'}`);
  },
  before(id) { if (names.has(id)) log.push(`before ${named(id)}`); },
  after(id) { if (names.has(id)) log.push(`after ${named(id)}`); },
  destroy(id) { if (names.has(id)) log.push(`destroy ${named(id)}`); },
}).enable();
const state = (o) => `${named(o.getAsyncId())} ${providers[o.getProviderType()]} kept ${o[resource_symbol] === undefined ? '-' : o[resource_symbol] === o ? 'itself' : o[resource_symbol].constructor.name}`;
const flush = (title) => { const said = log; log = []; for (const line of said) out(`  ${title}: ${line}`); };
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(setImmediate); };
const attempt = (f) => { try { return f(); } catch (e) { return `${e.name}: ${e.message}`; } };
class Given {}

async function reset(title, o) {
  o.asyncReset(new Given()); out(title, 'reset', state(o));
  o.asyncReset(o); out(title, 'reset to itself', state(o));
  await settle(); flush(title);
}
const chain = (o) => { const said = []; for (let p = o; p && p !== Object.prototype; p = Object.getPrototypeOf(p)) said.push(`${Object.getOwnPropertyDescriptor(p, 'constructor')?.value?.name ?? '-'}{${Reflect.ownKeys(p).map(String).join(' ')}}`); return said.join(' < '); };

async function prototypes() {
  const classes = { Signal, Process, FSEvent, HTTPParser, ConnectionsList, ...Object.fromEntries(['ChannelWrap', 'GetAddrInfoReqWrap', 'GetNameInfoReqWrap', 'QueryReqWrap'].map((k) => [k, cares[k]])),
    ...Object.fromEntries(['Zlib', 'BrotliEncoder', 'BrotliDecoder', 'ZstdCompress', 'ZstdDecompress'].map((k) => [k, zlib[k]])) };
  for (const [name, Class] of Object.entries(classes)) out(name, chain(Class.prototype));
  out('DirHandle', chain(Object.getPrototypeOf(dirs.opendirSync('.'))));
  out('histogram', chain(Object.getPrototypeOf(performance.createELDHistogram(10))));
  gc(); await settle(); log = []; names.clear();
}

async function handles() {
  for (const [title, make, start] of [
    ['signal', () => new Signal(), (h) => h.start(12)],
    ['process', () => new Process(), (h) => { h.onexit = () => {}; h.spawn({ file: '/bin/sleep', args: ['sleep', '1'], stdio: [] }); }],
    ['event', () => new FSEvent(), (h) => h.start('.', true, false, 'utf8')],
    ['histogram', () => performance.createELDHistogram(10), (h) => h.start(true)]]) {
    const h = make(); out(title, 'made', state(h)); flush(title);
    start(h); out(title, 'started', state(h));
    await reset(title, h);
    await new Promise((resolve) => { h.close(() => { out(title, 'closing', state(h), async_hooks.executionAsyncId() === h.getAsyncId()); resolve(); }); out(title, 'close', state(h)); });
    await settle(); out(title, 'closed', state(h)); h.asyncReset({}); out(title, 'reset when closed', state(h)); flush(title);
  }
  const quiet = new Signal(); quiet.close(); await settle(); out('without a callback', state(quiet)); flush('quiet');
}

async function parser() {
  const p = new HTTPParser(); out('parser', 'made', state(p));
  const store = new async_hooks.AsyncLocalStorage();
  p[HTTPParser.kOnHeadersComplete] = () => { log.push(`headers ${named(async_hooks.executionAsyncId())} in ${async_hooks.executionAsyncResource().constructor.name} ${store.getStore()}`); p.initialize(HTTPParser.RESPONSE, new Given()); log.push(`inside ${named(p.getAsyncId())}`); return 0; };
  store.run('kept', () => p.initialize(HTTPParser.REQUEST, new Given())); out('parser', 'request', state(p));
  gc(); gc();
  p.execute(Buffer.from('GET / HTTP/1.1\r\nHost: a\r\n\r\n')); out('parser', 'executed', state(p)); await settle(); flush('parser');
  p.initialize(HTTPParser.RESPONSE, p); out('parser', 'its own', state(p));
  await reset('parser', p);
  p.free(); out('parser', 'free', state(p)); p.free(); p.initialize(HTTPParser.REQUEST, new Given()); out('parser', 'again', state(p));
  p.close(); out('parser', 'closed', state(p)); p.asyncReset({}); out('parser', state(p)); await settle(); flush('parser');
}

async function compressors() {
  const results = new Uint32Array(2), input = Buffer.from('abc'), output = Buffer.alloc(100);
  const z = new zlib.Zlib(1); out('zlib', 'made', state(z));
  let done; z.init(15, 6, 8, 0, results, () => { out('zlib', 'written', state(z), async_hooks.executionAsyncId() === z.getAsyncId()); done(); }, undefined);
  await new Promise((resolve) => { done = resolve; z.write(4, input, 0, 3, output, 0, 100); }); await settle(); flush('zlib');
  await reset('zlib', z);
  z.close(); out('zlib', 'closed', state(z)); await settle(); flush('zlib');
  gc(); await settle(); names.clear(); log = [];
}

async function directory() {
  const d = dirs.opendirSync('.'); out('directory', state(d)); flush('directory');
  await reset('directory', d);
  const req = new FSReqCallback(); await new Promise((resolve) => { req.oncomplete = resolve; d.close(req); });
  out('directory', 'closed', state(d)); await settle(); flush('directory');
}

async function dns() {
  const c = new cares.ChannelWrap(100, 1, 0); out('channel', state(c)); flush('channel');
  await reset('channel', c);
  for (const [title, Class, start] of [
    ['address', cares.GetAddrInfoReqWrap, (r) => cares.getaddrinfo(r, '127.0.0.1', 4, 0, 0)],
    ['name', cares.GetNameInfoReqWrap, (r) => cares.getnameinfo(r, '127.0.0.1', 80)],
    ['query', cares.QueryReqWrap, (r) => { c.setServers([[4, '127.0.0.1', 1]]); const said = c.queryA(r, 'a.test'); c.cancel(); return said; }],
    ['reverse', cares.QueryReqWrap, (r) => c.getHostByAddr(r, 'no address')]]) {
    const r = new Class(); out(title, 'made', state(r));
    let resolve; const told = new Promise((r_) => { resolve = r_; });
    r.oncomplete = () => { out(title, 'told', state(r), async_hooks.executionAsyncId() === r.getAsyncId()); resolve(); };
    const error = start(r); out(title, 'sent', error, state(r));
    if (error === 0) await told;
    await settle(); out(title, 'over', state(r)); flush(title);
  }
}

async function streams() {
  const net = require('net'), dgram = require('dgram');
  for (const [title, where, connect] of [['tcp', [0, '127.0.0.1'], (s) => net.connect(s.address().port, '127.0.0.1')], ['pipe', ['./socket'], () => net.connect('./socket')]]) {
    const server = net.createServer((s) => { s.on('end', () => s.end()); s.resume(); });
    await new Promise((resolve) => server.listen(...where, resolve));
    const client = connect(server); client.resume();
    await new Promise((resolve) => client.on('connect', resolve)); await settle(); flush(title);
    client.write('a'); await settle(); client.end();
    await new Promise((resolve) => client.on('close', resolve)); await settle(); flush(title);
    await new Promise((resolve) => server.close(resolve)); await settle(); flush(title); names.clear();
  }
  const socket = dgram.createSocket('udp4'); await new Promise((resolve) => socket.bind(0, '127.0.0.1', resolve)); await settle(); flush('udp');
  await new Promise((resolve) => socket.send('a', socket.address().port, '127.0.0.1', resolve)); await settle(); flush('udp');
  socket.close(); await settle(); flush('udp');
  const file = await fs.promises.open('.'); flush('file'); await file.close(); await settle(); flush('file');
  const reader = internalBinding('blob').createBlob([], 0).getReader(); flush('blob'); out('blob', typeof reader.pull); names.clear();
}

async function wrong() {
  const { TLSSocket } = require('tls'), { Duplex } = require('stream');
  out('tls', providers[new TLSSocket(new Duplex({ read() {}, write() {} }))._handle.getProviderType()]);
  for (const Class of [Signal, HTTPParser, zlib.Zlib]) for (const name of ['getAsyncId', 'getProviderType']) out('of another', Class.name, name, attempt(() => Class.prototype[name].call({})));
}

(async () => {
  process.chdir(fs.mkdtempSync(path.join(require('os').tmpdir(), 'owners-')));
  for (const part of [prototypes, handles, parser, compressors, directory, dns, streams, wrong]) { out(`== ${part.name}`); await part(); await settle(); log = []; }
  hook.disable();
  process.exit(0);
})();
