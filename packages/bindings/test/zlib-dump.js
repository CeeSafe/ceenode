'use strict';
// Prints what internalBinding('zlib') does: its shape, crc32, every mode through zlib's API, sync and async, with
// dictionaries, params, reset and each flush, the errors each library reports, the handle used directly, and the async
// resources async_hooks sees. Compressed bytes are printed as a hash and a length; the round trips are checked. Compared
// with Node's output. Run with --expose-internals.
const { internalBinding } = require('internal/test/binding');
const asyncHooks = require('async_hooks');
const crypto = require('crypto');
const zlib = require('zlib');

const out = (...parts) => console.log(parts.map(String).join(' '));
const flags = (d) => `${d.writable ? 'w' : '-'}${d.enumerable ? 'e' : '-'}${d.configurable ? 'c' : '-'}`;
const describe = (v) => typeof v === 'function' ? `function ${v.name} ${v.length}` : typeof v === 'string' ? `string ${v}` : typeof v;
const hash = (b) => `${b.length}:${crypto.createHash('sha256').update(b).digest('hex').slice(0, 16)}`;
const show = (e) => `${e.name} ${e.code} ${e.errno} ${e.message}`;
const attempt = (label, fn) => { try { out(label, 'returned', fn()); } catch (e) { out(label, show(e)); } };

const binding = internalBinding('zlib');
for (const key of Reflect.ownKeys(binding)) {
  const d = Object.getOwnPropertyDescriptor(binding, key);
  out('binding', String(key), describe(d.value), flags(d));
}
for (const name of ['Zlib', 'BrotliEncoder', 'BrotliDecoder', 'ZstdCompress', 'ZstdDecompress']) {
  const p = binding[name].prototype;
  for (const key of Reflect.ownKeys(p)) {
    const d = Object.getOwnPropertyDescriptor(p, key);
    out('prototype', name, String(key), d.value === undefined ? 'accessor' : describe(d.value), flags(d));
  }
}

// crc32.
const text = 'The quick brown fox jumps over the lazy dog. ünïcödé ✓ 😀\n'.repeat(50);
for (const [label, data] of [['empty', ''], ['string', text], ['buffer', Buffer.from(text)],
  ['uint16', new Uint16Array([1, 2, 3, 65535])], ['dataview', new DataView(Buffer.from(text).buffer, 3, 100)],
  ['float64', new Float64Array([Math.PI, -0])]]) {
  out('crc32', label, zlib.crc32(data), zlib.crc32(data, 12345), zlib.crc32(data, 0xffffffff));
}
out('crc32 chained', zlib.crc32('def', zlib.crc32('abc')), zlib.crc32('abcdef'));
attempt('crc32 number', () => zlib.crc32(5));
attempt('crc32 bad value', () => zlib.crc32('x', -1));
attempt('crc32 bad value 2', () => zlib.crc32('x', 2 ** 32));

// Every mode, sync, with a range of options.
const input = Buffer.concat([Buffer.from(text), crypto.createHash('sha512').update('seed').digest(), Buffer.alloc(5000, 7)]);
const big = Buffer.alloc(300000);
for (let i = 0; i < big.length; i++) big[i] = (i * 7919) % 251 ^ (i >> 9);
const pairs = [
  ['deflate', zlib.deflateSync, zlib.inflateSync],
  ['gzip', zlib.gzipSync, zlib.gunzipSync],
  ['raw', zlib.deflateRawSync, zlib.inflateRawSync],
  ['gzip+unzip', zlib.gzipSync, zlib.unzipSync],
  ['deflate+unzip', zlib.deflateSync, zlib.unzipSync],
  ['brotli', zlib.brotliCompressSync, zlib.brotliDecompressSync],
  ['zstd', zlib.zstdCompressSync, zlib.zstdDecompressSync],
];
const optionsFor = {
  deflate: [{}, { level: 0 }, { level: 9, memLevel: 9 }, { strategy: zlib.constants.Z_HUFFMAN_ONLY }, { windowBits: 9 }, { chunkSize: 64 }],
  brotli: [{}, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 1 } }, { params: { [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: input.length } }],
  zstd: [{}, { params: { [zlib.constants.ZSTD_c_compressionLevel]: 19 } }, { params: { [zlib.constants.ZSTD_c_checksumFlag]: 1 } }, { pledgedSrcSize: input.length }],
};
for (const [name, compress, decompress] of pairs) {
  const family = name.startsWith('brotli') ? 'brotli' : name.startsWith('zstd') ? 'zstd' : 'deflate';
  for (const options of optionsFor[family]) {
    for (const data of [input, big, Buffer.alloc(0)]) {
      const packed = compress(data, options);
      const back = decompress(packed, options.chunkSize ? { chunkSize: options.chunkSize } : {});
      out('sync', name, JSON.stringify(options), hash(packed), back.equals(data));
    }
  }
}

// Async, with the same data, in small and large chunks.
function streamed(make, data, chunk) {
  return new Promise((resolve, reject) => {
    const s = make();
    const parts = [];
    s.on('data', (d) => parts.push(d));
    s.on('error', reject);
    s.on('end', () => resolve(Buffer.concat(parts)));
    for (let i = 0; i < data.length; i += chunk) s.write(data.subarray(i, i + chunk));
    s.end();
  });
}

// The errors each library reports.
function errors() {
  const gz = zlib.gzipSync(input);
  const cases = [
    ['inflate garbage', () => zlib.inflateSync(Buffer.from('not compressed at all'))],
    ['gunzip garbage', () => zlib.gunzipSync(Buffer.from('not compressed at all'))],
    ['gunzip truncated', () => zlib.gunzipSync(gz.subarray(0, gz.length - 10))],
    ['gunzip truncated finishFlush', () => zlib.gunzipSync(gz.subarray(0, gz.length - 10), { finishFlush: zlib.constants.Z_SYNC_FLUSH }).length],
    ['gunzip trailing garbage', () => zlib.gunzipSync(Buffer.concat([gz, Buffer.from([1, 2, 3])])).length],
    ['gunzip trailing zeros', () => zlib.gunzipSync(Buffer.concat([gz, Buffer.alloc(10)])).length],
    ['gunzip two members', () => zlib.gunzipSync(Buffer.concat([zlib.gzipSync('a'), zlib.gzipSync('b')])).toString()],
    ['unzip two members', () => zlib.unzipSync(Buffer.concat([zlib.gzipSync('a'), zlib.gzipSync('b')])).toString()],
    ['inflateRaw garbage', () => zlib.inflateRawSync(Buffer.from([0xff, 0xff, 0xff, 0xff]))],
    ['inflate empty', () => zlib.inflateSync(Buffer.alloc(0))],
    ['missing dictionary', () => zlib.inflateSync(zlib.deflateSync(input, { dictionary: Buffer.from('fox dog') }))],
    ['bad dictionary', () => zlib.inflateSync(zlib.deflateSync(input, { dictionary: Buffer.from('fox dog') }), { dictionary: Buffer.from('cat') })],
    ['good dictionary', () => zlib.inflateSync(zlib.deflateSync(input, { dictionary: Buffer.from('fox dog') }), { dictionary: Buffer.from('fox dog') }).equals(input)],
    ['raw dictionary', () => zlib.inflateRawSync(zlib.deflateRawSync(input, { dictionary: Buffer.from('fox dog') }), { dictionary: Buffer.from('fox dog') }).equals(input)],
    ['raw bad dictionary', () => zlib.inflateRawSync(zlib.deflateRawSync(input, { dictionary: Buffer.from('fox dog') }), { dictionary: Buffer.from('cat') }).length],
    ['brotli garbage', () => zlib.brotliDecompressSync(Buffer.from('not compressed at all'))],
    ['brotli truncated', () => zlib.brotliDecompressSync(zlib.brotliCompressSync(input).subarray(0, 20))],
    ['brotli bad param', () => zlib.brotliCompressSync(input, { params: { 99: 1 } })],
    ['brotli bad decoder param', () => zlib.brotliDecompressSync(input, { params: { 99: 1 } })],
    ['zstd garbage', () => zlib.zstdDecompressSync(Buffer.from('not compressed at all'))],
    ['zstd truncated', () => zlib.zstdDecompressSync(zlib.zstdCompressSync(input).subarray(0, 20)).length],
    ['zstd bad param', () => zlib.zstdCompressSync(input, { params: { 9999: 1 } })],
    ['zstd bad param value', () => zlib.zstdCompressSync(input, { params: { [zlib.constants.ZSTD_c_windowLog]: 99 } })],
    ['zstd pledged wrong', () => zlib.zstdCompressSync(input, { pledgedSrcSize: 10 })],
    ['zstd negative pledged', () => zlib.zstdCompressSync(input, { pledgedSrcSize: -1 })],
    ['zstd fractional pledged', () => zlib.zstdCompressSync(input, { pledgedSrcSize: 1.5 }).length],
    ['zstd dictionary', () => zlib.zstdDecompressSync(zlib.zstdCompressSync(input, { dictionary: Buffer.from('fox dog'.repeat(20)) }), { dictionary: Buffer.from('fox dog'.repeat(20)) }).equals(input)],
    ['zstd dictionary not a view', () => zlib.zstdCompressSync(input, { dictionary: 'fox' })],
    ['zstd checksum broken', () => { const c = zlib.zstdCompressSync(input, { params: { [zlib.constants.ZSTD_c_checksumFlag]: 1 } }); c[c.length - 1] ^= 1; return zlib.zstdDecompressSync(c); }],
    ['deflate bad level', () => zlib.deflateSync(input, { level: 10 })],
    ['deflate bad windowBits', () => zlib.deflateSync(input, { windowBits: 16 })],
    ['inflate windowBits 0', () => zlib.inflateSync(zlib.deflateSync(input), { windowBits: 0 }).equals(input)],
    ['deflate maxOutputLength', () => zlib.inflateSync(zlib.deflateSync(big), { maxOutputLength: 1000 })],
  ];
  for (const [label, fn] of cases) attempt(label, fn);
}

// The handle itself: writeSync's results, reset, params, close.
function direct() {
  const state = new Uint32Array(2);
  const h = new binding.Zlib(zlib.constants.DEFLATE);
  const errs = [];
  h.onerror = (message, errno, code) => errs.push(`${message}|${errno}|${code}`);
  out('init', h.init(15, 6, 8, 0, state, () => out('write callback'), undefined));
  const outBuf = Buffer.alloc(1024);
  const src = Buffer.from(text);
  out('writeSync', h.writeSync(zlib.constants.Z_NO_FLUSH, src, 0, src.length, outBuf, 0, outBuf.length), Array.from(state));
  out('writeSync finish', h.writeSync(zlib.constants.Z_FINISH, null, 0, 0, outBuf, 0, outBuf.length), Array.from(state));
  out('params', h.params(1, 0), 'reset', h.reset());
  out('writeSync after reset', h.writeSync(zlib.constants.Z_FINISH, src, 10, 100, outBuf, 5, 900), Array.from(state));
  out('close', h.close(), h.close(), errs.join(';'));
  // Brotli and zstd: their params arrays, and failures that come back through onerror and as a throw.
  const b = new binding.BrotliEncoder(zlib.constants.BROTLI_ENCODE);
  b.onerror = (message, errno, code) => errs.push(`brotli ${message}|${errno}|${code}`);
  const params = new Uint32Array(10).fill(0xffffffff);
  params[zlib.constants.BROTLI_PARAM_QUALITY] = 4;
  out('brotli init', b.init(params, state, () => {}), 'params', b.params());
  params[zlib.constants.BROTLI_PARAM_QUALITY] = 99;
  attempt('brotli init bad', () => new binding.BrotliEncoder(zlib.constants.BROTLI_ENCODE).init(Object.assign(params, {}), state, () => {}));
  const z = new binding.ZstdCompress();
  z.onerror = (message, errno, code) => errs.push(`zstd ${message}|${errno}|${code}`);
  attempt('zstd init pledged string', () => z.init(new Uint32Array(0), '12', state, () => {}));
  attempt('zstd init pledged NaN', () => new binding.ZstdCompress().init(new Uint32Array(0), NaN, state, () => {}));
  attempt('zstd init pledged Infinity', () => new binding.ZstdCompress().init(new Uint32Array(0), Infinity, state, () => {}));
  attempt('zstd init dictionary number', () => new binding.ZstdDecompress().init(new Uint32Array(0), undefined, state, () => {}, 5));
  const zp = new Uint32Array(200).fill(0xffffffff);
  zp[100] = 5;
  attempt('zstd init bad param', () => { const y = new binding.ZstdCompress(); y.onerror = (m, e, c) => errs.push(`zstd ${m}|${e}|${c}`); return y.init(zp, undefined, state, () => {}); });
  out('errors', errs.join(';'));
  out('version', typeof binding.ZLIB_VERSION, binding.ZLIB_VERSION === zlib.constants.ZLIB_VERNUM.toString(16).split('').join('.').slice(0, 5) || binding.ZLIB_VERSION.split('.').length);
}

async function main() {
  errors();
  direct();
  for (const [name, make, unmake] of [
    ['deflate', () => zlib.createDeflate(), () => zlib.createInflate()],
    ['gzip', () => zlib.createGzip({ level: 3 }), () => zlib.createGunzip()],
    ['raw', () => zlib.createDeflateRaw({ dictionary: Buffer.from('fox') }), () => zlib.createInflateRaw({ dictionary: Buffer.from('fox') })],
    ['unzip', () => zlib.createGzip(), () => zlib.createUnzip()],
    ['brotli', () => zlib.createBrotliCompress(), () => zlib.createBrotliDecompress()],
    ['zstd', () => zlib.createZstdCompress(), () => zlib.createZstdDecompress()],
  ]) {
    for (const chunk of [1, 1000, 100000]) {
      const data = chunk === 1 ? input.subarray(0, 3000) : big;
      const packed = await streamed(make, data, chunk);
      const back = await streamed(unmake, packed, chunk);
      out('async', name, chunk, hash(packed), back.equals(data));
    }
  }
  // Flushes in the middle of a stream.
  for (const [name, make, kinds] of [
    ['deflate', () => zlib.createDeflate(), [zlib.constants.Z_SYNC_FLUSH, zlib.constants.Z_FULL_FLUSH, zlib.constants.Z_PARTIAL_FLUSH, zlib.constants.Z_BLOCK]],
    ['brotli', () => zlib.createBrotliCompress(), [zlib.constants.BROTLI_OPERATION_FLUSH]],
    ['zstd', () => zlib.createZstdCompress(), [zlib.constants.ZSTD_e_flush]],
  ]) {
    for (const kind of kinds) {
      const s = make();
      const parts = [];
      s.on('data', (d) => parts.push(d));
      s.write(input.subarray(0, 500));
      await new Promise((resolve) => s.flush(kind, resolve));
      const flushed = hash(Buffer.concat(parts));
      s.end(input.subarray(500));
      await new Promise((resolve) => s.on('end', resolve));
      out('flush', name, kind, flushed, hash(Buffer.concat(parts)));
    }
  }
  // params() on a running stream, reset(), and async errors.
  {
    const d = zlib.createDeflate();
    const parts = [];
    d.on('data', (c) => parts.push(c));
    d.write(input.subarray(0, 1000));
    await new Promise((resolve) => d.params(9, zlib.constants.Z_FILTERED, resolve));
    d.end(input.subarray(1000));
    await new Promise((resolve) => d.on('end', resolve));
    out('params mid-stream', hash(Buffer.concat(parts)), zlib.inflateSync(Buffer.concat(parts)).equals(input));
  }
  for (const [label, make, data] of [
    ['async inflate garbage', () => zlib.createInflate(), Buffer.from('garbage garbage')],
    ['async brotli garbage', () => zlib.createBrotliDecompress(), Buffer.from('garbage garbage')],
    ['async zstd garbage', () => zlib.createZstdDecompress(), Buffer.from('garbage garbage')],
    ['async gunzip truncated', () => zlib.createGunzip(), zlib.gzipSync(input).subarray(0, 50)],
  ]) {
    const e = await new Promise((resolve) => { const s = make(); s.on('error', resolve); s.on('data', () => {}); s.end(data); });
    out(label, show(e));
  }
  out('callback api', await new Promise((resolve) => zlib.gzip(input, (e, r) => zlib.gunzip(r, (e2, back) => resolve(`${e} ${e2} ${back.equals(input)}`)))));

  // async_hooks' view of the handles.
  const events = [];
  const ids = new Map();
  const destroyed = [];
  const hook = asyncHooks.createHook({
    init(id, type, trigger, resource) {
      if (type !== 'ZLIB') return;
      ids.set(id, ids.size + 1);
      events.push(`init ZLIB#${ids.get(id)} trigger ${trigger === asyncHooks.executionAsyncId() ? 'current' : 'other'} resource ${resource.constructor.name}`);
    },
    before(id) { if (ids.has(id)) events.push(`before #${ids.get(id)}`); },
    after(id) { if (ids.has(id)) events.push(`after #${ids.get(id)}`); },
    destroy(id) { if (ids.has(id)) destroyed.push(ids.get(id)); },
  }).enable();
  await streamed(() => zlib.createGzip(), input, 2000);
  zlib.deflateSync(input);
  await streamed(() => zlib.createBrotliCompress(), input.subarray(0, 100), 100);
  hook.disable();
  // When destroy comes is the loop's and the collector's business: whether it came is listed, not when.
  for (const e of events) out(e);
}
main();
