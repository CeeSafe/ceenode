'use strict';
// Prints what internalBinding('spawn_sync') does, for a diff between Node and Edge.js: its shape; spawn() over every
// option, called directly and through child_process.spawnSync(), execSync() and execFileSync(); the order in which
// it reads the options, and what a getter that throws or spawns does; input and output of every size and kind;
// exit codes, signals, timeouts, maxBuffer and the errors libuv gives; and the same in a Worker. Run with
// --expose-internals. Nothing here is one of the cases where Node stops the process.
const { internalBinding } = require('internal/test/binding');
const cp = require('child_process');
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { Worker } = require('worker_threads');
const binding = internalBinding('spawn_sync');

const out = (...a) => console.log(a.map((x) => typeof x === 'string' ? x : JSON.stringify(x)).join(' '));
const attempt = (fn) => {
  try { return fn(); } catch (e) { return `threw ${e?.constructor?.name} ${e?.code}: ${e?.message}`; }
};
const digest = (b) => crypto.createHash('sha256').update(b).digest('hex').slice(0, 16);
const bytes = (b) => {
  if (b === null || b === undefined) return b;
  if (typeof b === 'string') return b.length > 60 ? `string ${b.length} ${digest(b)}` : b;
  return `${Buffer.isBuffer(b) ? 'Buffer' : Object.prototype.toString.call(b)} ${b.length} ` +
    (b.length > 60 ? digest(b) : JSON.stringify(b.toString('latin1')));
};
// A result of the binding: its keys in order, and what each holds.
const raw = (r) => {
  if (typeof r === 'string') return r;
  return [Object.keys(r), r.error, r.status, r.signal, r.output && r.output.map(bytes),
    typeof r.pid, r.pid > 0, Object.getPrototypeOf(r) === Object.prototype];
};
// A result of child_process.spawnSync.
const pub = (r) => {
  if (typeof r === 'string') return r;
  const e = r.error;
  return [Object.keys(r), e && [e.constructor.name, e.code, e.errno, e.syscall, e.path, e.spawnargs, e.message],
    r.status, r.signal, r.output && r.output.map(bytes), bytes(r.stdout), bytes(r.stderr), typeof r.pid, r.pid > 0];
};
const sh = (script, options = {}) => cp.spawnSync('/bin/sh', ['-c', script], options);
const direct = (options) => attempt(() => binding.spawn(options));
const base = (extra = {}) => ({
  file: '/bin/sh', args: ['sh', '-c', 'echo out; echo err >&2'],
  stdio: [{ type: 'pipe', readable: true, writable: false },
          { type: 'pipe', readable: false, writable: true },
          { type: 'pipe', readable: false, writable: true }],
  ...extra,
});

out('-- shape');
out('keys', Object.keys(binding), typeof binding.spawn, binding.spawn.name, binding.spawn.length);
out('descriptor', Object.getOwnPropertyDescriptor(binding, 'spawn').writable,
  Object.getOwnPropertyDescriptor(binding, 'spawn').enumerable,
  Object.getOwnPropertyDescriptor(binding, 'spawn').configurable);

out('-- the binding directly');
out('plain', raw(direct(base())));
out('no stdio pipes', raw(direct(base({ stdio: [{ type: 'ignore' }, { type: 'ignore' }, { type: 'ignore' }] }))));
out('one fd', raw(direct(base({ stdio: [{ type: 'ignore' }] }))));
out('inherit', raw(direct(base({ args: ['sh', '-c', 'true'], stdio: [{ type: 'inherit', fd: 0 }, { type: 'pipe', writable: true }] }))));
for (const options of [undefined, null, 5, 'x', true]) out('options', String(options), raw(direct(options)));
out('function options', raw(direct(Object.assign(() => {}, base()))));
out('array options', raw(direct(Object.assign([], base()))));
for (const args of [undefined, null, 'sh', 5, {}, { length: 1, 0: 'sh' }]) {
  out('args', String(args), raw(direct(base({ args }))));
}
out('args coerced', raw(direct(base({ file: '/bin/echo', args: ['echo', 1, true, null, undefined, { toString() { return 'obj'; } }, 1.5, -0] }))));
out('args symbol', raw(direct(base({ file: '/bin/echo', args: ['echo', Symbol('s')] }))));
out('args toString throws', raw(direct(base({ file: '/bin/echo', args: ['echo', { toString() { throw new Error('ts'); } }] }))));
out('args holes', raw(direct(base({ file: '/bin/echo', args: ['echo', , 'x'] })))); // eslint-disable-line no-sparse-arrays
out('args unicode', raw(direct(base({ file: '/bin/echo', args: ['echo', 'héllo', '日本', '😀', 'a\u0000b'] }))));
out('args lone surrogate', raw(direct(base({ file: '/bin/echo', args: ['echo', '\ud800', 'x\udfffy'] }))));
out('args empty', raw(direct(base({ file: '/bin/echo', args: [] }))));
for (const file of [undefined, null, 5, '', '/nonexistent/x', '/', 'sh', { toString() { return '/bin/echo'; } }]) {
  out('file', String(file), raw(direct(base({ file, args: ['x', 'y'] }))));
}
out('file symbol', raw(direct(base({ file: Symbol('f') }))));
for (const cwd of [undefined, null, '/', '/tmp', '/nonexistent', '', 5, os.tmpdir()]) {
  out('cwd', String(cwd), raw(direct(base({ args: ['sh', '-c', 'pwd'], cwd }))));
}
for (const envPairs of [undefined, null, [], ['A=1', 'B=2'], ['A'], 'A=1', 5, [1, { toString() { return 'C=3'; } }]]) {
  out('envPairs', JSON.stringify(envPairs), raw(direct(base({ args: ['sh', '-c', 'env | sort | grep -v "^_=\\|^PWD=\\|^SHLVL="'], envPairs }))));
}
for (const value of [undefined, null, 1.5, '1', -0, 2 ** 31, NaN, {}, true]) {
  out('uid', String(value), raw(direct(base({ uid: value }))));
  out('gid', String(value), raw(direct(base({ gid: value }))));
}
out('uid self', raw(direct(base({ uid: process.getuid(), gid: process.getgid(), args: ['sh', '-c', 'id -u; id -g'] }))));
for (const detached of [undefined, 0, 1, 'x', {}]) {
  out('detached', String(detached), raw(direct(base({ detached, args: ['sh', '-c', 'ps -o pgid= -p $$ | tr -d " " | grep -c "^$$\\$"'] }))));
}
out('windows flags', raw(direct(base({ windowsHide: true, windowsVerbatimArguments: 1 }))));
for (const timeout of [undefined, null, 0, -1, 1.9, NaN, Infinity, -Infinity, '10', {}, 2 ** 64]) {
  out('timeout', String(timeout), raw(direct(base({ timeout, args: ['sh', '-c', 'sleep 0.3; echo slept'] }))));
}
for (const maxBuffer of [undefined, null, 0, -1, 3, NaN, Infinity, '10', {}]) {
  out('maxBuffer', String(maxBuffer), raw(direct(base({ maxBuffer }))));
}
for (const killSignal of [undefined, null, 9, 2, 15, '9', {}]) {
  out('killSignal', String(killSignal), raw(direct(base({ killSignal, timeout: 50, args: ['sh', '-c', 'exec sleep 5'] }))));
}
for (const killSignal of [0, -1, 999, 1.5e10, NaN, 9.9]) {
  out('killSignal bad', String(killSignal), raw(direct(base({ killSignal, timeout: 50, args: ['sh', '-c', 'exec sleep 5'] }))));
}

out('-- stdio');
for (const stdio of [undefined, null, 5, 'pipe', {}, [5], [null], [{ type: 'ignore' }, 'x']]) {
  out('stdio', String(stdio), raw(direct(base({ stdio }))));
}
out('stdio function entries', raw(direct(base({ stdio: [Object.assign(() => {}, { type: 'ignore' }), Object.assign(() => {}, { type: 'pipe', writable: true })] }))));
out('pipe truthiness', raw(direct(base({ args: ['sh', '-c', 'cat; echo done'], stdio: [{ type: 'pipe', readable: 'yes', writable: 0, input: Buffer.from('in') }, { type: 'pipe', readable: 0, writable: {} }] }))));
for (const input of [undefined, null, Buffer.from('buf'), new Uint8Array([104, 105]), new Uint16Array([0x6968]),
  new DataView(new Uint8Array([100, 118]).buffer), new Float64Array([1]), Buffer.alloc(0), new ArrayBuffer(2), 'str', 5, {}, []]) {
  const name = input === null || input === undefined ? String(input) : input.constructor.name;
  out('input', name, raw(direct(base({ args: ['sh', '-c', 'od -An -tx1 | tr -s " "'], stdio: [{ type: 'pipe', readable: true, input }, { type: 'pipe', writable: true }] }))));
}
const view = new Uint8Array(new Uint8Array([1, 2, 3, 4, 5, 6]).buffer, 2, 3);
out('input of a part', raw(direct(base({ args: ['sh', '-c', 'od -An -tx1'], stdio: [{ type: 'pipe', readable: true, input: view }, { type: 'pipe', writable: true }] }))));
out('input not readable', raw(direct(base({ args: ['sh', '-c', 'echo x'], stdio: [{ type: 'pipe', readable: false, writable: true, input: 'bad' }, { type: 'pipe', writable: true }] }))));
out('fd input', raw(direct(base({ args: ['sh', '-c', 'cat <&3'], stdio: [{ type: 'ignore' }, { type: 'pipe', writable: true }, { type: 'ignore' }, { type: 'pipe', readable: true, input: Buffer.from('three') }] }))));
out('fd output', raw(direct(base({ args: ['sh', '-c', 'echo four >&4; echo one'], stdio: [{ type: 'ignore' }, { type: 'pipe', writable: true }, { type: 'ignore' }, { type: 'ignore' }, { type: 'pipe', writable: true }] }))));
out('both ways', raw(direct(base({ args: ['sh', '-c', 'cat'], stdio: [{ type: 'pipe', readable: true, writable: true, input: Buffer.from('rw') }, { type: 'pipe', writable: true }] }))));
for (const fd of [1, 2, '2', 2.7, -1, 99, NaN, { valueOf() { return 2; } }, undefined]) {
  out('inherit fd', String(fd), raw(direct(base({ args: ['sh', '-c', 'true'], stdio: [{ type: 'ignore' }, { type: 'inherit', fd }, { type: 'fd', fd }] }))));
}
out('fd valueOf throws', raw(direct(base({ stdio: [{ type: 'fd', fd: { valueOf() { throw new Error('vo'); } } }] }))));
out('fd symbol', raw(direct(base({ stdio: [{ type: 'fd', fd: Symbol('s') }] }))));

out('-- the order of reads, and getters');
const seen = [];
const watched = (target, label) => new Proxy(target, {
  get(t, key, receiver) { seen.push(`${label}.${String(key)}`); return Reflect.get(t, key, receiver); },
});
const traced = watched(base({
  cwd: '/', envPairs: ['A=1'], uid: process.getuid(), gid: process.getgid(), detached: false, timeout: 1000,
  maxBuffer: 1e6, killSignal: 15,
  stdio: [watched({ type: 'pipe', readable: true, writable: false, input: Buffer.from('x') }, 's0'),
          watched({ type: 'pipe', readable: false, writable: true }, 's1'),
          watched({ type: 'inherit', fd: 2 }, 's2'),
          watched({ type: 'ignore' }, 's3')],
}), 'options');
out('traced', raw(direct(traced)));
out('reads', seen);
for (const key of ['file', 'args', 'cwd', 'envPairs', 'uid', 'gid', 'detached', 'windowsHide',
  'windowsVerbatimArguments', 'timeout', 'maxBuffer', 'killSignal', 'stdio']) {
  const options = base();
  Object.defineProperty(options, key, { get() { throw new Error(`getter ${key}`); }, enumerable: true });
  out('getter throws', key, raw(direct(options)));
}
for (const key of ['type', 'readable', 'writable', 'input', 'fd']) {
  const entry = { type: key === 'fd' ? 'fd' : 'pipe', readable: true, writable: true };
  Object.defineProperty(entry, key, { get() { throw new Error(`stdio getter ${key}`); } });
  out('stdio getter throws', key, raw(direct(base({ stdio: [entry] }))));
}
const nested = base();
Object.defineProperty(nested, 'cwd', { get() { return cp.execSync('echo /').toString().trim(); }, enumerable: true });
out('spawn inside a getter', raw(direct(nested)));
let argReads = 0;
const counted = ['echo'];
Object.defineProperty(counted, 1, { get() { argReads++; return 'got'; }, enumerable: true });
out('argument getter', raw(direct(base({ file: '/bin/echo', args: counted }))));
const late = base();
const lateStdio = late.stdio.slice();
Object.defineProperty(lateStdio, 1, { get() { late.args.push('extra'); return { type: 'pipe', writable: true }; } });
late.args = ['sh', '-c', 'echo "$0" "$@"'];
late.stdio = lateStdio;
out('options changed by a getter', raw(direct(late)));

out('-- through child_process');
out('echo', pub(cp.spawnSync('echo', ['a', 'b'])));
out('encoding', pub(cp.spawnSync('echo', ['a'], { encoding: 'utf8' })));
out('shell', pub(cp.spawnSync('echo $0 && exit 4', { shell: true })));
out('input string', pub(cp.spawnSync('cat', [], { input: 'hello' })));
out('input latin1', pub(cp.spawnSync('cat', [], { input: 'h\u00e9', encoding: 'latin1' })));
out('input buffer', pub(cp.spawnSync('cat', [], { input: Buffer.from([0, 1, 2, 255]) })));
out('input typed', pub(cp.spawnSync('cat', [], { input: new Uint32Array([0x64636261]) })));
out('input bad', attempt(() => pub(cp.spawnSync('cat', [], { input: 5 }))));
out('stdio input', attempt(() => pub(cp.spawnSync('sh', ['-c', 'cat <&3'], { stdio: ['pipe', 'pipe', 'pipe', { type: 'pipe', readable: true, input: 'via3' }] }))));
out('stdio ignore', pub(cp.spawnSync('echo', ['x'], { stdio: 'ignore' })));
out('stdio inherit', pub(cp.spawnSync('true', [], { stdio: 'inherit' })));
out('stdio array', pub(cp.spawnSync('sh', ['-c', 'echo a; echo b >&2'], { stdio: ['ignore', 'pipe', 'ignore'] })));
out('stdio ipc', attempt(() => pub(cp.spawnSync('true', [], { stdio: ['ipc'] }))));
out('missing', pub(cp.spawnSync('no-such-command-here', ['a', 'b'])));
out('not executable', pub(cp.spawnSync(__filename)));
out('a directory', pub(cp.spawnSync('/tmp')));
out('bad cwd', pub(cp.spawnSync('echo', [], { cwd: '/no/such/dir' })));
for (let code = 0; code < 256; code += 17) out('exit', code, pub(sh(`exit ${code}`)));
for (let signal = 1; signal <= 31; signal++) {
  // SIGKILL comes after; SIGSTOP, SIGTSTP, SIGTTIN and SIGTTOU stop the shell, which then never exits.
  if (signal === 9 || (signal >= 19 && signal <= 22)) continue;
  out('signal', signal, pub(sh(`trap - ${signal} 2>/dev/null; kill -${signal} $$; sleep 1`)));
}
out('SIGKILL', pub(sh('kill -9 $$')));
out('realtime signal', pub(sh('kill -34 $$; sleep 1')));
out('timeout', pub(cp.spawnSync('sleep', ['5'], { timeout: 50 })));
out('timeout SIGINT', pub(cp.spawnSync('sleep', ['5'], { timeout: 50, killSignal: 'SIGINT' })));
out('timeout trapped', pub(sh('trap "" TERM; sleep 0.3; echo survived', { timeout: 50 })));
out('timeout zero', pub(cp.spawnSync('true', [], { timeout: 0 })));
out('timeout bad', attempt(() => pub(cp.spawnSync('true', [], { timeout: -1 }))));
out('killSignal bad', attempt(() => pub(cp.spawnSync('true', [], { killSignal: 'SIGNOPE' }))));
out('grandchild keeps the pipe', pub(sh('(sleep 1; echo late) & echo early', { timeout: 200 })));
for (const [size, limit] of [[100, 50], [65536, 65535], [65537, 65536], [300000, 200000], [1 << 20, 100000]]) {
  const r = cp.spawnSync('head', ['-c', String(size), '/dev/zero'], { maxBuffer: limit });
  const got = r.stdout.length;
  // Whether the child is still there to be signalled when the limit is passed is the kernel's timing.
  out('maxBuffer', size, limit, r.error && r.error.code, got > limit, got <= limit + 65536);
}
out('maxBuffer under', pub(cp.spawnSync('head', ['-c', '1000', '/dev/zero'], { maxBuffer: 1000 })));
out('maxBuffer stderr', (() => {
  // The child stays after its output, so that it is there to be signalled.
  const r = sh('head -c 5000 /dev/zero >&2; exec sleep 30', { maxBuffer: 4000 });
  return [r.error && r.error.code, r.signal, r.stderr.length > 4000];
})());
const big = crypto.randomBytes(3 * 1024 * 1024 + 7);
const echoed = cp.spawnSync('cat', [], { input: big, maxBuffer: Infinity });
out('3 MiB through cat', echoed.status, echoed.stdout.length, digest(echoed.stdout) === digest(big));
const many = cp.spawnSync('head', ['-c', String(20 * 1024 * 1024), '/dev/urandom'], { maxBuffer: Infinity });
out('20 MiB out', many.status, many.stdout.length);
out('both streams', pub(sh('for i in 1 2 3; do echo o$i; echo e$i >&2; done')));
out('stdin closed', pub(sh('cat; echo eof')));
out('stdin not read', pub(cp.spawnSync('true', [], { input: Buffer.alloc(1 << 20) })));
out('env', pub(cp.spawnSync('sh', ['-c', 'echo "$X|$Y"'], { env: { X: 'x', Y: 'é' } })));
out('argv0', pub(cp.spawnSync('sh', ['-c', 'echo $0'], { argv0: 'zero' })));
out('pid differs', cp.spawnSync('true').pid !== cp.spawnSync('true').pid);
out('pid is child', (() => { const r = sh('echo $$'); return Number(r.stdout) === r.pid; })());

out('-- execSync and execFileSync');
out('execSync', bytes(cp.execSync('echo exec')));
out('execSync encoding', cp.execSync('printf "%s" enc', { encoding: 'utf8' }));
const failed = (() => { try { cp.execSync('echo partial; echo bad >&2; exit 7', { stdio: 'pipe' }); } catch (e) { return e; } })();
out('execSync fails', failed.constructor.name, failed.message, failed.status, failed.signal, bytes(failed.stdout),
  bytes(failed.stderr), Object.keys(failed));
const killed = (() => { try { cp.execSync('sleep 5', { timeout: 50 }); } catch (e) { return e; } })();
out('execSync timeout', killed.message, killed.code, killed.signal, killed.status);
out('execFileSync', bytes(cp.execFileSync('echo', ['file'])));
const missing = (() => { try { cp.execFileSync('no-such-file-cmd'); } catch (e) { return e; } })();
out('execFileSync missing', missing.message, missing.code, missing.errno, missing.syscall, missing.path, missing.spawnargs);
out('execFileSync shell', bytes(cp.execFileSync('echo $0', { shell: '/bin/sh' })));

out('-- in a Worker');
const worker = new Worker(`
  const cp = require('child_process');
  const { parentPort } = require('worker_threads');
  const r = cp.spawnSync('sh', ['-c', 'echo in-worker; exit 2'], { input: 'x' });
  const t = cp.spawnSync('sleep', ['5'], { timeout: 50 });
  parentPort.postMessage([r.status, r.stdout.toString(), t.error && t.error.code, t.signal]);
`, { eval: true });
worker.on('message', (m) => out('worker', m));
worker.on('exit', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spawn-sync-'));
  fs.writeFileSync(path.join(dir, 'f.txt'), 'in a dir');
  out('cwd file', pub(cp.spawnSync('cat', ['f.txt'], { cwd: dir })));
  fs.rmSync(dir, { recursive: true });
});
