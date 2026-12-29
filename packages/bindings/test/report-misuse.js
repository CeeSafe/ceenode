'use strict';
// What a program could do to internalBinding('report'): call the functions with anything, give errors whose properties
// throw, change the settings or take the error's memory meanwhile, and ask for reports from many threads and handlers at
// once. Run with --expose-internals --expose-gc. Prints "report misuse: ok".
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { Worker } = require('worker_threads');
const { internalBinding } = require('internal/test/binding');

const binding = internalBinding('report');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ceenode-report-'));
process.chdir(dir);
const weird = [undefined, null, 0, NaN, '', 'x'.repeat(1 << 16), 'a\0b', '\ud800', Symbol('s'), 10n, {}, [], () => {}, Object.create(null), new Proxy({}, { get() { throw new Error('read'); }, ownKeys() { throw new Error('keys'); } }), { toString() { throw new Error('text'); } }];
const names = Object.keys(binding);
const settings = names.filter((n) => /^(get(?!Report)|should)/.test(n));
const before = settings.map((n) => binding[n]());
for (const name of names) {
  if (name === 'writeReport') continue;
  for (const value of weird) for (const receiver of [binding, undefined, value]) { try { Reflect.apply(binding[name], receiver, [value, value]); } catch { /* as it may */ } }
  try { new binding[name](); } catch { /* as it may */ }
}
const setters = { setCompact: 0, setExcludeNetwork: 1, setExcludeEnv: 2, setDirectory: 3, setFilename: 4, setSignal: 5, setReportOnFatalError: 6, setReportOnSignal: 7, setReportOnUncaughtException: 8 };
for (const [name, i] of Object.entries(setters)) binding[name](before[i]);
assert.deepStrictEqual(settings.map((n) => binding[n]()), before);
for (const args of [[], ['a'], ['a', 'b'], ['a', 'b', 'c'], [{ toString() { throw new Error('mine'); } }, 'b', 'c', {}]]) assert.throws(() => binding.writeReport(...args));

// Reports of anything are JSON.
class Deep { get [Symbol.toStringTag]() { throw new Error('tag'); } }
const errors = [
  ...weird, new Deep(), { stack: '\n'.repeat(1000) }, { stack: '\n' }, { stack: ' \t\n \n' }, { stack: 'x'.repeat(1 << 20) + '\n' }, { stack: '\0\x01"\\\n\x1f\n' },
  { stack: 'a\nb\n', get late() { delete this.stack; gc(); return 'x'.repeat(1000); } },
  { stack: 'a', get report() { return JSON.stringify(process.report.getReport()).length > 100; } },
  Object.fromEntries(Array.from({ length: 5000 }, (_, i) => ['k' + i, i])), new Proxy(new Error('x'), {}),
  new Proxy({}, { ownKeys: () => ['a', 'a"\n', 'stack'], getOwnPropertyDescriptor: () => ({ value: 1, enumerable: true, configurable: true }), get: (_, k) => String(k) + '\nb\n' }),
];
for (const error of errors) JSON.parse(binding.getReport(error));
// One that never ends its own report asks for another within it, to some depth.
let depth = 0;
const nested = { stack: 'a\nb\n', get inner() { return ++depth < 20 ? JSON.parse(binding.getReport(nested)).javascriptStack.message : 'last'; } };
JSON.parse(binding.getReport(nested));
assert.strictEqual(depth, 20);

// Settings that change while a report is written.
const changing = { stack: 'a\nb\n', get x() { binding.setCompact(true); binding.setDirectory('elsewhere'); binding.setFilename('y'.repeat(5000)); binding.setExcludeEnv(true); return 1; } };
const run = spawnSync(process.execPath, ['-e', `
  const r = process.report; const e = { stack: 'a\\nb\\n', get x() { r.compact = true; r.directory = 'elsewhere'; r.filename = 'y'.repeat(5000); r.excludeEnv = true; return 1; } };
  if (r.writeReport('changing.json', e) !== 'changing.json') process.exit(3);
  if (r.writeReport() !== '') process.exit(4);`], { encoding: 'utf8' });
assert.strictEqual(run.status, 0, run.stderr);
JSON.parse(fs.readFileSync('changing.json', 'utf8'));
JSON.parse(binding.getReport(changing));
binding.setCompact(false); binding.setDirectory(''); binding.setFilename(''); binding.setExcludeEnv(false);

// Names of every kind, and files that cannot be written.
fs.mkdirSync('folder');
const script = `const r = process.report; const n = JSON.parse(process.argv[1]);
  for (const name of n) { try { r.writeReport(name); } catch (e) { if (!e.code) throw e; } }
  r.directory = 'x'.repeat(10000); if (r.writeReport() !== '') process.exit(3);`;
const files = spawnSync(process.execPath, ['-e', script, JSON.stringify(['folder', '/dev/full', '/dev/null', 'x'.repeat(300), 'x'.repeat(1 << 16), 'a\0b', '\ud800', '../' + path.basename(dir) + '/up.json', '/proc/self/nothing'])], { encoding: 'utf8' });
assert.strictEqual(files.status, 0, files.stderr);
JSON.parse(fs.readFileSync('up.json', 'utf8'));
// A pipe that nobody reads, and one that is closed.
for (const command of [`"${process.execPath}" --report-filename=stdout -e "process.report.writeReport(); process.report.writeReport()" | (sleep 0.3; wc -c)`, `"${process.execPath}" --report-filename=stdout -e "process.on('SIGPIPE', () => {}); process.report.writeReport()" 2>/dev/null | true; echo 200`]) {
  assert(Number(execFileSync('bash', ['-c', command], { encoding: 'utf8' })) > 100);
}

const settles = (f, limit, what) => {
  f();
  gc();
  const start = process.memoryUsage().rss;
  let grown = Infinity;
  for (let i = 0; i < 6 && grown > limit; i++) {
    f();
    gc();
    grown = Math.min(grown, (process.memoryUsage().rss - start) / (i + 1));
  }
  assert(grown <= limit, `${what} grew by ${grown}`);
};
settles(() => { for (let i = 0; i < 100; i++) { binding.getReport(new Error('x')); binding.setDirectory('d'.repeat(1000)); binding.setSignal('SIGUSR2'); } binding.setDirectory(''); }, 4 << 20, 'reports');

// Workers that begin, end, throw and report while others report.
const code = `const { parentPort, workerData } = require('worker_threads');
  for (let i = 0; i < 5; i++) { const r = process.report.getReport(); if (r.header.threadId === 0) throw new Error('not mine'); if (r.workers.length) throw new Error('not my workers'); }
  parentPort.postMessage(1); if (workerData % 3 === 0) process.exit(); if (workerData % 3 === 1) setTimeout(() => {}, 50); else while (Math.random() < 0.9999999) {}`;
let left = 12;
const timer = setInterval(() => { const { workers } = JSON.parse(binding.getReport()); assert(workers.every((w) => w.header.trigger === 'GetReport' && w.header.event.startsWith('Worker thread subreport ['))); }, 5);
for (let i = 0; i < 12; i++) {
  const worker = new Worker(code, { eval: true, workerData: i, name: `n"${i}` });
  worker.on('message', () => { process.report.getReport(); if (i % 3 === 2) setTimeout(() => worker.terminate(), 10); });
  worker.on('error', (e) => { console.error(e); process.exit(1); });
  worker.on('exit', () => { if (--left === 0) { clearInterval(timer); finish(); } });
}
function finish() {
  // A worker out of its memory ends by itself: neither a fatal error nor a report of one.
  const fills = (loop) => `new (require('worker_threads').Worker)('const all = []; while (true) ${loop}', { eval: true, resourceLimits: { maxOldGenerationSizeMb: 16 } })
    .on('error', (e) => console.log(e.code)).on('exit', (c) => console.log(c))`;
  fs.mkdirSync('full');
  for (let i = 0; i < 5; i++) {
    const r = spawnSync(process.execPath, ['--report-on-fatalerror', '--max-old-space-size=20', '-e', fills('all.push({ a: all.length, b: [1, 2, 3] });')], { encoding: 'utf8', cwd: 'full', timeout: 60000 });
    assert.strictEqual(r.stdout, 'ERR_WORKER_OUT_OF_MEMORY\n1\n', r.stderr.slice(0, 2000));
    assert.deepStrictEqual(fs.readdirSync('full'), []);
  }
  // V8's optimised code of this one may not look whether it is to stop: then the process ends, at once.
  for (let i = 0; i < 10; i++) {
    const r = spawnSync(process.execPath, ['-e', fills('all.push(new Array(1000).fill(all.length + 0.5));')], { encoding: 'utf8', cwd: 'full', timeout: 20000 });
    if (r.signal === 'SIGABRT') assert.match(r.stderr, /FATAL ERROR: .*heap out of memory/);
    else assert.strictEqual(r.stdout, 'ERR_WORKER_OUT_OF_MEMORY\n1\n', `${r.signal} ${r.stderr.slice(0, 2000)}`);
  }
  process.chdir('/');
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('report misuse: ok');
}
