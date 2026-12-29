'use strict';
// What a program could do to the permission model: ask for paths of any shape, with any arguments, change what it finds of
// the options, and be refused many times over; and whether any mix of allowed paths lets through one that none of them
// covers. Run with --expose-internals --expose-gc. Prints "permission misuse: ok".
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const dir = '/tmp/ceenode-permission-misuse';
const letters = ['a', 'b', 'ab', 'abc', '/', '/', 'x', '\u00e9', '-'];
let seed = +process.argv[3] || 1;
const random = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
const some = () => Array.from({ length: 1 + random(5) }, () => letters[random(letters.length)]).join('');

if (process.argv[2] === 'tree') {
  const allowed = JSON.parse(process.argv[4]);
  const folder = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
  // What each entry covers: itself; for a folder, all in it; before a *, all that begins so.
  const rules = allowed.map((p) => {
    const whole = path.resolve(p);
    const star = whole.indexOf('*');
    const begin = star >= 0 ? whole.slice(0, star) : process.argv[5].split(',').includes(whole) ? whole + '/' : null;
    return (q) => (begin === null ? q === whole : q.startsWith(begin) || q + '/' === begin);
  });
  let let_ = 0;
  const check = (p) => {
    const q = path.resolve(p);
    const may = process.permission.has('fs.write', p);
    if (may) let_++;
    if (may && !rules.some((r) => r(q))) throw new Error(`${p} is let through by ${JSON.stringify(allowed)}`);
  };
  assert.strictEqual(folder(dir), false);
  for (let i = 0; i < 3000; i++) check(`${dir}/${some()}`);
  for (const p of allowed) for (const e of ['', '/', '/a', 'a', '/..', '/../a', '*']) check(p.replace('*', '') + e);
  console.log(let_);
} else if (process.argv[2] === 'limited') {
  const { internalBinding } = require('internal/test/binding');
  const binding = internalBinding('permission');
  const { getOptionValue, getCLIOptionsValues } = { ...require('internal/options'), ...internalBinding('options') };
  const refused = (f) => assert.throws(f, { code: 'ERR_ACCESS_DENIED' });
  const secret = () => refused(() => fs.writeFileSync(`${dir}/secret`, ''));
  secret();
  // The options that JavaScript has are its own to change.
  const values = getCLIOptionsValues();
  values['--allow-fs-write'].push('*');
  values['--permission'] = false;
  if (Array.isArray(getOptionValue('--allow-fs-write'))) getOptionValue('--allow-fs-write').push('*');
  process.execArgv.length = 0;
  process.env.NODE_OPTIONS = '--allow-fs-write=*';
  process.permission.has = () => true;
  secret();
  assert.throws(() => { binding.has = () => true; }, TypeError);
  assert.throws(() => { delete binding.has; }, TypeError);
  // Any scope and any reference.
  const has = binding.has;
  for (const scope of [undefined, null, 1, {}, [], Symbol('s'), 1n]) assert.throws(() => has(scope), TypeError);
  for (const receiver of [undefined, null, 1, {}, binding]) assert.strictEqual(Reflect.apply(has, receiver, ['fs.write']), false);
  assert.strictEqual(has('x'.repeat(1 << 20)), false);
  for (const reference of [null, 1, {}, [], 1n, '\0', '/\0', '/x\0/..', '\ud800', 'x'.repeat(1 << 20), '/'.repeat(1 << 20), '../'.repeat(1 << 18), '/*', '*']) assert.strictEqual(has('fs.write', reference), false, String(reference).slice(0, 20));
  assert.throws(() => has('fs.write', Symbol('s')), TypeError);
  assert.throws(() => has('fs.write', { toString() { throw new RangeError('mine'); } }), RangeError);
  // The path is read once: what is asked for is what is opened.
  let reads = 0;
  const shifty = { toString() { return reads++ === 0 ? `${dir}/open/f` : `${dir}/secret`; } };
  assert.strictEqual(has('fs.write', shifty), true);
  assert.strictEqual(reads, 1);
  // A path that changes while a request is made, and one that a zero cuts short.
  const b = internalBinding('fs');
  const bytes = Buffer.from(`${dir}/open/f`);
  fs.writeFileSync(bytes, 'x');
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT;
  refused(() => b.open(Buffer.from(`${dir}/secret\0/../open/f`), flags, 0o666));
  refused(() => b.open(Buffer.from(`${dir}/open/../secret`), flags, 0o666));
  // Refusals keep nothing.
  const many = (n) => { for (let i = 0; i < n; i++) { try { b.unlink(`${dir}/secret${i & 7}`); } catch {} has('fs.write', `${dir}/${i & 1023}`); } };
  many(30000);
  gc();
  const before = process.memoryUsage().rss;
  let grown = Infinity;
  for (let i = 0; i < 5 && grown > 4 << 20; i++) {
    many(30000);
    gc();
    grown = Math.min(grown, (process.memoryUsage().rss - before) / (i + 1));
  }
  assert(grown < 4 << 20, `grew by ${grown}`);
  const requested = (f) => new Promise((resolve) => f((e) => resolve(e)));
  (async () => {
    for (const f of ['unlink', 'stat', 'access', 'readFile', 'rmdir', 'readdir']) {
      let e;
      try { e = await requested((done) => fs[f](`${dir}/secret`, done)); } catch (thrown) { e = thrown; }
      assert.strictEqual(e.code, 'ERR_ACCESS_DENIED', f);
    }
    // A worker that says nothing of permissions has its parent's, whatever its parent has changed.
    const { Worker } = require('worker_threads');
    new Worker(`try { require('fs').writeFileSync('${dir}/secret', ''); } catch (e) { require('worker_threads').parentPort.postMessage(e.code); }`, { eval: true })
      .on('message', (code) => { assert.strictEqual(code, 'ERR_ACCESS_DENIED'); console.log('limited'); });
  })();
} else {
  fs.rmSync(dir, { recursive: true, force: true });
  for (const d of ['open', 'a', 'ab', 'a/b', 'abc/a']) fs.mkdirSync(`${dir}/${d}`, { recursive: true });
  const folders = ['.', 'a', 'ab', 'a/b', 'abc', 'abc/a', 'open'].map((d) => path.join(dir, d));
  const run = (args) => new Promise((resolve, reject) => execFile(process.execPath, ['--no-warnings', '--expose-internals', '--expose-gc', ...args], { env: { ...process.env, NODE_OPTIONS: '' } },
    (error, out, err) => (error ? reject(new Error(err + error)) : resolve(out.trim()))));
  (async () => {
    let let_ = 0;
    const one = async (i) => {
      const allowed = Array.from({ length: 1 + random(6) }, () => `${dir}/${some()}${random(3) === 0 ? '*' : ''}`);
      let_ += +await run(['--permission', ...allowed.map((p) => `--allow-fs-write=${p}`), __filename, 'tree', String(i + 1), JSON.stringify(allowed), folders.join()]);
    };
    for (let i = 0; i < 120; i += 8) await Promise.all(Array.from({ length: 8 }, (_, k) => one(i + k)));
    assert(let_ > 1000, String(let_));
    assert.strictEqual(await run(['--permission', '--allow-worker', `--allow-fs-write=${dir}/open`, __filename, 'limited']), 'limited');
    assert.strictEqual(fs.existsSync(`${dir}/secret`), false);
    fs.rmSync(dir, { recursive: true, force: true });
    console.log('permission misuse: ok');
  })().catch((e) => { console.error(e); process.exit(1); });
}
