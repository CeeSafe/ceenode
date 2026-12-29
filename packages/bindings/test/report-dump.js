// Diagnostic reports: what each section has, how it is laid out, where it goes and what is said meanwhile, for Node and for
// the port. What differs from one run to the next is shown by its kind.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const dir = '/tmp/ceenode-report';
const line = (...a) => fs.writeSync(1, a.join(' ') + '\n');

// By the path of a value: what is the same in every run is shown as it is.
const same = /^(header\.(reportVersion|event|trigger|filename|threadId|cwd|wordSize|arch|platform|osName|osMachine|nodejsVersion|glibcVersionRuntime|release\..*|commandLine\..*)|javascriptStack\..*|userLimits\..*|workers\..*)$/;
const plain = (text) => String(text).replaceAll(process.execPath, 'BIN').replaceAll(/v24\.13\.\d+/g, 'v24').replace(/`(node|edge) --trace/g, '`node --trace').replace(/report\.\d{8}\.\d{6}\.\d+\.(\d+)\.(\d+)\.json/g, 'report.D.T.P.$1.$2.json');
function shape(value, at) {
  if (Array.isArray(value)) return `[${value.length ? shape(value[0], at + '.0') : ''}]`;
  if (value !== null && typeof value === 'object') return '{' + Object.keys(value).map((k) => `${k}:${shape(value[k], at + '.' + k)}`).join(' ') + '}';
  return value === null ? 'null' : typeof value;
}
function show(report, at = '') {
  for (const [key, value] of Object.entries(report)) {
    const here = at ? `${at}.${key}` : key;
    if (here === 'header.componentVersions') line(here, 'node' in value, Object.values(value).every((v) => typeof v === 'string'));
    else if (here === 'environmentVariables') line(here, value.A_VARIABLE, JSON.stringify(value.ANOTHER));
    else if (here === 'nativeStack') line(here, value.length > 2, value.every((f) => /^0x[0-9a-f]{16}$/.test(f.pc) && typeof f.symbol === 'string'), value.some((f) => / \[.*\]$/.test(f.symbol)));
    else if (here === 'sharedObjects') line(here, value.some((l) => /libc\.so/.test(l)), value.every((l) => typeof l === 'string'));
    else if (here === 'libuv') line(here, value.length > 1, shape(value.at(-1), here));
    else if (here === 'workers') { line(here, value.length); value.forEach((w, i) => { line('worker', i); show(w); }); }
    else if (here === 'javascriptStack.stack') line(here, value.length > 0, value.length <= 10 || at !== '', plain(value.filter((f) => f.includes(__filename)).join(' | ')));
    else if (here === 'javascriptHeap.heapSpaces') line(here, Object.keys(value).filter((n) => /^(read_only|new|old|code|large_object)_/.test(n)).sort().join(' '), shape(Object.values(value)[0], here));
    else if (same.test(here) && (value === null || typeof value !== 'object')) line(here, plain(value));
    else if (value !== null && typeof value === 'object' && !Array.isArray(value) && at === '') { line(here); show(value, here); }
    else if (same.test(here + '.0')) line(here, plain(JSON.stringify(value)));
    else line(here, shape(value, here));
  }
}
// The text's own form: each line without its values.
const form = (text) => {
  const lines = text.split('\n');
  return `${lines.length > 10} ${text.endsWith('}\n')} ${lines.slice(0, 4).map((l) => JSON.stringify(l.slice(0, 60))).join('')} ${lines.every((l) => /^ *$|^( {2})*[^ ]/.test(l))}`;
};

if (process.argv[2] === undefined) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
  const env = { ...process.env, A_VARIABLE: 'its value', ANOTHER: 'a "quoted" \\ one\n\twith \x01 more é' };
  const run = (name, flags, what, options) => {
    fs.rmSync(`${dir}/pipe`, { force: true });
    const r = spawnSync(process.execPath, [...flags, __filename, what], { encoding: 'utf8', cwd: dir, env, ...options });
    line(`# ${name}`);
    const err = plain(r.stderr).replace(/ ?\d+: 0x[^\n]*\n/g, '').replace(/\((node|edge):\d+\)/g, '(node:P)').replace(/<--- (Last|JS)[^]*?(?=FATAL)/, '').replace(/^\s*at .*(node:internal|file:).*\n/gm, '').replace(/Node\.js v.*/, 'Node.js vX')
      // Each engine's own words, and what the errors binding has yet to say.
      .replace(/^(\d+: ).*?(node:[^)\n]*)\)?$/gm, '$1$2').replace(/ERROR: .* Allocation failed/, 'ERROR: X Allocation failed').replace(/(Thrown at:\n)(    at .*\n)+/, '$1')
      .replace(/^node:internal\/process\/promises:.*\n.*\n.*\n|^.*:\d+\n  reject\(\).*\n.*\n/m, '');
    const out = plain(r.stdout).replace(/^\{\n[^]*?^\}$/gm, (text) => `REPORT ${form(text + '\n')} ${JSON.parse(text).header.filename}`);
    line(out + '--' + err.slice(0, 4000) + `-- ${r.status} ${r.signal}`);
    for (const d of ['', 'sub']) {
      for (const f of fs.readdirSync(path.join(dir, d)).sort()) {
        const file = path.join(dir, d, f);
        if (!fs.statSync(file).isFile()) continue;
        const text = fs.readFileSync(file, 'utf8');
        line('file', d, plain(f), form(text));
        try { const report = JSON.parse(text); line(plain(`${report.header.event} | ${report.header.trigger} | ${report.header.filename} | ${report.header.threadId ?? 0} | ${report.javascriptStack.message} | ${JSON.stringify(report.javascriptStack.errorProperties)}`)); } catch (e) { line('no JSON', e.message); }
        fs.rmSync(file);
      }
    }
  };
  run('everything', [], 'all');
  run('without', ['--report-exclude-network', '--report-exclude-env'], 'all');
  run('errors', [], 'errors');
  run('handles', [], 'handles');
  run('handles without names', ['--report-exclude-network'], 'handles');
  run('settings', ['--expose-internals'], 'settings');
  run('settings of the flags', ['--expose-internals', '--report-compact', '--report-on-fatalerror', '--report-on-signal', '--report-uncaught-exception', '--report-signal=SIGUSR1', '--report-dir=sub', '--report-filename=named.json', '--report-exclude-env'], 'settings');
  run('writing', [], 'write');
  run('writing into', ['--report-dir=sub'], 'write');
  run('writing nowhere', ['--report-dir=none'], 'write');
  run('writing compactly', ['--report-compact', '--report-filename=named.json'], 'write');
  run('writing out', ['--report-filename=stdout'], 'once');
  run('writing to the errors', ['--report-filename=stderr', '--report-compact'], 'quiet');
  for (const what of ['throw', 'throw-plain', 'throw-nothing', 'throw-symbol', 'throw-bare', 'reject', 'throw-caught', 'throw-in-worker']) run(what, ['--report-uncaught-exception'], what);
  run('traced', ['--report-uncaught-exception', '--trace-uncaught'], 'throw');
  run('signal', ['--report-on-signal'], 'signal');
  run('another signal', ['--report-on-signal', '--report-signal=SIGWINCH'], 'signal');
  run('abort', ['--report-on-fatalerror'], 'abort');
  run('memory', ['--report-on-fatalerror', '--max-old-space-size=20'], 'memory');
  run('memory without', ['--max-old-space-size=20'], 'memory');
  run('memory compactly', ['--report-on-fatalerror', '--report-compact', '--report-dir=sub', '--report-filename=full.json', '--max-old-space-size=20'], 'memory');
  // The limit of open files is raised at the start, for the process and its children.
  for (const [soft, hard] of [[100, 200], [200, 200], [255, 256]]) {
    const code = `const { soft, hard } = process.report.getReport().userLimits.open_files;
      console.log(soft, hard, ...require('child_process').execSync('ulimit -Sn; ulimit -Hn', { encoding: 'utf8' }).split(/[^0-9]+/))`;
    const r = spawnSync('/bin/sh', ['-c', `ulimit -Sn ${soft} && ulimit -Hn ${hard} && exec "$0" -e "$1"`, process.execPath, code], { encoding: 'utf8' });
    line('open files', soft, hard, r.stdout, r.stderr, r.status);
  }
  run('workers', [], 'workers');
  run('permission', ['--permission', '--allow-fs-read=*', `--allow-fs-write=${dir}/sub`], 'permission');
  run('permission to all', ['--permission', '--allow-fs-read=*', '--allow-fs-write=*'], 'permission');
  fs.rmSync(dir, { recursive: true, force: true });
  return;
}

const told = (name, f) => { try { line(name, plain(JSON.stringify(f()))); } catch (e) { line(name, e.name, e.code, e.message); } };
const what = {
  all() {
    const text = process.report.getReport();
    show(typeof text === 'string' ? JSON.parse(text) : text);
  },
  errors() {
    const { getReport } = process.report;
    class Mine extends Error { constructor() { super('mine'); this.code = 'E_MINE'; this.info = { a: 1 }; this.many = [1, 2]; this[7] = 'seven'; this[Symbol('s')] = 1; } }
    const errors = {
      plain: new Error('a message'), lines: new Error('a\nmessage\n  of lines'), mine: new Mine(), none: undefined, text: 'text', number: 1,
      null: null, object: {}, stack: { stack: 'one\n  two\n\tthree\nfour' }, single: { stack: 'one', message: 'm', more: null }, odd: { stack: 1 },
      empty: { stack: '' }, ended: { stack: 'one\ntwo\n' }, thrower: { get stack() { throw new Error('no'); } },
      properties: { stack: 'a\nb\nc', get bad() { throw new Error('no'); }, good: 1, symbol: Symbol('x'), text: 'é "q"' },
      proxy: new Proxy({}, { ownKeys() { throw new Error('no'); }, get() { return 'x\ny\nz'; } }),
      function: Object.assign(() => {}, { stack: 'f\ng\nh', own: true }), cause: new Error('c', { cause: new Error('d') }),
      aggregate: new AggregateError([new Error('e')], 'g'), array: [1, 2],
    };
    for (const [name, error] of Object.entries(errors)) {
      told(name, () => {
        const { javascriptStack } = getReport(error);
        if (javascriptStack.stack) javascriptStack.stack = javascriptStack.stack.filter((f) => !/node:|\bnative\b/.test(f));
        return javascriptStack;
      });
    }
  },
  handles() {
    const net = require('net');
    const dgram = require('dgram');
    const server = net.createServer().listen(0, '127.0.0.1', () => {
      const six = net.createServer().listen(0, '::1', () => {
        const pipe = net.createServer().listen(`${dir}/pipe`, () => {
          const udp = dgram.createSocket('udp4').bind(0, '127.0.0.1', () => {
            const client = net.connect(server.address().port, '127.0.0.1', () => {
              const watcher = fs.watch(dir);
              fs.watchFile(__filename, () => {});
              const child = require('child_process').spawn('sleep', ['5']);
              const timer = setTimeout(() => {}, 100000);
              process.on('SIGHUP', () => {});
              const ports = new Map([[server.address().port, 'SERVER'], [six.address().port, 'SIX'], [udp.address().port, 'UDP'], [client.localPort, 'CLIENT']]);
              const all = process.report.getReport().libuv;
              const shown = all.filter((h) => h.type !== 'loop').map((h) => {
                for (const end of ['localEndpoint', 'remoteEndpoint']) if (h[end]?.port) h[end].port = ports.get(h[end].port) ?? 'other';
                if (h.pid) h.pid = h.pid === child.pid;
                for (const number of ['firesInMsFromNow', 'sendBufferSize', 'recvBufferSize', 'fd', 'repeat']) if (number in h) h[number] = typeof h[number];
                h.address = /^0x[0-9a-f]{16}$/.test(h.address);
                return JSON.stringify(h);
              });
              // The engine's own handles are each program's.
              for (const text of shown.filter((t) => !/"type":"(async|check|prepare|idle|timer)"/.test(t)).sort()) line(text);
              const kinds = ['async', 'check', 'timer'].map((k) => all.filter((h) => h.type === k).map((h) => shape(h, ''))[0]);
              kinds.forEach((k) => line(k));
              clearTimeout(timer);
              child.kill();
              process.exit();
            });
          });
        });
      });
    });
  },
  settings() {
    const { report } = process;
    const names = ['compact', 'excludeNetwork', 'excludeEnv', 'directory', 'filename', 'signal', 'reportOnFatalError', 'reportOnSignal', 'reportOnUncaughtException'];
    const all = () => names.map((n) => `${n}=${JSON.stringify(report[n])}`).join(' ');
    line(all());
    for (const name of names) for (const value of [true, false, 'SIGUSR2', 'a\0b', '', 1, null, undefined, {}]) told(`${name} ${String(value)}`, () => { report[name] = value; return report[name]; });
    line(all());
    const binding = require('internal/test/binding').internalBinding('report');
    line(Object.keys(binding).join(' '));
    for (const name of Object.keys(binding)) line(name, binding[name].name, binding[name].length);
  },
  write() {
    const { report } = process;
    for (const args of [[], ['mine.json'], ['mine.json', new Error('given')], [new Error('alone')], ['none/mine.json'], [`${dir}/whole.json`], ['é.json'], [''], [1], [null], ['a', 1], [undefined, undefined], [{}]]) {
      told(`write ${args.map(String).join(' ')}`, () => report.writeReport(...args));
    }
  },
  once() { told('once', () => typeof process.report.writeReport()); },
  quiet() {
    // Only what is around the report: the rest differs.
    const r = spawnSync(process.execPath, ['--report-filename=stderr', '--report-compact', '-e', 'process.report.writeReport()'], { encoding: 'utf8' });
    line(r.stdout.length, r.stderr.split('\n').length, r.stderr.startsWith('{"header":{"reportVersion":'), r.stderr.endsWith('}\n'));
  },
  throw() { process.on('exit', (c) => line('exit', c)); throw new Error('nobody caught'); },
  'throw-plain'() { throw 'text'; },
  'throw-nothing'() { throw undefined; },
  'throw-symbol'() { throw Symbol('thrown'); },
  'throw-bare'() { throw { name: 'Bare', message: 'has no stack', extra: 1 }; },
  reject() { Promise.reject(new Error('rejected')); },
  'throw-caught'() { process.on('uncaughtException', (e) => line('caught', e.message)); throw new Error('caught'); },
  'throw-in-worker'() { new (require('worker_threads').Worker)('throw new Error("in a worker")', { eval: true }).on('error', (e) => line('error', e.message)).on('exit', (c) => line('exit', c)); },
  signal() {
    const signal = process.report.signal;
    process.kill(process.pid, signal);
    setTimeout(() => {}, 500);
  },
  abort() { process.abort(); },
  memory() { const all = []; while (true) all.push(new Array(1000).fill(all.length + 0.5)); },
  workers() {
    const { Worker } = require('worker_threads');
    const code = 'require("worker_threads").parentPort.on("message", () => {}).postMessage(1)';
    const all = [new Worker(code, { eval: true }), new Worker(code, { eval: true, name: 'named "é"' })];
    let ready = 0;
    for (const w of all) {
      w.on('message', () => {
        if (++ready !== 2) return;
        const text = process.report.getReport();
        text.workers.sort((a, b) => a.header.threadId - b.header.threadId);
        show({ workers: text.workers });
        process.exit();
      });
    }
  },
  permission() {
    for (const args of [[], ['sub/mine.json'], [`${dir}/sub/mine.json`], ['mine.json']]) told(`write ${args}`, () => process.report.writeReport(...args));
    told('get', () => typeof process.report.getReport());
  },
};
what[process.argv[2]]();
