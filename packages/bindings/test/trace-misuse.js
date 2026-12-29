'use strict';
// Flags: --expose-internals
// What nothing in lib/ does to internalBinding('trace_events'), and traces that cannot be written: an error, or nothing,
// but the process goes on. Run as: <binary> --expose-internals trace-misuse.js
const assert = require('assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { internalBinding } = require('internal/test/binding');
const binding = internalBinding('trace_events');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-misuse-'));
process.chdir(base);
process.on('exit', () => { process.chdir('/'); fs.rmSync(base, { recursive: true, force: true }); });

const { CategorySet } = binding;
const odd = [undefined, null, 0, -1, 1.5, NaN, '', 'one', Symbol('s'), 5n, {}, [], () => {}, new Proxy({}, {}), new Uint8Array(4), { toString() { throw new Error('mine'); } }];
const tried = (run) => { try { return run(); } catch (error) { assert(error instanceof Error, String(error)); return undefined; } };

for (const a of odd) {
  tried(() => CategorySet(a));
  tried(() => new CategorySet(a));
  tried(() => new CategorySet([a, a]));
  if (typeof a !== 'function') assert.throws(() => binding.setTraceCategoryStateUpdateHandler(a));
  tried(() => binding.getCategoryEnabledBuffer(a));
  tried(() => binding.getEnabledCategories(a));
  tried(() => binding.isTraceCategoryEnabled(a));
  tried(() => CategorySet.prototype.enable.call(a));
  tried(() => CategorySet.prototype.disable.call(a));
}
assert.throws(() => new CategorySet());
assert.throws(() => new CategorySet({ length: 1e9 }));

// An array that changes as it is read.
const changing = ['a', { toString() { changing.length = 0; return 'b'; } }, 'c'];
tried(() => new CategorySet(changing));

// Sets that are used in every order, and dropped while they are on.
const states = [];
binding.setTraceCategoryStateUpdateHandler((on) => states.push(on));
const sets = Array.from({ length: 20 }, (_, i) => new CategorySet([`c${i % 5}`, 'x\0y', 'é'.repeat(i), 'node.async_hooks']));
for (let i = 0; i < 200; i++) sets[(i * 7) % 20][i % 3 ? 'enable' : 'disable']();
for (const set of sets) set.disable();
assert.strictEqual(binding.getEnabledCategories(), undefined);
assert(states.length > 20 && states.every((state) => typeof state === 'boolean'));

// A handler that throws, or that changes what is traced.
const one = new CategorySet(['one']);
binding.setTraceCategoryStateUpdateHandler(() => { throw new Error('mine'); });
for (let i = 0; i < 3; i++) { tried(() => one.enable()); tried(() => one.disable()); }
const other = new CategorySet(['other']);
let deep = 0;
binding.setTraceCategoryStateUpdateHandler(() => { if (deep++ < 10) { other.enable(); other.disable(); } });
one.enable();
one.disable();
binding.setTraceCategoryStateUpdateHandler(() => {});

// The byte of a category outlives everything that is made from it.
const flag = binding.getCategoryEnabledBuffer('one');
assert.strictEqual(flag.length, 1);
structuredClone(flag);
tried(() => structuredClone(flag, { transfer: [flag.buffer] }));
one.enable();
assert.notStrictEqual(binding.getCategoryEnabledBuffer('one')[0], 0);

// Values that JSON has no text for, and one that has too much.
for (const value of [undefined, () => {}, Symbol('s'), 5n, new Proxy({}, {}), { toJSON() { throw new Error('mine'); } }, 'x'.repeat(1 << 20), '\ud800', '\0\u2028"\\']) {
  tried(() => binding.trace(66, 'one', 'odd', 0, value));
}
for (const phase of [0, 1, 34, 92, 255, 256, -1, 1.5, NaN, '']) tried(() => binding.trace(phase, 'one', 'phase', 0));
for (const id of [0, 1, -1, 2 ** 53, 1e300, NaN, 'x', null]) tried(() => binding.trace(98, 'one', 'id', id));
one.disable();

/** Runs the code, traced as the arguments say, and gives the child and its files' texts. */
function child(code, args, cwd = fs.mkdtempSync('case-')) {
  const result = spawnSync(process.execPath, [...args, '--expose-internals', '--no-warnings', '-e', code], { cwd, encoding: 'utf8', timeout: 120_000, killSignal: 'SIGKILL' });
  return { ...result, texts: fs.readdirSync(cwd).filter((name) => name.endsWith('.log')).sort().map((name) => fs.readFileSync(path.join(cwd, name), 'utf8')) };
}
const start = "const { internalBinding } = require('internal/test/binding'); const b = internalBinding('trace_events');";

// A file that cannot be made: the process says so, and goes on.
for (const pattern of ['none/x.log', '/', 'x'.repeat(300), '/dev/full']) {
  const { status, signal, stdout, stderr } = child(`${start} for (let i = 0; i < 200000; i++) b.trace(66, 'one', 'n', 0, i); console.log('on')`, ['--trace-event-categories', 'one', '--trace-event-file-pattern', pattern]);
  assert.deepStrictEqual([status, signal, stdout], [0, null, 'on\n'], stderr);
  if (pattern !== '/dev/full') assert.match(stderr, /^Could not open trace file /);
}

// Names that have what JSON escapes.
{
  const { texts } = child(`${start} b.trace(66, 'one', ${JSON.stringify('n"\\\n\u00e9')}, 0); process.title = 'a"b';`, ['--trace-event-categories', 'one']);
  const { traceEvents } = JSON.parse(texts[0]);
  assert(traceEvents.some((event) => event.name === 'n"\\\n\u00e9'));
  assert(traceEvents.some((event) => event.name === 'process_name' && event.args.name === 'a"b'));
}

// One thread that starts and stops tracing as it goes loses nothing.
{
  const { status, signal, stderr, texts } = child(`${start}
    const set = new b.CategorySet(['two']);
    for (let i = 0; i < 60000; i++) { if (i % 1000 === 0) i % 2000 ? set.disable() : set.enable(); b.trace(66, 'one', 'n', 0, i); }`,
    ['--trace-event-categories', 'one']);
  assert.deepStrictEqual([status, signal], [0, null], stderr);
  const seen = texts.flatMap((text) => JSON.parse(text).traceEvents).filter((event) => event.name === 'n').map((event) => event.args.data);
  assert.strictEqual(seen.length, 60000);
  assert(seen.every((value, i) => value === i));
}

// Many events from several threads at once, as tracing starts and stops: what is written is JSON.
{
  const { status, signal, stderr, texts } = child(`${start}
    const { Worker, isMainThread } = require('worker_threads');
    const work = ${JSON.stringify(`${start} for (let i = 0; i < 60000; i++) b.trace(i % 2 ? 66 : 69, 'one', 'worker "' + i, 0, { i });`)};
    let left = 4;
    for (let i = 0; i < 4; i++) new Worker(work, { eval: true, name: 'n"' + i }).on('exit', () => { if (--left === 0) clearInterval(timer); });
    const set = new b.CategorySet(['two', 'node']);
    let on = false;
    const timer = setInterval(() => { on = !on; on ? set.enable() : set.disable(); for (let i = 0; i < 1000; i++) b.trace(66, 'two', 'main', 0, i); require('fs').statSync('.'); }, 5);
  `, ['--trace-event-categories', 'one,v8,node']);
  assert.deepStrictEqual([status, signal], [0, null], stderr);
  const events = texts.flatMap((text) => JSON.parse(text).traceEvents);
  // How many depends on how long tracing is stopped for, which is each machine's own.
  assert(events.length > 1000, String(events.length));
  assert(events.some((event) => event.name.startsWith('worker "')));
}

// The process ends while others trace, in each way that it can.
for (const end of ['process.exit(0)', 'process.reallyExit(0)', "process.title = 'x'.repeat(5000); process.exit(0)"]) {
  const { status, signal, stderr, texts } = child(`${start}
    const { Worker } = require('worker_threads');
    for (let i = 0; i < 3; i++) new Worker(${JSON.stringify(`${start} for (;;) b.trace(66, 'one', 'n', 0, 1);`)}, { eval: true });
    setTimeout(() => { ${end} }, 300);`, ['--trace-event-categories', 'one,node']);
  assert.deepStrictEqual([status, signal], [0, null], stderr);
  for (const text of texts) JSON.parse(text);
}

console.log('trace misuse: ok');
