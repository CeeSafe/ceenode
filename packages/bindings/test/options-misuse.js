'use strict';
// What a program could do to internalBinding('options') and to what is read as a process starts: call the functions with
// anything, change what they return, and give long, broken and random words, NODE_OPTIONS and files. Run with
// --expose-internals --expose-gc. Prints "options misuse: ok".
const assert = require('assert');
const fs = require('fs');
const { execFile } = require('child_process');
const { Worker } = require('worker_threads');
const { internalBinding } = require('internal/test/binding');

const binding = internalBinding('options');
const names = ['getCLIOptionsValues', 'getCLIOptionsInfo', 'getOptionsAsFlags', 'getEmbedderOptions', 'getEnvOptionsInputType', 'getNamespaceOptionsInputType'];
const weird = [undefined, null, 0, NaN, '', 'x'.repeat(1 << 20), Symbol('s'), 10n, {}, [], () => {}, new Proxy({}, { get() { throw new Error('read'); } })];
for (const name of names) {
  const before = JSON.stringify(binding[name]());
  for (const receiver of weird) assert.strictEqual(JSON.stringify(Reflect.apply(binding[name], receiver, weird)), before, name);
  try { new binding[name](); } catch (e) { assert(e instanceof TypeError); }
}
// What is returned is the caller's own.
const values = binding.getCLIOptionsValues();
values['--conditions'].push('mine');
values['--title'] = 'mine';
delete values['--warnings'];
assert.deepStrictEqual(binding.getCLIOptionsValues()['--conditions'], []);
assert.strictEqual(binding.getCLIOptionsValues()['--title'], '');
assert('--warnings' in binding.getCLIOptionsValues());

const settles = (f, limit, what) => {
  f();
  gc();
  const before = process.memoryUsage().rss;
  let grown = Infinity;
  for (let i = 0; i < 6 && grown > limit; i++) {
    f();
    gc();
    grown = Math.min(grown, (process.memoryUsage().rss - before) / (i + 1));
  }
  assert(grown <= limit, `${what} grew by ${grown}`);
};
settles(() => { for (let i = 0; i < 300; i++) for (const name of names) binding[name](); }, 4 << 20, 'the functions');

const dir = fs.mkdtempSync('/tmp/ceenode-options-misuse-');
let seed = 1;
const random = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
const pick = (list) => list[random(list.length)];
const options = [...binding.getCLIOptionsInfo().options.keys()].filter((k) => !/^--(interactive|watch.*|test.*|inspect.*|debug.*|.*prof.*|build-snapshot.*|experimental-sea-config|run|v8-options|completion-bash|secure-heap.*|enable-fips|force-fips|title|trace-.*|redirect-warnings|report-.*|openssl-config|perf.*|diagnostic-dir|tls-keylog|localstorage-file|huge.*|max-old.*)$/.test(k) && k.startsWith('--'));
const pieces = ['=', '==', '=1', '=-1', '=99999999999999999999', '=x', '="', "'", '\\', ' ', '\t', '\n', '\u00e9', '\ud83d\ude00', ',', '-', '--', '=*', '\\"', '"'];
const word = () => pick(options) + (random(2) ? pick(pieces) : '') + (random(4) ? '' : pick(pieces));
const config = () => {
  const text = JSON.stringify({ [pick(['nodeOptions', 'testRunner', 'x'])]: Object.fromEntries(Array.from({ length: random(4) }, () => [pick(options).slice(2), pick([true, false, null, 1, -1, 1e300, 'x', '', ['a'], [1], {}, [[]]])])) });
  if (random(2)) return text;
  const at = random(text.length);
  return text.slice(0, at) + pick(['', '{', '}', '"', '\\', '\\u12', '[', '\0', ',', '1e', '-']) + text.slice(at + random(3));
};
const run = (args, env) => new Promise((resolve) => {
  const child = execFile(process.execPath, args, { env: { PATH: process.env.PATH, EDGE_BYTECODE_CACHE: '0', ASAN_OPTIONS: process.env.ASAN_OPTIONS ?? '', ...env }, cwd: dir, timeout: 60000 }, (error, out, err) => resolve({ code: error ? error.code : 0, signal: error ? error.signal : null, out, err }));
  child.stdin.end();
});
const script = `${dir}/s.js`;
fs.writeFileSync(script, 'console.log(JSON.stringify(process.argv.slice(2)))');
const ended = (r, what) => assert(r.signal === null && [0, 1, 9, 12].includes(r.code), `${what}: ${r.code} ${r.signal} ${r.err}`);

(async () => {
  const jobs = [];
  for (let i = 0; i < 400; i++) {
    const kind = i % 4;
    if (kind === 0) { const a = Array.from({ length: 1 + random(3) }, word); jobs.push([[...a, script, 'one'], {}, a]); }
    if (kind === 1) { const o = Array.from({ length: 1 + random(3) }, word).join(' ').replaceAll('\0', ''); jobs.push([[script], { NODE_OPTIONS: o }, o]); }
    if (kind === 2) { const c = config(); fs.writeFileSync(`${dir}/c${i}`, c); jobs.push([[`--experimental-config-file=${dir}/c${i}`, script], {}, c]); }
    if (kind === 3) {
      const e = Array.from({ length: 1 + random(4) }, () => pick(['A', 'NODE_OPTIONS', 'export B', '#', '']) + pick(['=', '', ' = ']) + pick([word(), '"x', "'y\nz'", '`', '\0', '']));
      fs.writeFileSync(`${dir}/e${i}`, e.join('\n'));
      jobs.push([[`--env-file=${dir}/e${i}`, script], {}, e]);
    }
  }
  while (jobs.length) await Promise.all(jobs.splice(0, 8).map(async ([args, env, what]) => ended(await run(args, env), JSON.stringify(what))));

  // Long ones.
  const long = 'x'.repeat(100000);
  assert.strictEqual((await run([`--title=${long}`, script], {})).code, 0);
  assert.strictEqual((await run([`--${long}`, script], {})).code, 9);
  assert.strictEqual((await run([script], { NODE_OPTIONS: `--conditions=${long}` })).code, 0);
  assert.strictEqual((await run([script], { NODE_OPTIONS: `--${long}` })).code, 9);
  const many = Array.from({ length: 5000 }, (_, i) => `--conditions=c${i}`);
  assert.strictEqual((await run([...many, script, 'one'], {})).out, '["one"]\n');
  assert.strictEqual((await run([script, ...Array(5000).fill('--bogus')], {})).code, 0);
  fs.writeFileSync(`${dir}/deep`, `{"nodeOptions":${'['.repeat(1 << 20)}`);
  ended(await run([`--experimental-config-file=${dir}/deep`, script], {}), 'deep');
  fs.writeFileSync(`${dir}/deeper`, `{"other":${'{"a":'.repeat(1 << 18)}1${'}'.repeat(1 << 18)}}`);
  ended(await run([`--experimental-config-file=${dir}/deeper`, script], {}), 'deeper');
  for (const what of [dir, '/dev/null', `${dir}/nowhere`]) {
    ended(await run([`--experimental-config-file=${what}`, script], {}), what);
    ended(await run([`--env-file=${what}`, script], {}), what);
  }

  // --disable-proto, in contexts whose sandbox has an Object and a __proto__ of its own.
  const contexts = `const vm = require('vm'); const thrown = (f) => { try { return String(f()); } catch (e) { return e.code; } };
    const out = [];
    for (const own of [{}, { Object: { prototype: 5 } }, { ['__proto__']: 1 }, vm.constants.DONT_CONTEXTIFY]) {
      const context = vm.createContext(own);
      out.push(thrown(() => vm.runInContext('({}).__proto__', context)), vm.runInContext('delete ({}).constructor, typeof ({}).toString', context));
    }
    Object.defineProperty = () => { throw new Error('mine'); };
    out.push(thrown(() => ({}).__proto__));
    console.log(out.join());`;
  assert.strictEqual((await run(['--disable-proto=delete', '-e', contexts], {})).out, `${'undefined,function,'.repeat(4)}undefined\n`);
  assert.strictEqual((await run(['--disable-proto=throw', '-e', contexts], {})).out, `${'ERR_PROTO_ACCESS,function,'.repeat(4)}ERR_PROTO_ACCESS\n`);

  // Workers with options of their own, at once, which end at any moment.
  const worker = (o, stop) => new Promise((resolve) => {
    let w;
    try { w = new Worker('require("worker_threads").parentPort.postMessage(process.execArgv.length)', { eval: true, ...o }); } catch (e) { resolve(e.code); return; }
    w.on('error', () => {}).on('exit', resolve);
    if (stop) w.terminate();
  });
  for (let i = 0; i < 12; i++) {
    await Promise.all(Array.from({ length: 6 }, () => worker(pick([{ execArgv: [word()] }, { execArgv: ['--no-warnings', '--conditions=x'] }, { env: { NODE_OPTIONS: word() } }, { env: { NODE_OPTIONS: '--title=x' } }]), random(3) === 0)));
  }
  assert.strictEqual(await worker({ execArgv: ['--bogus'] }), 'ERR_WORKER_INVALID_EXEC_ARGV');
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('options misuse: ok');
})().catch((e) => { console.error(e); process.exit(1); });
