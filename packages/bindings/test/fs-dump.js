'use strict';
// Prints what internalBinding('fs') does: its shape; every operation at once, for an FSReqCallback and for a promise,
// with what it answers, its errors and what it leaves on the disk; whole files read and written; rmSync, cpSync's parts
// and legacyMainResolve; StatWatcher; the async resources that async_hooks sees; and the warnings about descriptors in a
// worker. Compared with Node's output. Run with --expose-internals.
const { internalBinding } = require('internal/test/binding');
const asyncHooks = require('async_hooks');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Worker, isMainThread } = require('worker_threads');
const b = internalBinding('fs');
const { FSReqCallback, StatWatcher, kUsePromises, statValues, bigintStatValues, statFsValues, bigintStatFsValues } = b;

if (!isMainThread) {
  // A worker counts the descriptors that it opens, and warns of one that is closed twice or unknown.
  process.on('warning', (w) => console.log('worker warning', w.message.replace(/\d+/, 'N')));
  const fd = fs.openSync(__filename);
  fs.closeSync(fd);
  const raw = b.open(__filename, 0, 0o666);
  b.close(raw);
  try { b.close(raw); } catch (e) { console.log('worker', e.code); }
  fs.open(__filename, (err, late) => { fs.closeSync(late); });
  return;
}

let root = '\0';
const out = (...parts) => console.log(parts.map(String).join(' ').split(root).join('<root>'));
const flags = (d) => `${d.writable ? 'w' : '-'}${d.enumerable ? 'e' : '-'}${d.configurable ? 'c' : '-'}`;
const kindOf = (v) => typeof v === 'function' ? `function ${JSON.stringify(v.name)} ${v.length}` :
  ArrayBuffer.isView(v) ? `${v.constructor.name} ${v.length} ${v.buffer.byteLength}` : typeof v === 'object' ? 'object' : String(v);

for (const key of Reflect.ownKeys(b)) {
  const d = Object.getOwnPropertyDescriptor(b, key);
  out('binding', key, kindOf(d.value), flags(d));
}
for (const C of [FSReqCallback, StatWatcher, b.FileHandle]) {
  for (let p = C.prototype, i = 0; p && p !== Object.prototype && i < 5; p = Object.getPrototypeOf(p), i++) {
    out(C.name, i, Reflect.ownKeys(p).map((k) => `${String(k)}:${flags(Object.getOwnPropertyDescriptor(p, k))}`).join(' '));
  }
}
out('same', internalBinding('fs') === b, new FSReqCallback() instanceof FSReqCallback, Object.getOwnPropertyNames(new FSReqCallback(true)).length);

root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fs-dump-')));
process.chdir(root);
process.umask(0o022);

// The stats that are the same everywhere: mode, nlink, uid, size, and the times that a test set.
const statOf = (a) => {
  if (a.length === 7 || a === statFsValues || a === bigintStatFsValues) return `${a.constructor.name} statfs ${a.length} ${typeof a[0]} ${a[1] > 0} ${a[2] >= a[3]}`;
  const own = a === statValues ? 'shared' : a === bigintStatValues ? 'shared big' : 'own';
  return `${a.constructor.name} ${a.length} ${own} mode=${a[1].toString(8)} nlink=${a[2]} uid=${a[3]} size=${a[8]} blksize=${a[6]} times=${Number(a[10]) < 1e9 ? [...a.slice(10, 14)] : 'now'}`;
};
const show = (v) => {
  if (Array.isArray(v)) return `[${v.map(show)}]`;
  if (Buffer.isBuffer(v)) return `<Buffer ${v.toString('hex')}>`;
  if (ArrayBuffer.isView(v)) return statOf(v);
  if (typeof v === 'string') return JSON.stringify(v);
  if (v instanceof b.FileHandle) { const fd = v.fd; v.close().catch(() => {}); return `FileHandle ${fd > 2}`; }
  if (v !== null && typeof v === 'object') return JSON.stringify(v);
  return String(v);
};
const error = (e) => `${e?.name} ${JSON.stringify(e?.message)} ${e && Object.keys(e).map((k) => `${k}=${e[k]}`).join(' ')}`
  .replace(/(mkdtemp '[^']*?|path=no\/t)[A-Za-z0-9]{6}(?='|$)/g, '$1<six>');
const now = (name, f, shown = show) => {
  try { out(name, '=>', shown(f())); } catch (e) { out(name, '!!', error(e)); }
};
const called = (name, f, shown = show, bigint = false) => new Promise((resolve) => {
  const req = new FSReqCallback(bigint);
  req.oncomplete = function(...args) {
    out(name, 'cb', this === req, args.length, args[0] ? error(args[0]) : args[0], args.length > 1 ? shown(args[1]) : '');
    resolve();
  };
  try {
    const r = f(req);
    if (r !== undefined) out(name, 'returned', r);
  } catch (e) { out(name, 'threw', error(e)); resolve(); }
});
const promised = async (name, f, shown = show) => {
  let p;
  try { p = f(kUsePromises); } catch (e) { return out(name, 'threw', error(e)); }
  if (!(p instanceof Promise)) return out(name, 'no promise', p);
  try { out(name, 'then', shown(await p)); } catch (e) { out(name, 'catch', error(e)); }
};
// The operation in each way; `before` makes what it needs each time.
const each = async (name, before, f, shown) => {
  before?.(); now(name, () => f(), shown);
  before?.(); await called(name, (req) => f(req), shown);
  before?.(); await promised(name, (req) => f(req), shown);
};

(async () => {
  const clean = (...names) => () => { for (const n of names) fs.rmSync(n, { recursive: true, force: true }); };
  const file = (n, data = 'hello') => { fs.rmSync(n, { recursive: true, force: true }); fs.writeFileSync(n, data); };
  file('file'); fs.mkdirSync('dir'); fs.symlinkSync('file', 'link'); fs.symlinkSync('gone', 'dangling'); fs.symlinkSync('loop', 'loop');
  for (const n of ['dir/é', 'dir/b', 'dir/日本']) fs.writeFileSync(n, '');
  fs.mkdirSync('dir/sub'); fs.symlinkSync('b', 'dir/ln');

  // Paths.
  for (const p of ['file', Buffer.from('file'), new Uint8Array(Buffer.from('file')), new DataView(new Uint8Array(Buffer.from('file')).buffer), new Uint16Array(new Uint8Array(Buffer.from('file')).buffer), 'nothing', 'é', 'file/x', '', 'loop', 'x'.repeat(300)]) {
    await each('access', null, (...r) => b.access(p, 0, ...r));
  }
  for (const m of [0, 4, 7, 1, null, undefined, 3.7, 8, -1, NaN, Infinity, 4294967296, '4', {}, 1n]) now(`access mode ${String(m)}`, () => b.access('file', m));
  for (const p of ['file', 'nothing', 'dir', 'dangling', Buffer.from('link')]) now('exists', () => b.existsSync(p));
  for (const p of ['file', 'nothing', 'dir', 'dangling', 'link', 'file/x']) now('internalModuleStat', () => b.internalModuleStat(p));

  // Files, opened and closed.
  for (const [p, fl, mode] of [['file', 0, 0o666], ['nothing', 0, 0o666], ['dir', 1, 0], ['link', fs.constants.O_NOFOLLOW, 0], ['new', 0o1102, 0o640]]) {
    const opened = (fd) => { b.close(fd); return `fd ${typeof fd} ${fd > 2}`; };
    await each(`open ${p}`, clean('new'), (...r) => b.open(p, fl, mode, ...r), opened);
    const handle = (r, ctx) => ctx ? b.openFileHandle(p, fl, mode, r, ctx) : b.openFileHandle(p, fl, mode, r);
    clean('new')(); const ctx = {}; now(`openFileHandle ${p}`, () => handle(undefined, ctx)); out('ctx', JSON.stringify(ctx));
    clean('new')(); await called(`openFileHandle ${p}`, (r) => handle(r));
    clean('new')(); await promised(`openFileHandle ${p}`, (r) => handle(r));
  }
  for (const fd of [-1, 1.5, NaN, Infinity, -Infinity, 2 ** 31, 1e21, '1', 'x'.repeat(40), "it's", null, undefined, {}, [], () => {}, function named() {}, class Q {}, new (class Q {})(), Object.create(null), Symbol('s'), Symbol(), true, 5n, new Date(0), /x/]) {
    now('close', () => b.close(fd)); now('fstat', () => b.fstat(fd, false)); now('fsync', () => b.fsync(fd));
  }
  let closing;
  await each('close', () => { closing = fs.openSync('file'); }, (...r) => b.close(closing, ...r));
  await each('close bad', null, (...r) => b.close(9999, ...r));

  // Stats.
  fs.utimesSync('file', 1234.5, 5678.25);
  for (const big of [false, true]) {
    for (const p of ['file', 'link', 'dir', 'nothing', 'file/x', 'dangling', 'loop']) {
      for (const op of ['stat', 'lstat']) {
        now(`${op} ${p}`, () => b[op](p, big, undefined, true)); now(`${op} ${p} quiet`, () => b[op](p, big, undefined, false));
        await called(`${op} ${p}`, (r) => b[op](p, big, r), show, big); await promised(`${op} ${p}`, (r) => b[op](p, big, r));
      }
    }
    const fd = fs.openSync('file');
    now('fstat', () => b.fstat(fd, big)); await called('fstat', (r) => b.fstat(fd, big, r), show, big); await promised('fstat', (r) => b.fstat(fd, big, r));
    fs.closeSync(fd);
    now('fstat bad', () => b.fstat(9999, big, undefined, false)); await called('fstat bad', (r) => b.fstat(9999, big, r)); await promised('fstat bad', (r) => b.fstat(9999, big, r));
    now('statfs', () => b.statfs('.', big)); await called('statfs', (r) => b.statfs('.', big, r), show, big); await promised('statfs', (r) => b.statfs('.', big, r));
    now('statfs none', () => b.statfs('nothing', big)); await called('statfs none', (r) => b.statfs('nothing', big, r)); await promised('statfs none', (r) => b.statfs('nothing', big, r));
  }
  // An FSReqCallback's own flag says which array it is given.
  await called('stat mixed', (r) => b.stat('file', false, r), show, true);
  await called('stat mixed', (r) => b.stat('file', true, r), show, false);
  now('birthtime', () => { const s = fs.statSync('file'); return s.birthtimeMs > 1e12 && s.ctimeMs > 1e12; });

  // Reading and writing.
  let fd = fs.openSync('data', 'w+');
  const u8 = new Uint8Array(8);
  const text = Buffer.from('0123456789');
  const ways = async (name, f, req, more) => {
    const ctx = {}; now(name, () => f(undefined, ctx)); out('ctx', JSON.stringify(ctx));
    await called(name, (r) => f(r)); await promised(name, (r) => f(r)); more?.();
  };
  const content = () => out('data', JSON.stringify(fs.readFileSync('data', 'latin1')));
  await ways('writeBuffer', (...r) => b.writeBuffer(fd, text, 0, 10, null, ...r), null, content);
  await ways('writeBuffer at', (...r) => b.writeBuffer(fd, text, 5, 2, 1, ...r), null, content);
  await ways('writeBuffer none', (...r) => b.writeBuffer(fd, text, 10, 0, 1, ...r), null, content);
  await ways('writeBuffer view', (...r) => b.writeBuffer(fd, new Uint16Array(new Uint8Array(text).buffer, 2, 2), 1, 2, 0, ...r), null, content);
  await ways('writeBuffer bad', (...r) => b.writeBuffer(9999, text, 0, 1, null, ...r));
  for (const [s, enc] of [['héllo', 'utf8'], ['héllo', 'latin1'], ['héllo', 'utf16le'], ['68e9', 'hex'], ['aGk=', 'base64'], ['aGk', 'base64url'], ['h\u0169', 'ascii'], ['', 'utf8'], ['x', undefined], ['x', 'nonsense']]) {
    fs.ftruncateSync(fd);
    await ways(`writeString ${enc}`, (...r) => b.writeString(fd, s, 0, enc, ...r), null, () => out('data', fs.readFileSync('data', 'hex')));
  }
  await ways('writeString at', (...r) => b.writeString(fd, 'zz', 3, 'utf8', ...r), null, () => out('data', fs.readFileSync('data', 'hex')));
  await ways('writeString bad', (...r) => b.writeString(9999, 'x', null, 'utf8', ...r));
  await each('writeBuffers', () => fs.ftruncateSync(fd), (...r) => b.writeBuffers(fd, [Buffer.from('ab'), new Uint8Array(0), Buffer.from('cde')], 0, ...r)); content();
  await each('writeBuffers end', null, (...r) => b.writeBuffers(fd, [Buffer.from('xy')], null, ...r)); content();
  await each('writeBuffers none', null, (...r) => b.writeBuffers(fd, [], 0, ...r));
  await each('writeBuffers bad', null, (...r) => b.writeBuffers(9999, [text], 0, ...r));
  fs.writeFileSync('data', text);
  for (const at of [-1, 0, 3n, 8, 10, 100n, -1n]) {
    const p = typeof at === 'bigint' ? `${at}n` : at;
    u8.fill(0); await each(`read ${p}`, () => u8.fill(0), (...r) => b.read(fd, u8, 2, 5, at, ...r), (n) => `${n} ${Buffer.from(u8).toString('latin1').replaceAll('\0', '.')}`);
  }
  await each('read none', null, (...r) => b.read(fd, u8, 0, 0, 0, ...r));
  await each('read bad', null, (...r) => b.read(9999, u8, 0, 1, -1, ...r));
  const many = [new Uint8Array(3), new Uint8Array(0), new Uint16Array(2)];
  await each('readBuffers', () => many.forEach((m) => m.fill(0)), (...r) => b.readBuffers(fd, many, 2, ...r), (n) => `${n} ${many.map((m) => Buffer.from(m.buffer).toString('latin1'))}`);
  await each('readBuffers bad', null, (...r) => b.readBuffers(9999, many, null, ...r));
  for (const op of ['fsync', 'fdatasync']) { await each(op, null, (...r) => b[op](fd, ...r)); await each(`${op} bad`, null, (...r) => b[op](9999, ...r)); }
  for (const len of [4, 0, 6, -1]) await each(`ftruncate ${len}`, null, (...r) => b.ftruncate(fd, len, ...r)); content();
  await each('fchmod', null, (...r) => b.fchmod(fd, 0o600, ...r)); await each('fchmod bad', null, (...r) => b.fchmod(9999, 0o600, ...r));
  const [uid, gid] = [process.getuid(), process.getgid()];
  await each('fchown', null, (...r) => b.fchown(fd, uid, gid, ...r)); await each('fchown bad', null, (...r) => b.fchown(9999, uid, gid, ...r));
  await each('futimes', null, (...r) => b.futimes(fd, 100.5, 200.25, ...r)); now('times', () => b.stat('data', false, undefined, true)); await each('futimes bad', null, (...r) => b.futimes(9999, 1, 1, ...r));
  fs.closeSync(fd);

  // What changes the tree.
  await each('chmod', null, (...r) => b.chmod('data', 0o604, ...r)); now('mode', () => b.stat('data', false, undefined, true)); await each('chmod none', null, (...r) => b.chmod('nothing', 0o600, ...r));
  for (const op of ['chown', 'lchown']) { await each(op, null, (...r) => b[op]('dangling', uid, gid, ...r)); await each(op, null, (...r) => b[op]('data', -1, -1, ...r)); }
  for (const op of ['utimes', 'lutimes']) { await each(op, null, (...r) => b[op]('dangling', 10, 20.5, ...r)); await each(op, null, (...r) => b[op]('data', 30.25, -40.5, ...r)); now('times', () => b.lstat('dangling', true, undefined, true)); }
  await each('rename', () => { file('from'); clean('to')(); }, (...r) => b.rename('from', 'to', ...r)); await each('rename none', null, (...r) => b.rename('nothing', 'to2', ...r));
  await each('link', clean('hard'), (...r) => b.link('file', 'hard', ...r)); await each('link there', null, (...r) => b.link('file', 'hard', ...r)); clean('hard')();
  await each('symlink', clean('sym'), (...r) => b.symlink('tär get', 'sym', 0, ...r)); await each('symlink there', null, (...r) => b.symlink('file', 'sym', 0, ...r));
  for (const enc of ['utf8', 'buffer', 'hex', 'latin1', undefined, 'nonsense']) await each(`readlink ${enc}`, null, (...r) => b.readlink('sym', enc, ...r));
  await each('readlink file', null, (...r) => b.readlink('file', 'utf8', ...r));
  for (const enc of ['utf8', 'buffer']) await each('realpath', null, (...r) => b.realpath('dir/../link', enc, ...r), (v) => typeof v === 'string' ? v : v.toString());
  await each('realpath loop', null, (...r) => b.realpath('loop', 'utf8', ...r)); await each('realpath none', null, (...r) => b.realpath('nothing', 'utf8', ...r));
  await each('unlink', () => file('gone1'), (...r) => b.unlink('gone1', ...r)); await each('unlink none', null, (...r) => b.unlink('gone1', ...r)); await each('unlink dir', null, (...r) => b.unlink('dir', ...r));
  await each('rmdir', () => { clean('d1')(); fs.mkdirSync('d1'); }, (...r) => b.rmdir('d1', ...r)); await each('rmdir full', null, (...r) => b.rmdir('dir', ...r)); await each('rmdir file', null, (...r) => b.rmdir('file', ...r));
  await each('copyFile', clean('copy'), (...r) => b.copyFile('file', 'copy', 0, ...r)); await each('copyFile there', null, (...r) => b.copyFile('file', 'copy', 1, ...r));
  await each('copyFile none', null, (...r) => b.copyFile('nothing', 'copy', 0, ...r)); now('copyFile mode', () => b.copyFile('file', 'copy', 9)); now('copyFile mode', () => b.copyFile('file', 'copy', 'x'));

  await each('mkdir', clean('m'), (...r) => b.mkdir('m', 0o750, false, ...r)); now('mode', () => b.stat('m', false, undefined, true)); await each('mkdir there', null, (...r) => b.mkdir('m', 0o777, false, ...r)); await each('mkdir under', null, (...r) => b.mkdir('q/r', 0o777, false, ...r));
  for (const p of ['m/a/b/c', `${root}/m/x/y`, 'm/a//z/', 'm/p/../q', 'm/./w', 'm', 'file', 'file/x', 'file/x/y', 'dangling', 'dangling/x', 'loop', 'loop/x', '', '.', '/', 'nö/ü', Buffer.from('buf/a')]) {
    await each(`mkdirp ${p}`, () => { clean('m', 'nö', 'buf')(); fs.mkdirSync('m'); }, (...r) => b.mkdir(p, 0o777, true, ...r));
  }
  const temporary = (v) => { const s = typeof v === 'string' ? v : v.toString('latin1'); fs.rmdirSync(s); return `${typeof v} ${s.slice(0, -6)} ${s.length}`; };
  for (const p of ['tmp-', 'tmpXXXXXX', `${root}/t`, '', 'no/t', Buffer.from('buf')]) await each(`mkdtemp ${p}`, null, (...r) => b.mkdtemp(p, 'utf8', ...r), temporary);
  await each('mkdtemp', null, (...r) => b.mkdtemp('tmp-', 'buffer', ...r), temporary);
  for (const enc of ['utf8', 'buffer', 'latin1', 'hex', undefined]) for (const types of [false, true]) await each(`readdir ${enc}`, null, (...r) => b.readdir('dir', enc, types, ...r));
  await each('readdir none', null, (...r) => b.readdir('nothing', 'utf8', false, ...r)); await each('readdir file', null, (...r) => b.readdir('file', 'utf8', true, ...r)); await each('readdir empty', () => { clean('m')(); fs.mkdirSync('m'); }, (...r) => b.readdir('m', 'utf8', true, ...r));

  // Whole files.
  fs.writeFileSync('big', 'é'.repeat(9000)); fs.writeFileSync('bad', Buffer.from([0x68, 0xff, 0xe9])); fs.writeFileSync('empty', '');
  for (const p of ['file', 'big', 'bad', 'empty', 'nothing', 'dir', 9999]) now(`readFileUtf8 ${p}`, () => b.readFileUtf8(p, 0), (s) => `${s.length} ${JSON.stringify(s.slice(0, 5))}`);
  fd = fs.openSync('file'); now('readFileUtf8 fd', () => b.readFileUtf8(fd, 0)); now('readFileUtf8 fd', () => b.readFileUtf8(fd, 0)); fs.closeSync(fd);
  const W = 0o1101;
  for (const d of ['tëxt', '', 'lone \ud800', text, new Uint16Array([0x4142]), new DataView(new ArrayBuffer(3))]) { now('writeFileUtf8', () => b.writeFileUtf8('w', d, W, 0o644)); out('w', fs.readFileSync('w', 'hex')); }
  now('writeFileUtf8 append', () => b.writeFileUtf8('w', 'more', 0o2101, 0o644)); out('w', fs.readFileSync('w', 'latin1').length);
  now('writeFileUtf8 none', () => b.writeFileUtf8('no/w', 'x', W, 0o644)); now('writeFileUtf8 dir', () => b.writeFileUtf8('dir', 'x', W, 0o644)); now('writeFileUtf8 bad', () => b.writeFileUtf8(9999, 'x', W, 0o644)); now('writeFileUtf8 full', () => b.writeFileUtf8('/dev/full', 'x', W, 0o644));
  fd = fs.openSync('w', 'w'); now('writeFileUtf8 fd', () => b.writeFileUtf8(fd, 'by fd', 0, 0)); fs.closeSync(fd); out('w', fs.readFileSync('w'));
  for (const [n, d] of [['wasm', '\0asm\x01'], ['wa', '\0as'], ['js', 'code'], ['none']]) { if (d) fs.writeFileSync(n, d); now(`format ${n}`, () => b.getFormatOfExtensionlessFile(n)); }
  now('format dir', () => b.getFormatOfExtensionlessFile('dir'));

  // rmSync.
  const rm = (p, prepare, retries = 0, recursive = true, delay = 0) => { prepare?.(); now(`rmSync ${p} ${recursive}`, () => b.rmSync(p, retries, recursive, delay)); now('left', () => fs.lstatSync(p) !== null); };
  const tree = () => { fs.mkdirSync('t/a/b/c', { recursive: true }); fs.writeFileSync('t/a/f', ''); fs.writeFileSync('t/.h', ''); fs.symlinkSync(`${root}/dir`, 't/a/out'); fs.symlinkSync('nowhere', 't/gone'); };
  rm('t', tree); out('dir', fs.readdirSync('dir').length); rm('t/', tree); rm('t', tree, 0, false); rm('t/.'); rm('t/a/out', null, 0, false); rm('t'); rm('nothing'); rm('nothing', null, 0, false); rm('file/x'); rm('file/');
  rm('f1', () => file('f1'), 0, false); rm('f1', () => file('f1')); rm('l1', () => fs.symlinkSync('dir', 'l1')); rm('l1', () => fs.symlinkSync('dir', 'l1'), 0, false); out('dir', fs.readdirSync('dir').length);
  rm('dangling2', () => fs.symlinkSync('no', 'dangling2')); rm('file', null, -1); rm('/proc/self/fd'); rm('/proc/self/maps', null, 2); rm('/proc/self/maps', null, 0, false); rm('loop', null); fs.symlinkSync('loop', 'loop'); rm('loop/x');
  if (uid !== 0) {
    fs.mkdirSync('locked/in', { recursive: true }); fs.writeFileSync('locked/in/f', ''); fs.chmodSync('locked/in', 0o500); rm('locked'); fs.chmodSync('locked/in', 0); rm('locked'); rm('locked/in/f', null, 0, false); fs.chmodSync('locked/in', 0o700); rm('locked');
  }

  // cpSync's.
  const make = () => {
    clean('a', 'b', 'c', 's', 's2')(); fs.mkdirSync('a/sub/deep', { recursive: true }); fs.writeFileSync('a/f', 'x'); fs.mkdirSync('b');
    fs.symlinkSync(`${root}/a/sub`, 'a/abs'); fs.symlinkSync('f', 'a/rel'); fs.writeFileSync('a/sub/deep/g', 'gg'); fs.chmodSync('a/f', 0o641); fs.utimesSync('a/f', 111.5, 222.5);
  };
  make();
  for (const args of [['a', `${root}/a`], ['a', './a/'], ['a', 'file'], ['file', 'a'], ['a', 'a/new/x'], ['./a', 'a/new'], ['a/', 'a/new'], ['a', `${root}/a/sub/n`], ['a', 'zz/yy'], ['nothing', 'zz/yy'], ['/dev/null', 'zz/q'], ['file', 'file'], ['link', 'file'], ['dangling', 'zz/d'], ['file', 'dangling'], ['file', 'file/x'], ['loop', 'q'], ['a', 'file/x'], ['dir', '//tmp'], ['a//sub', 'a/sub'], ['file', '']]) {
    for (const deref of [false, true]) for (const recursive of [false, true]) { now(`cpSyncCheckPaths ${args} ${deref} ${recursive}`, () => b.cpSyncCheckPaths(...args, deref, recursive)); out('zz', fs.existsSync('zz')); clean('zz')(); }
  }
  for (const [s, d, m, times] of [['file', 'nope', 0], ['a', 'o', 0], ['nothing', 'o', 0], ['nothing', 'o', 1], ['a/f', 'o', 0], ['a/f', 'o', 0, true], ['a/f', 'o', 1, true], ['file', 'a', 0], ['file', 'o', 2], ['file', 'o', 9], ['file', 'file/x', 0], ['link', 'o', 0]]) {
    file('o', 'z'); now(`cpSyncOverrideFile ${s} ${d} ${m} ${times}`, () => b.cpSyncOverrideFile(s, d, m, times ?? false)); now('o', () => fs.existsSync('o') && [fs.readFileSync('o', 'latin1'), b.stat('o', false, undefined, true)]);
  }
  const list = (d) => fs.readdirSync(d).sort().map((name) => {
    const p = `${d}/${name}`; const s = fs.lstatSync(p);
    return s.isSymbolicLink() ? `${p}->${fs.readlinkSync(p)}` : s.isFile() ? `${p}:${s.size}:${(s.mode & 0o777).toString(8)}:${s.mtimeMs < 1e9 ? s.mtimeMs : 'now'}` : `${p}/ ${list(p)}`;
  }).join(' ');
  const copy = (s, d, force, deref, exist, verbatim, times) => { now(`cpSyncCopyDir ${[s, d, force, deref, exist, verbatim, times].map((v) => typeof v === 'boolean' ? +v : v)}`, () => b.cpSyncCopyDir(s, d, force, deref, exist, verbatim, times)); if (d !== 'file') out(fs.existsSync(d) ? list(d) : 'none'); };
  copy('a', 'file', true, false, false, false, false);
  for (const verbatim of [false, true]) for (const times of [false, true]) { make(); copy('a', 'c', true, false, false, verbatim, times); }
  copy(`${root}/a/`, 'c/n/m', false, true, true, false, false);
  // Once more over what is there: only one thing may be wrong, as the order is the file system's.
  const over = (prepare, ...rest) => { clean('x1', 'x2')(); fs.mkdirSync('x1'); fs.mkdirSync('x2'); prepare(); copy('x1', 'x2', ...rest); };
  for (const force of [false, true]) for (const deref of [false, true]) for (const exist of [false, true]) for (const verbatim of [false, true]) {
    const o = [force, deref, exist, verbatim, false];
    over(() => { fs.writeFileSync('x1/f', 'new!'); fs.writeFileSync('x2/f', 'old'); }, ...o);
    over(() => { fs.writeFileSync('x1/f', 'new!'); fs.mkdirSync('x2/f'); }, ...o);
    over(() => { fs.writeFileSync('x1/f', 'new!'); fs.symlinkSync('nowhere', 'x2/f'); }, ...o);
    over(() => { fs.writeFileSync('x1/f', 'new!'); fs.symlinkSync(`${root}/x1/f`, 'x2/f'); }, ...o);
    over(() => { fs.symlinkSync('t', 'x1/f'); fs.symlinkSync('t2', 'x2/f'); }, ...o);
    over(() => { fs.symlinkSync('../file', 'x1/f'); fs.symlinkSync('../file', 'x2/f'); }, ...o);
    over(() => { fs.symlinkSync('../file', 'x1/f'); fs.writeFileSync('x2/f', 'old'); }, ...o);
    over(() => { fs.symlinkSync('../file', 'x1/f'); fs.mkdirSync('x2/f'); }, ...o);
    over(() => { fs.symlinkSync(`${root}/dir`, 'x1/f'); fs.symlinkSync(`${root}/dir/sub`, 'x2/f'); }, ...o);
    over(() => { fs.symlinkSync(`${root}/dir/sub`, 'x1/f'); fs.symlinkSync(`${root}/dir`, 'x2/f'); }, ...o);
    over(() => { fs.symlinkSync(`${root}/dir`, 'x1/f'); fs.symlinkSync(`${root}/dir`, 'x2/f'); }, ...o);
  }
  for (const t of ['.', '..', '../dir/', '../nö/./x/..', 'no/../../y', `${root}/dir/ln`, '../link', '../dir/gone/', '/', '../dangling']) over(() => fs.symlinkSync(t, 'x1/f'), true, false, false, false, false);

  // legacyMainResolve.
  fs.mkdirSync('pk/lib', { recursive: true }); fs.writeFileSync('pk/lib/index.js', ''); fs.writeFileSync('pk/m.json', ''); fs.mkdirSync('pi'); fs.writeFileSync('pi/index.node', '');
  for (const args of [['pk', 'lib', 'file:///x'], ['pk', './m', 'file:///x'], ['pk', '../pk//m', 'file:///x'], ['pk', 'm.json'], ['pi', 'no'], ['pi'], ['pk', 'no', 'file:///x%20y%C3%A9'], ['pk', undefined, 'file:///x'], ['pk', '', 'file:///x'], ['pk', 'no', 'bad'], ['pk', 'no', 'http://x/'], ['pk', 'no', 'file:///a%2fb'], ['pk', 'no', 'file:///a%2Fb'], ['pk', 'no'], ['pk', 'no', 'file:///a%ff%zz%4'], ['pk', '../../../../../../..//no', 'file:///x'], ['pk', '/no/./x/..', 'file:///x'], ['pk', 5, 'file://localhost/x']]) {
    now(`legacyMainResolve ${args}`, () => b.legacyMainResolve(...args)); now(`legacyMainResolve abs ${args}`, () => b.legacyMainResolve(`${root}/${args[0]}`, ...args.slice(1)));
  }

  // Async resources: types, triggers, the resource that hooks see, and the context that each runs in.
  const ids = new Map(); const log = [];
  const hook = asyncHooks.createHook({
    init(id, type, trigger, resource) { if (/^FS|STAT/.test(type)) { ids.set(id, `#${ids.size}`); log.push(`init ${ids.get(id)} ${type} ${trigger === asyncHooks.executionAsyncId()} ${resource.constructor.name} ${Object.keys(resource)} ${resource.promise instanceof Promise}`); } },
    before(id) { if (ids.has(id)) log.push(`before ${ids.get(id)}`); }, after(id) { if (ids.has(id)) log.push(`after ${ids.get(id)}`); }, destroy(id) { if (ids.has(id)) log.push(`destroy ${ids.get(id)}`); },
  }).enable();
  const als = new asyncHooks.AsyncLocalStorage();
  const settle = async () => { await new Promise(setImmediate); await new Promise(setImmediate); };
  await als.run('store', () => called('hooks', (r) => { const id = r.getAsyncId?.(); log.push(`id ${ids.get(id)} provider ${r.getProviderType?.()}`); b.stat('file', false, r); }, (v) => `${als.getStore()} ${ids.get(asyncHooks.executionAsyncId())} ${asyncHooks.executionAsyncResource() instanceof FSReqCallback}`));
  await called('hooks error', (r) => b.stat('nothing', false, r)); await settle();
  await als.run('store', async () => { await b.stat('file', false, kUsePromises); log.push(`after await ${als.getStore()}`); }); await b.stat('nothing', false, kUsePromises).catch(() => {}); await settle();
  const w = new StatWatcher(false); log.push(`watcher ${ids.get(w.getAsyncId())} ${w.getProviderType()} ${w.hasRef()}`); w.unref(); log.push(String(w.hasRef())); w.ref(); await new Promise((r) => w.close(r)); log.push(`closed ${w.hasRef()} ${w.getAsyncId() > 0}`); await settle();
  hook.disable(); for (const line of log) out(line);
  const active = () => process.getActiveResourcesInfo().filter((n) => /^FS|Stat/.test(n)).join();
  const wait = b.stat('file', false, kUsePromises); out('active', active()); await wait; await settle(); out('active', active());

  // StatWatcher.
  for (const big of [false, true]) {
    fs.writeFileSync('watched', 'one'); fs.utimesSync('watched', 1, 2);
    const s = new StatWatcher(big); const seen = [];
    await new Promise((resolve) => {
      s.onchange = function(status, stats) {
        const n = (i) => Number(stats[i]);
        seen.push(`${this === s} ${status} ${stats === (big ? bigintStatValues : statValues)} ${n(8)}/${n(26)} ${n(12)}/${n(30)}`);
        if (seen.length === 1) fs.rmSync('watched'); else if (seen.length === 2) { fs.writeFileSync('watched', 'again'); fs.utimesSync('watched', 5, 6); } else resolve();
      };
      out('start', s.start('watched', 20)); out('active', active());
      setTimeout(() => { fs.writeFileSync('watched', 'three'); fs.utimesSync('watched', 3, 4); }, 200);
    });
    out(seen.join('\n'));
    await new Promise((resolve) => s.close(function() { out('close', this === s); resolve(); })); s.close(() => out('never')); out('after', s.hasRef(), s.ref(), s.unref());
  }
  await new Promise((resolve) => { const s = new StatWatcher(false); s.onchange = (status, stats) => { out('missing', status, stats[8], stats[26]); s.close(resolve); }; out(s.start(Buffer.from('nothing'), 20)); });

  const unused = new FSReqCallback(); out('unused', unused.getAsyncId() > 0, unused.getProviderType());

  await new Promise((resolve) => new Worker(__filename).on('exit', resolve));
  process.chdir('/'); fs.rmSync(root, { recursive: true, force: true });
})();
