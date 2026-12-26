'use strict';
// The buffer binding's output, to compare with Node's: its exports, then each function over fixed cases and over
// seeded random ones: slices and writes in every encoding, with indices of every kind; hex and base64 of text that
// is and is not either; atob and btoa; fills, copies, comparisons and searches, forward and back; swaps; isUtf8 and
// isAscii over bytes that nearly are; and Buffer's own methods over it. Random cases print a line for each batch,
// and each case with VERBOSE=1.
// Run with --expose-internals.
const { internalBinding } = require('internal/test/binding');
const b = internalBinding('buffer');
const { Buffer, isUtf8, isAscii, atob, btoa, constants, kMaxLength, kStringMaxLength } = require('buffer');

const out = [];
const log = (...a) => { out.push(a.join(' ')); if (process.env.TRACE === '1') require('fs').writeSync(2, a.join(' ').slice(0, 300) + '\n'); };
const verbose = process.env.VERBOSE === '1';

// A seeded generator, so both runtimes see the same cases.
let seed = 0x9e3779b9;
function random() {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const int = (n) => Math.floor(random() * n);
const pick = (list) => list[int(list.length)];

// Text and bytes shown without the binding's help.
const hexOf = (bytes) => Array.from(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
                                    (x) => x.toString(16).padStart(2, '0')).join('');
const unitsOf = (s) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i).toString(16)).join('.');
const show = (v) => {
  if (typeof v === 'string') return `s${v.length}:${unitsOf(v)}`;
  if (ArrayBuffer.isView(v)) return `v${v.byteLength}:${hexOf(v)}`;
  if (v instanceof ArrayBuffer) return `ab${v.byteLength}`;
  if (Object.is(v, -0)) return '-0';
  return String(v);
};
const attempt = (f, plain = false) => {
  try { const r = f(); return plain ? r : show(r); } catch (e) { return `threw ${e.name} ${e.code ?? ''} ${e.message}`; }
};
function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}
// Many cases under one label: a line for all, or one for each.
function batch(label, count, make) {
  const lines = [];
  for (let i = 0; i < count; i++) lines.push(make(i));
  if (verbose) lines.forEach((line, i) => log(label, i, line));
  else log(label, count, hash(lines.join('\n')));
}

const bytesOf = (n, f = () => int(256)) => { const u = new Uint8Array(n); for (let i = 0; i < n; i++) u[i] = f(); return u; };
function randomString(n, kind) {
  let s = '';
  for (let i = 0; i < n; i++) {
    const k = kind ?? pick(['ascii', 'ascii', 'latin1', 'bmp', 'astral', 'lone']);
    if (k === 'ascii') s += String.fromCharCode(32 + int(95));
    else if (k === 'latin1') s += String.fromCharCode(int(256));
    else if (k === 'bmp') s += String.fromCharCode(pick([0x100, 0x3b1, 0x7ff, 0x800, 0x20ac, 0xd7ff, 0xe000, 0xfffd, 0xffff, 0x13d, 0x141]));
    else if (k === 'astral') s += String.fromCodePoint(pick([0x10000, 0x1f600, 0x10ffff]));
    else s += String.fromCharCode(pick([0xd800, 0xdbff, 0xdc00, 0xdfff]));
  }
  return s;
}

log('exports', Object.keys(b).join(','));
for (const k of Object.keys(b)) {
  log(' ', k, typeof b[k], typeof b[k] === 'function' ? `${b[k].length} ${JSON.stringify(b[k].name)}` : b[k]);
}

// Slices.
const slices = ['asciiSlice', 'base64Slice', 'base64urlSlice', 'latin1Slice', 'hexSlice', 'ucs2Slice', 'utf8Slice'];
const sample = Uint8Array.from([0x68, 0xc3, 0xa9, 0xe2, 0x82, 0xac, 0xf0, 0x9f, 0x98, 0x80, 0xff, 0x00, 0x7f, 0x80, 0xc0, 0xed, 0xa0, 0x80, 0x41]);
const indices = [undefined, 0, 1, 5, 19, 20, -1, 1.9, -0.5, NaN, Infinity, -Infinity, '3', null, true, {}, { valueOf() { return 4; } }, 2 ** 40];
for (const name of slices) {
  log(name, attempt(() => b[name](sample)), attempt(() => b[name](sample, 2)), attempt(() => b[name](sample, 2, 11)));
  log(name, 'empty', attempt(() => b[name](new Uint8Array(0))), attempt(() => b[name](new Uint8Array(0), 5, 9)),
      attempt(() => b[name](sample, 7, 7)), attempt(() => b[name](sample, 9, 3)));
  log(name, 'views', attempt(() => b[name](new Uint16Array([0x6869, 0xd83d, 0xde00]))),
      attempt(() => b[name](new DataView(sample.buffer, 3, 7))), attempt(() => b[name](sample.subarray(1, 6), 1, 4)),
      attempt(() => b[name](new Float64Array([1.5]))));
  for (const index of indices) {
    log(name, 'start', show(index), attempt(() => b[name](sample, index)), 'end', attempt(() => b[name](sample, 1, index)));
  }
  log(name, 'throwing index', attempt(() => b[name](sample, { valueOf() { throw new RangeError('start'); } })),
      attempt(() => b[name](sample, 0, { valueOf() { throw new RangeError('end'); } })),
      attempt(() => b[name](sample, 1n)), attempt(() => b[name](sample, Symbol('x'))));
  for (const bad of [undefined, null, 1, 'x', {}, [], new ArrayBuffer(4)]) log(name, 'not a view', attempt(() => b[name](bad)));
  batch(`${name} random`, 300, () => {
    const bytes = bytesOf(int(40), pick([() => int(256), () => int(128), () => pick([0xe2, 0x82, 0xac, 0xf0, 0x9f, 0x98, 0x80, 0x41, 0xc3, 0xa9, 0xed, 0xa0, 0xbf])]));
    const start = pick([undefined, int(45)]);
    const end = pick([undefined, int(45)]);
    return attempt(() => b[name](bytes, start, end));
  });
}

// Writes.
const writes = ['base64Write', 'base64urlWrite', 'hexWrite', 'ucs2Write', 'asciiWriteStatic', 'latin1WriteStatic', 'utf8WriteStatic'];
// The static writers' offsets past the end are in the misuse test.
const past = (name, size, offset) => name.endsWith('Static') && !(Number(offset ?? 0) <= size);
const written = (name, text, size, ...rest) => past(name, size, typeof rest[0] === 'object' && rest[0] !== null ? 0 : rest[0]) ? 'skipped' : attempt(() => {
  const room = new Uint8Array(size).fill(0x2e);
  const n = b[name](room, text, ...rest);
  return `${n}:${hexOf(room)}`;
}, true);
const texts = ['', 'a', 'hello', 'h\u00e9llo', '\u20ac\u20ac', '\u{1f600}x', '\ud800', 'a\udc00b', '\ud83d', 'aGVsbG8=', 'aGVsbG8', 'aGV sbG8', 'aGVs\nbG8=', 'a-_b+/c',
  'YQ==YQ==', '=', '====', 'Y', 'YQ', 'YQ=', 'YWI', 'YWJj', '68656c6c6f', '6865zz', '686', 'ABCDEF', 'abcdef01', '\u013d\u0141', '4\u01346', 'a\u0000b', ' '];
for (const name of writes) {
  for (const text of texts) {
    log(name, show(text), written(name, text, 12), written(name, text, 12, 3), written(name, text, 12, 3, 4), written(name, text, 3));
  }
  for (const index of indices) {
    log(name, 'offset', show(index), written(name, 'YWJjZGVm', 12, index), 'length', written(name, 'YWJjZGVm', 12, 2, index));
  }
  log(name, 'edges', written(name, 'abcd', 0), written(name, 'abcd', 4, 4), written(name, 'abcd', 4, 5), written(name, 'abcd', 4, 0, 0),
      written(name, '\u20ac', 2), written(name, '\u{1f600}', 3), written(name, 'ab', 1));
  log(name, 'views', attempt(() => { const v = new Uint16Array(4); return `${b[name](v, 'abcdabcd', 1)}:${hexOf(v)}`; }),
      attempt(() => { const v = new DataView(new ArrayBuffer(6), 1, 4); return `${b[name](v, 'abcdabcd')}:${hexOf(v)}`; }));
  for (const bad of [undefined, null, 1, {}, [], new ArrayBuffer(4), 'x']) log(name, 'not a view', attempt(() => b[name](bad, 'x')));
  for (const bad of [undefined, null, 1, {}, [], new Uint8Array(2), Symbol('s')]) log(name, 'not a string', attempt(() => b[name](new Uint8Array(4), bad)));
  batch(`${name} random`, 500, () => {
    const digits = name.startsWith('hex') ? '0123456789abcdefABCDEF' : 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/-_';
    const junk = ['=', '=', ' ', '\n', '\t', '\r', '\f', 'g', '.', '\u00e9', '\u013d', '\u0141', '\u0431', '\ud83d\ude00', '\u0000', '%'];
    let text = '';
    if (name.includes('64') || name.startsWith('hex')) {
      const n = int(30);
      for (let i = 0; i < n; i++) text += random() < 0.85 ? digits[int(digits.length)] : pick(junk);
      if (random() < 0.3) text += pick(['=', '==', '===', ' =', '= =', '=\n']);
    } else {
      text = randomString(int(12));
    }
    return `${show(text)} ${written(name, text, int(28), pick([undefined, int(6)]), pick([undefined, int(24)]))}`;
  });
}

// byteLengthUtf8, atob, btoa.
for (const text of texts) log('byteLengthUtf8', show(text), attempt(() => b.byteLengthUtf8(text)));
batch('byteLengthUtf8 random', 300, () => { const text = randomString(int(20)); return `${show(text)} ${b.byteLengthUtf8(text)}`; });
for (const text of [...texts, 'YWJj ', ' YWJj', 'YW Jj', 'YWJj=', 'YWJjZA==', 'YWJjZA=', 'YWJjZA', 'YWJjZGU=', 'YWJjZGU', 'YR==', 'YWK=', 'Y Q = =', 'YQ=\n=', 'YQ==\f', '\tYQ', 'YQ=== ', 'YWJjZ', 'YWJj====', 'Y=', 'Y==', 'YWJ\u00e9', 'YWJ\u0141', '\u00a0YQ', 'YQ\u000b']) {
  log('atob', show(text), attempt(() => b.atob(text)), 'btoa', attempt(() => b.btoa(text)));
}
batch('atob random', 1500, () => {
  const digits = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let text = '';
  const n = int(14);
  for (let i = 0; i < n; i++) text += random() < 0.9 ? digits[int(64)] : pick(['=', ' ', '\n', '\t', '\r', '\f', '-', '_', '\u00e9', '\u0141', '\u000b', '.']);
  text += pick(['', '', '=', '==', '===', ' ', '= ', '= =', ' ==']);
  return `${show(text)} ${attempt(() => b.atob(text))}`;
});
batch('btoa random', 400, () => { const text = randomString(int(12), pick(['ascii', 'latin1', 'latin1', undefined])); return `${show(text)} ${attempt(() => b.btoa(text))}`; });
for (const bad of [undefined, null, 1, {}, new Uint8Array(2)]) log('atob not a string', attempt(() => b.atob(bad)), attempt(() => b.btoa(bad)));

// Fills.
const filled = (value, start, end, encoding, size = 10) => attempt(() => {
  const room = new Uint8Array(size).fill(0x2e);
  const r = b.fill(room, value, start, end, encoding);
  return `${show(r)}:${hexOf(room)}`;
}, true);
for (const value of [0, 65, 256 + 66, -1, 3.7, NaN, '1', null, undefined, true, {}, { valueOf() { return 67; } }, 'ab', '', 'abc', '\u20ac', '\u{1f600}', '\ud800',
  new Uint8Array([1, 2, 3]), new Uint8Array(0), new Uint16Array([0x0102, 0x0304]), new DataView(new ArrayBuffer(2))]) {
  log('fill', show(value), filled(value, 0, 10), filled(value, 2, 7), filled(value, 4, 4), filled(value, 7, 2), filled(value, 0, 11), filled(value, 9, 10));
}
for (const encoding of [undefined, 'utf8', 'UTF-8', 'utf-8', 'ucs2', 'UCS-2', 'utf16le', 'UTF-16LE', 'latin1', 'binary', 'Binary', 'ascii', 'ASCII', 'hex', 'HEX', 'base64', 'BASE64', 'base64url', 'buffer', 'nope', '', 1, null, 'utf8\u0000x', 'hex\u0000']) {
  log('fill encoding', show(encoding), filled('abcd', 0, 10, encoding), filled('6\u00e9', 1, 9, encoding), filled('YWI=', 0, 7, encoding), filled('zz', 0, 4, encoding), filled('\u20ac', 0, 5, encoding));
}
for (const index of indices) log('fill', 'start', show(index), filled(7, index, 8), 'end', filled(7, 1, index));
log('fill overlap', attempt(() => { const room = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]); b.fill(room, room.subarray(0, 3), 1, 8); return hexOf(room); }),
    attempt(() => { const room = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]); b.fill(room, room.subarray(2, 6), 0, 8); return hexOf(room); }));
for (const bad of [undefined, null, 1, 'x', {}, new ArrayBuffer(4)]) log('fill not a view', attempt(() => b.fill(bad, 1, 0, 1)));
batch('fill random', 400, () => {
  const value = pick([() => int(300), () => randomString(int(5)), () => bytesOf(int(5)), () => pick(['6162', 'YWJj', 'zz', ''])])();
  return `${show(value)} ${filled(value, int(12), int(14), pick([undefined, 'utf8', 'ucs2', 'latin1', 'ascii', 'hex', 'base64', 'base64url']), 12)}`;
});

// Copies.
const copied = (targetStart, sourceStart, count) => attempt(() => {
  const source = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]);
  const target = new Uint8Array(8);
  return `${b.copy(source, target, targetStart, sourceStart, count)}:${hexOf(target)}`;
});
log('copy', copied(0, 0, 8), copied(2, 1, 3), copied(8, 8, 0), copied(0, 0, 0), copied(7, 0, 1));
log('copy overlap', attempt(() => { const v = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]); b.copy(v, v, 2, 0, 6); return hexOf(v); }),
    attempt(() => { const v = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]); b.copy(v, v, 0, 2, 6); return hexOf(v); }),
    attempt(() => { const v = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]); b.copy(v.subarray(1), v, 0, 0, 7); return hexOf(v); }));
log('copy views', attempt(() => { const t = new Uint16Array(3); b.copy(new Uint8Array([1, 2, 3]), t, 1, 0, 3); return hexOf(t); }),
    attempt(() => { const t = new DataView(new ArrayBuffer(4)); b.copy(new Float32Array([1]), t, 0, 0, 4); return hexOf(t); }));
const arrayCopied = (make, ...rest) => attempt(() => {
  const source = make(8);
  new Uint8Array(source).set([1, 2, 3, 4, 5, 6, 7, 8]);
  const target = make(8);
  const r = b.copyArrayBuffer(target, rest[0], source, rest[1], rest[2]);
  return `${show(r)}:${hexOf(new Uint8Array(target))}`;
});
for (const make of [(n) => new ArrayBuffer(n), (n) => new SharedArrayBuffer(n)]) {
  log('copyArrayBuffer', arrayCopied(make, 0, 0, 8), arrayCopied(make, 3, 1, 4), arrayCopied(make, 8, 8, 0), arrayCopied(make, 0, 7, 1));
}
log('copyArrayBuffer same', attempt(() => { const ab = new ArrayBuffer(8); const v = new Uint8Array(ab); v.set([1, 2, 3, 4, 5, 6, 7, 8]); b.copyArrayBuffer(ab, 4, ab, 0, 4); return hexOf(v); }));

// createUnsafeArrayBuffer.
for (const size of [0, 1, 8192, 65537, 1.9, 2 ** 20]) {
  log('createUnsafeArrayBuffer', size, attempt(() => { const ab = b.createUnsafeArrayBuffer(size); return `${ab.constructor.name} ${ab.byteLength} ${ab.resizable} ${ab.detached}`; }));
}
log('createUnsafeArrayBuffer counts', attempt(() => b.createUnsafeArrayBuffer()), attempt(() => b.createUnsafeArrayBuffer(1, 2)));
log('distinct', b.createUnsafeArrayBuffer(4) !== b.createUnsafeArrayBuffer(4));

// Comparisons.
const pairs = [[[], []], [[1], []], [[], [1]], [[1, 2, 3], [1, 2, 3]], [[1, 2, 3], [1, 2, 4]], [[1, 2, 4], [1, 2, 3]], [[1, 2], [1, 2, 3]], [[255], [1]], [[1], [255]], [[0, 255], [0, 128]]];
for (const [x, y] of pairs) {
  log('compare', x.join('.'), y.join('.'), attempt(() => b.compare(Uint8Array.from(x), Uint8Array.from(y))),
      attempt(() => b.compareOffset(Uint8Array.from(x), Uint8Array.from(y), 0, 0, y.length, x.length)));
}
log('compare views', attempt(() => b.compare(new Uint16Array([1, 2]), new DataView(new ArrayBuffer(4)))), attempt(() => b.compare(new Int8Array([-1]), new Uint8Array([255]))));
const left = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]);
const right = Uint8Array.from([9, 9, 3, 4, 5, 6, 0, 0]);
for (const args of [[2, 2, 6, 6], [2, 2, 8, 8], [0, 0, 8, 8], [2, 2, 2, 2], [2, 3, 6, 6], [8, 8, 8, 8], [2, 2, 6, 4], [2, 2, 4, 6], [0, 9, 8, 9], [9, 0, 9, 8], [2, 2], [2, 2, undefined, 6], [undefined, undefined, 3, 3], [1.9, '2', 6.1, 6]]) {
  log('compareOffset', args.map(show).join(','), attempt(() => b.compareOffset(left, right, ...args)));
}
for (const index of indices) {
  log('compareOffset', 'index', show(index), attempt(() => b.compareOffset(left, right, index, 0, 8, 8)), attempt(() => b.compareOffset(left, right, 0, index, 8, 8)),
      attempt(() => b.compareOffset(left, right, 0, 0, index, 8)), attempt(() => b.compareOffset(left, right, 0, 0, 8, index)));
}
for (const bad of [undefined, null, 1, 'x', {}, new ArrayBuffer(4)]) {
  log('compare not a view', attempt(() => b.compare(bad, left)), attempt(() => b.compare(left, bad)), attempt(() => b.compareOffset(bad, left)), attempt(() => b.compareOffset(left, bad)));
}
batch('compare random', 400, () => {
  const x = bytesOf(int(6), () => int(3));
  const y = bytesOf(int(6), () => int(3));
  return `${hexOf(x)} ${hexOf(y)} ${b.compare(x, y)} ${attempt(() => b.compareOffset(x, y, int(y.length + 1), int(x.length + 1), y.length, x.length))}`;
});

// Searches.
const encodings = { ascii: 0, utf8: 1, base64: 2, ucs2: 3, latin1: 4, hex: 5, buffer: 6, base64url: 7 };
const hay = Uint8Array.from(Array.from('abcabcab\u00e9cabc', (c) => c.charCodeAt(0)));
const offsets = [0, 1, 3, 7, 12, 13, 14, 100, -1, -3, -13, -14, -100, 1.9, -1.9, NaN, Infinity, -Infinity, 2 ** 31, -(2 ** 31), 2 ** 53, -0];
for (const offset of offsets) {
  log('indexOfNumber', show(offset), b.indexOfNumber(hay, 99, offset, true), b.indexOfNumber(hay, 99, offset, false), b.indexOfNumber(hay, 120, offset, true),
      b.indexOfNumber(hay, 120, offset, false), b.indexOfNumber(hay, 0x163, offset, true), b.indexOfNumber(new Uint8Array(0), 1, offset, true));
  for (const [name, code] of [['utf8', 1], ['latin1', 4], ['ucs2', 3]]) {
    log('indexOfString', name, show(offset), ...['abc', 'c', '', 'zz', 'abcabcab\u00e9cabcd', '\u00e9', 'ab\u00e9'].flatMap((needle) =>
      [attempt(() => b.indexOfString(hay, needle, offset, code, true)), attempt(() => b.indexOfString(hay, needle, offset, code, false))]));
    log('indexOfBuffer', name, show(offset), ...[[97, 98, 99], [99], [], [122, 122], [98, 99, 97, 98], [97]].flatMap((needle) =>
      [attempt(() => b.indexOfBuffer(hay, Uint8Array.from(needle), offset, code, true)), attempt(() => b.indexOfBuffer(hay, Uint8Array.from(needle), offset, code, false))]));
  }
}
const wide = new Uint8Array(new Uint16Array([0x61, 0x3b1, 0x62, 0x3b1, 0x62, 0xd83d, 0xde00, 0x62]).buffer);
for (const offset of [0, 1, 2, 3, 6, 15, 16, -1, -2, -4, -16, -17]) {
  log('ucs2', show(offset), ...['\u03b1b', 'b', '\u{1f600}', '\ud83d', 'a\u03b1b\u03b1b\u{1f600}b', 'q'].flatMap((needle) =>
    [b.indexOfString(wide, needle, offset, 3, true), b.indexOfString(wide, needle, offset, 3, false)]),
      ...[[0x62, 0], [0xb1, 3], [0x62], [0x62, 0, 0xb1], [0, 0xb1]].flatMap((needle) =>
        [b.indexOfBuffer(wide, Uint8Array.from(needle), offset, 3, true), b.indexOfBuffer(wide, Uint8Array.from(needle), offset, 3, false),
         b.indexOfBuffer(wide.subarray(0, 15), Uint8Array.from(needle), offset, 3, true), b.indexOfString(wide.subarray(0, 15), 'b', offset, 3, false)]));
}
for (const [name, code] of Object.entries(encodings)) {
  log('indexOf encoding', name, attempt(() => b.indexOfString(hay, 'abc', 1, code, true)), attempt(() => b.indexOfString(hay, '', 5, code, true)),
      attempt(() => b.indexOfString(hay, 'YWJj', 0, code, false)), attempt(() => b.indexOfBuffer(hay, Uint8Array.from([97, 98, 99]), 1, code, true)),
      attempt(() => b.indexOfBuffer(hay, new Uint8Array(0), 4, code, false)));
}
// Strings with lone surrogates are searched for in UTF-8 in the misuse test.
log('indexOf utf8', b.indexOfString(Buffer.from('a\u20acb\u{1f600}c'), '\u20ac', 0, 1, true), b.indexOfString(Buffer.from('a\u20acb\u{1f600}c'), '\u{1f600}c', 0, 1, true),
    b.indexOfString(Buffer.from('a\ufffdb'), '\ufffd', 0, 1, true), b.indexOfString(Buffer.from('a\ufffdb'), '\ufffdb', 0, 1, false));
log('indexOf views', b.indexOfNumber(new Uint16Array([0x100, 0x302]), 3, 0, true), b.indexOfBuffer(new DataView(hay.buffer), new Uint16Array([0x6261]), 0, 1, true),
    b.indexOfString(new DataView(hay.buffer, 3), 'abc', 0, 1, true));
for (const bad of [undefined, null, 1, 'x', {}, new ArrayBuffer(4)]) {
  log('indexOf not a view', attempt(() => b.indexOfNumber(bad, 1, 0, true)), attempt(() => b.indexOfString(bad, 'a', 0, 1, true)), attempt(() => b.indexOfBuffer(bad, hay, 0, 1, true)));
}
batch('indexOf random', 1500, () => {
  const letters = () => 97 + int(3);
  const h = bytesOf(int(24), letters);
  const needle = bytesOf(int(4), letters);
  const text = String.fromCharCode(...needle);
  const offset = int(60) - 30;
  const code = pick([1, 3, 4]);
  return `${hexOf(h)} ${hexOf(needle)} ${offset} ${code} ${b.indexOfBuffer(h, needle, offset, code, true)} ${b.indexOfBuffer(h, needle, offset, code, false)} ` +
    `${b.indexOfString(h, text, offset, pick([1, 4]), true)} ${b.indexOfString(h, text, offset, pick([1, 4]), false)} ` +
    `${b.indexOfNumber(h, 97 + int(4), offset, true)} ${b.indexOfNumber(h, 97 + int(4), offset, false)}`;
});

// Swaps.
for (const [name, size] of [['swap16', 2], ['swap32', 4], ['swap64', 8]]) {
  log(name, attempt(() => b[name](Uint8Array.from({ length: size * 3 }, (_, i) => i + 1))), attempt(() => b[name](new Uint8Array(0))),
      attempt(() => b[name](new Uint16Array([0x0102, 0x0304, 0x0506, 0x0708]))), attempt(() => { const v = new Uint8Array(size); return b[name](v) === v; }));
  for (const bad of [undefined, null, 1, 'x', {}, new ArrayBuffer(8)]) log(name, 'not a view', attempt(() => b[name](bad)));
}

// isUtf8 and isAscii.
const sequences = [[], [0x41], [0x7f], [0x80], [0xc2, 0x80], [0xc2], [0xc1, 0x80], [0xc0, 0x80], [0xdf, 0xbf], [0xe0, 0xa0, 0x80], [0xe0, 0x9f, 0xbf], [0xe0, 0xa0],
  [0xed, 0x9f, 0xbf], [0xed, 0xa0, 0x80], [0xee, 0x80, 0x80], [0xef, 0xbf, 0xbf], [0xf0, 0x90, 0x80, 0x80], [0xf0, 0x8f, 0xbf, 0xbf], [0xf4, 0x8f, 0xbf, 0xbf],
  [0xf4, 0x90, 0x80, 0x80], [0xf5, 0x80, 0x80, 0x80], [0xf0, 0x9f, 0x98], [0xff], [0xfe], [0x41, 0xc3, 0xa9, 0x42], [0x41, 0xc3, 0x28], [0xe2, 0x82, 0xac, 0xe2, 0x82], [0xc3, 0xa9, 0x80]];
for (const bytes of sequences) {
  const padded = Uint8Array.from([...new Array(9).fill(0x61), ...bytes, ...new Array(9).fill(0x62)]);
  log('isUtf8', bytes.map((x) => x.toString(16)).join('.'), b.isUtf8(Uint8Array.from(bytes)), b.isUtf8(padded), b.isAscii(Uint8Array.from(bytes)), b.isAscii(padded));
}
log('isUtf8 kinds', b.isUtf8(new ArrayBuffer(3)), b.isUtf8(new SharedArrayBuffer(3)), b.isUtf8(new Uint16Array([0x80c2])), b.isUtf8(new Uint16Array([0xc280])),
    b.isAscii(new ArrayBuffer(3)), b.isAscii(new SharedArrayBuffer(3)), b.isAscii(new Float32Array([1])), b.isUtf8(new Uint8Array(new SharedArrayBuffer(2))));
{
  const gone = new ArrayBuffer(4);
  const view = new Uint8Array(gone);
  structuredClone(gone, { transfer: [gone] });
  log('detached', attempt(() => b.isUtf8(gone)), attempt(() => b.isUtf8(view)), attempt(() => b.isAscii(gone)), attempt(() => b.isAscii(view)),
      attempt(() => b.utf8Slice(view)), attempt(() => b.hexSlice(view, 0, 2)), attempt(() => b.utf8WriteStatic(view, 'ab')), attempt(() => b.fill(view, 1, 0, 0)),
      attempt(() => b.compare(view, view)), attempt(() => b.indexOfNumber(view, 1, 0, true)), attempt(() => b.swap16(view) === view), attempt(() => b.copy(view, view, 0, 0, 0)));
}
batch('isUtf8 random', 2000, () => {
  const bytes = bytesOf(int(12), pick([() => int(256), () => pick([0x41, 0xc2, 0xa9, 0xe0, 0xa0, 0x80, 0xed, 0x9f, 0xbf, 0xf0, 0x90, 0xf4, 0x8f, 0xe2, 0x82, 0xac])]));
  return `${hexOf(bytes)} ${b.isUtf8(bytes)} ${b.isAscii(bytes)}`;
});

// Buffer over the binding.
log('constants', constants.MAX_LENGTH, constants.MAX_STRING_LENGTH, kMaxLength, kStringMaxLength);
const names = ['utf8', 'utf-8', 'ucs2', 'ucs-2', 'utf16le', 'utf-16le', 'latin1', 'binary', 'ascii', 'hex', 'base64', 'base64url'];
for (const name of names) {
  for (const text of ['', 'hello', 'h\u00e9llo w\u00f6rld', '\u20ac\u{1f600}', 'aGVsbG8gd29ybGQ=', '68656c6c6f', '\ud800x']) {
    log('Buffer', name, show(text), attempt(() => Buffer.from(text, name)), attempt(() => Buffer.from(text, name).toString(name)), attempt(() => Buffer.byteLength(text, name)),
        attempt(() => { const buf = Buffer.alloc(8, 0x2e); return `${buf.write(text, 1, name)}:${hexOf(buf)}`; }),
        attempt(() => Buffer.alloc(7, text, name)), ...(text.isWellFormed() || !name.startsWith('utf') || name.startsWith('utf16') || name.startsWith('utf-16')
          ? [attempt(() => Buffer.from('xxhelloxx').indexOf(text, 1, name)), attempt(() => Buffer.from('xxhelloxx').lastIndexOf(text, -2, name))] : []));
  }
}
batch('Buffer round trips', 400, () => {
  const text = randomString(int(16));
  const name = pick(names);
  const buf = Buffer.from(text, name);
  return `${name} ${show(text)} ${hexOf(buf)} ${show(buf.toString(name))} ${Buffer.byteLength(text, name)} ${show(buf.toString('utf8', 1, 9))} ${text.slice(1, 3).isWellFormed() ? buf.includes(text.slice(1, 3), 0, name) : ''}`;
});
{
  const buf = Buffer.from('the quick brown fox jumps over the lazy dog');
  log('methods', buf.indexOf('the'), buf.lastIndexOf('the'), buf.indexOf('the', 1), buf.lastIndexOf('the', 30), buf.indexOf(Buffer.from('fox')), buf.indexOf(0x71), buf.includes('cat'),
      buf.indexOf(''), buf.lastIndexOf(''), buf.indexOf('', 50), buf.lastIndexOf('', -50), buf.indexOf('dog', -3), buf.indexOf('dog', -2), buf.indexOf('the', NaN), buf.lastIndexOf('the', NaN));
  log('methods', buf.compare(Buffer.from('the')), Buffer.compare(Buffer.from('a'), Buffer.from('b')), buf.equals(Buffer.from(buf)), buf.compare(buf, 4, 9, 4, 9), buf.compare(Buffer.from('quick'), 0, 5, 4, 9),
      attempt(() => buf.compare(buf, 0, 100)), attempt(() => buf.compare(buf, -1)));
  log('methods', show(Buffer.from(buf).fill('ab', 3, 9)), show(Buffer.from(buf).fill(0x21, 40)), show(Buffer.alloc(5).fill('\u20ac')), show(Buffer.alloc(5, 'abc')),
      attempt(() => Buffer.alloc(4).fill('zz', 'hex')), attempt(() => Buffer.alloc(4).fill('a', 5)), show(Buffer.alloc(6, Buffer.from([1, 2]))), show(Buffer.alloc(3, '')), attempt(() => Buffer.alloc(3, new Uint8Array(0))));
  const target = Buffer.alloc(10, 0x2e);
  log('methods', buf.copy(target, 2, 4, 9), show(target), buf.copy(target, 8), show(target), attempt(() => buf.copy(target, 11)), show(Buffer.concat([buf.subarray(0, 3), buf.subarray(40)])),
      show(Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]).swap16()), show(Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]).swap32()), show(Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]).swap64()),
      attempt(() => Buffer.from([1, 2, 3]).swap16()), attempt(() => Buffer.from([1, 2, 3, 4, 5, 6]).swap32()), attempt(() => Buffer.from([1, 2, 3, 4]).swap64()));
  log('methods', isUtf8(buf), isAscii(buf), isUtf8(Buffer.from([0xff])), isAscii(Buffer.from('\u00e9')), isUtf8(new ArrayBuffer(2)), attempt(() => isUtf8('x')), attempt(() => isAscii(1)),
      show(atob('aGVsbG8=')), show(btoa('hello')), attempt(() => atob('a')), attempt(() => atob('a*bc')), attempt(() => btoa('\u20ac')), show(atob(' aG Vs\nbG8 ')), attempt(() => atob()), show(atob(null)), show(btoa(undefined)));
  log('methods', show(buf.toString('hex', 4, 9)), show(buf.toString('base64', 4, 9)), show(buf.toString('base64url', 4, 10)), show(buf.toString('ucs2', 4, 9)), show(buf.toString('latin1', 40)),
      show(buf.toString('ascii', -5, 3)), show(buf.toString('utf8', 100)), show(buf.toString(undefined, 3, 2)), show(Buffer.from([0xe2, 0x82]).toString()), show(Buffer.from([0xf0, 0x9f, 0x98]).toString()),
      show(Buffer.from([0xc3, 0xa9, 0xff, 0x41]).toString('ascii')), show(buf.hexSlice(1, 3)), show(buf.latin1Slice()), show(buf.utf8Slice(4, 9)), buf.utf8Write('XY', 1), buf.asciiWrite('Z', 0), buf.latin1Write('\u00e9', 3), show(buf.subarray(0, 5)));
  log('alloc', Buffer.allocUnsafe(10).length, Buffer.allocUnsafeSlow(10).length, Buffer.alloc(10).every((x) => x === 0), Buffer.allocUnsafe(0).length, Buffer.allocUnsafe(9000).length,
      Buffer.from('abc').buffer === Buffer.from('abd').buffer, Buffer.allocUnsafeSlow(4).buffer.byteLength, Object.getPrototypeOf(Buffer.allocUnsafe(1)) === Buffer.prototype,
      attempt(() => Buffer.allocUnsafe(-1)), attempt(() => Buffer.alloc(kMaxLength + 1)));
}

console.log(out.join('\n'));
