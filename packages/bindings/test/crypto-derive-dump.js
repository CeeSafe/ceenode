'use strict';
// The crypto binding's jobs that derive bytes, as Node 24 gives them: HKDF, PBKDF2, scrypt and Argon2, with digests, sizes
// and costs right and wrong; and those of encapsulation and of KMAC; what they say of what is wrong, and their async
// resources; printed so that two builds can be diffed.
// Left out: what stops Node (a wrong argument to a binding function).
const { internalBinding } = require('internal/test/binding');
const { kHandle } = require('internal/crypto/util');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const util = require('util');
const async_hooks = require('async_hooks');
const b = internalBinding('crypto');

Error.stackTraceLimit = 0;
process.env.UV_THREADPOOL_SIZE = '1';
const out = (...a) => console.log(a.map((x) => typeof x === 'string' ? x
  : util.inspect(x, { depth: 6, breakLength: Infinity, maxArrayLength: null, maxStringLength: null })).join(' '));
const desc = (o, k) => {
  const d = Object.getOwnPropertyDescriptor(o, k);
  return d && [d.get ? 'get' : typeof d.value, d.writable, d.enumerable, d.configurable].join(',');
};
const told = (e) => [e?.name, e?.code, e?.message, e?.library, e?.reason, e?.function, e?.opensslErrorStack, e?.constructor?.name, e && Object.keys(e)];
// OpenSSL's errors that some calls leave behind, which the next one would take for its own: a job that fails takes them all.
const emptyKey = new b.KeyObjectHandle();
emptyKey.initEDRaw('X25519', Buffer.alloc(32, 7), b.kKeyTypePrivate);
const emptier = new b.RSAKeyExportJob(b.kCryptoJobSync, b.kWebCryptoKeyFormatRaw, emptyKey, 0);
const empty = () => { emptier.run(); };
const emptyPool = () => new Promise((resolve) => {
  empty();
  const job = new b.RSAKeyExportJob(b.kCryptoJobAsync, b.kWebCryptoKeyFormatRaw, emptyKey, 0);
  job.ondone = resolve;
  job.run();
});
const show = (x) => ArrayBuffer.isView(x) || x instanceof ArrayBuffer ? `${x.constructor.name} ${x.byteLength} ${crypto.createHash('md5').update(Buffer.from(x)).digest('hex')}` : x;
const attempt = (label, fn) => {
  empty();
  try {
    const r = fn();
    out(label, Array.isArray(r) ? r.map(show) : show(r));
    return r;
  } catch (e) {
    out(label, 'throws', ...told(e));
  }
};
const fixtures = path.join(process.env.FIXTURES || '/work/node-src-24.13.1/test/fixtures', 'keys');
const read = (name) => fs.readFileSync(path.join(fixtures, name));
const SYNC = b.kCryptoJobSync, ASYNC = b.kCryptoJobAsync, SIGN = b.kSignJobModeSign, VERIFY = b.kSignJobModeVerify;
const none = [undefined, undefined, undefined];
const B = (...bytes) => Buffer.from(bytes);
const secret = (bytes) => crypto.createSecretKey(bytes)[kHandle];

(async () => {
  const seen = new Map();
  async_hooks.createHook({ init(id, type) { if (/REQUEST$/.test(type)) seen.set(type, (seen.get(type) ?? 0) + 1); } }).enable();
  const given = (r) => Array.isArray(r) ? r.map(show) : show(r);
  const run = async (label, make, what = given) => {
    empty();
    let job;
    try { job = make(SYNC); } catch (e) { out(label, 'throws', ...told(e)); return; }
    empty();
    try { const [e, r] = job.run(); out(label, 'sync', Object.keys(job), e === undefined ? e : told(e), what(r)); } catch (e) { out(label, 'sync throws', ...told(e)); }
    await emptyPool();
    await new Promise((resolve) => { const j = make(ASYNC); j.ondone = (e, r) => { out(label, 'async', e === undefined ? e : told(e), what(r)); resolve(); }; j.run(); });
  };
  const digests = ['sha256', 'SHA512', 'RSA-SHA1', 'sha3-384', 'md5', 'shake128', 'shake256', 'blake2b512', 'sm3', 'md5-sha1', 'sha512-256', 'RSA-MD4', 'nope', '', 'sha256\0x'];

  // HKDF.
  const inputs = { empty: B(), one: B(1), text: Buffer.from('some input'), long: Buffer.alloc(300, 7), ab: new Uint8Array([1, 2, 3]).buffer, view: new Uint16Array([5, 6]) };
  for (const digest of digests) for (const size of [0, 1, 20, 64, 100, 4080, 5000, 8160, 8161, 16320, 16321, 2 ** 31, 2 ** 32 - 1]) await run(`hkdf ${JSON.stringify(digest)} ${size}`, (mode) => new b.HKDFJob(mode, digest, crypto.createSecretKey(inputs.text), inputs.one, inputs.one, size));
  for (const key of ['empty', 'one', 'long']) for (const salt of Object.keys(inputs)) for (const info of [...Object.keys(inputs), 'big']) await run(`hkdf ${key} ${salt} ${info}`, (mode) => new b.HKDFJob(mode, 'sha256', crypto.createSecretKey(inputs[key]), inputs[salt], inputs[info] ?? Buffer.alloc(40000, 1), 42));

  // PBKDF2.
  for (const digest of digests) for (const size of [0, 1, 20, 64, 1000, -1, -(2 ** 31)]) for (const rounds of [1, 3, 0, -1]) await run(`pbkdf2 ${JSON.stringify(digest)} ${size} ${rounds}`, (mode) => new b.PBKDF2Job(mode, inputs.text, inputs.one, rounds, size, digest));
  for (const pass of Object.keys(inputs)) for (const salt of Object.keys(inputs)) await run(`pbkdf2 ${pass} ${salt}`, (mode) => new b.PBKDF2Job(mode, inputs[pass], inputs[salt], 7, 33, 'sha1'));

  // scrypt.
  for (const [n, r, p, most] of [[16, 1, 1, 32 << 20], [2, 1, 1, 32 << 20], [1024, 8, 16, 32 << 20], [1, 1, 1, 1 << 20], [0, 1, 1, 1 << 20], [3, 1, 1, 1 << 20], [16, 0, 1, 1 << 20], [16, 1, 0, 1 << 20], [2 ** 31, 8, 1, 32 << 20], [16384, 8, 1, 32 << 20], [16384, 8, 1, 1 << 20],
                                 [16, 1, 1, 0], [16, 1, 1, 1], [16, 1, 1, -1], [16, 1, 1, NaN], [16, 1, 1, Infinity], [16, 1, 1, -Infinity], [16, 1, 1, 2 ** 53], [16, 1, 1, 2 ** 64], [16, 1, 1, 4000.7], [16, 1, 1, 0.5], [2 ** 16, 1, 1, 2 ** 40], [2 ** 20, 2 ** 20, 2 ** 20, 2 ** 40], [2 ** 31, 2 ** 31, 1, 2 ** 60], [16, 2 ** 30, 2 ** 5, 2 ** 40]]) {
    for (const size of [0, 1, 64, 200]) await run(`scrypt ${n} ${r} ${p} ${most} ${size}`, (mode) => new b.ScryptJob(mode, inputs.text, inputs.one, n, r, p, most, size));
  }
  for (const pass of Object.keys(inputs)) for (const salt of Object.keys(inputs)) await run(`scrypt ${pass} ${salt}`, (mode) => new b.ScryptJob(mode, inputs[pass], inputs[salt], 16, 1, 1, 1 << 20, 33));

  // Argon2.
  const salt16 = Buffer.alloc(16, 2);
  const argon = (o) => (mode) => new b.Argon2Job(mode, o.pass ?? inputs.text, o.salt ?? salt16, o.lanes ?? 1, o.size ?? 32, o.memory ?? 64, o.passes ?? 1, o.secret ?? B(), o.extra ?? B(), o.type ?? 2);
  for (const type of [0, 1, 2]) {
    for (const lanes of [1, 2, 3, 4]) for (const memory of [8, 16, 24, 31, 32, 33, 64, 100]) for (const passes of [1, 3]) await run(`argon2 ${type} ${lanes} ${memory} ${passes}`, argon({ type, lanes, memory, passes }));
    for (const size of [0, 1, 3, 4, 5, 64, 65, 1000]) await run(`argon2 ${type} size ${size}`, argon({ type, size }));
    for (const s of [0, 1, 7, 8, 9, 64, 300]) await run(`argon2 ${type} salt ${s}`, argon({ type, salt: Buffer.alloc(s, 3) }));
    for (const pass of Object.keys(inputs)) for (const sec of Object.keys(inputs)) for (const extra of ['empty', 'one', 'long', 'ab']) await run(`argon2 ${type} ${pass} ${sec} ${extra}`, argon({ type, pass: inputs[pass], secret: inputs[sec], extra: inputs[extra] }));
  }
  for (const o of [{ lanes: 0 }, { lanes: 2 ** 24 }, { lanes: 2 ** 32 - 1 }, { memory: 0 }, { memory: 7 }, { memory: 2 ** 32 - 1, lanes: 2 ** 24 }, { passes: 0 }, { size: 2 ** 32 - 1, passes: 0 }, { lanes: 100, memory: 799 }, { lanes: 100, memory: 800 }, { memory: 0, passes: 0, lanes: 0, size: 0 }]) await run(`argon2 ${JSON.stringify(o)}`, argon(o));

  // Encapsulation. A new secret each time is told by its size, and that it is what the other side finds.
  const files = { mlkem512: 'ml_kem_512_%.pem', mlkem768: 'ml_kem_768_%.pem', mlkem1024: 'ml_kem_1024_%.pem', p256: 'ec_p256_%.pem', p384: 'ec_p384_%.pem', p521: 'ec_p521_%.pem', k256: 'ec_secp256k1_%.pem', ed25519: 'ed25519_%.pem', x25519: 'x25519_%.pem', x448: 'x448_%.pem', dh: 'dh_%.pem', rsa: 'rsa_%_2048.pem', pss: 'rsa_pss_%_2048.pem', dsa: 'dsa_%.pem', mldsa: 'ml_dsa_44_%.pem' };
  for (const [name, f] of Object.entries(files)) {
    let pub, priv;
    try { pub = crypto.createPublicKey(read(f.replace('%', 'public')))[kHandle]; priv = crypto.createPrivateKey(read(f.replace('%', 'private')))[kHandle]; } catch (e) { out(name, e.code); continue; }
    const text = read(f.replace('%', 'public')), privateText = read(f.replace('%', 'private'));
    const sizes = (r) => r?.map((x) => [x.constructor.name, x.length, x.buffer.byteLength === x.length]);
    await run(`encapsulate ${name}`, (mode) => new b.KEMEncapsulateJob(mode, pub, ...none), sizes);
    await run(`encapsulate ${name} private`, (mode) => new b.KEMEncapsulateJob(mode, priv, ...none), sizes);
    await run(`encapsulate ${name} pem`, (mode) => new b.KEMEncapsulateJob(mode, text, b.kKeyFormatPEM, undefined, null), sizes);
    await run(`encapsulate ${name} private pem`, (mode) => new b.KEMEncapsulateJob(mode, privateText, b.kKeyFormatPEM, undefined, null), sizes);
    let made;
    try { made = new b.KEMEncapsulateJob(SYNC, pub, ...none).run()[1]; } catch { made = [B(), Buffer.alloc(32, 1)]; }
    const found = (r) => r && [r.constructor.name, r.length, r.equals(made[0])];
    await run(`decapsulate ${name}`, (mode) => new b.KEMDecapsulateJob(mode, priv, ...none, made[1]), found);
    await run(`decapsulate ${name} pem`, (mode) => new b.KEMDecapsulateJob(mode, privateText, b.kKeyFormatPEM, undefined, null, made[1]), found);
    for (const [i, bad] of [B(), B(1), made[1].subarray(1), Buffer.concat([made[1], B(0)]), Buffer.alloc(made[1].length, 1), Buffer.alloc(5000, 1)].entries()) await run(`decapsulate ${name} bad ${i}`, (mode) => new b.KEMDecapsulateJob(mode, priv, ...none, bad), name === 'rsa' ? (r) => r?.length : given);
  }
  for (const bad of [B(), Buffer.from('nothing'), read('rsa_public_2048.pem').subarray(0, 90)]) {
    await run('encapsulate bad', (mode) => new b.KEMEncapsulateJob(mode, bad, b.kKeyFormatPEM, undefined, null));
    await run('decapsulate bad', (mode) => new b.KEMDecapsulateJob(mode, bad, b.kKeyFormatPEM, undefined, null, B(1)));
  }

  // KMAC.
  for (const name of ['KMAC128', 'KMAC256']) {
    for (const key of [0, 1, 3, 4, 16, 64, 168, 512, 513, 600]) for (const size of [0, 1, 16, 32, 100]) await run(`${name} key ${key} ${size}`, (mode) => new b.KmacJob(mode, SIGN, secret(Buffer.alloc(key, 5)), name, undefined, size, inputs.text, undefined));
    for (const custom of [undefined, B(), B(1), Buffer.alloc(512, 1), Buffer.alloc(513, 1), Buffer.alloc(5000, 1)]) for (const data of Object.values(inputs)) await run(`${name} custom ${custom?.length}`, (mode) => new b.KmacJob(mode, SIGN, secret(salt16), name, custom, 32, data, undefined));
    const right = Buffer.from(new b.KmacJob(SYNC, SIGN, secret(salt16), name, B(1), 32, inputs.text, undefined).run()[1]);
    const wrong = Buffer.from(right); wrong[31] ^= 1;
    for (const [i, code] of [right, wrong, right.subarray(1), B(), Buffer.concat([right, B(0)]), undefined].entries()) for (const size of [32, 0, 31]) await run(`${name} verify ${i} ${size}`, (mode) => new b.KmacJob(mode, VERIFY, secret(salt16), name, B(1), size, inputs.text, code));
    await run(`${name} big`, (mode) => new b.KmacJob(mode, SIGN, secret(salt16), name, undefined, 2 ** 21 - 1, inputs.text, undefined));
    await run(`${name} too big`, (mode) => new b.KmacJob(mode, SIGN, secret(salt16), name, undefined, 2 ** 21, inputs.text, undefined));
  }

  // The public functions, over the same jobs.
  const keyObject = crypto.createSecretKey(inputs.text);
  const kem = crypto.createPrivateKey(read('ml_kem_768_private.pem')), kemPublic = crypto.createPublicKey(kem), x = crypto.createPrivateKey(read('x25519_private.pem'));
  const both = async (label, name, ...args) => {
    attempt(`${label} sync`, () => crypto[`${name}Sync`](...args));
    try { await new Promise((resolve) => crypto[name](...args, (e, r) => { out(label, e ? told(e) : e, given(r)); resolve(); })); } catch (e) { out(label, 'throws', ...told(e)); }
  };
  for (const key of ['', 'key', keyObject, inputs.ab, inputs.view, crypto.randomBytes(0)]) for (const size of [0, 10, 8161]) await both(`hkdf() ${typeof key} ${size}`, 'hkdf', 'sha256', key, 'salt', 'info', size);
  for (const size of [0, 10]) await both(`pbkdf2() ${size}`, 'pbkdf2', 'pass', inputs.view, 5, size, 'sha256');
  for (const options of [{}, { N: 16, r: 1, p: 1 }, { N: 3 }, { maxmem: 10 }]) await both('scrypt()', 'scrypt', 'pass', 'salt', 20, options);
  for (const kind of ['argon2d', 'argon2i', 'argon2id']) await both(`argon2() ${kind}`, 'argon2', kind, { message: 'pass', nonce: 'saltsalt', parallelism: 2, tagLength: 20, memory: 16, passes: 2, secret: 's', associatedData: 'ad' });
  const { sharedKey, ciphertext } = crypto.encapsulate(kemPublic);
  out(sharedKey.length, ciphertext.length, crypto.decapsulate(kem, ciphertext).equals(sharedKey));
  attempt('decapsulate()', () => crypto.decapsulate(kem, inputs.text));
  attempt('encapsulate()', () => crypto.encapsulate(crypto.createPublicKey(read('ed25519_public.pem'))));
  await new Promise((resolve) => crypto.decapsulate(kem, inputs.text, (e) => { out('decapsulate()', told(e)); resolve(); }));
  attempt('diffieHellman()', () => crypto.diffieHellman({ privateKey: x, publicKey: crypto.createPublicKey(x) }));
  for (const [name, algorithm] of [['HKDF', { name: 'HKDF', hash: 'SHA-256', salt: inputs.one, info: inputs.one }], ['PBKDF2', { name: 'PBKDF2', hash: 'SHA-1', salt: inputs.one, iterations: 3 }]]) {
    const key = await crypto.subtle.importKey('raw', inputs.text, name, false, ['deriveBits', 'deriveKey']);
    for (const bits of [0, 8, 256, 255, null, 65288]) await crypto.subtle.deriveBits(algorithm, key, bits).then((r) => out(name, bits, show(r)), (e) => out(name, bits, e.name, e.message, e.cause?.code));
    await crypto.subtle.deriveKey(algorithm, key, { name: 'AES-GCM', length: 256 }, true, ['encrypt']).then((k) => crypto.subtle.exportKey('raw', k)).then((r) => out(name, show(r)), (e) => out(name, e.name, e.message));
  }
  out([...seen]);
})().catch((e) => { console.log(e); process.exit(1); });
