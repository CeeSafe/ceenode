'use strict';
// Prints what internalBinding('process_wrap') does: Process's shape, the order spawn() reads its options in, what it
// returns and sets, onexit's arguments for each way a child ends, kill(), the handle methods before and after a spawn,
// the async resources async_hooks sees, and child_process on top of it. Compared with Node's output.
// Run with --expose-internals.
const { internalBinding } = require('internal/test/binding');
const asyncHooks = require('async_hooks');
const childProcess = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const out = (...parts) => console.log(parts.map(String).join(' '));
const flags = (d) => `${d.writable ? 'w' : '-'}${d.enumerable ? 'e' : '-'}${d.configurable ? 'c' : '-'}`;
const describe = (v) => typeof v === 'function' ? `function ${v.name} ${v.length}` : typeof v;
const show = (e) => `${e.name} ${e.code} ${e.message}`;
// Edge.js's napi_async_init puts the async ids on the resource as symbols, which Node's handles do not have.
const own = (o) => Reflect.ownKeys(o).map(String)
  .filter((k) => k !== 'Symbol(async_id_symbol)' && k !== 'Symbol(trigger_async_id_symbol)').join(',');

const binding = internalBinding('process_wrap');
const { Process } = binding;
for (const key of Reflect.ownKeys(binding)) {
  const d = Object.getOwnPropertyDescriptor(binding, key);
  out('binding', String(key), describe(d.value), flags(d));
}
// Process.prototype, then HandleWrap's; under that Node has AsyncWrap's, which this binding does not give.
for (let p = Process.prototype, depth = 0; depth < 2; p = Object.getPrototypeOf(p), depth++) {
  for (const key of Reflect.ownKeys(p)) {
    const d = Object.getOwnPropertyDescriptor(p, key);
    out('prototype', depth, String(key), describe(d.value), flags(d));
  }
}

const sh = '/bin/sh';
const options = (args, extra = {}) => ({
  file: sh, args: [sh, '-c', ...args], cwd: undefined, envPairs: [`PATH=${process.env.PATH}`],
  stdio: [{ type: 'ignore' }, { type: 'ignore' }, { type: 'ignore' }], detached: false, ...extra,
});

// What spawn() reads, in order.
{
  const seen = [];
  const traced = new Proxy(options(['exit 0']), {
    get(target, key, receiver) { seen.push(String(key)); return Reflect.get(target, key, receiver); },
  });
  const p = new Process();
  out('own before spawn', own(p), 'hasRef', p.hasRef());
  const err = p.spawn(traced);
  out('reads', seen.join(','));
  out('spawned', err, typeof p.pid, p.pid > 0, own(p), flags(Object.getOwnPropertyDescriptor(p, 'pid')));
  p.onexit = () => p.close();
}

// Errors from spawn() itself.
const attempt = (label, fn) => { try { out(label, 'returned', fn()); } catch (e) { out(label, show(e)); } };
attempt('options not an object', () => new Process().spawn('x'));
attempt('stdio not an array', () => new Process().spawn({ file: sh, args: [sh] }));
attempt('stdio missing', () => new Process().spawn({ file: sh, args: [sh], stdio: undefined }));
{
  const p = new Process();
  const err = p.spawn(options(['exit 0'], { file: '/nonexistent/program' }));
  out('ENOENT', err, 'pid' in p, 'hasRef', p.hasRef());
  p.close(() => out('ENOENT closed'));
}
{
  const p = new Process();
  out('EACCES', p.spawn(options(['exit 0'], { file: os.tmpdir() })));
  p.close();
}
{
  const p = new Process();
  out('bad cwd', p.spawn(options(['exit 0'], { cwd: '/nonexistent/dir' })));
  p.close();
}
if (process.getuid() !== 0) {
  const p = new Process();
  out('setuid', p.spawn(options(['exit 0'], { uid: 0 })) < 0);
  p.close();
} else {
  out('setuid', true);
}

// Each way a child ends, with async_hooks' view of the handle.
const events = [];
// When destroy comes is the loop's business, and Edge.js's queue for it runs a turn sooner than Node's: the destroys are
// listed after the rest.
const destroyed = [];
const types = new Map();
const hook = asyncHooks.createHook({
  init(id, type, trigger) {
    if (type !== 'PROCESSWRAP') return;
    types.set(id, types.size + 1);
    events.push(`init PROCESSWRAP#${types.get(id)} trigger ${trigger === asyncHooks.executionAsyncId() ? 'current' : 'other'}`);
  },
  before(id) { if (types.has(id)) events.push(`before #${types.get(id)}`); },
  after(id) { if (types.has(id)) events.push(`after #${types.get(id)}`); },
  destroy(id) { if (types.has(id)) destroyed.push(types.get(id)); },
});

function run(label, args, extra, during) {
  return new Promise((resolve) => {
    const p = new Process();
    const err = p.spawn(options(args, extra));
    events.push(`${label} spawn ${err} hasRef ${p.hasRef()}`);
    p.onexit = function(status, signal) {
      const id = asyncHooks.executionAsyncId();
      events.push(`${label} onexit ${typeof status} ${status} ${JSON.stringify(signal)} this=${this === p} ` +
        `args=${arguments.length} in=#${types.get(id)} kill after exit ${p.kill(15)} hasRef ${p.hasRef()}`);
      p.close(function(...rest) {
        events.push(`${label} closed this=${this === p} args=${rest.length} hasRef ${p.hasRef()} kill ${p.kill(15)}`);
        resolve();
      });
      p.close(() => events.push(`${label} second close`));
    };
    if (during) during(p);
  });
}

async function main() {
  hook.enable();
  await run('exit 0', ['exit 0']);
  await run('exit 3', ['exit 3']);
  await run('exit 255', ['exit 255']);
  await run('SIGTERM', ['sleep 5'], {}, (p) => events.push(`kill 0 ${p.kill(0)} kill 15 ${p.kill(15)}`));
  await run('SIGKILL', ['sleep 5'], {}, (p) => events.push(`kill SIGKILL ${p.kill(9)}`));
  await run('self SIGUSR1', ['kill -USR1 $$; sleep 1']);
  await run('kill string', ['sleep 5'], {}, (p) => events.push(`kill '15' ${p.kill('15')} kill {} ${p.kill({ valueOf() { return 0; } })}`));
  await run('unref', ['sleep 0.1'], {}, (p) => { p.unref(); events.push(`unref hasRef ${p.hasRef()}`); p.ref(); events.push(`ref hasRef ${p.hasRef()}`); });
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  hook.disable();
  for (const event of events) out(event);
  out('destroyed', destroyed.sort((a, b) => a - b).join(','));

  // Before a spawn, the handle methods do nothing.
  {
    const p = new Process();
    p.ref();
    p.unref();
    out('unspawned', p.hasRef(), p.close(() => out('not called')));
  }

  // The options, as the child sees them.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'process-wrap-dump-'));
  const spawned = (args, extra) => new Promise((resolve) => {
    const p = new Process();
    const file = path.join(tmp, `out-${Math.random()}`);
    const fd = fs.openSync(file, 'w');
    const err = p.spawn(options(args, { stdio: [{ type: 'ignore' }, { type: 'fd', fd }, { type: 'fd', fd }], ...extra }));
    fs.closeSync(fd);
    p.onexit = (status) => { p.close(); resolve(`${err} ${status} ${fs.readFileSync(file, 'utf8').trim().split(tmp).join('<tmp>')}`); };
  });
  out('cwd', await spawned(['pwd'], { cwd: tmp }));
  out('cwd not a string', await spawned(['pwd'], { cwd: 42 }));
  out('empty cwd', (await spawned(['pwd'], { cwd: '' })).endsWith(process.cwd().split(tmp).join('<tmp>')));
  out('env', await spawned(['echo "$A|$B|$PATH" | cut -c1-12'], { envPairs: ['A=1', 'B=two words', 'PATH=/bin'] }));
  out('env not an array', await spawned(['echo "${A-unset}"'], { envPairs: 'A=1' }));
  out('args', await spawned(['printf "%s|" "$0" "$@"', 'zero', 'one', 'two words', '', 'ünï']));
  out('args coerced', await spawned(['printf "%s|" "$@"', 'x', 1, true, null, { toString() { return 'obj'; } }]));
  out('detached', await spawned(['[ "$(ps -o sid= -p $$ | tr -d " ")" = "$$" ] && echo leader || echo not'], { detached: true }));
  out('not detached', await spawned(['[ "$(ps -o sid= -p $$ | tr -d " ")" = "$$" ] && echo leader || echo not'], { detached: false }));
  out('own uid', await spawned(['id -u'], { uid: process.getuid(), gid: process.getgid() }) === `0 0 ${process.getuid()}`);
  out('stdio fds', await spawned(['echo out; echo err >&2']));

  // child_process over it.
  const run2 = (fn) => new Promise((resolve) => fn(resolve));
  out('execFile', await run2((done) => childProcess.execFile(sh, ['-c', 'echo hi; echo there >&2; exit 2'], (e, so, se) =>
    done(`${e && e.code} ${JSON.stringify(so)} ${JSON.stringify(se)}`))));
  out('exec', await run2((done) => childProcess.exec('echo $((6 * 7))', (e, so) => done(`${e} ${so.trim()}`))));
  out('spawn ENOENT', await run2((done) => childProcess.spawn('/nonexistent/program').on('error', (e) => done(`${e.code} ${e.syscall} ${e.path} ${e.spawnargs}`))));
  out('spawn signal', await run2((done) => {
    const c = childProcess.spawn(sh, ['-c', 'sleep 5']);
    c.on('exit', (code, signal) => done(`${code} ${signal} ${c.killed} ${c.signalCode} ${c.exitCode}`));
    c.kill('SIGINT');
  }));
  out('spawn stdin', await run2((done) => {
    const c = childProcess.spawn('cat');
    let got = '';
    c.stdout.on('data', (d) => { got += d; });
    c.on('close', (code) => done(`${code} ${JSON.stringify(got)}`));
    c.stdin.end('piped through\n');
  }));
  out('spawn inherit and ignore', await run2((done) => {
    const c = childProcess.spawn(sh, ['-c', 'exit 0'], { stdio: ['ignore', 'inherit', 'ignore'] });
    c.on('exit', (code) => done(`${code} ${c.stdout} ${c.stdin}`));
  }));
  out('spawn shell', await run2((done) => {
    let got = '';
    const c = childProcess.spawn('echo $0 | wc -c', { shell: true });
    c.stdout.on('data', (d) => { got += d; });
    c.on('close', (code) => done(`${code} ${got.trim()}`));
  }));
  out('spawn timeout', await run2((done) => {
    const c = childProcess.spawn(sh, ['-c', 'sleep 5'], { timeout: 50 });
    c.on('exit', (code, signal) => done(`${code} ${signal}`));
  }));
  out('spawn abort', await run2((done) => {
    const ac = new AbortController();
    const c = childProcess.spawn(sh, ['-c', 'sleep 5'], { signal: ac.signal });
    c.on('error', (e) => done(`${e.name} ${c.killed}`));
    ac.abort();
  }));
  const child = path.join(tmp, 'child.js');
  fs.writeFileSync(child, "process.on('message', (m) => { process.send({ echo: m, argv: process.argv.slice(2) }); process.disconnect(); });");
  out('fork', await run2((done) => {
    const c = childProcess.fork(child, ['a', 'b']);
    c.on('message', (m) => done(`${JSON.stringify(m)} ${c.connected}`));
    c.send({ n: 1 });
  }));
  out('fork exit', await run2((done) => {
    const c = childProcess.fork(child, [], { stdio: 'pipe' });
    c.on('exit', (code, signal) => done(`${code} ${signal}`));
    c.send('x');
  }));
  out('spawn wrap', await run2((done) => {
    // A socket's handle handed to a child as its stdout.
    const net = require('net');
    const server = net.createServer((socket) => {
      let got = '';
      socket.on('data', (d) => { got += d; });
      socket.on('end', () => { server.close(); done(JSON.stringify(got)); });
    });
    server.listen(0, '127.0.0.1', () => {
      const socket = net.connect(server.address().port, '127.0.0.1', () => {
        const c = childProcess.spawn(sh, ['-c', 'echo over the socket'], { stdio: ['ignore', socket, 'ignore'] });
        c.on('exit', () => socket.end());
      });
    });
  }));
  fs.rmSync(tmp, { recursive: true });
}
main();
