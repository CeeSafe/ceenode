'use strict';
// The crypto binding's ciphers, as Node 24 gives them: the lists, what each is, CipherBase with every one of them, by
// pieces of many sizes, tags, additional data, padding and wrapping; encryption with a pair's key; and the jobs under
// subtle.encrypt() and decrypt(); printed so that two builds can be diffed. What is random is told by what it must be.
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
const show = (x) => ArrayBuffer.isView(x) || x instanceof ArrayBuffer ? `${x.constructor.name} ${x.byteLength} ${x.byteLength > 80 ? crypto.createHash('md5').update(Buffer.from(x)).digest('hex') : Buffer.from(x).toString('hex')}` : x;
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
const bytes = (n, seed = 1) => { const r = Buffer.alloc(n); for (let i = 0; i < n; i++) r[i] = (i * 7 + seed * 31 + (i >> 8)) & 255; return r; };
const secret = (n) => { const h = new b.KeyObjectHandle(); h.init(b.kKeyTypeSecret, bytes(n, 3)); return h; };
process.on('warning', (w) => out('warning', w.name, w.code, w.message));

(async () => {
  // What there is.
  for (const k of Object.keys(b).filter((k) => /^(kWebCryptoCipher|kKeyVariant|get.*Cipher|CipherBase$|.*CipherJob$)|crypt$/.test(k)).sort()) {
    out(k, desc(b, k), typeof b[k] === 'function' ? [b[k].name, b[k].length, /^[A-Z]/.test(k) && Reflect.ownKeys(b[k].prototype).map((p) => [p, desc(b[k].prototype, p), b[k].prototype[p].name, b[k].prototype[p].length])] : b[k]);
  }
  out('getCiphers', b.getCiphers());
  out('getSSLCiphers', b.getSSLCiphers());
  out('crypto.getCiphers', crypto.getCiphers().length);
  for (let nid = -2; nid < 1400; nid++) { const i = b.getCipherInfo({}, nid); if (i) out('nid', nid, i); }
  const all = [...b.getCiphers(), 'AES-128-CBC', 'aes128', 'AES256', 'nope', '', 'aes-128-cbc\0x', 'aes-128-siv', 'aes-128-gcm-siv', 'aes-128-cbc-cts', 'null', 'NULL', 'bf', 'rc4', 'des-cbc', 'é'];
  for (const name of all) {
    out('info', name, b.getCipherInfo({ had: 1 }, name));
    for (const key of [undefined, 0, -1, 1, 8, 16, 24, 32, 48, 64, 65, 2 ** 31 - 1, 1.5, '16']) {
      attempt(`info ${name} key ${key}`, () => b.getCipherInfo({}, name, key)?.keyLength);
    }
    for (const iv of [0, -1, 1, 6, 7, 8, 12, 13, 14, 15, 16, 17, 128, 1024, 2 ** 31 - 1]) attempt(`info ${name} iv ${iv}`, () => b.getCipherInfo({}, name, undefined, iv)?.ivLength);
  }
  attempt('info setter', () => b.getCipherInfo({ set name(v) { throw new Error('mine'); } }, 'aes-128-cbc'));
  out(b.getCipherInfo(Object.freeze({}), 'aes-128-cbc'));

  // Every cipher, by pieces.
  const text = bytes(100, 5);
  for (const name of b.getCiphers()) {
    const { keyLength, ivLength = 0, mode, blockSize } = b.getCipherInfo({}, name);
    const key = bytes(keyLength, 3);
    const iv = bytes(ivLength, 4);
    // This one makes an IV of its own each time.
    const random = /des3-wrap|3deswrap/i.test(name);
    const seals = ['gcm', 'ccm', 'ocb'].includes(mode) || name === 'chacha20-poly1305';
    for (const total of [0, 1, 8, 15, 16, 17, 24, 32, 40, 100]) {
      for (const step of [1, 7, 16, 100]) {
        for (const pad of [true, false]) {
          const label = `${name} ${total} by ${step}${pad ? '' : ' unpadded'}`;
          const run = (encrypt, data, tag) => {
            const c = new b.CipherBase(encrypt, name, key, iv, seals ? 16 : -1);
            const parts = [];
            if (!pad) parts.push(c.setAutoPadding(false));
            if (tag) parts.push(c.setAuthTag(tag));
            if (mode === 'ccm') { if (total % 3 === 1) parts.push(c.setAAD(bytes(20, 6), total)); } else if (seals && total % 3 === 1) parts.push(c.setAAD(bytes(20, 6), -1));
            const by = mode === 'ccm' || mode === 'wrap' || mode === 'xts' ? 100 : step;
            const got = [];
            for (let i = 0; i < data.length; i += by) got.push(c.update(data.subarray(i, i + by)));
            const last = c.final();
            return { got: Buffer.concat([...got, last]), sizes: [...got.map((x) => x.length), last.length], tag: c.getAuthTag(), parts };
          };
          let sealed;
          attempt(label, () => { sealed = run(true, text.subarray(0, total)); return [random ? sealed.got.length : sealed.got, sealed.tag, sealed.sizes.join(), sealed.parts.join()]; });
          if (!sealed) continue;
          attempt(`${label} back`, () => { const r = run(false, sealed.got, sealed.tag); return [r.got.equals(text.subarray(0, total)), r.sizes.join(), r.tag, r.parts.join()]; });
          if (sealed.got.length) attempt(`${label} back, changed`, () => { const wrong = Buffer.from(sealed.got); wrong[0] ^= 1; const r = run(false, wrong, sealed.tag); return [random ? r.got.length : r.got, r.sizes.join()]; });
          if (sealed.tag) attempt(`${label} back, tag changed`, () => { const wrong = Buffer.from(sealed.tag); wrong[15] ^= 1; const r = run(false, sealed.got, wrong); return [random ? r.got.length : r.got, r.sizes.join()]; });
          if (sealed.tag) attempt(`${label} back, no tag`, () => { const r = run(false, sealed.got); return [random ? r.got.length : r.got, r.sizes.join()]; });
        }
      }
    }
    // Data of no bytes.
    for (const none of ['', Buffer.alloc(0), new Uint8Array(0), new Uint8Array(new ArrayBuffer(4), 4)]) {
      for (const way of [true, false]) {
        for (const extra of [undefined, none, 'x']) {
          attempt(`${name} nothing ${none.constructor.name} ${way} ${extra?.length}`, () => {
            const c = new b.CipherBase(way, name, key, iv, seals ? 16 : -1);
            const r = [];
            for (const f of [() => extra === undefined || c.setAAD(extra === 'x' ? text : Buffer.from(none), 0), () => c.update(none), () => c.update(none), () => c.update('abc'), () => c.update(none), () => c.final(), () => c.getAuthTag()]) { empty(); try { const u = f(); r.push(random && Buffer.isBuffer(u) ? u.length : show(u)); } catch (e) { r.push(e.message); } }
            return r;
          });
        }
      }
    }
    // Lengths of the key, the IV and the tag, and what is long.
    for (const [k, v] of [[keyLength - 1, ivLength], [keyLength + 1, ivLength], [0, ivLength], [keyLength, 0], [keyLength, null], [keyLength, 1], [keyLength, 7], [keyLength, 8], [keyLength, 11], [keyLength, 12], [keyLength, 13], [keyLength, 15], [keyLength, 16], [keyLength, 17], [keyLength, 200]]) {
      for (const way of [true, false]) attempt(`${name} ${way} key ${k} iv ${v}`, () => { const c = new b.CipherBase(way, name, bytes(Math.max(k, 0), 3), v === null ? null : bytes(v, 4), seals ? 16 : -1); const u = c.update(text.subarray(0, 32)); return [random ? u.length : u, c.getAuthTag()]; });
    }
    for (const t of [-1, 0, 1, 3, 4, 5, 6, 8, 11, 12, 13, 14, 15, 16, 17, 32, 2 ** 31 - 1, 2 ** 31, 2 ** 32 - 2]) {
      attempt(`${name} tag of ${t}`, () => { const c = new b.CipherBase(true, name, key, iv, t); const u = c.update(text.subarray(0, 16)); return [random ? u.length : u, c.getAuthTag(), c.final(), c.getAuthTag(), c.getAuthTag()]; });
      attempt(`${name} tag of ${t} to decrypt`, () => { const c = new b.CipherBase(false, name, key, iv, t); return [0, 3, 4, 8, 12, 15, 17, 100, 16, 16].map((n) => { try { return c.setAuthTag(bytes(n)); } catch (e) { return e.message; } }).concat([c.getAuthTag()]); });
    }
    attempt(`${name} long`, () => { const c = new b.CipherBase(true, name, key, iv, seals ? 16 : -1); return [1000, 1024, 1008, 1025, 4096, 70000].map((n) => { try { const u = c.update(bytes(n)); return random ? u.length : show(u); } catch (e) { return e.message; } }).concat([c.final(), c.getAuthTag()]); });
    attempt(`${name} after its end`, () => {
      const c = new b.CipherBase(true, name, key, iv, seals ? 16 : -1);
      const r = [];
      for (const f of [() => c.update(text.subarray(0, 16)), () => c.final(), () => c.final(), () => c.update(text), () => c.setAutoPadding(), () => c.setAAD(text, 1), () => c.setAuthTag(bytes(16)), () => c.getAuthTag()?.length]) { empty(); try { const u = f(); r.push(random && Buffer.isBuffer(u) ? u.length : show(u)); } catch (e) { r.push(...told(e)); } }
      return r;
    });
    attempt(`${name} settings`, () => {
      const c = new b.CipherBase(false, name, key, iv, seals ? 16 : -1);
      const r = [];
      for (const f of [() => c.setAutoPadding(), () => c.setAutoPadding(1), () => c.setAutoPadding(undefined), () => c.setAutoPadding(true), () => c.setAAD(text, -1), () => c.setAAD(text, 5), () => c.setAAD(Buffer.alloc(0), 0), () => c.getAuthTag(), () => c.setAuthTag(bytes(16)), () => c.setAuthTag(bytes(16)), () => c.setAAD(text, 5), () => c.final()]) { empty(); try { r.push(show(f())); } catch (e) { r.push(...told(e)); } }
      return r;
    });
  }

  // How arguments are given.
  const key16 = bytes(16, 3), iv16 = bytes(16, 4);
  for (const k of [key16, new Uint8Array(key16), new Uint8Array(key16).buffer, new DataView(new Uint8Array(key16).buffer), new Uint16Array(new Uint8Array(key16).buffer), secret(16), crypto.createSecretKey(key16)[kHandle]]) attempt(`key as ${k.constructor.name}`, () => new b.CipherBase(true, 'aes-128-cbc', k, iv16, -1).update('abcdefghijklmnopq', 'utf8'));
  for (const v of [new Uint8Array(iv16), new Uint8Array(iv16).buffer, new DataView(new Uint8Array(iv16).buffer), new Uint32Array(new Uint8Array(iv16).buffer)]) attempt(`iv as ${v.constructor.name}`, () => new b.CipherBase(true, 'aes-128-cbc', key16, v, -1).update('abcdefghijklmnopq', 'utf8'));
  for (const name of ['nope', '', 'aes-128-cbc\0x', 'AES-128-CBC', 'Aes128', 'aes-128-siv', 'é']) attempt(`cipher ${JSON.stringify(name)}`, () => new b.CipherBase(true, name, key16, iv16, -1).update('abcdefghijklmnopq', 'utf8'));
  for (const enc of [undefined, null, 'utf8', 'latin1', 'hex', 'base64', 'base64url', 'ucs2', 'ascii', 'nope', 7]) attempt(`text in ${enc}`, () => new b.CipherBase(true, 'aes-128-ctr', key16, iv16, -1).update(enc === 'hex' ? 'abcdef0123' : 'abcdef0123é€\ud800', enc));
  attempt('text, long', () => new b.CipherBase(true, 'aes-128-ctr', key16, iv16, -1).update('é€'.repeat(5000), 'utf8'));
  for (const d of [new Uint16Array([1, 2, 3]), new DataView(new ArrayBuffer(5), 1, 3), new Float64Array(2), Buffer.alloc(0)]) attempt(`data as ${d.constructor.name}`, () => new b.CipherBase(true, 'aes-128-ctr', key16, iv16, -1).update(d));
  attempt('its prototype', () => { const r = new b.CipherBase(true, 'aes-128-ctr', key16, iv16, -1).update('abc'); return [Buffer.isBuffer(r), r.byteOffset, r.buffer.byteLength]; });

  // CCM.
  for (const n of [7, 8, 11, 12, 13, 6, 14]) {
    for (const most of [65535, 65536, 16777215, 16777216]) {
      attempt(`ccm iv ${n} message ${most}`, () => { const c = new b.CipherBase(true, 'aes-128-ccm', key16, bytes(n), 16); return [c.setAAD(bytes(4), most)]; });
      if (n > 11) attempt(`ccm iv ${n} update ${most}`, () => { const c = new b.CipherBase(true, 'aes-128-ccm', key16, bytes(n), 16); return [c.update(Buffer.alloc(most)).length, c.final(), c.getAuthTag()]; });
    }
  }
  attempt('ccm two updates', () => { const c = new b.CipherBase(true, 'aes-128-ccm', key16, bytes(12), 16); return [c.update('ab'), c.update('cd')]; });
  attempt('ccm message of another length', () => { const c = new b.CipherBase(true, 'aes-128-ccm', key16, bytes(12), 16); return [c.setAAD(bytes(4), 10), c.update('ab')]; });
  attempt('ccm false, final twice', () => { const c = new b.CipherBase(false, 'aes-128-ccm', key16, bytes(12), 16); c.setAuthTag(bytes(16)); const u = c.update('ab'); try { c.final(); } catch (e) { out(...told(e)); } return [u, c.final()]; });
  attempt('ccm nothing', () => { const c = new b.CipherBase(true, 'aes-128-ccm', key16, bytes(12), 16); return [c.final(), c.getAuthTag()]; });

  // Through crypto, whose classes these are under, with the warning of short tags, which comes once.
  for (const o of [undefined, { authTagLength: 4 }, { authTagLength: 5 }, { authTagLength: 16 }, { authTagLength: -1 }]) {
    attempt(`createDecipheriv ${util.inspect(o)}`, () => { const d = crypto.createDecipheriv('aes-128-gcm', key16, bytes(12), o); d.setAuthTag(bytes(4)); d.setAAD(text); return d.update('00', 'hex', 'hex'); });
  }
  attempt('again', () => { crypto.createDecipheriv('aes-128-gcm', key16, bytes(12)).setAuthTag(bytes(8)); });
  attempt('plaintextLength', () => crypto.createCipheriv('aes-128-ccm', key16, bytes(12), { authTagLength: 8 }).setAAD(text));
  attempt('no authTagLength', () => crypto.createCipheriv('aes-128-ocb', key16, bytes(12)));
  attempt('stream', () => { const c = crypto.createCipheriv('AES-256-CBC', bytes(32), iv16); return c.update('é', 'utf8', 'base64') + c.final('base64'); });
  await new Promise((r) => setTimeout(r, 20));

  // With a pair's key.
  const PEM = b.kKeyFormatPEM, DER = b.kKeyFormatDER, JWK = b.kKeyFormatJWK;
  const pemOf = { public: read('rsa_public_2048.pem'), private: read('rsa_private_2048.pem') };
  const handles = { rsa: [crypto.createPublicKey(pemOf.public)[kHandle], crypto.createPrivateKey(pemOf.private)[kHandle]] };
  for (const [name, f] of [['pss', 'rsa_pss_%_2048.pem'], ['ec', 'ec_p256_%.pem'], ['ed', 'ed25519_%.pem'], ['x', 'x25519_%.pem'], ['dsa', 'dsa_%.pem'], ['ml-kem', 'ml_kem_768_%.pem']]) {
    try { handles[name] = [crypto.createPublicKey(read(f.replace('%', 'public')))[kHandle], crypto.createPrivateKey(read(f.replace('%', 'private')))[kHandle]]; } catch (e) { out(name, e.code); }
  }
  const none = [undefined, undefined, undefined];
  const small = Buffer.from('a message');
  const PADDINGS = { PKCS1: 1, NONE: 3, OAEP: 4, X931: 5, PSS: 6, zero: 0, minus: -1, big: 99, SSLV23: 2, wide: 2 ** 32 + 4, half: 1.5 };
  for (const [name, [pub, priv]] of Object.entries(handles)) {
    for (const [pad, padding] of Object.entries(PADDINGS)) {
      for (const [md, hash] of [['no digest', undefined], ['sha1', 'sha1'], ['sha512', 'SHA512'], ['nope', 'nope'], ['shake128', 'shake128'], ['number', 7]]) {
        if (md !== 'no digest' && !['OAEP', 'PKCS1'].includes(pad)) continue;
        for (const [l, label] of [['', undefined], ['label', Buffer.from('label')], ['empty label', Buffer.alloc(0)]]) {
          if (l && pad !== 'OAEP') continue;
          for (const data of [small, Buffer.alloc(0), bytes(214), bytes(245), bytes(256).fill(1, 0, 1), bytes(257)]) {
            const where = `${name} ${pad} ${md} ${l} ${data.length}`;
            const rest = [padding, hash, label];
            empty();
            for (const [there, back, first, second] of [['publicEncrypt', 'privateDecrypt', pub, priv], ['privateEncrypt', 'publicDecrypt', priv, pub], ['privateEncrypt', 'publicDecrypt', priv, priv], ['publicEncrypt', 'privateDecrypt', priv, priv]]) {
              let sent;
              const random = there === 'publicEncrypt' && pad !== 'NONE';
              attempt(`${where} ${there}`, () => { sent = b[there](first, ...none, data, ...rest); return random ? [sent.length, Buffer.isBuffer(sent)] : sent; });
              if (sent) attempt(`${where} ${back}`, () => { const r = b[back](second, ...none, sent, ...rest); return [r, r.equals(data)]; });
            }
            // What is no message: PKCS1's answer is then made up of the key and it, always the same.
            attempt(`${where} of nothing`, () => b.privateDecrypt(priv, ...none, data, ...rest));
            attempt(`${where} of nothing, public`, () => b.publicDecrypt(pub, ...none, data, ...rest));
          }
        }
      }
    }
  }
  const sent = b.publicEncrypt(handles.rsa[0], ...none, small, 4, 'sha256', Buffer.from('one'));
  for (const [l, h] of [['one', 'sha256'], ['two', 'sha256'], ['', 'sha256'], ['one', 'sha1']]) attempt(`oaep ${l} ${h}`, () => b.privateDecrypt(handles.rsa[1], ...none, sent, 4, h, Buffer.from(l)));
  const locked = crypto.createPrivateKey(pemOf.private).export({ type: 'pkcs8', format: 'pem', cipher: 'aes-128-cbc', passphrase: 'p' });
  for (const [label, ...given] of [['public pem', pemOf.public, PEM, undefined, undefined], ['private pem', pemOf.private, PEM, undefined, undefined], ['locked', Buffer.from(locked), PEM, undefined, Buffer.from('p')], ['locked, wrong', Buffer.from(locked), PEM, undefined, Buffer.from('q')],
    ['locked, none', Buffer.from(locked), PEM, undefined, undefined], ['nothing', Buffer.alloc(0), PEM, undefined, undefined], ['no pem', small, PEM, undefined, undefined], ['certificate', read('agent1-cert.pem'), PEM, undefined, undefined],
    ['der', crypto.createPublicKey(pemOf.public).export({ type: 'spki', format: 'der' }), DER, b.kKeyEncodingSPKI, undefined], ['private der', crypto.createPrivateKey(pemOf.private).export({ type: 'pkcs8', format: 'der' }), DER, b.kKeyEncodingPKCS8, undefined]]) {
    for (const f of ['publicEncrypt', 'privateEncrypt', 'publicDecrypt', 'privateDecrypt']) attempt(`${f} ${label}`, () => { const r = b[f](...given, f.endsWith('Decrypt') ? bytes(256, 0).fill(0, 0, 1) : small, 1, undefined, undefined); return f === 'publicEncrypt' ? r.length : r; });
  }
  attempt('through crypto', () => crypto.privateDecrypt({ key: locked, passphrase: 'p', oaepHash: 'sha256', oaepLabel: 'x' }, crypto.publicEncrypt({ key: pemOf.private, oaepHash: 'sha256', oaepLabel: 'x' }, small)));

  // The jobs.
  const kinds = [];
  const hook = async_hooks.createHook({ init(id, type) { if (/REQUEST$/.test(type)) kinds.push(type); } }).enable();
  const both = async (label, Job, args, tell = show) => {
    let last;
    for (const mode of [b.kCryptoJobSync, b.kCryptoJobAsync]) {
      await emptyPool();
      kinds.length = 0;
      let job;
      try { job = new b[Job](mode, ...args); } catch (e) { out(label, mode, 'throws', ...told(e)); continue; }
      const [error, result] = mode === b.kCryptoJobSync ? job.run() : await new Promise((done) => { job.ondone = (...a) => done(a); job.run(); });
      out(label, mode, kinds.join(), error === undefined ? 'fine' : told(error), result === undefined ? result : tell(result));
      last = result;
    }
    return last;
  };
  const ENC = b.kWebCryptoCipherEncrypt, DEC = b.kWebCryptoCipherDecrypt;
  for (const variant of Object.keys(b).filter((k) => /^kKeyVariantAES/.test(k)).sort()) {
    const [, mode, bits] = /AES_(\w+)_(\d+)/.exec(variant);
    const of = b[variant];
    for (const size of [bits / 8, 16, 32, 5]) {
      // Too short a one is in the misuse test.
      if (mode === 'CTR' && size < bits / 8) continue;
      const key = secret(size);
      for (const n of [0, 1, 16, 24, 40, 64, 1000]) {
        const label = `${variant} key ${size} ${n}`;
        const data = bytes(n, 9);
        if (mode === 'KW') {
          const wrapped = await both(label, 'AESCipherJob', [ENC, key, data, of]);
          if (wrapped) await both(`${label} back`, 'AESCipherJob', [DEC, key, wrapped, of]);
          await both(`${label} of nothing`, 'AESCipherJob', [DEC, key, data, of]);
        } else if (mode === 'CBC') {
          const sealed = await both(label, 'AESCipherJob', [ENC, key, data, of, iv16]);
          if (sealed) await both(`${label} back`, 'AESCipherJob', [DEC, key, sealed, of, iv16]);
          await both(`${label} of nothing`, 'AESCipherJob', [DEC, key, data, of, iv16]);
        } else if (mode === 'CTR') {
          for (const bitsOf of [1, 2, 7, 8, 9, 64, 128]) await both(`${label} counter ${bitsOf}`, 'AESCipherJob', [ENC, key, data, of, iv16, bitsOf]);
        } else {
          for (const tag of [16, 12, 4, 0]) {
            for (const extra of [undefined, bytes(20, 6)]) {
              const sealed = await both(`${label} tag ${tag} ${!!extra}`, 'AESCipherJob', [ENC, key, data, of, bytes(12), tag, extra]);
              if (sealed && tag) {
                const text = Buffer.from(sealed).subarray(0, sealed.byteLength - tag), mark = Buffer.from(sealed).subarray(sealed.byteLength - tag);
                await both(`${label} tag ${tag} ${!!extra} back`, 'AESCipherJob', [DEC, key, text, of, bytes(12), mark, extra]);
                await both(`${label} tag ${tag} ${!!extra} wrong`, 'AESCipherJob', [DEC, key, text, of, bytes(12), bytes(tag), extra]);
              }
            }
          }
        }
      }
    }
    if (mode === 'KW') continue;
    const key = secret(bits / 8);
    for (const n of [0, 1, 11, 12, 13, 15, 16, 17, 100]) await both(`${variant} iv ${n}`, 'AESCipherJob', [ENC, key, text, of, bytes(n), mode === 'CTR' ? 64 : 16, undefined]);
    if (mode === 'GCM' || mode === 'OCB') {
      for (const tag of [1, 2, 3, 5, 15, 17, 32, 128, 129, 2 ** 32 - 1, -1, 1.5, 'x', undefined]) await both(`${variant} tag ${tag}`, 'AESCipherJob', [ENC, key, text, of, bytes(12), tag, undefined]);
      for (const tag of [bytes(1), bytes(17), bytes(200), 16, undefined]) await both(`${variant} tag to check ${tag?.length ?? tag}`, 'AESCipherJob', [DEC, key, text, of, bytes(12), tag, undefined]);
    }
  }
  // The counter's end, wherever it is.
  for (const bits of [1, 3, 8, 9, 16, 17, 31, 32, 33, 63, 64, 65, 127, 128, 0, 129]) {
    for (const before of [0, 1, 2, 3, 5]) {
      const iv = Buffer.alloc(16, 0xff);
      iv[15] = 0xff - before;
      for (const n of [16, 33, 80, 128, 129, 4112]) await both(`ctr ${bits} ${before} ${n}`, 'AESCipherJob', [before % 2, secret(16), bytes(n), b.kKeyVariantAES_CTR_128, iv, bits]);
    }
    await both(`ctr ${bits} in the middle`, 'AESCipherJob', [ENC, secret(16), bytes(200), b.kKeyVariantAES_CTR_128, bytes(16, 77), bits]);
  }
  for (const size of [32, 16, 0]) {
    for (const n of [0, 1, 100]) {
      for (const extra of [undefined, bytes(20, 6)]) {
        const label = `chacha ${size} ${n} ${!!extra}`;
        const sealed = await both(label, 'ChaCha20Poly1305CipherJob', [ENC, secret(size), bytes(n, 9), bytes(12), 16, extra]);
        if (!sealed) continue;
        const text = Buffer.from(sealed).subarray(0, n), mark = Buffer.from(sealed).subarray(n);
        await both(`${label} back`, 'ChaCha20Poly1305CipherJob', [DEC, secret(size), text, bytes(12), mark, extra]);
        await both(`${label} wrong`, 'ChaCha20Poly1305CipherJob', [DEC, secret(size), text, bytes(12), bytes(16), extra]);
      }
    }
  }
  await both('chacha by itself', 'ChaCha20Poly1305CipherJob', [ENC, secret(32), text, bytes(12)]);
  await both('chacha by itself, back', 'ChaCha20Poly1305CipherJob', [DEC, secret(32), text, bytes(12)]);
  for (const n of [0, 8, 11, 13, 16]) await both(`chacha iv ${n}`, 'ChaCha20Poly1305CipherJob', [ENC, secret(32), text, bytes(n), 16, undefined]);
  for (const t of [0, 12, 17, 128, -1, 'x', undefined, bytes(16)]) await both(`chacha tag ${t?.length ?? t}`, 'ChaCha20Poly1305CipherJob', [ENC, secret(32), text, bytes(12), t, undefined]);
  for (const t of [Buffer.alloc(0), bytes(12), bytes(17), 16, undefined]) await both(`chacha tag to check ${t?.length ?? t}`, 'ChaCha20Poly1305CipherJob', [DEC, secret(32), text, bytes(12), t, undefined]);
  for (const [name, [pub, priv]] of Object.entries(handles)) {
    for (const md of ['sha1', 'SHA-256', 'sha512', 'nope', 'shake128']) {
      for (const label of [undefined, Buffer.from('label'), Buffer.alloc(0)]) {
        for (const n of [0, 9, 190, 215, 300]) {
          const where = `${name} oaep ${md} ${label?.length} ${n}`;
          const sealed = await both(where, 'RSACipherJob', [ENC, pub, bytes(n), b.kKeyVariantRSA_OAEP, md, label], (r) => r.byteLength);
          if (sealed) await both(`${where} back`, 'RSACipherJob', [DEC, priv, sealed, b.kKeyVariantRSA_OAEP, md, label]);
        }
        await both(`${name} oaep ${md} of nothing`, 'RSACipherJob', [DEC, priv, bytes(256), b.kKeyVariantRSA_OAEP, md, label]);
      }
    }
    for (const v of ['kKeyVariantRSA_SSA_PKCS1_v1_5', 'kKeyVariantRSA_PSS']) await both(`${name} ${v}`, 'RSACipherJob', [ENC, pub, small, b[v], 'sha1', undefined]);
  }
  hook.disable();

  // By the way that people take.
  const { subtle } = crypto.webcrypto;
  for (const [algorithm, length] of [[{ name: 'AES-GCM', iv: bytes(12), tagLength: 96, additionalData: text }, 256], [{ name: 'AES-CBC', iv: iv16 }, 128], [{ name: 'AES-CTR', counter: iv16, length: 5 }, 192]]) {
    const key = await subtle.importKey('raw', bytes(length / 8), algorithm.name, true, ['encrypt', 'decrypt']);
    const sealed = await subtle.encrypt(algorithm, key, text);
    out(algorithm.name, show(sealed), show(await subtle.decrypt(algorithm, key, sealed)) === show(new Uint8Array(text).buffer));
    try { await subtle.decrypt(algorithm, key, bytes(47)); out('decrypted'); } catch (e) { out(e.name, e.message, e.cause && told(e.cause)); }
  }
})().catch((e) => { console.log(e); process.exit(1); });
