// What `string_decoder` gives, as JSON, to compare builds of Edge.js, and Node, with each other: every way to cut short
// inputs in two and three, and random ones, with the state after each write.
//   node --expose-internals string-decoder-dump.js
'use strict';
const { createHash } = require('node:crypto');
const { StringDecoder } = require('node:string_decoder');
const b = require('internal/test/binding').internalBinding('string_decoder');
const encodings = ['utf8', 'utf16le', 'latin1', 'ascii', 'base64', 'base64url', 'hex'];
const units = (s) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i).toString(16)).join(' ');
const state = (d) => [d.lastNeed, d.lastTotal, d.lastNeed || d.lastTotal ? d.lastChar.toString('hex', 0, d.lastTotal - d.lastNeed) : ''];
const run = (encoding, parts) => {
  const d = new StringDecoder(encoding), out = [];
  for (const p of parts) { const s = d.write(p); out.push([units(s), ...state(d)]); }
  out.push(units(d.end()), state(d), units(d.write(Buffer.from('ab')) + d.end()));
  return out;
};
const out = { keys: Object.keys(b).sort(), encodings: [...b.encodings].sort(), constants: Object.entries(b).filter(([, v]) => typeof v === 'number').sort() };

const inputs = ['', '61', 'c3a9', 'e282ac', 'f09f9880', '61e282ac62', 'e282', 'e28261', 'e2', 'f09f98', 'f09f9861', 'f09f', 'f0', 'c3', 'c361', '80', '8080', '80808080', '8080808080',
  'e08080', 'eda080', 'edbfbf', 'f0808080', 'f4908080', 'f5808080', 'c080', 'c0', 'ff', 'fffe', 'f8888080', 'e2e282ac', 'f0e282ac', 'e282f09f9880', 'c3c3a9', 'e28280ac', 'efbbbf61', 'efbbbf',
  '3dd8', '3dd84ddc', '61003dd84ddc6200', '00dc', '3dd83dd8', '610062', '4ddc3dd8', '010203', '0102030405', 'fbefbe', 'fbef', 'fb', '7f80ff'];
out.cuts = {};
for (const encoding of encodings) for (const hex of inputs) {
  const x = Buffer.from(hex, 'hex'), all = [run(encoding, [x])];
  for (let i = 0; i <= x.length; i++) for (let j = i; j <= x.length; j++) all.push(run(encoding, [x.subarray(0, i), x.subarray(i, j), x.subarray(j)]));
  out.cuts[`${encoding} ${hex}`] = [all[0], createHash('sha256').update(JSON.stringify(all)).digest('hex')];
}

// Random bytes, most of them from the edges of UTF-8 and UTF-16, in random pieces.
let seed = 12345;
const random = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >>> 8) % n; };
const edges = [0x00, 0x41, 0x7f, 0x80, 0x8f, 0x90, 0x9f, 0xa0, 0xbf, 0xc0, 0xc2, 0xdf, 0xe0, 0xe2, 0xed, 0xef, 0xf0, 0xf1, 0xf4, 0xf5, 0xff, 0xd8, 0xdb, 0xdc];
for (const encoding of encodings) {
  const hash = createHash('sha256');
  for (let i = 0; i < 20000; i++) {
    const x = Buffer.from(Array.from({ length: random(24) }, () => (random(8) ? edges[random(edges.length)] : random(256))));
    const parts = [];
    for (let at = 0; at < x.length;) { const n = random(7); parts.push(x.subarray(at, at + n)); at += n; }
    hash.update(JSON.stringify(run(encoding, parts)));
  }
  out[`random ${encoding}`] = hash.digest('hex');
}

// Every kind of view, on part of its buffer; and longer text.
const whole = new Uint8Array(32).map((_, i) => 0x41 + i).buffer, shared = new SharedArrayBuffer(8);
new Uint8Array(shared).set([0xe2, 0x82, 0xac, 0x61, 0xf0, 0x9f, 0x98, 0x80]);
const views = [new Uint8Array(whole, 3, 5), new Uint16Array(whole, 2, 3), new Float64Array(whole, 8, 1), new BigInt64Array(whole, 16, 2), new DataView(whole, 5, 7), new Uint8ClampedArray(whole, 1, 1),
  new Uint8Array(shared), new DataView(shared, 1), new Uint8Array(0), new DataView(whole, 32)];
out.views = encodings.map((e) => views.map((v) => units(new StringDecoder(e).write(v))));
const text = Buffer.from('añ€😀'.repeat(20000));
out.long = encodings.map((e) => { const d = new StringDecoder(e); let s = ''; for (let i = 0; i < text.length; i += 4093) s += d.write(text.subarray(i, i + 4093)); s += d.end(); return [e, s.length, createHash('sha256').update(s, 'utf16le').digest('hex')]; });
process.stdout.write(JSON.stringify(out, null, 1) + '\n');
