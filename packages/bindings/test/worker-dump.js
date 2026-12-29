// What internalBinding('worker') has and does, and what worker_threads makes of it. Its lines are to be the same from
// Node and from Edge.js.
'use strict';
const { internalBinding } = require('internal/test/binding');
const { Worker, SHARE_ENV, MessageChannel, resourceLimits } = require('worker_threads');
const { createHook } = require('async_hooks');
const util = require('util');
const v8 = require('v8');
const b = internalBinding('worker');

process.removeAllListeners('warning');
process.on('warning', () => {});
const show = (label, value) => console.log(label, util.inspect(value, { depth: 4, breakLength: Infinity }));
// Edge.js keeps async_hooks' two ids on an object, where Node has them inside it.
const shape = (o) => Reflect.ownKeys(o).filter((k) => !/async_id_symbol/.test(String(k))).map((k) => {
  const d = Object.getOwnPropertyDescriptor(o, k);
  const bits = 'get' in d ? `${typeof d.get}/${typeof d.set}` : `${typeof d.value}:${+d.writable}`;
  return `${String(k)}:${bits}${+d.enumerable}${+d.configurable}`;
}).join(' ');
const thrown = (f) => { try { return ['no', f()]; } catch (e) { return [e.name, e.code, e.message]; } };
const limits = (...some) => new Float64Array(some.length ? some : [-1, -1, -1, -1]);
const handleOf = (w) => w[Object.getOwnPropertySymbols(w).find((s) => s.description === 'kHandle')];

// The binding on this thread.
show('binding', shape(b));
show('class', [b.Worker.name, b.Worker.length]);
show('prototype', shape(b.Worker.prototype));
show('above', [Object.getPrototypeOf(b.Worker.prototype).constructor.name, shape(Object.getPrototypeOf(b.Worker.prototype))]);
show('here', [b.threadId, b.threadName, b.isMainThread, b.isInternalThread, b.ownsProcessState, b.getEnvMessagePort(), resourceLimits]);
show('other receivers', ['startThread', 'hasRef', 'cpuUsage'].map((m) => thrown(() => b.Worker.prototype[m].call({}))));

// A worker that is not started.
{
  const w = new b.Worker(null, null, undefined, limits(), true, false, 'name');
  show('made', [shape(w), w.threadName, w.constructor.name, w.getProviderType(), w.messagePort.constructor.name]);
  show('made refs', [w.hasRef(), w.unref(), w.hasRef(), w.ref(), w.hasRef()]);
  show('made asks', [w.getResourceLimits(), w.loopStartTime(), w.loopIdleTime(), w.getHeapStatistics(), w.cpuUsage(),
    w.startCpuProfile(), w.stopCpuProfile(3), w.startHeapProfile(), w.stopHeapProfile(), w.takeHeapSnapshot(new Uint8Array(2))]);
  show('made stop', w.stopThread());
  const next = new b.Worker(null, null, undefined, limits(1, 2, 3, 4), true, false, undefined);
  show('next', [next.threadId - w.threadId, next.threadName, next.getResourceLimits()]);
}

// Names, arguments and environments.
const make = (env, args, name) => new b.Worker(null, env, args, limits(), true, false, name);
for (const [label, ...given] of [
  ['no name', null, undefined, undefined], ['null name', null, undefined, null], ['number name', null, undefined, 77],
  ['long name', null, undefined, 'é'.repeat(40)], ['object name', null, undefined, { toString: () => 'text' }],
  ['name throws', null, undefined, { toString() { throw new RangeError('name'); } }], ['symbol name', null, undefined, Symbol('s')],
  ['unknown argument', null, ['--nope'], ''], ['unknown arguments', null, ['--nope', '--nope2=3', '--no-warnings'], ''],
  ['a word', null, ['word', '--nope'], ''], ['a number', null, [5], ''], ['argument throws', null, [{ toString() { throw new RangeError('arg'); } }], ''],
  ['symbol argument', null, [Symbol('a')], ''], ['no value', null, ['--conditions'], ''], ['a value', null, ['--conditions', 'x'], ''],
  ['no such no', null, ['--no-conditions'], ''], ['not a flag', null, ['--no-warnings=1'], ''], ['underscores', null, ['--trace_warnings'], ''],
  ['heap argument', null, ['--max-old-space-size=100'], ''], ['process argument', null, ['--title=x'], ''],
  ['env', { A: 1 }, undefined, ''], ['env unknown', { NODE_OPTIONS: '--nope' }, undefined, ''], ['env quoted', { NODE_OPTIONS: '--no-warnings "x' }, undefined, ''],
  ['env of process', { NODE_OPTIONS: '--title=x' }, undefined, ''], ['env script', { NODE_OPTIONS: '--eval 1' }, undefined, ''],
  ['env spaces', { NODE_OPTIONS: ' --conditions "a b"  --no-warnings ' }, undefined, ''], ['env number', { NODE_OPTIONS: 5 }, undefined, ''],
  ['env symbol', { A: Symbol('v') }, undefined, ''], ['env throws', { get A() { throw new RangeError('env'); } }, undefined, ''],
  ['env and arguments', { NODE_OPTIONS: '--nope' }, ['--nope2'], ''],
]) {
  show(label, thrown(() => {
    const w = make(...given);
    return [shape(w), w.threadName, w.invalidExecArgv, w.invalidNodeOptions];
  }));
}

// Each option that there is: in a worker's arguments, and in its NODE_OPTIONS.
{
  const table = require('fs').readFileSync(require('path').join(__dirname, '../src/worker_options_table.cee'), 'utf8');
  const names = [...table.matchAll(/"([^"\\]*)/g)].map((found) => found[1]);
  for (const name of [...new Set(names)].filter((text) => /^-|^\[/.test(text)).sort()) {
    for (const word of [name, `${name}=1`, name.replace(/^--/, '--no-')]) {
      const one = make(undefined, [word], '').invalidExecArgv;
      const other = make({ NODE_OPTIONS: word }, undefined, '').invalidNodeOptions;
      console.log(word, JSON.stringify([one, other]));
    }
  }
}

const post = "const wt = require('worker_threads'); const post = (...a) => wt.parentPort.postMessage(a);";
const run = (code, options = {}, started = () => {}) => new Promise((resolve) => {
  // 'online' and 'error' come by another port than messages do, in either order.
  const seen = [], errors = [];
  let w;
  try { w = new Worker(post + code, { eval: true, ...options }); } catch (e) { return resolve(['thrown', e.code, e.message]); }
  w.on('message', (m) => seen.push(m));
  w.on('error', (e) => errors.push(['error', e.name, e.code, e.message]));
  w.on('online', () => seen.unshift('online'));
  w.on('exit', (code) => { seen.push(...errors, ['exit', code, w.threadId, w.threadName, w.resourceLimits]); resolve(seen); });
  started(w, seen);
});
const ask = (handle, method, ...given) => new Promise((resolve) => {
  const taker = handle[method](...given);
  if (taker === undefined) return resolve('nothing');
  taker.ondone = function(...told) { resolve([this === taker, taker, told]); };
});
const idle = 'setInterval(() => {}, 1000);';
const online = (f) => (w, seen) => w.on('online', () => f(w, seen));

(async () => {
  // Ends.
  show('ends', await run('1'));
  // With 0 when there was no env yet to stop, or else with 1.
  show('terminated at once', (await run('1', {}, (w) => w.terminate())).map(([what, code]) => [what, code === 0 || code === 1]));
  show('terminated', await run(idle, {}, online((w) => w.terminate())));
  show('terminated in a loop', await run('post(1); for (;;);', {}, (w) => w.on('message', () => w.terminate())));
  show('terminate says', await new Promise((resolve) => run(idle, {}, online(async (w) => resolve([await w.terminate(), await w.terminate()])))));
  show('exits', await run('process.on("exit", (c) => post("at exit", c)); process.exit(3)'));
  show('exit code', await run('process.exitCode = 4'));
  show('exits in exit', await run('process.on("exit", () => process.exit(9))'));
  show('throws', await run('throw new TypeError("t")'));
  show('rejects', await run('Promise.reject(new RangeError("r"))'));
  show('throws a value', await run('throw 5'));
  show('out of memory', await run('const a = []; for (;;) a.push([a])', { resourceLimits: { maxOldGenerationSizeMb: 20, maxYoungGenerationSizeMb: 4 } }));
  show('no such file', await new Promise((resolve) => new Worker('/nonexistent/file.js').on('error', (e) => resolve([e.code]))));

  // What a worker is told of itself.
  show('itself', await run(`const { internalBinding } = require('internal/test/binding'); const b = internalBinding('worker');
    post(Object.keys(b), b.isMainThread, b.isInternalThread, b.ownsProcessState, b.threadName, b.threadId === wt.threadId, b.resourceLimits.slice(2),
      b.getEnvMessagePort() === b.getEnvMessagePort(), b.getEnvMessagePort().constructor.name)`, { name: ' a name ', execArgv: ['--expose-internals'] }));
  // How much of the machine's memory a heap may have is the engine's to say: what the worker tells is to be what holds.
  show('limits', await run('const { maxYoungGenerationSizeMb: y, maxOldGenerationSizeMb: o, ...more } = wt.resourceLimits; post(more, y > 0, (y + o) * 1048576 === require("v8").getHeapStatistics().heap_size_limit)', {}, (w, seen) => seen.push(Object.keys(w.resourceLimits), w.resourceLimits.stackSizeMb)));
  show('limits given', await run('post(wt.resourceLimits)', { resourceLimits: { maxOldGenerationSizeMb: 50, maxYoungGenerationSizeMb: 8, stackSizeMb: 2 } }, (w, seen) => seen.push({ ...w.resourceLimits, codeRangeSizeMb: 'the thread sets it' })));
  show('heap limit', (await run('post(require("v8").getHeapStatistics().heap_size_limit)'))[1][0] === v8.getHeapStatistics().heap_size_limit);
  show('stack', (await Promise.all([1, 8].map((stackSizeMb) => run('let n = 0; const f = () => { n++; f(); }; try { f(); } catch {} post(n)', { resourceLimits: { stackSizeMb } }))))
    .map((seen) => seen[1][0]).reduce((small, large) => large > 4 * small));
  show('arguments', await run('post(process.execArgv, process.argv.length)', { execArgv: ['--no-warnings', '--trace_warnings', '--conditions', 'x', 'word', '--nope'] }));
  show('arguments kept', (await run('post(process.execArgv)'))[1]);

  // Environments.
  process.env.WORKER_DUMP = 'main';
  const inner = "const w = new wt.Worker('process.env.NEW = \"new\"; require(\"worker_threads\").parentPort.postMessage([process.env.WORKER_DUMP, process.env.OTHER])', { eval: true, env: wt.SHARE_ENV });" +
    "w.on('message', (m) => post(m)); w.on('exit', () => post(process.env.NEW));";
  const variables = () => [process.env.WORKER_DUMP, process.env.NEW, process.env.OTHER];
  show('env copied', await run('post(process.env.WORKER_DUMP); process.env.WORKER_DUMP = "child"; delete process.env.PATH; post(process.env.WORKER_DUMP, process.env.PATH)'));
  show('env after', [...variables(), typeof process.env.PATH]);
  show('env shared inside', await run(`process.env.WORKER_DUMP = "child"; process.env.OTHER = "other"; ${inner}`));
  show('env after', variables());
  show('env shared', await run(`process.env.WORKER_DUMP = "child"; process.env.OTHER = "other"; ${inner}`, { env: SHARE_ENV }));
  show('env after', variables());
  show('env given', await run('post(Object.entries(process.env), "b" in process.env, "z" in process.env, process.env.a)', { env: { b: 1, a: undefined, 5: 'x', '': 'e', 'k=v': 'q', é: 'ü' } }));
  show('env empty', await run('post(Object.keys(process.env)); process.env.x = 1; post(process.env.x, delete process.env.x, process.env.x)', { env: {} }));

  // What a worker is asked for.
  await run(idle, {}, online(async (w) => {
    const h = handleOf(w);
    show('runs', [h.hasRef(), h.unref(), h.unref(), h.hasRef(), h.ref(), h.hasRef(), h.loopStartTime() > 0, h.loopIdleTime() >= 0, Object.keys(h)]);
    show('started twice', w.threadId === h.threadId);
    let [me, taker, told] = await ask(h, 'cpuUsage');
    show('cpu usage', [me, taker, shape(taker), taker.constructor.name, taker.getProviderType(), told.length, told[0], shape(told[1]), Object.getPrototypeOf(told[1])]);
    [me, taker, told] = await ask(h, 'getHeapStatistics');
    show('heap statistics', [me, taker, taker.getProviderType(), told.length, shape(told[0]), Object.getPrototypeOf(told[0])]);
    show('a new taker', shape(new taker.constructor()));
    for (const [method, ...given] of [['stopCpuProfile', 99], ['stopHeapProfile']]) {
      [me, taker, told] = await ask(h, method, ...given);
      show(method, [me, taker, taker.getProviderType(), told.length, told[0].name, told[0].message, shape(told[0]), told[0].code]);
    }
    show('cpu profiles', [(await ask(h, 'startCpuProfile'))[2], (await ask(h, 'startCpuProfile'))[2]]);
    for (const id of [1, 2, 2]) {
      told = (await ask(h, 'stopCpuProfile', id))[2];
      show('cpu profile', [told[0]?.code ?? told[0], told[1] && Object.keys(JSON.parse(told[1])), told[1] && Object.keys(JSON.parse(told[1]).nodes[0])]);
    }
    show('heap profile', [(await ask(h, 'startHeapProfile'))[2], (await ask(h, 'startHeapProfile'))[2][0].code]);
    told = (await ask(h, 'stopHeapProfile'))[2];
    const profile = JSON.parse(told[1]);
    show('heap profile', [told[0], told[1].slice(0, 16), Object.keys(profile), Object.keys(profile.head), Object.keys(profile.head.callFrame)]);

    [me, taker, told] = await ask(h, 'takeHeapSnapshot', new Uint8Array([0, 0]));
    const stream = told[0];
    show('snapshot', [me, taker, taker.getProviderType(), told.length, stream.constructor.name, stream.getProviderType(), stream.fd, stream.bytesRead, stream.bytesWritten, stream.isStreamBase]);
    show('snapshot shape', [shape(stream), shape(Object.getPrototypeOf(stream)), Object.getPrototypeOf(Object.getPrototypeOf(stream)).constructor.name]);
    const { streamBaseState, kReadBytesOrError } = internalBinding('stream_wrap');
    const pieces = [];
    const sizes = [];
    stream.onread = (buffer) => { sizes.push(streamBaseState[kReadBytesOrError]); if (buffer) pieces.push(Buffer.from(buffer)); };
    show('snapshot stop', stream.readStop());
    show('snapshot read', [stream.readStart(), sizes.slice(0, -1).every((n) => n > 0 && n <= 65536), sizes.length > 3, sizes.at(-1), pieces.length === sizes.length - 1]);
    const text = Buffer.concat(pieces).toString();
    show('snapshot text', [text.slice(0, 20), ['snapshot', 'nodes', 'edges', 'strings'].every((k) => k in JSON.parse(text)), stream.bytesRead === Buffer.byteLength(text)]);
    show('snapshot again', [stream.readStart(), stream.readStop()]);
    w.terminate();
  }));
  await run(idle, {}, online(async (w) => {
    const usage = await w.cpuUsage();
    show('usage', [Object.keys(usage), usage.user > 0, thrown(() => handleOf(w).x)]);
    show('statistics', Object.keys(await w.getHeapStatistics()).length);
    const read = await w.getHeapSnapshot({ exposeInternals: true, exposeNumericValues: true });
    let text = '';
    for await (const piece of read) text += piece;
    show('snapshot', [read.constructor.name, typeof JSON.parse(text).snapshot.node_count]);
    const profile = await w.startCpuProfile();
    show('profile', [typeof JSON.parse(await profile.stop()).startTime]);
    const { eventLoopUtilization } = w.performance;
    show('utilization', [Object.keys(eventLoopUtilization()), eventLoopUtilization().active > 0]);
    await w.terminate();
    show('over', [handleOf(w), await w.cpuUsage().catch((e) => e.code), await w.getHeapSnapshot().catch((e) => e.code), eventLoopUtilization()]);
  }));
  {
    const kept = [];
    await run(idle, {}, online((w) => { kept.push(handleOf(w)); w.terminate(); }));
    const [h] = kept;
    show('handle over', [shape(h), h.messagePort, h.hasRef(), h.ref(), h.stopThread(), h.startThread(), h.getResourceLimits(), h.loopIdleTime(), h.loopStartTime(), h.cpuUsage(), h.getAsyncId?.()]);
  }
  show('in a loop', await run('post(1); for (;;);', {}, (w) => w.on('message', async () => {
    show('asked in a loop', [Object.keys(await w.cpuUsage()), Object.keys(await w.getHeapStatistics()).length]);
    w.terminate();
  })));

  // The binding alone: onexit, and what it is given.
  show('onexit', await new Promise((resolve) => {
    const w = new b.Worker(null, null, undefined, limits(), true, false, '');
    w.onexit = function(...told) { resolve([this === w, told, w.messagePort, Object.keys(w)]); };
    w.startThread();
    w.stopThread();
  }));

  // Resources.
  {
    const seen = [];
    const ids = new Map();
    const nameOf = (id) => ids.get(id) ?? 'other';
    const hook = createHook({
      init(id, type, trigger) { if (/WORKER|MESSAGEPORT|HEAPSNAPSHOT/.test(type)) { ids.set(id, type); seen.push(`init ${type} by ${nameOf(trigger)}`); } },
      before(id) { if (/WORKER|HEAPSNAPSHOT/.test(nameOf(id))) seen.push(`before ${nameOf(id)}`); },
      after(id) { if (/WORKER|HEAPSNAPSHOT/.test(nameOf(id))) seen.push(`after ${nameOf(id)}`); },
      destroy(id) { if (/WORKER/.test(nameOf(id))) seen.push(`destroy ${nameOf(id)}`); },
    }).enable();
    await run(idle, {}, online(async (w) => {
      const h = handleOf(w);
      for (const method of ['cpuUsage', 'getHeapStatistics', 'startCpuProfile', 'startHeapProfile', 'stopHeapProfile']) await ask(h, method);
      await ask(h, 'stopCpuProfile', 1);
      const stream = (await ask(h, 'takeHeapSnapshot', new Uint8Array(2)))[2][0];
      stream.onread = () => {};
      stream.readStart();
      w.terminate();
    }));
    await new Promise(setImmediate);
    hook.disable();
    // The worker's own destroy is told in this turn or in a later one.
    for (const line of seen.filter((s, i) => !/MESSAGEPORT|destroy WORKER$/.test(s) && s !== seen[i - 2])) console.log('resource', line);
  }
  await run(idle, {}, online((w) => {
    show('active', [process._getActiveHandles().map((h) => h.constructor.name).filter((n) => /Worker|Port/.test(n)), process.getActiveResourcesInfo().filter((n) => /Worker|Port/.test(n))]);
    w.terminate();
  }));

  // Workers of workers, which their parent's end ends.
  show('nested', await run(`const w = new wt.Worker("require('worker_threads').parentPort.postMessage(5); setInterval(() => {}, 1000)", { eval: true });
    w.on('message', (m) => { post(m); process.exit(6); });`));
  show('report', await run(`post(1); ${idle}`, { name: 'reported' }, (w) => w.on('message', () => {
    const { workers } = process.report.getReport();
    show('workers', [workers.length, workers[0].header.threadId === w.threadId, Object.keys(workers[0]).includes('javascriptStack')]);
    w.terminate();
  })));

  // An unref'd worker does not keep the process.
  const last = new Worker(idle, { eval: true });
  last.on('online', () => { last.unref(); show('unref', 'the end'); });
  process.on('exit', (code) => show('exit', code));
})();
