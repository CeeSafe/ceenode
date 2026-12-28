'use strict';
// The crypto binding's keys, as Node 24 gives them: reading and writing each kind in each form, JWKs, raw keys, details,
// comparison, generation, the export jobs, and keys sent in messages; printed so that two builds can be diffed. Keys that
// are generated are told by what they must be. Left out: what stops Node (a wrong argument to a binding function).
const { internalBinding } = require('internal/test/binding');
const { kHandle } = require('internal/crypto/util');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const util = require('util');
const async_hooks = require('async_hooks');
const { Worker, isMainThread, parentPort, MessageChannel } = require('worker_threads');
const b = internalBinding('crypto');
const sha = (x) => crypto.createHash('sha256').update(x).digest('hex').slice(0, 24);

if (!isMainThread) {
  // Keys that arrive, and go back.
  parentPort.on('message', (keys) => {
    if (keys === null) return parentPort.close();
    parentPort.postMessage({ keys, told: keys.map((k) => [k.constructor.name, k.type, k.asymmetricKeyType, k.symmetricKeySize,
      sha(k.type === 'secret' ? k.export() : k.export({ type: k.type === 'public' ? 'spki' : 'pkcs8', format: 'der' }))]) });
  });
  return;
}

Error.stackTraceLimit = 0;
const out = (...a) => console.log(a.map((x) => typeof x === 'string' ? x
  : util.inspect(x, { depth: 6, breakLength: Infinity, maxArrayLength: null, maxStringLength: null })).join(' '));
const desc = (o, k) => {
  const d = Object.getOwnPropertyDescriptor(o, k);
  return d && [d.get ? 'get' : typeof d.value, d.writable, d.enumerable, d.configurable].join(',');
};
const told = (e) => [e?.name, e?.code, e?.message, e?.library, e?.reason, e?.function, e?.opensslErrorStack, e?.constructor?.name, e && Object.keys(e)];
// OpenSSL's errors that some calls leave behind, which the next one would take for its own: a job that fails takes them all.
let emptier;
let emptyKey;
const empty = () => {
  if (!emptier) {
    const key = new b.KeyObjectHandle();
    key.initEDRaw('X25519', Buffer.alloc(32, 7), b.kKeyTypePrivate);
    emptyKey = key;
    emptier = new b.RSAKeyExportJob(b.kCryptoJobSync, b.kWebCryptoKeyFormatRaw, key, 0);
  }
  emptier.run();
};
// The same of the pool's thread, which is one: each thread has errors of its own.
process.env.UV_THREADPOOL_SIZE = '1';
const emptyPool = () => new Promise((resolve) => {
  empty();
  const job = new b.RSAKeyExportJob(b.kCryptoJobAsync, b.kWebCryptoKeyFormatRaw, emptyKey, 0);
  job.ondone = resolve;
  job.run();
});
const attempt = (label, fn) => {
  empty();
  try {
    const r = fn();
    out(label, r);
    return r;
  } catch (e) {
    out(label, 'throws', ...told(e));
  }
};
const brief = (x) => typeof x === 'string' ? `text ${x.length} ${x.split('\n')[0]} ${sha(x)}`
  : Buffer.isBuffer(x) || x instanceof ArrayBuffer ? `${x.constructor.name} ${x.byteLength} ${sha(Buffer.from(x))}` : x;
const fixtures = path.join(process.env.FIXTURES || '/work/node-src-24.13.1/test/fixtures', 'keys');
const read = (name) => fs.readFileSync(path.join(fixtures, name));

const DER = b.kKeyFormatDER, PEM = b.kKeyFormatPEM, JWK = b.kKeyFormatJWK;
const { kKeyTypeSecret: SECRET, kKeyTypePublic: PUBLIC, kKeyTypePrivate: PRIVATE,
        kKeyEncodingPKCS1: PKCS1, kKeyEncodingPKCS8: PKCS8, kKeyEncodingSPKI: SPKI, kKeyEncodingSEC1: SEC1 } = b;
const types = { PKCS1, PKCS8, SPKI, SEC1 };
const handleOf = (type, ...args) => { empty(); const h = new b.KeyObjectHandle(); const r = h.init(type, ...args); if (r !== undefined) out('init gave', r); return h; };

(async () => {
  // Shape.
  const constants = Object.keys(b).filter((k) => /^(kKeyType|kKeyFormat|kKeyEncoding|kSigEnc|kWebCryptoKeyFormat|EVP_PKEY_)/.test(k)).sort();
  for (const name of constants) out(name, desc(b, name), b[name]);
  out('KeyObjectHandle', desc(b, 'KeyObjectHandle'), b.KeyObjectHandle.name, b.KeyObjectHandle.length, Object.keys(b.KeyObjectHandle.prototype));
  for (const k of Object.getOwnPropertyNames(b.KeyObjectHandle.prototype)) out(' ', k, desc(b.KeyObjectHandle.prototype, k), b.KeyObjectHandle.prototype[k].name, b.KeyObjectHandle.prototype[k].length);
  out('under', Object.getPrototypeOf(b.KeyObjectHandle) === Function.prototype, Object.getPrototypeOf(b.KeyObjectHandle.prototype) === Object.prototype, Reflect.ownKeys(new b.KeyObjectHandle()));
  out('createNativeKeyObjectClass', desc(b, 'createNativeKeyObjectClass'), b.createNativeKeyObjectClass.name, b.createNativeKeyObjectClass.length);
  const Native = Object.getPrototypeOf(crypto.KeyObject);
  out('native', Native.name, Native.length, Object.getOwnPropertyNames(Native).filter((k) => k !== 'prototype' && k !== 'arguments' && k !== 'caller'),
      Object.getOwnPropertyNames(Native.prototype), desc(Native.prototype, 'constructor'), Object.getPrototypeOf(Native) === Function.prototype);
  for (const name of ['RsaKeyPairGenJob', 'DsaKeyPairGenJob', 'EcKeyPairGenJob', 'NidKeyPairGenJob', 'DhKeyPairGenJob', 'SecretKeyGenJob', 'RSAKeyExportJob', 'DHKeyExportJob', 'ECKeyExportJob']) {
    const c = b[name];
    out(name, desc(b, name), c.name, c.length, Object.getOwnPropertyNames(c.prototype).map((k) => [k, desc(c.prototype, k)]), Object.getPrototypeOf(c)?.name);
  }
  {
    // A class of another: its callback's array is given back, whatever it has.
    const kept = [];
    attempt('callback throws', () => b.createNativeKeyObjectClass(() => { throw new RangeError('no'); }));
    out(kept.length);
  }

  // Secret keys.
  for (const bytes of ['', 'a', 'x'.repeat(1000)]) {
    const h = handleOf(SECRET, Buffer.from(bytes));
    out('secret', bytes.length, h.getSymmetricKeySize(), brief(h.export()), h.exportJwk({}, false), h.keyDetail({ was: 1 }), h.equals(handleOf(SECRET, Buffer.from(bytes))), h.equals(handleOf(SECRET, Buffer.from('b'))));
  }
  {
    const source = Buffer.from('changes');
    const h = handleOf(SECRET, source);
    source.fill(0);
    out('a copy', h.export().toString(), h.export() === h.export());
    const wide = new Uint16Array([1, 2, 3, 4]);
    out('of a part', handleOf(SECRET, wide.subarray(1, 3)).export(), handleOf(SECRET, wide.buffer).export(), handleOf(SECRET, new DataView(wide.buffer, 3, 2)).export());
    h.init(SECRET, Buffer.from('again'));
    out('again', h.export().toString());
  }

  // Every key of the fixtures, in every form that it can be written in, and read back.
  const files = fs.readdirSync(fixtures).filter((f) => /\.(pem|crt|cer)$/.test(f) && !/csr|crl/.test(f)).sort();
  const passphrase = (f) => /encrypted/.test(f) ? 'password' : undefined;
  const written = (h, type) => {
    for (const [name, encoding] of Object.entries(types)) {
      for (const format of [PEM, DER, ...(type === PRIVATE ? [JWK] : [])]) {
        // What is not RSA's Node hands to OpenSSL as no key at all.
        if (type === PUBLIC && encoding === PKCS1 && !/^rsa/.test(h.getAsymmetricKeyType())) continue;
        const label = `    ${name} ${['DER', 'PEM', 'JWK'][format]}`;
        let given;
        empty();
        try {
          given = type === PUBLIC ? h.export(format, encoding) : h.export(format, encoding, undefined, undefined);
        } catch (e) {
          out(label, 'throws', ...told(e));
          continue;
        }
        out(label, brief(given));
        const back = new b.KeyObjectHandle();
        empty();
        try {
          back.init(type, Buffer.from(given), format, type === PUBLIC && encoding !== PKCS1 ? SPKI : encoding, undefined);
          out('      back', back.getAsymmetricKeyType(), back.equals(h), h.equals(back));
        } catch (e) {
          out('      back throws', ...told(e));
        }
      }
    }
  };
  const jwks = [];
  for (const f of files) {
    const text = read(f);
    for (const type of [PRIVATE, PUBLIC]) {
      const h = new b.KeyObjectHandle();
      empty();
      try {
        h.init(type, text, PEM, undefined, passphrase(f) && Buffer.from(passphrase(f)));
      } catch (e) {
        out(f, type, 'throws', ...told(e));
        continue;
      }
      out(f, type, h.getAsymmetricKeyType());
      if (h.getAsymmetricKeyType() === undefined) continue;
      attempt('  details', () => h.keyDetail({}));
      if (h.getAsymmetricKeyType() === 'ec') out('  checked', h.checkEcKeyData());
      const jwk = attempt('  jwk', () => h.exportJwk({ first: true }, false));
      if (h.getAsymmetricKeyType() === 'rsa-pss') attempt('  jwk of rsa-pss', () => h.exportJwk({}, true));
      if (jwk) jwks.push([f, type, h, jwk]);
      if (/^(x|ed|ml-|slh)/.test(h.getAsymmetricKeyType())) attempt('  raw', () => brief(h.rawPublicKey()));
      if (type === PRIVATE && /^ml-/.test(h.getAsymmetricKeyType())) attempt('  seed', () => brief(h.rawSeed()));
      written(h, type);
    }
  }

  // Encrypted.
  const rsa = handleOf(PRIVATE, read('rsa_private_2048.pem'), PEM, undefined, undefined);
  const ec = handleOf(PRIVATE, read('ec_p256_private.pem'), PEM, undefined, undefined);
  const ed = handleOf(PRIVATE, read('ed25519_private.pem'), PEM, undefined, undefined);
  // Put together from its parts, a key is written another way.
  const again = (h) => { const g = new b.KeyObjectHandle(); g.initJwk(h.exportJwk({}, false), 'P-256'); return g; };
  for (const [name, h, encodings] of [['rsa', rsa, { PKCS1, PKCS8 }], ['ec', ec, { SEC1, PKCS8 }], ['ed', ed, { PKCS8 }], ['rsa of parts', again(rsa), { PKCS1, PKCS8 }], ['ec of parts', again(ec), { SEC1, PKCS8 }]]) {
    for (const [which, encoding] of Object.entries(encodings)) {
      for (const format of [PEM, DER]) {
        for (const cipher of ['aes-256-cbc', 'AES-128-CBC', 'des-ede3-cbc', 'aes-128-gcm', 'chacha20', 'aes-128-ecb', 'id-aes128-wrap', 'nope', '']) {
          for (const pass of ['', 'secret', 'p'.repeat(1025)]) {
            const label = `${name} ${which} ${format} ${cipher} ${pass.length}`;
            let given;
            empty();
            try {
              given = h.export(format, encoding, cipher, Buffer.from(pass));
            } catch (e) {
              out(label, 'throws', ...told(e));
              continue;
            }
            out(label, typeof given, typeof given === 'string' ? given.split('\n').slice(0, 2).map((l) => l.replace(/^[A-Za-z0-9+/=]{20,}$/, '…')) : given.length > 100);
            for (const [how, attemptPass] of [['same', pass], ['none', undefined], ['wrong', 'other'], ['empty', ''], ['long', 'q'.repeat(2000)]]) {
              const back = new b.KeyObjectHandle();
              const p = attemptPass === undefined ? undefined : Buffer.from(attemptPass);
              empty();
              try {
                back.init(PRIVATE, Buffer.from(given), format, encoding, p);
                out('  ', how, back.equals(h));
              } catch (e) {
                // What a wrong password decrypts to is another thing each time.
                if (how === 'same' || how === 'none') out('  ', how, 'throws', ...told(e));
                else out('  ', how, 'throws', e.name);
              }
            }
          }
        }
      }
    }
  }
  for (const f of ['rsa_private_encrypted.pem', 'dsa_private_encrypted.pem', 'dsa_private_encrypted_1025.pem']) {
    for (const type of [PRIVATE, PUBLIC]) {
      for (const pass of [undefined, null, Buffer.from('password'), new Uint8Array(Buffer.from('password')).buffer, Buffer.alloc(0), Buffer.from('wrong')]) {
        const back = new b.KeyObjectHandle();
        empty();
        try {
          back.init(type, read(f), PEM, null, pass);
          out(f, type, pass && pass.byteLength, back.getAsymmetricKeyType(), back.keyDetail({}));
        } catch (e) {
          out(f, type, pass && pass.byteLength, 'throws', ...told(e));
        }
      }
    }
  }

  // What is no key, or another.
  const spki = rsa && handleOf(PUBLIC, read('rsa_public_2048.pem'), PEM, undefined, undefined).export(DER, SPKI);
  const pkcs8 = rsa.export(DER, PKCS8, null, null);
  const pkcs1 = rsa.export(DER, PKCS1, null, null);
  const inputs = {
    'nothing': Buffer.alloc(0), 'text': Buffer.from('hello'), 'zeros': Buffer.alloc(64), 'a sequence': Buffer.from([0x30]), 'a short one': Buffer.from([0x30, 3, 2, 1, 0]),
    'a long length': Buffer.from([0x30, 0x89, 1, 2, 3, 4, 5, 6, 7, 8, 9]), 'a length past it': Buffer.from([0x30, 0x82, 0xff, 0xff, 2, 1, 0]), 'an indefinite one': Buffer.from([0x30, 0x80, 0, 0]),
    'spki': spki, 'pkcs8': pkcs8, 'pkcs1': pkcs1, 'sec1': ec.export(DER, SEC1, null, null), 'cut spki': spki.subarray(0, 100), 'cut pkcs8': pkcs8.subarray(0, 100), 'cut pkcs1': pkcs1.subarray(0, 100),
    'more after': Buffer.concat([spki, Buffer.from('more')]), 'more after pkcs8': Buffer.concat([pkcs8, Buffer.from('more')]),
    'pem of nothing': Buffer.from('-----BEGIN PUBLIC KEY-----\n-----END PUBLIC KEY-----\n'), 'pem of text': Buffer.from('-----BEGIN PUBLIC KEY-----\nhello\n-----END PUBLIC KEY-----\n'),
    'pem of zeros': Buffer.from('-----BEGIN PRIVATE KEY-----\nAAAAAAAAAAA=\n-----END PRIVATE KEY-----\n'), 'pem of another name': Buffer.from('-----BEGIN OTHER-----\nAAAA\n-----END OTHER-----\n'),
    'pem without an end': read('rsa_public_2048.pem').subarray(0, 200), 'text around': Buffer.concat([Buffer.from('before\n'), read('rsa_public_2048.pem'), Buffer.from('after')]),
    'certificate cut': read('agent1-cert.pem').subarray(0, 300), 'bad pkcs8': read('rsa_private_pkcs8_bad.pem'), 'two': Buffer.concat([read('ec_p256_private.pem'), read('rsa_public_2048.pem')]),
    'parameters first': Buffer.concat([read('dsa_params.pem'), read('dsa_private.pem')]),
  };
  for (const [name, bytes] of Object.entries(inputs)) {
    for (const type of [PRIVATE, PUBLIC]) {
      for (const [format, encoding] of [[PEM, undefined], [DER, PKCS1], [DER, PKCS8], [DER, SPKI], [DER, SEC1], [JWK, PKCS1]]) {
        if (type === PUBLIC && format === JWK) continue;
        attempt(`${name} as ${type} ${format} ${encoding}`, () => { const h = handleOf(type, bytes, format, encoding, undefined); return [h.getAsymmetricKeyType(), h.keyDetail({})]; });
      }
    }
  }
  attempt('a string', () => handleOf(PRIVATE, read('rsa_private.pem').toString(), PEM, undefined, undefined).getAsymmetricKeyType());
  attempt('a key kept when another cannot be read', () => {
    const h = handleOf(PRIVATE, read('ec_p256_private.pem'), PEM, undefined, undefined);
    try { h.init(PRIVATE, Buffer.from('no'), PEM, undefined, undefined); } catch (e) { out(e.code); }
    return h.getAsymmetricKeyType();
  });
  attempt('public of a handle', () => { const h = handleOf(PUBLIC, rsa, undefined, undefined, undefined); return [h.exportJwk({}, false).d, h.equals(handleOf(PUBLIC, spki, DER, SPKI, undefined))]; });

  // JWKs, read again and with their parts gone or wrong.
  for (const [f, type, h, jwk] of jwks) {
    if (jwk.kty === 'OKP' || jwk.kty === 'AKP') continue;
    const back = new b.KeyObjectHandle();
    out('jwk', f, back.initJwk(jwk, jwk.crv), type, back.equals(h), back.getAsymmetricKeyType());
    written(back, type);
  }
  const rsaJwk = rsa.exportJwk({}, false), ecJwk = ec.exportJwk({}, false);
  for (const [name, jwk] of [['rsa', rsaJwk], ['ec', ecJwk], ['oct', { kty: 'oct', k: 'c2VjcmV0' }]]) {
    for (const key of Object.keys(jwk)) {
      for (const [how, value] of [['gone', undefined], ['null', null], ['a number', 1], ['empty', ''], ['no base64', '!!!'], ['another', 'AQAB'], ['padded', jwk[key] + '=='], ['classic', jwk[key].replace(/-/g, '+').replace(/_/g, '/')], ['spaced', jwk[key].split('').join(' \n')], ['wide', jwk[key] + '\u0141']]) {
        attempt(`${name} jwk, ${key} ${how}`, () => { const g = new b.KeyObjectHandle(); const r = g.initJwk({ ...jwk, [key]: value }, 'P-256'); return [r, r === SECRET ? g.export() : g.equals(r === PRIVATE ? (name === 'ec' ? ec : rsa) : handleOf(PUBLIC, name === 'ec' ? ec : rsa, undefined, undefined, undefined))]; });
      }
    }
  }
  attempt('jwk of nothing', () => new b.KeyObjectHandle().initJwk({}));
  attempt('jwk of a getter', () => new b.KeyObjectHandle().initJwk({ get kty() { throw new Error('mine'); } }));
  for (const [kty, name] of [['oct', 'k'], ['RSA', 'n'], ['RSA', 'd'], ['RSA', 'dq'], ['EC', 'x'], ['EC', 'd']]) {
    const jwk = kty === 'EC' ? { kty, x: 'AQ', y: 'AQ' } : { kty, n: 'AQ', e: 'AQ', ...(name === 'dq' && { d: 'AQ', p: 'AQ', q: 'AQ', dp: 'AQ', qi: 'AQ' }) };
    Object.defineProperty(jwk, name, { get() { throw new Error(`mine ${name}`); } });
    attempt(`jwk of a getter ${kty} ${name}`, () => new b.KeyObjectHandle().initJwk(jwk, 'P-256'));
  }
  for (const crv of ['P-256', 'P-384', 'P-521', 'secp256k1', 'prime256v1', 'secp384r1', 'nope', '', 'Ed25519', 'id-ecPublicKey', 'RSA-SHA256', 'P-256\0x']) attempt(`ec jwk on ${JSON.stringify(crv)}`, () => { const g = new b.KeyObjectHandle(); return [g.initJwk(ecJwk, crv), g.keyDetail({})]; });
  out('order', Object.keys(rsaJwk), Object.keys(ecJwk), Object.keys(ed.exportJwk({}, false)));

  // Raw keys.
  for (const [name, point] of [['prime256v1', Buffer.concat([Buffer.from([4]), Buffer.from(ecJwk.x, 'base64url'), Buffer.from(ecJwk.y, 'base64url')])], ['P-256', Buffer.alloc(65)], ['secp256r1', Buffer.alloc(0)], ['nope', Buffer.alloc(65)], ['secp384r1', Buffer.alloc(97, 4)], ['prime256v1', Buffer.concat([Buffer.from([2 + (Buffer.from(ecJwk.y, 'base64url').at(-1) & 1)]), Buffer.from(ecJwk.x, 'base64url')])], ['prime256v1', Buffer.from([0])]]) {
    attempt(`ec raw ${name} ${point.length}`, () => { const g = new b.KeyObjectHandle(); const r = g.initECRaw(name, point); return [r, r && g.keyDetail({}), r && g.checkEcKeyData(), r && brief(g.export(DER, SPKI))]; });
  }
  for (const name of ['Ed25519', 'Ed448', 'X25519', 'X448']) {
    for (const size of [0, 31, 32, 33, 56, 57, 58]) {
      for (const type of [PRIVATE, PUBLIC]) attempt(`${name} raw ${size} ${type}`, () => { const g = new b.KeyObjectHandle(); const r = g.initEDRaw(name, Buffer.alloc(size, 7), type); return [r, r && g.getAsymmetricKeyType(), r && g.exportJwk({}, false), r && brief(type === PRIVATE ? g.export(DER, PKCS8, null, null) : g.export(DER, SPKI))]; });
    }
  }
  for (const name of ['ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87', 'ML-KEM-512', 'ML-KEM-768', 'ML-KEM-1024']) {
    for (const size of [0, 31, 32, 63, 64, 65]) attempt(`${name} seed ${size}`, () => { const g = new b.KeyObjectHandle(); const r = g.initPqcRaw(name, Buffer.alloc(size, 7), PRIVATE); return [r, r && g.getAsymmetricKeyType(), r && brief(g.rawPublicKey()), r && brief(g.rawSeed()), r && brief(g.export(DER, PKCS8, null, null))]; });
    const own = new b.KeyObjectHandle();
    own.initPqcRaw(name, Buffer.alloc(/KEM/.test(name) ? 64 : 32, 9), PRIVATE);
    const raw = own.rawPublicKey();
    for (const bytes of [raw, raw.subarray(1), Buffer.alloc(raw.length, 0xff)]) attempt(`${name} public ${bytes.length}`, () => { const g = new b.KeyObjectHandle(); const r = g.initPqcRaw(name, bytes, PUBLIC); return [r, r && g.rawPublicKey().equals(bytes), r && brief(g.export(PEM, SPKI))]; });
  }
  attempt('raw public of rsa', () => rsa.rawPublicKey());
  attempt('raw public of ec', () => ec.rawPublicKey());

  // Comparison across kinds.
  {
    const all = ['rsa_private_2048', 'rsa_private_4096', 'rsa_pss_private_2048', 'dsa_private', 'ec_p256_private', 'ec_p384_private', 'ed25519_private', 'x25519_private', 'ml_dsa_44_private', 'ml_kem_512_private', 'dh_private'].map((n) => [n, handleOf(PRIVATE, read(`${n}.pem`), PEM, undefined, undefined)]);
    for (const [n, h] of all) out('equals', n, all.map(([, o]) => { try { return h.equals(o); } catch (e) { return [e.name, e.code, e.message]; } }));
  }

  // The jobs of generation.
  const seen = (e) => e && told(e);
  const both = async (label, name, args, tell, sync = true) => {
    for (const mode of sync ? [b.kCryptoJobSync, b.kCryptoJobAsync] : [b.kCryptoJobAsync]) {
      let job;
      await emptyPool();
      try {
        job = new b[name](mode, ...args);
      } catch (e) {
        out(label, mode, 'new throws', ...told(e));
        continue;
      }
      const [error, result] = mode === b.kCryptoJobSync ? job.run() : await new Promise((done) => { job.ondone = function(...a) { out(label, 'ondone', a.length, this === job); done(a); }; out(label, 'run', job.run()); });
      out(label, mode, seen(error), result === undefined ? result : tell(result));
    }
  };
  const details = (k) => /^(rsa|dsa|ec|dh)/.test(k.getAsymmetricKeyType()) ? k.keyDetail({}) : {};
  const kinds = (pair) => pair.map((k) => k instanceof b.KeyObjectHandle ? [k.getAsymmetricKeyType(), Object.entries(details(k)).map(([n, v]) => [n, n === 'publicExponent' ? Buffer.from(v) : v])]
    : Buffer.isBuffer(k) ? ['Buffer', k.length > 30] : typeof k === 'string' ? [k.split('\n')[0], k.trim().split('\n').at(-1)] : [k.constructor.name, Object.keys(k)]);
  const pairKinds = (pair) => pair.map((k) => k instanceof b.KeyObjectHandle ? k.getAsymmetricKeyType() : typeof k);
  const asHandles = [undefined, undefined, undefined, undefined, undefined, undefined];
  const encodings = [
    [PEM, SPKI, PEM, PKCS8, undefined, undefined], [DER, SPKI, DER, PKCS8, null, null], [PEM, SPKI, PEM, PKCS8, 'aes-256-cbc', Buffer.from('p')], [JWK, undefined, JWK, undefined, undefined, undefined], [undefined, undefined, PEM, PKCS8, undefined, undefined],
    [PEM, PKCS1, PEM, SEC1, undefined, undefined],
  ];
  for (const e of [asHandles, ...encodings]) {
    await both(`rsa ${e}`, 'RsaKeyPairGenJob', [b.kKeyVariantRSA_SSA_PKCS1_v1_5, 512, 3, ...e], kinds);
    if (e[1] !== PKCS1) {
      await both(`ec ${e}`, 'EcKeyPairGenJob', ['P-256', 1, ...e], kinds);
      await both(`ed ${e}`, 'NidKeyPairGenJob', [b.EVP_PKEY_ED25519, ...e], kinds);
      await both(`ml-dsa ${e}`, 'NidKeyPairGenJob', [b.EVP_PKEY_ML_DSA_44, ...e], kinds);
      await both(`dh ${e}`, 'DhKeyPairGenJob', ['modp5', ...e], (p) => p.map((k) => typeof k));
    }
  }
  for (const [bits, exponent] of [[0, 3], [511, 3], [512, 0], [512, 1], [512, 2], [512, 4], [512, 65537], [1024, 0x10001], [1031, 17], [0xffffffff, 3]]) await both(`rsa ${bits} ${exponent}`, 'RsaKeyPairGenJob', [0, bits, exponent, ...asHandles], kinds);
  for (const [md, mgf, salt] of [[undefined, undefined, undefined], ['sha256', undefined, undefined], ['sha256', 'sha1', 10], [undefined, 'sha512', undefined], [undefined, undefined, 0], ['SHA512', 'SHA256', 32], ['nope', undefined, undefined], ['sha256', 'nope', undefined], ['sha256', 'sha256', -1], ['shake128', undefined, undefined], ['sha512', undefined, 1000], ['', undefined, undefined], ['sha256\0x', undefined, undefined]]) {
    await both(`pss ${JSON.stringify([md, mgf, salt])}`, 'RsaKeyPairGenJob', [b.kKeyVariantRSA_PSS, 1024, 0x10001, md, mgf, salt, ...asHandles], kinds);
  }
  for (const [bits, q] of [[512, 160], [1024, -1], [1024, 160], [1024, 256], [0, -1], [512, 0], [512, 100], [2048, 224]]) await both(`dsa ${bits} ${q}`, 'DsaKeyPairGenJob', [bits, q, ...asHandles], kinds, false);
  for (const curve of [...crypto.getCurves(), 'P-256', 'P-384', 'P-521', 'P-224', 'Ed25519', 'ED25519', 'X448', 'nope', '', 'sha256']) {
    for (const encoding of [0, 1]) {
      await both(`ec ${curve} ${encoding}`, 'EcKeyPairGenJob', [curve, encoding, DER, SPKI, undefined, undefined, undefined, undefined], ([spkiOf, h]) => [spkiOf.length, pairKinds([h]), /^ec$/.test(h.getAsymmetricKeyType()) && [h.keyDetail({}), h.checkEcKeyData()]], false);
    }
  }
  await both('ec encoding 2', 'EcKeyPairGenJob', ['P-256', 2, ...asHandles], kinds);
  for (const nid of [...constants.filter((k) => /^EVP_PKEY_(ED|X|ML)/.test(k)).map((k) => b[k]), b.EVP_PKEY_SLH_DSA_SHA2_128F, 0, -1, 5, 6, 408, 672, 99999]) await both(`nid ${nid}`, 'NidKeyPairGenJob', [nid, ...asHandles], pairKinds, false);
  for (const group of ['modp1', 'modp2', 'modp5', 'MODP14', 'modp15', 'modp16', 'modp17', 'modp18', 'modp3', '', 'modp1\0']) await both(`dh ${JSON.stringify(group)}`, 'DhKeyPairGenJob', [group, ...asHandles], pairKinds, false);
  const prime = crypto.getDiffieHellman('modp5').getPrime();
  for (const [p, g] of [[prime, 2], [prime, 5], [prime, 0], [prime, -1], [Buffer.alloc(0), 2], [Buffer.from([23]), 5], [new Uint8Array(prime).buffer, 2], [-1, 2], [0, 2], [64, 2], [512, 2], [512, 5], [512, 1], [512, 0], [512, -3], [20000, 2]]) await both(`dh ${typeof p === 'number' ? p : p.byteLength + ' bytes'} ${g}`, 'DhKeyPairGenJob', [p, g, ...asHandles], pairKinds, false);
  for (const bits of [0, 1, 7, 8, 9, 128, 256, 65536]) await both(`secret ${bits}`, 'SecretKeyGenJob', [bits], (h) => [h.constructor === b.KeyObjectHandle, h.getSymmetricKeySize(), bits < 128 || new Set(h.export()).size > 5]);
  // A key that cannot be written so is the job's error.
  await both('dh as jwk', 'DhKeyPairGenJob', ['modp5', JWK, undefined, JWK, undefined, undefined, undefined], kinds);
  await both('ec as jwk of a curve without', 'EcKeyPairGenJob', ['secp224r1', 1, JWK, undefined, undefined, undefined, undefined, undefined], kinds);
  await both('ed as pkcs1', 'NidKeyPairGenJob', [b.EVP_PKEY_ED25519, undefined, undefined, PEM, PKCS1, undefined, undefined], kinds);
  await both('an unknown cipher', 'NidKeyPairGenJob', [b.EVP_PKEY_ED25519, undefined, undefined, PEM, PKCS8, 'nope', Buffer.from('p')], kinds);
  {
    // What a pair has in common.
    const job = new b.NidKeyPairGenJob(b.kCryptoJobSync, b.EVP_PKEY_ED25519, DER, SPKI, DER, PKCS8, undefined, undefined);
    const [[, [one, two]], [, [three]]] = [job.run(), job.run()];
    const secret = handleOf(PRIVATE, two, DER, PKCS8, undefined);
    out('pair', handleOf(PUBLIC, secret, undefined, undefined, undefined).equals(handleOf(PUBLIC, one, DER, SPKI, undefined)), one.equals(three));
  }

  // The export jobs.
  const material = { rsa, ec, ed, dsa: handleOf(PRIVATE, read('dsa_private.pem'), PEM, undefined, undefined), dh: handleOf(PRIVATE, read('dh_private.pem'), PEM, undefined, undefined), x: handleOf(PRIVATE, read('x448_private.pem'), PEM, undefined, undefined), pss: handleOf(PRIVATE, read('rsa_pss_private_2048.pem'), PEM, undefined, undefined), kem: handleOf(PRIVATE, read('ml_kem_512_private.pem'), PEM, undefined, undefined) };
  {
    // A point that is written compressed goes out whole.
    const point = Buffer.from(ecJwk.x, 'base64url');
    const h = new b.KeyObjectHandle();
    h.initECRaw('prime256v1', Buffer.concat([Buffer.from([2 + (Buffer.from(ecJwk.y, 'base64url').at(-1) & 1)]), point]));
    material.point = h;
    const template = Buffer.from('3039301306072a8648ce3d020106082a8648ce3d030107032200', 'hex');
    material.compressed = handleOf(PUBLIC, Buffer.concat([template, Buffer.from([2 + (Buffer.from(ecJwk.y, 'base64url').at(-1) & 1)]), point]), DER, SPKI, undefined);
    out('compressed', brief(material.compressed.export(DER, SPKI)), brief(material.point.export(DER, SPKI)));
  }
  for (const [n, h] of Object.entries(material)) {
    for (const [kind, key] of [['private', h], ['public', handleOf(PUBLIC, h, undefined, undefined, undefined)]]) {
      if (kind === 'private' && /point|compressed/.test(n)) continue;
      for (const [name, formats, rest] of [['RSAKeyExportJob', [0, 1, 2, 3], [0]], ['DHKeyExportJob', [1, 2], []], ['ECKeyExportJob', [0, 1, 2], []]]) {
        for (const format of formats) await both(`${name} ${n} ${kind} ${format}`, name, [format, key, ...rest], brief);
      }
    }
  }

  // Async resources.
  {
    const log = [];
    const hook = async_hooks.createHook({ init(id, type, trigger) { if (/KEY/.test(type)) log.push(type, trigger === async_hooks.executionAsyncId()); } }).enable();
    const job = new b.SecretKeyGenJob(b.kCryptoJobAsync, 128);
    const other = new b.NidKeyPairGenJob(b.kCryptoJobSync, b.EVP_PKEY_X25519, ...asHandles);
    const third = new b.ECKeyExportJob(b.kCryptoJobSync, 1, ec);
    try { new b.EcKeyPairGenJob(b.kCryptoJobSync, 'nope', 1, ...asHandles); } catch (e) { log.push(e.code); }
    hook.disable();
    out('hooks', log, [job, other, third].map((j) => [j.getAsyncId() > 0, j.getProviderType()]));
  }

  // Key objects, through the public functions.
  for (const [type, options] of [['rsa', { modulusLength: 1024 }], ['rsa-pss', { modulusLength: 1024, hashAlgorithm: 'sha256', saltLength: 8 }], ['dsa', { modulusLength: 1024, divisorLength: 160 }], ['ec', { namedCurve: 'secp256k1' }], ['ec', { namedCurve: 'P-384', paramEncoding: 'explicit' }], ['ed25519'], ['ed448'], ['x25519'], ['x448'], ['dh', { primeLength: 512 }], ['dh', { group: 'modp14' }], ['ml-dsa-44'], ['ml-kem-768'], ['slh-dsa-sha2-128f']]) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync(type, options);
    out(type, publicKey, publicKey.asymmetricKeyType, publicKey.asymmetricKeyDetails, privateKey.asymmetricKeyDetails, publicKey.equals(crypto.createPublicKey(privateKey)), privateKey.equals(privateKey), publicKey.equals(privateKey));
    const data = Buffer.from('signed');
    if (/^(x|dh|ml-kem)/.test(type)) continue;
    const signature = crypto.sign(/^(ed|ml|slh)/.test(type) ? null : 'sha256', data, privateKey);
    out('  signs', signature.length > 0, crypto.verify(/^(ed|ml|slh)/.test(type) ? null : 'sha256', data, publicKey, signature));
  }
  {
    const secret = crypto.generateKeySync('aes', { length: 256 });
    const iv = Buffer.alloc(16);
    const cipher = crypto.createCipheriv('aes-256-cbc', secret, iv);
    const text = Buffer.concat([cipher.update('hello'), cipher.final()]);
    const decipher = crypto.createDecipheriv('aes-256-cbc', crypto.createSecretKey(secret.export()), iv);
    out('secret', secret, Buffer.concat([decipher.update(text), decipher.final()]).toString(), crypto.createHmac('sha1', crypto.createSecretKey(Buffer.from('k'))).update('x').digest('hex'));
    const { publicKey, privateKey } = { publicKey: crypto.createPublicKey(read('rsa_public_2048.pem')), privateKey: crypto.createPrivateKey(read('rsa_private_2048.pem')) };
    out('rsa', crypto.privateDecrypt(privateKey, crypto.publicEncrypt(publicKey, Buffer.from('for you'))).toString(), sha(crypto.sign('sha256', Buffer.from('a'), privateKey)));
    out('certificate', new crypto.X509Certificate(read('agent1-cert.pem')).publicKey.export({ format: 'jwk' }), new crypto.X509Certificate(read('agent1-cert.pem')).checkPrivateKey(crypto.createPrivateKey(read('agent1-key.pem'))), new crypto.X509Certificate(read('agent1-cert.pem')).checkPrivateKey(privateKey));
    const pair = [crypto.generateKeyPairSync('x25519'), crypto.generateKeyPairSync('x25519')];
    out('agreed', crypto.diffieHellman({ privateKey: pair[0].privateKey, publicKey: pair[1].publicKey }).equals(crypto.diffieHellman({ privateKey: pair[1].privateKey, publicKey: pair[0].publicKey })));
    const kem = crypto.generateKeyPairSync('ml-kem-512');
    const { sharedKey, ciphertext } = crypto.encapsulate(kem.publicKey);
    out('encapsulated', crypto.decapsulate(kem.privateKey, ciphertext).equals(sharedKey));
  }

  // Keys in messages: cloned here, and to a thread and back.
  const sent = [crypto.createSecretKey(Buffer.from('secret')), crypto.createSecretKey(Buffer.alloc(0)), crypto.createPublicKey(read('rsa_public_2048.pem')), crypto.createPrivateKey(read('rsa_private_2048.pem')), crypto.createPrivateKey(read('ec_p256_private.pem')), crypto.createPublicKey(read('ml_dsa_44_private.pem')), crypto.createPrivateKey(read('ml_kem_512_private.pem')), crypto.createPrivateKey({ key: read('rsa_private_encrypted.pem'), passphrase: 'password' })];
  {
    const cloned = structuredClone({ keys: sent, twice: [sent[0], sent[0]] });
    out('cloned', cloned.keys, cloned.keys.map((k, i) => k.equals(sent[i])), cloned.twice[0] === cloned.twice[1], cloned.keys[0][kHandle] !== sent[0][kHandle]);
    attempt('transferred', () => structuredClone(sent[0], { transfer: [sent[0]] }));
    attempt('a handle', () => structuredClone(sent[0][kHandle]));
    const worker = new Worker(__filename);
    worker.postMessage(sent);
    const { keys, told: there } = await new Promise((done) => worker.once('message', done));
    for (const line of there) out('there', line);
    out('back', keys.map((k, i) => [k instanceof crypto.KeyObject, k.equals(sent[i])]));
    worker.postMessage(null);
    out('exit', await new Promise((done) => worker.once('exit', done)));
    const { port1, port2 } = new MessageChannel();
    port1.postMessage(sent[3]);
    port1.close();
    const { message } = await new Promise((done) => port2.once('message', (message) => done({ message })));
    out('after its port closed', message, message.equals(sent[3]));
  }
  // Web Crypto's, over the same handles.
  for (const [algorithm, usages] of [[{ name: 'RSASSA-PKCS1-v1_5', modulusLength: 1024, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, ['sign', 'verify']], [{ name: 'ECDSA', namedCurve: 'P-256' }, ['sign', 'verify']], [{ name: 'Ed25519' }, ['sign', 'verify']], [{ name: 'X25519' }, ['deriveBits']], [{ name: 'AES-GCM', length: 256 }, ['encrypt', 'decrypt']], [{ name: 'HMAC', hash: 'SHA-256' }, ['sign', 'verify']]]) {
    const made = await crypto.subtle.generateKey(algorithm, true, usages);
    for (const key of made.publicKey ? [made.publicKey, made.privateKey] : [made]) {
      for (const format of ['jwk', 'raw', 'spki', 'pkcs8']) {
        let given;
        try {
          given = await crypto.subtle.exportKey(format, key);
        } catch (e) {
          out(algorithm.name, key.type, format, e.name, e.message);
          continue;
        }
        const back = await crypto.subtle.importKey(format, given, algorithm, true, key.usages);
        out(algorithm.name, key.type, format, format === 'jwk' ? Object.keys(given) : given.byteLength > 0, crypto.KeyObject.from(back).equals(crypto.KeyObject.from(key)));
      }
      out('cloned', crypto.KeyObject.from(structuredClone(key)).equals(crypto.KeyObject.from(key)));
    }
  }
})().catch((e) => { out('failed', e.stack); process.exit(1); });
