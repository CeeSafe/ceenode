'use strict';
// The crypto binding's key agreement and derivation misused: wrong receivers and arguments (where Node aborts or crashes,
// this must throw), objects used from a getter, keys of other kinds and other curves; data that changes or goes while a
// job has it, handles that get another key; many jobs at once, one library context of OpenSSL's to each; jobs run twice;
// a search for a prime given up when its worker is ended; and memory over many rounds.
// Run with --expose-internals --expose-gc. Prints "crypto derive misuse: ok".
const assert = require('assert');
const crypto = require('crypto');
const { Worker } = require('worker_threads');
const { internalBinding } = require('internal/test/binding');
const { kHandle } = require('internal/crypto/util');
const b = internalBinding('crypto');

const throws = (fn, check) => {
  let error;
  try { fn(); } catch (e) { error = e; }
  assert(error, `did not throw: ${fn}`);
  if (check) assert.strictEqual(error.code, check, `${error.code} ${error.message}: ${fn}`);
  return error;
};
// Either is fine, but nothing else than an Error may be thrown.
const may = (fn) => { try { return fn(); } catch (e) { assert(e instanceof Error, `${e}`); } };
const SYNC = b.kCryptoJobSync, ASYNC = b.kCryptoJobAsync, SIGN = b.kSignJobModeSign, VERIFY = b.kSignJobModeVerify;
const H = (key) => key[kHandle];
const pair = (...args) => { const { publicKey, privateKey } = crypto.generateKeyPairSync(...args); return [H(publicKey), H(privateKey)]; };
const pairs = {
  ec: pair('ec', { namedCurve: 'P-256' }), p384: pair('ec', { namedCurve: 'P-384' }), x: pair('x25519'), x448: pair('x448'), dh: pair('dh', { group: 'modp5' }), dh1: pair('dh', { group: 'modp1' }),
  rsa: pair('rsa', { modulusLength: 1024 }), ed: pair('ed25519'), dsa: pair('dsa', { modulusLength: 1024, divisorLength: 160 }), kem: pair('ml-kem-512'), pq: pair('ml-dsa-44'),
};
const keyObjects = ['ec', 'x25519'].map((kind) => crypto.generateKeyPairSync(kind, { namedCurve: 'P-256' })).flatMap((p) => [p.publicKey, p.privateKey]);
const secret = H(crypto.createSecretKey(Buffer.from('secret')));
const after = (job) => new Promise((r) => { job.ondone = (error, result) => r([error, result]); job.run(); });
const none = [undefined, undefined, undefined];
const data = Buffer.from('abcdefgh');
const prime = crypto.getDiffieHellman('modp5').getPrime();

(async () => {
  const detached = new Uint8Array(8);
  structuredClone(detached.buffer, { transfer: [detached.buffer] });
  const odd = [undefined, null, 0, 1, 2, 3, 6, -1, -0, 1.5, NaN, 2 ** 31, 2 ** 32 - 1, 2 ** 40, true, false, '', 'x', 'sha1', 'prime256v1', 'modp5', 'KMAC128', 'x'.repeat(5000), 'a\0b', '\ud800', Symbol('s'), 1n, {}, [], () => {}, new Proxy({}, {}),
               data, Buffer.alloc(64), Buffer.alloc(300, 0xff), new ArrayBuffer(3), new SharedArrayBuffer(3), new Uint16Array(2), new Float64Array(0), detached, detached.buffer, new b.KeyObjectHandle(), secret, globalThis, new Error('x'),
               new b.HashJob(1, 'md5', data), new b.DiffieHellman(prime, 2), new b.DiffieHellmanGroup('modp5'), new b.ECDH('prime256v1'), ...Object.values(pairs).flat(), ...keyObjects, crypto.createSecretKey(data)];

  // Wrong receivers, one another's among them.
  const classes = { DiffieHellman: () => new b.DiffieHellman(prime, 2), DiffieHellmanGroup: () => new b.DiffieHellmanGroup('modp5'), ECDH: () => new b.ECDH('prime256v1') };
  for (const [name, make] of Object.entries(classes)) {
    const proto = b[name].prototype;
    throws(() => b[name](prime, 2));
    throws(() => new b[name]());
    for (const method of Object.keys(proto)) {
      for (const x of [...odd, proto]) if (!(x instanceof b[name]) || x === proto) for (const args of [[], [data], [4]]) throws(() => Reflect.apply(proto[method], x, args));
      for (const x of odd) for (const args of [[], [x], [x, x]]) { const o = make(); may(() => o[method](...args)); may(() => o.computeSecret(data)); may(() => o.generateKeys()); may(() => o[method](...args)); }
    }
    for (const x of odd) { may(() => new b[name](x)); may(() => new b[name](x, 2)); may(() => new b[name](prime, x)); may(() => new b[name](x, x)); may(() => new b[name](x, x, x)); }
    // A class of JavaScript's that has it for its base, and a constructor that is another's.
    class More extends b[name] {}
    assert(new More(...name === 'DiffieHellman' ? [prime, 2] : name === 'ECDH' ? ['prime256v1'] : ['modp5']).generateKeys !== undefined);
    may(() => Reflect.construct(b[name], ['modp5'], Object));
  }
  const getter = Object.getOwnPropertyDescriptor(classes.DiffieHellman(), 'verifyError').get;
  if (getter) for (const x of odd) if (!(x instanceof b.DiffieHellman)) throws(() => Reflect.apply(getter, x, []));
  // What JavaScript does to Object is none of the binding's.
  {
    const { defineProperty } = Object;
    Object.prototype.value = 5;
    Object.defineProperty = () => { throw new Error('not to be called'); };
    try { assert.strictEqual(typeof new b.DiffieHellman(prime, 2).verifyError, 'number'); } finally { Object.defineProperty = defineProperty; delete Object.prototype.value; }
  }
  for (const x of odd) for (const args of [[x, 'prime256v1', 4], [data, x, 4], [Buffer.alloc(65, 4), 'prime256v1', x], [x], [x, x, x]]) may(() => b.ECDHConvertKey(...args));
  may(() => b.ECDHConvertKey());

  // Every value in every place of every job. What would only take long is left out.
  const slow = new Set([2 ** 31, 2 ** 32 - 1]);
  const wrapped = new b.KEMEncapsulateJob(SYNC, pairs.kem[0], ...none).run()[1][1];
  const jobs = {
    DHBitsJob: [[SYNC, pairs.dh[0], pairs.dh[1]], [SYNC, pairs.x[0], pairs.x[1]]],
    ECDHBitsJob: [[SYNC, pairs.ec[0], pairs.ec[1]], [SYNC, pairs.x448[0], pairs.x448[1]]],
    HKDFJob: [[SYNC, 'sha256', secret, data, data, 32], [SYNC, 'sha256', crypto.createSecretKey(data), data, data, 32]],
    PBKDF2Job: [[SYNC, data, data, 2, 32, 'sha256']],
    ScryptJob: [[SYNC, data, data, 16, 1, 1, 1 << 20, 32]],
    Argon2Job: [[SYNC, data, data, 1, 32, 8, 1, data, data, 2]],
    KEMEncapsulateJob: [[SYNC, pairs.kem[0], ...none], [SYNC, data, b.kKeyFormatPEM, undefined, null]],
    KEMDecapsulateJob: [[SYNC, pairs.kem[1], ...none, wrapped], [SYNC, data, b.kKeyFormatPEM, undefined, null, wrapped]],
    KmacJob: [[SYNC, SIGN, secret, 'KMAC256', data, 32, data, undefined], [SYNC, VERIFY, secret, 'KMAC128', undefined, 32, data, data]],
  };
  for (const [name, lists] of Object.entries(jobs)) {
    throws(() => new b[name]());
    throws(() => b[name](...lists[0]));
    for (const args of lists) {
      for (let i = 0; i < args.length; i++) {
        for (const x of odd) {
          if (name === 'Argon2Job' && (i === 4 || i === 6) && slow.has(x)) continue;
          const job = may(() => new b[name](...args.toSpliced(i, 1, x)));
          if (job && i === 0 && x === ASYNC) await after(job); else if (job) may(() => job.run());
        }
      }
      for (let n = 0; n < args.length; n++) { const job = may(() => new b[name](...args.slice(0, n))); if (job) may(() => job.run()); }
      const again = may(() => new b[name](...args));
      if (again) for (let i = 0; i < 3; i++) may(() => again.run());
      const later = may(() => new b[name](ASYNC, ...args.slice(1)));
      if (later) { const done = after(later); may(() => later.run()); await done; }
    }
  }
  // Keys of every kind, with one another.
  for (const one of Object.values(pairs).flat()) {
    for (const two of [...Object.values(pairs).flat(), secret, new b.KeyObjectHandle()]) {
      for (const name of ['DHBitsJob', 'ECDHBitsJob']) { const job = may(() => new b[name](SYNC, one, two)); if (job) may(() => job.run()); }
    }
    may(() => new b.KEMEncapsulateJob(SYNC, one, ...none).run());
    may(() => new b.KEMDecapsulateJob(SYNC, one, ...none, data).run());
    throws(() => new b.HKDFJob(SYNC, 'sha256', one, data, data, 32));
    throws(() => new b.KmacJob(SYNC, SIGN, one, 'KMAC128', undefined, 32, data, undefined));
  }
  throws(() => new b.DHBitsJob(SYNC, pairs.dh[0], pairs.dh[0]), 'ERR_CRYPTO_INVALID_KEYTYPE');
  throws(() => new b.ECDHBitsJob(SYNC, pairs.ec[1], pairs.ec[1]), 'ERR_CRYPTO_INVALID_KEYTYPE');

  // An ECDH whose key is replaced while its argument is read, and points of every length and with each byte changed.
  {
    const e = new b.ECDH('prime256v1'), other = new b.ECDH('prime256v1');
    e.generateKeys(); other.generateKeys();
    const key = e.getPrivateKey();
    for (const form of [2, 4, 6]) {
      const point = other.getPublicKey(form);
      assert(e.computeSecret(point).equals(other.computeSecret(e.getPublicKey(form))));
      for (let i = 0; i < point.length; i++) {
        const wrong = Buffer.from(point);
        wrong[i] ^= 1;
        for (const p of [wrong, point.subarray(0, i), Buffer.concat([point, point.subarray(0, i + 1)])]) { may(() => e.computeSecret(p)); may(() => b.ECDHConvertKey(p, 'prime256v1', 4)); may(() => new b.ECDH('prime256v1').setPublicKey(p)); }
      }
    }
    for (let i = 0; i < 40; i++) may(() => e.setPrivateKey(Buffer.alloc(i, 0xff)));
    e.setPrivateKey(key);
    assert(e.computeSecret(other.getPublicKey(4)).equals(other.computeSecret(e.getPublicKey(4))));
  }

  // What a job has is its own: data that changes or goes, and handles that get another key. Many at once.
  {
    const makes = {
      hkdf: (m, k, p) => new b.HKDFJob(m, 'sha512', k(secret), p(data), p(data), 100), pbkdf2: (m, k, p) => new b.PBKDF2Job(m, p(data), p(data), 50, 100, 'sha256'), scrypt: (m, k, p) => new b.ScryptJob(m, p(data), p(data), 64, 2, 1, 1 << 22, 100),
      argon2: (m, k, p) => new b.Argon2Job(m, p(data), p(data), 1, 40, 64, 1, p(data), p(data), 2), argon2lanes: (m, k, p) => new b.Argon2Job(m, p(data), p(data), 4, 40, 256, 1, p(data), p(data), 1),
      decapsulate: (m, k, p) => new b.KEMDecapsulateJob(m, k(pairs.kem[1]), ...none, p(wrapped)), kmac: (m, k, p) => new b.KmacJob(m, SIGN, k(secret), 'KMAC256', p(data), 100, p(data), undefined),
      kmacVerify: (m, k, p) => new b.KmacJob(m, VERIFY, k(secret), 'KMAC256', p(data), 8, p(data), p(data)), x: (m, k) => new b.ECDHBitsJob(m, k(pairs.x[0]), k(pairs.x[1])), ec: (m, k) => new b.ECDHBitsJob(m, k(pairs.ec[0]), k(pairs.ec[1])), dh: (m, k) => new b.DHBitsJob(m, k(pairs.dh[0]), k(pairs.dh[1])),
    };
    const kinds = new Map([[secret, b.kKeyTypeSecret], ...Object.values(pairs).flatMap(([one, two]) => [[one, b.kKeyTypePublic], [two, b.kKeyTypePrivate]])]);
    const clone = (h) => {
      const k = new b.KeyObjectHandle(), type = kinds.get(h);
      if (type === b.kKeyTypeSecret) k.init(type, h.export()); else k.init(type, h.export(b.kKeyFormatDER, type === b.kKeyTypePublic ? b.kKeyEncodingSPKI : b.kKeyEncodingPKCS8, undefined, undefined), b.kKeyFormatDER, type === b.kKeyTypePublic ? b.kKeyEncodingSPKI : b.kKeyEncodingPKCS8, undefined);
      return k;
    };
    const waiting = [];
    for (const [name, make] of Object.entries(makes)) {
      const [error, expected] = make(SYNC, (k) => k, (p) => p).run();
      assert.strictEqual(error, undefined, name);
      for (let i = 0; i < 25; i++) {
        const parts = [], handles = [];
        waiting.push(after(make(ASYNC, (k) => { handles.push(clone(k)); return handles.at(-1); }, (p) => { parts.push(new Uint8Array(p)); return parts.at(-1); })).then(([e, r]) => { assert.strictEqual(e, undefined, name); assert.deepStrictEqual(r, expected, name); }));
        for (const k of handles) may(() => k.init(b.kKeyTypeSecret, Buffer.alloc(32, 1)));
        if (i % 2) parts.forEach((p) => p.fill(0)); else structuredClone(null, { transfer: parts.map((p) => p.buffer) });
      }
      gc();
    }
    await Promise.all(waiting);
    for (const make of Object.values(makes)) for (let i = 0; i < 50; i++) make(ASYNC, (k) => k, (p) => p);
    gc();
  }

  // A search that would take long ends with its worker.
  {
    const worker = new Worker(`const { internalBinding } = require('internal/test/binding'); require('worker_threads').parentPort.postMessage(0); new (internalBinding('crypto').DiffieHellman)(8000, 2);`, { eval: true });
    await new Promise((r) => worker.once('message', r));
    await new Promise((r) => setTimeout(r, 200));
    const start = Date.now();
    await worker.terminate();
    assert(Date.now() - start < 20000);
  }

  // Memory.
  const big = crypto.randomBytes(1 << 14);
  const e = new b.ECDH('prime256v1'); e.generateKeys();
  const point = e.getPublicKey(4), key = e.getPrivateKey();
  const small = Buffer.from([23]);
  const rounds = {
    dh: () => { const dh = new b.DiffieHellman(small, 5); may(() => dh.generateKeys()); dh.setPrivateKey(Buffer.from([3])); may(() => dh.computeSecret(Buffer.from([4]))); dh.setPublicKey(big.subarray(0, 100)); dh.getPrime(); may(() => dh.computeSecret(big)); dh.verifyError; },
    group: () => { const dh = new b.DiffieHellmanGroup('modp14'); dh.setPrivateKey(small); dh.getPrime(); may(() => new b.DiffieHellmanGroup('x')); may(() => new b.DiffieHellman(big, 0)); },
    ecdh: () => { const t = new b.ECDH('prime256v1'); t.setPrivateKey(key); t.computeSecret(point); t.setPublicKey(point); may(() => t.setPrivateKey(big)); may(() => t.setPublicKey(big)); b.ECDHConvertKey(point, 'prime256v1', 2); may(() => b.ECDHConvertKey(big, 'prime256v1', 2)); },
    curves: () => { b.getCurves(); },
    bits: () => { new b.DHBitsJob(SYNC, pairs.x[0], pairs.x[1]).run(); new b.ECDHBitsJob(SYNC, pairs.ec[0], pairs.ec[1]).run(); may(() => new b.DHBitsJob(SYNC, pairs.p384[0], pairs.ec[1]).run()); },
    hkdf: () => { new b.HKDFJob(SYNC, 'sha256', secret, big, big, 1000).run(); may(() => new b.HKDFJob(SYNC, 'sha256', secret, big, big, 0).run()); may(() => new b.HKDFJob(SYNC, 'nope', secret, big, big, 0)); },
    pbkdf2: () => { new b.PBKDF2Job(SYNC, big, big, 1, 1000, 'sha1').run(); may(() => new b.PBKDF2Job(SYNC, big, big, 0, 10, 'sha1').run()); },
    scrypt: () => { new b.ScryptJob(SYNC, big, big, 2, 1, 1, 1 << 20, 1000).run(); may(() => new b.ScryptJob(SYNC, big, big, 3, 1, 1, 1 << 20, 10)); },
    argon2: () => { new b.Argon2Job(SYNC, data, data, 1, 1000, 8, 1, data, data, 2).run(); may(() => new b.Argon2Job(SYNC, big, big, 0, 10, 8, 1, big, big, 2)); },
    kem: () => { new b.KEMEncapsulateJob(SYNC, pairs.kem[0], ...none).run(); new b.KEMDecapsulateJob(SYNC, pairs.kem[1], ...none, wrapped).run(); may(() => new b.KEMDecapsulateJob(SYNC, pairs.kem[1], ...none, data).run()); may(() => new b.KEMEncapsulateJob(SYNC, pairs.ed[0], ...none).run()); },
    kmac: () => { new b.KmacJob(SYNC, SIGN, secret, 'KMAC256', data, 1000, big, undefined).run(); new b.KmacJob(SYNC, VERIFY, secret, 'KMAC256', data, 100, big, data).run(); may(() => new b.KmacJob(SYNC, SIGN, secret, 'KMAC256', big, 10, big, undefined).run()); },
  };
  for (const [name, round] of Object.entries(rounds)) {
    const many = () => { for (let i = 0; i < 1000; i++) { round(); if (i % 500 === 499) gc(); } };
    const settle = async () => { for (let i = 0; i < 3; i++) { gc(); await new Promise((r) => setImmediate(r)); } return process.memoryUsage.rss(); };
    many(); many();
    // The allocator may take a large piece at once, in one measurement; what leaks grows in each.
    let before = await settle(), grown;
    for (let i = 0; i < 4; i++) {
      many(); many();
      const now = await settle();
      grown = (now - before) / 2000;
      before = now;
      if (grown < 1500) break;
    }
    assert(grown < 1500, `${name}: ${Math.round(grown)} bytes a round`);
  }
  console.log('crypto derive misuse: ok');
})().catch((e) => { console.error(e); process.exit(1); });
