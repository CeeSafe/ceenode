'use strict';
// What internalBinding('trace_events') and the traces of a process are, for a comparison with Node: each case is a
// child that is traced, and whose files are read. Run as: <binary> trace-dump.js
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-dump-'));
process.on('exit', () => fs.rmSync(base, { recursive: true, force: true }));
let cases = 0;

/** Runs the code traced, and gives its events, file by file. */
function traced(categories, code, { flags = [], pattern, file } = {}) {
  const cwd = path.join(base, String(cases++));
  fs.mkdirSync(cwd);
  const args = categories === null ? [] : ['--trace-event-categories', categories];
  if (pattern) args.push('--trace-event-file-pattern', pattern);
  const script = path.join(cwd, 'main.js');
  if (file) fs.writeFileSync(script, code);
  const child = spawnSync(process.execPath, [...args, '--expose-internals', '--no-warnings', ...flags, ...(file ? [script] : ['-e', code])],
                          { cwd, encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' });
  const files = {};
  for (const name of fs.readdirSync(cwd).filter((name) => name !== 'main.js').sort()) {
    const known = name.replaceAll(String(child.pid), 'PID');
    const text = fs.readFileSync(path.join(cwd, name), 'utf8');
    try {
      files[known] = JSON.parse(text).traceEvents;
    } catch (error) {
      files[known] = null;
      if (known.endsWith('.log')) console.log(known, error.message, text.length);
    }
  }
  return { child, files, events: Object.values(files).flatMap((events) => events ?? []), cwd };
}

function heading(name, { child, files }) {
  console.log(`== ${name}: ${child.status} ${child.signal} ${Object.keys(files).join(' ')}`);
  if (child.stdout) console.log(child.stdout.trimEnd());
  if (child.stderr) console.log('stderr:', child.stderr.replaceAll(String(child.pid), 'PID').trimEnd());
}

const HIDE = new Set(['ts', 'tts', 'dur', 'tdur', 'pid', 'tid', 'id']);
/** An event without its times and numbers, which must be numbers. */
function shape(event, args = (all) => all) {
  for (const key of ['ts', 'tts', 'dur', 'tdur', 'pid', 'tid']) if (!Number.isInteger(event[key])) return `bad ${key}`;
  const rest = Object.keys(event).filter((key) => !HIDE.has(key) && key !== 'args').map((key) => `${key}=${event[key]}`);
  return `${rest.join(' ')}${event.id ? ` id=${/^0x[0-9a-f]+$/.test(event.id)}` : ''} ${JSON.stringify(args(event.args, event))}`;
}

const numbers = (names) => (args) => Object.fromEntries(Object.entries(args).map(([name, value]) => [name, names.includes(name) ? typeof value : value]));
const node = (events) => events.filter((event) => event.ph !== 'M');
const show = (events, args) => events.forEach((event) => console.log(shape(event, args)));
/** Each kind once, in order: how many there are is up to the bootstrap. */
const kinds = (events, args) => [...new Set(events.map((event) => shape(event, args)))].sort().forEach((line) => console.log(line));
/** Those that a file's own names appear in. */
const within = (events, cwd) => events.filter((event) => JSON.stringify(event.args).includes(cwd));

const binding = "const { internalBinding } = require('internal/test/binding'); const b = internalBinding('trace_events');";

// The binding, with nothing traced.
{
  const result = traced(null, `${binding}
    console.log(Reflect.ownKeys(b), b.getEnabledCategories());
    for (const name of Reflect.ownKeys(b)) console.log(name, b[name].name, b[name].length, Object.getOwnPropertyDescriptor(b, name));
    console.log(Object.getOwnPropertyDescriptors(b.CategorySet.prototype));
    const flag = b.getCategoryEnabledBuffer('one');
    console.log(flag, flag.buffer.byteLength, flag.buffer.detached, b.isTraceCategoryEnabled('one'));
    const states = [];
    b.setTraceCategoryStateUpdateHandler((...args) => states.push(args));
    const set = new b.CategorySet(['one', 'two', 'two', 'thr\\0ee']);
    console.log(set, set.enable(), flag[0], b.getEnabledCategories(), b.isTraceCategoryEnabled('one'), b.isTraceCategoryEnabled('none'), states.splice(0));
    const other = new b.CategorySet(['two', 'node.async_hooks']);
    set.enable(); other.enable();
    console.log(b.getEnabledCategories(), states.splice(0));
    set.disable(); set.disable();
    console.log(flag[0], b.getEnabledCategories(), states.splice(0));
    other.disable();
    console.log(b.getEnabledCategories(), states.splice(0));
    const none = new b.CategorySet([]);
    none.enable(); none.disable();
    console.log(b.getEnabledCategories(), states.splice(0), b.trace(66, 'one', 'name', 0));
    for (const call of [() => set.enable.call({}), () => b.trace(), () => b.isTraceCategoryEnabled(), () => b.trace(66, 'one', 'n', 1.5)]) {
      try { console.log(call()); } catch (error) { console.log(error.name, error.code, error.message); }
    }`);
  heading('binding', result);
  kinds(result.events, () => ({}));
}

// V8's own trace, with each kind of argument.
{
  const result = traced('one', `${binding}
    const { TRACE_EVENT_PHASE_BEGIN: B, TRACE_EVENT_PHASE_NESTABLE_ASYNC_BEGIN: b_ } = internalBinding('constants').trace;
    for (const value of [1, 1.5, -0, 1e300, NaN, Infinity, 'text', 'q"\\\\\\n\\t\\u0001\\u007f\\u00e9\\u{1f600}', true, null, { a: [1, { b: 'c' }] }, []]) {
      try { b.trace(B, 'one', 'name', 0, value); } catch (error) { console.log(error.message); }
    }
    b.trace(b_, 'one', 'with id', 255, 'x');
    b.trace(B, 'other', 'not traced', 0);`);
  heading('trace', result);
  show(node(result.events));
}

// Metadata.
for (const flags of [[], ['--title=given']]) {
  const result = traced('other', "process.title = 'set'; process.title = 'again';", { flags });
  heading('metadata', result);
  // How many threads there are, and which are V8's, is each one's own; so is the version until all of it is ours.
  const pool = (event) => /^(PlatformWorkerThread|WorkerThreads)/.test(event.args.name);
  console.log(result.events.some(pool));
  show(result.events.filter((event) => !pool(event)), (args, event) => {
    if (event.name === 'version') return { node: /^24\.\d+\.\d+$/.test(args.node) };
    if (args.name === process.execPath) return { name: 'execPath' };
    if (event.name === 'node') return { process: { ...args.process, versions: Object.keys(args.process.versions).length > 5, keys: Object.keys(args.process) } };
    return args;
  });
  console.log(result.events.every((event) => event.pid === result.child.pid));
  const versions = result.events.find((event) => event.name === 'node')?.args.process.versions;
  console.log(versions !== undefined && Object.keys(versions).every((name) => versions[name] === process.versions[name]));
}

// Categories that Node has none of its own for, and the files' names.
for (const [categories, pattern] of [['', undefined], ['v8', 'v8-${pid}.log'], ['node.console', '${rotation}-${pid}-${rotation}-${pi}.log'], [',,x,', undefined]]) {
  const result = traced(categories, "console.log(process.binding ? 1 : 2, require('trace_events').getEnabledCategories())", { pattern });
  heading(`categories ${JSON.stringify(categories)}`, result);
}

// The public module.
{
  const result = traced(null, `
    const { createTracing, getEnabledCategories } = require('trace_events');
    const { performance } = require('perf_hooks');
    const a = createTracing({ categories: ['node.perf.usertiming', 'node.console'] });
    const b = createTracing({ categories: ['node.fs.sync'] });
    console.log(a, getEnabledCategories());
    a.enable(); b.enable();
    console.log(a.enabled, getEnabledCategories());
    performance.mark('A'); performance.mark('B'); performance.measure('A to B', 'A', 'B');
    const log = console.log; console.log = () => {};
    console.count('x'); console.count('\u00e9'); console.time('y'); console.timeLog('y'); console.timeEnd('y');
    console.log = log;
    require('fs').existsSync(process.cwd());
    a.disable();
    performance.mark('late');
    console.log(getEnabledCategories());
    b.disable();
    console.log(getEnabledCategories(), process.execArgv.length);
  `);
  heading('module', result);
  kinds(node(result.events), (args, event) => (event.name.startsWith('time::') || event.cat.includes('usertiming') ? Object.keys(args) : args));
}

// Files, at once.
{
  const result = traced('node.fs.sync', `
    const fs = require('fs'); const at = (name) => process.cwd() + '/' + name;
    fs.writeFileSync(at('a'), 'hello'); fs.readFileSync(at('a')); fs.readFileSync(at('a'), 'utf8'); fs.appendFileSync(at('a'), 'x');
    const fd = fs.openSync(at('a'), 'r+');
    fs.writeSync(fd, 'abc', 0); fs.writeSync(fd, Buffer.from('abc')); fs.writevSync(fd, [Buffer.from('de')]);
    fs.readSync(fd, Buffer.alloc(3)); fs.readvSync(fd, [Buffer.alloc(2)]);
    fs.fstatSync(fd); fs.fchmodSync(fd, 0o644); fs.ftruncateSync(fd, 2); fs.fsyncSync(fd); fs.fdatasyncSync(fd); fs.futimesSync(fd, 1, 2);
    fs.closeSync(fd);
    fs.writeFileSync(1, '');
    fs.accessSync(at('a')); fs.existsSync(at('a')); fs.statSync(at('a')); fs.lstatSync(at('a')); fs.statfsSync(at('a')); fs.chmodSync(at('a'), 0o600);
    fs.chownSync(at('a'), process.getuid(), process.getgid()); fs.lchownSync(at('a'), process.getuid(), process.getgid());
    fs.utimesSync(at('a'), 1, 2); fs.lutimesSync(at('a'), 1, 2);
    fs.symlinkSync(at('a'), at('s')); fs.readlinkSync(at('s')); fs.linkSync(at('a'), at('l')); fs.renameSync(at('l'), at('m'));
    fs.realpathSync.native(at('s')); fs.copyFileSync(at('a'), at('c')); fs.truncateSync(at('a'), 1);
    fs.mkdirSync(at('d')); fs.mkdirSync(at('e/f/g'), { recursive: true }); fs.mkdtempSync(at('t')); fs.readdirSync(at('e')); fs.readdirSync(at('e'), { withFileTypes: true });
    fs.rmdirSync(at('d')); fs.unlinkSync(at('m')); fs.rmSync(at('s'));
    fs.cpSync(at('e'), at('h'), { recursive: true });
    try { fs.readFileSync(at('no'), 'utf8'); } catch { console.log('no'); }
    try { fs.openSync(at('no')); } catch { console.log('no'); }
    for (const name of fs.readdirSync('.')) if (name !== 'main.js' && !name.endsWith('.log')) fs.rmSync(name, { recursive: true });
  `, { file: true });
  heading('fs.sync', result);
  const own = node(result.events);
  // From the first that the script itself did.
  const first = own.findIndex((event) => event.name === 'fs.sync.write') - 2;
  show(own.slice(first));
}

// Later.
{
  const result = traced('node.fs.async', `
    const fs = require('fs/promises'); const at = (name) => process.cwd() + '/' + name;
    (async () => {
      const old = require('fs'); const later = (name, ...args) => new Promise((done) => old[name](...args, (...result) => done(result)));
      const [, fd] = await later('open', at('a'), 'w+');
      await later('write', fd, 'text'); await later('write', fd, Buffer.from('text')); await later('writev', fd, [Buffer.from('x')]);
      await later('read', fd, Buffer.alloc(4), 0, 4, 0); await later('readv', fd, [Buffer.alloc(4)]);
      await later('fstat', fd); await later('fchmod', fd, 0o644); await later('ftruncate', fd, 2); await later('fsync', fd); await later('fdatasync', fd); await later('futimes', fd, 1, 2);
      await later('fchown', fd, process.getuid(), process.getgid());
      await later('close', fd);
      await fs.access(at('a')); await fs.stat(at('a')); await fs.lstat(at('a')); await fs.statfs(at('a')); await fs.chmod(at('a'), 0o600);
      await fs.lchown(at('a'), process.getuid(), process.getgid()); await later('chown', at('a'), process.getuid(), process.getgid());
      await fs.utimes(at('a'), 1, 2); await fs.lutimes(at('a'), 1, 2);
      await fs.symlink(at('a'), at('s')); await fs.readlink(at('s')); await fs.link(at('a'), at('l')); await fs.rename(at('l'), at('m')); await later('realpath', at('s')); await fs.realpath(at('s'));
      await fs.copyFile(at('a'), at('c')); await fs.truncate(at('a'), 1);
      await fs.mkdir(at('d')); await fs.mkdir(at('e/f'), { recursive: true }); await fs.mkdtemp(at('t')); await fs.readdir(at('e'));
      await fs.rmdir(at('d')); await fs.unlink(at('m')); await fs.stat(at('no')).catch(() => {}); await fs.open(at('no')).catch(() => {});
      const handle = await fs.open(at('a'), 'r+'); await handle.read(Buffer.alloc(1)); await handle.write('x'); await handle.stat(); await handle.close();
      await fs.writeFile(at('a'), 'abc'); await fs.readFile(at('a'));
      old.readdirSync('.').forEach((name) => { if (name !== 'main.js' && !name.endsWith('.log')) old.rmSync(name, { recursive: true }); });
    })();`, { file: true });
  heading('fs.async', result);
  const own = node(result.events);
  // Descriptors and inodes differ; an error or none does not.
  show(own, (args) => Object.fromEntries(Object.entries(args).map(([name, value]) => [name, name === 'result' ? Math.sign(value) : String(value).replace(result.cwd, '').replace(base, 'BASE').replace(/^\/t\w{6}$/, '/t')])));
  const open = new Map();
  for (const { ph, id } of own) open.set(id, (open.get(id) ?? 0) + (ph === 'b' ? 1 : -1));
  console.log([...open.values()].every((count) => count === 0));
}

// Directories, both ways.
{
  const result = traced('node.fs_dir.sync,node.fs_dir.async', `
    const fs = require('fs');
    const d = fs.opendirSync('.'); d.readSync(); d.closeSync();
    try { fs.opendirSync('no'); } catch { console.log('no'); }
    (async () => {
      const e = await fs.promises.opendir('.'); await e.read(); await e.close();
      await fs.promises.opendir('no').catch(() => console.log('no'));
    })();`, { file: true });
  heading('fs_dir', result);
  show(node(result.events), (args) => ({ ...args, ...('result' in args && { result: Math.sign(args.result) }) }));
}

// The network.
{
  const result = traced('node.net.native', `
    const net = require('net');
    const server = net.createServer((socket) => socket.end()).listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      net.connect(port, '127.0.0.1').resume().on('close', () => {
        server.close();
        const closed = net.connect(port, '127.0.0.1').on('error', () => {
          const local = net.createServer((socket) => socket.end()).listen('sock', () => {
            net.connect('sock').resume().on('close', () => {
              local.close();
              const hidden = net.createServer((socket) => socket.end()).listen('\\0hidden' + process.pid, () => {
                net.connect('\\0hidden' + process.pid).resume().on('close', () => { hidden.close(); net.connect('gone').on('error', () => {}); });
              });
            });
          });
        });
      });
    });`);
  heading('net', result);
  show(node(result.events), (args) => ({ ...args, ...('port' in args && { port: typeof args.port }), ...('pipe_path' in args && { pipe_path: args.pipe_path.replace(String(result.child.pid), 'PID') }) }));
}
{
  const result = traced('node.dns.native', `
    const dgram = require('dgram'); const dns = require('dns');
    const server = dgram.createSocket('udp4');
    // An answer that says no such name.
    server.on('message', (message, from) => { const reply = Buffer.from(message); reply[2] = 0x81; reply[3] = 0x83; reply.writeUInt32BE(0, 8); server.send(reply.subarray(0, message.length), from.port, from.address); });
    server.bind(0, '127.0.0.1', async () => {
      const resolver = new dns.promises.Resolver({ timeout: 2000, tries: 1 });
      resolver.setServers(['127.0.0.1:' + server.address().port]);
      for (const type of ['resolve4', 'resolve6', 'resolveAny', 'resolveCaa', 'resolveCname', 'resolveMx', 'resolveNaptr', 'resolveNs', 'resolvePtr', 'resolveSrv', 'resolveSoa', 'resolveTlsa', 'resolveTxt'])
        await resolver[type]('name.invalid').then(() => console.log('answer'), (error) => console.log(type, error.code));
      for (const address of ['192.0.2.1', '2001:db8::1']) await resolver.reverse(address).catch((error) => console.log(error.code));
      resolver.cancel();
      server.close();
      for (const family of [0, 4, 6]) await dns.promises.lookup('localhost', { family, order: 'ipv4first' }).catch(() => {});
      await dns.promises.lookupService('127.0.0.1', 80).catch(() => {});
    });`);
  heading('dns', result);
  show(node(result.events), (args) => ({ ...args, ...('count' in args && { count: typeof args.count }) }));
}

// The pool, the loop, and promises.
{
  const result = traced('node.threadpoolwork.sync,node.threadpoolwork.async', `
    require('crypto').pbkdf2('a', 'b', 1, 20, 'sha512', () => require('zlib').deflate('text', () => {}));`);
  heading('pool', result);
  kinds(node(result.events));
  console.log(new Set(node(result.events).filter((event) => event.ph === 'B').map((event) => event.tid === result.child.pid)));
}
{
  const result = traced('node.perf.event_loop', "const h = require('perf_hooks').monitorEventLoopDelay({ resolution: 1 }); h.enable(); setTimeout(() => h.disable(), 60);");
  heading('event_loop', result);
  kinds(node(result.events), numbers(['value']));
}
{
  const result = traced('node.promises.rejections', `
    const p = Promise.reject(1); process.on('unhandledRejection', () => {}); setImmediate(() => p.catch(() => {})); Promise.reject(2).catch(() => {});
    new Promise((resolve, reject) => { resolve(1); reject(2); });`);
  heading('rejections', result);
  show(node(result.events));
}

// The environment, and what begins it.
for (const category of ['node.bootstrap', 'node.environment']) {
  const result = traced(category, 'setTimeout(() => {}, 1); setImmediate(() => {}); process.on("beforeExit", () => {})');
  heading(category, result);
  // A part of their own says how the process was begun.
  kinds(node(result.events), (args) => (args.args ? { args: args.args.args.map((arg) => arg.replace(process.execPath, 'execPath')), exec_args: args.args.exec_args } : args));
}
{
  const result = traced('node.environment', "const { Worker } = require('worker_threads'); new Worker('0', { eval: true, argv: [1], execArgv: ['--no-warnings'] })", { file: true });
  heading('environments', result);
  const events = result.events.filter((event) => event.name === 'Environment');
  for (const { id } of events.filter((event) => event.ph === 'b'))
    show(events.filter((event) => event.id === id), (args) => (args.args ? { args: args.args.args.map((arg) => arg.replace(process.execPath, 'execPath').replace(result.cwd, '')), exec_args: args.args.exec_args } : args));
}
{
  const result = traced('node.vm.script', `const vm = require('vm'); new vm.Script('1', { filename: 'a"b' }).runInThisContext(); vm.runInNewContext('2');
    try { new vm.Script('(', { filename: 'bad' }); } catch { console.log('bad'); }`);
  heading('vm', result);
  show(node(result.events));
}

// async_hooks: the native types, and those of JavaScript.
{
  const result = traced('node.async_hooks', "setTimeout(() => {}, 1); require('fs').stat('.', () => {}); require('crypto').randomBytes(4, () => {}); Promise.resolve().then(() => {});");
  heading('async_hooks', result);
  kinds(node(result.events), (args) => (args.data ? Object.keys(args.data) : args));
}

// Workers.
{
  const result = traced('node.bootstrap', `
    const { Worker } = require('worker_threads');
    new Worker('0', { eval: true }).on('exit', () => new Worker('0', { eval: true, name: 'called "it"' }));`);
  heading('worker', result);
  const names = result.events.filter((event) => event.name === 'thread_name' && event.args.name.startsWith('[worker'));
  show(names);
  console.log(new Set(names.map((event) => event.tid)).size, names.every((event) => event.tid !== event.pid));
}

// The ways out, and more than one file's worth.
for (const [name, code] of [['exit', 'process.exit(3)'], ['throw', "process.on('uncaughtException', () => process.exit(4)); throw 1"], ['uncaught', "console.error = () => {}; setTimeout(() => { throw 1; }, 5)"], ['rejected', 'Promise.reject(1)'], ['in a handler', "process.on('uncaughtException', () => { throw 2; }); setTimeout(() => { throw 1; }, 5)"], ['reallyExit', 'process.reallyExit(5)']]) {
  const result = traced('one', `${binding} b.trace(66, 'one', 'last', 0); ${code}`);
  result.child.stderr = '';
  heading(name, result);
  show(node(result.events));
}
{
  const result = traced('one', `${binding} let i = 0; (function more() { for (let j = 0; j < 40000; j++) b.trace(66, 'one', 'n', 0, i++); if (i < 700000) setTimeout(more, 30); })();`);
  const all = Object.values(result.files).map((events) => events?.filter((event) => event.ph === 'B').map((event) => event.args.data) ?? []);
  const seen = all.flat();
  heading('rotation', result);
  console.log(seen.length > 600000, seen.every((value, at) => at === 0 || value > seen[at - 1]), Object.values(result.files).map((events) => events?.some((event) => event.name === 'version')));
}
