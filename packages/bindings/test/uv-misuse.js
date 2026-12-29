'use strict';
// The uv binding misused: the arguments that Node CHECKs or reads as raw memory, and stops on; errname's warning with
// process.emitWarning replaced, throwing, calling errname again, or gone, and with lib/'s options replaced; many
// envs (workers), each warned once, ended while they call; and memory over many rounds. Run with --expose-internals
// --expose-gc. Prints "uv misuse: ok".
const assert = require('assert');
const { internalBinding } = require('internal/test/binding');
const { spawnSync } = require('child_process');
const { Worker, isMainThread, parentPort } = require('worker_threads');
const uv = internalBinding('uv');

if (!isMainThread) {
  for (let i = 0; i < 300; i++) {
    assert.strictEqual(uv.errname(-2), 'ENOENT');
    assert.strictEqual(uv.getErrorMap().get(-13)[0], 'EACCES');
  }
  parentPort.postMessage(uv.getErrorMessage(-2));
  return;
}

function throws(fn, check) {
  let error;
  try { fn(); } catch (e) { error = e; }
  assert(error, `expected a throw from ${fn}`);
  if (check) check(error);
}
const rss = () => process.memoryUsage().rss;

if (process.argv[2] === 'pending') {
  // Run with --pending-deprecation: the warning, once, however emitWarning behaves.
  const realEmit = process.emitWarning;
  let calls = 0;
  process.emitWarning = function() {
    calls++;
    assert.strictEqual(uv.errname(-1), 'EPERM'); // again, from inside: no second warning, no loop
    throw new Error('from emitWarning');
  };
  throws(() => uv.errname(-1), (e) => assert.strictEqual(e.message, 'from emitWarning'));
  assert.strictEqual(uv.errname(-1), 'EPERM');
  assert.strictEqual(calls, 1);
  process.emitWarning = realEmit;
  // Workers inherit the flag, and each env warns once.
  let done = 0;
  for (let i = 0; i < 4; i++) {
    const w = new Worker(__filename);
    w.on('message', () => {});
    w.on('error', (e) => assert.fail(e));
    w.on('exit', () => { if (++done === 4) console.log('pending: ok'); });
  }
  return;
}
if (process.argv[2] === 'gone') {
  process.emitWarning = 5;
  assert.strictEqual(uv.errname(-2), 'ENOENT');
  delete globalThis.process;
  assert.strictEqual(uv.errname(-2), 'ENOENT');
  console.log('gone: ok');
  return;
}
if (process.argv[2] === 'options') {
  const options = internalBinding('options');
  // The option is read from the process itself, so what lib/ is told of it makes no difference.
  options.getCLIOptionsValues = () => { throw new Error('no options'); };
  assert.strictEqual(uv.errname(-2), 'ENOENT');
  options.getCLIOptionsValues = () => ({ '--pending-deprecation': 'yes' });
  assert.strictEqual(uv.errname(-2), 'ENOENT');
  console.log('options: ok');
  return;
}

// What Node CHECKs, or reads as memory, and stops on: these throw.
for (const bad of [null, true, false, 'x', '-1', {}, [], Symbol('s'), -1n, () => -1, new Number(-1)]) {
  throws(() => uv.errname(bad), (e) => assert(e instanceof TypeError, e.stack));
  throws(() => uv.getErrorMessage(bad), (e) => assert(e instanceof TypeError, e.stack));
}
for (const bad of [0, -0, 1, 0.5, -0.5, 2147483647, 1e-300]) {
  throws(() => uv.errname(bad), (e) => assert(e instanceof RangeError, e.stack));
  throws(() => uv.getErrorMessage(bad), (e) => assert(e instanceof RangeError, e.stack));
}
assert.strictEqual(uv.errname(), 'Unknown system error -2147483648');

for (const [mode, args] of [['pending', ['--pending-deprecation']], ['gone', ['--pending-deprecation']],
  ['options', []]]) {
  const r = spawnSync(process.execPath, [...args, '--expose-internals', '--no-warnings', __filename, mode],
    { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, `${mode}: ${r.stderr}`);
  assert.strictEqual(r.stdout.trim(), `${mode}: ok`);
}

// Workers, each with its own markers, and ended while they call.
let left = 8;
for (let i = 0; i < 8; i++) {
  const w = new Worker(__filename);
  w.on('message', (m) => assert.strictEqual(m, 'no such file or directory'));
  w.on('error', (e) => assert.fail(e));
  if (i % 3 === 0) setTimeout(() => w.terminate(), i * 2);
  w.on('exit', () => { if (--left === 0) rounds(); });
}

// Memory over many rounds.
function rounds() {
  globalThis.gc();
  const before = rss();
  for (let round = 0; round < 20; round++) {
    for (let i = 0; i < 300; i++) uv.getErrorMap();
    for (let i = 0; i < 20000; i++) {
      uv.errname(-1 - (i % 5000));
      uv.getErrorMessage(-1 - (i % 5000));
    }
    globalThis.gc();
  }
  globalThis.gc();
  assert(rss() - before < 60e6, `rounds kept ${rss() - before} bytes`);
  console.log('uv misuse: ok');
}
