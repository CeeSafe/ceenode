'use strict';
// The worker binding misused: wrong receivers and arguments (where Node aborts, this must throw); a worker started twice,
// from its own hooks, stopped at every stage, by its parent, by itself and by its parent's end; what it is asked for as it
// ends; a stream of a snapshot used wrongly; workers of workers that end first; an environment that many threads change;
// and memory over many rounds.
// Run with --expose-internals --expose-gc. Prints "worker misuse: ok".
const assert = require('assert');
const { createHook } = require('async_hooks');
const { Worker, SHARE_ENV, isMainThread, workerData, parentPort } = require('worker_threads');
const { internalBinding } = require('internal/test/binding');
const b = internalBinding('worker');

const throws = (fn, check) => {
  let error;
  try { fn(); } catch (e) { error = e; }
  assert(error, `did not throw: ${fn}`);
  if (check) assert.strictEqual(error.code, check, `${error.code} ${error.message}: ${fn}`);
  return error;
};
const limits = () => new Float64Array([-1, -1, -1, -1]);
const make = () => new b.Worker(null, null, ['--expose-internals', '--no-warnings'], limits(), true, false, '');
const handleOf = (w) => w[Object.getOwnPropertySymbols(w).find((s) => s.description === 'kHandle')];
const ended = (w) => new Promise((resolve) => w.on('error', () => {}).on('exit', resolve));
const turn = () => new Promise(setImmediate);
const asks = ['cpuUsage', 'getHeapStatistics', 'startCpuProfile', 'startHeapProfile', 'stopHeapProfile'];

if (!isMainThread) return child(workerData);

(async () => {
  // Arguments.
  throws(() => b.Worker(null, null, undefined, limits(), true, false, ''));
  for (const wrong of [undefined, null, [], [1, 2, 3, 4], new Float64Array(3), new Float64Array(5), new Uint8Array(32), new Float32Array(4)]) {
    throws(() => new b.Worker(null, null, undefined, wrong, true, false, ''), 'ERR_INVALID_ARG_TYPE');
  }
  for (const wrong of [undefined, null, 1, 'true', {}]) throws(() => new b.Worker(null, null, undefined, limits(), wrong, false, ''), 'ERR_INVALID_ARG_TYPE');
  throws(() => new b.Worker());
  // The same Float64Array read through a buffer that is not at its start, and one that is detached.
  assert.deepStrictEqual([...new b.Worker(null, null, undefined, new Float64Array(new Float64Array([9, 1, 2, 3, 4]).buffer, 8), true, false, '').getResourceLimits()], [1, 2, 3, 4]);
  const gone = limits();
  structuredClone(gone.buffer, { transfer: [gone.buffer] });
  throws(() => new b.Worker(null, null, undefined, gone, true, false, ''), 'ERR_INVALID_ARG_TYPE');
  // Arguments that change the list that is read, and one that is no list any more.
  const list = [{ toString() { list.length = 0; return '--no-warnings'; } }, '--nope'];
  new b.Worker(null, null, list, limits(), true, false, '');
  const names = { get a() { delete names.b; return 1; }, b: 2 };
  new b.Worker(null, names, undefined, limits(), true, false, '');
  new b.Worker(null, new Proxy({}, { ownKeys: () => ['x'], getOwnPropertyDescriptor: () => ({ value: 1, enumerable: true, configurable: true }) }), undefined, limits(), true, false, '');
  for (const word of ['--', '-', '', '\0', '--no-', '--=', '-r', '--import', '\ud800', '-'.repeat(1e6), '--conditions=' + 'x'.repeat(1e6), '--max-http-header-size=99999999999999999999999', '--stack-trace-limit=nan']) {
    new b.Worker(null, null, [word], limits(), true, false, '');
    new b.Worker(null, { NODE_OPTIONS: word }, undefined, limits(), true, false, '');
    new b.Worker(null, { NODE_OPTIONS: `"${word}\\` }, undefined, limits(), true, false, '');
  }

  // Receivers: every method of every class, on what is of another.
  const w = make();
  const methods = Object.getOwnPropertyNames(b.Worker.prototype).filter((name) => name !== 'constructor');
  for (const name of methods) {
    for (const wrong of [undefined, null, 1, {}, Object.create(w), w.messagePort, new Proxy(w, {}), b.Worker.prototype]) throws(() => b.Worker.prototype[name].call(wrong, 0));
  }
  throws(() => w.takeHeapSnapshot(), 'ERR_INVALID_ARG_TYPE');
  throws(() => w.takeHeapSnapshot(new Uint8Array(1)), 'ERR_INVALID_ARG_TYPE');
  throws(() => w.takeHeapSnapshot(new Uint16Array(2)), 'ERR_INVALID_ARG_TYPE');
  for (const wrong of [undefined, -1, 1.5, '1', 2 ** 32]) throws(() => w.stopCpuProfile(wrong), 'ERR_INVALID_ARG_TYPE');
  // One that was refused is no worker.
  const refused = new b.Worker(null, null, ['--nope'], limits(), true, false, '');
  for (const name of methods) assert.strictEqual(refused[name](0), undefined, name);

  // Started twice; its object made to lose what the binding set; ended before anything ran; onexit that throws.
  for (const stop of [true, false]) {
    const twice = make();
    const over = new Promise((resolve) => { twice.onexit = (...told) => { twice.startThread.call(make()); resolve(told); throw new Error('onexit'); }; });
    process.once('uncaughtException', (e) => assert.strictEqual(e.message, 'onexit'));
    Object.defineProperty(twice, 'messagePort', { value: 1, writable: false });
    twice.startThread();
    throws(() => twice.startThread(), 'ERR_INVALID_STATE');
    if (stop) twice.stopThread();
    else setTimeout(() => twice.stopThread(), 50);
    assert.strictEqual((await Promise.race([over, new Promise((r) => setTimeout(r, 3000, [0]))]))[0] <= 1, true);
    await turn();
  }
  process.removeAllListeners('uncaughtException');

  // From async_hooks' init, when the object is not yet all made.
  {
    const seen = [];
    const hook = createHook({ init(id, type, trigger, resource) {
      if (type !== 'WORKER') return;
      seen.push(resource);
      for (const name of methods) if (name !== 'startThread') { try { resource[name](0); } catch (e) { assert.strictEqual(e.code, 'ERR_INVALID_ARG_TYPE'); } }
      resource.startThread();
      resource.stopThread();
    } }).enable();
    make();
    hook.disable();
    assert.strictEqual(seen.length, 1);
    await new Promise((resolve) => { seen[0].onexit = resolve; });
  }

  // Stopped at every stage: before it is there, as it starts, and later.
  await Promise.all(Array.from({ length: 30 }, async (_, i) => {
    const worker = new Worker(__filename, { workerData: { part: 'spin' } });
    const over = ended(worker);
    if (i % 10 !== 0) await new Promise((r) => setTimeout(r, i * 5));
    await worker.terminate();
    assert((await over) <= 1);
  }));

  // Asked for things as it ends: whatever is not told is let go of.
  for (const how of ['terminate', 'exit', 'throw', 'end', 'memory']) {
    const worker = new Worker(__filename, { workerData: { part: 'asked', how }, resourceLimits: how === 'memory' ? { maxOldGenerationSizeMb: 24, maxYoungGenerationSizeMb: 2 } : {} });
    const over = ended(worker);
    await new Promise((resolve) => worker.once('online', resolve));
    let told = 0, asked = 0;
    const handle = handleOf(worker);
    for (let i = 0; i < 40; i++) {
      for (const name of asks) {
        const taker = handle[name]();
        if (!taker) continue;
        asked++;
        taker.ondone = (...all) => { told++; if (name === 'startCpuProfile' && all[1] % 2) handle.stopCpuProfile(all[1]); };
      }
      if (i === 5) handle.takeHeapSnapshot(new Uint8Array(2));
      if (i === 20 && how === 'terminate') worker.terminate();
      if (i % 4 === 0) await turn();
    }
    await over;
    assert(told <= asked);
    for (const name of methods) assert.strictEqual(handle[name](0), undefined, name);
  }

  // A taker's own object, and one whose ondone is none, or throws.
  {
    const worker = new Worker(__filename, { workerData: { part: 'idle' } });
    await new Promise((resolve) => worker.once('online', resolve));
    const handle = handleOf(worker);
    const taker = handle.cpuUsage();
    for (const name of methods) throws(() => handle[name].call(taker, 0));
    taker.ondone = 5;
    const next = handle.cpuUsage();
    await new Promise((resolve) => {
      process.once('uncaughtException', (e) => resolve(assert.strictEqual(e.message, 'ondone')));
      next.ondone = () => { throw new Error('ondone'); };
    });
    const [stream] = await new Promise((resolve) => { handle.takeHeapSnapshot(new Uint8Array(2)).ondone = (...all) => resolve(all); });
    const another = await new Promise((resolve) => { handle.takeHeapSnapshot(new Uint8Array(2)).ondone = resolve; });
    const { WriteWrap, ShutdownWrap } = internalBinding('stream_wrap');
    throws(() => stream.writeBuffer(new WriteWrap(), Buffer.from('x')));
    throws(() => stream.writeUtf8String(new WriteWrap(), 'x'));
    throws(() => stream.writev(new WriteWrap(), [Buffer.from('x')], true));
    throws(() => stream.shutdown(new ShutdownWrap()));
    for (const wrong of [{}, taker, worker, new stream.constructor()]) throws(() => stream.readStart.call(wrong));
    // onread that throws, that reads again, and that has room for little.
    let calls = 0;
    stream.onread = () => { calls++; assert.strictEqual(stream.readStart(), 0); throw new Error('onread'); };
    assert.strictEqual(throws(() => stream.readStart()).message, 'onread');
    assert.strictEqual(calls, 1);
    assert(stream.readStart() < 0);
    another.useUserBuffer(new Uint8Array(1000));
    let count = 0;
    another.onread = () => { count++; };
    assert.strictEqual(another.readStart(), 0);
    assert(count > 100);
    // A profile that is never stopped goes with the worker.
    handle.startCpuProfile();
    handle.startHeapProfile();
    await new Promise((resolve) => { handle.cpuUsage().ondone = resolve; });
    await worker.terminate();
  }

  // Workers of workers, which their parent ends before, in each way; and the process's report meanwhile.
  await Promise.all(['terminate', 'exit', 'throw', 'end'].map(async (how) => {
    const worker = new Worker(__filename, { workerData: { part: 'parent', how } });
    const over = ended(worker);
    await new Promise((resolve) => worker.once('message', resolve));
    process.report.getReport();
    if (how === 'terminate') await worker.terminate();
    else worker.postMessage(1);
    await over;
  }));

  // One environment, that threads change at once.
  {
    const some = Array.from({ length: 4 }, () => new Worker(__filename, { workerData: { part: 'env', deep: 2 }, env: SHARE_ENV }));
    assert.deepStrictEqual(await Promise.all(some.map(ended)), [0, 0, 0, 0]);
    const own = new Worker(__filename, { workerData: { part: 'env', deep: 0 }, env: { A: 1 } });
    assert.strictEqual(await ended(own), 0);
  }

  // Memory: objects that are never started, refused ones, and workers that run and are asked.
  const rounds = {
    unstarted: [200, 3000, async () => { make().messagePort.close(); }],
    refused: [200, 1500, async () => { new b.Worker(null, { NODE_OPTIONS: '--nope', B: 'x'.repeat(1000) }, undefined, limits(), true, false, ''); }],
    run: [12, 400000, async () => {
      const worker = new Worker(__filename, { workerData: { part: 'idle' } });
      await new Promise((resolve) => worker.once('online', resolve));
      const handle = handleOf(worker);
      for (const name of asks) await new Promise((resolve) => { handle[name]().ondone = resolve; });
      const stream = await new Promise((resolve) => { handle.takeHeapSnapshot(new Uint8Array(2)).ondone = resolve; });
      stream.onread = () => {};
      stream.readStart();
      await worker.terminate();
    }],
  };
  for (const [name, [times, most, round]] of Object.entries(rounds)) {
    const many = async () => { for (let i = 0; i < times; i++) await round(); };
    const settle = async () => { for (let i = 0; i < 4; i++) { gc(); await turn(); } return process.memoryUsage.rss(); };
    await many(); await many();
    // The allocator may take a large piece at once, in one measurement; what leaks grows in each.
    let before = await settle(), grown;
    for (let i = 0; i < 4; i++) {
      await many(); await many();
      const now = await settle();
      grown = (now - before) / (2 * times);
      before = now;
      if (grown < most) break;
    }
    assert(grown < most, `${name}: ${Math.round(grown)} bytes a round`);
  }

  // Workers that still run, and were just started, as the process ends.
  for (const part of ['idle', 'spin', 'parent', 'asked']) new Worker(__filename, { workerData: { part, how: 'none' } }).on('error', () => {});
  await new Promise((resolve) => setTimeout(resolve, 150));
  for (let i = 0; i < 4; i++) handleOf(new Worker(__filename, { workerData: { part: 'idle' } })).cpuUsage();
  make().startThread();
  console.log('worker misuse: ok');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });

function child({ part, how, deep }) {
  if (part === 'idle') setInterval(() => {}, 1000);
  if (part === 'spin') for (;;);
  if (part === 'asked') {
    setTimeout(() => {
      if (how === 'exit') process.exit(3);
      if (how === 'throw') throw new Error('the worker ends');
      if (how === 'memory') { const all = []; for (;;) all.push([all]); }
      if (how === 'none') setInterval(() => {}, 1000);
    }, 10);
  }
  if (part === 'parent') {
    const some = ['idle', 'spin', 'asked'].map((inner) => new Worker(__filename, { workerData: { part: inner, how: 'none' } }));
    Promise.all(some.map((w) => new Promise((resolve) => w.once('online', resolve)))).then(() => {
      for (const w of some) for (const name of asks) handleOf(w)[name]();
      parentPort.postMessage(1);
    });
    parentPort.once('message', () => {
      if (how === 'exit') process.exit();
      if (how === 'throw') throw new Error('the worker ends');
      for (const w of some) w.unref();
    });
  }
  if (part === 'env') {
    if (deep) for (let i = 0; i < 2; i++) new Worker(__filename, { workerData: { part, deep: deep - 1 }, env: SHARE_ENV });
    for (let i = 0; i < 3000; i++) {
      process.env[`WORKER_MISUSE_${i % 50}`] = 'x'.repeat(i % 300);
      delete process.env[`WORKER_MISUSE_${(i * 7) % 50}`];
      if (i % 100 === 0) Object.keys(process.env).map((name) => process.env[name]);
    }
  }
}
