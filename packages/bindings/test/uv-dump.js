'use strict';
// Prints what internalBinding('uv') does, for a diff between Node and Edge.js: its shape, every constant, errname and
// getErrorMessage over every code and the arguments Node takes without stopping, getErrorMap, the public APIs over
// them, and errname's deprecation warning, in child processes with each way of asking for it. Run with
// --expose-internals.
const { internalBinding } = require('internal/test/binding');
const util = require('util');
const fs = require('fs');
const { spawnSync } = require('child_process');
const { Worker } = require('worker_threads');
const uv = internalBinding('uv');

const out = (...a) => console.log(a.map((x) => typeof x === 'string' ? x : JSON.stringify(x)).join(' '));
class Thrown { constructor(e) { this.text = `${e?.constructor?.name} ${e?.code}: ${e?.message}`; } }
const attempt = (fn) => { try { return fn(); } catch (e) { return new Thrown(e); } };
const shown = (x) => x instanceof Thrown ? x.text : x;

out('-- shape');
out('keys', Object.keys(uv).length, Object.keys(uv).filter((k) => !k.startsWith('UV_')), Object.keys(uv)[0],
  Object.keys(uv).at(-1));
for (const k of Object.getOwnPropertyNames(uv)) {
  const d = Object.getOwnPropertyDescriptor(uv, k);
  const v = d.value;
  out(k, typeof v, d.writable, d.enumerable, d.configurable, typeof v === 'function' ? [v.name, v.length] : v);
}
// Node's binding objects come from a template, so V8 words these errors with another name for the object.
const errorClass = (fn) => { try { fn(); return 'none'; } catch (e) { return e.constructor.name; } };
for (const k of Object.keys(uv).filter((x) => x.startsWith('UV_')).slice(0, 3)) {
  const before = uv[k];
  out('assign', k, errorClass(() => { uv[k] = 1; }), uv[k] === before, errorClass(() => delete uv[k]),
    uv[k] === before, errorClass(() => Object.defineProperty(uv, k, { value: 1 })));
}

out('-- errname and getErrorMessage');
const codes = Object.keys(uv).filter((k) => k.startsWith('UV_')).map((k) => uv[k]);
for (const code of codes) out('code', code, uv.errname(code), uv.getErrorMessage(code));
for (const code of [-1.9, -0.5 - 1, -9999, -2147483648, -2147483649, 2147483648, 4294967295, -1e300, NaN, Infinity,
  -Infinity, undefined, -4096, -3015, -3999, -1e-300 - 1]) {
  out('value', String(code), uv.errname(code), uv.getErrorMessage(code));
}
out('this', uv.errname.call(null, -2), uv.getErrorMessage.call(42, -2), uv.errname.call(uv, -4058));
out('extra args', uv.errname(-2, 5, 'x'), uv.getErrorMessage(-13, {}));
out('new', typeof attempt(() => new uv.errname(-2)), typeof attempt(() => new uv.getErrorMessage(-2)));

out('-- getErrorMap');
const map = uv.getErrorMap();
out('map', Object.prototype.toString.call(map), map instanceof Map, map.size, map === uv.getErrorMap());
for (const [code, entry] of map) {
  out('entry', code, entry, Array.isArray(entry), entry.length, Object.getOwnPropertyNames(entry),
    Object.getOwnPropertyDescriptor(entry, 0));
}
out('keys equal constants', JSON.stringify([...map.keys()]) === JSON.stringify(codes));
const realSet = Map.prototype.set;
const RealMap = globalThis.Map;
let setterCalls = 0;
Map.prototype.set = function() { setterCalls++; return realSet.apply(this, arguments); };
const patchedSet = uv.getErrorMap();
Map.prototype.set = realSet;
globalThis.Map = class Fake extends RealMap {};
const patchedClass = uv.getErrorMap();
globalThis.Map = RealMap;
Object.defineProperty(Array.prototype, '0', { set() { setterCalls += 100; }, configurable: true });
const patchedArray = uv.getErrorMap();
delete Array.prototype[0];
out('patched', setterCalls, patchedSet.size, patchedClass.constructor.name, patchedClass.size,
  patchedArray.get(-2));

out('-- the public API');
out('getSystemErrorName', [-1, -2, -13, -4058, -3008, -9999].map((c) => util.getSystemErrorName(c)));
out('getSystemErrorMessage', [-1, -2, -9999].map((c) => shown(attempt(() => util.getSystemErrorMessage(c)))));
out('bad codes', [0, 1, -1.5, 'x', NaN].map((c) => shown(attempt(() => util.getSystemErrorName(c)))));
out('getSystemErrorMap', util.getSystemErrorMap().size, util.getSystemErrorMap().get(-2));
const fsError = attempt(() => fs.readFileSync('/no/such/file'));
out('fs error', fsError.text);
const raw = (() => { try { fs.readFileSync('/no/such/file'); } catch (e) { return e; } })();
out('fs error props', raw.code, raw.errno, raw.syscall, raw.path, Object.keys(raw));
fs.readFile('/no/such/dir/x', (e) => out('async fs error', e.code, e.errno, e.message));
const { UV_EOF, UV_EINVAL } = uv;
out('destructured', UV_EOF, UV_EINVAL);
out('uvException', (() => {
  const { UVException } = require('internal/errors');
  const e = new UVException({ errno: -13, syscall: 'open', path: '/x', dest: '/y' });
  return [e.message, e.code, e.errno];
})());
out('process.binding', typeof process.binding('uv').errname, process.binding('uv').UV_ENOENT);

out('-- deprecation');
const script = `
  const warnings = [];
  process.on('warning', (w) => warnings.push(w.name + ' ' + w.code + ' ' + w.message));
  const uv = process.env.VIA_INTERNAL ? require('internal/test/binding').internalBinding('uv') : process.binding('uv');
  let first; try { first = uv.errname(-1); } catch (e) { first = 'threw ' + e.name + ' ' + e.code; }
  const second = uv.errname(-2);
  const message = uv.getErrorMessage(-2);
  setImmediate(() => console.log(JSON.stringify([first, second, message, warnings])));
`;
for (const [label, args, env] of [
  ['none', [], {}],
  ['flag', ['--pending-deprecation'], {}],
  ['env', [], { NODE_PENDING_DEPRECATION: '1' }],
  ['env 0', [], { NODE_PENDING_DEPRECATION: '0' }],
  ['NODE_OPTIONS', [], { NODE_OPTIONS: '--pending-deprecation' }],
  ['no-deprecation', ['--pending-deprecation', '--no-deprecation'], {}],
  ['throw-deprecation', ['--pending-deprecation', '--throw-deprecation', '--expose-internals', '--no-warnings'],
    { VIA_INTERNAL: '1' }],
  ['no-pending', ['--no-pending-deprecation'], { NODE_PENDING_DEPRECATION: '1' }],
]) {
  const r = spawnSync(process.execPath, [...args, '-e', script], {
    env: { ...process.env, NODE_PENDING_DEPRECATION: undefined, NODE_OPTIONS: undefined, ...env },
    encoding: 'utf8',
  });
  const lines = r.stdout.split('\n').filter((l) => l.startsWith('['));
  out('deprecation', label, r.status, lines.join(' '), r.stderr.split('\n').filter((l) => l.startsWith('DeprecationWarning')));
}
const inWorker = `
  const { Worker } = require('worker_threads');
  const warnings = [];
  process.on('warning', (w) => warnings.push('main ' + w.code));
  process.binding('uv').errname(-1);
  const w = new Worker(\`
    const { parentPort } = require('worker_threads');
    const codes = [];
    process.on('warning', (w) => codes.push(w.code));
    process.binding('uv').errname(-1); process.binding('uv').errname(-2);
    setImmediate(() => parentPort.postMessage(codes));
  \`, { eval: true });
  w.on('message', (m) => setImmediate(() => console.log(JSON.stringify([warnings, m]))));
`;
const inWorkerRun = spawnSync(process.execPath, ['--pending-deprecation', '-e', inWorker], { encoding: 'utf8' });
out('deprecation in a worker', inWorkerRun.status, inWorkerRun.stdout.trim());
const w = new Worker(`
  const { parentPort } = require('worker_threads');
  const warnings = [];
  process.on('warning', (w) => warnings.push(w.code));
  const uv = process.binding('uv');
  uv.errname(-1); uv.errname(-1);
  setImmediate(() => parentPort.postMessage(warnings));
`, { eval: true, execArgv: [] });
w.on('message', (m) => out('worker warnings', m));
