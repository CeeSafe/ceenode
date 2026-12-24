'use strict';
// Prints what internalBinding('encoding_binding') does, for a diff between Node and Edge.js: its shape, encodeInto at
// every size of destination, encodeUtf8String, decodeUTF8 over every kind of buffer and many bad sequences, toASCII
// and toUnicode, and the public APIs over them. Run with --expose-internals.
const { internalBinding } = require('internal/test/binding');
const url = require('url');
const binding = internalBinding('encoding_binding');

const out = (...a) => console.log(a.map((x) => typeof x === 'string' ? x : JSON.stringify(x)).join(' '));
class Thrown { constructor(e) { this.text = `${e.constructor.name} ${e.code}: ${e.message}`; } }
const attempt = (fn) => { try { return fn(); } catch (e) { return new Thrown(e); } };
const shown = (x) => x instanceof Thrown ? x.text : x;
const hex = (bytes) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('hex');
const units = (s) => typeof s === 'string' ? [...s].map((c) => c.codePointAt(0).toString(16)).join(' ') +
  ` /${s.length}` : shown(s);

out('-- shape');
out('keys', Object.keys(binding));
for (const k of Object.getOwnPropertyNames(binding)) {
  const d = Object.getOwnPropertyDescriptor(binding, k);
  const v = d.value;
  out(k, typeof v, d.writable, d.enumerable, d.configurable, typeof v === 'function' ? [v.name, v.length] :
    [Object.prototype.toString.call(v), v.length, v.byteOffset, v.buffer.byteLength]);
}
const results = binding.encodeIntoResults;

out('-- encodeInto');
const strings = ['', 'a', 'abc', 'é', 'aé', '€', 'a€b', '😀', 'a😀', '😀😀', '\ud83d', '\ude00', '\ude00\ud83d', 'a\ud83d',
  '\ud83da', 'x\ud800\udfffy', '\u0000', '\u007f\u0080\u07ff\u0800\uffff', '\ufeff', 'é😀€a\ud83d'];
for (const s of strings) {
  const rows = [];
  for (let size = 0; size <= 14; size++) {
    const dest = new Uint8Array(size).fill(0xaa);
    binding.encodeInto(s, dest);
    rows.push(`${size}:${results[0]},${results[1]},${hex(dest)}`);
  }
  out('encodeInto', units(s), rows.join(' '));
}
const big = new Uint8Array(32).fill(1);
binding.encodeInto('xyz', big.subarray(5, 7));
out('subarray', results[0], results[1], hex(big));
const buf = Buffer.alloc(8);
binding.encodeInto('Buffer', buf);
out('Buffer', results[0], results[1], hex(buf));
const shared = new Uint8Array(new SharedArrayBuffer(6));
binding.encodeInto('shared😀', shared);
out('over a SharedArrayBuffer', results[0], results[1], hex(shared));
const longText = 'é'.repeat(100000) + '😀'.repeat(50000);
const longDest = new Uint8Array(300001);
binding.encodeInto(longText, longDest);
out('long', results[0], results[1], hex(longDest.subarray(299990)));
binding.encodeIntoResults = new Uint32Array([7, 7]);
binding.encodeInto('ab', new Uint8Array(4));
out('the binding\'s own results, after replacing the property', results[0], results[1], [...binding.encodeIntoResults]);
binding.encodeIntoResults = results;

out('-- encodeUtf8String');
for (const s of [...strings, longText]) {
  const u = binding.encodeUtf8String(s);
  out('encodeUtf8String', s.length > 100 ? `long /${s.length}` : units(s), Object.prototype.toString.call(u),
    Buffer.isBuffer(u), u.byteOffset, u.buffer.byteLength, s.length > 100 ? require('crypto').createHash('sha1').update(u).digest('hex') : hex(u));
}

out('-- decodeUTF8');
const sequences = [
  [], [0x61], [0xef, 0xbb, 0xbf], [0xef, 0xbb, 0xbf, 0x61], [0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf], [0xef, 0xbb],
  [0xc3, 0xa9], [0xc3], [0xa9], [0xc0, 0x80], [0xc1, 0xbf], [0xe0, 0x80, 0x80], [0xe0, 0x9f, 0xbf], [0xe0, 0xa0, 0x80],
  [0xed, 0xa0, 0x80], [0xed, 0x9f, 0xbf], [0xed, 0xbf, 0xbf], [0xf0, 0x80, 0x80, 0x80], [0xf0, 0x8f, 0xbf, 0xbf],
  [0xf0, 0x90, 0x80, 0x80], [0xf4, 0x8f, 0xbf, 0xbf], [0xf4, 0x90, 0x80, 0x80], [0xf5, 0x80, 0x80, 0x80],
  [0xf8, 0x88, 0x80, 0x80, 0x80], [0xfe], [0xff], [0xe2, 0x82], [0xe2, 0x82, 0x41], [0xf0, 0x9f, 0x98], [0xf0, 0x9f, 0x98, 0x41],
  [0x61, 0x80, 0x62], [0x80, 0x80, 0x80], [0xc3, 0xa9, 0xff, 0xe2, 0x82, 0xac], [0x00, 0x7f], [0xe2, 0x82, 0xac, 0xf0, 0x9f, 0x98, 0x80],
  [0xf0, 0x9f, 0x98, 0x80, 0xed, 0xb0, 0x80], [0xc2, 0x80, 0xdf, 0xbf], [0xef, 0xbf, 0xbe, 0xef, 0xbf, 0xbf],
];
for (const bytes of sequences) {
  const input = new Uint8Array(bytes);
  const row = [];
  for (const [ignoreBOM, fatal] of [[false, false], [true, false], [false, true], [true, true], [1, 1], ['true', 'true']]) {
    row.push(units(attempt(() => binding.decodeUTF8(input, ignoreBOM, fatal))));
  }
  out('decodeUTF8', Buffer.from(bytes).toString('hex'), row.join(' | '));
}
const text = Buffer.from('héllo 😀 wörld');
const kinds = {
  ArrayBuffer: () => text.buffer.slice(text.byteOffset, text.byteOffset + text.length),
  Uint8Array: () => new Uint8Array(text),
  Buffer: () => text,
  'Buffer subarray': () => text.subarray(1, 9),
  Uint16Array: () => new Uint16Array(new Uint8Array([0x68, 0x69, 0xc3, 0xa9]).buffer),
  'Uint16Array at an offset': () => new Uint16Array(new Uint8Array([0, 0, 0x68, 0x69, 0xc3, 0xa9]).buffer, 2, 2),
  Float64Array: () => new Float64Array([1.5]),
  BigUint64Array: () => new BigUint64Array([0x6162636465666768n]),
  DataView: () => new DataView(text.buffer, text.byteOffset + 1, 5),
  SharedArrayBuffer: () => { const s = new SharedArrayBuffer(4); new Uint8Array(s).set([0x68, 0xc3, 0xa9, 0x21]); return s; },
  'Uint8Array over a SharedArrayBuffer': () => { const s = new SharedArrayBuffer(4); const u = new Uint8Array(s); u.set([0x68, 0xc3, 0xa9, 0x21]); return u; },
  'empty ArrayBuffer': () => new ArrayBuffer(0),
  'empty Uint8Array': () => new Uint8Array(0),
  'detached ArrayBuffer': () => { const a = new ArrayBuffer(4); structuredClone(a, { transfer: [a] }); return a; },
  'view of a detached buffer': () => { const a = new ArrayBuffer(4); const u = new Uint8Array(a); structuredClone(a, { transfer: [a] }); return u; },
  'resizable ArrayBuffer': () => { const a = new ArrayBuffer(2, { maxByteLength: 8 }); new Uint8Array(a).set([0x68, 0x69]); return a; },
  'length-tracking view': () => { const a = new ArrayBuffer(2, { maxByteLength: 8 }); const u = new Uint8Array(a); u.set([0x68, 0x69]); a.resize(4); return u; },
  object: () => ({}),
  string: () => 'abc',
  number: () => 5,
  null: () => null,
  undefined: () => undefined,
  array: () => [0x61],
  'object with a SharedArrayBuffer tag': () => ({ [Symbol.toStringTag]: 'SharedArrayBuffer' }),
  'SharedArrayBuffer.prototype': () => SharedArrayBuffer.prototype,
  'Object.create(ArrayBuffer.prototype)': () => Object.create(ArrayBuffer.prototype),
};
for (const [name, make] of Object.entries(kinds)) {
  out('input', name, units(attempt(() => binding.decodeUTF8(make(), false, false))), units(attempt(() => binding.decodeUTF8(make(), false, true))));
}
// decodeUTF8() with no arguments is left to the misuse test: Node CHECKs the count and aborts.
const random = new Uint8Array(1 << 20);
let seed = 7;
for (let i = 0; i < random.length; i++) { seed = (seed * 1103515245 + 12345) >>> 0; random[i] = seed >>> 24; }
const decoded = binding.decodeUTF8(random, true, false);
out('random', decoded.length, require('crypto').createHash('sha1').update(decoded, 'utf16le').digest('hex'),
  shown(attempt(() => binding.decodeUTF8(random, true, true))));
const valid = Buffer.from('ab€😀'.repeat(100000));
out('long valid', binding.decodeUTF8(valid, false, true).length);

out('-- toASCII and toUnicode');
const domains = ['example.com', 'EXAMPLE.COM', 'münchen.de', 'MÜNCHEN.DE', 'xn--mnchen-3ya.de', 'XN--MNCHEN-3YA.DE', '', '.', '..',
  'a..b', 'a.', '.a', 'xn--', 'xn--a', 'xn--a.b', 'xn--zca', '日本語.jp', 'ß.de', 'ς.gr', 'σ.gr', 'a b', 'a\u0000b', '%41.com',
  '😀.com', 'xn--ls8h', 'a'.repeat(63) + '.com', 'a'.repeat(64) + '.com', 'a'.repeat(300), '\ud800.com', '١.٢', 'ab--c.com',
  '-a.b', 'a-.b', 'faß.de', 'Ⅻ.com', 'ﬁ.com', '\u00ad.com', 'a\u200db.com', '\u0301.com', 'xn--55qx5d.cn', 'www.xn--tsch-1ra.ch',
  '[::1]', '127.0.0.1', '0x7f.1', 'a.b.c.d.e', 'a。b', 'a．b', 'a｡b', 'xn--ab', 'xn--a-ecp', 'xn--fiq228c.com', '中国.com',
  '\u0640.com', 'a\u0300', 'xn--0ca', 'XN--', 'xn--nxasmq6b', 'xn--9a.com'];
for (const d of domains) {
  out('idna', JSON.stringify(d.length > 80 ? `${d.slice(0, 10)}…/${d.length}` : d), JSON.stringify(binding.toASCII(d)),
    JSON.stringify(binding.toUnicode(d)), JSON.stringify(url.domainToASCII(d)), JSON.stringify(url.domainToUnicode(d)));
}
for (const bad of [5, null, undefined, {}, ['a']]) {
  out('idna argument', JSON.stringify(bad) ?? 'undefined', shown(attempt(() => url.domainToASCII(bad))), shown(attempt(() => url.domainToUnicode(bad))));
}

out('-- TextEncoder and TextDecoder');
const encoder = new TextEncoder();
out('encode', hex(encoder.encode('a😀\ud800')), hex(encoder.encode()), hex(encoder.encode(5)), hex(encoder.encode({ toString() { return 'x'; } })));
const into = new Uint8Array(5);
out('encodeInto', encoder.encodeInto('a😀b', into), hex(into), encoder.encodeInto('', into), shown(attempt(() => encoder.encodeInto('a', []))));
for (const [label, opts] of [['utf-8', {}], ['utf8', { fatal: true }], ['UTF-8', { ignoreBOM: true }], ['unicode-1-1-utf-8', { fatal: true, ignoreBOM: true }]]) {
  const decoder = new TextDecoder(label, opts);
  const row = [decoder.encoding, decoder.fatal, decoder.ignoreBOM];
  for (const bytes of [[0xef, 0xbb, 0xbf, 0x61], [0x61, 0xff], [0xe2, 0x82, 0xac], []]) {
    row.push(units(attempt(() => decoder.decode(new Uint8Array(bytes)))));
  }
  row.push(units(attempt(() => decoder.decode())), units(attempt(() => decoder.decode(new SharedArrayBuffer(2)))));
  row.push(shown(attempt(() => decoder.decode('abc'))));
  const parts = [];
  for (const piece of [[0xe2], [0x82], [0xac, 0xf0, 0x9f], [0x98, 0x80]]) parts.push(units(attempt(() => decoder.decode(new Uint8Array(piece), { stream: true }))));
  parts.push(units(attempt(() => decoder.decode())));
  out('TextDecoder', label, row.join(' | '), 'stream:', parts.join(' | '));
}
