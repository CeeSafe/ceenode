'use strict';
// The crypto binding's keys misused: wrong receivers and arguments (where Node aborts or crashes, this must throw), handles
// without a key, and given another while they are read, by getters and setters among them; keys that are damaged, and
// passphrases of any length; jobs whose keys and threads go; searches for a key that are given up when their thread is;
// keys in messages to threads that have not used any; and memory over many rounds.
// Run with --expose-internals --expose-gc. Prints "crypto keys misuse: ok".
const assert = require('assert');
const crypto = require('crypto');
const { Worker, isMainThread, parentPort, workerData, MessageChannel } = require('worker_threads');
const { internalBinding } = require('internal/test/binding');
const { kHandle } = require('internal/crypto/util');
const b = internalBinding('crypto');

if (!isMainThread) {
  if (workerData.kind === 'keys') {
    parentPort.on('message', (m) => { if (m === null) parentPort.close(); else parentPort.postMessage(m); });
  } else {
    parentPort.postMessage('up');
    const options = { rsa: { modulusLength: 16384 }, dsa: { modulusLength: 8192, divisorLength: 256 }, dh: { primeLength: 4096 } }[workerData.kind];
    if (workerData.sync) crypto.generateKeyPairSync(workerData.kind, options);
    else crypto.generateKeyPair(workerData.kind, options, () => {});
  }
  return;
}

const throws = (fn, check) => {
  let error;
  try { fn(); } catch (e) { error = e; }
  assert(error, `did not throw: ${fn}`);
  if (check) assert.strictEqual(error.code, check, `${error.code} ${error.message}: ${fn}`);
  return error;
};
const { kKeyFormatDER: DER, kKeyFormatPEM: PEM, kKeyFormatJWK: JWK, kKeyTypeSecret: SECRET, kKeyTypePublic: PUBLIC, kKeyTypePrivate: PRIVATE,
        kKeyEncodingPKCS1: PKCS1, kKeyEncodingPKCS8: PKCS8, kKeyEncodingSPKI: SPKI, kKeyEncodingSEC1: SEC1 } = b;
const SYNC = b.kCryptoJobSync;
const ASYNC = b.kCryptoJobAsync;
const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 });
const pss = crypto.generateKeyPairSync('rsa-pss', { modulusLength: 1024, hashAlgorithm: 'sha256', saltLength: 8 });
const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const ed = crypto.generateKeyPairSync('ed25519');
const pq = crypto.generateKeyPairSync('ml-dsa-44');
const secret = crypto.createSecretKey(Buffer.from('secret'));
const H = (key) => key[kHandle];
const after = (job) => new Promise((r) => { job.ondone = (error, result) => r([error, result]); job.run(); });
const made = (...args) => { const h = new b.KeyObjectHandle(); h.init(...args); return h; };

(async () => {
  const data = Buffer.from('abc');
  const odd = [undefined, null, 0, 1, 2, 3, -1, -0, 1.5, NaN, 2 ** 31, 2 ** 40, true, 'x', 'P-256', 'Ed25519', Symbol('s'), 1n, {}, [], () => {}, new Proxy({}, {}),
               data, new ArrayBuffer(3), new SharedArrayBuffer(3), new Uint16Array(2), new b.KeyObjectHandle(), Object.create(H(secret)), H(secret), H(rsa.publicKey),
               H(rsa.privateKey), H(ec.privateKey), H(ed.publicKey), H(pq.privateKey), rsa.privateKey, new b.HashJob(1, 'md5', data), new b.SecretKeyGenJob(1, 8), globalThis, new Error('x'), new Map()];
  const isHandle = (x) => x instanceof b.KeyObjectHandle && Object.getPrototypeOf(x) === b.KeyObjectHandle.prototype;

  // Wrong receivers, and handles without a key.
  const proto = b.KeyObjectHandle.prototype;
  const names = Object.keys(proto);
  assert.strictEqual(names.length, 14);
  throws(() => b.KeyObjectHandle());
  for (const name of names) {
    for (const x of [...odd, proto]) {
      if (!isHandle(x)) for (const args of [[], [0, data], [{}, false]]) throws(() => Reflect.apply(proto[name], x, args));
    }
    if (!/^init/.test(name)) throws(() => new b.KeyObjectHandle()[name]({}, false), 'ERR_INVALID_STATE');
    throws(() => new b.KeyObjectHandle()[name]());
  }
  // Every value in every place, next to right ones. A handle keeps its key whatever fails.
  const pem = Buffer.from(rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const right = {
    init: [[SECRET, data], [PUBLIC, pem, PEM, undefined, undefined], [PUBLIC, H(rsa.privateKey), undefined, undefined, undefined], [PRIVATE, pem, PEM, PKCS8, data]],
    export: [[DER, PKCS1], [PEM, PKCS8, 'aes-128-cbc', data], [PEM, SPKI]],
    exportJwk: [[{}, false]],
    initECRaw: [['P-256', data]],
    initEDRaw: [['Ed25519', Buffer.alloc(32, 1), PRIVATE]],
    initPqcRaw: [['ML-DSA-44', Buffer.alloc(32, 1), PRIVATE]],
    initJwk: [[ec.privateKey.export({ format: 'jwk' }), 'P-256'], [rsa.privateKey.export({ format: 'jwk' }), undefined]],
    keyDetail: [[{}]],
    equals: [[H(rsa.publicKey)]],
  };
  for (const [name, all] of Object.entries(right)) {
    for (const args of all) {
      for (const key of [secret, rsa.publicKey, rsa.privateKey, ec.privateKey, ed.publicKey, pq.privateKey]) {
        const h = made(key.type === 'secret' ? SECRET : key.type === 'public' ? PUBLIC : PRIVATE, ...(key.type === 'secret' ? [key.export()] : [key.export({ type: key.type === 'public' ? 'spki' : 'pkcs8', format: 'der' }), DER, key.type === 'public' ? SPKI : PKCS8]));
        for (let i = 0; i <= args.length; i++) {
          for (const x of i === args.length ? [args.at(-1)] : odd) {
            const given = i === args.length ? args : args.toSpliced(i, 1, x);
            let failed = false;
            try { h[name](...given); } catch (e) { failed = true; assert(e instanceof Error); }
            if (failed && !/^init/.test(name)) assert(h.equals(H(key)));
            if (failed) h.exportJwk({}, true);
          }
        }
        for (let n = 0; n < args.length; n++) try { h[name](...args.slice(0, n)); } catch (e) { assert(e instanceof Error); }
      }
    }
  }
  // Setters and getters that give the handle another key in the middle.
  for (const key of [rsa.privateKey, ec.privateKey, ed.privateKey, pq.privateKey, secret]) {
    const expected = H(key).exportJwk({}, false);
    for (const [method, ...rest] of [['exportJwk', false], ['keyDetail']]) {
      if (method === 'keyDetail' && (key === ed.privateKey || key === pq.privateKey)) continue;
      const h = new b.KeyObjectHandle();
      if (key === pq.privateKey) h.initPqcRaw('ML-DSA-44', Buffer.from(expected.priv, 'base64url'), PRIVATE);
      else if (key !== ed.privateKey) h.initJwk(expected, expected.crv);
      else h.initEDRaw('Ed25519', Buffer.from(expected.d, 'base64url'), PRIVATE);
      const seen = {};
      const target = new Proxy({}, { set(t, k, v) { h.init(SECRET, Buffer.from('other')); gc(); seen[k] = v; return true; } });
      h[method](target, ...rest);
      assert.deepStrictEqual(seen, H(key)[method]({}, ...rest));
      assert.strictEqual(h.export().toString(), 'other');
    }
    const h = new b.KeyObjectHandle();
    H(key).exportJwk(Object.freeze({}), false);
    throws(() => H(key).exportJwk(new Proxy({}, { set() { throw new RangeError('mine'); } }), false));
    if (!expected.crv?.startsWith('Ed') && expected.kty !== 'AKP') {
      const jwk = new Proxy(expected, { get(t, k) { h.init(SECRET, Buffer.from('other')); gc(); return t[k]; } });
      h.initJwk(jwk, expected.crv);
      assert.deepStrictEqual(h.exportJwk({}, false), expected);
    }
  }
  // createNativeKeyObjectClass, and its class.
  for (const x of odd) {
    if (typeof x !== 'function') throws(() => b.createNativeKeyObjectClass(x));
    if (!Array.isArray(x)) throws(() => b.createNativeKeyObjectClass(() => x));
    if (typeof x !== 'function') throws(() => b.createNativeKeyObjectClass(() => [crypto.KeyObject, x, x, x]));
  }
  {
    const Native = Object.getPrototypeOf(crypto.KeyObject);
    throws(() => Native());
    for (const x of odd) if (!isHandle(x)) throws(() => new Native(x));
    const empty = new Native(new b.KeyObjectHandle());
    throws(() => structuredClone(empty));
    assert.deepStrictEqual(structuredClone(Object.create(secret)), {});
    throws(() => structuredClone(H(secret)));
    // Nothing that is kept has been replaced by those calls that failed.
    assert(structuredClone(secret).equals(secret));
  }

  // Damaged keys: each byte changed, each length.
  for (const [key, forms] of [[ec.privateKey, [[PRIVATE, PKCS8, 'pkcs8'], [PRIVATE, SEC1, 'sec1']]], [ec.publicKey, [[PUBLIC, SPKI, 'spki']]], [ed.privateKey, [[PRIVATE, PKCS8, 'pkcs8']]]]) {
    for (const [type, encoding, name] of forms) {
      for (const text of [false, true]) {
        const good = Buffer.from(key.export({ type: name, format: text ? 'pem' : 'der' }));
        for (let i = 0; i < good.length; i++) {
          for (const bad of [Buffer.from(good).fill(good[i] ^ 0x81, i, i + 1), Buffer.from(good).fill(0xff, i, i + 1), good.subarray(0, i)]) {
            for (const kind of [type, PUBLIC]) {
              const h = new b.KeyObjectHandle();
              try { h.init(kind, bad, text ? PEM : DER, encoding); } catch (e) { assert(e instanceof Error); continue; }
              try { h.exportJwk({}, false); h.keyDetail({}); h.checkEcKeyData(); } catch (e) { assert(e instanceof Error); }
            }
          }
        }
      }
    }
  }
  for (let i = 0; i < 20000; i++) {
    const bytes = crypto.randomBytes(1 + i % 40);
    bytes[0] = 0x30;
    if (i % 3) bytes[1] = 0x80 | (i % 12);
    for (const [type, encoding] of [[PRIVATE, PKCS8], [PUBLIC, PKCS1], [PRIVATE, PKCS1]]) try { made(type, bytes, DER, encoding); } catch (e) { assert(e instanceof Error); }
  }
  for (const n of [0, 1, 31, 32, 33, 64, 65, 1000]) {
    for (const name of ['P-256', 'secp521r1', 'nope', '', 'P-256\0']) assert.strictEqual(new b.KeyObjectHandle().initECRaw(name, Buffer.alloc(n, 4)), false);
    for (const name of ['Ed25519', 'Ed448', 'X25519', 'X448']) for (const type of [PUBLIC, PRIVATE]) new b.KeyObjectHandle().initEDRaw(name, Buffer.alloc(n, 4), type);
    for (const name of ['ML-DSA-44', 'ML-KEM-1024']) for (const type of [PUBLIC, PRIVATE]) new b.KeyObjectHandle().initPqcRaw(name, Buffer.alloc(n, 4), type);
  }
  throws(() => new b.KeyObjectHandle().initPqcRaw('SLH-DSA-SHA2-128s', Buffer.alloc(32), PRIVATE), 'ERR_CRYPTO_INVALID_KEYTYPE');
  // Passphrases, right, wrong, and none: OpenSSL must never ask the terminal for one.
  for (const size of [0, 1, 1000, 1023, 1024, 1025, 5000]) {
    const pass = Buffer.alloc(size, 'p');
    for (const [encoding, format] of [[PKCS8, PEM], [PKCS8, DER], [PKCS1, PEM]]) {
      const text = H(rsa.privateKey).export(format, encoding, 'aes-128-cbc', pass);
      throws(() => H(rsa.privateKey).export(format, encoding, undefined, pass));
      throws(() => H(rsa.privateKey).export(format, encoding, 'aes-128-cbc'));
      const read = (...given) => made(PRIVATE, Buffer.from(text), format, encoding, ...given);
      if (size < 1024 && size > 3) assert(read(pass).equals(H(rsa.privateKey)));
      throws(() => read());
      if (size > 3) throws(() => read(Buffer.from('wrong')));
    }
  }

  // Jobs' arguments.
  const forms = [undefined, undefined, undefined, undefined, undefined, undefined];
  const jobs = {
    RsaKeyPairGenJob: [[SYNC, 0, 512, 3, ...forms], [SYNC, 1, 512, 3, 'sha256', 'sha1', 1, ...forms]],
    DsaKeyPairGenJob: [[SYNC, 1024, 160, ...forms]],
    EcKeyPairGenJob: [[SYNC, 'P-256', 1, PEM, SPKI, PEM, PKCS8, 'aes-128-cbc', data], [SYNC, 'P-256', 1, ...forms]],
    NidKeyPairGenJob: [[SYNC, b.EVP_PKEY_ED25519, DER, SPKI, DER, PKCS8, undefined, undefined], [SYNC, b.EVP_PKEY_X448, ...forms]],
    DhKeyPairGenJob: [[SYNC, 'modp1', ...forms], [SYNC, Buffer.from(crypto.generatePrimeSync(512)), 5, ...forms]],
    SecretKeyGenJob: [[SYNC, 128]],
    RSAKeyExportJob: [[SYNC, 1, H(rsa.privateKey), 0]],
    DHKeyExportJob: [[SYNC, 2, H(rsa.publicKey)]],
    ECKeyExportJob: [[SYNC, 0, H(ec.publicKey)]],
  };
  // What would take too long: parameters or a key as large as the number says.
  const large = (name, i, x) => typeof x === 'number' && x > 3 && (name === 'DsaKeyPairGenJob' || name === 'SecretKeyGenJob' || name === 'RsaKeyPairGenJob');
  for (const [name, all] of Object.entries(jobs)) {
    throws(() => b[name](...all[0]));
    throws(() => new b[name]());
    for (const args of all) {
      const [error] = new b[name](...args).run();
      assert.strictEqual(error, undefined, `${name} ${error?.message}`);
      for (let n = 1; n < args.length; n++) try { new b[name](...args.slice(0, n)).run(); } catch (e) { assert(e instanceof Error); }
      for (let i = 0; i < args.length; i++) {
        for (const x of odd) {
          if (large(name, i, x)) continue;
          let job;
          try { job = new b[name](...args.toSpliced(i, 1, x)); } catch (e) { assert(e instanceof Error); continue; }
          if (job.run() === undefined) await Promise.race([new Promise((r) => { job.ondone = r; }), new Promise((r) => setTimeout(r, 5))]);
        }
      }
    }
    for (const k of Object.keys(b[name].prototype)) for (const x of [{}, null, 1, b[name].prototype, H(secret)]) throws(() => Reflect.apply(b[name].prototype[k], x, []));
  }
  for (const h of [new b.KeyObjectHandle(), H(secret)]) for (const name of ['RSAKeyExportJob', 'DHKeyExportJob', 'ECKeyExportJob']) throws(() => new b[name](SYNC, 1, h, 0));
  // An answer that cannot be made is the job's error.
  {
    const [error, result] = new b.NidKeyPairGenJob(SYNC, b.EVP_PKEY_ED25519, PEM, PKCS1, PEM, PKCS1, undefined, undefined).run();
    assert(error instanceof Error && result === undefined);
  }
  // The key that a job was given is given up, and its handle has another, before the job is done.
  for (let i = 0; i < 300; i++) {
    const h = made(PRIVATE, pem, PEM, undefined);
    const job = after(new b.RSAKeyExportJob(ASYNC, 1, h, 0));
    h.init(SECRET, data);
    if (i % 50 === 0) gc();
    assert.strictEqual(crypto.createPrivateKey({ key: Buffer.from((await job)[1]), format: 'der', type: 'pkcs8' }).equals(rsa.privateKey), true);
  }
  // Generated in many threads of the pool at once, and nobody keeps some.
  await Promise.all(Array.from({ length: 400 }, (_, i) => {
    const job = new b.NidKeyPairGenJob(ASYNC, i % 2 ? b.EVP_PKEY_ED25519 : b.EVP_PKEY_X448, ...forms);
    if (i % 3 === 0) { job.run(); return null; }
    return after(job).then(([error, [public_, private_]]) => { assert.strictEqual(error, undefined); assert(made(PUBLIC, private_).equals(public_)); });
  }));

  // Searches for a key end with their thread: these would take minutes.
  for (const kind of ['rsa', 'dsa', 'dh']) {
    for (const sync of [true, false]) {
      const started = Date.now();
      const w = new Worker(__filename, { workerData: { kind, sync } });
      await new Promise((r) => w.once('message', r));
      await new Promise((r) => setTimeout(r, 100));
      await w.terminate();
      assert(Date.now() - started < 60000, `${kind} ${sync}: ${Date.now() - started} ms`);
    }
  }
  // Keys to threads, and back, many at once, and to a port that nobody reads.
  {
    const keys = [secret, rsa.publicKey, rsa.privateKey, pss.privateKey, ec.publicKey, ec.privateKey, ed.privateKey, pq.publicKey, pq.privateKey];
    await Promise.all(Array.from({ length: 4 }, async () => {
      const w = new Worker(__filename, { workerData: { kind: 'keys' } });
      for (let i = 0; i < 20; i++) {
        w.postMessage(keys);
        const [back] = await new Promise((r) => w.once('message', (...m) => r(m)));
        back.forEach((key, j) => assert(key.equals(keys[j]) && key.constructor === keys[j].constructor));
      }
      const gone = new Promise((r) => w.once('exit', r));
      w.postMessage(keys);
      w.postMessage(null);
      assert.strictEqual(await gone, 0);
    }));
    for (let i = 0; i < 100; i++) {
      const { port1, port2 } = new MessageChannel();
      port1.postMessage(keys);
      if (i % 2) port2.close();
      port1.close();
    }
  }

  // Memory.
  const rounds = {
    init: () => made(PRIVATE, pem, PEM, undefined),
    refused: () => { try { made(PRIVATE, pem.subarray(0, 300), PEM, undefined); } catch { } try { made(PUBLIC, pem.subarray(0, 300), PEM, undefined); } catch { } },
    exports: () => { H(ec.privateKey).export(PEM, PKCS8); H(ec.privateKey).exportJwk({}, false); H(pss.publicKey).keyDetail({}); H(pq.privateKey).rawSeed(); H(pq.publicKey).rawPublicKey(); },
    imports: () => { new b.KeyObjectHandle().initJwk(rsaJwk); new b.KeyObjectHandle().initJwk(ecJwk, 'P-256'); try { new b.KeyObjectHandle().initJwk({ ...rsaJwk, qi: 1 }); } catch { } },
    raw: () => { new b.KeyObjectHandle().initEDRaw('Ed25519', Buffer.alloc(32, 1), PRIVATE); new b.KeyObjectHandle().initECRaw('P-256', data); new b.KeyObjectHandle().initPqcRaw('ML-KEM-512', Buffer.alloc(64), PRIVATE); },
    jobs: () => { new b.EcKeyPairGenJob(SYNC, 'P-256', 1, ...forms).run(); new b.ECKeyExportJob(SYNC, 2, H(ec.publicKey)).run(); new b.ECKeyExportJob(SYNC, 0, H(rsa.publicKey)).run(); new b.SecretKeyGenJob(SYNC, 1 << 16).run(); new b.DhKeyPairGenJob(SYNC, 'modp1', ...forms); },
    clone: () => structuredClone([secret, rsa.privateKey]),
  };
  const rsaJwk = H(rsa.privateKey).exportJwk({}, false);
  const ecJwk = H(ec.privateKey).exportJwk({}, false);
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
  console.log('crypto keys misuse: ok');
})().catch((e) => { console.error(e); process.exit(1); });
