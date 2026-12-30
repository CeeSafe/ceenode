// internalBinding('util'), for Node and for the port: its shape, and what each function gives for values of every kind.
// Run with --expose-internals --no-warnings.
'use strict';
const { inspect } = require('util');
const vm = require('vm');
const fs = require('fs');
const net = require('net');
const { internalBinding } = require('internal/test/binding');
const util = internalBinding('util');
const line = (...a) => fs.writeSync(1, a.map((v) => (typeof v === 'string' ? v : inspect(v, { depth: 3, compact: 9, breakLength: Infinity, showHidden: false }))).join(' ') + '\n');
const attempt = (fn) => { try { return fn(); } catch (e) { return `${e?.name}: ${e?.message} ${e?.code}`; } };

line('#', Reflect.ownKeys(util).join(' '));
for (const [key, d] of Object.entries(Object.getOwnPropertyDescriptors(util))) line(key, d.writable, d.enumerable, d.configurable, typeof d.value, typeof d.value === 'function' ? `${d.value.name || key} ${d.value.length}` : '');
line(Object.entries(util.constants).join(' '), Object.getPrototypeOf(util.constants) === Object.prototype);
const { privateSymbols } = util;
line(Reflect.ownKeys(privateSymbols).join(' '), Object.getPrototypeOf(privateSymbols) === Object.prototype, Object.values(privateSymbols).map((s) => `${typeof s} ${s.description}`).join(' '));
{
  const o = {};
  o[privateSymbols.arrow_message_private_symbol] = 5;
  const p = new Proxy({}, { get() { throw new Error('trap'); }, set() { throw new Error('trap'); } });
  line('private', attempt(() => { p[privateSymbols.decorated_private_symbol] = 1; }));
  line('private', Reflect.ownKeys(o), o[privateSymbols.arrow_message_private_symbol], p[privateSymbols.decorated_private_symbol], Object.keys(internalBinding('symbols')).join(' '));
}
const toggle = util.shouldAbortOnUncaughtToggle;
line(toggle, toggle.buffer.byteLength, toggle.byteOffset);
process.setUncaughtExceptionCaptureCallback(() => {});
line(toggle);
process.setUncaughtExceptionCaptureCallback(null);
line(toggle);

class Point { constructor() { this.x = 1; } }
class Sub extends Point {}
const revoked = Proxy.revocable({}, {}); revoked.revoke();
const other = vm.createContext({});
const settled = Promise.resolve(7);
const refused = Promise.reject(Object.assign(new Error('no'), { stack: 'refusal' })); refused.catch(() => {});
const objects = {
  plain: { a: 1, 2: 'b', [Symbol('s')]: 3, get g() { throw new Error('getter'); } }, array: Object.assign([1, 2], { more: 1, '-1': 2, 4294967294: 3, 4294967295: 4 }), nothing: Object.create(null), under: Object.create({ inherited: 1 }), point: new Point(), sub: new Sub(),
  bare: Object.setPrototypeOf(new Point(), null), hidden: Object.defineProperties({}, { h: { value: 1 }, w: { value: 2, writable: true }, e: { value: 3, enumerable: true }, c: { value: 4, configurable: true } }),
  fn: function named() {}, arrow: () => {}, klass: Point, map: new Map([[1, { a: 1 }], ['k', 2]]), set: new Set([1, 'two']), weakMap: new WeakMap([[process, 5]]), weakSet: new WeakSet([process]),
  mapEntries: new Map([[1, 2], [3, 4]]).entries(), mapKeys: new Map([[1, 2]]).keys(), mapValues: new Map([[1, 2]]).values(), setValues: new Set([9]).values(), setEntries: new Set([9]).entries(), arrayValues: [1].values(),
  proxy: new Proxy({ t: 1 }, { ownKeys() { throw new Error('ownKeys'); } }), quiet: new Proxy([1, 2], {}), called: new Proxy(function f() {}, {}), nested: new Proxy(new Proxy({ deep: 1 }, {}), {}), revoked: revoked.proxy,
  settled, refused, waiting: new Promise(() => {}), elsewhere: vm.runInContext('Promise.resolve([1])', other), foreign: vm.runInContext('new (class Far { constructor() { this.y = 2 } })', other),
  buffer: Buffer.from('ab'), bytes: Object.assign(new Uint8Array(3), { name: 1 }), view: new DataView(new ArrayBuffer(2)), big: new BigInt64Array(1), text: Object('abc'), date: new Date(0), error: Object.assign(new RangeError('r'), { stack: 'its stack' }), regexp: /x/g,
  args: (function() { return arguments; })(1, 2), generator: (function*() {})(), asyncFn: async () => {}, module: undefined, socket: new net.Socket(), sym: Object(Symbol('q')),
};
delete objects.module;
const primitives = [undefined, null, 0, 1.5, 'text', Symbol('x'), 5n, true, NaN];
const { constants } = util;
const brief = (v) => (Array.isArray(v) && v.length > 40 ? `${v.length} of them` : v);
for (const [name, value] of Object.entries(objects)) {
  line('##', name);
  line(attempt(() => util.getConstructorName(value)));
  for (const filter of [constants.ALL_PROPERTIES, constants.ONLY_ENUMERABLE, constants.ONLY_WRITABLE, constants.ONLY_CONFIGURABLE, constants.SKIP_STRINGS, constants.SKIP_SYMBOLS, 18]) line(filter, attempt(() => brief(util.getOwnNonIndexProperties(value, filter))));
  const parts = (r) => (r === undefined ? r : `${Array.isArray(r)} ${r.length} ${typeof r[0]} ${r[1] === undefined ? '' : inspect(r[1], { depth: 0 })}`);
  line('promise', attempt(() => parts(util.getPromiseDetails(value))));
  const target = util.getProxyDetails(value);
  line('proxy', target === undefined ? target : `${target.length} ${typeof target[0]} ${typeof target[1]} ${util.getProxyDetails(value, false) === target[0]} ${util.getProxyDetails(value, true).length} ${util.getProxyDetails(value, undefined) === target[0]}`);
  line('entries', attempt(() => { const e = util.previewEntries(value); return name.startsWith('weak') ? e.length : e; }), attempt(() => { const e = util.previewEntries(value, true); return e && [e[0].length, e[1]]; }));
  line('hasBuffer', ArrayBuffer.isView(value) ? util.arrayBufferViewHasBuffer(value) : '-');
}
for (const value of primitives) line('primitive', value, util.getPromiseDetails(value), util.getProxyDetails(value), util.getProxyDetails(value, true), util.previewEntries(value), util.previewEntries(value, true));
line('small', util.arrayBufferViewHasBuffer(new Uint8Array(8)), util.arrayBufferViewHasBuffer(new Uint8Array(new ArrayBuffer(8))), util.arrayBufferViewHasBuffer(new Uint8Array(1000)), (() => { const v = new Uint8Array(8); void v.buffer; return util.arrayBufferViewHasBuffer(v); })());

// Frames.
const here = (s) => String(s).replaceAll(__filename, 'FILE').replaceAll('24.13.2', '24.13.1');
// Without the names V8 makes up for lib/'s functions, which its versions do not agree on.
const sites = (n) => util.getCallSites(n).map((s) => { if (s.scriptName.startsWith('node:') || s.functionName === 'eval') s.functionName = ''; return s; });
function outer(n) { return (function inner() { return sites(n); })(); }
for (const n of [1, 2, 3, 200]) {
  const found = outer(n);
  line('sites', n, found.length, found.map((s) => `${Object.getPrototypeOf(s)} ${Object.keys(s)} ${s.functionName} ${typeof s.scriptId} ${/^\d+$/.test(s.scriptId)} ${here(s.scriptName)}:${s.lineNumber}:${s.columnNumber}:${s.column}`).slice(0, 5).join('|'));
}
line('sites', vm.runInThisContext('(f) => f(3)', { filename: 'named.js', lineOffset: 10, columnOffset: 5 })(sites).map((s) => `${s.functionName}@${here(s.scriptName)}:${s.lineNumber}:${s.column}`).join(' '));
line('sites', vm.runInThisContext('(f) => f(3)\n//# sourceURL=said.js')(sites).map((s) => `${s.functionName}@${here(s.scriptName)}:${s.lineNumber}:${s.column}`).join(' '));
line('sites', eval('((f) => f(3))')(sites).map((s) => `${s.functionName}@${here(s.scriptName)}:${s.lineNumber}:${s.column}`).join(' '));
line('sites', [sites].map((f) => new Function('f', 'return f(4)')(f))[0].map((s) => `@${here(s.scriptName)}:${s.lineNumber}:${s.column}`).join(' '));
line('sites', require('util').getCallSites(2).map((s) => `@${here(s.scriptName)}:${s.lineNumber}:${s.column}`).join(' '));
const located = () => util.getCallerLocation();
line('caller', here(located()), here((function deeper() { return located(); })()), here(vm.runInThisContext('(f) => f()', { filename: 'named.js', lineOffset: 3 })(located)), here(vm.runInThisContext('(f) => f()\n//# sourceURL=said.js')(located)), here(eval('((f) => f())')(located)));
queueMicrotask(() => { line('caller', util.getCallerLocation()); });
for (const file of ['/a/node_modules/b.js', '/node_modules/x', 'C:\\p\\node_modules\\q.js', '/a/node_modules', 'node_modules/x.js', '/my_node_modules/x', '/a\\node_modules/b', 'node:made', '', 'plain.js']) {
  const call = vm.runInThisContext('(f, ...a) => f(...a)', { filename: file });
  line('inside', file, [[], [0], [1], [2], [-1], [1.5], ['x'], [100]].map((a) => attempt(() => call(util.isInsideNodeModules, ...a))).join(' '));
  line('nested', vm.runInThisContext('(call, f, ...a) => call(f, ...a)', { filename: '/z/node_modules/z.js' })(call, util.isInsideNodeModules, 5), call(call, util.isInsideNodeModules));
}

// Properties that wait to be asked for.
{
  const target = {};
  util.defineLazyProperties(target, 'internal/util/colors', ['blue', 'shouldColorize', 'missing']);
  util.defineLazyProperties(target, 'internal/util/types', ['isDate'], false);
  util.defineLazyProperties(target, 'internal/blob', ['Blob'], true);
  line('lazy', Object.keys(target), Reflect.ownKeys(target), 'blue' in target);
  for (const key of Reflect.ownKeys(target)) { const d = Object.getOwnPropertyDescriptor(target, key); line(key, d.writable, d.enumerable, d.configurable, typeof d.value, 'get' in d); }
  target.blue = 5; line(target.blue, target.Blob === Blob, delete target.missing, target.missing, 'missing' in target);
  util.defineLazyProperties(target, 'internal/none/such', ['gone', 'blue']);
  line(attempt(() => target.gone), attempt(() => target.gone), attempt(() => target.blue)); target.gone = 1; line(target.gone);
  line(attempt(() => util.defineLazyProperties(Object.freeze({}), 'util', ['inspect'])), attempt(() => util.defineLazyProperties(new Proxy({}, {}), 'util', ['inspect'])));
  line(attempt(() => util.defineLazyProperties(target, 'util', []) === undefined));
  const under = Object.create(target); util.defineLazyProperties(target, 'util', ['format']); line(typeof under.format, Object.hasOwn(under, 'format'));
  for (const name of ['Blob', 'TextEncoder', 'crypto', 'fetch', 'localStorage', 'CompressionStream']) { const d = Object.getOwnPropertyDescriptor(globalThis, name); line(name, d && [d.writable, d.enumerable, d.configurable, 'value' in d]); }
}

for (const text of ['', 'A=1\nB = two # c\nexport C="x\\ny"\n', '__proto__=1\nb=2\n1=one\n0=zero\n', "Q='a\nb'\nQ=again\n", 'é=ü\n', 'NUL\0KEY=v\0w\n', '=x\nNO\n']) { const r = util.parseEnv(text); line('env', JSON.stringify(Object.entries(r)), Object.getPrototypeOf(r) === Object.prototype); }
for (const value of [0, 1, 8, 1.9, -0.5, '16', null, undefined, NaN, -1, Infinity, -Infinity, 2 ** 53, 2 ** 53 - 1, 2 ** 50, 2 ** 63, 2 ** 70, {}, { valueOf() { return 3; } }, { valueOf() { throw new Error('valueOf'); } }, Symbol('s'), 4n]) {
  line('shared', typeof value === 'object' ? 'object' : value, attempt(() => { const b = util.constructSharedArrayBuffer(value); return `${b instanceof SharedArrayBuffer} ${b.byteLength} ${new Uint8Array(b).every((x) => x === 0)}`; }));
}
{
  const fd = fs.openSync(__filename); const nul = fs.openSync('/dev/null');
  line('fd', util.guessHandleType(fd), util.guessHandleType(nul), util.guessHandleType(99999), util.guessHandleType('99999'), util.guessHandleType(2 ** 32 + fd) === util.guessHandleType(fd), attempt(() => util.guessHandleType(Symbol('s'))));
  const server = net.createServer().listen(0, () => {
    const pipe = net.createServer().listen('/tmp/ceenode-util.sock', () => {
      const udp = require('dgram').createSocket('udp4').bind(0, () => {
        line('fd', util.guessHandleType(server._handle.fd), util.guessHandleType(pipe._handle.fd), util.guessHandleType(udp[require('internal/dgram').kStateSymbol].handle.fd));
        server.close(); pipe.close(); udp.close();
      });
    });
  });
}
const start = process.hrtime.bigint(); util.sleep(30); const took = Number(process.hrtime.bigint() - start) / 1e6; line('slept', took >= 29, took < 500, util.sleep(0));
{
  const external = internalBinding('js_stream') && new net.Socket();
  void external;
  const crypto = internalBinding('crypto');
  const context = require('tls').createSecureContext().context;
  line('external', typeof context._external, attempt(() => typeof util.getExternalValue(context._external)), context._external === undefined ? '' : util.getExternalValue(context._external) > 0n, !!crypto);
}
line('globals', Object.getOwnPropertyNames(globalThis).sort().join(' '));
line('inspect', inspect(new Proxy({ a: 1 }, {}), { showProxy: true }), inspect(settled), inspect(new Map([[1, 2]]).entries()), inspect(new WeakSet([{}]), { showHidden: true }), inspect(new (class A extends Map {})([[1, 2]])));
