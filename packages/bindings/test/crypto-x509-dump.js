'use strict';
// What the crypto binding's certificates and signed public keys give, for Node and for CeeSafe's binding: the same lines.
// Needs --expose-internals, and Node's test/fixtures in FIXTURES.
const { internalBinding } = require('internal/test/binding');
const { kHandle } = require('internal/crypto/util');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const util = require('util');
const b = internalBinding('crypto');
const fixtures = process.env.FIXTURES || '/work/node-src-24.13.1/test/fixtures';
const { X509Certificate } = crypto;

const show = (v) => {
  if (Buffer.isBuffer(v)) return `Buffer ${v.length} ${crypto.createHash('sha1').update(v).digest('hex')}`;
  if (v instanceof Date) return `Date ${v.getTime()}`;
  if (v instanceof b.KeyObjectHandle) return `key ${v.getAsymmetricKeyType()} ${v.export(b.kKeyFormatPEM, b.kKeyEncodingSPKI)}`;
  return util.inspect(v, { depth: 5, maxStringLength: null, breakLength: Infinity });
};
const errorOf = (e) => [e?.name, e?.code, e?.message, e?.library, e?.reason, e?.function, e?.opensslErrorStack, Object.getPrototypeOf(e ?? {})?.constructor?.name, Object.keys(e ?? {})];
const tell = (name, f) => {
  let out;
  try { out = show(f()); } catch (e) { out = `throws ${show(errorOf(e))}`; }
  console.log(name, out.replaceAll('\n', '\\n'));
};

// Every file that could be one, the names sorted.
const files = [];
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((x, y) => (x.name < y.name ? -1 : 1))) {
    const at = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(at);
    else if (/\.(pem|crt|cer|der)$/.test(entry.name) || entry.name === 'cert') files.push(at);
  }
};
for (const dir of ['keys', 'x509-escaping', 'crypto', 'wpt/webcrypto']) if (fs.existsSync(path.join(fixtures, dir))) walk(path.join(fixtures, dir));

const getters = ['subject', 'subjectAltName', 'infoAccess', 'issuer', 'validTo', 'validFrom', 'validToDate', 'validFromDate', 'signatureAlgorithm', 'signatureAlgorithmOid',
  'fingerprint', 'fingerprint256', 'fingerprint512', 'keyUsage', 'serialNumber', 'pem', 'raw', 'publicKey', 'checkCA', 'getIssuerCert'];
const names = ['agent1', 'agent1.example.com', 'example.com', 'www.example.com', 'foo.bar.example.com', '.example.com', '*.example.com', 'EXAMPLE.com', 'good.example.com', 'google.com', 'evil.com',
  '', 'a\0b', 'a\0', '\0', 'ünï.example', 'nodejs.org', 'localhost', '8.8.8.8', '127.0.0.1', '::1', '2001:db8::1', 'ryan@tinyclouds.org', 'RYAN@tinyclouds.org', 'not@here', '@', 'x'.repeat(300)];
const flags = [0, 1, 2, 4, 8, 16, 32, 33, 0xffffffff];

const certs = [];
for (const file of files) {
  const name = path.relative(fixtures, file);
  const bytes = fs.readFileSync(file);
  let handle;
  tell(`parse ${name}`, () => { handle = b.parseX509(bytes); return typeof handle; });
  if (!handle) continue;
  certs.push([name, handle]);
  for (const get of getters) tell(`${name} ${get}`, () => handle[get]());
  tell(`${name} legacy`, () => {
    const legacy = handle.toLegacy();
    return [Object.keys(legacy), Object.getPrototypeOf(legacy) === Object.prototype, Object.getPrototypeOf(legacy.subject), legacy];
  });
  for (const wanted of names) {
    for (const flag of wanted.length > 40 ? [0] : flags) {
      tell(`${name} host ${JSON.stringify(wanted.slice(0, 40))} ${flag}`, () => handle.checkHost(wanted, flag));
      tell(`${name} email ${JSON.stringify(wanted.slice(0, 40))} ${flag}`, () => handle.checkEmail(wanted, flag));
      tell(`${name} ip ${JSON.stringify(wanted.slice(0, 40))} ${flag}`, () => handle.checkIP(wanted, flag));
    }
  }
}
console.log(files.length, 'files', certs.length, 'certificates');

// Each against each, and against the keys.
for (const [name, handle] of certs) {
  console.log('issued', name, certs.filter(([, other]) => handle.checkIssued(other)).map(([n]) => n).join(' '));
  console.log('verify', name, certs.filter(([, other]) => { try { return handle.verify(other.publicKey()); } catch { return false; } }).map(([n]) => n).join(' '));
}
for (const file of files.filter((f) => /key|private/.test(f))) {
  let key;
  try { key = crypto.createPrivateKey(fs.readFileSync(file)); } catch { continue; }
  console.log('private', path.relative(fixtures, file), certs.filter(([, cert]) => cert.checkPrivateKey(key[kHandle])).map(([n]) => n).join(' '));
  console.log('signed', path.relative(fixtures, file), certs.filter(([, cert]) => cert.verify(key[kHandle])).map(([n]) => n).join(' '));
}

// Bytes that are none, or not whole.
const pem = fs.readFileSync(path.join(fixtures, 'keys/agent1-cert.pem'));
const der = b.parseX509(pem).raw();
const odd = {
  'empty': Buffer.alloc(0), 'text': Buffer.from('hello'), 'zeros': Buffer.alloc(100), 'der': der, 'view': new DataView(der.buffer, der.byteOffset, der.length),
  'u8': new Uint8Array(der), 'der and more': Buffer.concat([der, Buffer.from('more')]), 'pem and more': Buffer.concat([pem, Buffer.from('more')]), 'text and pem': Buffer.concat([Buffer.from('hello\n'), pem]),
  'crlf': Buffer.from(pem.toString().replaceAll('\n', '\r\n')), 'no end': pem.subarray(0, 300), 'trusted': Buffer.from(pem.toString().replaceAll('CERTIFICATE', 'TRUSTED CERTIFICATE')),
  'x509': Buffer.from(pem.toString().replaceAll('CERTIFICATE', 'X509 CERTIFICATE')), 'key': fs.readFileSync(path.join(fixtures, 'keys/agent1-key.pem')),
  'locked': Buffer.from(pem.toString().replace('-----BEGIN CERTIFICATE-----\n', '-----BEGIN CERTIFICATE-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,00112233445566778899AABBCCDDEEFF\n\n')),
};
for (let i = 0; i < der.length; i += 7) odd[`cut ${i}`] = der.subarray(0, i);
let seed = 7;
const next = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
for (let i = 0; i < 300; i++) { const copy = Buffer.from(der); copy[next(copy.length)] ^= 1 << next(8); odd[`bit ${i}`] = copy; }
for (const [name, bytes] of Object.entries(odd)) {
  let handle;
  tell(`odd ${name}`, () => { handle = b.parseX509(bytes); return typeof handle; });
  if (!handle) continue;
  // The date of a time that is none is left to the misuse test.
  const timed = !/Bad time/.test(handle.validTo() + handle.validFrom());
  for (const get of getters) if (timed || !/Date$/.test(get)) tell(`odd ${name} ${get}`, () => handle[get]());
  // One without a usable key, or with a name that is no text, is in the misuse test.
  let whole = name !== 'bit 177' && name !== 'bit 283';
  try { handle.publicKey(); } catch { whole = false; }
  if (whole) tell(`odd ${name} legacy`, () => handle.toLegacy());
}

// What the binding has, and the handles' class.
const handle = certs[0][1];
const proto = Object.getPrototypeOf(handle);
tell('methods', () => Object.getOwnPropertyNames(proto).filter((n) => n !== 'constructor').sort());
for (const name of Object.getOwnPropertyNames(proto).sort()) {
  if (name === 'constructor') continue;
  const d = Object.getOwnPropertyDescriptor(proto, name);
  console.log(name, d.value.name, d.value.length, d.enumerable, d.configurable, d.writable);
}
console.log(handle.constructor.name, handle.constructor.length, Object.prototype.toString.call(handle), Object.keys(handle), Object.getPrototypeOf(proto) === Object.prototype);
for (const name of Object.keys(b).filter((k) => /^X509_|^cert|^parseX509/.test(k) && k !== 'X509CertificateHandle').sort()) {
  console.log(name, typeof b[name] === 'function' ? [b[name].name, b[name].length] : b[name]);
}

// lib/'s class over it.
for (const [name] of certs) {
  const cert = new X509Certificate(fs.readFileSync(path.join(fixtures, name)));
  tell(`class ${name}`, () => [cert, cert.toString(), cert.toJSON(), cert.keyUsage, cert.publicKey, cert.ca, cert.issuerCertificate, cert.toLegacyObject()]);
  const copy = structuredClone(cert);
  tell(`clone ${name}`, () => [copy instanceof X509Certificate, copy.fingerprint512 === cert.fingerprint512, copy]);
}

// Signed public keys.
const spkac = fs.readFileSync(path.join(fixtures, 'keys/rsa_spkac.spkac'));
const inputs = {
  'good': spkac, 'bad': fs.readFileSync(path.join(fixtures, 'keys/rsa_spkac_invalid.spkac')), 'none': Buffer.alloc(0), 'text': Buffer.from('hello'), 'newline': Buffer.concat([spkac, Buffer.from('\n \t')]),
  'cut': spkac.subarray(0, 200), 'buffer': spkac.buffer.slice(spkac.byteOffset, spkac.byteOffset + spkac.length), 'view': new DataView(spkac.buffer, spkac.byteOffset, spkac.length),
};
const raw = Buffer.from(spkac.toString(), 'base64');
for (let i = 0; i < 200; i++) { const copy = Buffer.from(raw); copy[next(copy.length)] ^= 1 << next(8); inputs[`bit ${i}`] = Buffer.from(copy.toString('base64')); }
for (const [name, input] of Object.entries(inputs)) {
  for (const f of ['certVerifySpkac', 'certExportPublicKey', 'certExportChallenge']) tell(`spkac ${name} ${f}`, () => { const out = b[f](input); return Buffer.isBuffer(out) ? out.toString('latin1') : out; });
}

// In another thread.
const { Worker, MessageChannel, receiveMessageOnPort } = require('worker_threads');
const { port1, port2 } = new MessageChannel();
port1.postMessage(new X509Certificate(pem));
tell('received', () => receiveMessageOnPort(port2).message);
port1.close();
new Worker(`const { parentPort } = require('worker_threads'); parentPort.once('message', (c) => parentPort.postMessage([c, c.subject, c.publicKey.asymmetricKeyType, c.toLegacyObject().serialNumber]));`, { eval: true })
  .on('message', (m) => { tell('worker', () => m); }).postMessage(new X509Certificate(pem));
