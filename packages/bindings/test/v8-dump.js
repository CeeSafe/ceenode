'use strict';
// What internalBinding('v8'), 'heap_utils' and lib/'s v8 give, for a comparison with Node.js: run by
// both with --expose-internals, and the outputs diffed. Sizes and V8's own names differ with its version, so
// it is their kinds, order and sums that are printed.
const fs = require('fs');
const os = require('os');
const path = require('path');
const v8 = require('v8');
const { spawnSync } = require('child_process');
const { Worker, isMainThread } = require('worker_threads');
const { PerformanceObserver } = require('perf_hooks');
const { internalBinding } = require('internal/test/binding');
v8.setFlagsFromString('--expose-gc');
const gc = require('vm').runInNewContext('gc');

const show = (name, value) => console.log(name, typeof value === 'string' ? JSON.stringify(value) : require('util').inspect(value, { depth: 9, breakLength: 200 }));
const says = (name, fn) => { try { show(name, fn()); } catch (e) { console.log(name, 'throws', e.name, e.code, e.message, e.syscall, e.errno, e.path === undefined ? '' : path.basename(String(e.path))); } };
// V8's functions have arguments and caller where its API makes them, which N-API's classes have not.
const describe = (object) => Object.entries(Object.getOwnPropertyDescriptors(object)).map(([k, d]) => `${k}:${'value' in d ? typeof d.value : 'accessor'}${d.writable ? 'w' : ''}${d.enumerable ? 'e' : ''}${d.configurable ? 'c' : ''}${typeof d.value === 'function' ? '/' + d.value.name + '/' + d.value.length : ''}`).filter((line) => !/^(arguments|caller):/.test(line));
const kindOf = (value) => Array.isArray(value) ? value.map(kindOf).filter((k, i, all) => all.indexOf(k) === i) : value !== null && typeof value === 'object' ? Object.keys(value).map((k) => `${k}=${JSON.stringify(kindOf(value[k]))}`).join() : typeof value;

const binding = internalBinding('v8');
const heap = internalBinding('heap_utils');
for (const [name, object] of Object.entries({ v8: binding, heap })) {
  console.log(name, describe(object).join('\n  '));
}
for (const name of Object.keys(binding)) if (typeof binding[name] === 'number') console.log(name, binding[name]);
show('detail', describe(binding.detailLevel));
for (const name of ['heapStatisticsBuffer', 'heapCodeStatisticsBuffer', 'heapSpaceStatisticsBuffer']) console.log(name, binding[name].constructor.name, binding[name].length, binding[name].byteOffset);
show('GCProfiler', [describe(binding.GCProfiler), describe(binding.GCProfiler.prototype), Object.prototype.toString.call(new binding.GCProfiler())]);

// The heap.
const numbers = v8.getHeapStatistics();
show('statistics', kindOf(numbers));
show('sane', [numbers.total_heap_size >= numbers.used_heap_size, numbers.heap_size_limit > 1e8, numbers.used_heap_size > 1e6, numbers.malloced_memory > 0, numbers.peak_malloced_memory >= numbers.malloced_memory, numbers.does_zap_garbage, numbers.number_of_native_contexts, numbers.number_of_detached_contexts, numbers.total_global_handles_size > 0, numbers.used_global_handles_size > 0, numbers.external_memory > 0]);
const held = new ArrayBuffer(50 << 20);
show('external', Math.round((v8.getHeapStatistics().external_memory - numbers.external_memory) / (1 << 20)) >= 50 && held.byteLength);
show('code', [kindOf(v8.getHeapCodeStatistics()), Object.values(v8.getHeapCodeStatistics()).map((n) => n > 0)]);
const spaces = v8.getHeapSpaceStatistics();
show('spaces', [kindOf(spaces), spaces.length === binding.kHeapSpaces.length, ['read_only_space', 'new_space', 'old_space', 'code_space', 'large_object_space'].map((n) => binding.kHeapSpaces.includes(n)), spaces.find((s) => s.space_name === 'old_space').space_used_size > 1e5]);
const total = spaces.reduce((a, s) => a + s.space_used_size, 0);
show('near', Math.abs(total / v8.getHeapStatistics().used_heap_size - 1) < 0.2);
for (const level of ['detailed', 'brief', undefined]) {
  const cpp = v8.getCppHeapStatistics(level);
  show('cpp ' + level, [Object.keys(cpp), Object.getPrototypeOf(cpp), cpp.detail_level, Array.isArray(cpp.space_statistics), Array.isArray(cpp.type_names)]);
  for (const space of cpp.space_statistics.slice(0, 1)) show('space', [Object.keys(space), Object.getPrototypeOf(space), Object.keys(space.free_list_stats), Object.getPrototypeOf(space.free_list_stats)]);
}
says('cpp bad', () => v8.getCppHeapStatistics('other'));
says('tag', () => [typeof v8.cachedDataVersionTag(), v8.cachedDataVersionTag() === v8.cachedDataVersionTag(), v8.cachedDataVersionTag() > 0]);
says('seed', () => typeof binding.getHashSeed());
for (const text of ['', 'abc', 'é', '\xff', '\u0100', 'a\u{1f600}', 'x'.repeat(100000), 'ж'.repeat(10)]) says('one byte', () => [text.length, v8.isStringOneByteRepresentation(text)]);
for (const value of [undefined, 1, null, {}, Symbol('x')]) says('one byte bad', () => v8.isStringOneByteRepresentation(value));

// Flags.
says('flags', () => v8.setFlagsFromString('--allow-natives-syntax'));
says('native', () => new Function('return %GetOptimizationStatus(function f() {}) >= 0')());
says('flags off', () => v8.setFlagsFromString('--no_allow_natives_syntax'));
says('native off', () => new Function('return %GetOptimizationStatus(function f() {}) >= 0')());
for (const value of [undefined, 1, null, {}, []]) says('flags bad', () => v8.setFlagsFromString(value));

// CPU profiles.
says('cpu', () => {
  const profile = v8.startCpuProfile();
  for (let i = 0, end = Date.now() + 40; Date.now() < end; i++) Math.sqrt(i);
  const text = profile.stop();
  const json = JSON.parse(text);
  return [profile.constructor.name, Object.keys(json), json.nodes.length > 1, json.samples.length > 0, json.samples.length === json.timeDeltas.length, json.endTime > json.startTime];
});
says('cpu raw', () => { const a = binding.startCpuProfile(); const b = binding.startCpuProfile(); const out = [typeof a, b - a, typeof binding.stopCpuProfile(b), typeof binding.stopCpuProfile(a)]; return out; });
says('cpu again', () => binding.stopCpuProfile(1));
says('cpu none', () => binding.stopCpuProfile(4000000000));

// The record of the garbage collections.
{
  const profiler = new v8.GCProfiler();
  show('gc early stop', profiler.stop());
  show('gc start', profiler.start());
  for (let i = 0; i < 3; i++) gc();
  gc({ type: 'minor' });
  const record = profiler.stop();
  show('gc', [Object.keys(record), record.version, record.endTime >= record.startTime, Math.abs(record.startTime - Date.now()) < 60000, record.statistics.length >= 4]);
  show('gc one', kindOf(record.statistics[0]));
  show('gc types', [...new Set(record.statistics.map((s) => s.gcType))].filter((t) => /Scavenge|MarkSweepCompact/.test(t)).sort());
  show('gc costs', record.statistics.every((s) => s.cost > 0 && s.beforeGC.heapStatistics.heapSizeLimit > 0));
  show('gc stop again', profiler.stop());
  show('gc start again', [profiler.start(), profiler.stop()?.statistics]);
  const raw = new binding.GCProfiler();
  show('gc raw', [raw.stop(), raw.start(), /^\{"version":1,"startTime":\d+,"statistics":\[\],"endTime":\d+\}$/.test(raw.stop()), raw.stop()]);
}

// Objects by their prototype.
{
  class Seen {} class Under extends Seen {} class Never {}
  const all = [new Seen(), new Under(), new Under()];
  for (const prototype of [undefined, 1, 'x', null, Symbol('x')]) says('query none', () => { function Odd() {} Odd.prototype = prototype; return v8.queryObjects(Odd); });
  says('query', () => [all.length, v8.queryObjects(Seen), v8.queryObjects(Under, { format: 'summary' }), v8.queryObjects(Never, { format: 'count' })]);
  for (const args of [[], [1], [Seen, 1], [Seen, { format: 'x' }]]) says('v8.query bad', () => v8.queryObjects(...args));
}

// Snapshots.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ceenode-heap-'));
process.chdir(dir);
const summary = (text) => { const json = JSON.parse(text); const { meta, node_count: n, edge_count: e } = json.snapshot; return [Object.keys(json).filter((k) => !k.startsWith('scope')), meta.node_types[0].length > 5, json.nodes.length === n * meta.node_fields.length, json.edges.length === e * meta.edge_fields.length, json.strings.length > 100]; };
says('write', () => { const name = v8.writeHeapSnapshot('a.heapsnapshot'); return [name, (fs.statSync(name).mode & 0o777).toString(8), summary(fs.readFileSync(name))]; });
says('write unnamed', () => { const name = v8.writeHeapSnapshot(); return [name.replace(`.${process.pid}.`, '.pid.').replace(/\d+/g, (d) => '#' + d.length), name.split('.').slice(3, 5).map((n, i) => +n === [process.pid, 0][i]), fs.existsSync(name)]; });
says('write over', () => { fs.writeFileSync('b', 'x'.repeat(1e8)); v8.writeHeapSnapshot('b'); return [fs.statSync('b').size < 1e8, summary(fs.readFileSync('b'))]; });
says('write buffer', () => v8.writeHeapSnapshot(Buffer.from('c.heapsnapshot')));
says('write url', () => v8.writeHeapSnapshot(require('url').pathToFileURL(path.join(dir, 'd'))).endsWith('/d'));
says('write folder', () => v8.writeHeapSnapshot('/'));
says('write nowhere', () => v8.writeHeapSnapshot('none/none'));
if (fs.existsSync('/dev/full')) says('write full', () => v8.writeHeapSnapshot('/dev/full'));
for (const value of [1, null, {}, 'a\0b']) says('write bad', () => v8.writeHeapSnapshot(value));
for (const value of [1, null, 'x', { exposeInternals: 1 }, { exposeNumericValues: 'x' }]) says('options bad', () => v8.writeHeapSnapshot('e', value));
says('numbers', () => {
  globalThis.numbered = { numberedOnly: 987654.25 };
  const plain = fs.readFileSync(v8.writeHeapSnapshot('f'), 'utf8').includes('987654.25');
  return [plain, fs.readFileSync(v8.writeHeapSnapshot('f', { exposeNumericValues: true }), 'utf8').includes('987654.25')];
});
{
  const stream = v8.getHeapSnapshot();
  console.log('stream', stream.constructor.name, Object.getPrototypeOf(stream) !== null, stream.readableHighWaterMark, stream.destroyed);
  const raw = heap.createHeapSnapshotStream(new Uint8Array(2));
  console.log('raw', raw.constructor.name, describe(raw).join(), describe(Object.getPrototypeOf(raw)).join('\n  '), describe(Object.getPrototypeOf(Object.getPrototypeOf(raw))).join('\n  '));
  console.log('raw', raw.fd, raw.bytesRead, raw.bytesWritten, raw.isStreamBase, raw.getAsyncId() > 0);
  const parts = [];
  stream.on('data', (part) => parts.push(part));
  stream.on('end', () => {
    console.log('ended', summary(Buffer.concat(parts)));
    stream.on('close', () => { console.log('closed', stream.destroyed); later(); });
  });
}

function later() {
  // Collections as entries.
  const observer = new PerformanceObserver((list, own) => {
    const entries = list.getEntries();
    own.disconnect();
    show('entry', [entries.length > 0, kindOf(entries[0]), entries.every((e) => e.name === 'gc' && e.entryType === 'gc' && e.duration > 0 && e.startTime > 0), Object.keys(entries[0].detail)]);
    show('details', [...new Set(entries.map((e) => `${e.detail.kind}/${e.detail.flags}`))].filter((d) => d === '4/4' || d.startsWith('1/')));
    gc();
    setTimeout(limits, 10);
  });
  observer.observe({ entryTypes: ['gc'] });
  gc();
  gc({ type: 'minor' });
  setTimeout(() => {}, 50);
}

function limits() {
  for (const value of [0, -1, 1.5, 'x', undefined, 2 ** 40]) says('near limit bad', () => v8.setHeapSnapshotNearHeapLimit(value));
  const fill = 'const all = []; while (true) all.push(new Array(1000).fill({}).map(() => ({ x: Math.random() })));';
  const ends = (file) => {
    const fd = fs.openSync(file); const part = Buffer.alloc(20); const read = (at) => part.toString('latin1', 0, fs.readSync(fd, part, 0, 20, at));
    const said = read(0).startsWith('{"snapshot":{') && read(fs.fstatSync(fd).size - 20).trimEnd().endsWith(']}');
    fs.closeSync(fd);
    fs.rmSync(file);
    return said;
  };
  const run = (name, flags, code) => {
    const folder = fs.mkdtempSync(path.join(dir, 'near-'));
    const { status, signal, stderr } = spawnSync(process.execPath, [...flags, '-e', code], { cwd: folder, encoding: 'utf8', timeout: 120000 });
    const files = fs.readdirSync(folder, { recursive: true }).filter((n) => n.endsWith('.heapsnapshot'));
    console.log(name, signal ?? status, files.length, (stderr.match(/^Wrote snapshot to /gm) ?? []).length, files.every((n) => ends(path.join(folder, n))), files.map((n) => path.dirname(n)).join(), files.map((n) => n.split('.').slice(4, 6).join('.')).sort().join());
  };
  run('near flag', ['--max-old-space-size=20', '--heapsnapshot-near-heap-limit=1'], fill);
  run('near two', ['--max-old-space-size=20', '--heapsnapshot-near-heap-limit=2'], fill);
  run('near dir', ['--max-old-space-size=20', '--heapsnapshot-near-heap-limit=1', '--diagnostic-dir=other'], 'require("fs").mkdirSync("other");' + fill);
  run('near api', ['--max-old-space-size=20'], 'require("v8").setHeapSnapshotNearHeapLimit(1); require("v8").setHeapSnapshotNearHeapLimit(5);' + fill);
  run('near worker', ['--heapsnapshot-near-heap-limit=1'], `const w = new (require('worker_threads').Worker)(${JSON.stringify(fill)}, { eval: true, resourceLimits: { maxOldGenerationSizeMb: 20 } }); w.on('error', (e) => { if (e.code !== 'ERR_WORKER_OUT_OF_MEMORY') process.exit(3); });`);
  run('signal', ['--heapsnapshot-signal=SIGUSR2'], `process.kill(process.pid, 'SIGUSR2'); const t = setInterval(() => { if (require('fs').readdirSync('.').length) clearInterval(t); }, 20);`);
  run('no loop', [], `const { PerformanceObserver } = require('perf_hooks'); new PerformanceObserver(() => {}).observe({ entryTypes: ['gc'] });`);
  const permit = (args) => spawnSync(process.execPath, ['--permission', '--allow-fs-read=*', ...args, '-e', `for (const n of ['x.heapsnapshot', undefined]) { try { require('v8').writeHeapSnapshot(n); console.log('wrote'); } catch (e) { console.log(e.code, e.permission, require('path').basename(e.resource) === ${JSON.stringify(path.basename(dir))} || e.resource); } }`], { encoding: 'utf8' }).stdout;
  show('refused', permit([]));
  show('allowed', permit(['--allow-fs-write=*']));
  // A worker's own.
  const worker = new Worker(`const v8 = require('v8'); const { parentPort } = require('worker_threads'); const p = new v8.GCProfiler(); p.start(); for (let i = 0; i < 2e5; i++) globalThis.x = new Array(20); const r = p.stop();
    const c = v8.startCpuProfile(); parentPort.postMessage([r.statistics.length > 0, JSON.parse(c.stop()).nodes.length > 0, v8.getHeapStatistics().heap_size_limit > 0, v8.writeHeapSnapshot().split('.').slice(4, 6).join('.').replace(/\\d+$/, '')]);`, { eval: true });
  worker.on('message', (said) => show('worker', said));
  worker.on('exit', (code) => {
    console.log('worker exit', code);
    process.chdir('/');
    fs.rmSync(dir, { recursive: true });
  });
}
