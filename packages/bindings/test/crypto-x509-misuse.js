'use strict';
// The crypto binding's certificates misused: wrong receivers and arguments (where Node aborts or crashes, this must throw),
// handles without a certificate, certificates damaged in every byte, setters of errors' properties that call back in, one
// certificate in many threads, handles that hold their issuers' after a connection; and memory over many rounds. Run with
// --expose-internals --expose-gc, and Node's test/fixtures in FIXTURES. Prints "crypto x509 misuse: ok".
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const tls = require('tls');
const { Worker, MessageChannel, receiveMessageOnPort } = require('worker_threads');
const { internalBinding } = require('internal/test/binding');
const { kHandle } = require('internal/crypto/util');
const b = internalBinding('crypto');
const file = (name) => fs.readFileSync(path.join(process.env.FIXTURES || '/work/node-src-24.13.1/test/fixtures', name));

const throws = (fn, check) => {
  let error;
  try { fn(); } catch (e) { error = e; }
  assert(error, `did not throw: ${fn}`);
  if (check) assert.strictEqual(error.code, check, `${error.code} ${error.message}: ${fn}`);
  return error;
};
// Either is fine, but nothing else than an Error may be thrown.
const may = (fn) => { try { return fn(); } catch (e) { assert(e instanceof Error, `${e}`); } };
let seed = 11;
const pick = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >>> 8) % n; };

(async () => {
  const pem = file('keys/agent1-cert.pem');
  const cert = b.parseX509(pem);
  const der = cert.raw();
  const proto = Object.getPrototypeOf(cert);
  const names = Object.getOwnPropertyNames(proto).filter((n) => n !== 'constructor');
  const secret = crypto.createSecretKey(Buffer.from('secret'));
  const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const detached = new Uint8Array(8);
  structuredClone(detached.buffer, { transfer: [detached.buffer] });
  const empty = new cert.constructor();
  const odd = [undefined, null, 0, 1, -1, -0, 1.5, NaN, 2 ** 32 - 1, 2 ** 32, 2 ** 40, true, '', 'x', 'a\0b', '\ud800', 'x'.repeat(70000), Symbol('s'), 1n, {}, [], () => {}, new Proxy({}, {}), Buffer.from('abc'), new ArrayBuffer(3),
               new SharedArrayBuffer(3), new Uint16Array(2), new Float64Array(0), detached, detached.buffer, new b.KeyObjectHandle(), secret[kHandle], ec.publicKey[kHandle], ec.privateKey[kHandle], globalThis, new Error('x'), empty, new b.Sign(),
               new crypto.X509Certificate(pem), cert];

  // Wrong receivers, and a handle without a certificate.
  throws(() => cert.constructor());
  assert.strictEqual(names.length, 27);
  for (const name of names) {
    for (const x of [...odd, proto]) if (x !== cert && x !== empty) for (const args of [[], ['a', 0], [cert], [ec.privateKey[kHandle]]]) throws(() => Reflect.apply(proto[name], x, args));
    if (name !== 'getIssuerCert') for (const args of [[], ['a', 0], [cert], [ec.privateKey[kHandle]]]) throws(() => empty[name](...args), 'ERR_INVALID_STATE');
    // Every value in every place.
    for (const x of odd) { may(() => cert[name](x)); for (const y of odd) may(() => cert[name](x, y)); }
  }
  assert.strictEqual(empty.getIssuerCert(), undefined);
  throws(() => cert.checkIssued(empty), 'ERR_INVALID_STATE');
  throws(() => cert.checkIssued({}), 'ERR_INVALID_ARG_TYPE');
  throws(() => cert.checkPrivateKey(ec.publicKey[kHandle]), 'ERR_CRYPTO_INVALID_KEYTYPE');
  throws(() => cert.checkPrivateKey(secret[kHandle]), 'ERR_CRYPTO_INVALID_KEYTYPE');
  throws(() => cert.verify(secret[kHandle]), 'ERR_CRYPTO_INVALID_KEYTYPE');
  throws(() => cert.verify(new b.KeyObjectHandle()), 'ERR_INVALID_STATE');
  for (const name of ['checkHost', 'checkEmail', 'checkIP']) {
    throws(() => cert[name](1, 0), 'ERR_INVALID_ARG_TYPE');
    for (const flag of [undefined, -1, 1.5, '1', 2 ** 32]) throws(() => cert[name]('a', flag), 'ERR_INVALID_ARG_TYPE');
  }
  for (const x of odd) {
    for (const f of ['parseX509', 'certVerifySpkac', 'certExportPublicKey', 'certExportChallenge']) {
      if (ArrayBuffer.isView(x)) may(() => b[f](x));
      else if (f === 'parseX509' || !(x instanceof ArrayBuffer || x instanceof SharedArrayBuffer)) throws(() => b[f](x), 'ERR_INVALID_ARG_TYPE');
      else may(() => b[f](x));
    }
  }
  assert.deepStrictEqual(cert.raw(), der);
  // What it gives is the caller's own.
  cert.raw().fill(0);
  cert.toLegacy().raw.fill(0);
  assert.deepStrictEqual(cert.raw(), der);
  assert.strictEqual(cert.toLegacy().subject.CN, 'agent1');

  // Damaged certificates, all of them read: without a usable key, with names that are no text, with times that are none.
  let read = 0, keyless = 0, nameless = 0, timeless = 0;
  const sources = ['keys/agent1-cert.pem', 'keys/ec-cert.pem', 'x509-escaping/alt-0-cert.pem', 'x509-escaping/alt-22-cert.pem', 'x509-escaping/alt-29-cert.pem', 'x509-escaping/info-0-cert.pem', 'x509-escaping/subj-0-cert.pem'].map((n) => b.parseX509(file(n)).raw());
  for (const source of sources) {
    for (let i = 0; i < source.length; i++) {
      const copy = Buffer.from(source);
      copy[i] ^= 1 << pick(8);
      if (pick(3) === 0) copy[pick(copy.length)] = pick(256);
      const damaged = may(() => b.parseX509(copy));
      if (!damaged) continue;
      read++;
      for (const name of names) may(() => damaged[name]());
      const legacy = damaged.toLegacy();
      if (!may(() => damaged.publicKey())) { keyless++; assert.strictEqual(legacy.bits, undefined); }
      if (Object.values(legacy.issuer).flat().includes('') || Object.values(legacy.subject).flat().includes('')) nameless++;
      if (Number.isNaN(damaged.validToDate().getTime()) || Number.isNaN(damaged.validFromDate().getTime())) timeless++;
      may(() => damaged.checkHost('example.com', 0));
      may(() => damaged.checkIP('127.0.0.1', 0));
      may(() => damaged.checkEmail('a@example.com', 0));
      may(() => damaged.checkIssued(cert));
      may(() => cert.checkIssued(damaged));
      may(() => damaged.checkPrivateKey(ec.privateKey[kHandle]));
      may(() => damaged.verify(ec.publicKey[kHandle]));
      assert.deepStrictEqual(structuredClone(new crypto.X509Certificate(copy)).raw, damaged.raw());
    }
  }
  assert(read > 1000 && keyless > 10 && nameless > 2 && timeless > 5, `${[read, keyless, nameless, timeless]}`);
  const spkac = Buffer.from(file('keys/rsa_spkac.spkac').toString(), 'base64');
  for (let i = 0; i < spkac.length; i++) {
    const copy = Buffer.from(spkac);
    copy[i] ^= 1 << pick(8);
    const text = Buffer.from(copy.toString('base64'));
    for (const f of ['certVerifySpkac', 'certExportPublicKey', 'certExportChallenge']) { may(() => b[f](text)); may(() => b[f](text.subarray(0, i))); }
  }

  // An error, or an object, that is being made runs setters that use the same handle.
  {
    let depth = 0, calls = 0;
    const properties = ['code', 'library', 'reason', 'subject', 'raw', 'CN', '0'];
    for (const k of properties) {
      Object.defineProperty(Object.prototype, k, { configurable: true, set(value) {
        if (depth === 0) { depth++; calls++; for (const name of names) may(() => cert[name]('x', 0)); may(() => b.parseX509(der.subarray(0, 50))); depth--; }
        Object.defineProperty(this, k, { value, configurable: true, enumerable: true, writable: true });
      } });
    }
    for (let i = 0; i < 20; i++) {
      may(() => b.parseX509(der.subarray(0, 100)));
      may(() => cert.checkHost('a\0b', 0));
      may(() => cert.checkHost(1, 0));
      may(() => empty.pem());
      cert.toLegacy();
    }
    for (const k of properties) delete Object.prototype[k];
    assert(calls > 10);
  }

  // One certificate in many threads, which look at it at once.
  {
    const own = new crypto.X509Certificate(pem);
    const want = JSON.stringify(own.toLegacyObject());
    await Promise.all(Array.from({ length: 6 }, () => new Promise((resolve, reject) => {
      const worker = new Worker(`
        const { parentPort } = require('worker_threads');
        parentPort.once('message', (cert) => {
          let out;
          for (let i = 0; i < 300; i++) { out = JSON.stringify(cert.toLegacyObject()); cert.publicKey; cert.ca; cert.checkIssued(cert); cert.checkHost('agent1'); structuredClone(cert); }
          parentPort.postMessage(out);
        });`, { eval: true });
      worker.on('error', reject).on('message', (out) => { assert.strictEqual(out, want); }).on('exit', resolve);
      worker.postMessage(own);
      for (let i = 0; i < 100; i++) own.toLegacyObject();
    })));
    const { port1, port2 } = new MessageChannel();
    port1.postMessage([own, own]);
    const [one, two] = receiveMessageOnPort(port2).message;
    assert(one.raw.equals(two.raw));
    // Sent and never read.
    for (let i = 0; i < 100; i++) port1.postMessage(own);
    port1.close();
  }

  // A connection's certificates, with the issuers that came along, after it is gone.
  {
    const chain = Buffer.concat([file('keys/agent6-cert.pem')]);
    const server = tls.createServer({ key: file('keys/agent6-key.pem'), cert: chain, ca: [file('keys/ca3-cert.pem')], requestCert: true, rejectUnauthorized: false }, (s) => { s.on('error', () => {}); s.end('x'); }).listen(0);
    await new Promise((r) => server.once('listening', r));
    const kept = [];
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => {
        const socket = tls.connect({ port: server.address().port, rejectUnauthorized: false, key: file('keys/agent1-key.pem'), cert: pem }, () => {
          kept.push(socket.getPeerX509Certificate(), socket.getX509Certificate());
          assert.strictEqual(socket.getPeerCertificate(true).subject.CN, kept.at(-2).toLegacyObject().subject.CN);
        });
        socket.on('error', () => {}).on('close', resolve).resume();
      });
    }
    server.close();
    gc();
    for (const x of kept) {
      assert(x.toLegacyObject().raw.equals(x.raw));
      for (let at = x, i = 0; at && i < 5; i++) { at.toString(); const next = at.issuerCertificate; if (next) assert.strictEqual(at.issuerCertificate, next); at = next; }
    }
    assert(kept[0].issuerCertificate);
  }

  // Memory.
  const damaged = Buffer.from(der);
  damaged[200] ^= 0xff;
  const alt = b.parseX509(file('x509-escaping/alt-0-cert.pem'));
  const good = file('keys/rsa_spkac.spkac');
  const rounds = {
    parse: () => { b.parseX509(pem); b.parseX509(der); },
    refused: () => { may(() => b.parseX509(der.subarray(0, 500))); may(() => b.parseX509(damaged)); may(() => cert.checkHost('a\0b', 0)); },
    legacy: () => { cert.toLegacy(); alt.toLegacy(); },
    each: () => { for (const name of names) if (!/^check|^verify/.test(name)) cert[name](); },
    check: () => { cert.checkHost('agent1', 0); cert.checkHost('nope', 0); cert.checkEmail('a@b', 0); cert.checkIP('::1', 0); cert.checkIssued(cert); cert.checkPrivateKey(ec.privateKey[kHandle]); cert.verify(ec.publicKey[kHandle]); },
    clone: () => { structuredClone(new crypto.X509Certificate(pem)); },
    spkac: () => { b.certVerifySpkac(good); b.certExportPublicKey(good); b.certExportChallenge(good); b.certExportChallenge(good.subarray(0, 100)); },
  };
  for (const [name, round] of Object.entries(rounds)) {
    const many = () => { for (let i = 0; i < 1000; i++) { round(); if (i % 250 === 249) gc(); } };
    const settle = async () => { for (let i = 0; i < 3; i++) { gc(); await new Promise((r) => setImmediate(r)); } return process.memoryUsage.rss(); };
    many(); many();
    // The allocator may take a large piece at once, in one measurement; what leaks grows in each.
    let before = await settle(), grown;
    for (let i = 0; i < 4; i++) {
      many(); many();
      const now = await settle();
      grown = (now - before) / 2000;
      before = now;
      if (grown < 2500) break;
    }
    assert(grown < 2500, `${name}: ${Math.round(grown)} bytes a round`);
  }
  console.log('crypto x509 misuse: ok');
})().catch((e) => { console.error(e); process.exit(1); });
