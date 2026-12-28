'use strict';
// The messaging binding, as Node 24 gives it: printed so that two builds can be diffed. Left out: what stops Node (a wrong
// argument to a binding function, a message received in the port's own close callback), and the `prototype` and
// `arguments` of functions, which N-API makes as plain functions.
const { internalBinding } = require('internal/test/binding');
const wt = require('worker_threads');
const { Worker, isMainThread, parentPort, workerData } = wt;
const vm = require('vm');
const fs = require('fs');
const path = require('path');
const util = require('util');
const crypto = require('crypto');
const net = require('net');
const async_hooks = require('async_hooks');
const { performance, createHistogram, monitorEventLoopDelay } = require('perf_hooks');
const b = internalBinding('messaging');
const { markTransferMode, kClone, kDeserialize, kTransfer, kTransferList } = require('internal/worker/js_transferable');
const { privateSymbols } = internalBinding('util');
const { handle_onclose: onclose, oninit, no_message_symbol: none } = internalBinding('symbols');
Error.stackTraceLimit = 0;
const out = (...a) => console.log(a.map((x) => typeof x === 'string' ? x
  : util.inspect(x, { depth: 6, breakLength: Infinity, showHidden: false })).join(' '));

if (!isMainThread) {
  if (workerData?.kind === 'echo') {
    parentPort.on('message', (m) => {
      if (m === 'end') return parentPort.close();
      const o = m.value;
      const seen = m.what === 'rules' ? (o.addAddress('9.9.9.9'), o.rules)
        : m.what === 'histogram' ? [o.count, o.max, o.constructor.name]
          : m.what === 'address' ? [o.address, o.port, o.family, o.flowlabel]
            : m.what === 'key' ? [o.type, o.constructor.name, o.type === 'secret' ? o.export().toString('hex') : o.asymmetricKeyType]
              : m.what === 'cert' ? [o.subject, o.fingerprint256]
                : util.inspect(o);
      parentPort.postMessage({ seen, back: o });
    });
  } else if (workerData?.kind === 'name') {
    const c = new BroadcastChannel('dump');
    c.onmessage = (e) => { c.postMessage([e.data, 'from worker']); c.close(); parentPort.close(); };
    parentPort.postMessage('up');
  }
  return;
}

const desc = (o, k) => {
  const d = Object.getOwnPropertyDescriptor(o, k);
  return d && [d.get ? 'get' : typeof d.value, d.writable, d.enumerable, d.configurable].join(',');
};
const attempt = (label, fn) => {
  try {
    out(label, fn());
  } catch (e) {
    out(label, 'throws', e?.name, e?.code, e?.message, e?.constructor?.name, e instanceof Error, e instanceof DOMException);
  }
};
const tick = () => new Promise((r) => setImmediate(r));
const wait = (port, event) => new Promise((r) => port.once(event, (...a) => r(a)));

(async () => {
  // Shape.
  out('keys', Object.keys(b));
  for (const k of Object.getOwnPropertyNames(b)) out('desc', k, desc(b, k));
  for (const k of Object.getOwnPropertyNames(b)) out('fn', k, b[k].name, b[k].length);
  for (let p = b.MessagePort.prototype, i = 0; p && i < 6; p = Object.getPrototypeOf(p), i++) {
    out('prototype', i, p.constructor?.name, Reflect.ownKeys(p).map((k) => `${String(k)}:${desc(p, k)}`));
  }
  out('channel', Reflect.ownKeys(b.MessageChannel.prototype), util.inspect(new b.MessageChannel()).split('\n')[0]);
  out('port keys', (() => {
    const { port1 } = new MessageChannel();
    const keys = Reflect.ownKeys(port1).map(String).filter((k) => !/async_id/.test(k));
    port1.close();
    return keys;
  })());
  attempt('new MessagePort', () => new b.MessagePort());
  attempt('new MessagePort({})', () => new b.MessagePort({}));
  attempt('MessagePort()', () => b.MessagePort());
  attempt('MessageChannel()', () => b.MessageChannel());
  attempt('class extends MessagePort', () => new (class extends b.MessagePort {})());
  attempt('receiver', () => b.MessagePort.prototype.postMessage.call({}, 1));
  attempt('receiver start', () => b.MessagePort.prototype.start.call(new b.MessageChannel()));
  attempt('expose', () => {
    const o = {};
    b.exposeLazyDOMExceptionProperty(o);
    return [desc(o, 'DOMException'), o.DOMException === DOMException, b.DOMException === DOMException];
  });

  // structuredClone: values.
  const cyclic = { a: [1, , 3], m: new Map([[1, { x: 1n }]]), s: new Set(['a', NaN]), d: new Date(5), r: /x/gi };
  cyclic.self = cyclic;
  cyclic.a.extra = 'kept';
  for (const v of [undefined, null, 1, -0, 'str', 'str \u{1F600} \ud800', 12345678901234567890n, true, cyclic,
                   Object(1), Object('s'), Object(false), Object(1n), new Error('plain'), new RangeError('r', { cause: 'c' }),
                   Object.assign(new TypeError('t'), { code: 'X' }), new Uint8Array([1, 2]), new DataView(new ArrayBuffer(3), 1),
                   Buffer.from('buf'), new Float64Array(2), Object.create({ inherited: 1 }), new (class A { b = 1; })(),
                   { get x() { return 5; } }, Object.create(null), [, ,], new AggregateError([new Error('in')], 'ag'), arguments]) {
    attempt('clone', () => {
      const c = structuredClone(v);
      return [c, Object.prototype.toString.call(c), c !== null && typeof c === 'object' ? Object.getPrototypeOf(c)?.constructor?.name : typeof c];
    });
  }
  attempt('cyclic', () => { const c = structuredClone(cyclic); return c.self === c && c !== cyclic; });
  attempt('resizable', () => {
    const c = structuredClone(new ArrayBuffer(2, { maxByteLength: 8 }));
    return [c.byteLength, c.resizable, c.maxByteLength];
  });
  // structuredClone: refused.
  for (const [n, v] of Object.entries({
    fn: () => {}, symbol: Symbol('s'), nested: { f() {} }, weak: new WeakMap(), promise: Promise.resolve(), proxy: new Proxy({}, {}),
    generator: (function* () {})(), throws: { get x() { throw new Error('getter'); } }, throwsOdd: { get x() { throw 5; } },
    module: internalBinding('messaging').MessagePort, port: new MessageChannel().port1, channel: new MessageChannel(),
    event: new Event('x'), emitter: new (require('events'))(), date: new Date(NaN),
    socket: new net.Socket(), hash: crypto.createHash('md5'), tcp: new (internalBinding('tcp_wrap').TCP)(0),
    weakref: new WeakRef({}),
    registry: new FinalizationRegistry(() => {}), url: new URL('http://a/'), url2: new URLSearchParams('a=1'),
    text: new TextDecoder(), headers: new Headers({ a: 'b' }), abort: new AbortController(), perf: performance.now.name,
    global: globalThis, namespace: Math, json: JSON, iterator: [][Symbol.iterator](), mapIterator: new Map().entries(),
    keyHandle: crypto.createSecretKey(Buffer.from('k'))[Symbol.for('x')],
  })) {
    attempt(`refused ${n}`, () => { const c = structuredClone(v); return n === 'global' ? typeof c : [c, c?.constructor?.name]; });
  }
  attempt('no arguments', () => structuredClone());
  for (const o of [undefined, null, 1, 'x', {}, { transfer: undefined }, { transfer: null }, { transfer: 5 }, { transfer: [] },
                   { transfer: [1] }, { transfer: [{}] }, { transfer: new Set() }, [], { get transfer() { throw new Error('opt'); } }]) {
    attempt(`options ${util.inspect(o)}`, () => structuredClone(1, o));
  }

  // Transfers.
  attempt('buffer', () => {
    const ab = new ArrayBuffer(4);
    new Uint8Array(ab)[1] = 7;
    const c = structuredClone({ ab, u: new Uint8Array(ab, 1) }, { transfer: [ab] });
    return [ab.byteLength, ab.detached, c, c.u.buffer === c.ab];
  });
  attempt('buffer not in value', () => { const ab = new ArrayBuffer(4); structuredClone(1, { transfer: [ab] }); return ab.detached; });
  attempt('buffer twice', () => { const ab = new ArrayBuffer(4); return structuredClone(ab, { transfer: [ab, ab] }); });
  attempt('buffer detached', () => {
    const ab = new ArrayBuffer(4);
    structuredClone(ab, { transfer: [ab] });
    return structuredClone(ab, { transfer: [ab] });
  });
  attempt('detached cloned', () => { const ab = new ArrayBuffer(4); structuredClone(ab, { transfer: [ab] }); return structuredClone(ab); });
  attempt('shared', () => structuredClone(new SharedArrayBuffer(1), { transfer: [new SharedArrayBuffer(1)] }));
  attempt('shared cloned', () => {
    const s = new SharedArrayBuffer(2);
    const c = structuredClone([s, new Uint8Array(s), s]);
    new Uint8Array(s)[0] = 9;
    return [c[1][0], c[0] === c[2], c[1].buffer === c[0]];
  });
  attempt('wasm memory', () => {
    const memory = new WebAssembly.Memory({ initial: 1 });
    return structuredClone(1, { transfer: [memory.buffer] });
  });
  attempt('pooled', () => { const x = Buffer.from('pooled'); return structuredClone(1, { transfer: [x.buffer] }); });
  attempt('view', () => { const x = new Uint8Array(1); return structuredClone(x, { transfer: [x] }); });
  attempt('failed keeps buffer', () => {
    const ab = new ArrayBuffer(4);
    try { structuredClone([ab, () => {}], { transfer: [ab] }); } catch (e) { out('  ', e.message); }
    return ab.detached;
  });
  attempt('marked', () => {
    const ab = new ArrayBuffer(4);
    wt.markAsUntransferable(ab);
    out('  ', wt.isMarkedAsUntransferable(ab), structuredClone(ab));
    return structuredClone(ab, { transfer: [ab] });
  });
  attempt('uncloneable', () => { const o = { a: 1 }; wt.markAsUncloneable(o); return structuredClone({ o }); });
  attempt('uncloneable buffer', () => { const o = new ArrayBuffer(1); wt.markAsUncloneable(o); return structuredClone(o); });

  // Ports.
  {
    const { port1, port2 } = new MessageChannel();
    for (const args of [[], [1], [1, []], [1, null], [1, 5], [1, 'x'], [1, {}], [1, { transfer: 5 }], [1, { transfer: null }],
                        [1, { transfer: new Set() }], [1, new Set()], [1, [port1]], [1, [1]], [1, [{}]], [1, [null]],
                        [port1, [port1]], [() => {}], [port1], [1, { [Symbol.iterator]: 5 }], [1, { [Symbol.iterator]: () => 5 }],
                        [1, { [Symbol.iterator]: () => ({}) }], [1, { [Symbol.iterator]: () => ({ next: () => 5 }) }],
                        [1, { [Symbol.iterator]() { throw new Error('iter'); } }], [1, { get transfer() { throw new Error('get'); } }],
                        [1, () => {}], [1, true], [1, { transfer: [port1] }], [1, [new MessageChannel()]]]) {
      attempt(`post ${util.inspect(args, { depth: 1, breakLength: Infinity }).slice(0, 60)}`, () => port1.postMessage(...args));
    }
    for (let i = 0, m; (m = wt.receiveMessageOnPort(port2)) !== undefined; i++) out('received', i, m);
    out('empty', b.receiveMessageOnPort(port2) === none);
    attempt('receive on {}', () => wt.receiveMessageOnPort({}));
    attempt('receive on null', () => wt.receiveMessageOnPort(null));
    const c = new MessageChannel();
    attempt('port twice', () => port1.postMessage(c.port1, [c.port1, c.port1]));
    attempt('port sent', () => port1.postMessage({ p: c.port1 }, [c.port1]));
    attempt('port again', () => port1.postMessage({ p: c.port1 }, [c.port1]));
    attempt('port detached cloned', () => port1.postMessage({ p: c.port1 }));
    attempt('detached posts', () => [c.port1.postMessage(5), c.port1.hasRef()]);
    attempt('detached start', () => [c.port1.start(), c.port1.ref(), c.port1.unref(), c.port1.close()]);
    c.port2.postMessage('early');
    const got = wt.receiveMessageOnPort(port2).message.p;
    out('moved', got instanceof MessagePort, wt.receiveMessageOnPort(got), wt.receiveMessageOnPort(got));
    got.postMessage('reply');
    out('reply', wt.receiveMessageOnPort(c.port2));
    // A port not in the value still arrives, in `ports`.
    const d = new MessageChannel();
    port2.once('message', (m) => out('listener', m));
    port2.addEventListener('message', (e) => {
      out('event', e.constructor.name, e.type, e.data, e.ports.length, e.ports[0]?.constructor?.name, e.target === port2,
          e.isTrusted, Object.keys(e), e.source, e.origin, e.lastEventId);
    });
    port1.postMessage({ x: 1 }, [d.port1]);
    port1.postMessage('second');
    await tick(); await tick();
    // Closing.
    port2.on('close', () => out('port2 closed', port2.hasRef()));
    port1.on('close', () => out('port1 closed'));
    port1.close(() => out('close callback'));
    port1.close(() => out('never'));
    out('closing', port1.postMessage('late'), port1.hasRef());
    attempt('closing refuses', () => port1.postMessage(() => {}));
    await tick(); await tick(); await tick();
    attempt('closed', () => [port1.postMessage(1), port1.hasRef(), port1.ref(), port1.unref(), port1.start(), port1.close(), wt.receiveMessageOnPort(port1)]);
    attempt('closed transfer', () => { const e = new MessageChannel(); try { e.port1.postMessage(port1, [port1]); } finally { e.port1.close(); } });
    attempt('closed move', () => wt.moveMessagePortToContext(port1, vm.createContext()));
    out(util.inspect(port1).replace(/\[?Symbol\([^)]*\)\]?/g, 'S').split('\n')[0]);
  }
  // Messages wait for a listener, in order, more than a turn's.
  {
    const { port1, port2 } = new MessageChannel();
    out('refs', port1.hasRef(), port2.hasRef());
    for (let i = 0; i < 2500; i++) port1.postMessage(i);
    let sum = 0; let last = -1; let ordered = true; let turns = 0;
    const im = setInterval(() => turns++, 0);
    await new Promise((r) => port2.on('message', (m) => {
      ordered &&= m === last + 1; last = m; sum += m;
      if (m === 2499) r();
    }));
    clearInterval(im);
    out('many', sum, ordered, port2.hasRef(), port1.hasRef());
    port2.removeAllListeners('message');
    out('stopped', port2.hasRef());
    port1.postMessage('waits');
    await tick(); await tick();
    out('waits', wt.receiveMessageOnPort(port2));
    port2.onmessage = (e) => { out('onmessage', e.data); port2.onmessage = null; };
    port1.postMessage('one'); port1.postMessage('two');
    await tick(); await tick();
    out('left', wt.receiveMessageOnPort(port2));
    b.stopMessagePort(port2);
    port1.postMessage('drained 1'); port1.postMessage('drained 2');
    port2.on('message', (m) => out('drain', m));
    b.stopMessagePort(port2);
    b.drainMessagePort(port2);
    // The microtasks and ticks of one message run before the next.
    port2.removeAllListeners('message');
    port2.on('message', (m) => {
      out('order', m);
      process.nextTick(() => out('order tick', m));
      Promise.resolve().then(() => out('order micro', m));
    });
    port1.postMessage('a'); port1.postMessage('b');
    await tick(); await tick();
    port1.close();
    await wait(port2, 'close');
  }
  // What a listener throws, and messages that cannot be read.
  {
    const { port1, port2 } = new MessageChannel();
    process.once('uncaughtException', (e, origin) => out('uncaught', e.message, origin));
    port2.on('message', (m) => { out('thrower', m); if (m === 1) throw new Error('from listener'); });
    port1.postMessage(1); port1.postMessage(2);
    await tick(); await tick(); await tick();
    class Broken { constructor() { markTransferMode(this, true, false); }
      [kClone]() { return { data: { b: 1 }, deserializeInfo: 'no/such/module:Broken' }; }
      [kDeserialize]() {} }
    port2.on('messageerror', (e) => out('messageerror', e.name, e.code, e.message));
    port1.postMessage(new Broken()); port1.postMessage(3);
    await tick(); await tick(); await tick();
    port1.postMessage(new Broken());
    port2.removeAllListeners('message');
    attempt('receive broken', () => wt.receiveMessageOnPort(port2));
    class Odd { constructor(clone) { markTransferMode(this, true, false); this[kClone] = clone; } }
    attempt('clone no data', () => port1.postMessage(new Odd(() => 5)));
    attempt('clone throws', () => port1.postMessage(new Odd(() => { throw new Error('kClone'); })));
    attempt('clone not a function', () => port1.postMessage(new Odd(5)));
    attempt('clone structured', () => structuredClone(new Odd(() => ({ data: 1, deserializeInfo: 'internal/test/transfer:F' }))));
    attempt('clone bad data', () => structuredClone(new Odd(() => ({ data: () => {}, deserializeInfo: 'internal/test/transfer:F' }))));
    class Moves { constructor(inner) { markTransferMode(this, false, true); this.inner = inner; }
      [kTransferList]() { return this.inner; }
      [kTransfer]() { return { data: { inner: this.inner }, deserializeInfo: 'internal/test/transfer:F' }; } }
    attempt('needs transfer', () => port1.postMessage(new Moves([])));
    const e = new MessageChannel();
    attempt('nested port', () => { const m = new Moves([e.port1]); port1.postMessage(m, [m]); return e.port1.hasRef(); });
    attempt('nested detached', () => { const m = new Moves([e.port1]); port1.postMessage(m, [m]); });
    port1.close();
    await wait(port2, 'close');
  }
  // Sent to itself, through the channel.
  {
    const { port1, port2 } = new MessageChannel();
    const warned = wait(process, 'warning');
    port1.on('close', () => out('lost port1'));
    port2.on('close', () => out('lost port2'));
    attempt('to itself', () => port1.postMessage(null, [port2]));
    out('warning', (await warned)[0].message);
    await tick(); await tick(); await tick();
  }

  // The runtime's objects, in this thread.
  const { BlockList, SocketAddress } = net;
  const list = new BlockList();
  list.addAddress('1.2.3.4'); list.addSubnet('10.0.0.0', 8); list.addRange('::1', '::5', 'ipv6');
  const address = new SocketAddress({ address: '::2', port: 80, family: 'ipv6', flowlabel: 9 });
  const histogram = createHistogram();
  histogram.record(5); histogram.record(500);
  const secret = crypto.createSecretKey(Buffer.from('0123456789'));
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  attempt('list', () => {
    const c = structuredClone(list);
    c.addAddress('5.6.7.8');
    return [c.constructor.name, c.rules, list.rules.length, c.check('10.1.1.1'), list.check('5.6.7.8')];
  });
  attempt('address', () => { const c = structuredClone(address); return [c, c.address, c.port, c.family, c.flowlabel]; });
  attempt('histogram', () => {
    const c = structuredClone(histogram);
    c.record(7);
    return [c.constructor.name, c.count, histogram.count, c.min, c.max, c.percentile(50)];
  });
  attempt('interval histogram', () => {
    const h = monitorEventLoopDelay();
    const c = structuredClone(h);
    return [c.constructor.name, c.count, typeof c.enable, typeof h.enable];
  });
  for (const k of [secret, privateKey, publicKey]) {
    attempt(`key ${k.type}`, () => { const c = structuredClone(k); return [c.constructor.name, c.type, c.equals(k), c !== k]; });
  }
  attempt('key handle', () => structuredClone(internalBinding('crypto').KeyObjectHandle ? new (internalBinding('crypto').KeyObjectHandle)() : 0));
  attempt('native address', () => structuredClone(new (internalBinding('block_list').BlockList)()).constructor.name);
  attempt('native transfer', () => { const l = new (internalBinding('block_list').BlockList)(); return structuredClone(l, { transfer: [l] }); });
  attempt('list transfer', () => structuredClone(list, { transfer: [list] }));
  attempt('list twice', () => { const c = structuredClone([list, list, { list }]); return [c[0] === c[1], c[2].list === c[0]]; });
  const fixture = path.join(process.env.FIXTURES || '/work/node-src-24.13.1/test/fixtures', 'keys/agent1-cert.pem');
  let cert;
  if (fs.existsSync(fixture)) {
    cert = new crypto.X509Certificate(fs.readFileSync(fixture));
    attempt('cert', () => { const c = structuredClone(cert); return [c.constructor.name, c.subject === cert.subject, c.fingerprint === cert.fingerprint]; });
  }
  // Blobs.
  {
    const blob = new Blob(['hello ', new Blob(['world'])], { type: 'a/b' });
    const c = structuredClone(blob);
    out('blob', c.constructor.name, c.size, c.type, await c.text(), await c.slice(2, 8).text());
    const f = structuredClone(new File(['x'], 'n.txt', { type: 't/t', lastModified: 5 }));
    out('file', f.constructor.name, f.size, f.name, f.lastModified, f.type);
    const file = await fs.openAsBlob(__filename);
    attempt('file blob', () => structuredClone(file));
  }
  attempt('domexception', () => {
    const c = structuredClone(new DOMException('m', 'AbortError'));
    return [c.constructor.name, c instanceof DOMException, c.name, c.message, c.code, typeof c.stack];
  });
  attempt('abort signal', () => { const c = structuredClone(AbortSignal.abort('why')); return [c.constructor.name, c.aborted, c.reason]; });
  attempt('performance mark', () => { const c = structuredClone(performance.mark('m', { startTime: 1, detail: { a: 1 } })); return [c, c.constructor.name]; });
  attempt('streams', () => {
    const r = new ReadableStream(); const c = structuredClone(r, { transfer: [r] });
    return [c.constructor.name, r.locked];
  });
  // File handles.
  {
    const h = await fs.promises.open(__filename);
    attempt('handle cloned', () => structuredClone(h));
    const c = structuredClone(h, { transfer: [h] });
    out('handle', c.constructor.name, h.fd, typeof c.fd, (await c.read(Buffer.alloc(12), 0, 12, 0)).buffer.toString());
    attempt('handle again', () => structuredClone(h, { transfer: [h] }));
    await c.close();
    attempt('handle closed', () => structuredClone(c, { transfer: [c] }));
    const busy = await fs.promises.open(__filename);
    const reading = busy.read(Buffer.alloc(4), 0, 4, 0);
    attempt('handle in use', () => structuredClone(busy, { transfer: [busy] }).constructor.name);
    await reading.catch((e) => out('reading', e.code));
    await busy.close().catch((e) => out('busy', e.code));
  }

  // And through a worker.
  {
    const w = new Worker(__filename, { workerData: { kind: 'echo' } });
    const ask = async (what, value, transfer) => {
      w.postMessage({ what, value }, transfer);
      const [{ seen, back }] = await wait(w, 'message');
      out('worker', what, seen, back?.constructor?.name);
      return back;
    };
    await ask('rules', list);
    out('rules here', list.rules);
    await ask('address', address);
    await ask('histogram', histogram);
    await ask('key', secret); await ask('key', publicKey); await ask('key', privateKey);
    if (cert) await ask('cert', cert);
    await ask('shared', new Uint8Array(new SharedArrayBuffer(4)));
    await ask('port', { a: 1, m: new Map([['k', new Date(1)]]) });
    const blob = await ask('blob', new Blob(['bytes']));
    out('blob back', await blob.text());
    const module = new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
    const m2 = await ask('module', module);
    out('module back', m2 instanceof WebAssembly.Module);
    w.postMessage('end');
    out('exit', await wait(w, 'exit'), w.postMessage(1));
  }

  // BroadcastChannel.
  {
    const a = new BroadcastChannel('dump'); const c = new BroadcastChannel('dump'); const other = new BroadcastChannel('other');
    const w = new Worker(__filename, { workerData: { kind: 'name' } });
    await wait(w, 'message');
    const seen = [];
    other.onmessage = () => out('never');
    const two = new Promise((r) => { c.onmessage = (e) => { seen.push([e.data, e.constructor.name, e.target === c, e.origin]); if (seen.length === 2) r(); }; });
    const back = new Promise((r) => { a.onmessage = (e) => r(e.data); });
    a.postMessage({ hi: 1 });
    out('broadcast', await back); await two;
    out('broadcast all', seen);
    attempt('broadcast port', () => { const m = new MessageChannel(); a.postMessage(m.port1); });
    attempt('broadcast nothing', () => a.postMessage());
    attempt('broadcast function', () => a.postMessage(() => {}));
    out('broadcast names', a.name, util.inspect(a));
    a.close(); c.close(); other.close();
    attempt('broadcast closed', () => a.postMessage(1));
    const alone = new BroadcastChannel('');
    attempt('broadcast alone', () => alone.postMessage(1));
    alone.close();
    const p = b.broadcastChannel('raw');
    out('raw', p.constructor.name, p.postMessage(1), p.hasRef());
    const q = b.broadcastChannel('raw');
    out('raw two', p.postMessage(1), b.receiveMessageOnPort(q));
    const r = b.broadcastChannel('raw');
    const ab = new ArrayBuffer(1);
    out('raw three', p.postMessage(ab, [ab]), ab.detached, b.receiveMessageOnPort(q) === none, p.postMessage(2), b.receiveMessageOnPort(r));
    p.close(); q.close(); r.close();
  }

  // Other contexts.
  {
    const context = vm.createContext({ out });
    const { port1, port2 } = new MessageChannel();
    attempt('move nowhere', () => wt.moveMessagePortToContext(port2, {}));
    attempt('move null', () => wt.moveMessagePortToContext(port2, null));
    attempt('move no port', () => wt.moveMessagePortToContext({}, context));
    port1.postMessage({ before: [1] });
    const moved = wt.moveMessagePortToContext(port2, context);
    context.port = moved;
    out('moved', moved instanceof MessagePort, moved instanceof Object, port2.hasRef());
    const chain = [];
    for (let p = Object.getPrototypeOf(moved); p; p = Object.getPrototypeOf(p)) {
      chain.push([p.constructor?.name, Reflect.ownKeys(p).map((k) => `${String(k)}:${desc(p, k)}`).filter((k) => !k.startsWith('__'))]);
    }
    out('moved chain', chain.slice(0, -1));
    vm.runInContext(`
      out('in context', port instanceof Object, port.constructor !== undefined);
      port.onmessage = (e) => {
        out('context message', e instanceof Object, Reflect.ownKeys(e), e.data instanceof Object, e.data, e.ports instanceof Array, e.ports?.length,
            e.ports?.[0] instanceof port.constructor);
      };
      port.start();
    `, context);
    await tick(); await tick();
    const { port1: q } = new MessageChannel();
    port1.postMessage({ q }, [q]);
    port1.postMessage(new Uint8Array(2));
    await tick(); await tick();
    vm.runInContext(`
      port.onmessageerror = (e) => out('context error', e instanceof Object, Reflect.ownKeys(e), e.data?.code, e.data?.message, e.data instanceof Error);
      try { port.postMessage(() => {}); } catch (e) {
        out('context refuses', e instanceof Error, e instanceof Object, e.name, e.message, e.code, e.constructor.name);
      }
      try { port.postMessage(); } catch (e) { out('context no arguments', e instanceof Error, e.code, e.message); }
      try { port.postMessage(1, 5); } catch (e) { out('context bad list', e instanceof Error, e.code, e.message); }
      port.postMessage({ from: 'context' });
    `, context);
    out('from context', wt.receiveMessageOnPort(port1));
    port1.postMessage(new Blob(['x'])); port1.postMessage(secret); port1.postMessage(new SocketAddress());
    port1.postMessage(list); port1.postMessage(histogram);
    for (let i = 0; i < 12; i++) await tick();
    // Moved again, in the same context and to another.
    const again = wt.moveMessagePortToContext(moved, context);
    out('again', Object.getPrototypeOf(again) === Object.getPrototypeOf(moved));
    const second = wt.moveMessagePortToContext(again, vm.createContext());
    out('second', Object.getPrototypeOf(again) === Object.getPrototypeOf(second), Object.getPrototypeOf(second) === MessagePort.prototype);
    port1.postMessage('there');
    out('there', wt.receiveMessageOnPort(second));
    port1.close();
    await wait(port1, 'close');
  }

  // Handles and async resources.
  {
    const events = [];
    const hook = async_hooks.createHook({
      init(id, type, trigger, resource) {
        if (type !== 'MESSAGEPORT') return;
        ids.add(id); made.push([id, resource]);
        events.push(['init', resource?.constructor?.name]);
      },
      destroy(id) { if (ids.has(id)) events.push(['destroy']); },
      before(id) { if (ids.has(id)) events.push(['before']); },
      after(id) { if (ids.has(id)) events.push(['after']); },
    });
    const ids = new Set();
    const made = [];
    hook.enable();
    const { port1, port2 } = new MessageChannel();
    out('resources', made[0][1] === port1, made[1][1] === port2, typeof port1.getAsyncId);
    port2.once('message', () => out('execution', async_hooks.executionAsyncId() === made[1][0], async_hooks.executionAsyncResource() === port2));
    port1.postMessage(1);
    out('active', process._getActiveHandles().filter((h) => h instanceof MessagePort).length,
        process.getActiveResourcesInfo().filter((n) => /port/i.test(n)));
    await tick(); await tick();
    port1.close();
    await wait(port2, 'close');
    await tick(); await tick();
    hook.disable();
    out('hooks', events);
  }
  // The callback of a prototype's own.
  {
    const { port1 } = new MessageChannel();
    out('onclose', typeof port1[onclose], typeof port1[oninit], Object.getOwnPropertySymbols(MessagePort.prototype).map(String).sort());
    port1.close();
  }
  attempt('transfer mode', () => {
    const o = { a: 1 };
    o[privateSymbols.transfer_mode_private_symbol] = 0;
    return structuredClone(o);
  });
  attempt('environment', () => {
    process.env.DUMP_CLONED = 'yes';
    const c = structuredClone(process.env);
    return [c.DUMP_CLONED, Object.keys(c).length === Object.keys(process.env).length, util.types.isProxy(process.env)];
  });
  // The port that the context was sent holds the loop.
  process.exit();
})().catch((e) => { out('FAILED', e.stack); process.exit(1); });
