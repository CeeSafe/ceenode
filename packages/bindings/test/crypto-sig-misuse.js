'use strict';
// The crypto binding's signatures misused: wrong receivers and arguments (where Node aborts or crashes, this must throw),
// a Sign begun twice, ended by a digest's object of the other class, or used from a getter; signatures of every length,
// and damaged; data that changes or goes while a job has it, handles that get another key; one key by many jobs at once;
// jobs run twice; and memory over many rounds. Run with --expose-internals --expose-gc. Prints "crypto sig misuse: ok".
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
const SYNC = b.kCryptoJobSync, ASYNC = b.kCryptoJobAsync, SIGN = b.kSignJobModeSign, VERIFY = b.kSignJobModeVerify;
const pairs = {
  rsa: crypto.generateKeyPairSync('rsa', { modulusLength: 1024 }), pss: crypto.generateKeyPairSync('rsa-pss', { modulusLength: 1024 }), ec: crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }),
  p521: crypto.generateKeyPairSync('ec', { namedCurve: 'P-521' }), dsa: crypto.generateKeyPairSync('dsa', { modulusLength: 1024, divisorLength: 160 }), ed: crypto.generateKeyPairSync('ed25519'), ed448: crypto.generateKeyPairSync('ed448'),
  x: crypto.generateKeyPairSync('x25519'), pq: crypto.generateKeyPairSync('ml-dsa-44'), kem: crypto.generateKeyPairSync('ml-kem-512'), dh: crypto.generateKeyPairSync('dh', { group: 'modp5' }),
};
const { rsa, ec } = pairs;
const H = (key) => key[kHandle];
const secret = crypto.createSecretKey(Buffer.from('secret'));
const after = (job) => new Promise((r) => { job.ondone = (error, result) => r([error, result]); job.run(); });
const none = [undefined, undefined, undefined];
const data = Buffer.from('abc');
const begun = (Class, digest = 'sha256') => { const s = new b[Class](); s.init(digest); s.update(data); return s; };

(async () => {
  const detached = new Uint8Array(8);
  structuredClone(detached.buffer, { transfer: [detached.buffer] });
  const odd = [undefined, null, 0, 1, 2, 3, 6, -1, -0, 1.5, NaN, 2 ** 31, 2 ** 32 - 1, 2 ** 40, true, false, '', 'x', 'sha1', 'x'.repeat(5000), 'a\0b', '\ud800', Symbol('s'), 1n, {}, [], () => {}, new Proxy({}, {}),
               data, Buffer.alloc(64), Buffer.alloc(300), new ArrayBuffer(3), new SharedArrayBuffer(3), new Uint16Array(2), new Float64Array(0), detached, detached.buffer, new b.KeyObjectHandle(), H(secret), globalThis, new Error('x'),
               new b.HashJob(1, 'md5', data), begun('Sign'), begun('Verify'), ...Object.values(pairs).flatMap((p) => [H(p.publicKey), H(p.privateKey)])];

  // Wrong receivers, one another's among them.
  for (const Class of ['Sign', 'Verify']) {
    const proto = b[Class].prototype;
    throws(() => b[Class]());
    assert.deepStrictEqual(Object.keys(proto), ['init', 'update', Class.toLowerCase()]);
    for (const name of Object.keys(proto)) {
      for (const x of [...odd, proto]) if (!(x instanceof b[Class]) || x === proto) for (const args of [[], ['sha256'], [H(rsa.privateKey), ...none, undefined, undefined, 0], [H(rsa.privateKey), ...none, data, undefined, undefined, 0]]) throws(() => Reflect.apply(proto[name], x, args));
    }
    // Begun twice, the first stays.
    const s = begun(Class);
    throws(() => s.init('sha1'), 'ERR_INVALID_STATE');
    if (Class === 'Sign') assert(s.sign(H(rsa.privateKey), ...none, undefined, undefined, 0).equals(crypto.sign('sha256', data, rsa.privateKey)));
    else assert.strictEqual(s.verify(H(rsa.publicKey), ...none, crypto.sign('sha256', data, rsa.privateKey), undefined, undefined, 0), true);
    for (const x of odd) { const t = new b[Class](); may(() => t.init(x)); may(() => t.update(x)); may(() => t.update(x, x)); may(() => t.update(data, x)); }
  }

  // Every value in every place.
  const pem = Buffer.from(rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const signature = crypto.sign('sha256', data, ec.privateKey);
  for (const args of [[H(rsa.privateKey), ...none, 6, 20, 0], [pem, b.kKeyFormatPEM, undefined, undefined, undefined, undefined, 1], [H(ec.privateKey), ...none, undefined, undefined, 1]]) {
    for (let i = 0; i < args.length; i++) for (const x of odd) may(() => begun('Sign').sign(...args.toSpliced(i, 1, x)));
    for (let n = 0; n < args.length; n++) may(() => begun('Sign').sign(...args.slice(0, n)));
  }
  for (const args of [[H(rsa.publicKey), ...none, Buffer.alloc(128), 6, 20, 0], [pem, b.kKeyFormatPEM, undefined, undefined, Buffer.alloc(128), undefined, undefined, 1], [H(ec.publicKey), ...none, signature, undefined, undefined, 0]]) {
    for (let i = 0; i < args.length; i++) for (const x of odd) may(() => begun('Verify').verify(...args.toSpliced(i, 1, x)));
    for (let n = 0; n < args.length; n++) may(() => begun('Verify').verify(...args.slice(0, n)));
  }
  throws(() => new b.SignJob());
  throws(() => b.SignJob(SYNC, SIGN, H(rsa.privateKey), ...none, data));
  for (const args of [[SYNC, SIGN, H(rsa.privateKey), ...none, data, 'sha256', 20, 6, 0, undefined], [SYNC, SIGN, pem, b.kKeyFormatPEM, undefined, undefined, data, undefined, undefined, undefined, undefined, undefined], [SYNC, SIGN, H(ec.privateKey), ...none, data, 'sha256', undefined, undefined, 1, undefined],
    [SYNC, SIGN, H(pairs.ed448.privateKey), ...none, data, undefined, undefined, undefined, undefined, data], [SYNC, VERIFY, H(ec.publicKey), ...none, data, 'sha256', undefined, undefined, 1, undefined, Buffer.alloc(64)], [SYNC, VERIFY, H(pairs.pq.publicKey), ...none, data, undefined, undefined, undefined, undefined, data, Buffer.alloc(2420)]]) {
    for (let i = 0; i < args.length; i++) {
      for (const x of odd) {
        const job = may(() => new b.SignJob(...args.toSpliced(i, 1, x)));
        if (job && i === 0 && x === ASYNC) await after(job); else if (job) may(() => job.run());
      }
    }
    for (let n = 0; n < args.length; n++) { const job = may(() => new b.SignJob(...args.slice(0, n))); if (job) may(() => job.run()); }
  }
  throws(() => new b.SignJob(SYNC, SIGN, H(rsa.publicKey), ...none, data, 'sha256'), 'ERR_CRYPTO_INVALID_KEYTYPE');
  throws(() => new b.SignJob(SYNC, 2, H(rsa.privateKey), ...none, data, 'sha256'));
  throws(() => begun('Sign').sign(H(rsa.publicKey), ...none, undefined, undefined, 0), 'ERR_CRYPTO_INVALID_KEYTYPE');

  // Signatures of every length, and with each byte changed, in both forms.
  for (const [name, pair] of Object.entries(pairs)) {
    if (['x', 'kem', 'dh'].includes(name)) continue;
    const digest = ['ed', 'ed448', 'pq'].includes(name) ? undefined : 'sha256';
    for (const form of [b.kSigEncDER, b.kSigEncP1363]) {
      const good = Buffer.from(new b.SignJob(SYNC, SIGN, H(pair.privateKey), ...none, data, digest, undefined, undefined, form, undefined).run()[1]);
      const right = (s) => new b.SignJob(SYNC, VERIFY, H(pair.publicKey), ...none, data, digest, undefined, undefined, form, undefined, s).run()[1];
      const old = (s) => { const v = begun('Verify'); return may(() => v.verify(H(pair.publicKey), ...none, s, undefined, undefined, form)) ?? false; };
      assert.strictEqual(right(good), true, name);
      if (digest) assert.strictEqual(old(good), true, name);
      const step = good.length > 300 ? 97 : 1;
      for (let i = 0; i < good.length; i += step) {
        const wrong = Buffer.from(good);
        wrong[i] ^= 1;
        for (const s of [wrong, good.subarray(0, i), Buffer.concat([good, good.subarray(0, i + 1)]), Buffer.from(good).fill(0xff, i), Buffer.from(good).fill(0, i, i + 1).fill(0xff, 0, 1)]) {
          if (s.equals(good)) continue;
          assert.strictEqual(right(s), false, `${name} ${form} ${i}`);
          if (digest) assert.strictEqual(old(s), false, `${name} ${form} ${i}`);
        }
      }
    }
  }

  // What a job has is its own: data that changes or goes, and handles that get another key. One key, by many at once.
  {
    const text = crypto.randomBytes(1 << 16), context = crypto.randomBytes(100);
    const expected = new b.SignJob(SYNC, SIGN, H(pairs.ed448.privateKey), ...none, text, undefined, undefined, undefined, undefined, context).run()[1];
    const jwk = pairs.ed448.privateKey.export({ format: 'jwk' });
    const jobs = [];
    for (let i = 0; i < 50; i++) {
      const key = new b.KeyObjectHandle();
      key.initEDRaw('Ed448', Buffer.from(jwk.d, 'base64url'), b.kKeyTypePrivate);
      const parts = [text, context, new Uint8Array(expected)].map((x) => new Uint8Array(x));
      jobs.push(after(new b.SignJob(ASYNC, SIGN, key, ...none, parts[0], undefined, undefined, undefined, undefined, parts[1])));
      jobs.push(after(new b.SignJob(ASYNC, VERIFY, key, ...none, parts[0], undefined, undefined, undefined, undefined, parts[1], parts[2])));
      key.init(b.kKeyTypeSecret, Buffer.alloc(32, 1));
      if (i % 2) parts.forEach((p) => p.fill(0)); else structuredClone(null, { transfer: parts.map((p) => p.buffer) });
      gc();
    }
    for (const [error, result] of await Promise.all(jobs)) { assert.strictEqual(error, undefined); assert.deepStrictEqual(result, result === true ? true : expected); }
    const many = [];
    for (const [name, pair] of Object.entries(pairs)) {
      const digest = ['ed', 'ed448', 'pq'].includes(name) ? undefined : 'sha256';
      for (let i = 0; i < 40; i++) many.push(after(new b.SignJob(ASYNC, SIGN, H(pair.privateKey), ...none, data, digest, undefined, undefined, i % 2, undefined)).then(async ([error, s]) => {
        if (error) { assert(['x', 'kem', 'dh'].includes(name)); return; }
        const [, fine] = await after(new b.SignJob(ASYNC, VERIFY, H(pair.publicKey), ...none, data, digest, undefined, undefined, i % 2, undefined, s));
        assert.strictEqual(fine, true, name);
      }));
      if (digest) for (let i = 0; i < 10; i++) may(() => begun('Sign').sign(H(pair.privateKey), ...none, undefined, undefined, 0));
    }
    await Promise.all(many);
    const again = new b.SignJob(SYNC, SIGN, H(rsa.privateKey), ...none, data, 'sha256', undefined, undefined, undefined, undefined);
    for (let i = 0; i < 3; i++) assert.strictEqual(again.run()[1].byteLength, 128);
    const failing = new b.SignJob(SYNC, SIGN, H(rsa.privateKey), ...none, data, 'sha256', 1000, 6, undefined, undefined);
    for (let i = 0; i < 3; i++) throws(() => failing.run());
    const later = new b.SignJob(ASYNC, SIGN, H(rsa.privateKey), ...none, data, 'sha256', undefined, undefined, undefined, undefined);
    const done = after(later);
    may(() => later.run());
    await done;
    for (let i = 0; i < 200; i++) new b.SignJob(ASYNC, SIGN, H(rsa.privateKey), ...none, text, 'sha256', undefined, undefined, undefined, undefined);
    gc();
  }

  // Memory.
  const big = crypto.randomBytes(1 << 14);
  const raw = Buffer.from(new b.SignJob(SYNC, SIGN, H(ec.privateKey), ...none, data, 'sha256', undefined, undefined, 1, undefined).run()[1]);
  const rounds = {
    sign: () => { begun('Sign').sign(H(ec.privateKey), ...none, undefined, undefined, 1); },
    verify: () => { begun('Verify').verify(H(ec.publicKey), ...none, raw, undefined, undefined, 1); },
    refused: () => { may(() => begun('Sign').sign(H(rsa.privateKey), ...none, 6, 1000, 0)); may(() => begun('Verify').verify(H(ec.publicKey), ...none, data, undefined, undefined, 1)); may(() => new b.Sign().init('nope')); },
    unfinished: () => { begun('Sign'); new b.Verify(); },
    jobs: () => { new b.SignJob(SYNC, SIGN, H(ec.privateKey), ...none, big, 'sha256', undefined, undefined, 1, undefined).run(); new b.SignJob(SYNC, VERIFY, H(ec.publicKey), ...none, big, 'sha256', undefined, undefined, 1, undefined, raw).run(); may(() => new b.SignJob(SYNC, SIGN, H(ec.privateKey), ...none, big, 'sha256', undefined, undefined, 1, big.subarray(0, 100)).run()); },
    context: () => { new b.SignJob(SYNC, SIGN, H(pairs.ed448.privateKey), ...none, data, undefined, undefined, undefined, undefined, big.subarray(0, 200)).run(); },
  };
  for (const [name, round] of Object.entries(rounds)) {
    const many = () => { for (let i = 0; i < 2000; i++) { round(); if (i % 500 === 499) gc(); } };
    const settle = async () => { for (let i = 0; i < 3; i++) { gc(); await new Promise((r) => setImmediate(r)); } return process.memoryUsage.rss(); };
    many(); many();
    // The allocator may take a large piece at once, in one measurement; what leaks grows in each.
    let before = await settle(), grown;
    for (let i = 0; i < 4; i++) {
      many(); many();
      const now = await settle();
      grown = (now - before) / 4000;
      before = now;
      if (grown < 1500) break;
    }
    assert(grown < 1500, `${name}: ${Math.round(grown)} bytes a round`);
  }
  console.log('crypto sig misuse: ok');
})().catch((e) => { console.error(e); process.exit(1); });
