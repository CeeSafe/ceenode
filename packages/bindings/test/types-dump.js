// What internalBinding('types') says of values of every kind, and of those that pretend to be of one, for a comparison
// with Node's: run by both with --expose-internals --no-warnings, the output is the same.
'use strict';
const { internalBinding } = require('internal/test/binding');
const { types } = require('util');
const vm = require('vm');
const binding = internalBinding('types');

console.log(Object.keys(binding).join(), Object.values(binding).every((method) => method.length === 0));
const tagged = (tag, proto = null) => Object.create(proto, { [Symbol.toStringTag]: { value: tag } });
const throwing = new Proxy({}, new Proxy({}, { get() { throw new Error('trap'); } }));
const values = {
  undefined: undefined, null: null, true: true, one: 1, text: 'x', symbol: Symbol('s'), bigint: 1n, object: {}, bare: Object.create(null), array: [],
  'arguments': (function() { return arguments; })(1), 'strict arguments': (function() { 'use strict'; return arguments; })(), // eslint-disable-line
  function: function() {}, arrow: () => {}, class: class {}, method: { m() {} }.m, bound: (async () => {}).bind(null),
  async: async function() {}, 'async arrow': async () => {}, generator: function*() {}, 'async generator': async function*() {},
  'generator object': (function*() {})(), 'async generator object': (async function*() {})(),
  boolean: Object(true), number: Object(1), string: Object('x'), 'symbol object': Object(Symbol('s')), 'bigint object': Object(1n),
  date: new Date(0), 'no date': new Date(NaN), regexp: /x/, 'regexp proto': RegExp.prototype, 'date proto': Date.prototype, 'error proto': Error.prototype,
  error: new Error('x'), type: new TypeError('x'), aggregate: new AggregateError([]), dom: new DOMException('x'), sub: new (class extends Error {})(), 'made error': Object.create(Error.prototype),
  promise: Promise.resolve(), thenable: { then() {} }, 'sub promise': new (class extends Promise {})(() => {}), 'made promise': Object.create(Promise.prototype),
  map: new Map(), set: new Set(), weakmap: new WeakMap(), weakset: new WeakSet(), weakref: new WeakRef({}),
  'map iterator': new Map()[Symbol.iterator](), 'map keys': new Map().keys(), 'set iterator': new Set().values(), 'set entries': new Set().entries(), 'array iterator': [].values(),
  buffer: new ArrayBuffer(1), shared: new SharedArrayBuffer(1), resizable: new ArrayBuffer(1, { maxByteLength: 2 }), view: new DataView(new ArrayBuffer(1)), bytes: new Uint8Array(1), node: Buffer.alloc(1), floats: new Float64Array(1),
  proxy: new Proxy({}, {}), 'proxy of a date': new Proxy(new Date(0), {}), 'proxy of a function': new Proxy(async () => {}, {}), throwing, revoked: (() => { const { proxy, revoke } = Proxy.revocable({}, {}); revoke(); return proxy; })(),
  global: globalThis, math: Math, json: JSON, atomics: Atomics, intl: new Intl.NumberFormat(), wasm: new WebAssembly.Memory({ initial: 1 }).buffer, module: new WebAssembly.Module(Buffer.from('0061736d01000000', 'hex')),
  'other date': vm.runInNewContext('new Date(0)'), 'other error': vm.runInNewContext('new RangeError("x")'), 'other async': vm.runInNewContext('(async () => {})'), 'other map': vm.runInNewContext('new Map()'), 'other arguments': vm.runInNewContext('(function() { return arguments })()'),
};
for (const tag of ['Date', 'Map', 'Set', 'Arguments', 'AsyncFunction', 'GeneratorFunction', 'Generator', 'Promise', 'Module', 'SharedArrayBuffer', 'WeakMap', 'Error', 'RegExp', 'Boolean']) values[`tagged ${tag}`] = tagged(tag);
values['untagged map'] = Object.defineProperty(new Map(), Symbol.toStringTag, { value: 'Object' });
values['untagged async'] = Object.defineProperty(async () => {}, Symbol.toStringTag, { get() { throw new Error('tag'); } });
values['date without its prototype'] = Object.setPrototypeOf(new Date(0), null);
values['regexp without its prototype'] = Object.setPrototypeOf(/x/, null);
values['boxed without its prototype'] = Object.setPrototypeOf(Object('x'), null);

function show() { for (const [name, value] of Object.entries(values)) console.log(`${name}: ${Object.keys(binding).filter((key) => binding[key](value)).join(' ')}`); }
show();
console.log('public', Object.keys(types).sort().join());
console.log('none', Object.keys(binding).filter((key) => binding[key]()).join(), Object.keys(binding).map((key) => typeof Reflect.apply(binding[key], undefined, [])).every((type) => type === 'boolean'));
// What the prototypes say no more does not matter.
for (const Class of [Boolean, Number, String, Symbol, BigInt]) Class.prototype.valueOf = () => { throw new Error('valueOf'); };
Object.defineProperty(RegExp.prototype, 'source', { get() { throw new Error('source'); } });
Object.prototype.toString = () => '[object Date]';
console.log('changed');
show();
import('fs').then((namespace) => console.log('namespace', Object.keys(binding).filter((key) => binding[key](namespace)).join()));
