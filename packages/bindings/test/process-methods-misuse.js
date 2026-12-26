'use strict';
// The process_methods binding misused: the calls where Node stops the process (arguments of the wrong kinds, counts
// or values), which throw here; arrays of the wrong kinds and lengths, detached and shrunk; the clock's buffer
// detached and replaced; a working directory that is gone; chdir in a worker; the mask read by many threads while
// one sets it; signal listeners added and removed; and memory over many rounds.
// Run with --expose-internals --expose-gc. Prints "process_methods misuse: ok".
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { Worker } = require('worker_threads');
const { internalBinding } = require('internal/test/binding');
const b = internalBinding('process_methods');

const threw = (f, what, kind = Error) => {
  let error;
  try { f(); } catch (e) { error = e; }
  assert(error instanceof kind, `${what}: ${error === undefined ? 'did not throw' : `threw ${error}`}`);
  return error;
};
const boom = { valueOf() { throw new RangeError('boom'); }, toString() { throw new RangeError('boom'); } };
const junk = [undefined, null, true, 0, 1, -1, 1.5, NaN, Infinity, 2 ** 32, 2 ** 53, 10n, 'x', '', Symbol('s'), {}, [], () => {}, new ArrayBuffer(16),
  new SharedArrayBuffer(16), new Uint8Array(16), new Float32Array(2), new Float64Array(1), new Float64Array(3), new Float64Array(64),
  new BigInt64Array(2), new DataView(new ArrayBuffer(16)), new Date(0), /x/, boom, Object.create(null), new Proxy({}, {}),
  new Proxy(new Float64Array(2), {})];
const prelude = "const { internalBinding } = require('internal/test/binding'); const b = internalBinding('process_methods');\n";
const child = (code, options = {}) => spawnSync(process.execPath, ['--no-warnings', '--expose-internals', '-e', prelude + code],
                                                { encoding: 'utf8', ...options });
const home = process.cwd();
const mask = b.umask(undefined);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-misuse-'));

// The functions that end or signal nothing, with nothing and with every kind of value in every place: an answer or
// an error, never a stop. execve is never given a string and two arrays at once, so it never runs anything.
{
  const safe = ['hrtime', 'hrtimeBigInt', 'chdir', 'umask', 'memoryUsage', 'constrainedMemory', 'availableMemory', 'rss', 'cpuUsage',
    'threadCpuUsage', 'resourceUsage', '_debugEnd', '_rawDebug', 'cwd', 'uptime', 'loadEnvFile', 'execve'];
  let calls = 0;
  for (const name of safe) {
    assert.strictEqual(typeof b[name], 'function', name);
    for (const x of junk) {
      const lists = [[x], [x, x], [x, x, x], [new Float64Array(2), x], [x, new Float64Array(16)], [x, [], x], [x, x, []], [x, x, x, x, x]];
      // A string alone would be written, or loaded, or gone to: those have their own cases below.
      for (const args of lists) {
        if (name === '_rawDebug' && typeof x === 'string' && args.length === 1) continue;
        try { b[name](...args); } catch (e) { assert(e instanceof Error, `${name}: threw ${String(e)}`); }
        calls++;
      }
    }
    try { b[name](); } catch (e) { assert(e instanceof Error); }
    b.chdir(home);
    b.umask(mask);
  }
  assert(calls > 4000);
  assert.strictEqual(b.cwd(), home);
  assert.strictEqual(b.umask(undefined), mask);
}

// The usage functions take a Float64Array of their own length, and nothing else.
{
  const lengths = { cpuUsage: 2, threadCpuUsage: 2, resourceUsage: 16, memoryUsage: 5 };
  for (const [name, count] of Object.entries(lengths)) {
    for (const x of junk) {
      if (require('util').types.isFloat64Array(x) && x.length === count) continue;
      const error = threw(() => b[name](x), `${name}(${typeof x})`, TypeError);
      assert.strictEqual(error.code, 'ERR_INVALID_ARG_TYPE');
    }
    threw(() => b[name](), `${name}()`, TypeError);
    for (const length of [0, 1, count - 1, count + 1, 1000]) {
      const array = new Float64Array(length).fill(-7);
      threw(() => b[name](array), `${name} with ${length}`, TypeError);
      assert(array.every((v) => v === -7), `${name} wrote into an array it refused`);
    }
    for (const Kind of [Float32Array, Uint8Array, BigUint64Array, Int32Array]) {
      threw(() => b[name](new Kind(count)), `${name}(${Kind.name})`, TypeError);
    }
    // Detached: it has no elements left.
    const detached = new Float64Array(count);
    structuredClone(detached.buffer, { transfer: [detached.buffer] });
    assert.strictEqual(detached.length, 0);
    threw(() => b[name](detached), `${name} detached`, TypeError);
    // Shrunk: one that tracks its buffer's length has fewer.
    const buffer = new ArrayBuffer(8 * count, { maxByteLength: 8 * count + 64 });
    const tracking = new Float64Array(buffer);
    b[name](tracking);
    buffer.resize(8 * (count - 1));
    threw(() => b[name](tracking), `${name} shrunk`, TypeError);
    buffer.resize(8 * count + 64);
    threw(() => b[name](tracking), `${name} grown`, TypeError);
    // One of a fixed length that no longer fits has none.
    const fixedBuffer = new ArrayBuffer(8 * count + 8, { maxByteLength: 8 * count + 64 });
    const fixed = new Float64Array(fixedBuffer, 8, count);
    b[name](fixed);
    fixedBuffer.resize(8 * count);
    threw(() => b[name](fixed), `${name} out of bounds`, TypeError);
    // Every number given is a number.
    const good = new Float64Array(count);
    for (let i = 0; i < 200; i++) b[name](good);
    assert(good.every((v) => Number.isFinite(v) && v >= 0), name);
  }
}

// The working directory and the mask.
{
  for (const args of [[], ['a', 'b'], [5], [null], [undefined], [{}], [['a']], [Buffer.from('/')], [Symbol('s')], [boom], [new String('/')]]) {
    const error = threw(() => b.chdir(...args), `chdir(${args.length})`, TypeError);
    assert.strictEqual(error.code, 'ERR_INVALID_ARG_TYPE');
  }
  assert.strictEqual(b.cwd(), home);
  // From a directory that is gone, the error has no path to name.
  const gone = path.join(tmp, 'gone');
  fs.mkdirSync(gone);
  b.chdir(gone);
  fs.rmdirSync(gone);
  const cwdError = threw(() => b.cwd(), 'cwd in a removed directory');
  assert.strictEqual(cwdError.code, 'ENOENT');
  assert.strictEqual(cwdError.syscall, 'uv_cwd');
  const error = threw(() => b.chdir('nowhere'), 'chdir from a removed directory');
  assert.deepStrictEqual({ ...error }, { errno: -2, code: 'ENOENT', syscall: 'chdir', path: '', dest: 'nowhere' });
  assert.strictEqual(error.message, "ENOENT: no such file or directory, chdir '' -> 'nowhere'");
  b.chdir(home);

  for (const args of [[], [undefined, 1], [0, 0], [-1], [1.5], [NaN], [-0], [2 ** 32], ['18'], ['0'], [null], [{}], [true], [18n], [boom]]) {
    const umaskError = threw(() => b.umask(...args), `umask of ${args.length}`, TypeError);
    assert.strictEqual(umaskError.code, 'ERR_INVALID_ARG_TYPE');
    assert.strictEqual(b.umask(undefined), mask);
  }
}

// _rawDebug, execve, _debugProcess and _kill refuse what they cannot use, before they do anything.
{
  for (const args of [[], ['a', 'b'], [5], [null], [{}], [boom], [new String('x')], [Buffer.from('x')]]) {
    threw(() => b._rawDebug(...args), '_rawDebug', TypeError);
  }
  for (const args of [[], ['/bin/echo'], ['/bin/echo', []], ['/bin/echo', ['echo'], undefined], ['/bin/echo', 'echo', []], ['/bin/echo', ['echo'], {}],
    [5, [], []], [null, [], []], [['/bin/echo'], [], []], [Buffer.from('/bin/echo'), [], []], [new String('/bin/echo'), [], []],
    ['/bin/echo', new Set(), []], ['/bin/echo', { length: 1, 0: 'echo' }, []], ['/bin/echo', [], 'A=1'], [boom, [], []]]) {
    const error = threw(() => b.execve(...args), 'execve', TypeError);
    assert.strictEqual(error.code, 'ERR_INVALID_ARG_TYPE');
  }
  // An element that cannot be read stops it; nothing was run.
  const trapped = ['echo', 'x'];
  Object.defineProperty(trapped, 1, { get() { throw new RangeError('element'); } });
  assert.strictEqual(threw(() => b.execve('/bin/echo', trapped, []), 'execve element', TypeError).code, 'ERR_INVALID_ARG_VALUE');
  assert.strictEqual(threw(() => b.execve('/bin/echo', [], trapped), 'execve variable', TypeError).code, 'ERR_INVALID_ARG_VALUE');

  threw(() => b._debugProcess(), '_debugProcess()', TypeError);
  for (const x of ['5', null, undefined, {}, [], 5n, true, boom, new Number(5)]) {
    assert.strictEqual(threw(() => b._debugProcess(x), `_debugProcess(${typeof x})`, TypeError).code, 'ERR_INVALID_ARG_TYPE');
  }
  for (const x of [NaN, Infinity, -Infinity, 2 ** 64, -(2 ** 70)]) {
    assert.strictEqual(threw(() => b._debugProcess(x), `_debugProcess(${x})`, RangeError).code, 'ERR_OUT_OF_RANGE');
  }
  assert.strictEqual(threw(() => b._debugProcess(4194000.5), '_debugProcess nobody').code, 'ESRCH');

  // Signal 0 asks only whether there is such a process, whatever the pid comes to.
  for (const x of junk) {
    let result;
    try { result = b._kill(x, 0); } catch (e) { assert(e instanceof Error); continue; }
    assert(Number.isInteger(result) && result <= 0, `_kill(${typeof x}, 0) gave ${result}`);
  }
  // No signal of any kind reaches a process that is not there.
  for (const x of junk) {
    let result;
    try { result = b._kill(4194000, x); } catch (e) { assert(e instanceof Error); continue; }
    assert(result === os.constants.errno.ESRCH * -1 || result === os.constants.errno.EINVAL * -1, `_kill(nobody, ${typeof x}) gave ${result}`);
  }
  assert.strictEqual(b._kill(), 0);
  assert.strictEqual(b._kill(process.pid), 0);
}

// abort cannot be made with `new`, as none of Node's can, and nothing aborts.
{
  threw(() => new b.abort(), 'new abort', TypeError);
  threw(() => Reflect.construct(b.abort, []), 'construct abort', TypeError);
  threw(() => Reflect.construct(b.abort, [], class {}), 'construct abort for a class', TypeError);
  assert.strictEqual(b.abort.prototype, undefined);
}

// The clock's buffer detached, replaced or resized under it, and the functions on other receivers: in a child, since
// process.hrtime() reads the same buffer.
{
  const r = child(`
    const h = b.hrtimeBuffer;
    const { hrtime, hrtimeBigInt } = b;
    hrtime(); hrtimeBigInt();
    hrtime.call({}); hrtime.call(null); hrtimeBigInt.call(5); Reflect.apply(hrtime, new Proxy({}, {}), [1, 2]);
    if (!(h[0] > 0 || h[1] > 0)) throw new Error('not written');
    b.hrtimeBuffer = new Uint32Array(3);
    b.hrtime();
    if (b.hrtimeBuffer[1] !== 0) throw new Error('wrote into a stand-in');
    b.hrtimeBuffer = 5;
    b.hrtime(); b.hrtimeBigInt();
    delete b.hrtimeBuffer;
    h.fill(0);
    b.hrtime();
    if (h[1] === 0) throw new Error('the buffer was let go');
    const moved = h.buffer.transfer();
    if (h.length !== 0) throw new Error('not detached');
    for (let i = 0; i < 1000; i++) { b.hrtime(); b.hrtimeBigInt(); }
    if (moved.byteLength !== 12) throw new Error('moved');
    globalThis.gc?.();
    b.hrtime();
    console.log('clock ok');
  `);
  assert.strictEqual(r.stdout, 'clock ok\n', r.stderr);
  assert.strictEqual(r.status, 0);
}

// The file of variables: paths of every kind, and files that are not files.
{
  for (const x of junk) {
    try { b.loadEnvFile(x); } catch (e) { assert(e instanceof Error); assert(['ENOENT', 'ERR_INVALID_ARG_TYPE'].includes(e.code), String(e.code)); }
  }
  assert.strictEqual(threw(() => b.loadEnvFile(tmp), 'a directory', TypeError).code, 'ERR_INVALID_ARG_TYPE');
  assert.strictEqual(threw(() => b.loadEnvFile(path.join(tmp, 'x'.repeat(5000))), 'a long path').code, 'ENOENT');
  // A path whose view is detached reads as empty.
  const view = Buffer.from(path.join(tmp, 'file.env'));
  const detached = new Uint8Array(view.length);
  detached.set(view);
  detached.buffer.transfer();
  assert.strictEqual(threw(() => b.loadEnvFile(detached), 'a detached path').code, 'ENOENT');
  // Names and values no environment can hold are passed over, and the rest is set.
  const file = path.join(tmp, 'odd.env');
  fs.writeFileSync(file, Buffer.concat([Buffer.from('=novalue\nPM_ODD_A=1\n'), Buffer.from([0x50, 0x4d, 0x5f, 0xff, 0xfe]), Buffer.from('=2\nPM_ODD_B='),
    Buffer.from([0xff, 0x00, 0x41]), Buffer.from('\nPM_ODD_C=3\n')]));
  b.loadEnvFile(file);
  assert.strictEqual(process.env.PM_ODD_A, '1');
  assert.strictEqual(process.env.PM_ODD_B, '\ufffd');
  assert.strictEqual(process.env.PM_ODD_C, '3');
  assert.strictEqual(process.env['PM_\ufffd\ufffd'], '2');
  for (const k of ['PM_ODD_A', 'PM_ODD_B', 'PM_ODD_C', 'PM_\ufffd\ufffd']) delete process.env[k];
  // A file with very many variables, twice: the second time it sets nothing.
  const many = Array.from({ length: 3000 }, (_, i) => `PM_MANY_${i}=${'v'.repeat(i % 50)}`).join('\n');
  fs.writeFileSync(file, many);
  b.loadEnvFile(file);
  assert.strictEqual(process.env.PM_MANY_2999, 'v'.repeat(2999 % 50));
  process.env.PM_MANY_7 = 'mine';
  b.loadEnvFile(file);
  assert.strictEqual(process.env.PM_MANY_7, 'mine');
  for (let i = 0; i < 3000; i++) delete process.env[`PM_MANY_${i}`];
}

// A signal JavaScript listens for does not run the exit hooks or end the process; once nothing listens, it does.
{
  const r = child(`
    const sig = require('os').constants.signals.SIGTERM;
    let seen = 0;
    const listener = () => { seen++; };
    for (let i = 0; i < 50; i++) { process.on('SIGTERM', listener); process.removeListener('SIGTERM', listener); }
    process.on('SIGTERM', listener);
    setInterval(() => {}, 1000);
    b._kill(process.pid, sig);
    b._kill(process.pid, sig);
    setTimeout(() => {
      console.log('seen', seen > 0);
      process.removeListener('SIGTERM', listener);
      b._kill(process.pid, sig);
      setTimeout(() => console.log('late'), 3000);
    }, 200);
  `);
  assert.strictEqual(r.stdout, 'seen true\n', r.stderr);
  assert.strictEqual(r.signal, 'SIGTERM');
}

async function threads() {
  // chdir is not a worker's to call: it throws, and the directory stays.
  const answer = await new Promise((resolve, reject) => {
    const w = new Worker(`
      const { parentPort } = require('worker_threads');
      const { internalBinding } = require('internal/test/binding');
      const b = internalBinding('process_methods');
      let error;
      try { b.chdir('/'); } catch (e) { error = e; }
      parentPort.postMessage([error && error.code, b.cwd()]);
    `, { eval: true });
    w.once('message', resolve);
    w.once('error', reject);
  });
  assert.deepStrictEqual(answer, ['ERR_WORKER_UNSUPPORTED_OPERATION', home]);

  // Reading the mask sets it for a moment: no thread sees that moment of another's.
  b.umask(0o27);
  const readers = [];
  for (let i = 0; i < 4; i++) {
    readers.push(new Promise((resolve, reject) => {
      const w = new Worker(`
        const { parentPort } = require('worker_threads');
        const { internalBinding } = require('internal/test/binding');
        const b = internalBinding('process_methods');
        const seen = new Set();
        for (let i = 0; i < 20000; i++) seen.add(b.umask(undefined));
        const array = new Float64Array(2);
        for (let i = 0; i < 2000; i++) { b.hrtime(); b.threadCpuUsage(array); b.cwd(); }
        parentPort.postMessage([...seen]);
      `, { eval: true });
      w.once('message', resolve);
      w.once('error', reject);
    }));
  }
  for (let i = 0; i < 20000; i++) assert.strictEqual(b.umask(undefined), 0o27);
  for (const seen of await Promise.all(readers)) assert.deepStrictEqual(seen, [0o27]);
  b.umask(mask);

  // A worker ended in the middle of its calls leaves nothing behind.
  for (let i = 0; i < 6; i++) {
    const w = new Worker(`
      const { parentPort } = require('worker_threads');
      const { internalBinding } = require('internal/test/binding');
      const b = internalBinding('process_methods');
      parentPort.postMessage('up');
      const array = new Float64Array(16);
      for (;;) { b.hrtime(); b.hrtimeBigInt(); b.resourceUsage(array); b.uptime(); b.rss(); }
    `, { eval: true });
    await new Promise((resolve) => w.once('message', resolve));
    await w.terminate();
  }
}

function memory() {
  const file = path.join(tmp, 'memory.env');
  fs.writeFileSync(file, Array.from({ length: 400 }, (_, i) => `PM_MEMORY_${i}="${'line\\n'.repeat(20)}" # note`).join('\n'));
  const two = new Float64Array(2);
  const five = new Float64Array(5);
  const sixteen = new Float64Array(16);
  const rss = [];
  for (let round = 0; round < 4; round++) {
    for (let i = 0; i < 300; i++) {
      b.loadEnvFile(file);
      for (let k = 0; k < 400; k += 37) delete process.env[`PM_MEMORY_${k}`];
      try { b.loadEnvFile(path.join(tmp, 'missing')); } catch {}
      try { b.chdir(path.join(tmp, 'missing')); } catch {}
      try { b.cpuUsage(five); } catch {}
      b.cwd(); b.hrtime(); b.hrtimeBigInt(); b.uptime(); b.rss(); b.umask(undefined);
      b.cpuUsage(two); b.threadCpuUsage(two); b.memoryUsage(five); b.resourceUsage(sixteen);
      b._kill(process.pid, 0);
      try { b._debugProcess(4194000); } catch {}
    }
    globalThis.gc();
    rss.push(b.rss());
  }
  for (let k = 0; k < 400; k++) delete process.env[`PM_MEMORY_${k}`];
  assert(rss[3] - rss[1] < 40 * 1024 * 1024, `rss grew from ${rss[1]} to ${rss[3]}`);
}

threads().then(() => {
  memory();
  assert.strictEqual(b.cwd(), home);
  assert.strictEqual(b.umask(undefined), mask);
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('process_methods misuse: ok');
}).catch((e) => { console.error(e); process.exitCode = 1; });
