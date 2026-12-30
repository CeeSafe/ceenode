'use strict';
// The crypto binding's signatures, as Node 24 gives them: Sign and Verify, and SignJob, with each kind of key, digests,
// paddings, salts, both forms of a DSA signature, and contexts; what they say of what is wrong; printed so that two builds
// can be diffed. A signature that is another each time is told by what it must be: its length, and that it verifies.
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
const PEM = b.kKeyFormatPEM, DER = b.kKeyFormatDER;
const SIGN = b.kSignJobModeSign, VERIFY = b.kSignJobModeVerify, asDER = b.kSigEncDER, P1363 = b.kSigEncP1363;
const none = [undefined, undefined, undefined];
const message = Buffer.from('a message to sign');

(async () => {
  for (const k of ['Sign', 'Verify', 'SignJob', 'kSignJobModeSign', 'kSignJobModeVerify', 'kSigEncDER', 'kSigEncP1363', 'RSA_PKCS1_PSS_PADDING']) {
    out(k, desc(b, k), typeof b[k] === 'function' ? [b[k].name, b[k].length, Reflect.ownKeys(b[k].prototype).map((p) => [p, desc(b[k].prototype, p), b[k].prototype[p].name, b[k].prototype[p].length])] : b[k]);
  }

  const files = { rsa: 'rsa_%_2048.pem', pss: 'rsa_pss_%_2048.pem', 'pss sha1': 'rsa_pss_%_2048_sha1_sha1_20.pem', 'pss sha256 16': 'rsa_pss_%_2048_sha256_sha256_16.pem', 'pss sha512': 'rsa_pss_%_2048_sha512_sha256_20.pem', dsa: 'dsa_%.pem', dsa1025: 'dsa_%_1025.pem',
                  p256: 'ec_p256_%.pem', p384: 'ec_p384_%.pem', p521: 'ec_p521_%.pem', k256: 'ec_secp256k1_%.pem', ed25519: 'ed25519_%.pem', ed448: 'ed448_%.pem', x25519: 'x25519_%.pem', dh: 'dh_%.pem',
                  mldsa44: 'ml_dsa_44_%.pem', mldsa65: 'ml_dsa_65_%.pem', mldsa87: 'ml_dsa_87_%.pem', mlkem: 'ml_kem_768_%.pem', slh: 'slh_dsa_sha2_128f_%.pem', slhs: 'slh_dsa_shake_128f_%.pem' };
  const keys = {};
  for (const [name, f] of Object.entries(files)) {
    try { keys[name] = [crypto.createPublicKey(read(f.replace('%', 'public')))[kHandle], crypto.createPrivateKey(read(f.replace('%', 'private')))[kHandle]]; } catch (e) { out(name, e.code); }
  }
  // Of the kinds of which there is no file.
  for (const kind of ['slh-dsa-sha2-128f', 'slh-dsa-shake-128f']) {
    const pair = crypto.generateKeyPairSync(kind);
    keys[kind] = [pair.publicKey[kHandle], pair.privateKey[kHandle]];
  }
  const own = (name, padding) => /rsa$/.test(name) && padding !== 6;
  const signed = (way, name, padding, s) => s === undefined ? s : own(name, padding) || /^ed/.test(name) ? show(s) : /^(p|k)\d/.test(name) || name.startsWith('dsa') ? (s.byteLength >= 40 ? (way === P1363 ? s.byteLength : 'fine') : `short ${s.byteLength}`) : s.byteLength;

  // Sign and Verify.
  const PADDINGS = [undefined, 1, 3, 4, 5, 6, 0, -1, 99];
  const digests = ['sha1', 'SHA256', 'RSA-SHA512', 'sha3-256', 'md5', 'shake128', 'shake256', 'sha512-256', 'RSA-MD4', 'md5-sha1', 'ripemd160', 'sm3', 'blake2b512'];
  const sign = (digest, key, ...rest) => { const s = new b.Sign(); s.init(digest); s.update(message); return s.sign(key, ...none, ...rest); };
  const verify = (digest, key, signature, ...rest) => { const s = new b.Verify(); s.init(digest); s.update(message); return s.verify(key, ...none, signature, ...rest); };
  for (const [name, [pub, priv]] of Object.entries(keys)) {
    for (const digest of digests) {
      for (const padding of PADDINGS) {
        for (const salt of [undefined, 0, 20, 32, -1, -2, -3, -4, 1000]) {
          if (salt !== undefined && (padding !== 6 && !(padding === undefined && name.startsWith('pss')) || !/rsa|pss/.test(name))) continue;
          if (padding !== undefined && !/rsa|pss/.test(name) && padding !== 6) continue;
          for (const way of [asDER, P1363]) {
            const label = `${name} ${digest} ${padding} ${salt} ${way}`;
            let s;
            attempt(label, () => { s = sign(digest, priv, padding, salt, way); return signed(way, name, padding, s); });
            if (!s) continue;
            attempt(`${label} verified`, () => [verify(digest, pub, s, padding, salt, way), verify(digest, priv, s, padding, salt, way), verify(digest, pub, s, padding, undefined, way), verify(digest, pub, s, padding, 21, way)]);
            attempt(`${label} other form`, () => verify(digest, pub, s, padding, salt, 1 - way));
            attempt(`${label} other digest`, () => verify(digest === 'sha1' ? 'sha256' : 'sha1', pub, s, padding, salt, way));
            const wrong = Buffer.from(s);
            wrong[wrong.length - 1] ^= 1;
            attempt(`${label} wrong`, () => verify(digest, pub, wrong, padding, salt, way));
            attempt(`${label} short`, () => verify(digest, pub, s.subarray(0, -1), padding, salt, way));
            attempt(`${label} nothing`, () => verify(digest, pub, Buffer.alloc(0), padding, salt, way));
          }
        }
      }
    }
    attempt(`${name} nothing to verify`, () => verify('sha256', pub, Buffer.alloc(0), undefined, undefined, asDER));
    attempt(`${name} zeros to verify`, () => verify('sha256', pub, Buffer.alloc(64), undefined, undefined, P1363));
    attempt(`${name} form 2`, () => sign('sha256', priv, undefined, undefined, 2));
    attempt(`${name} form -1`, () => verify('sha256', pub, Buffer.alloc(64), undefined, undefined, -1));
  }
  const rsa = keys.rsa;
  for (const name of ['nope', '', 'sha256\0x', 'SHA-256', 'sha2-256', 'é']) {
    attempt(`Sign ${JSON.stringify(name)}`, () => new b.Sign().init(name));
    attempt(`Verify ${JSON.stringify(name)}`, () => new b.Verify().init(name));
  }
  for (const Class of ['Sign', 'Verify']) {
    const end = Class === 'Sign' ? (s, key = rsa[1]) => s.sign(key, ...none, undefined, undefined, asDER) : (s, key = rsa[0]) => s.verify(key, ...none, Buffer.alloc(256), undefined, undefined, asDER);
    attempt(`${Class} not begun`, () => new b[Class]().update('x'));
    attempt(`${Class} not begun, ended`, () => end(new b[Class]()));
    attempt(`${Class} gives`, () => { const s = new b[Class](); return [s.init('sha256'), s.update('x'), s.update('é', 'latin1'), s.update('ff', 'hex'), s.update(new Uint16Array(3)), s.update(Buffer.alloc(0)), end(s)]; });
    attempt(`${Class} twice`, () => { const s = new b[Class](); s.init('sha256'); end(s); return end(s); });
    attempt(`${Class} after its end`, () => { const s = new b[Class](); s.init('sha256'); end(s); s.update('x'); });
    attempt(`${Class} again`, () => { const s = new b[Class](); s.init('sha256'); end(s); s.init('sha1'); return end(s); });
    // A key that is wrong leaves the digest, and one that cannot sign takes it.
    for (const key of ['ed25519', 'x25519', 'mlkem', 'dh']) if (keys[key]) attempt(`${Class} after ${key}`, () => { const s = new b[Class](); s.init('sha256'); try { out(end(s, keys[key][Class === 'Sign' ? 1 : 0])); } catch (e) { out(...told(e)); } empty(); return end(s); });
  }
  attempt('Verify, malformed', () => { const s = new b.Verify(); s.init('sha256'); try { s.verify(keys.p256[0], ...none, Buffer.alloc(63), undefined, undefined, P1363); } catch (e) { out(...told(e)); } return s.verify(keys.p256[0], ...none, Buffer.alloc(64), undefined, undefined, P1363); });
  // Keys as they are given.
  const lock = () => crypto.createPrivateKey(read('rsa_private_2048.pem')).export({ type: 'pkcs8', format: 'pem', cipher: 'aes-128-cbc', passphrase: 'p' });
  // The salt is random, and with one in some hundreds a wrong passphrase gives what looks like a key until it is read.
  const refused = (key) => { try { crypto.createPrivateKey({ key, passphrase: 'q' }); } catch (e) { return e.code === 'ERR_OSSL_BAD_DECRYPT'; } return false; };
  let locked = lock();
  while (!refused(locked)) locked = lock();
  const pub = read('rsa_public_2048.pem'), priv = read('rsa_private_2048.pem');
  for (const [label, ...given] of [['private pem', priv, PEM, undefined, undefined], ['private pem, text', `${priv}`, PEM, undefined, undefined], ['locked', Buffer.from(locked), PEM, undefined, Buffer.from('p')], ['locked, wrong', Buffer.from(locked), PEM, undefined, Buffer.from('q')], ['locked, none', Buffer.from(locked), PEM, undefined, undefined],
    ['public pem', pub, PEM, undefined, undefined], ['nothing', Buffer.alloc(0), PEM, undefined, undefined], ['certificate', read('agent1-cert.pem'), PEM, undefined, undefined], ['der', crypto.createPrivateKey(priv).export({ type: 'pkcs8', format: 'der' }), DER, b.kKeyEncodingPKCS8, undefined], ['public der', crypto.createPublicKey(pub).export({ type: 'spki', format: 'der' }), DER, b.kKeyEncodingSPKI, undefined]]) {
    if (label !== 'public der') attempt(`Sign ${label}`, () => { const s = new b.Sign(); s.init('sha256'); return s.sign(...given, undefined, undefined, asDER); });
    if (typeof given[0] !== 'string') attempt(`Verify ${label}`, () => { const s = new b.Verify(); s.init('sha256'); return s.verify(...given, Buffer.alloc(256), undefined, undefined, asDER); });
  }

  // The job.
  const kinds = [];
  const hook = async_hooks.createHook({ init(id, type) { if (/REQUEST$/.test(type)) kinds.push(type); } }).enable();
  const both = async (label, args, tell = show) => {
    let last;
    for (const mode of [b.kCryptoJobSync, b.kCryptoJobAsync]) {
      await emptyPool();
      kinds.length = 0;
      let job;
      try { job = new b.SignJob(mode, ...args); } catch (e) { out(label, mode, 'throws', ...told(e)); continue; }
      let answer;
      try { answer = mode === b.kCryptoJobSync ? job.run() : await new Promise((done) => { job.ondone = (...a) => done(a); job.run(); }); } catch (e) { out(label, mode, 'run throws', ...told(e)); continue; }
      const [error, result] = answer;
      out(label, mode, kinds.join(), error === undefined ? 'fine' : told(error), result === undefined ? result : tell(result));
      last = result;
    }
    return last;
  };
  for (const [name, [pub, priv]] of Object.entries(keys)) {
    const slow = name.startsWith('slh');
    for (const digest of [undefined, null, 'sha256', 'sha1', 'shake128', 'nope']) {
      for (const [padding, salt] of [[undefined, undefined], [1, undefined], [6, undefined], [6, 20], [6, -1], [6, 1000], [3, undefined], [undefined, 16]]) {
        if (padding !== undefined && !/rsa|pss/.test(name) && salt !== 20) continue;
        if (salt === 16 && !/pss/.test(name)) continue;
        for (const way of [undefined, asDER, P1363]) {
          for (const context of [undefined, Buffer.alloc(0), Buffer.from('context'), Buffer.alloc(255, 1), Buffer.alloc(256)]) {
            if (context && (digest !== undefined || padding !== undefined || way !== undefined)) continue;
            if (slow && (way !== undefined || context?.length === 255 || digest === null)) continue;
            const label = `job ${name} ${digest} ${padding} ${salt} ${way} ${context?.length}`;
            const rest = [message, digest, salt, padding, way, context];
            const s = await both(label, [SIGN, priv, ...none, ...rest], (r) => signed(way, name, padding, r));
            await both(`${label} of nothing`, [VERIFY, pub, ...none, ...rest, Buffer.alloc(0)]);
            await both(`${label} of zeros`, [VERIFY, pub, ...none, ...rest, Buffer.alloc(64)]);
            if (!s) continue;
            await both(`${label} verified`, [VERIFY, pub, ...none, ...rest, s]);
            const wrong = Buffer.from(s.slice(0));
            wrong[wrong.length >> 1] ^= 1;
            await both(`${label} wrong`, [VERIFY, pub, ...none, ...rest, wrong]);
            if (!slow) await both(`${label} by the private key`, [VERIFY, priv, ...none, ...rest, s]);
            if (context) await both(`${label} other context`, [VERIFY, pub, ...none, ...rest.with(5, Buffer.from('other')), s]);
          }
        }
      }
    }
    if (!slow) await both(`job ${name} empty`, [SIGN, priv, ...none, Buffer.alloc(0), undefined, undefined, undefined, undefined, undefined], (r) => signed(undefined, name, undefined, r));
  }
  await both('job form 2', [SIGN, keys.p256[1], ...none, message, 'sha256', undefined, undefined, 2, undefined]);
  await both('job pem', [SIGN, priv, PEM, undefined, undefined, message, 'sha256', undefined, undefined, undefined, undefined]);
  await both('job pem to verify', [VERIFY, priv, PEM, undefined, undefined, message, 'sha256', undefined, undefined, undefined, undefined, Buffer.alloc(256)]);
  await both('job locked, wrong', [SIGN, Buffer.from(locked), PEM, undefined, Buffer.from('q'), message, 'sha256', undefined, undefined, undefined, undefined]);
  await both('job context as a string', [SIGN, keys.ed448[1], ...none, message, undefined, undefined, undefined, undefined, new Uint8Array([1, 2]).buffer]);
  hook.disable();

  // Through crypto.
  attempt('crypto.sign', () => crypto.sign('sha256', message, priv));
  attempt('crypto.sign ed', () => crypto.sign(null, message, { key: read('ed25519_private.pem') }));
  attempt('crypto.sign, no digest', () => crypto.sign(undefined, message, read('ec_p256_private.pem')).length > 60);
  attempt('crypto.sign ed, digest', () => crypto.sign('sha256', message, read('ed25519_private.pem')));
  attempt('crypto.sign x25519', () => crypto.sign(null, message, read('x25519_private.pem')));
  attempt('crypto.sign, small salt', () => crypto.sign('sha512', message, { key: priv, padding: 6, saltLength: 500 }));
  attempt('crypto.sign context', () => crypto.sign(null, message, { key: priv, context: Buffer.from('x') }));
  attempt('crypto.verify context', () => crypto.verify(null, message, { key: read('ed448_public.pem'), context: Buffer.from('x') }, crypto.sign(null, message, { key: read('ed448_private.pem'), context: Buffer.from('x') })));
  attempt('createSign', () => crypto.createSign('RSA-SHA1').update('é').sign(priv, 'hex'));
  attempt('createSign ed', () => crypto.createSign('sha256').update('é').sign(read('ed25519_private.pem')));
  attempt('createVerify', () => crypto.createVerify('sha256').update(message).verify({ key: read('ec_p256_public.pem'), dsaEncoding: 'ieee-p1363' }, crypto.createSign('sha256').update(message).sign({ key: read('ec_p256_private.pem'), dsaEncoding: 'ieee-p1363' })));
  await new Promise((resolve) => crypto.sign('sha512', message, { key: priv, padding: 6, saltLength: 500 }, (...a) => { out('later', a.map((x) => x instanceof Error ? told(x) : show(x))); resolve(); }));
  const { subtle } = crypto.webcrypto;
  const pair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-521' }, true, ['sign', 'verify']);
  const s = await subtle.sign({ name: 'ECDSA', hash: 'SHA-512' }, pair.privateKey, message);
  out('subtle', s.byteLength, await subtle.verify({ name: 'ECDSA', hash: 'SHA-512' }, pair.publicKey, s, message), await subtle.verify({ name: 'ECDSA', hash: 'SHA-512' }, pair.publicKey, s.slice(1), message));
})().catch((e) => { console.log(e); process.exit(1); });
