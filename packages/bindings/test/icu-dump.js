'use strict';
// What the icu binding gives, and what buffer.transcode(), TextDecoder and util's string widths make of it: its
// functions, icuErrName's names, transcode between every pair of encodings it takes, converters (hasConverter,
// getConverter, decode) for many encodings, flags, BOMs, bad input and streamed chunks, and getStringWidth. Run with
// --expose-internals. The output is the same on Node.
const { internalBinding } = require('internal/test/binding');
const buffer = require('buffer');
const util = require('util');
const icu = internalBinding('icu');

const hex = (b) => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('hex');
const show = (v) => {
  if (Buffer.isBuffer(v)) return `Buffer(${v.length}) ${v.toString('hex')}`;
  if (typeof v === 'string') return `string(${v.length}) ${JSON.stringify(v)}`;
  return `${typeof v} ${String(v)}`;
};
const attempt = (f) => {
  try { return show(f()); } catch (e) { return `${e.name} ${e.code} ${e.message}`; }
};

// The binding.
for (const key of Reflect.ownKeys(icu)) {
  const d = Object.getOwnPropertyDescriptor(icu, key);
  const v = d.value;
  console.log('key', String(key), typeof v, typeof v === 'function' ? `${v.name}/${v.length}` : '',
    d.writable, d.enumerable, d.configurable);
}

// icuErrName.
const codes = [];
for (let i = -130; i <= 35; i++) codes.push(i);
for (const base of [0x10000, 0x10080, 0x10100, 0x10200, 0x10300, 0x10400, 0x10500])
  for (let i = 0; i < 40; i++) codes.push(base + i);
codes.push(2 ** 31 - 1, -(2 ** 31), 1000, 70000);
console.log('icuErrName', codes.map((c) => `${c}:${icu.icuErrName(c)}`).join(' '));

// transcode.
const inputs = {
  empty: Buffer.alloc(0),
  ascii: Buffer.from('Hello, world!'),
  high: Buffer.from([0x41, 0x80, 0xa9, 0xe9, 0xff, 0x00, 0x7f]),
  utf8: Buffer.from('h\u00e9llo \u20ac \u{1F600} \u4e2d'),
  badUtf8: Buffer.from([0x61, 0xc3, 0x28, 0xe2, 0x82, 0x62, 0xf0, 0x9f, 0x98, 0xed, 0xa0, 0x80, 0xc0, 0xaf, 0x63]),
  ucs2: Buffer.from('h\u00e9llo \u20ac \u{1F600} \u4e2d', 'ucs2'),
  odd: Buffer.from([0x41, 0x00, 0x42, 0x00, 0x43]),
  lone: Buffer.from([0x41, 0x00, 0x00, 0xd8, 0x42, 0x00, 0x00, 0xdc, 0x43, 0x00]),
};
const encodings = ['ascii', 'latin1', 'binary', 'ucs2', 'ucs-2', 'utf16le', 'utf-16le', 'UTF16LE', 'utf8', 'utf-8',
  'UTF8', 'Utf-8', 'base64', 'base64url', 'hex', 'buffer', 'foo', '', undefined, 1];
for (const [name, input] of Object.entries(inputs)) {
  if (input.length === 0) continue; // buffer.transcode() returns early for it, below
  for (const from of encodings) {
    const line = encodings.map((to) => attempt(() => icu.transcode(input, from, to)));
    console.log('transcode', name, String(from), line.join(' | '));
  }
}
// Views other than a Buffer, and through buffer.transcode().
console.log('transcode views', attempt(() => icu.transcode(new Uint16Array([0x41, 0x42]), 'ucs2', 'utf8')),
  attempt(() => icu.transcode(new DataView(Buffer.from('abc').buffer, 0, 2), 'latin1', 'ucs2')),
  attempt(() => icu.transcode(new Float64Array([1.5]), 'latin1', 'utf8')));
for (const [name, input] of Object.entries(inputs)) {
  for (const [from, to] of [['utf8', 'ucs2'], ['ucs2', 'utf8'], ['latin1', 'utf8'], ['utf8', 'ascii'],
    ['ucs2', 'latin1'], ['ascii', 'ucs2'], ['utf8', 'hex'], ['UTF-8', 'Latin1']]) {
    console.log('buffer.transcode', name, from, to, attempt(() => buffer.transcode(input, from, to)));
  }
}

// hasConverter.
const labels = ['utf-8', 'UTF8', 'utf8', 'utf-16le', 'utf-16be', 'utf-16', 'latin1', 'iso-8859-1', 'windows-1252',
  'iso-8859-2', 'iso-8859-15', 'koi8-r', 'macintosh', 'gb18030', 'gbk', 'big5', 'shift_jis', 'euc-jp',
  'iso-2022-jp', 'euc-kr', 'x-user-defined', 'us-ascii', 'ibm866', 'windows-874', 'foo', '', 'utf-7', 'scsu',
  'ISO_8859-1:1987', 'cp1252'];
console.log('hasConverter', labels.map((l) => `${l}:${icu.hasConverter(l)}`).join(' '));
console.log('hasConverter odd', icu.hasConverter(123), icu.hasConverter(null), icu.hasConverter(undefined),
  icu.hasConverter({ toString() { return 'utf-8'; } }), icu.hasConverter(['utf-8']));
console.log('hasConverter throws', attempt(() => icu.hasConverter(Symbol('x'))),
  attempt(() => icu.hasConverter({ toString() { throw new Error('boom'); } })));

// getConverter.
const conv = icu.getConverter('utf-8', 0);
const proto = Object.getPrototypeOf(conv);
console.log('converter', typeof conv, Reflect.ownKeys(conv).length, proto === Object.prototype,
  proto && proto.constructor && proto.constructor.name, Object.prototype.toString.call(conv),
  Reflect.ownKeys(proto).map(String).join(','), Object.isExtensible(conv));
console.log('getConverter', ['foo', '', 'utf-8', 'windows-1252', 'gb18030', 123].map(
  (l) => `${l}:${typeof icu.getConverter(l, 0)}`).join(' '));
console.log('getConverter flags', attempt(() => typeof icu.getConverter('utf-8', { valueOf() { return 3; } })),
  attempt(() => typeof icu.getConverter('utf-8', { valueOf() { throw new Error('flags'); } })),
  attempt(() => typeof icu.getConverter('foo', { valueOf() { throw new Error('flags'); } })),
  attempt(() => typeof icu.getConverter('utf-8', Symbol('s'))));

// decode, for many encodings, flags and inputs.
const FLUSH = 1; const FATAL = 2; const IGNORE_BOM = 4;
const samples = {
  'utf-8': [Buffer.from('\ufeffh\u00e9llo \u{1F600}'), Buffer.from([0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf, 0x61]),
    Buffer.from([0x61, 0xc3, 0x28, 0xe2, 0x82, 0xf0, 0x9f, 0x98, 0xed, 0xa0, 0x80, 0xc0, 0xaf, 0xff])],
  'utf-16le': [Buffer.from('\ufeffh\u00e9llo \u{1F600}', 'ucs2'), Buffer.from([0x41, 0x00, 0x00, 0xd8, 0x42]),
    Buffer.from([0x00, 0xdc, 0x41, 0x00, 0x3d, 0xd8])],
  'utf-16be': [Buffer.from([0xfe, 0xff, 0x00, 0x41, 0xd8, 0x3d, 0xde, 0x00]), Buffer.from([0x00, 0x41, 0xd8])],
  'windows-1252': [Buffer.from([0x41, 0x80, 0x81, 0x8d, 0x9f, 0xa0, 0xff])],
  'iso-8859-2': [Buffer.from([0x41, 0xa1, 0xb1, 0xff])],
  'koi8-r': [Buffer.from([0xc1, 0xc2, 0xd7])],
  'macintosh': [Buffer.from([0x80, 0xa5, 0xf0])],
  'gb18030': [Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0x81, 0x30, 0x81, 0x30, 0x81]), Buffer.from([0xa1, 0xff])],
  'big5': [Buffer.from([0xa4, 0x40, 0xa4, 0x41, 0x80, 0xa4])],
  'shift_jis': [Buffer.from([0x82, 0xa0, 0x88, 0x9f, 0xa0, 0x81])],
  'euc-jp': [Buffer.from([0xa4, 0xa2, 0x8e, 0xa1, 0xff, 0xa4])],
  'iso-2022-jp': [Buffer.from('\x1b$B$"\x1b(BA\x1b$', 'latin1')],
  'euc-kr': [Buffer.from([0xb0, 0xa1, 0xc8, 0xfe, 0xff, 0xb0])],
};
for (const [encoding, list] of Object.entries(samples)) {
  for (const flags of [0, FATAL, IGNORE_BOM, FATAL | IGNORE_BOM]) {
    for (const [i, input] of list.entries()) {
      const whole = icu.getConverter(encoding, flags);
      const once = attempt(() => icu.decode(whole, input, flags | FLUSH, encoding));
      const again = attempt(() => icu.decode(whole, input, flags | FLUSH, encoding));
      const parts = icu.getConverter(encoding, flags);
      const chunks = [];
      for (let at = 0; at < input.length; at++)
        chunks.push(attempt(() => icu.decode(parts, input.subarray(at, at + 1), flags, encoding)));
      chunks.push(attempt(() => icu.decode(parts, Buffer.alloc(0), flags | FLUSH, encoding)));
      const afterFlush = attempt(() => icu.decode(parts, input, flags | FLUSH, encoding));
      console.log('decode', encoding, flags, i, once, '|', again, '|', chunks.join(' ; '), '|', afterFlush);
    }
  }
}
// decode's inputs of other kinds, its flags and errors.
{
  const c = icu.getConverter('utf-16le', 0);
  const bytes = Buffer.from('abc', 'ucs2');
  const sab = new SharedArrayBuffer(4);
  new Uint8Array(sab).set([0x41, 0x00, 0x42, 0x00]);
  console.log('decode kinds', attempt(() => icu.decode(c, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + 6), 1, 'x')),
    attempt(() => icu.decode(c, sab, 1, 'x')), attempt(() => icu.decode(c, new Uint8Array(sab, 2), 1, 'x')),
    attempt(() => icu.decode(c, new DataView(bytes.buffer, bytes.byteOffset, 4), 1, 'x')),
    attempt(() => icu.decode(c, new Float32Array(1), 1, 'x')), attempt(() => icu.decode(c, new BigInt64Array(1), 1, 'x')));
  console.log('decode bad input', attempt(() => icu.decode(c, 'abc', 1, 'x')), attempt(() => icu.decode(c, [1, 2], 1, 'x')),
    attempt(() => icu.decode(c, null, 1, 'x')), attempt(() => icu.decode(c, {}, 1, 'x')));
  console.log('decode flags', attempt(() => icu.decode(c, bytes, { valueOf() { return 1; } }, 'x')),
    attempt(() => icu.decode(c, bytes, { valueOf() { throw new Error('flags'); } }, 'x')),
    attempt(() => icu.decode(c, bytes, '1', 'x')), attempt(() => icu.decode(c, bytes, -1, 'x')),
    attempt(() => icu.decode(c, bytes, 2 ** 32 + 1, 'x')));
  const f = icu.getConverter('utf-8', FATAL);
  console.log('decode error', attempt(() => icu.decode(f, Buffer.from([0xff]), 1, 'a "name" é')),
    attempt(() => icu.decode(f, Buffer.from([0xe2, 0x82]), 1, 'utf-8')), attempt(() => icu.decode(f, Buffer.from('ok'), 1, 'utf-8')),
    attempt(() => icu.decode(f, Buffer.from([0xe2, 0x82]), 0, 'utf-8')), attempt(() => icu.decode(f, Buffer.from([0xac]), 1, 'utf-8')),
    attempt(() => icu.decode(f, Buffer.from([0xac]), 1, 'utf-8')));
  // A decoder's state across a fatal error, and big inputs.
  const big = Buffer.from('\u{1F600}x'.repeat(50000));
  const g = icu.getConverter('utf-8', 0);
  console.log('decode big', icu.decode(g, big, 1, 'utf-8').length, icu.decode(icu.getConverter('gb18030', 0), Buffer.alloc(100000, 0x81), 1, 'gb18030').length);
}

// TextDecoder and its errors, through the converters.
for (const encoding of ['utf-16le', 'utf-16be', 'windows-1252', 'gb18030', 'gbk', 'big5', 'shift_jis', 'euc-jp',
  'iso-2022-jp', 'euc-kr', 'iso-8859-2', 'x-user-defined', 'utf-8']) {
  for (const options of [{}, { fatal: true }, { ignoreBOM: true }]) {
    const out = [];
    for (const input of [Buffer.from([0xff, 0xfe, 0x41, 0x00, 0xd8]), Buffer.from([0x82, 0xa0, 0xa4, 0x40, 0xe9]),
      new Uint8Array(0), Buffer.from([0xfe, 0xff, 0x00, 0x42])]) {
      out.push(attempt(() => new TextDecoder(encoding, options).decode(input)));
      out.push(attempt(() => {
        const d = new TextDecoder(encoding, options);
        let s = '';
        for (const b of input) s += d.decode(Uint8Array.of(b), { stream: true });
        return s + d.decode();
      }));
    }
    console.log('TextDecoder', encoding, JSON.stringify(options), out.join(' | '));
  }
}
console.log('TextDecoder labels', ['foo', 'utf-7', 'replacement', 'iso-2022-kr', 'UTF-16', 'unicode-1-1-utf-8'].map(
  (l) => attempt(() => new TextDecoder(l).encoding)).join(' | '));

// getStringWidth.
const strings = ['', 'abc', '\u4e2d\u6587', '\uff21', '\u00b1\u03a9\u2026', 'e\u0301', '\u200b\u200d', '\u00ad', '\x00\x07\x1b',
  '\u{1F600}', '\u{1F468}\u200d\u{1F469}\u200d\u{1F467}', '\u{1F44D}\u{1F3FD}', '\u2764\ufe0f', '\u{1F1EF}\u{1F1F5}',
  '\ud800', '\udc00a', '\u0e01\u0e31', '\u1100\u1161', '\u3000', '\u20dd', '\u{E0001}', 'a\u{1F600}b\u200d\u{1F600}',
  '\u0600', '\u{1F3FB}', '\u231a', '\u2615', '\u{20000}', '\uffff', '\u{10FFFF}'];
for (const s of strings) {
  const w = [];
  for (const amb of [undefined, false, true, 1]) for (const expand of [undefined, true, false, 0])
    w.push(icu.getStringWidth(s, amb, expand));
  console.log('getStringWidth', JSON.stringify(s), w.join(','));
}


// Flags a caller sets that are the converter's own: BOM_SEEN (0x10) keeps a first BOM, UNICODE (0x8) takes one away
// in any encoding; and names that a zero byte ends, as a C string.
const bom = Buffer.from([0xef, 0xbb, 0xbf, 0x61]);
for (const flags of [0, 0x10, 0x8, 0x18, 0x14, 0x2 | 0x10, 0x20, -1, 2 ** 32 + 0x10]) {
  const one = icu.getConverter('utf-8', flags);
  const latin = icu.getConverter('windows-1252', flags);
  console.log('own flags', flags, show(icu.decode(one, bom, 0, 'utf-8')), show(icu.decode(one, bom, 1, 'utf-8')),
    show(icu.decode(one, bom, 1, 'utf-8')), attempt(() => icu.decode(latin, Buffer.from([0xef, 0xbb, 0xbf]), 1, 'x')));
}
console.log('zero byte', typeof icu.getConverter('utf-8\0junk', 0), icu.hasConverter('utf-8\0junk'),
  icu.hasConverter('\0'), show(icu.transcode(Buffer.from('hi'), 'utf8\0x', 'ucs2\0')),
  show(icu.transcode(Buffer.from('hi'), 'UTF-8', 'Latin1')), show(icu.transcode(Buffer.from('hi'), 'binary', 'BASE64')),
  show(icu.transcode(Buffer.from('hi'), 'buffer', 'ucs2')), show(icu.transcode(Buffer.from('hi'), 1, 'ucs2')));
