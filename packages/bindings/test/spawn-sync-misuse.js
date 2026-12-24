'use strict';
// The spawn_sync binding misused: what Node stops the process on (an empty stdio list, a stdio type it does not
// know, a pipe neither readable nor writable); stdio lists that are huge or only claim to be; input whose buffer is
// detached or changed by a later getter; huge argument lists and arguments; many fds; getters that throw or spawn at
// every step; timers left by a failed spawn; spawns in Workers, some ended while they run; and memory over many
// rounds. Run with --expose-internals --expose-gc. Prints "spawn_sync misuse: ok".
const assert = require('assert');
const { internalBinding } = require('internal/test/binding');
const cp = require('child_process');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const binding = internalBinding('spawn_sync');

const pipes = () => [{ type: 'pipe', readable: true }, { type: 'pipe', writable: true }, { type: 'pipe', writable: true }];
const run = (extra) => binding.spawn({ file: '/bin/sh', args: ['sh', '-c', 'echo ok'], stdio: pipes(), ...extra });
const stdout = (r) => r.output[1].toString();

if (!isMainThread) {
  for (let i = 0; i < workerData.rounds; i++) {
    const r = cp.spawnSync('sh', ['-c', 'echo w; head -c 70000 /dev/zero >&2'], { input: 'x' });
    assert.strictEqual(r.stdout.toString(), 'w\n');
    assert.strictEqual(r.stderr.length, 70000);
  }
  parentPort.postMessage('done');
  return;
}

function throws(fn, check) {
  let error;
  try { fn(); } catch (e) { error = e; }
  assert(error, `expected a throw from ${fn}`);
  if (check) check(error);
}

// What Node stops on: these run, or throw.
const empty = binding.spawn({ file: '/bin/true', args: ['true'], stdio: [] });
assert.deepStrictEqual([empty.status, empty.output], [0, []]);
for (const type of [undefined, null, 'overlapped', 'wrap', 'PIPE', 5, Symbol('t'), {}]) {
  throws(() => run({ stdio: [{ type }] }), (e) => {
    assert(e instanceof TypeError, e.stack);
    assert.strictEqual(e.code, 'ERR_INVALID_ARG_VALUE');
  });
}
throws(() => run({ stdio: [{ type: 'pipe', readable: false, writable: false }] }), (e) => assert(e instanceof TypeError));
throws(() => cp.spawnSync('true', [], { stdio: ['overlapped', 'pipe', 'pipe'] }), (e) => assert(e instanceof TypeError));
// A pipe made before the throw is closed with the loop.
throws(() => run({ stdio: [{ type: 'pipe', writable: true }, { type: 'nope' }] }));

// Long stdio lists, real or claimed.
const claimed = [];
claimed.length = 2 ** 32 - 1;
assert.strictEqual(run({ stdio: claimed }).error, -22);
const sparse = pipes();
sparse.length = 1e7;
assert.strictEqual(run({ stdio: sparse }).error, -22);
const wide = Array.from({ length: 200 }, (_, i) => (i % 3 === 1 ? { type: 'pipe', writable: true } : { type: 'ignore' }));
const wideResult = run({ stdio: wide });
assert.strictEqual(wideResult.status, 0);
assert.strictEqual(wideResult.output.length, 200);
assert.strictEqual(wideResult.output[1].toString(), 'ok\n');

// Input whose memory changes before the child reads it: it was copied when read.
{
  const input = new Uint8Array([104, 105, 10]);
  const stdio = pipes();
  stdio[0] = { type: 'pipe', readable: true, input };
  Object.defineProperty(stdio[1], 'type', {
    get() {
      structuredClone(input.buffer, { transfer: [input.buffer] });
      return 'pipe';
    },
  });
  const r = binding.spawn({ file: '/bin/cat', args: ['cat'], stdio });
  assert.strictEqual(stdout(r), 'hi\n');
  const changed = Buffer.from('abc');
  const stdio2 = pipes();
  stdio2[0] = { type: 'pipe', readable: true, input: changed };
  Object.defineProperty(stdio2[2], 'type', { get() { changed.fill(0x7a); return 'pipe'; } });
  assert.strictEqual(stdout(binding.spawn({ file: '/bin/cat', args: ['cat'], stdio: stdio2 })), 'abc');
}

// Huge argument lists and arguments.
{
  const many = cp.spawnSync('sh', ['-c', 'echo $#', 'sh', ...Array.from({ length: 20000 }, (_, i) => `a${i}`)]);
  assert.strictEqual(many.stdout.toString(), '20000\n');
  const tooBig = cp.spawnSync('echo', ['x'.repeat(4 * 1024 * 1024)]);
  assert.strictEqual(tooBig.error.code, 'E2BIG');
  const env = {};
  for (let i = 0; i < 5000; i++) env[`V${i}`] = `${i}`;
  assert.strictEqual(cp.spawnSync('sh', ['-c', 'echo $V4999'], { env }).stdout.toString(), '4999\n');
}

// Getters that throw or spawn, at every step, and the timer of a spawn that fails.
for (let depth = 0; depth < 3; depth++) {
  const options = { file: '/bin/sh', args: ['sh', '-c', 'echo outer'], stdio: pipes(), timeout: 5000 };
  Object.defineProperty(options, 'killSignal', {
    get() { return cp.spawnSync('sh', ['-c', 'echo inner'], { timeout: 5000 }).stdout.length; },
  });
  assert.strictEqual(stdout(binding.spawn(options)), 'outer\n');
}
for (let i = 0; i < 50; i++) {
  const r = binding.spawn({ file: '/no/such/file', args: ['x'], stdio: pipes(), timeout: 10000 });
  assert.strictEqual(r.error, -2);
}
const start = Date.now();
binding.spawn({ file: '/no/such/file', args: ['x'], stdio: pipes(), timeout: 2 ** 40 });
assert(Date.now() - start < 2000, 'a failed spawn does not wait for its timer');

// A grandchild that keeps the pipes open is cut off by the timeout, which closes them.
{
  const r = cp.spawnSync('sh', ['-c', '(sleep 3) & echo started'], { timeout: 300 });
  assert.strictEqual(r.stdout.toString(), 'started\n');
}

// Output larger than one chunk, on every pipe at once.
{
  const r = cp.spawnSync('sh', ['-c', 'head -c 300000 /dev/zero; head -c 200001 /dev/zero >&2; head -c 65536 /dev/zero >&3'], {
    stdio: ['pipe', 'pipe', 'pipe', 'pipe'], maxBuffer: Infinity,
  });
  assert.deepStrictEqual(r.output.map((b) => b && b.length), [null, 300000, 200001, 65536]);
}

// Workers, some ended while they spawn, then memory over many rounds.
let left = 6;
for (let i = 0; i < 6; i++) {
  const w = new Worker(__filename, { workerData: { rounds: 20 } });
  w.on('error', (e) => assert.fail(e));
  if (i % 2) setTimeout(() => w.terminate(), 30 * i);
  w.on('exit', () => { if (--left === 0) rounds(); });
}

function rounds() {
  globalThis.gc();
  const before = process.memoryUsage().rss;
  for (let round = 0; round < 6; round++) {
    for (let i = 0; i < 100; i++) {
      run({});
      run({ file: '/no/such/file' });
      run({ stdio: [{ type: 'pipe', readable: true, input: Buffer.alloc(100000) }, { type: 'pipe', writable: true }] });
      try { run({ stdio: [{ type: 'pipe', writable: true }, { type: 'nope' }] }); } catch {}
    }
    globalThis.gc();
  }
  globalThis.gc();
  const kept = process.memoryUsage().rss - before;
  assert(kept < 40e6, `rounds kept ${kept} bytes`);
  console.log('spawn_sync misuse: ok');
}
