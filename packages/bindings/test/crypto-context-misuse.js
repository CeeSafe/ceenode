'use strict';
// The crypto binding's secure contexts and root certificates misused: wrong receivers and arguments, contexts that have not
// begun or are closed (where Node aborts or crashes, this must throw), damaged keys and certificates, setters of errors'
// properties and functions of arguments that call back in, tickets whose callback does anything, contexts closed under
// their connections, many threads; and memory over many rounds. Run with --expose-internals --expose-gc, and Node's
// test/fixtures in FIXTURES. Prints "crypto context misuse: ok".
const assert = require('assert');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { once } = require('events');
const fs = require('fs');
const path = require('path');
const tls = require('tls');
const { Worker } = require('worker_threads');
const { internalBinding } = require('internal/test/binding');
const b = internalBinding('crypto');
const { SecureContext } = b;
const fixtures = path.join(process.env.FIXTURES || '/work/node-src-24.13.1/test/fixtures', 'keys');
const file = (name) => fs.readFileSync(path.join(fixtures, name));

const throws = (fn, check) => {
  let error;
  try { fn(); } catch (e) { error = e; }
  assert(error, `did not throw: ${fn}`);
  if (check) assert.strictEqual(error.code, check, `${error.code} ${error.message}: ${fn}`);
  return error;
};
// Either is fine, but nothing else than an Error may be thrown.
const may = (fn) => { try { return fn(); } catch (e) { assert(e instanceof Error, `${e}`); } };
let seed = 17;
const pick = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >>> 8) % n; };
const context = () => { const c = new SecureContext(); c.init(undefined, 0, 0); return c; };

const key = file('agent1-key.pem');
const cert = file('agent1-cert.pem');
const ca = file('ca1-cert.pem');
const crl = file('ca2-crl.pem');
const pfx = file('agent1.pfx');
const pass = Buffer.from('sample');
const dh = file('dh2048.pem');

(async () => {
  const proto = SecureContext.prototype;
  const names = Object.getOwnPropertyNames(proto).filter((n) => n !== 'constructor' && n !== '_external');
  assert.strictEqual(names.length, 28);
  const external = Object.getOwnPropertyDescriptor(proto, '_external').get;
  const detached = new Uint8Array(48);
  structuredClone(detached.buffer, { transfer: [detached.buffer] });
  const odd = [undefined, null, 0, 1, -1, -0, 1.5, NaN, 2 ** 31, 2 ** 32, 2 ** 70, true, false, '', 'x', 'a\0b', '\ud800', 'x'.repeat(70000), Symbol('s'), 1n, {}, [], [1], () => {}, new Proxy({}, {}), Buffer.from('abc'), Buffer.alloc(48), new ArrayBuffer(48),
               new SharedArrayBuffer(48), new Uint8Array(new SharedArrayBuffer(48)), new Uint16Array(24), new Float64Array(0), detached, detached.buffer, globalThis, new Error('x'), new b.KeyObjectHandle(), new b.Sign(), b.parseX509(cert), new SecureContext(), context()];

  // Wrong receivers.
  throws(() => SecureContext());
  for (const x of [...odd, proto]) {
    if (x instanceof SecureContext && x !== proto) continue;
    for (const name of names) for (const args of [[], [key], [undefined, 0, 0]]) throws(() => Reflect.apply(proto[name], x, args));
    throws(() => Reflect.apply(external, x, []));
  }

  // Not begun, and closed.
  const quiet = new Set(['init', 'close', 'getMinProto', 'getMaxProto', 'getTicketKeys', 'setTicketKeys', 'getCertificate', 'getIssuer']);
  const good = { setKey: [key], setCert: [cert], addCACert: [ca], addCRL: [crl], setCipherSuites: ['TLS_AES_128_GCM_SHA256'], setCiphers: ['ALL'], setSigalgs: ['RSA+SHA256'], setECDHCurve: ['P-256'], setDHParam: [dh], setMaxProto: [0], setMinProto: [0],
                 setOptions: [0], setSessionIdContext: ['x'], setSessionTimeout: [1], loadPKCS12: [pfx, pass], setEngineKey: ['x', 'y'], setClientCertEngine: ['x'] };
  const closed = context();
  closed.setKey(key);
  closed.setCert(cert);
  closed.close();
  for (const c of [new SecureContext(), closed]) {
    for (const name of names) if (!quiet.has(name)) throws(() => c[name](...(good[name] ?? [])), 'ERR_INVALID_STATE');
    assert.deepStrictEqual([c.getMinProto(), c.getMaxProto(), c.getCertificate(), c.getIssuer(), c.getTicketKeys().length, c.close()], [0, 0, null, null, 48, undefined]);
    c._external;
    throws(() => internalBinding('tls_wrap').wrap(new (internalBinding('tcp_wrap').TCP)(0), c, true, false));
  }

  // Every value in every place.
  for (const name of names) {
    may(() => context()[name]());
    for (const x of odd) {
      const c = context();
      may(() => c[name](x));
      for (const y of odd) { may(() => c[name](x, y)); if (name === 'init') for (const z of odd) may(() => c[name](x, y, z)); }
      if (good[name]) for (const y of odd) may(() => c[name](good[name][0], y));
    }
  }
  for (const name of ['getBundledRootCertificates', 'getSystemCACertificates', 'getExtraCACertificates', 'getUserRootCertificates', 'resetRootCertStore', 'startLoadingCertificatesOffThread']) {
    may(() => b[name]());
    for (const x of odd) { may(() => b[name](x)); may(() => b[name]([x])); may(() => b[name]([ca, x])); }
  }
  throws(() => b.resetRootCertStore('x'), 'ERR_INVALID_ARG_TYPE');
  for (const bytes of [Buffer.alloc(47), Buffer.alloc(49), detached, 'x'.repeat(48), new ArrayBuffer(48)]) throws(() => context().setTicketKeys(bytes), 'ERR_INVALID_ARG_TYPE');
  throws(() => context().setMinProto(0x305));
  throws(() => context().init(undefined, 5, 5));

  // A store that is shared, one's own, and shared again.
  for (const steps of ['rarl', 'rrarl', 'rarar', 'lrarp', 'rprarl', 'arlrap', 'rir', 'raira']) {
    const c = context();
    for (const step of steps) {
      if (step === 'r') c.addRootCerts();
      if (step === 'a') c.addCACert(ca);
      if (step === 'l') c.addCRL(crl);
      if (step === 'p') c.setAllowPartialTrustChain();
      if (step === 'i') c.init(undefined, 0, 0);
    }
    c.setCert(cert);
  }
  // The shared one stays as it was, whatever a context adds.
  b.resetRootCertStore([ca]);
  {
    const issuer = () => { const c = context(); c.addRootCerts(); c.setCert(file('agent3-cert.pem')); return c.getIssuer(); };
    assert.strictEqual(issuer(), null);
    const c = context();
    c.addRootCerts();
    c.addCACert(file('ca2-cert.pem'));
    assert.strictEqual(issuer(), null);
    // Its own is of what there was when it was given the shared one.
    const late = context();
    late.addRootCerts();
    b.resetRootCertStore([file('ca2-cert.pem')]);
    late.addCRL(crl);
    late.setCert(cert);
    assert(late.getIssuer());
    assert(issuer());
  }

  // Damaged files.
  for (const [name, bytes] of Object.entries({ setKey: key, setCert: Buffer.concat([cert, ca]), addCACert: ca, addCRL: crl, setDHParam: dh })) {
    for (let i = 0; i < 400; i++) {
      const copy = Buffer.from(bytes);
      for (let n = pick(3) + 1; n > 0; n--) copy[pick(copy.length)] = pick(4) ? 65 + pick(26) : pick(256);
      const c = context();
      may(() => c[name](pick(8) ? copy : copy.subarray(0, pick(copy.length))));
      may(() => c.getIssuer());
    }
  }
  for (let i = 0; i < 1500; i++) {
    const copy = Buffer.from(pfx);
    copy[i % copy.length] ^= 1 << pick(8);
    const c = context();
    may(() => c.loadPKCS12(pick(8) ? copy : copy.subarray(0, pick(copy.length)), pass));
    may(() => c.getIssuer());
  }

  // An error that is being made runs setters, and an argument functions, that use the same context.
  {
    let depth = 0, calls = 0;
    const c = context();
    const all = () => {
      if (depth !== 0) return;
      depth++;
      calls++;
      for (const name of names) may(() => c[name](...(good[name] ?? [])));
      may(() => b.resetRootCertStore([ca]));
      may(() => c.init(undefined, 0, 0));
      depth--;
    };
    const properties = ['code', 'library', 'reason', 'opensslErrorStack', 'function', '0'];
    for (const k of properties) {
      Object.defineProperty(Object.prototype, k, { configurable: true, set(value) { all(); Object.defineProperty(this, k, { value, configurable: true, enumerable: true, writable: true }); } });
    }
    for (let i = 0; i < 5; i++) {
      for (const name of names) { may(() => c.init(undefined, 0, 0)); may(() => c[name]('-----BEGIN X-----')); may(() => c[name](1, 2, 3)); may(() => c[name]('x'.repeat(100))); may(() => c[name]('x', 'y')); }
      may(() => b.resetRootCertStore([ca, 'x']));
      may(() => c.loadPKCS12(pfx, Buffer.from('wrong')));
      may(() => c.getTicketKeys());
    }
    for (const k of properties) delete Object.prototype[k];
    c.init(undefined, 0, 0);
    const trap = { toString() { c.close(); return 'x'; } };
    may(() => c.setEngineKey(trap, 'x'));
    c.init(undefined, 0, 0);
    may(() => c.setEngineKey('x', trap));
    c.init(undefined, 0, 0);
    const texts = [ca, ca];
    Object.defineProperty(texts, 0, { get() { b.resetRootCertStore([]); texts.length = 1; return ca; } });
    may(() => b.resetRootCertStore(texts));
    may(() => b.resetRootCertStore(new Proxy([ca], { get() { throw new Error('x'); } })));
    assert(calls > 10);
  }

  // Tickets, whose callback answers anything, throws, or closes what it can.
  {
    const aes = Buffer.alloc(16, 1), hmac = Buffer.alloc(32, 2), name = Buffer.alloc(16, 3), iv = Buffer.alloc(16, 4);
    let sockets = [];
    const answers = [[1, hmac, aes, name, iv], [2, hmac, aes, name, iv], [0, hmac, aes, name, iv], [-1], [], undefined, null, 5, {}, [1], [1, hmac], [1, hmac, aes], [1, hmac, aes, name], [1, hmac, hmac, name, iv], [1, hmac, aes, hmac, iv], [1, hmac, aes, name, aes.subarray(1)],
                     [1, 'x', aes, name, iv], [1, detached, aes, name, iv], [1.5, hmac, aes, name, iv], [2 ** 31 - 1, hmac, aes, name, iv], [-(2 ** 31)], [1, Buffer.alloc(0), aes, name, iv], new Proxy([1], {}),
                     'close', 'init', 'destroy', 'keys', 'gc', 'none'];
    for (const answer of answers) {
      for (const version of ['TLSv1.2', 'TLSv1.3']) {
        const server = tls.createServer({ key, cert, ca, minVersion: version, maxVersion: version, SNICallback: (_, done) => done(null, server._sharedCreds) }, (s) => { s.on('error', () => {}); s.end('x'); });
        const own = server._sharedCreds.context;
        own.enableTicketKeyCallback();
        let asked = 0;
        own.onticketkeycallback = function(given, vector, sealing) {
          asked++;
          assert.deepStrictEqual([this === own, given.length, vector.length, typeof sealing], [true, 16, 16, 'boolean']);
          if (answer === 'close') own.close();
          if (answer === 'init') { own.init(undefined, 0, 0); own.setCert(cert); }
          if (answer === 'destroy') for (const s of sockets) s.destroy();
          if (answer === 'keys') own.setTicketKeys(Buffer.alloc(48, 9));
          if (answer === 'gc') gc();
          return typeof answer === 'string' ? [1, hmac, aes, name, iv] : answer;
        };
        if (answer === 'none') own.onticketkeycallback = 5;
        server.on('connection', (s) => sockets.push(s)).on('tlsClientError', () => {}).listen(0);
        await once(server, 'listening');
        let session;
        for (let i = 0; i < (answer === 'close' ? 1 : 3); i++) {
          const socket = tls.connect({ port: server.address().port, host: '127.0.0.1', servername: 'agent1', rejectUnauthorized: false, session });
          socket.on('session', (s) => { session = s; }).on('error', () => {}).resume();
          await new Promise((r) => socket.once('close', r));
        }
        assert(asked > 0 || answer === 'none', `${version} ${answers.indexOf(answer)}`);
        for (const s of sockets) s.destroy();
        sockets = [];
        server.close();
        await once(server, 'close');
      }
    }
    // What it throws is the process's, as of any event.
    let thrown = 0;
    process.on('uncaughtException', (e) => { assert.strictEqual(e.message, 'ticket'); thrown++; });
    const server = tls.createServer({ key, cert }, (s) => { s.on('error', () => {}); s.end('x'); }).on('tlsClientError', () => {}).listen(0);
    server._sharedCreds.context.enableTicketKeyCallback();
    server._sharedCreds.context.onticketkeycallback = () => { throw new Error('ticket'); };
    await once(server, 'listening');
    const socket = tls.connect({ port: server.address().port, rejectUnauthorized: false }).on('error', () => {}).resume();
    await new Promise((r) => socket.once('close', r));
    server.close();
    await once(server, 'close');
    process.removeAllListeners('uncaughtException');
    assert(thrown > 0);
  }

  // A connection goes on when its context is closed, or gone.
  {
    const server = tls.createServer({ key, cert, ca }, (s) => { s.on('error', () => {}); s.pipe(s); }).listen(0);
    await once(server, 'listening');
    let client = tls.createSecureContext({ ca });
    const socket = tls.connect({ port: server.address().port, secureContext: client, checkServerIdentity: () => {} });
    await once(socket, 'secureConnect');
    client.context.close();
    client = null;
    server._sharedCreds.context.close();
    for (let i = 0; i < 4; i++) { gc(); await new Promise((r) => setImmediate(r)); }
    socket.write('still here');
    assert.strictEqual(String((await once(socket, 'data'))[0]), 'still here');
    assert.strictEqual(socket.getPeerCertificate(true).issuerCertificate.subject.CN, 'ca1');
    socket.destroy();
    // One that asks for its keys, whose object is gone.
    const other = tls.createServer({ key, cert }, (s) => { s.on('error', () => {}); s.end('x'); }).on('tlsClientError', () => {}).listen(0);
    await once(other, 'listening');
    other._sharedCreds.context.enableTicketKeyCallback();
    const last = tls.connect({ port: other.address().port, rejectUnauthorized: false }).on('error', () => {}).resume();
    other.once('connection', () => { other._sharedCreds = null; gc(); });
    await new Promise((r) => last.once('close', r));
    other.close();
    server.close();
  }

  // Many threads, which read the roots at once, and one that ends in the middle.
  {
    const count = b.getBundledRootCertificates().length;
    const source = `
      const { parentPort, workerData } = require('worker_threads');
      const tls = require('tls');
      const { internalBinding } = require('internal/test/binding');
      const b = internalBinding('crypto');
      b.startLoadingCertificatesOffThread();
      for (let i = 0; i < workerData; i++) { const c = new b.SecureContext(); c.init(undefined, 0, 0); c.addRootCerts(); if (i % 5 === 0) c.addCRL(${JSON.stringify(crl.toString())}); if (i % 7 === 0) b.resetRootCertStore(b.getSystemCACertificates().slice(0, 3)); }
      parentPort.postMessage([b.getBundledRootCertificates().length, tls.getCACertificates('bundled').length]);`;
    await Promise.all(Array.from({ length: 6 }, (_, i) => new Promise((resolve, reject) => {
      const worker = new Worker(source, { eval: true, workerData: i === 5 ? 1e9 : 60 });
      worker.on('error', reject).on('message', (out) => assert.deepStrictEqual(out, [count, count])).on('exit', resolve);
      if (i === 5) setTimeout(() => worker.terminate(), 300);
    })));
    // A process that ends while the roots are read.
    for (const more of ['', 'process.exit(0)', 'process.reallyExit(0)', 'new (internalBinding("crypto").SecureContext)()']) {
      for (let i = 0; i < 3; i++) {
        execFileSync(process.execPath, ['--no-warnings', '--expose-internals', '--use-system-ca', '-e', `const { internalBinding } = require('internal/test/binding'); internalBinding('crypto').startLoadingCertificatesOffThread(); ${more}`], { env: { ...process.env, NODE_EXTRA_CA_CERTS: path.join(fixtures, 'ca1-cert.pem') } });
      }
    }
  }

  // Memory.
  const chain = Buffer.concat([cert, ca]);
  const begun = context();
  begun.addRootCerts();
  const rounds = {
    init: () => { context(); const c = context(); c.init(undefined, 0, 0); c.close(); },
    key: () => { const c = context(); c.setKey(key); c.setCert(chain); c.setCert(cert); c.getCertificate(); c.getIssuer(); },
    pfx: () => { const c = context(); c.loadPKCS12(pfx, pass); may(() => c.loadPKCS12(pfx, Buffer.from('wrong'))); may(() => c.loadPKCS12(pfx.subarray(0, 300), pass)); },
    trust: () => { const c = context(); c.addRootCerts(); c.addCACert(ca); c.addCRL(crl); c.addRootCerts(); c.addCRL(crl); },
    refused: () => { const c = context(); may(() => c.setKey(cert)); may(() => c.setCert(key)); may(() => c.addCRL(key)); may(() => c.setCiphers('x')); may(() => c.setECDHCurve('x')); may(() => c.setSessionIdContext('x'.repeat(99))); may(() => c.init('x', 0, 0)); },
    says: () => { begun.setCiphers('AES128-SHA'); begun.setCipherSuites('TLS_AES_128_GCM_SHA256'); begun.setSigalgs('RSA+SHA256'); begun.setECDHCurve('P-256'); begun.setDHParam(dh); begun.setTicketKeys(begun.getTicketKeys()); begun.enableTicketKeyCallback(); begun._external; },
    roots: () => { b.resetRootCertStore([ca]); b.getUserRootCertificates(); may(() => b.resetRootCertStore([ca, 'x'])); const c = context(); c.addRootCerts(); },
    engine: () => { may(() => begun.setEngineKey('x', 'y')); may(() => begun.setClientCertEngine('y')); },
  };
  for (const [name, round] of Object.entries(rounds)) {
    const many = () => { for (let i = 0; i < 1000; i++) { round(); if (i % 100 === 99) gc(); } };
    const settle = async () => { for (let i = 0; i < 3; i++) { gc(); await new Promise((r) => setImmediate(r)); } return process.memoryUsage.rss(); };
    many(); await settle(); many();
    const before = await settle();
    many(); await settle(); many();
    const grown = (await settle()) - before;
    assert(grown < 6e6, `${name}: ${grown}`);
  }
  console.log('crypto context misuse: ok');
})().catch((e) => { console.error(e); process.exit(1); });
