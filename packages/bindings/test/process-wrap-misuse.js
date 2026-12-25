'use strict';
// The process_wrap binding misused: options of the wrong kinds, stdio handles that are not streams or are closed, a
// second spawn and one from inside an option's getter, the methods on wrong receivers and before a spawn, re-entrant and
// throwing callbacks, Processes dropped open, workers torn down with children running, many children at once, and
// memory over many rounds. Run with --expose-internals --expose-gc. Prints "process_wrap misuse: ok".
const assert = require('assert');
const { internalBinding } = require('internal/test/binding');
const { Worker, isMainThread, workerData } = require('worker_threads');
const { Process } = internalBinding('process_wrap');
const { Pipe, constants: PipeConstants } = internalBinding('pipe_wrap');
const { TCP, constants: TCPConstants } = internalBinding('tcp_wrap');

const sh = '/bin/sh';
const ignore = [{ type: 'ignore' }, { type: 'ignore' }, { type: 'ignore' }];
const options = (script, extra = {}) =>
  ({ file: sh, args: [sh, '-c', script], envPairs: [], stdio: ignore, ...extra });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

if (!isMainThread) {
  // Children running, and Processes open, while the worker is terminated.
  const pids = [];
  for (let i = 0; i < 4; i++) {
    const p = new Process();
    assert.strictEqual(p.spawn(options('sleep 30')), 0);
    pids.push(p.pid);
    p.onexit = () => p.close();
  }
  const q = new Process();
  q.spawn(options('exit 0'));
  q.onexit = () => q.close(() => {});
  workerData.port.postMessage(pids);
  if (workerData.spin) { const end = Date.now() + 200; while (Date.now() < end); }
  return;
}

function throws(fn, check) {
  let threw = false;
  try { fn(); } catch (e) { threw = true; check(e); }
  assert(threw, `${fn} did not throw`);
}
const typeError = (code) => (e) => { assert(e instanceof TypeError, e); if (code) assert.strictEqual(e.code, code); };
const exited = (p) => new Promise((resolve) => { p.onexit = (status, signal) => p.close(() => resolve([status, signal])); });
const rss = () => process.memoryUsage().rss;

async function main() {
  // Options of the wrong kinds: each throws, and the Process can be spawned after.
  const bad = [
    'x', 1, null, undefined,
    { ...options('exit 0'), file: 1 },
    { ...options('exit 0'), file: undefined },
    { ...options('exit 0'), uid: 1.5 },
    { ...options('exit 0'), gid: '0' },
    { ...options('exit 0'), uid: -0 },
    { ...options('exit 0'), uid: 2 ** 31 },
    { ...options('exit 0'), stdio: {} },
    { ...options('exit 0'), stdio: [1] },
    { ...options('exit 0'), stdio: [null] },
    { ...options('exit 0'), stdio: [{ type: 'pipe' }] },
    { ...options('exit 0'), stdio: [{ type: 'pipe', handle: {} }] },
    { ...options('exit 0'), stdio: [{ type: 'wrap', handle: new Process() }] },
    { ...options('exit 0'), stdio: [{ type: 'overlapped', handle: 1 }] },
    { ...options('exit 0'), stdio: [{ type: 'fd' }] },
    { ...options('exit 0'), stdio: [{ type: 'fd', fd: '1' }] },
    { ...options('exit 0'), stdio: [{ type: 7 }] },
  ];
  for (const o of bad) {
    const p = new Process();
    throws(() => p.spawn(o), typeError());
    assert.strictEqual(p.hasRef(), false);
    assert.strictEqual(p.kill(15), -3);
    assert.strictEqual(p.spawn(options('exit 4')), 0);
    assert.deepStrictEqual(await exited(p), [4, '']);
  }
  {
    // A closed Pipe is refused, a closing one too.
    const pipe = new Pipe(PipeConstants.SOCKET);
    await new Promise((resolve) => pipe.close(resolve));
    const p = new Process();
    throws(() => p.spawn(options('exit 0', { stdio: [{ type: 'pipe', handle: pipe }] })), (e) => assert.strictEqual(e.code, 'ERR_INVALID_STATE'));
    const closing = new Pipe(PipeConstants.SOCKET);
    closing.close();
    throws(() => p.spawn(options('exit 0', { stdio: [{ type: 'pipe', handle: closing }] })), (e) => assert.strictEqual(e.code, 'ERR_INVALID_STATE'));
    // One closed by a getter read after its entry.
    const late = new Pipe(PipeConstants.SOCKET);
    const o = options('exit 0', { stdio: [{ type: 'pipe', handle: late }] });
    Object.defineProperty(o, 'detached', { get() { late.close(); return false; } });
    throws(() => p.spawn(o), (e) => assert.strictEqual(e.code, 'ERR_INVALID_STATE'));
    // A TCP for a pipe is libuv's EINVAL; the handle is made, as after any error.
    const tcp = new TCP(TCPConstants.SOCKET);
    assert.strictEqual(p.spawn(options('exit 0', { stdio: [{ type: 'pipe', handle: tcp }] })), -22);
    assert.strictEqual(p.hasRef(), true);
    throws(() => p.spawn(options('exit 0')), (e) => assert.strictEqual(e.code, 'ERR_INVALID_STATE'));
    await new Promise((resolve) => p.close(resolve));
    tcp.close();
  }
  {
    // Getters that throw, and ones that spawn, close, kill or ref the Process being spawned.
    const p = new Process();
    throws(() => p.spawn({ get file() { throw new RangeError('file'); } }), (e) => assert.strictEqual(e.message, 'file'));
    throws(() => p.spawn({ ...options('exit 0'), get stdio() { throw new RangeError('stdio'); } }), (e) => assert.strictEqual(e.message, 'stdio'));
    let inner;
    const o = options('exit 5');
    Object.defineProperty(o, 'envPairs', { get() {
      try { p.spawn(options('exit 6')); } catch (e) { inner = e.code; }
      p.close(() => assert.fail('closed before the spawn'));
      p.ref(); p.unref();
      assert.strictEqual(p.kill(9), -3);
      return [];
    } });
    assert.strictEqual(p.spawn(o), 0);
    assert.strictEqual(inner, 'ERR_INVALID_STATE');
    assert.deepStrictEqual(await exited(p), [5, '']);
    // Args that are not strings, and fds as Int32Value takes them: 2 ** 32 is 0, -1 is libuv's EBADF.
    const q = new Process();
    const args = [sh, '-c', 'exit $#'];
    for (let i = 0; i < 101; i++) args.push({ toString() { return `a${i}`; } });
    assert.strictEqual(q.spawn({ ...options(''), args, stdio: [{ type: 'fd', fd: 0 }, { type: 'fd', fd: 2 ** 32 }, { type: 'ignore' }] }), 0);
    assert.deepStrictEqual(await exited(q), [100, '']);
    const r = new Process();
    assert(r.spawn({ ...options(''), args, stdio: [{ type: 'fd', fd: -1 }] }) < 0);
    await new Promise((resolve) => r.close(resolve));
  }

  // Wrong receivers.
  const methods = ['spawn', 'kill', 'close', 'ref', 'unref', 'hasRef'];
  const proto = Process.prototype;
  for (const name of methods) {
    const fn = proto[name] ?? Object.getPrototypeOf(proto)[name];
    for (const receiver of [undefined, null, {}, 1, proto, Object.getPrototypeOf(proto), new (internalBinding('signal_wrap').Signal)()]) {
      throws(() => fn.call(receiver, options('exit 0')), typeError());
    }
  }
  throws(() => Process(), typeError());

  // Re-entrant and throwing callbacks.
  {
    const p = new Process();
    p.spawn(options('exit 0'));
    let closes = 0;
    await new Promise((resolve) => {
      p.onexit = function() {
        p.close(() => { closes++; p.close(); p.ref(); p.kill(9); assert.strictEqual(p.hasRef(), false); resolve(); });
        p.close(() => closes++);
        p.unref(); p.ref();
        assert.strictEqual(p.hasRef(), true);  // closing is alive, as in Node
        assert.throws(() => p.spawn(options('exit 0')), { code: 'ERR_INVALID_STATE' });
      };
    });
    assert.strictEqual(closes, 1);
    await new Promise((resolve) => setImmediate(resolve));  // the close callback's microtasks run inside it
    assert.strictEqual(p.hasRef(), undefined);
    assert.strictEqual(p.spawn(options('exit 0')), undefined);
    assert.strictEqual(p.kill(9), undefined);
  }
  {
    const caught = [];
    const handler = (e) => caught.push(e.message);
    process.on('uncaughtException', handler);
    const p = new Process();
    p.spawn(options('exit 0'));
    await new Promise((resolve) => {
      p.onexit = () => { p.close(() => { setImmediate(resolve); throw new Error('onclose'); }); throw new Error('onexit'); };
    });
    process.off('uncaughtException', handler);
    assert.deepStrictEqual(caught, ['onexit', 'onclose']);
    // onexit that is not a function, or a getter that throws.
    const q = new Process();
    q.spawn(options('exit 0'));
    q.onexit = 42;
    const r = new Process();
    r.spawn(options('exit 0'));
    const errors = [];
    process.on('uncaughtException', (e) => errors.push(e.message));
    Object.defineProperty(r, 'onexit', { get() { throw new Error('getter'); } });
    await new Promise((resolve) => setTimeout(resolve, 300));
    process.removeAllListeners('uncaughtException');
    assert.deepStrictEqual(errors, ['getter']);
    q.close(); r.close();
  }

  // Many children at once, killed with every signal kind, and kill's coercions.
  {
    const all = [];
    for (let i = 0; i < 200; i++) {
      const p = new Process();
      assert.strictEqual(p.spawn(options(i % 2 ? 'sleep 30' : 'exit 0')), 0);
      const done = exited(p);
      if (i % 2) assert.strictEqual(p.kill(i % 4 === 1 ? 9 : { valueOf: () => 15 }), 0);
      all.push(done);
    }
    const results = await Promise.all(all);
    for (let i = 0; i < results.length; i++) {
      assert.deepStrictEqual(results[i], i % 2 ? [0, i % 4 === 1 ? 'SIGKILL' : 'SIGTERM'] : [0, '']);
    }
    const p = new Process();
    p.spawn(options('sleep 30'));
    assert.strictEqual(p.kill(12345), -22);
    throws(() => p.kill({ valueOf() { throw new RangeError('signal'); } }), (e) => assert.strictEqual(e.message, 'signal'));
    assert.strictEqual(p.kill(Symbol.iterator.description.length && 9), 0);
    assert.deepStrictEqual(await exited(p), [0, 'SIGKILL']);
  }

  // Processes dropped: never spawned, spawned and closed, and errors whose handles were closed.
  for (let round = 0; round < 3; round++) {
    for (let i = 0; i < 300; i++) new Process();
    for (let i = 0; i < 50; i++) { const p = new Process(); p.spawn(options('exit 0', { file: '/nonexistent' })); p.close(); }
    globalThis.gc();
    await new Promise((resolve) => setImmediate(resolve));
  }

  // Workers torn down with children running: the children run on, and the env closes its handles.
  for (let i = 0; i < 12; i++) {
    const { port1, port2 } = new MessageChannel();
    const worker = new Worker(__filename, { workerData: { port: port2, spin: i % 3 === 0 }, transferList: [port2] });
    const pids = await new Promise((resolve) => port1.once('message', resolve));
    await worker.terminate();
    port1.close();
    for (const pid of pids) { assert(alive(pid), `child ${pid} died with its worker`); process.kill(pid, 'SIGKILL'); }
  }

  // Memory over many rounds.
  let before = 0;
  for (let round = 0; round < 40; round++) {
    const all = [];
    for (let i = 0; i < 25; i++) {
      const p = new Process();
      p.spawn(options('exit 0', { envPairs: ['A=' + 'x'.repeat(1000)], args: [sh, '-c', 'exit 0', ...Array(50).fill('arg')] }));
      all.push(exited(p));
    }
    await Promise.all(all);
    if (round === 10) { globalThis.gc(); before = rss(); }
  }
  globalThis.gc();
  assert(rss() - before < 40e6, `rounds kept ${rss() - before} bytes`);
  console.log('process_wrap misuse: ok');
}
main();
