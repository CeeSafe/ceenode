'use strict';
// The crypto binding's ciphers misused: wrong receivers and arguments (where Node aborts or crashes, this must throw),
// methods in every order, among them after the end, keys, IVs and tags of every length, data that changes or goes while a
// job has it, handles that get another key, jobs run twice; a warning, and setters of errors' properties, that call back
// into the object, of digests, keys and signatures too; and memory over many rounds. Run with --expose-internals --expose-gc. Prints "crypto cipher misuse: ok".
const assert = require('assert');
const crypto = require('crypto');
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
const SYNC = b.kCryptoJobSync, ASYNC = b.kCryptoJobAsync;
const ENC = b.kWebCryptoCipherEncrypt, DEC = b.kWebCryptoCipherDecrypt;
const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 });
const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const secret = (n) => crypto.createSecretKey(Buffer.alloc(n, 7))[kHandle];
const H = (key) => key[kHandle];
const after = (job) => new Promise((r) => { job.ondone = (error, result) => r([error, result]); job.run(); });
const bytes = (n) => Buffer.alloc(n, 5);
const names = [...b.getCiphers()];
const none = [undefined, undefined, undefined];

(async () => {
  const data = Buffer.from('abc');
  const odd = [undefined, null, 0, 1, 2, 3, -1, -0, 1.5, NaN, 2 ** 31, 2 ** 32 - 1, 2 ** 40, true, false, '', 'x', 'sha1', 'aes-128-gcm', 'x'.repeat(5000), 'a\0b', '\ud800', Symbol('s'), 1n, {}, [], () => {}, new Proxy({}, {}),
               data, bytes(12), bytes(16), new ArrayBuffer(3), new SharedArrayBuffer(3), new Uint16Array(2), new Float64Array(0), structuredClone(new ArrayBuffer(8)), new b.KeyObjectHandle(), secret(16),
               H(rsa.publicKey), H(rsa.privateKey), H(ec.privateKey), rsa.privateKey, new b.HashJob(1, 'md5', data), new b.CipherBase(true, 'aes-128-gcm', bytes(16), bytes(12), 16), globalThis, new Error('x')];
  const detached = new Uint8Array(8);
  structuredClone(detached.buffer, { transfer: [detached.buffer] });
  odd.push(detached, detached.buffer);

  // Wrong receivers.
  const proto = b.CipherBase.prototype;
  const methods = Object.keys(proto);
  assert.deepStrictEqual(methods, ['update', 'final', 'setAutoPadding', 'getAuthTag', 'setAuthTag', 'setAAD']);
  throws(() => b.CipherBase(true, 'aes-128-cbc', bytes(16), bytes(16), -1));
  for (const name of methods) {
    for (const x of [...odd, proto]) if (!(x instanceof b.CipherBase) || x === proto) for (const args of [[], [data, 0], [data, 'utf8']]) throws(() => Reflect.apply(proto[name], x, args));
  }

  // Every value in every place.
  const places = {
    CipherBase: [[true, 'aes-128-gcm', bytes(16), bytes(12), 16], [false, 'aes-128-cbc', secret(16), bytes(16), -1], [true, 'aes-128-ecb', bytes(16), null, -1], [false, 'aes-128-ccm', bytes(16), bytes(12), 4]],
    AESCipherJob: [[SYNC, ENC, secret(16), data, b.kKeyVariantAES_GCM_128, bytes(12), 16, data], [SYNC, DEC, secret(16), bytes(16), b.kKeyVariantAES_OCB_128, bytes(12), bytes(16), data],
                   [SYNC, ENC, secret(16), data, b.kKeyVariantAES_CTR_128, bytes(16), 64], [SYNC, DEC, secret(16), bytes(16), b.kKeyVariantAES_CBC_128, bytes(16)], [SYNC, ENC, secret(16), bytes(16), b.kKeyVariantAES_KW_128]],
    ChaCha20Poly1305CipherJob: [[SYNC, ENC, secret(32), data, bytes(12), 16, data], [SYNC, DEC, secret(32), data, bytes(12), bytes(16), data]],
    RSACipherJob: [[SYNC, ENC, H(rsa.publicKey), data, b.kKeyVariantRSA_OAEP, 'sha1', data], [SYNC, DEC, H(rsa.privateKey), bytes(128), b.kKeyVariantRSA_OAEP, 'sha1', undefined]],
  };
  for (const [name, all] of Object.entries(places)) {
    if (name !== 'CipherBase') throws(() => b[name](...all[0]));
    for (const args of all) {
      for (let i = 0; i < args.length; i++) {
        for (const x of odd) {
          const made = may(() => new b[name](...args.toSpliced(i, 1, x)));
          if (!made) continue;
          if (name === 'CipherBase') { may(() => made.setAAD(data, 3)); may(() => made.update(data)); may(() => made.final()); may(() => made.getAuthTag()); } else {
            if (i === 0 && x === ASYNC) await after(made); else may(() => made.run());
          }
        }
      }
      for (let n = 0; n < args.length; n++) { const made = may(() => new b[name](...args.slice(0, n))); if (made && name !== 'CipherBase') may(() => made.run()); }
    }
  }
  throws(() => new b.CipherBase(), 'ERR_MISSING_ARGS');
  throws(() => new b.AESCipherJob(SYNC, 2, secret(16), data, 0, bytes(16), 1));
  throws(() => new b.AESCipherJob(SYNC, ENC, secret(16), data, 15, bytes(16), 1));
  throws(() => new b.AESCipherJob(SYNC, ENC, H(rsa.publicKey), data, 0, bytes(16), 1));
  throws(() => new b.RSACipherJob(SYNC, ENC, secret(16), data, b.kKeyVariantRSA_OAEP, 'sha1'));
  for (const name of ['aes-128-gcm', 'aes-128-ccm', 'aes-128-ocb', 'chacha20-poly1305', 'aes-128-cbc', 'aes-128-ctr', 'id-aes128-wrap', 'aes-128-xts']) {
    const { keyLength, ivLength } = b.getCipherInfo({}, name);
    for (const way of [true, false]) {
      for (const method of methods) {
        for (const x of odd) for (const y of [undefined, 0, -1, 2 ** 31 - 1, 'hex', 'utf8', x]) {
          const c = new b.CipherBase(way, name, Buffer.from([...Array(keyLength).keys()]), bytes(ivLength), 16);
          may(() => c[method](x, y));
          may(() => c[method](y, x));
          may(() => c[method]());
        }
      }
    }
  }
  for (const f of ['publicEncrypt', 'privateDecrypt', 'privateEncrypt', 'publicDecrypt']) {
    const pem = Buffer.from(rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }));
    for (const args of [[H(rsa.privateKey), ...none, data, 1, undefined, undefined], [pem, b.kKeyFormatPEM, undefined, undefined, bytes(128), 4, 'sha1', data]]) {
      for (let i = 0; i < args.length; i++) for (const x of odd) may(() => b[f](...args.toSpliced(i, 1, x)));
      for (let n = 0; n < args.length; n++) may(() => b[f](...args.slice(0, n)));
    }
    throws(() => b[f](secret(16), ...none, data, 1, undefined, undefined));
    // Data and labels of each length.
    for (let n = 0; n <= 130; n++) for (const padding of [1, 3, 4, 5]) { may(() => b[f](H(rsa.privateKey), ...none, bytes(n), padding, undefined, undefined)); if (padding === 4) may(() => b[f](H(rsa.privateKey), ...none, bytes(n), 4, 'sha1', bytes(n * 9))); }
  }
  for (const x of odd) for (const y of odd.slice(0, 16)) { may(() => b.getCipherInfo(x, y)); may(() => b.getCipherInfo({}, x, y)); may(() => b.getCipherInfo({}, 'aes-128-ccm', x, y)); }
  throws(() => b.getCipherInfo(), 'ERR_INVALID_ARG_TYPE');
  throws(() => b.getCipherInfo(1, 'aes-128-cbc'));

  // Keys, IVs and tags of every length, with every cipher.
  for (const name of names) {
    const { keyLength, ivLength = 0 } = b.getCipherInfo({}, name);
    for (const way of [true, false]) {
      for (let n = 0; n <= 70; n++) {
        for (const [key, iv, tag] of [[n, ivLength, 16], [keyLength, n, 16], [keyLength, ivLength, n], [keyLength, n * 40, -1]]) {
          const c = may(() => new b.CipherBase(way, name, crypto.randomBytes(key), bytes(iv), tag));
          if (!c) continue;
          may(() => c.setAuthTag(bytes(n)));
          may(() => c.setAAD(bytes(n), n));
          may(() => c.update(bytes(n)));
          may(() => c.update(bytes(n * 3)));
          may(() => c.final());
          may(() => c.getAuthTag());
        }
      }
    }
  }
  // Methods in any order.
  let seed = 1;
  const pick = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  for (let i = 0; i < 30000; i++) {
    const name = names[pick(names.length)];
    const { keyLength, ivLength = 0 } = b.getCipherInfo({}, name);
    const c = may(() => new b.CipherBase(pick(2) === 0, name, crypto.randomBytes(keyLength), bytes(ivLength), 16));
    if (!c) continue;
    for (let j = 0; j < 8; j++) {
      const n = [0, 1, 8, 15, 16, 17, 24, 64, 1007, 1008, 1009, 1024, 1040, 5000][pick(14)];
      may([() => c.update(bytes(n)), () => c.update('é'.repeat(n), 'utf8'), () => c.final(), () => c.setAutoPadding(pick(2) === 0), () => c.getAuthTag(), () => c.setAuthTag(bytes(16)), () => c.setAAD(bytes(n), n), () => c.setAAD(bytes(n), -1)][pick(8)]);
    }
  }
  // The end is the end.
  {
    const c = new b.CipherBase(true, 'aes-128-gcm', bytes(16), bytes(12), -1);
    c.final();
    throws(() => c.final(), 'ERR_CRYPTO_INVALID_STATE');
    throws(() => c.update('x'));
    assert.strictEqual(c.setAAD(data, 1), false);
    assert.strictEqual(c.setAutoPadding(true), false);
    const tag = c.getAuthTag();
    assert.strictEqual(tag.length, 16);
    tag.fill(0);
    assert.notDeepStrictEqual(c.getAuthTag(), tag);
  }

  // Too short a key is refused in every mode.
  for (const n of [0, 1, 5, 15, 23, 31]) {
    for (const variant of ['CTR', 'CBC', 'GCM', 'OCB']) {
      for (const mode of [SYNC, ASYNC]) {
        const [error, result] = mode === SYNC ? new b.AESCipherJob(mode, ENC, secret(n), data, b[`kKeyVariantAES_${variant}_256`], bytes(16).subarray(0, variant === 'OCB' ? 15 : 16), 16).run() : await after(new b.AESCipherJob(mode, ENC, secret(n), data, b[`kKeyVariantAES_${variant}_256`], bytes(16).subarray(0, variant === 'OCB' ? 15 : 16), 16));
        assert(error instanceof Error, `${variant} ${n}`);
        assert.strictEqual(result, undefined);
      }
    }
    assert(new b.ChaCha20Poly1305CipherJob(SYNC, ENC, secret(n), data, bytes(12), 16).run()[0] instanceof Error);
  }
  // Tags of every length, none among them.
  for (let n = 0; n <= 40; n++) {
    for (const variant of [b.kKeyVariantAES_GCM_128, b.kKeyVariantAES_OCB_128]) {
      for (const mode of [SYNC, ASYNC]) {
        for (const args of [[ENC, secret(16), data, variant, bytes(12), n], [DEC, secret(16), data, variant, bytes(12), bytes(n)]]) {
          const job = new b.AESCipherJob(mode, ...args);
          const [error, result] = mode === SYNC ? job.run() : await after(job);
          if (args[0] === DEC) assert(error instanceof Error); else assert(error instanceof Error || result.byteLength === 3 + n);
        }
      }
    }
  }

  // What a job has is its own: data that changes or goes, and handles that get another key.
  {
    const text = crypto.randomBytes(1 << 16), iv = crypto.randomBytes(12), extra = crypto.randomBytes(100);
    const expected = new b.AESCipherJob(SYNC, ENC, secret(16), text, b.kKeyVariantAES_GCM_128, iv, 16, extra).run()[1];
    const jobs = [];
    for (let i = 0; i < 50; i++) {
      const key = new b.KeyObjectHandle();
      key.init(b.kKeyTypeSecret, Buffer.alloc(16, 7));
      const parts = [text, iv, extra].map((x) => new Uint8Array(x));
      const job = new b.AESCipherJob(ASYNC, ENC, key, parts[0], b.kKeyVariantAES_GCM_128, parts[1], 16, parts[2]);
      jobs.push(after(job));
      key.init(b.kKeyTypeSecret, Buffer.alloc(32, 1));
      if (i % 2) parts.forEach((p) => p.fill(0)); else structuredClone(null, { transfer: parts.map((p) => p.buffer) });
      gc();
    }
    for (const [error, result] of await Promise.all(jobs)) { assert.strictEqual(error, undefined); assert.deepStrictEqual(result, expected); }
    const again = new b.AESCipherJob(SYNC, ENC, secret(16), text, b.kKeyVariantAES_GCM_128, iv, 16, extra);
    for (let i = 0; i < 3; i++) may(() => again.run());
    const async = new b.AESCipherJob(ASYNC, ENC, secret(16), text, b.kKeyVariantAES_GCM_128, iv, 16, extra);
    const done = after(async);
    may(() => async.run());
    await done;
    for (let i = 0; i < 200; i++) { new b.RSACipherJob(ASYNC, ENC, H(rsa.publicKey), data, b.kKeyVariantRSA_OAEP, 'sha1', extra); new b.AESCipherJob(ASYNC, ENC, secret(16), text, 0, bytes(16), 8); }
    gc();
  }

  // The warning of short tags runs JavaScript that uses the same cipher.
  {
    const c = new b.CipherBase(false, 'aes-128-gcm', bytes(16), bytes(12), -1);
    const { emitWarning } = process;
    let calls = 0;
    process.emitWarning = () => { calls++; may(() => c.setAuthTag(bytes(4))); may(() => c.update('x')); may(() => c.final()); gc(); };
    may(() => c.setAuthTag(bytes(8)));
    process.emitWarning = emitWarning;
    assert(calls <= 1);
    may(() => c.final());
  }

  // An error that is being made has its properties set, which can run a setter that uses the same object.
  {
    const pem = Buffer.from(rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }));
    const uses = {
      CipherBase: [(c) => c.update('x'), (c) => c.final(), (c) => c.setAAD(data, 3), (c) => c.setAuthTag(bytes(3)), (c) => c.update(bytes(70000)), (c) => c.setAAD(data, -1), (c) => c.update(5), (c) => c.setAuthTag(bytes(16)), (c) => c.setAAD(data, 70000)],
      Sign: [(s) => s.init('sha1'), (s) => s.init('nope'), (s) => s.update('x'), (s) => s.update(5), (s) => s.sign(H(rsa.privateKey), ...none, undefined, undefined, 0), (s) => s.sign(pem, b.kKeyFormatPEM, undefined, undefined, 6, 1000, 0), (s) => s.sign(data, b.kKeyFormatPEM, undefined, undefined, 6, 1000, 0)],
      Verify: [(s) => s.init('sha1'), (s) => s.init('nope'), (s) => s.update('x'), (s) => s.verify(H(rsa.publicKey), ...none, data, undefined, undefined, 0), (s) => s.verify(H(ec.publicKey), ...none, data, undefined, undefined, 1), (s) => s.verify(data, b.kKeyFormatPEM, undefined, undefined, data, 6, 1000, 0)],
      KeyObjectHandle: [(h) => h.init(0, data), (h) => h.init(2, data, b.kKeyFormatPEM), (h) => h.export(), (h) => h.export(1, 1), (h) => h.exportJwk({}, false), (h) => h.keyDetail({}), (h) => h.equals(h), (h) => h.initJwk({ kty: 'x' }), (h) => h.initJwk({ kty: 'EC' }, 'P-256'), (h) => h.initECRaw('nope', data), (h) => h.init(2, H(rsa.publicKey))],
      Hash: [(h) => h.update('x'), (h) => h.update(5), (h) => h.digest(), (h) => new b.Hash(h, 3), () => new b.Hash('nope', undefined, -1, {}), () => new b.Hash('sha1', undefined, 1000, {}), () => new b.Hash('sha512-224', undefined, -1, {})],
      Hmac: [(h) => h.init('sha1', secret(16)), (h) => h.init('nope', secret(16)), (h) => h.update('x'), (h) => h.digest(), (h) => h.update(5)],
    };
    const make = { CipherBase: () => (pick(2) ? new b.CipherBase(pick(2) === 0, 'aes-128-ccm', bytes(16), bytes(13), 16) : new b.CipherBase(pick(2) === 0, 'aes-128-gcm', bytes(16), bytes(12), 16)), Hash: () => new b.Hash('sha1', undefined, -1, {}) };
    let within = null;
    let calls = 0;
    const properties = ['code', 'library', 'reason', 'opensslErrorStack'];
    for (const k of properties) {
      Object.defineProperty(Error.prototype, k, { configurable: true, set(value) {
        const use = within;
        within = null;
        if (use) { calls++; may(use); }
        Object.defineProperty(this, k, { value, configurable: true, enumerable: true, writable: true });
      } });
    }
    for (const [name, all] of Object.entries(uses)) {
      for (let round = 0; round < 40; round++) {
        for (const first of all) for (const second of all) {
          const object = make[name]?.() ?? new b[name]();
          if (pick(2)) may(() => all[pick(all.length)](object));
          within = () => { second(object); };
          may(() => first(object));
          within = () => { second(object); };
          may(() => first(object));
          within = null;
        }
      }
    }
    for (const k of properties) delete Error.prototype[k];
    assert(calls > 1000);
  }

  // Memory.
  const big = crypto.randomBytes(1 << 14);
  const locked = bytes(128);
  const rounds = {
    cipher: () => { const c = new b.CipherBase(true, 'aes-128-gcm', bytes(16), bytes(12), 16); c.setAAD(data, -1); c.update(big); c.final(); c.getAuthTag(); },
    unfinished: () => { new b.CipherBase(true, 'aes-256-cbc', bytes(32), bytes(16), -1).update('abc'); },
    refused: () => { may(() => new b.CipherBase(true, 'aes-256-cbc', bytes(31), bytes(16), -1)); may(() => new b.CipherBase(true, 'aes-256-gcm', bytes(32), bytes(12), 5)); may(() => new b.CipherBase(true, 'aes-256-cbc', bytes(32), bytes(1), -1)); },
    keyed: () => { b.publicEncrypt(H(rsa.publicKey), ...none, data, 4, 'sha1', big); may(() => b.privateDecrypt(H(rsa.privateKey), ...none, locked, 4, 'sha1', big)); },
    jobs: () => { new b.AESCipherJob(SYNC, ENC, secret(16), big, b.kKeyVariantAES_OCB_128, bytes(12), 16, data).run(); new b.AESCipherJob(SYNC, DEC, secret(16), big, b.kKeyVariantAES_GCM_128, bytes(12), bytes(16), data).run(); new b.RSACipherJob(SYNC, ENC, H(rsa.publicKey), data, b.kKeyVariantRSA_OAEP, 'sha1', big).run(); },
    lists: () => { b.getCipherInfo({}, 'aes-128-gcm', 16, 12); if (Math.random() < 0.01) { b.getCiphers(); b.getSSLCiphers(); } },
  };
  for (const [name, round] of Object.entries(rounds)) {
    const many = () => { for (let i = 0; i < 3000; i++) { round(); if (i % 500 === 499) gc(); } };
    const settle = async () => { for (let i = 0; i < 3; i++) { gc(); await new Promise((r) => setImmediate(r)); } return process.memoryUsage.rss(); };
    many(); many();
    // The allocator may take a large piece at once, in one measurement; what leaks grows in each.
    let before = await settle(), grown;
    for (let i = 0; i < 4; i++) {
      many(); many();
      const now = await settle();
      grown = (now - before) / 6000;
      before = now;
      if (grown < 1500) break;
    }
    assert(grown < 1500, `${name}: ${Math.round(grown)} bytes a round`);
  }
  console.log('crypto cipher misuse: ok');
})().catch((e) => { console.error(e); process.exit(1); });
