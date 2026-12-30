'use strict';
// What internalBinding('serdes') and lib/'s v8.Serializer and v8.Deserializer do, for a comparison with Node.js: run by
// both with --expose-internals, and the outputs diffed. The version that V8 writes in a header is shown as VV.
const v8 = require('v8');
const vm = require('vm');
const { internalBinding } = require('internal/test/binding');
const { inspect } = require('util');

const binding = internalBinding('serdes');
const hex = (bytes) => Buffer.from(bytes).toString('hex').replace(/^ff(0f|10)/, 'ffVV');
const show = (name, value) => console.log(name, inspect(value, { depth: 9, breakLength: 160 }).replace(/^ +at .*\n?/gm, '').replace(/<ff (0f|10)/g, '<ff VV'));
const says = (name, fn) => { try { show(name, fn()); } catch (e) { console.log(name, 'throws', e?.constructor?.name, e?.code, e?.message ?? e); } };
// V8's functions have arguments and caller where its API makes them, which N-API's classes have not.
const describe = (object) => Reflect.ownKeys(object).map((k) => { const d = Object.getOwnPropertyDescriptor(object, k); return `${String(k)}:${'value' in d ? typeof d.value : 'accessor'}${d.writable ? 'w' : ''}${d.enumerable ? 'e' : ''}${d.configurable ? 'c' : ''}${typeof d.value === 'function' ? '/' + d.value.name + '/' + d.value.length : ''}`; }).filter((line) => !/^(arguments|caller):/.test(line)).sort();

console.log(describe(binding), Object.keys(binding));
for (const name of ['Serializer', 'Deserializer']) {
  const C = binding[name];
  console.log(name, describe(C), describe(C.prototype), Object.keys(C.prototype), Object.getPrototypeOf(C.prototype) === Object.prototype);
  says(name + ' no new', () => C(Buffer.alloc(1)));
  says(name + ' new', () => Reflect.ownKeys(new C(Buffer.alloc(1))));
  says(name + ' own', () => describe(new C(Buffer.alloc(1))));
  says(name + ' text', () => Object.prototype.toString.call(new C(Buffer.alloc(1))));
  for (const key of Object.keys(C.prototype)) if (typeof C.prototype[key] === 'function') says(`${name}.${key} strange`, () => Reflect.apply(C.prototype[key], {}, []));
}
for (const args of [[], [1], [{}], [new ArrayBuffer(4)], [null], ['text']]) says('source', () => new binding.Deserializer(...args));
for (const view of [new DataView(new ArrayBuffer(3)), new Uint16Array(2), new Float64Array(0), Buffer.from('abc').subarray(1)]) says('source', () => new binding.Deserializer(view).buffer === view);

// Values through and back.
const cyclic = { name: 'self' }; cyclic.self = cyclic;
const sparse = [1, , 3]; sparse.extra = 'x';
const values = {
  undefined: undefined, null: null, true: true, zero: 0, minus: -0, small: -5, big: 1e300, nan: NaN, bigint: 12345678901234567890n, negative: -1n, text: 'abc', latin: 'é', wide: 'жx', empty: '', object: { a: 1, b: { c: [1, 2, { d: 3 }] } },
  sparse, cyclic, date: new Date(5e11), regexp: /a+b/giu, map: new Map([[1, 'a'], ['b', new Set([1, 2])]]), boxed: [Object(1), Object('s'), Object(false), Object(5n)], error: Object.assign(new RangeError('no', { cause: 'why' }), { stack: 'RangeError: no\n  at x' }),
  buffer: new Uint8Array([1, 2, 3]).buffer, typed: new Uint16Array([1, 65535]), view: new DataView(new Uint8Array([9, 8, 7]).buffer, 1, 1), node: Buffer.alloc(4, 'n'), floats: new Float32Array([1.5, -2]), bigs: new BigInt64Array([-1n]), foreign: vm.runInNewContext('({ a: [1, new Date(0)] })'),
};
for (const [name, value] of Object.entries(values)) {
  says('v8.' + name, () => { const bytes = v8.serialize(value); return [hex(bytes), bytes.constructor.name, v8.deserialize(bytes)]; });
  says('raw.' + name, () => { const s = new binding.Serializer(); s.writeHeader(); const wrote = s.writeValue(value); const bytes = s.releaseBuffer(); const d = new binding.Deserializer(bytes); return [wrote, hex(bytes), d.readHeader(), d.getWireFormatVersion() >= 15, d.readValue()]; });
}
for (const [name, value] of Object.entries({ function: () => {}, symbol: Symbol('s'), weak: new WeakMap(), promise: Promise.resolve(), deep: { a: [() => {}] }, proxy: new Proxy({}, {}), getter: { get x() { throw new Error('mine'); } }, shared: new SharedArrayBuffer(4) })) {
  says('bad v8.' + name, () => v8.serialize(value));
  says('bad raw.' + name, () => { const s = new binding.Serializer(); return s.writeValue(value); });
}

// The parts.
const parts = () => {
  const s = new v8.Serializer();
  s.writeHeader();
  for (const n of [0, 1, 127, 128, 2 ** 32 - 1, 2 ** 32, -1, 1.9, '7', NaN, undefined]) s.writeUint32(n);
  s.writeUint64(1, 2); s.writeUint64(2 ** 32 - 1, 2 ** 32 - 1); s.writeUint64(0, 0); s.writeUint64(-1);
  for (const n of [1.5, NaN, -0, Infinity, '3', undefined]) s.writeDouble(n);
  s.writeRawBytes(Buffer.from('raw')); s.writeRawBytes(new Uint16Array([1])); s.writeRawBytes(new DataView(new ArrayBuffer(2)));
  return s.releaseBuffer();
};
says('parts', () => hex(parts()));
says('read parts', () => {
  const d = new v8.Deserializer(parts());
  const out = [d.readHeader()];
  for (let i = 0; i < 11; i++) out.push(d.readUint32());
  for (let i = 0; i < 4; i++) out.push(d.readUint64());
  for (let i = 0; i < 6; i++) out.push(d.readDouble());
  out.push(d.readRawBytes(3).toString(), d.readRawBytes(2), d._readRawBytes(0), d._readRawBytes(2));
  return out;
});
for (const [name, ...args] of [['writeUint32', Symbol('x')], ['writeUint32', 1n], ['writeUint64', 1, Symbol('x')], ['writeDouble', 1n], ['writeRawBytes', 'text'], ['writeRawBytes'], ['writeRawBytes', new ArrayBuffer(1)], ['transferArrayBuffer', 1], ['transferArrayBuffer', 1, {}], ['transferArrayBuffer', 1, new SharedArrayBuffer(1)], ['transferArrayBuffer', Symbol('x'), new ArrayBuffer(1)]]) says('S.' + name, () => new binding.Serializer()[name](...args));
for (const [name, ...args] of [['readHeader'], ['readValue'], ['readUint32'], ['readUint64'], ['readDouble'], ['_readRawBytes', 1], ['_readRawBytes', -1], ['_readRawBytes', NaN], ['_readRawBytes', 0.5], ['_readRawBytes', 2 ** 53], ['_readRawBytes', 1n], ['_readRawBytes'], ['getWireFormatVersion'], ['transferArrayBuffer', 1, {}], ['transferArrayBuffer', 1, 5]]) says('D.' + name, () => new binding.Deserializer(new Uint8Array(0))[name](...args));
for (const bytes of ['', '00', 'ff', 'ff0f', 'ffff', 'ff00', 'ff0c22', 'ff0f2205', 'ff0f6f', 'ff0f41ffffffff0f', '80808080808001', 'ff0f5c00', 'ff0d5c00', 'ff0f5e05']) {
  for (const name of ['readHeader', 'readValue', 'readUint32', 'readUint64']) says(`D ${bytes} ${name}`, () => { const d = new binding.Deserializer(Buffer.from(bytes, 'hex')); if (name === 'readValue') d.readHeader(); return d[name](); });
  says('v8 ' + bytes, () => v8.deserialize(Buffer.from(bytes, 'hex')));
}

// What is given back after a release, and an empty one.
says('empty', () => { const s = new binding.Serializer(); const a = s.releaseBuffer(); s.writeUint32(5); const b = s.releaseBuffer(); return [a, b, s.releaseBuffer(), a.buffer.byteLength, b.buffer.byteLength]; });

// The transfers.
says('transfer', () => {
  const s = new v8.Serializer(); const buffer = new Uint8Array([1, 2]).buffer;
  s.writeHeader(); s.transferArrayBuffer(7, buffer); s.writeValue({ buffer, again: buffer });
  const bytes = s.releaseBuffer(); const other = new ArrayBuffer(3);
  const d = new v8.Deserializer(bytes); d.readHeader(); d.transferArrayBuffer(7, other);
  const back = d.readValue();
  return [hex(bytes), back.buffer === other, back.again === other, buffer.byteLength];
});
says('shared', () => {
  const s = new v8.Serializer(); const shared = new SharedArrayBuffer(2);
  const asked = [];
  s._getSharedArrayBufferId = function(...args) { asked.push(this === s, args.length, args[0] === shared); return 42; };
  s.writeHeader(); s.writeValue(shared);
  const bytes = s.releaseBuffer();
  const d = new v8.Deserializer(bytes); d.readHeader(); d.transferArrayBuffer(42, shared);
  return [asked, hex(bytes), d.readValue() === shared];
});

// The hooks.
for (const [name, make] of Object.entries({
  none: undefined, number: 5, throws() { throw new TypeError('hook'); }, text: (m) => 'said ' + m, error: (m) => new SyntaxError(m), nothing() {},
})) {
  if (typeof make === 'function') says('clone error ' + name, () => { const s = new binding.Serializer(); s._getDataCloneError = make; return s.writeValue(() => {}); });
}
const hosted = new (internalBinding('messaging').MessageChannel)().port1;
for (const [name, hook] of Object.entries({ returns() { this.writeUint32(77); return true; }, false() { return false; }, throws() { throw new Error('mine'); }, number: 5 })) {
  says('write host ' + name, () => { const s = new binding.Serializer(); s._writeHostObject = hook; const wrote = s.writeValue([hosted]); return [wrote, hex(s.releaseBuffer())]; });
}
says('write host none', () => v8.serialize(hosted));
hosted.close();
for (const [name, hook] of Object.entries({ object: () => ({ made: 1 }), function: () => describe, number: () => 1, null: () => null, undefined() {}, throws() { throw new Error('mine'); }, text: 5, reads() { return { id: this.readUint32() }; } })) {
  says('read host ' + name, () => { const d = new binding.Deserializer(Buffer.from('ff0f5c4d', 'hex')); d._readHostObject = hook; d.readHeader(); return d.readValue(); });
}
says('views', () => { const s = new binding.Serializer(); s._setTreatArrayBufferViewsAsHostObjects(true); const seen = []; s._writeHostObject = (v) => { seen.push(v.constructor.name, v.length); }; s.writeValue([new Uint8Array(2), new Uint16Array(1)]); s._setTreatArrayBufferViewsAsHostObjects(false); s.writeValue(new Uint8Array(1)); return [seen, hex(s.releaseBuffer())]; });

class Mine extends v8.Serializer { _writeHostObject(o) { this.writeUint32(9); super._writeHostObject(o); } }
says('default', () => { const s = new v8.DefaultSerializer(); s.writeHeader(); s.writeValue([Buffer.from('x'), new Float64Array([1])]); const d = new v8.DefaultDeserializer(s.releaseBuffer()); d.readHeader(); return d.readValue(); });
says('mine', () => new Mine().writeValue(hosted));
says('live', () => { const bytes = v8.serialize('abc'); const d = new v8.Deserializer(bytes); d.readHeader(); bytes[bytes.length - 1] = 0x7a; return d.readValue(); });
