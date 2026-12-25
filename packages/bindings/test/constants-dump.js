'use strict';
// Prints internalBinding('constants') and the public objects made from it, with every key in order, its value and its
// attributes, to be compared with Node's output. Run with --expose-internals.
const { internalBinding } = require('internal/test/binding');

const out = (...parts) => console.log(parts.map((p) => typeof p === 'string' ? p : String(p)).join(' '));
const show = (v) => Number.isNaN(v) ? 'NaN' : Object.is(v, -0) ? '-0' : typeof v === 'string' ? JSON.stringify(v) : String(v);
const flags = (d) => `${d.writable ? 'w' : '-'}${d.enumerable ? 'e' : '-'}${d.configurable ? 'c' : '-'}`;

function walk(object, path) {
  const proto = Object.getPrototypeOf(object);
  out(path, '{', proto === null ? 'null' : proto === Object.prototype ? 'Object' : 'other',
      Object.isExtensible(object), Object.isSealed(object), Object.isFrozen(object), Reflect.ownKeys(object).length);
  for (const key of Reflect.ownKeys(object)) {
    const d = Object.getOwnPropertyDescriptor(object, key);
    const name = `${path}.${String(key)}`;
    if (!('value' in d)) { out(name, 'accessor', flags(d)); continue; }
    if (d.value !== null && typeof d.value === 'object') {
      out(name, flags(d));
      walk(d.value, name);
    } else {
      out(name, typeof d.value, show(d.value), flags(d));
    }
  }
}

const binding = internalBinding('constants');
walk(binding, 'binding');
out('same object', internalBinding('constants') === binding);

// The constants cannot be changed: assignment fails (and throws in strict mode), delete fails.
const attempt = (what, f) => {
  try { out(what, show(f())); } catch (e) { out(what, 'throws', e.name); }
};
attempt('assign errno', () => { binding.os.errno.EINTR = 1; });
attempt('delete errno', () => delete binding.os.errno.EINTR);
attempt('errno after', () => binding.os.errno.EINTR);
attempt('define zlib', () => Object.defineProperty(binding.zlib, 'Z_OK', { value: 5 }));
attempt('add key', () => { binding.fs.NEW_KEY = 1; return binding.fs.NEW_KEY; });
attempt('delete key', () => delete binding.fs.NEW_KEY);
attempt('Z_MAX_CHUNK', () => binding.zlib.Z_MAX_CHUNK === Infinity);
attempt('in', () => 'toString' in binding.os);

// The public objects.
const os = require('os');
const fs = require('fs');
const zlib = require('zlib');
const crypto = require('crypto');
const constants = require('constants');
walk(os.constants, 'os.constants');
walk(fs.constants, 'fs.constants');
walk(zlib.constants, 'zlib.constants');
walk(crypto.constants, 'crypto.constants');
walk(constants, 'constants');
out('signals frozen', Object.isFrozen(os.constants.signals));
out('fs is binding', fs.constants === binding.fs);
out('zlib is binding', zlib.constants === binding.zlib);
out('crypto is binding', crypto.constants === binding.crypto);
out('os is binding', os.constants === binding.os, os.constants.signals === binding.os.signals);

// What the values do: the modules that use them.
out('access', (() => { try { fs.accessSync(__filename, fs.constants.R_OK | fs.constants.W_OK); return 'ok'; } catch (e) { return e.code; } })());
out('open', (() => {
  const path = require('path').join(os.tmpdir(), `constants-${process.pid}.txt`);
  const fd = fs.openSync(path, fs.constants.O_CREAT | fs.constants.O_WRONLY | fs.constants.O_TRUNC, 0o600);
  fs.writeSync(fd, 'x');
  fs.closeSync(fd);
  const mode = fs.statSync(path).mode;
  let copy;
  try { fs.copyFileSync(path, path, fs.constants.COPYFILE_EXCL); } catch (e) { copy = e.code; }
  fs.unlinkSync(path);
  return [(mode & fs.constants.S_IFMT) === fs.constants.S_IFREG, mode & 0o777, copy].join(',');
})());
out('deflate', zlib.inflateSync(zlib.deflateSync('abc', { level: zlib.constants.Z_BEST_COMPRESSION })).toString());
out('brotli', zlib.brotliDecompressSync(zlib.brotliCompressSync('abc', {
  params: { [zlib.constants.BROTLI_PARAM_QUALITY]: zlib.constants.BROTLI_MAX_QUALITY },
})).toString());
out('zstd', zlib.zstdDecompressSync(zlib.zstdCompressSync('abc', {
  params: { [zlib.constants.ZSTD_c_compressionLevel]: 3 },
})).toString());
attempt('bad level', () => zlib.deflateSync('a', { level: zlib.constants.Z_MAX_LEVEL + 1 }));
attempt('bad chunk', () => zlib.deflateSync('a', { chunkSize: zlib.constants.Z_MIN_CHUNK - 1 }));
attempt('bad window', () => zlib.deflateSync('a', { windowBits: zlib.constants.Z_MAX_WINDOWBITS + 1 }));
attempt('bad flush', () => zlib.deflateSync('a', { finishFlush: zlib.constants.Z_BLOCK + 1 }));
out('priority', os.getPriority(0) >= os.constants.priority.PRIORITY_HIGHEST);
attempt('kill 0', () => process.kill(process.pid, 0));
attempt('kill name', () => process.kill(process.pid, 'SIGNOPE'));
out('signal name', require('util').getSystemErrorName(-os.constants.errno.ENOENT));
out('dlopen flag', typeof process.dlopen, os.constants.dlopen.RTLD_NOW);
attempt('rsa padding', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 });
  const data = crypto.publicEncrypt({ key: publicKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING }, Buffer.from('hi'));
  return crypto.privateDecrypt({ key: privateKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING }, data).toString();
});
attempt('ec point', () => {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return [ecdh.getPublicKey(undefined, 'compressed').length, ecdh.getPublicKey(undefined, 'uncompressed').length].join(',');
});
attempt('secure options', () => typeof require('tls').createSecureContext({
  secureOptions: crypto.constants.SSL_OP_NO_TLSv1 | crypto.constants.SSL_OP_NO_TLSv1_1,
}));
out('cipher list', require('tls').DEFAULT_CIPHERS === crypto.constants.defaultCoreCipherList);

// A Worker builds its own: the same shape in another context.
const { Worker } = require('worker_threads');
const w = new Worker(`
  const { internalBinding } = require('internal/test/binding');
  const c = internalBinding('constants');
  // lib/crypto.js adds defaultCipherList when it loads, and Edge.js's Worker loads it before this runs, on both builds.
  const keys = (o) => Reflect.ownKeys(o).filter((k) => k !== 'defaultCipherList')
    .map((k) => typeof o[k] === 'object' && o[k] !== null ? k + ':' + keys(o[k]).length : k);
  require('worker_threads').parentPort.postMessage([keys(c).join(','), c.zlib.Z_MAX_CHUNK, Object.getPrototypeOf(c.os)]);
`, { eval: true });  // inherits --expose-internals
w.on('message', (m) => out('worker', ...m));
w.on('error', (e) => out('worker error', e.message));
