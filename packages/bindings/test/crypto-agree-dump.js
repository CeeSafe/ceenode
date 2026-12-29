'use strict';
// The crypto binding's names, in order and as they are; and its key agreement, as Node 24 gives it: DiffieHellman,
// DiffieHellmanGroup, ECDH, ECDHConvertKey, getCurves, DHBitsJob and ECDHBitsJob, with keys of each kind, and what they
// say of what is wrong; printed so that two builds can be diffed.
// Left out: what stops Node (a wrong argument to a binding function, or a key of another kind).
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
const SYNC = b.kCryptoJobSync, ASYNC = b.kCryptoJobAsync;
const B = (...bytes) => Buffer.from(bytes);

(async () => {
  // The whole binding.
  // N-API's own ways are left out: its functions have prototypes, a job's async ids are properties, a binding is a plain object.
  out(Reflect.ownKeys(b).length, Object.isExtensible(b));
  for (const k of Reflect.ownKeys(b)) {
    if (typeof b[k] !== 'function') { out(k, desc(b, k), b[k]); continue; }
    const members = b[k].prototype ? Reflect.ownKeys(b[k].prototype) : [];
    const isClass = members.length > 1 || /^[A-Z]/.test(k) && k !== 'ECDHConvertKey';
    out(k, desc(b, k), b[k].name, b[k].length, desc(b[k], 'name'), Object.getPrototypeOf(b[k]) === Function.prototype, isClass);
    if (isClass) out(' ', desc(b[k], 'prototype'), Reflect.ownKeys(b[k]).filter((p) => !['arguments', 'caller'].includes(p)), members.toSorted().map((p) => [p, desc(b[k].prototype, p)]), Object.getPrototypeOf(b[k].prototype)?.constructor?.name);
  }

  // DiffieHellman: primes and generators of every form.
  const p5 = crypto.getDiffieHellman('modp5').getPrime(), p1 = crypto.getDiffieHellman('modp1').getPrime();
  const state = (label, dh) => {
    if (!dh) return;
    for (const m of ['getPrime', 'getGenerator', 'getPublicKey', 'getPrivateKey']) attempt(`${label} ${m}`, () => dh[m]());
    out(label, 'verifyError', dh.verifyError, desc(dh, 'verifyError'), Reflect.ownKeys(dh));
  };
  const G = [2, 5, 3, 1, 0, -1, 7, 2 ** 31 - 1, B(2), B(5), B(0), B(1), B(), B(0, 0, 2), Buffer.alloc(200, 3), new Uint8Array([2]).buffer, new Uint16Array([2]), new DataView(new ArrayBuffer(2))];
  for (const [i, prime] of [p5, p1, B(23), B(0, 23), B(7), B(5), B(3), B(2), B(1), B(0), B(), B(24), B(0xff, 0xff), Buffer.alloc(300, 0xff), Buffer.alloc(1300, 0xff), new Uint8Array(p1).buffer].entries()) {
    for (const [j, g] of G.entries()) state(`dh ${i} ${j}`, attempt(`dh ${i} ${j}`, () => new b.DiffieHellman(prime, g)));
  }
  for (const bits of [-(2 ** 31), -1, 0, 1, 2, 3, 100, 511, 10001, 20000]) for (const g of [2, 5, 1, 0, -5]) attempt(`dh bits ${bits} ${g}`, () => new b.DiffieHellman(bits, g).getPrime().length);
  for (const [bits, g] of [[512, 2], [512, 5], [512, 3], [513, 2], [600, 7]]) attempt(`dh made ${bits} ${g}`, () => { const dh = new b.DiffieHellman(bits, g); return [dh.getPrime().length, dh.getGenerator().toString('hex'), dh.verifyError, dh.generateKeys().length <= dh.getPrime().length]; });
  for (const args of [[], [23], [B(23)], [23, 2, 3], [B(23), 5, undefined]]) attempt(`dh of ${args.length}`, () => new b.DiffieHellman(...args).verifyError);

  // Keys given to it, and what it computes.
  for (const [name, prime] of [['modp1', p1], ['modp5', p5], ['23', B(23)], ['5', B(5)]]) {
    const dh = new b.DiffieHellman(prime, 2);
    state(`${name} new`, dh);
    attempt(`${name} compute without a key`, () => dh.computeSecret(B(4)));
    for (const [i, key] of [B(5), B(0), B(), B(1), B(0, 0, 9), Buffer.alloc(40, 0x55), Buffer.alloc(300, 0x55), new Uint8Array(B(6)).buffer].entries()) {
      const one = new b.DiffieHellman(prime, 2);
      attempt(`${name} private ${i}`, () => one.setPrivateKey(key));
      state(`${name} private ${i}`, one);
      const size = prime.length * 8;
      if (i < 5 && i !== 1 && i !== 2) attempt(`${name} public of private ${i}`, () => one.generateKeys());
      for (const [j, peer] of [B(4), B(0), B(), B(1), B(2), B(3), B(22), B(23), B(24), prime, Buffer.alloc(prime.length, 0x11), Buffer.alloc(prime.length + 1, 0x11), new Uint8Array(B(8))].entries()) attempt(`${name} private ${i} with ${j}`, () => one.computeSecret(peer));
      attempt(`${name} public ${i}`, () => one.setPublicKey(key));
      state(`${name} public ${i} of ${size}`, one);
      attempt(`${name} public ${i} generate`, () => one.generateKeys());
      attempt(`${name} public ${i} private`, () => one.setPrivateKey(B(3)));
      state(`${name} both ${i}`, one);
      attempt(`${name} both ${i} generate`, () => one.generateKeys());
    }
  }
  // Groups.
  for (const name of ['modp1', 'modp2', 'modp5', 'modp14', 'modp15', 'modp16', 'modp17', 'modp18', 'MODP14', 'Modp2', 'modp', 'modp3', 'modp144', '', 'x', 'modp1\0x', '\u00e9']) {
    const dh = attempt(`group ${JSON.stringify(name)}`, () => new b.DiffieHellmanGroup(name));
    if (!dh) continue;
    state(`group ${name}`, dh);
    out(Object.getPrototypeOf(dh) === b.DiffieHellmanGroup.prototype, Reflect.ownKeys(Object.getPrototypeOf(dh)));
    const other = new b.DiffieHellmanGroup(name);
    out(name, dh.generateKeys().length <= dh.getPrime().length, other.computeSecret === dh.computeSecret, (other.generateKeys(), dh.computeSecret(other.getPublicKey()).equals(other.computeSecret(dh.getPublicKey()))));
  }
  {
    const dh = new b.DiffieHellman(B(23), 5);
    const get = Object.getOwnPropertyDescriptor(dh, 'verifyError');
    out(get, get.get?.name, get.get?.length, get.set);
    // V8 words it otherwise for an accessor of N-API's.
    attempt('verifyError set', () => { try { dh.verifyError = 5; } catch (e) { return [e.name, dh.verifyError]; } });
    attempt('verifyError deleted', () => delete dh.verifyError);
  }

  // ECDH.
  const curves = attempt('curves', () => b.getCurves());
  out(curves);
  out(b.getCurves() === b.getCurves(), Array.isArray(curves));
  const forms = [4, 2, 6, 0, 1, 3, 5, 7, 8, 2 ** 32 - 1];
  for (const curve of [...curves, 'P-256', 'p256', 'P256', 'PRIME256V1', 'nope', '', 'prime256v1\0x', 'X25519', 'ED25519', 'rsaEncryption', '\u00e9']) {
    const label = `ecdh ${JSON.stringify(curve)}`;
    const e = attempt(label, () => new b.ECDH(curve));
    if (!e) { attempt(`${label} convert`, () => b.ECDHConvertKey(Buffer.alloc(65, 4), curve, 4)); continue; }
    out(Reflect.ownKeys(e), Reflect.ownKeys(Object.getPrototypeOf(e)));
    for (const f of forms.slice(0, 2)) attempt(`${label} public ${f}`, () => e.getPublicKey(f));
    attempt(`${label} private`, () => e.getPrivateKey());
    attempt(`${label} compute`, () => e.computeSecret(B(4)));
    const key = B(3, 7, 9);
    attempt(`${label} set`, () => e.setPrivateKey(key));
    attempt(`${label} private`, () => e.getPrivateKey());
    for (const f of forms) attempt(`${label} public ${f}`, () => e.getPublicKey(f));
    const other = new b.ECDH(curve);
    attempt(`${label} set other`, () => other.setPrivateKey(B(1, 2)));
    let theirs;
    try { theirs = other.getPublicKey(4); } catch { continue; }
    attempt(`${label} compute`, () => e.computeSecret(theirs));
    attempt(`${label} compute`, () => other.computeSecret(e.getPublicKey(2)));
    for (const f of forms) attempt(`${label} convert ${f}`, () => b.ECDHConvertKey(theirs, curve, f));
    for (const [i, bad] of [B(), B(0), B(4), theirs.subarray(1), theirs.subarray(0, -1), Buffer.concat([theirs, B(0)]), Buffer.alloc(theirs.length, 4), Buffer.alloc(3000, 4)].entries()) {
      attempt(`${label} compute bad ${i}`, () => e.computeSecret(bad));
      attempt(`${label} convert bad ${i}`, () => b.ECDHConvertKey(bad, curve, 4));
      const t = new b.ECDH(curve);
      attempt(`${label} public bad ${i}`, () => t.setPublicKey(bad));
      attempt(`${label} public bad ${i}`, () => t.getPublicKey(4));
    }
    for (const [i, bad] of [B(), B(0), B(0, 0, 0), B(1), Buffer.alloc(20, 0xff), Buffer.alloc(100, 0xff), Buffer.alloc(3000, 0xff)].entries()) {
      const t = new b.ECDH(curve);
      attempt(`${label} private ${i}`, () => t.setPrivateKey(bad));
      attempt(`${label} private ${i}`, () => t.getPrivateKey());
      attempt(`${label} private ${i}`, () => t.getPublicKey(4));
      attempt(`${label} kept ${i}`, () => { const k = new b.ECDH(curve); k.setPrivateKey(key); try { k.setPrivateKey(bad); } catch { } return k.getPrivateKey(); });
    }
    // A public key that is not the private one's, and one alone.
    const t = new b.ECDH(curve);
    attempt(`${label} public`, () => t.setPublicKey(theirs));
    attempt(`${label} public alone`, () => t.computeSecret(theirs));
    attempt(`${label} public alone`, () => t.getPrivateKey());
    attempt(`${label} private after`, () => t.setPrivateKey(key));
    attempt(`${label} private after`, () => t.getPublicKey(4));
    attempt(`${label} public after`, () => t.setPublicKey(theirs));
    attempt(`${label} mixed`, () => t.computeSecret(theirs));
    attempt(`${label} generate`, () => [e.generateKeys(), e.getPublicKey(4).length, e.getPrivateKey().length <= 80, e.computeSecret(theirs).equals(other.computeSecret(e.getPublicKey(4)))]);
  }

  // The jobs.
  const files = { p256: 'ec_p256_%.pem', p384: 'ec_p384_%.pem', p521: 'ec_p521_%.pem', k256: 'ec_secp256k1_%.pem', ed25519: 'ed25519_%.pem', x25519: 'x25519_%.pem', x448: 'x448_%.pem', dh: 'dh_%.pem', rsa: 'rsa_%_2048.pem', dsa: 'dsa_%.pem', mlkem: 'ml_kem_768_%.pem', mldsa: 'ml_dsa_44_%.pem' };
  const keys = {};
  for (const [name, f] of Object.entries(files)) keys[name] = [crypto.createPublicKey(read(f.replace('%', 'public')))[kHandle], crypto.createPrivateKey(read(f.replace('%', 'private')))[kHandle]];
  // Fixed keys of the same kinds, for the other side; of X25519 one that gives a secret of zeros too.
  const raw = (kind, bytes, type) => { const k = new b.KeyObjectHandle(); k.initEDRaw(kind, bytes, type); return k; };
  for (const [kind, size] of [['X25519', 32], ['X448', 56]]) keys[`${kind} 2`] = [raw(kind, Buffer.alloc(size, 9), b.kKeyTypePublic), raw(kind, Buffer.alloc(size, 8), b.kKeyTypePrivate)];
  keys['X25519 0'] = [raw('X25519', Buffer.alloc(32, 0), b.kKeyTypePublic), raw('X25519', Buffer.alloc(32, 1), b.kKeyTypePrivate)];
  const ec2 = (curve, bytes) => { const e = crypto.createECDH(curve); e.setPrivateKey(bytes); const point = e.getPublicKey(), half = (point.length - 1) / 2, name = { prime256v1: 'P-256', secp384r1: 'P-384' }[curve];
    const jwk = { kty: 'EC', crv: name, x: point.subarray(1, 1 + half).toString('base64url'), y: point.subarray(1 + half).toString('base64url'), d: Buffer.concat([Buffer.alloc(half - bytes.length), bytes]).toString('base64url') };
    return [crypto.createPublicKey({ key: jwk, format: 'jwk' })[kHandle], crypto.createPrivateKey({ key: jwk, format: 'jwk' })[kHandle]]; };
  keys['p256 2'] = ec2('prime256v1', B(5, 6)); keys['p384 2'] = ec2('secp384r1', B(5, 6));
  const dh2 = crypto.generateKeyPairSync('dh', { group: 'modp5' });
  keys['dh modp5'] = [dh2.publicKey[kHandle], dh2.privateKey[kHandle]];
  const run = async (label, make) => {
    empty();
    let job;
    try { job = make(SYNC); } catch (e) { out(label, 'throws', ...told(e)); return; }
    out(label, Object.getPrototypeOf(job)?.constructor?.name, Object.keys(job));
    empty();
    try { const [e, r] = job.run(); out(label, 'sync', e === undefined ? e : told(e), show(r)); } catch (e) { out(label, 'sync throws', ...told(e)); }
    await emptyPool();
    await new Promise((resolve) => { const j = make(ASYNC); j.ondone = (e, r) => { out(label, 'async', e === undefined ? e : told(e), show(r)); resolve(); }; out(label, j.run()); });
  };
  const same = /^modp5|dh modp5$/;
  for (const [one, [, priv]] of Object.entries(keys)) for (const [two, [pub]] of Object.entries(keys)) {
    if (same.test(one) && same.test(two)) { const [e, r] = new b.DHBitsJob(SYNC, pub, priv).run(); out(one, two, e, r.byteLength); continue; }
    await run(`DHBits ${one} ${two}`, (mode) => new b.DHBitsJob(mode, pub, priv));
    if (/^(p|k)\d|^x/i.test(one) && (/^x/i.test(one) || /^(p|k)\d/.test(two))) await run(`ECDHBits ${one} ${two}`, (mode) => new b.ECDHBitsJob(mode, pub, priv));
  }
  // A private key in the public one's place.
  for (const [one, two] of [['p256', 'p256 2'], ['x25519', 'X25519 2'], ['dh', 'dh']]) await run(`DHBits private ${one}`, (mode) => new b.DHBitsJob(mode, keys[two][1], keys[one][1]));

  // Their async resources.
  const seen = [];
  const hook = async_hooks.createHook({ init(id, type) { if (/REQUEST$/.test(type)) seen.push(type); } }).enable();
  await run('resource', (mode) => new b.DHBitsJob(mode, keys.x25519[0], keys.x25519[1]));
  await run('resource', (mode) => new b.ECDHBitsJob(mode, keys.x25519[0], keys.x25519[1]));
  hook.disable();
  out(seen);
})().catch((e) => { console.log(e); process.exit(1); });
