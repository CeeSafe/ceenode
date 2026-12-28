'use strict';
// The crypto binding's digests, HMAC, random bytes, primes and switches, as Node 24 gives them: printed so that two builds
// can be diffed. Random values are told by what they must be. Left out: what stops Node (a wrong argument to a binding
// function), and the `prototype` and `arguments` of functions, which N-API makes as plain functions.
const { internalBinding } = require('internal/test/binding');
const crypto = require('crypto');
const util = require('util');
const async_hooks = require('async_hooks');
const b = internalBinding('crypto');
Error.stackTraceLimit = 0;
const out = (...a) => console.log(a.map((x) => typeof x === 'string' ? x
  : util.inspect(x, { depth: 6, breakLength: Infinity, maxArrayLength: null })).join(' '));
const desc = (o, k) => {
  const d = Object.getOwnPropertyDescriptor(o, k);
  return d && [d.get ? 'get' : typeof d.value, d.writable, d.enumerable, d.configurable].join(',');
};
const told = (e) => [e?.name, e?.code, e?.message, e?.library, e?.reason, e?.function, e?.opensslErrorStack,
                     e?.constructor?.name, e && Object.keys(e)];
const attempt = (label, fn) => {
  try {
    out(label, fn());
  } catch (e) {
    out(label, 'throws', ...told(e));
  }
};
const hex = (x) => Buffer.from(x.buffer ?? x, x.byteOffset ?? 0, x.byteLength).toString('hex');

(async () => {
  // Shape.
  const functions = ['getHashes', 'getCachedAliases', 'oneShotDigest', 'timingSafeEqual', 'setEngine', 'getFipsCrypto', 'setFipsCrypto',
                     'testFipsCrypto', 'secureBuffer', 'secureHeapUsed', 'getOpenSSLSecLevelCrypto'];
  for (const name of functions) out(name, desc(b, name), b[name].name, b[name].length);
  for (const name of ['kCryptoJobAsync', 'kCryptoJobSync']) out(name, desc(b, name), b[name]);
  for (const name of ['Hash', 'Hmac', 'HashJob', 'HmacJob', 'RandomBytesJob', 'RandomPrimeJob', 'CheckPrimeJob']) {
    const c = b[name];
    out(name, desc(b, name), c.name, c.length, Object.keys(c.prototype), Object.getOwnPropertyNames(c.prototype).map((k) => [k, desc(c.prototype, k)]));
    const under = Object.getPrototypeOf(c.prototype);
    out(name, 'under', Object.getOwnPropertyNames(under), under.constructor?.name, Object.getPrototypeOf(c)?.name);
  }

  // Names.
  const hashes = crypto.getHashes();
  out('hashes', hashes, b.getHashes().length, b.getHashes() === b.getHashes());
  const aliases = b.getCachedAliases();
  out('aliases', Object.getPrototypeOf(aliases), Object.keys(aliases).length, Object.values(aliases).every(Number.isInteger));
  {
    // Which names go together, whatever their numbers.
    const groups = new Map();
    for (const [name, id] of Object.entries(aliases)) groups.set(id, [...(groups.get(id) ?? []), name]);
    out([...groups.values()].map((g) => g.sort().join(' ')).sort());
  }

  // Every digest, at every length that it takes.
  const texts = ['', 'abc', 'é𝄞\ud800', 'x'.repeat(5000)];
  for (const name of [...hashes, 'SHA1', 'sHa256', 'dss1', 'DSS1', 'Dss1', 'shake128', 'KECCAK-256', 'SHA2-256', 'sha-256', 'id-sha256', '1.2.840.113549.2.5',
                      'nope', '', 'sha256\0x', 'md4', 'whirlpool', 'null', 'MD5-SHA1', 'blake2b', 'ML-DSA-MU']) {
    for (const text of texts) {
      attempt(`${JSON.stringify(name)} ${text.length}`, () => crypto.createHash(name).update(text).digest('hex'));
    }
    attempt(`${JSON.stringify(name)} hash()`, () => crypto.hash(name, 'abc'));
    for (const outputLength of [0, 1, 16, 20, 32, 33, 64, 200]) {
      attempt(`${JSON.stringify(name)} to ${outputLength}`, () => crypto.createHash(name, { outputLength }).update('abc').digest('hex'));
      attempt(`${JSON.stringify(name)} hash() to ${outputLength}`, () => crypto.hash(name, 'abc', { outputLength }));
    }
    attempt(`${JSON.stringify(name)} hmac`, () => crypto.createHmac(name, 'key').update('abc').digest('hex'));
  }

  // Encodings, in and out.
  const encodings = ['hex', 'base64', 'base64url', 'latin1', 'binary', 'ascii', 'utf8', 'utf-8', 'utf16le', 'ucs2', 'buffer', 'nope', undefined, null, 'HEX', 'BASE64'];
  for (const e of encodings) {
    attempt(`digest ${e}`, () => crypto.createHash('sha256').update('abc').digest(e));
    attempt(`hash ${e}`, () => crypto.hash('sha256', 'abc', e));
    attempt(`hmac ${e}`, () => crypto.createHmac('sha256', 'k').update('abc').digest(e));
    for (const text of ['616263', 'YWJj_-', 'é𝄞', '6162z3', 'abc']) {
      attempt(`update ${e} ${text}`, () => crypto.createHash('md5').update(text, e).digest('hex'));
      attempt(`hmac update ${e} ${text}`, () => crypto.createHmac('md5', 'k').update(text, e).digest('hex'));
    }
  }
  // Every kind of input.
  const memory = new ArrayBuffer(64, { maxByteLength: 128 });
  new Uint8Array(memory).fill(7);
  const shared = new SharedArrayBuffer(32);
  new Uint8Array(shared).fill(9);
  const inputs = { memory, shared, buffer: Buffer.from('abc'), sub: Buffer.from('xabcx').subarray(1, 4), u16: new Uint16Array([1, 2, 3]),
                   view: new DataView(memory, 3, 9), f64: new Float64Array([1.5, -2]), none: new Uint8Array(0), big: new BigInt64Array(2),
                   sharedView: new Uint8Array(shared, 4, 8), tracking: new Uint8Array(memory, 8) };
  for (const [k, v] of Object.entries(inputs)) {
    attempt(`input ${k}`, () => crypto.createHash('sha1').update(v).digest('hex'));
    attempt(`input hash() ${k}`, () => crypto.hash('sha1', v));
    attempt(`input hmac ${k}`, () => crypto.createHmac('sha1', 'k').update(v).digest('hex'));
    attempt(`input hmac key ${k}`, () => crypto.createHmac('sha1', v).update('x').digest('hex'));
  }
  for (const v of [null, undefined, 1, {}, [], true, Symbol('s'), () => {}]) {
    const label = util.inspect(v);
    attempt(`bad ${label}`, () => crypto.createHash('sha1').update(v));
    attempt(`bad name ${label}`, () => crypto.createHash(v));
    attempt(`bad hash() ${label}`, () => crypto.hash('sha1', v));
    attempt(`bad hash() name ${label}`, () => crypto.hash(v, 'x'));
    attempt(`bad key ${label}`, () => crypto.createHmac('sha1', v));
    attempt(`bad hmac name ${label}`, () => crypto.createHmac(v, 'k'));
    attempt(`bad length ${label}`, () => crypto.createHash('shake128', { outputLength: v }).digest('hex'));
    attempt(`bad equal ${label}`, () => crypto.timingSafeEqual(v, Buffer.alloc(1)));
    attempt(`bad equal 2 ${label}`, () => crypto.timingSafeEqual(Buffer.alloc(1), v));
    attempt(`bad bytes ${label}`, () => crypto.randomFillSync(v));
    attempt(`bad prime ${label}`, () => crypto.checkPrimeSync(v));
  }

  // Twice, copies, and streams.
  {
    const h = crypto.createHash('sha256').update('a');
    const c = h.copy();
    const d = c.copy();
    out(h.update('b').digest('hex'), c.update('c').digest('hex'), d.digest('hex'));
    attempt('again', () => h.digest('hex'));
    attempt('update after', () => h.update('x'));
    attempt('copy after', () => h.copy());
    const x = crypto.createHash('shake256', { outputLength: 40 }).update('a');
    out(x.copy().digest('hex'), x.copy({ outputLength: 8 }).digest('hex'), x.copy({ outputLength: 0 }).digest('hex'), x.digest('base64'));
    attempt('copy to a wrong length', () => crypto.createHash('sha256').copy({ outputLength: 5 }));
    const m = crypto.createHmac('sha256', 'k').update('a');
    out(m.digest('hex'), m.digest('hex'), m.digest());
    attempt('hmac update after', () => m.update('x'));
    const s = crypto.createHash('sha1');
    s.write('ab'); s.end('c');
    for await (const chunk of s) out('stream', chunk);
    const t = crypto.createHmac('sha1', 'k');
    t.setEncoding('hex'); t.write('ab'); t.end('c');
    for await (const chunk of t) out('stream', chunk);
  }
  // The binding's own Hash: the digest is kept, and updates after it are refused by OpenSSL.
  {
    const cache = {};
    const h = new b.Hash('sha256', undefined, -1, cache);
    out(Object.keys(cache), h.update('ab'), h.update('63', 'hex'), h.digest('hex'), h.digest('base64'), h.digest(), h.update('x'), h.digest('latin1').length);
    const id = cache.sha256;
    out(new b.Hash('ignored', undefined, id, cache).digest('hex'), Object.keys(cache), util.inspect(h));
    out(b.oneShotDigest('SHA256', -1, cache, 'abc', 'hex', 1, undefined).length, Object.keys(cache), cache.SHA256 === id);
    const x = new b.Hash('shake128', 6, -1, cache);
    out(new b.Hash(x).digest('hex'), new b.Hash(x, 3).digest('hex'), x.digest('hex'));
    attempt('update kind', () => h.update('zz', 'hex'));
  }
  // Keys.
  for (const key of ['', 'k', 'k'.repeat(200), crypto.createSecretKey(Buffer.from('secret')), crypto.createSecretKey(Buffer.alloc(0)), Buffer.alloc(300, 1)]) {
    attempt('hmac key', () => crypto.createHmac('sha256', key).update('x').digest('hex'));
  }
  const pair = crypto.generateKeyPairSync('ed25519');
  attempt('hmac of a private key', () => crypto.createHmac('sha256', pair.privateKey));
  attempt('hmac of a public key', () => crypto.createHmac('sha256', pair.publicKey));
  attempt('hmac encoding', () => crypto.createHmac('sha256', '6b', { encoding: 'hex' }).update('x').digest('hex'));

  // Jobs, at once and in the pool.
  const job = (Class, ...args) => {
    const j = new Class(b.kCryptoJobSync, ...args);
    return j.run();
  };
  const later = (Class, ...args) => new Promise((r) => {
    const j = new Class(b.kCryptoJobAsync, ...args);
    j.ondone = function(...a) { r([this === j, a.length, ...a]); };
    out('run', j.run());
  });
  const secret = crypto.createSecretKey(Buffer.from('secret'));
  const { getCryptoKeyHandle, kKeyObject } = (() => { try { return require('internal/crypto/keys'); } catch { return {}; } })();
  const { kHandle } = require('internal/crypto/util');
  const handle = secret[kHandle];
  for (const go of [job, later]) {
    for (const [name, data, length] of [['sha256', 'abc'], ['sha512', ''], ['shake128', 'abc', 64], ['shake256', 'abc', 0], ['sha256', 'abc', 256], ['sha3-256', 'abc'], ['shake256', 'abc', 12]]) {
      out(go.name, 'HashJob', name, length, await go(b.HashJob, name, Buffer.from(data), length));
    }
    attempt('HashJob name', () => new b.HashJob(0, 'nope', Buffer.from('x')));
    attempt('HashJob length', () => new b.HashJob(0, 'sha256', Buffer.from('x'), 128));
    const signed = await go(b.HmacJob, b.kSignJobModeSign, 'sha256', handle, Buffer.from('data'));
    out(go.name, 'HmacJob', signed);
    const signature = signed.at(-1);
    out(await go(b.HmacJob, b.kSignJobModeVerify, 'sha256', handle, Buffer.from('data'), signature));
    out(await go(b.HmacJob, b.kSignJobModeVerify, 'sha256', handle, Buffer.from('datA'), signature));
    out(await go(b.HmacJob, b.kSignJobModeVerify, 'sha256', handle, Buffer.from('data'), signature.slice(1)));
    attempt('HmacJob name', () => new b.HmacJob(0, 0, 'nope', handle, Buffer.from('x')));
    const room = new Uint8Array(40);
    out(go.name, 'RandomBytesJob', await go(b.RandomBytesJob, room, 4, 32), room.subarray(0, 4), room.subarray(36), room.subarray(4, 36).some((x) => x !== 0));
    out(go.name, 'RandomBytesJob none', await go(b.RandomBytesJob, room, 40, 0));
    const shrinking = new Uint8Array(new ArrayBuffer(20, { maxByteLength: 40 }));
    out(go.name, 'RandomBytesJob resizable', await go(b.RandomBytesJob, shrinking, 2, 18), shrinking.subarray(0, 2), shrinking.subarray(2).some((x) => x !== 0));
    out(go.name, 'CheckPrimeJob', await go(b.CheckPrimeJob, Buffer.from([7]), 0), await go(b.CheckPrimeJob, Buffer.from([9]), 10), await go(b.CheckPrimeJob, Buffer.alloc(0), 0));
    for (const [bits, safe, add, rem] of [[2, false], [3, true], [32, false], [64, true], [65, false], [32, false, Buffer.from([12]), Buffer.from([5])], [64, true, Buffer.from([20])], [64, false, Buffer.from([30])]]) {
      const got = await go(b.RandomPrimeJob, bits, safe, add, rem);
      const bytes = got.at(-1);
      const n = BigInt('0x' + hex(bytes));
      out(go.name, 'RandomPrimeJob', bits, safe, got.length, got.at(-2), bytes.byteLength, n.toString(2).length === bits, crypto.checkPrimeSync(n),
          safe ? crypto.checkPrimeSync((n - 1n) / 2n) : '', add ? n % BigInt('0x' + hex(add)) : '');
    }
    attempt('prime add', () => new b.RandomPrimeJob(0, 8, false, Buffer.from([1, 2, 3])));
    attempt('prime rem', () => new b.RandomPrimeJob(0, 32, false, Buffer.from([10]), Buffer.from([10])));
  }
  {
    // A job that runs at once can be run again; one without ondone ends all the same.
    const j = new b.HashJob(1, 'sha1', Buffer.from('abc'));
    out(j.run(), j.run(), util.inspect(j), j.getProviderType(), j.getAsyncId() > 0, j.getAsyncId() === j.getAsyncId());
    const quiet = new b.HashJob(0, 'sha1', Buffer.from('abc'));
    quiet.run();
    const id = quiet.getAsyncId();
    await new Promise((r) => setTimeout(r, 30));
    out('quiet', id > 0, quiet.getAsyncId() === id);
  }

  // Async hooks: the resources and their order.
  {
    const seen = [];
    const ids = new Map();
    const name = (id) => ids.get(id);
    const hook = async_hooks.createHook({
      init(id, type, trigger, resource) { if (/REQUEST/.test(type)) { ids.set(id, type); seen.push(['init', type, trigger === async_hooks.executionAsyncId(), resource.constructor.name]); } },
      before(id) { if (name(id)) seen.push(['before', name(id)]); },
      after(id) { if (name(id)) seen.push(['after', name(id)]); },
      destroy(id) { if (name(id)) seen.push(['destroy', name(id)]); },
    }).enable();
    const als = new async_hooks.AsyncLocalStorage();
    const step = (fn) => new Promise((r) => als.run('store', () => fn((...a) => {
      seen.push(['in', name(async_hooks.executionAsyncId()), als.getStore(), async_hooks.executionAsyncResource()?.constructor?.name]);
      process.nextTick(() => { seen.push('tick'); r(a); });
      Promise.resolve().then(() => seen.push('micro'));
    })));
    await step((cb) => crypto.randomBytes(8, cb));
    await step((cb) => crypto.randomFill(new Uint8Array(4), cb));
    await step((cb) => crypto.generatePrime(32, cb));
    await step((cb) => crypto.checkPrime(7n, cb));
    await step((cb) => crypto.randomInt(5, cb));
    crypto.randomBytes(8);
    crypto.randomFillSync(Buffer.alloc(3));
    crypto.generatePrimeSync(32);
    crypto.checkPrimeSync(7n);
    await crypto.subtle.digest('SHA-256', Buffer.from('x'));
    crypto.randomUUID();
    crypto.getRandomValues(new Uint8Array(3));
    await new Promise((r) => setTimeout(r, 20));
    hook.disable();
    for (const s of seen) out(s);
  }
  // Exceptions from a callback, and what is running for process.
  {
    process.once('uncaughtException', (e, origin) => out('uncaught', e.message, origin));
    crypto.randomBytes(4, () => { throw new Error('from the callback'); });
    await new Promise((r) => setTimeout(r, 30));
  }

  // The public functions.
  out(crypto.randomBytes(0), crypto.randomBytes(5).length, crypto.randomInt(1), crypto.randomInt(3, 4), /^[0-9a-f-]{36}$/.test(crypto.randomUUID()));
  for (const n of [-1, 2 ** 31, 1.5, 'x', NaN, 2 ** 32]) attempt(`randomBytes ${n}`, () => crypto.randomBytes(n).length);
  for (const [o, s] of [[0, 11], [11, 0], [10, 0], [-1, 1], [5, 6]]) attempt(`randomFill ${o} ${s}`, () => crypto.randomFillSync(Buffer.alloc(10), o, s).length);
  for (const v of [new ArrayBuffer(8), new SharedArrayBuffer(8), new Float32Array(3), new DataView(new ArrayBuffer(9), 1), new Uint8Array(memory)]) {
    attempt('fill kind', () => crypto.randomFillSync(v) === v && new Uint8Array(v.buffer ?? v).some((x) => x !== 0));
    out('fill later', await new Promise((r) => crypto.randomFill(v, (e, x) => r([e, x === v]))));
  }
  for (const n of [0n, 1n, 2n, 3n, 4n, 561n, 7919n, 2n ** 127n - 1n, 2n ** 128n + 1n]) out('checkPrime', n, crypto.checkPrimeSync(n), await util.promisify(crypto.checkPrime)(n, { checks: 5 }));
  for (const checks of [-1, 2 ** 31, 1.5, 'x']) attempt(`checks ${checks}`, () => crypto.checkPrimeSync(7n, { checks }));
  for (const [size, o] of [[0], [-1], [2 ** 31], [1.5], [1], [8, { add: 1000n }], [8, { add: 10n, rem: 11n }], [8, { add: 'x' }], [32, { bigint: true, add: 7n }], [8, { safe: 1 }], [2, { add: 4n, rem: 3n, bigint: true }]]) {
    attempt(`generatePrime ${size} ${util.inspect(o)}`, () => { const p = crypto.generatePrimeSync(size, o); return size === 32 ? [typeof p, p % 7n] : p; });
  }
  for (const name of ['SHA-1', 'SHA-256', 'SHA-384', 'SHA-512', 'SHA3-256', 'SHA3-512', 'cSHAKE128', 'nope', 'MD5']) {
    for (const algorithm of [name, { name }, { name, length: 256 }, { name, length: 0 }, { name, length: 12 }]) {
      await crypto.subtle.digest(algorithm, Buffer.from('abc')).then((r) => out('subtle', algorithm, r), (e) => out('subtle', algorithm, e.name, e.code, e.message, e.cause?.message));
    }
  }
  {
    const key = await crypto.subtle.importKey('raw', Buffer.from('secret'), { name: 'HMAC', hash: 'SHA-256' }, true, ['sign', 'verify']);
    const s = await crypto.subtle.sign('HMAC', key, Buffer.from('abc'));
    out('subtle hmac', s, await crypto.subtle.verify('HMAC', key, s, Buffer.from('abc')), await crypto.subtle.verify('HMAC', key, s, Buffer.from('abd')),
        await crypto.subtle.verify('HMAC', key, Buffer.alloc(0), Buffer.from('abc')));
  }

  // timingSafeEqual, by any kind of memory.
  out(crypto.timingSafeEqual(Buffer.from('ab'), Buffer.from('ab')), crypto.timingSafeEqual(Buffer.from('ab'), new Uint8Array([97, 99])),
      crypto.timingSafeEqual(new Uint8Array(0), new ArrayBuffer(0)), crypto.timingSafeEqual(new Uint16Array([1]), new DataView(new Uint8Array([1, 0]).buffer)),
      crypto.timingSafeEqual(new ArrayBuffer(4), new Float32Array(1)));
  attempt('equal length', () => crypto.timingSafeEqual(Buffer.alloc(1), Buffer.alloc(2)));
  attempt('equal shared', () => crypto.timingSafeEqual(new SharedArrayBuffer(4), new SharedArrayBuffer(4)));
  attempt('equal shared binding', () => b.timingSafeEqual(new SharedArrayBuffer(4), new Uint8Array(new SharedArrayBuffer(4))));

  // The secure heap, engines, the level, FIPS.
  out(crypto.secureHeapUsed(), b.secureHeapUsed(), b.getOpenSSLSecLevelCrypto());
  {
    const s = b.secureBuffer(16);
    out(s, s.buffer.byteLength, s.constructor.name);
    s.fill(3);
    const moved = structuredClone(s, { transfer: [s.buffer] });
    out(moved, s.length);
  }
  for (const [id, flags] of [['nope'], ['nope', 1], ['dynamic'], ['', 0], ['x', 'y'], [1]]) {
    attempt(`setEngine ${id} ${flags}`, () => crypto.setEngine(id, flags));
  }
  out(b.setEngine('nope', 0xffff), b.setEngine('/nope/nope.so', 1));
  out(crypto.getFips(), b.getFipsCrypto(), b.testFipsCrypto(), crypto.constants.ENGINE_METHOD_ALL);
  attempt('setFips(false)', () => crypto.setFips(false));
  if (process.argv[2] !== 'fips') return;
  attempt('setFips(true)', () => crypto.setFips(true));
  out(crypto.getFips());
  attempt('createHash under fips', () => crypto.createHash('sha224').update('x').digest('hex'));
  attempt('hash under fips', () => crypto.hash('sha224', 'x'));
  attempt('hmac under fips', () => crypto.createHmac('sha224', 'x').update('x').digest('hex'));
  out(job(b.HashJob, 'sha256', Buffer.from('x')));
  attempt('setFips(false)', () => crypto.setFips(false));
  out(crypto.getFips());
  attempt('createHash after', () => crypto.createHash('sha224').update('x').digest('hex'));
})();
