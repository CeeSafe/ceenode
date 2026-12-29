// The permission binding, and what each function that needs a permission says without it, for Node and for the port.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const dir = '/tmp/ceenode-permission';
const line = (...a) => fs.writeSync(1, a.join(' ') + '\n');

if (process.argv[2] === undefined) {
  fs.rmSync(dir, { recursive: true, force: true });
  for (const d of ['read', 'write', 'both', 'none', 'read/sub', 'none/sub', 'tree/ab', 'tree/abc', 'tree/x', 'read/pack', 'none/pack']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  for (const d of ['read', 'write', 'both', 'none', 'read/sub', 'none/sub', 'tree/ab', 'tree/abc', 'tree/x']) fs.writeFileSync(path.join(dir, d, 'f'), 'text');
  for (const d of ['read', 'none']) fs.writeFileSync(path.join(dir, d, 'pack/package.json'), '{"main":"./m.js","type":"commonjs"}');
  for (const d of ['read', 'none']) fs.writeFileSync(path.join(dir, d, 'pack/m.js'), 'module.exports = 1');
  for (const d of ['read', 'none']) fs.writeFileSync(path.join(dir, d, 'e.env'), 'A_VARIABLE=1');
  const some = [`--allow-fs-read=${dir}/read`, `--allow-fs-read=${dir}/both`, `--allow-fs-write=${dir}/write`, `--allow-fs-write=${dir}/both`];
  const run = (name, flags, what, options) => {
    const r = spawnSync(process.execPath, ['--no-warnings', '--expose-internals', ...flags, __filename, what], { encoding: 'utf8', ...options });
    line(`# ${name}\n` + (r.stdout + r.stderr).replaceAll(process.execPath, 'BIN').replace(/\((node|edge):\d+\)/g, '(node:P)').replace(/`(node|edge) --trace/g, '`node --trace').replace(/\n\n?Node\.js v.*/, '') + `${r.status} ${r.signal}`);
  };
  run('no model', [], 'has');
  run('nothing', ['--permission'], 'all');
  run('some', ['--permission', ...some], 'all');
  run('everything', ['--permission', '--allow-fs-read=*', '--allow-fs-write=*', '--allow-worker', '--allow-child-process', '--allow-addons', '--allow-wasi', '--allow-inspector'], 'has');
  run('reading everything', ['--permission', '--allow-fs-read=*'], 'has');
  run('writing everything', ['--permission', '--allow-fs-write=*'], 'has');
  run('by the environment', [], 'has', { env: { ...process.env, NODE_OPTIONS: '--permission --allow-worker' } });
  for (const allowed of [['tree/ab'], ['tree/ab*'], ['tree/abc'], ['tree/ab/'], ['tree/ab/*'], ['tree/*'], ['tree'], ['tree/a*'], ['tree/ab', 'tree/abc'], ['tree/ab', 'tree/x'], ['tree/ab*', 'tree/abc/f'], ['tree/x/f'], ['tree/new'], ['tree/../read'], ['tree/ab/f', 'tree/ab'], ['*b'], ['']]) {
    run(`tree ${allowed}`, ['--permission', ...allowed.map((p) => `--allow-fs-write=${dir}/${p}`)], 'tree');
  }
  run('relative', ['--permission', '--allow-fs-write=read', '--allow-fs-write=./both/', '--allow-fs-write=../ceenode-permission/write'], 'tree', { cwd: dir });
  run('workers', ['--permission', '--allow-worker', '--allow-fs-read=*'], 'worker');
  run('children', ['--permission', '--allow-child-process', '--allow-fs-read=*'], 'child');
  run('an audit of flags', ['--allow-fs-read=*'], 'has');
  run('addons', ['--permission', '--allow-fs-read=*'], 'addon');
  fs.rmSync(dir, { recursive: true, force: true });
  return;
}

const shown = (e) => (e === null || e === undefined ? 'fine' : `${e.name} ${e.code} ${e.permission} ${e.resource} | ${e.message}`)
  .replace(/(Kd|mk)-?\w{6}\b/g, '$1XXXXXX').replaceAll(process.execPath, 'BIN');
const scopes = ['fs', 'fs.read', 'fs.write', 'child', 'worker', 'wasi', 'inspector', 'addon', 'addons', 'net', '', 'FS', 'fs.'];

async function all() {
  const { internalBinding } = require('internal/test/binding');
  const now = (name, f) => { try { const v = f(); line(name, 'fine', typeof v); return v; } catch (e) { line(name, shown(e)); } };
  const later = async (name, f) => {
    let threw = true;
    try {
      await new Promise((resolve, reject) => { f((e) => { e ? reject(e) : resolve(); }); threw = false; });
      line(name, 'fine');
    } catch (e) { line(name, threw ? 'threw' : 'called back', shown(e)); }
  };
  const promised = async (name, f) => {
    let threw = true;
    try { const p = f(); threw = false; const v = await p; line(name, 'fine'); if (v?.close) await v.close(); } catch (e) { line(name, threw ? 'threw' : 'rejected', shown(e)); }
  };
  const both = async (name, ...args) => {
    now(name + 'Sync', () => fs[name + 'Sync'](...args));
    await later(name, (done) => fs[name](...args, done));
    if (fs.promises[name]) await promised('promises.' + name, () => fs.promises[name](...args));
  };
  for (const where of ['read', 'write', 'both', 'none']) {
    line('## ' + where);
    const at = (...p) => path.join(dir, where, ...p);
    await both('access', at('f'));
    await both('stat', at('f'));
    await both('lstat', at('f'));
    await both('statfs', at('f'));
    await both('readdir', at('sub'));
    await both('readlink', at('f'));
    await both('realpath', at('f'));
    now('realpath.native', () => fs.realpathSync.native(at('f')));
    await both('symlink', at('f'), at('l'));
    await both('link', at('f'), at('l2'));
    await both('rename', at('nothing'), at('nothing2'));
    await both('unlink', at('nothing'));
    await both('rmdir', at('nothing'));
    await both('mkdir', at('f'));
    await both('mkdir', at('f', 'x', 'y'), { recursive: true });
    await both('chmod', at('f'), 0o644);
    await both('chown', at('nothing'), 1, 1);
    await both('lchown', at('nothing'), 1, 1);
    await both('utimes', at('f'), 1, 1);
    await both('lutimes', at('f'), 1, 1);
    await both('mkdtemp', at('mk-'));
    await both('mkdtemp', at('mk-'), { encoding: 'buffer' });
    await both('copyFile', at('f'), path.join(dir, 'write/copied'));
    await both('copyFile', path.join(dir, 'read/f'), at('copied'));
    await both('cp', at('f'), path.join(dir, 'write/copied'));
    await both('cp', path.join(dir, 'read/sub'), at('copied-sub'), { recursive: true });
    await both('rm', at('nothing'));
    await both('rm', at('nothing'), { recursive: true, force: true });
    for (const flag of ['r', 'r+', 'w', 'a', 'a+', 'wx', 'rs', 'rs+', fs.constants.O_RDONLY | fs.constants.O_CREAT, fs.constants.O_WRONLY]) await both('open', at('f'), flag);
    await both('readFile', at('f'));
    await both('readFile', at('f'), 'utf8');
    await both('writeFile', at('w'), 'x');
    await both('appendFile', at('w'), 'x');
    await both('appendFile', at('w'), Buffer.from('x'));
    await both('truncate', at('f'), 4);
    await both('opendir', at('sub'));
    await both('stat', Buffer.from(at('f')));
    await both('stat', 'file://' + at('f'));
    await both('stat', new URL('file://' + at('f')));
    now('existsSync', () => { line(fs.existsSync(at('f'))); });
    now('watch', () => fs.watch(at('f')).close());
    now('watchFile', () => { fs.watchFile(at('f'), () => {}); fs.unwatchFile(at('f')); });
    await promised('openAsBlob', () => fs.openAsBlob(at('f')));
    await later('createReadStream', (done) => fs.createReadStream(at('f')).on('error', done).on('data', () => {}).on('close', done));
    await later('createWriteStream', (done) => { const s = fs.createWriteStream(at('ws')); s.on('error', done).on('close', done); s.end('x'); });
    now('chdir', () => process.chdir(at('sub')));
    now('loadEnvFile', () => process.loadEnvFile(at('e.env')));
    now('require', () => require(at('pack')));
    await promised('import', () => import(at('pack/m.js')));
    now('findPackageJSON', () => require('module').findPackageJSON(at('pack/m.js')));
    now('heap snapshot', () => require('v8').writeHeapSnapshot(at('heap')) && undefined);
    now('compile cache', () => { const r = require('module').enableCompileCache(at('cache')); line(r.status, (r.message ?? '').replace(/v24[^ /]*/, 'TAG').replace(/v15[^ /]*/, 'TAG')); });
    const b = internalBinding('fs');
    now('rmSync', () => b.rmSync(at('nothing'), 0, false, 0));
    now('cpSyncCheckPaths', () => b.cpSyncCheckPaths(at('f'), at('g'), true, false));
    now('cpSyncOverrideFile', () => b.cpSyncOverrideFile(at('f'), at('g'), 0, false));
    now('legacyMainResolve', () => b.legacyMainResolve(at('pack/'), './m.js', undefined));
    now('internalModuleStat', () => line(b.internalModuleStat(at('f'))));
    now('getFormatOfExtensionlessFile', () => line(b.getFormatOfExtensionlessFile(at('f'))));
    now('has', () => line(process.permission.has('fs.read', at('f')), process.permission.has('fs.write', at('f')), process.permission.has('fs.read', at()), process.permission.has('fs.read', Buffer.from(at('f')))));
  }
  const cp = require('child_process');
  now('spawn', () => cp.spawn('true'));
  now('spawnSync', () => cp.spawnSync('true', ['x']));
  now('exec', () => cp.exec('true'));
  now('execSync', () => cp.execSync('true'));
  now('fork', () => cp.fork(__filename));
  now('execve', () => process.execve('/bin/true', ['true'], {}));
  now('cluster', () => require('cluster').fork());
  now('Worker', () => new (require('worker_threads').Worker)('1', { eval: true }));
  now('setEngine', () => require('crypto').setEngine('x'));
  now('setEngine twice', () => require('crypto').setEngine('x', 1));
  now('clientCertEngine', () => require('tls').createSecureContext({ clientCertEngine: 'x' }));
  now('privateKeyEngine', () => require('tls').createSecureContext({ privateKeyEngine: 'x', privateKeyIdentifier: 'y' }));
  now('breakOnFirstLine', () => new (require('vm').Script)('1').runInThisContext({ breakOnFirstLine: true }));
  now('dlopen', () => process.dlopen({ exports: {} }, path.join(dir, 'none/x.node')));
  has();
}

function has() {
  line(process.permission === undefined ? 'no process.permission' : Object.keys(process.permission) + ' ' + Object.isFrozen(process.permission));
  const { internalBinding } = require('internal/test/binding');
  const b = internalBinding('permission');
  line(Object.keys(b), Object.isFrozen(b), JSON.stringify(Object.getOwnPropertyDescriptor(b, 'has')), b.has.length, b.has.name);
  const p = process.permission ?? b;
  for (const s of scopes) {
    line(s, p.has(s), b.has(s), ...['/', '/tmp', dir, `${dir}/`, `${dir}/read`, `${dir}/read/`, `${dir}/reader`, `${dir}/read/sub/deep`, '.', '', 'relative', '*', `${dir}/read/../none`, `${dir}//read///f`].map((r) => +p.has(s, r)));
  }
  for (const a of [[], [1], [null], ['fs', 1], ['fs', null], ['fs', {}]]) { try { line(JSON.stringify(a), process.permission?.has(...a)); } catch (e) { line(JSON.stringify(a), shown(e)); } }
  line(process.execArgv.filter((a) => /allow|perm/.test(a)), process.env.NODE_OPTIONS);
}

function tree() {
  for (const p of ['', '/', '/ab', '/ab/', '/abc', '/ab/f', '/ab/f/g', '/abc/f', '/abcd', '/x', '/x/f', '/x/g', '/new', '/new/a', '/newer', '/../read', '/../read/f', '/../both/f', '/../write/f', '/../none', '/../re', '/ab/../x', '//ab//f', '/*', '/ab*', '/./ab']) line(p, process.permission.has('fs.write', `${dir}/tree${p}`));
}

function worker() {
  const { Worker, isMainThread } = require('worker_threads');
  if (!isMainThread) return;
  const code = `const p = process.permission; require('fs').writeSync(1, [p?.has('fs.read'), p?.has('fs.write'), p?.has('worker'), p?.has('child'), process.execArgv.filter((a) => /allow|perm/.test(a))].join(' ') + '\\n');
    try { require('fs').writeFileSync('/tmp/ceenode-permission/none/new', ''); require('fs').writeSync(1, 'written\\n'); } catch (e) { require('fs').writeSync(1, e.code + ' ' + e.message + '\\n'); }`;
  const options = [{}, { execArgv: [] }, { execArgv: ['--permission'] }, { execArgv: ['--permission', '--allow-fs-write=*'] }, { execArgv: ['--allow-fs-write=*'] }, { env: {} }, { env: { NODE_OPTIONS: '--permission --allow-fs-write=*' } }, { env: { NODE_OPTIONS: '--no-permission' } }, { execArgv: ['--no-permission'] }];
  const next = () => {
    const o = options.shift();
    if (o === undefined) return;
    line('worker ' + JSON.stringify(o));
    try { new Worker(code, { eval: true, ...o }).on('error', (e) => line(shown(e))).on('exit', next); } catch (e) { line(shown(e)); next(); }
  };
  next();
}

function child() {
  const cp = require('child_process');
  const code = `const p = process.permission; console.log(p?.has('fs.read'), p?.has('fs.write'), p?.has('child'), process.env.NODE_OPTIONS, process.execArgv.join())`;
  for (const [args, options] of [[[], {}], [['--permission'], {}], [['--allow-fs-write=*'], {}], [[], { env: {} }], [[], { env: { NODE_OPTIONS: '--no-warnings' } }], [[], { env: { NODE_OPTIONS: '--permission' } }], [['--no-permission'], {}]]) {
    const r = cp.spawnSync(process.execPath, [...args, '-e', code], { encoding: 'utf8', ...options });
    line('child', args, JSON.stringify(options), (r.stdout + r.stderr).trim().replace(/^Node\.js v.*/m, '').replaceAll(code, 'CODE').replaceAll(process.execPath, 'BIN'));
  }
  const f = cp.fork(__filename, ['forked']);
  f.on('exit', (c) => line('forked', c));
}

function addon() {
  fs.accessSync(__filename);
  try { process.dlopen({ exports: {} }, '/nowhere/x.node'); } catch (e) { line(e.code, e.message); }
  try { internal(); } catch (e) { line(e.code, e.message); }
  function internal() { require('module')._extensions['.node']({ exports: {} }, '/nowhere/x.node'); }
}

({ all, has, tree, worker, child, addon, forked() { line(process.permission?.has('fs.read'), process.permission?.has('fs.write'), process.env.NODE_OPTIONS); } })[process.argv[2]]();
