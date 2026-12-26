'use strict';
// What internalBinding('process_methods') does, printed so that two builds can be compared line by line: its exports;
// the clocks; the working directory and the mask; the usage numbers, by their shape; signals for this process and
// for others; _rawDebug, abort, causeSegfault, reallyExit and execve in child processes; loadEnvFile over fixed
// files and seeded random ones, in the process, in workers and with process.env replaced; util.parseEnv() and
// --env-file over the same files, which the same parser reads; and process's own methods
// over the binding. Random files print a line for each batch, and each file with VERBOSE=1.
// Run with --expose-internals. It leaves out what Node answers by stopping the process (arguments of the wrong
// kinds), which the misuse test has.
const { internalBinding } = require('internal/test/binding');
const b = internalBinding('process_methods');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, spawn } = require('child_process');
const { Worker, SHARE_ENV } = require('worker_threads');

const verbose = process.env.VERBOSE === '1';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-dump-'));
const home = process.cwd();
const clean = (text) => String(text).split(tmp).join('<tmp>').split(home).join('<cwd>');
const out = (...a) => console.log(a.map((x) => typeof x === 'string' ? clean(x) : clean(JSON.stringify(x))).join(' '));
const tried = (f) => {
  try { return f(); } catch (e) { return { thrown: e.constructor.name, message: e.message, ...e }; }
};
const show = (label, f) => out(label, tried(f) ?? 'undefined');

let seed = 0x1234abcd;
function random() {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const int = (n) => Math.floor(random() * n);
const pick = (list) => list[int(list.length)];
function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}

// A child that has the binding as `b`, and what became of it.
const prelude = "const { internalBinding } = require('internal/test/binding'); const b = internalBinding('process_methods');\n";
function child(code, options = {}) {
  const r = spawnSync(process.execPath, ['--no-warnings', '--expose-internals', '-e', prelude + code],
                      { encoding: 'latin1', ...options });
  return { status: r.status, signal: r.signal, stdout: r.stdout, stderr: r.stderr };
}

function shape() {
  out('-- shape');
  out('keys', Object.keys(b));
  for (const k of Object.keys(b)) {
    if (typeof b[k] === 'function') out(k, JSON.stringify(b[k].name), b[k].length);
  }
  const d = Object.getOwnPropertyDescriptor(b, 'hrtimeBuffer');
  out('hrtimeBuffer', d.value.constructor.name, d.value.length, d.value.byteOffset, d.value.buffer.byteLength,
      d.writable, d.enumerable, d.configurable);
  out('abort.prototype', String(b.abort.prototype), 'new abort', tried(() => new b.abort()).thrown);
}

function clocks() {
  out('-- clocks');
  const h = b.hrtimeBuffer;
  const big = new BigUint64Array(h.buffer, 0, 1);
  out('hrtime returns', String(b.hrtime()), String(b.hrtime(1, 2, 3)));
  const before = process.hrtime();
  b.hrtime();
  const seconds = h[0] * 0x100000000 + h[1];
  out('seconds near process.hrtime', Math.abs(seconds - before[0]) <= 1, 'nanoseconds in range', h[2] < 1e9);
  out('hrtimeBigInt returns', String(b.hrtimeBigInt()));
  const one = big[0];
  b.hrtimeBigInt();
  const two = big[0];
  out('bigint grows', two > one, 'near seconds', Math.abs(Number(two / 1000000000n) - seconds) <= 1);
  out('bigint is the first two elements', (BigInt(h[1]) << 32n | BigInt(h[0])) === two, 'third kept', h[2] < 1e9);
  const up = b.uptime();
  out('uptime', typeof up, up > 0, up < 120, Math.abs(up - process.uptime()) < 1, String(b.uptime('x') > 0));
}

function directories() {
  out('-- directories');
  out('cwd', b.cwd() === home, typeof b.cwd(), b.cwd(1, 2) === home);
  const sub = path.join(tmp, 'sub dir é');
  fs.mkdirSync(sub);
  show('chdir', () => b.chdir(sub));
  out('cwd after', b.cwd());
  show('chdir ..', () => b.chdir('..'));
  out('cwd after', b.cwd());
  show('chdir missing', () => b.chdir(path.join(tmp, 'missing')));
  show('chdir empty', () => b.chdir(''));
  show('chdir a file', () => { fs.writeFileSync(path.join(tmp, 'file'), ''); b.chdir(path.join(tmp, 'file')); });
  show('chdir long', () => b.chdir('x'.repeat(5000)));
  show('chdir with a zero byte', () => b.chdir(sub + '\0/nothing'));
  out('cwd after', b.cwd());
  show('chdir lone surrogate', () => b.chdir('\ud800'));
  // A directory that is gone.
  const gone = path.join(tmp, 'gone');
  fs.mkdirSync(gone);
  b.chdir(gone);
  fs.rmdirSync(gone);
  show('cwd in a removed directory', () => b.cwd());
  b.chdir(home);
  out('cwd home again', b.cwd() === home);
}

function mask() {
  out('-- umask');
  const old = b.umask(undefined);
  out('read', typeof old, old === process.umask(), b.umask(undefined) === old);
  out('set', b.umask(0o27) === old, b.umask(undefined), b.umask(0o777), b.umask(0), b.umask(0o1777), b.umask(4294967295));
  out('after', b.umask(old));
  out('restored', b.umask(undefined) === old);
}

// Where a function wrote in an array's buffer: the indexes of the numbers that are no longer NaN.
function written(f, array) {
  const all = new Float64Array(array.buffer);
  all.fill(NaN);
  const result = f(array);
  const at = [];
  all.forEach((x, i) => { if (!Number.isNaN(x)) at.push(i); });
  return { result: String(result), at, fine: at.every((i) => Number.isFinite(all[i]) && all[i] >= 0) };
}

function usage() {
  out('-- usage');
  for (const [name, count] of [['cpuUsage', 2], ['threadCpuUsage', 2], ['resourceUsage', 16], ['memoryUsage', 5]]) {
    out(name, written(b[name], new Float64Array(count)));
    out(name, 'at an offset', written(b[name], new Float64Array(new ArrayBuffer(8 * count + 32), 16, count)));
    out(name, 'shared', written(b[name], new Float64Array(new SharedArrayBuffer(8 * count))));
    out(name, 'resizable', written(b[name], new Float64Array(new ArrayBuffer(8 * count, { maxByteLength: 8 * count + 64 }))));
    out(name, 'more arguments', written((a) => b[name](a, 1, 2), new Float64Array(count)));
  }
  const cpu = new Float64Array(2);
  for (let i = 0; i < 2e6; i++) Math.sqrt(i);
  b.cpuUsage(cpu);
  const thread = new Float64Array(2);
  b.threadCpuUsage(thread);
  out('cpu user time', cpu[0] > 0, Number.isInteger(cpu[0]), 'thread no more than process', thread[0] <= cpu[0] + 1e5);
  const r = new Float64Array(16);
  b.resourceUsage(r);
  out('resource', r[0] > 0, 'maxrss', r[2] > 1000, 'integers', r.every(Number.isInteger));
  const m = new Float64Array(5);
  b.memoryUsage(m);
  out('memory', m[0] > 1e6, m[1] > 1e5, m[2] > 1e5, m[2] <= m[1], m[3] >= 0, m[4] >= 0, m.every(Number.isInteger));
  const rss = b.rss();
  out('rss', typeof rss, rss > 1e6, Math.abs(rss - m[0]) < m[0] / 2, b.rss(1) > 0);
  out('constrainedMemory', typeof b.constrainedMemory(), b.constrainedMemory() >= 0, b.constrainedMemory() === process.constrainedMemory());
  out('availableMemory', typeof b.availableMemory(), b.availableMemory() > 0);
}

async function signals() {
  out('-- signals');
  out('kill self 0', b._kill(process.pid, 0), b._kill(String(process.pid), '0'), b._kill({ valueOf: () => process.pid }, 0, 'more'));
  out('kill nobody', b._kill(4194000, 0), b._kill(4194000, 15));
  out('kill bad signal', b._kill(process.pid, 1000), b._kill(process.pid, -1));
  out('kill wraps', b._kill(process.pid + 2 ** 32, 0), b._kill(process.pid, 2 ** 32));
  show('kill no arguments', () => b._kill());
  show('kill one argument', () => b._kill(process.pid));
  show('kill throwing pid', () => b._kill({ valueOf() { throw new RangeError('pid'); } }, 0));
  show('kill throwing signal', () => b._kill(process.pid, { valueOf() { throw new RangeError('signal'); } }));
  show('kill symbol', () => b._kill(Symbol('x'), 0));
  show('kill bigint', () => b._kill(1n, 0));
  // A signal JavaScript listens for comes back as an event. Its handle does not keep the loop going: a timer does.
  const got = new Promise((resolve) => process.once('SIGUSR2', () => resolve('SIGUSR2 delivered')));
  const waiting = setInterval(() => {}, 1000);
  out('kill self SIGUSR2', b._kill(process.pid, os.constants.signals.SIGUSR2));
  out(await got);
  clearInterval(waiting);
  out('process.kill', process.kill(process.pid, 0), tried(() => process.kill(4194000, 0)));
  // One it does not listen for ends it.
  for (const name of ['SIGTERM', 'SIGKILL', 'SIGINT', 'SIGHUP']) {
    const r = child(`process.on('exit', () => console.log('exit event')); console.log(b._kill(process.pid, ${os.constants.signals[name]})); setTimeout(() => console.log('late'), 5000);`);
    out('child kills itself with', name, r.status, r.signal, r.stdout.split('\n').filter((line) => line === 'exit event' || line === 'late'));
  }
  const group = child(`process.on('exit', () => console.log('exit event')); b._kill(0, ${os.constants.signals.SIGTERM}); setTimeout(() => console.log('late'), 5000);`,
                      { detached: true });
  out('child kills its group', group.status, group.signal, group.stdout.includes('late'));

  show('_debugProcess no arguments', () => b._debugProcess());
  show('_debugProcess nobody', () => b._debugProcess(4194000));
  const sleeper = spawn('sleep', ['30'], { stdio: 'ignore' });
  await new Promise((resolve) => sleeper.once('spawn', resolve));
  const done = new Promise((resolve) => sleeper.once('exit', (code, signal) => resolve([code, signal])));
  show('_debugProcess a child', () => b._debugProcess(sleeper.pid, 'more'));
  out('the child', await done);
  const second = spawn('sleep', ['30'], { stdio: 'ignore' });
  await new Promise((resolve) => second.once('spawn', resolve));
  const ended = new Promise((resolve) => second.once('exit', (code, signal) => resolve([code, signal])));
  show('_debugProcess a fraction', () => b._debugProcess(second.pid + 0.75));
  out('the child', await ended);
  out('_debugEnd', String(b._debugEnd()), String(b._debugEnd(1, 2)));
}

function children() {
  out('-- children');
  const texts = ['plain', '', 'two\nlines', 'é ü 漢字 😀', 'lone \ud800 surrogate', 'zero\0byte', 'x'.repeat(70000)];
  for (const text of texts) {
    const r = child(`b._rawDebug(${JSON.stringify(text)});`);
    out('_rawDebug', text.length, r.status, r.stdout.length, text.length > 100 ? hash(r.stderr) : r.stderr);
  }
  const both = child("process.stderr.write('a'); b._rawDebug('b'); process.stderr.write('c'); console.error('d'); process._rawDebug('%s %d', 'e', 5);");
  out('_rawDebug among writes', both.stderr);
  const abort = child("process.on('exit', () => console.log('exit event')); console.log('before'); b.abort(); console.log('after');");
  out('abort', abort.status, abort.signal, abort.stdout);
  const segfault = child("console.log('before'); b.causeSegfault(); console.log('after');");
  out('causeSegfault', segfault.status, segfault.signal, segfault.stdout);
  for (const code of ['b.reallyExit(7)', 'b.reallyExit()', 'b.reallyExit(256 + 9)', 'b.reallyExit(-1)']) {
    const r = child(`process.on('exit', () => console.log('exit event')); ${code}; console.log('after');`);
    out(code, r.status, r.signal, r.stdout);
  }

  const run = (code) => {
    const r = child(code, { env: { ...process.env, KEEP: 'kept' } });
    return [r.status, r.signal, r.stdout];
  };
  out('execve echo', run("b.execve('/bin/echo', ['echo', 'hi', 'there'], []); console.log('after');"));
  out('execve env', run("b.execve('/usr/bin/env', ['env'], ['A=1', 'B=two words', 'C=é']);"));
  out('execve argv0', run("b.execve('/bin/sh', ['named', '-c', 'echo $0 $1 $KEEP', 'one'], ['KEEP=mine']);"));
  out('execve coerces', run("b.execve('/bin/echo', ['echo', 1, null, undefined, { toString() { return 'object'; } }, [1, 2]], [5]);"));
  out('execve a throwing string', run("b.execve('/bin/echo', ['echo', 'a', { toString() { throw new Error('no'); } }, 'c'], []);"));
  out('execve a symbol', run("b.execve('/bin/echo', ['echo', 'a', Symbol('s'), 'c'], []);"));
  out('execve zero bytes', run("b.execve('/bin/echo\\0x', ['echo', 'cut\\0here', 'next'], []);"));
  out('execve no arguments', run("b.execve('/bin/pwd', [], []);").slice(0, 2));
  out('execve holes', run("b.execve('/bin/echo', ['echo', , 'x'], []);"));
  out('execve a throwing element', run(
    "const a = ['echo', 'x']; Object.defineProperty(a, 1, { get() { throw new RangeError('element'); } });" +
    "try { b.execve('/bin/echo', a, []); } catch (e) { console.log(e.name, e.code, e.message); }"));
  out('execve a throwing variable', run(
    "const a = ['A=1']; Object.defineProperty(a, 0, { get() { throw new RangeError('element'); } });" +
    "try { b.execve('/bin/echo', ['echo'], a); } catch (e) { console.log(e.name, e.code, e.message); }"));
  out('execve many', run("b.execve('/bin/sh', ['sh', '-c', 'echo $#', ...Array.from({ length: 3000 }, (_, i) => 'a' + i)], []);"));
  out('execve inherits stdin', (() => {
    const r = child("b.execve('/bin/cat', ['cat'], []);", { input: 'from the parent' });
    return [r.status, r.stdout];
  })());
  out('execve after exit hooks', run("process.on('exit', () => console.log('exit event')); b.execve('/bin/echo', ['echo', 'replaced'], []);"));
  for (const [label, file] of [['missing', '/nowhere/at/all'], ['not a program', '/etc/hostname'], ['a directory', '/tmp'], ['empty', '']]) {
    const r = child(`process.on('exit', () => console.log('exit event')); console.log('before'); b.execve(${JSON.stringify(file)}, ['x'], []); console.log('after');`);
    const code = /process\.execve failed with error code (\w+)/.exec(r.stderr);
    out('execve', label, r.status, r.signal, r.stdout, code && code[1], r.stderr.includes('[eval]'));
  }
  out('execve without a standard input', run(
    "require('fs').closeSync(0); try { b.execve('/bin/echo', ['echo', 'x'], []); } catch (e) { console.log(e.name, e.message, JSON.stringify(e)); }"));
  const viaProcess = child("process.execve('/bin/echo', ['echo', 'public'], { A: '1' });");
  out('process.execve', viaProcess.status, viaProcess.stdout);
  const failing = child("process.execve(process.execPath + '_none', ['x'], {});");
  out('process.execve fails', failing.status, failing.signal,
      failing.stderr.includes('process.execve failed with error code ENOENT'),
      failing.stderr.includes('execve (node:internal/process/per_thread'));
}

// What loading a file added to the environment, which is then as it was.
function added(load) {
  const before = new Set(Object.keys(process.env));
  let result;
  try { result = load(); } catch (e) { result = { thrown: e.constructor.name, message: e.message, ...e }; }
  const pairs = Object.keys(process.env).filter((k) => !before.has(k)).sort().map((k) => [k, process.env[k]]);
  for (const [k] of pairs) delete process.env[k];
  return [result ?? 'undefined', pairs];
}
const envFile = path.join(tmp, 'case.env');
function loaded(content) {
  fs.writeFileSync(envFile, content);
  return added(() => b.loadEnvFile(envFile));
}

const fixed = [
  '', '\n', '   \n\t\n', 'A', 'A\n', 'A=', 'A=\n', 'A=1', 'A=1\n', 'A = 1', '  A  =  1  ', 'A=1\nB=2', 'A=1\r\nB=2\r\n', 'A=1\rB=2',
  '=1', ' =1\n', '=\n', '=', 'A==', 'A=b=c', 'A=1\nA=2', 'A=1\nB=2\nA=3',
  '# comment\nA=1', 'A=1 # comment', 'A=1#comment', 'A=#', 'A= # c', '#A=1', ' #A=1', 'A=1\n#\nB=2', 'A="#not" # yes',
  'export A=1', 'export  A = 1', 'export=1', 'export =1', 'exportA=1', 'export A', 'export\tA=1', 'export export A=1', 'export A=\nB=2',
  'A="quoted"', "A='single'", 'A=`back`', 'A="multi\nline"', "A='multi\nline'", 'A=`multi\nline`', 'A="escaped\\nnewline"',
  "A='not\\nescaped'", 'A=`not\\nescaped`', 'A="a\\\\nb"', 'A="\\n\\n"', 'A="\\"', 'A="open', 'A="open\nB=2', "A='open\nB=2", 'A=`open',
  'A="closed" trailing\nB=2', 'A="one" "two"', 'A=""', "A=''", 'A=``', 'A="', "A='", 'A=" spaced "', 'A=  " spaced "  ',
  'A="it\'s"', "A='say \"hi\"'", 'A=`mixed "\' quotes`', 'A=a"b"c', 'A=a b c', 'A=  a   b  ', 'A=\ta\t',
  'A= \nB=1', 'A=\n\nB=1', 'A= \n\nB=1', 'A=\t\nB=1\nC=2', 'A=1\n\n\nB=2\n\n', 'A\nB=1', 'A B\nC=1', 'no equals here\nA=1\nnor here',
  'A=1\n  B=2', 'A=1\n\tB = 2 \n', 'A.B=1\nA-B=2\nA B=3\nN1=one', 'a=lower\nA=upper', 'B=2\nA=1\nC=3\nb=4',
  'A=é\nÉ=1\nK=漢字\nEMOJI=😀', 'A=\\', 'A=\\n', 'A=$B\nB=1', 'A=${B}', 'A=1;B=2', 'A=1,B=2', 'A:1', 'A: 1\nB=2',
  'A=x\0y\nB=1', 'A\0B=1',
  'PATH=never', 'A=1\nPATH=never\nB=2', 'TZ_NOT=1',
  'A=' + 'v'.repeat(20000), 'K'.repeat(5000) + '=long key', Array.from({ length: 500 }, (_, i) => `V${i}=${i}`).join('\n'),
  'A="' + 'line\\n'.repeat(2000) + '"',
];

// No name is all digits: process.env is not asked for one, which Node's and Edge.js's answer differently.
const pieces = ['a', 'b', 'K', 'Z9', '_', 'q', ' ', ' ', '\t', '\n', '\n', '\n', '=', '=', '=', '#', '"', '"', "'", '`',
                '\\n', '\\', 'export ', '\r\n', '\r', 'é', 'value', 'key', '$', '{', ';'];
function randomFile() {
  const parts = [];
  const n = 1 + int(24);
  for (let i = 0; i < n; i++) parts.push(Buffer.from(pick(pieces)));
  // Now and then bytes that are not UTF-8, in a value.
  if (int(10) === 0) parts.push(Buffer.from('\nB8=', 'latin1'), Buffer.from([0x61, 0xff, 0xc3, 0x28, 0x62]));
  return Buffer.concat(parts);
}

async function envFiles() {
  out('-- loadEnvFile');
  fixed.forEach((content, i) => {
    const label = content.length > 200 ? `${content.length} bytes ${hash(content)}` : JSON.stringify(content);
    const got = loaded(content);
    out('file', i, label, content.length > 200 ? hash(JSON.stringify(got)) : got);
  });
  for (let round = 0; round < 8; round++) {
    const lines = [];
    for (let i = 0; i < 150; i++) {
      const content = randomFile();
      lines.push(`${content.toString('hex')} ${JSON.stringify(loaded(content))}`);
    }
    if (verbose) lines.forEach((line, i) => out('random', round, i, line));
    else out('random', round, lines.length, hash(lines.join('\n')));
  }

  // The path: a string, bytes, or none, which is .env where the process is.
  fs.writeFileSync(envFile, 'FROM_PATH=1');
  out('a Buffer path', added(() => b.loadEnvFile(Buffer.from(envFile))));
  out('a Uint8Array path', added(() => b.loadEnvFile(new Uint8Array(Buffer.from(envFile)))));
  out('a path with a zero byte', added(() => b.loadEnvFile(envFile + '\0more')));
  fs.writeFileSync(path.join(tmp, '.env'), 'FROM_DEFAULT=1');
  b.chdir(tmp);
  out('no path', added(() => b.loadEnvFile()));
  out('two arguments', added(() => b.loadEnvFile(envFile, 'other')));
  out('undefined', added(() => b.loadEnvFile(undefined)));
  out('a number', added(() => b.loadEnvFile(5)));
  out('an object', added(() => b.loadEnvFile({})));
  b.chdir(home);
  out('a missing file', added(() => b.loadEnvFile(path.join(tmp, 'missing.env'))));
  out('no path and no .env', added(() => b.loadEnvFile()));
  out('a directory', added(() => b.loadEnvFile(tmp)));
  out('an empty path', added(() => b.loadEnvFile('')));
  if (process.getuid() !== 0) {
    fs.writeFileSync(path.join(tmp, 'secret.env'), 'SECRET=1', { mode: 0 });
    out('an unreadable file', added(() => b.loadEnvFile(path.join(tmp, 'secret.env'))));
  } else {
    out('an unreadable file', 'as root: not tried');
  }
  const large = Array.from({ length: 20000 }, (_, i) => `# line ${i} ${'x'.repeat(40)}`).join('\n') + '\nLARGE=end';
  fs.writeFileSync(envFile, large);
  out('a large file', large.length, added(() => b.loadEnvFile(envFile)));

  // What the environment has stays, even empty; what it had and lost is set.
  process.env.PM_HAD = 'old';
  process.env.PM_EMPTY = '';
  fs.writeFileSync(envFile, 'PM_HAD=new\nPM_EMPTY=new\nPM_NEW=new');
  out('existing kept', added(() => b.loadEnvFile(envFile)), process.env.PM_HAD, JSON.stringify(process.env.PM_EMPTY));
  delete process.env.PM_HAD;
  delete process.env.PM_EMPTY;
  out('once deleted', added(() => b.loadEnvFile(envFile)));
  // The environment itself is set, whatever process.env is.
  const real = process.env;
  process.env = { PM_NEW: 'a stand-in' };
  b.loadEnvFile(envFile);
  const standIn = { ...process.env };
  process.env = real;
  out('process.env replaced', standIn, real.PM_NEW, real.PM_HAD);
  for (const k of ['PM_NEW', 'PM_HAD', 'PM_EMPTY']) delete process.env[k];
  const seen = child(`b.loadEnvFile(${JSON.stringify(envFile)}); require('child_process').spawnSync('/bin/sh', ['-c', 'echo $PM_NEW $PM_HAD'], { stdio: 'inherit' });`);
  out('a child sees them', seen.status, seen.stdout);
  // The time zone is read again.
  fs.writeFileSync(envFile, 'TZ=Asia/Tokyo');
  const zone = child(`const d = new Date(86400000 * 200); const hours = [d.getHours()]; b.loadEnvFile(${JSON.stringify(envFile)}); hours.push(d.getHours(), process.env.TZ); console.log(hours.join());`,
                     { env: { ...process.env, TZ: undefined } });
  out('TZ', zone.status, zone.stdout);
  out('process.loadEnvFile', added(() => process.loadEnvFile(envFile)), tried(() => process.loadEnvFile(path.join(tmp, 'missing.env'))));

  // A worker's environment is its own, unless it shares the process's.
  fs.writeFileSync(envFile, 'PM_WORKER=set\nPATH=never');
  const inWorker = (options) => new Promise((resolve, reject) => {
    const w = new Worker(`
      const { parentPort, workerData } = require('worker_threads');
      const { internalBinding } = require('internal/test/binding');
      const b = internalBinding('process_methods');
      const before = process.env.PM_WORKER;
      b.loadEnvFile(workerData);
      parentPort.postMessage([before ?? 'unset', process.env.PM_WORKER, Object.keys(process.env).includes('PM_WORKER'), process.env.PATH === 'never']);
    `, { eval: true, workerData: envFile, ...options });
    w.once('message', resolve);
    w.once('error', reject);
  });
  out('in a worker', await inWorker({}), 'the process has', process.env.PM_WORKER ?? 'unset');
  out('in a worker that shares', await inWorker({ env: SHARE_ENV }), 'the process has', process.env.PM_WORKER ?? 'unset');
  delete process.env.PM_WORKER;
  out('in a worker with its own', await inWorker({ env: { PM_OTHER: '1' } }), 'the process has', process.env.PM_WORKER ?? 'unset');
}

// The same parser reads util.parseEnv()'s text and the files of --env-file, as the process starts.
function parsers() {
  out('-- parseEnv and --env-file');
  const util = require('util');
  fixed.forEach((content, i) => {
    const got = Object.entries(util.parseEnv(content));
    out('parseEnv', i, content.length > 200 ? hash(JSON.stringify(got)) : got);
  });
  for (let round = 0; round < 8; round++) {
    const lines = [];
    for (let i = 0; i < 150; i++) {
      const content = randomFile().toString();
      lines.push(`${JSON.stringify(content)} ${JSON.stringify(Object.entries(util.parseEnv(content)))}`);
    }
    if (verbose) lines.forEach((line, i) => out('parseEnv random', round, i, line));
    else out('parseEnv random', round, lines.length, hash(lines.join('\n')));
  }
  show('parseEnv keys in order', () => Object.keys(util.parseEnv('b=1\nB=2\na=3\n_=4\nA=5\nZ=6\nAA=7')).join());
  show('parseEnv of a number', () => util.parseEnv(5));
  show('parseEnv of nothing', () => util.parseEnv());

  const print = 'console.log(JSON.stringify(Object.keys(process.env).sort().map((k) => [k, process.env[k]])))';
  const started = (label, flags, env = process.env) => {
    const r = spawnSync(process.execPath, ['--no-warnings', ...flags, '-e', print], { encoding: 'utf8', env });
    let pairs = r.stdout.trim();
    try { pairs = JSON.parse(pairs).filter(([k]) => !(k in process.env)); } catch {}
    out('--env-file', label, r.status, r.signal, typeof pairs === 'string' || pairs.length < 20 ? pairs : hash(JSON.stringify(pairs)));
  };
  const file = (name, content) => {
    const at = path.join(tmp, name);
    fs.writeFileSync(at, content);
    return at;
  };
  fixed.forEach((content, i) => {
    if (i % 5 === 0 || content.includes('"') || content.includes('#')) started(`file ${i}`, [`--env-file=${file('start.env', content)}`]);
  });
  for (let i = 0; i < 16; i++) started(`random ${i}`, [`--env-file=${file('start.env', randomFile())}`]);
  const first = file('first.env', 'PM_A=first\nPM_B=first\n');
  const second = file('second.env', 'PM_B=second\nPM_C="second # kept"\nPM_D=d#cut\n');
  started('two files', [`--env-file=${first}`, `--env-file=${second}`]);
  started('the flag apart', ['--env-file', second]);
  started('one that may be missing', [`--env-file-if-exists=${path.join(tmp, 'none.env')}`, `--env-file=${first}`]);
  started('what the environment has stays', [`--env-file=${first}`], { ...process.env, PM_A: 'mine' });
}

async function workers() {
  out('-- workers');
  const answer = await new Promise((resolve, reject) => {
    const w = new Worker(`
      const { parentPort } = require('worker_threads');
      const { internalBinding } = require('internal/test/binding');
      const b = internalBinding('process_methods');
      const h = b.hrtimeBuffer;
      h.fill(0);
      b.hrtime();
      const cpu = new Float64Array(2);
      b.threadCpuUsage(cpu);
      const all = new Float64Array(2);
      b.cpuUsage(all);
      const m = new Float64Array(5);
      b.memoryUsage(m);
      parentPort.postMessage({
        keys: Object.keys(b).join(),
        hrtime: h[1] > 0,
        cwd: b.cwd() === process.cwd(),
        umask: b.umask(undefined) === process.umask(),
        thread: cpu[0] >= 0 && cpu[0] <= all[0],
        memory: m[0] > 1e6 && m[1] > 0,
        uptime: b.uptime() > 0,
        rss: b.rss() > 1e6,
        kill: b._kill(process.pid, 0),
      });
    `, { eval: true });
    w.once('message', resolve);
    w.once('error', reject);
  });
  out('in a worker', answer);
  // The clock's buffer is each thread's own.
  b.hrtimeBuffer.fill(0);
  await new Promise((resolve, reject) => {
    const w = new Worker(`
      const { internalBinding } = require('internal/test/binding');
      internalBinding('process_methods').hrtime();
    `, { eval: true });
    w.once('exit', resolve);
    w.once('error', reject);
  });
  out('the process clock untouched by a worker', b.hrtimeBuffer.join());
}

function publicMethods() {
  out('-- process');
  const t = process.hrtime();
  out('hrtime', Array.isArray(t), t.length, t[1] < 1e9, process.hrtime(t)[0] === 0, typeof process.hrtime.bigint());
  show('hrtime bad', () => process.hrtime(1));
  show('hrtime short', () => process.hrtime([1]));
  out('cpuUsage', Object.keys(process.cpuUsage()), Object.keys(process.cpuUsage(process.cpuUsage())));
  show('cpuUsage bad', () => process.cpuUsage({ user: -1, system: 0 }));
  out('threadCpuUsage', Object.keys(process.threadCpuUsage()));
  out('memoryUsage', Object.keys(process.memoryUsage()), typeof process.memoryUsage.rss());
  out('resourceUsage', Object.keys(process.resourceUsage()));
  out('uptime', process.uptime() > 0);
  const old = process.umask();
  out('umask', process.umask('0777') === old, process.umask(0o22), process.umask(old));
  show('umask bad', () => process.umask('8'));
  show('umask object', () => process.umask({}));
  show('chdir bad', () => process.chdir(5));
  show('chdir missing', () => process.chdir(path.join(tmp, 'missing')));
  out('cwd', process.cwd() === home);
  show('kill bad pid', () => process.kill('x'));
  show('kill bad signal', () => process.kill(process.pid, 'SIGNOPE'));
  out('availableMemory', process.availableMemory() > 0, 'constrainedMemory', process.constrainedMemory() >= 0);
  out('still Edge.js or Node', typeof process._getActiveHandles(), Array.isArray(process._getActiveRequests()),
      Array.isArray(process.getActiveResourcesInfo()), typeof process.dlopen, typeof process.reallyExit);
}

(async () => {
  shape();
  clocks();
  directories();
  mask();
  usage();
  await signals();
  children();
  await envFiles();
  parsers();
  await workers();
  publicMethods();
  fs.rmSync(tmp, { recursive: true, force: true });
})().catch((e) => { console.log('FAILED', e); process.exitCode = 1; });
