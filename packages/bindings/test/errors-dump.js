// internalBinding('errors') and what becomes of an error that nobody caught, for Node and for the port: what is printed,
// in what order, the exit code, and what 'exit' and the listeners saw, for each kind of error, thrown from each place and
// under each flag. Run with --expose-internals --no-warnings.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { Worker } = require('worker_threads');
const dir = '/tmp/ceenode-errors';
const line = (...a) => fs.writeSync(1, a.join(' ') + '\n');

// What is thrown.
const things = {
  error: () => new Error('plain'), type: () => new TypeError('two\nlines'), props: () => Object.assign(new Error('with'), { code: 'E_X', deep: { a: [1, { b: 2 }] } }),
  cause: () => new Error('outer', { cause: new Error('inner') }), many: () => new AggregateError([new Error('one'), 2], 'all'), named: () => Object.assign(new Error('msg'), { name: 'Custom' }),
  noStack: () => Object.assign(new Error('msg'), { stack: undefined }), nullStack: () => Object.assign(new Error('msg'), { stack: null }), numberStack: () => Object.assign(new Error('msg'), { stack: 5 }), emptyStack: () => Object.assign(new Error('msg'), { stack: '' }), textStack: () => Object.assign(new Error('msg'), { stack: 'my own stack' }),
  getStack: () => Object.defineProperty(new Error('msg'), 'stack', { get() { throw new Error('from stack'); } }), getName: () => Object.defineProperties(new Error('msg'), { stack: { value: undefined }, name: { get() { throw new Error('from name'); } } }), getMessage: () => Object.defineProperties(new Error('msg'), { stack: { value: undefined }, message: { get() { throw new Error('from message'); } } }),
  frozen: () => Object.freeze(new Error('frozen')), noProto: () => Object.setPrototypeOf(new Error('orphan'), null), proxied: () => new Proxy(new Error('proxied'), {}), proxyThrows: () => new Proxy(new Error('hidden'), { get() { throw new Error('trap'); } }),
  undefined: () => undefined, null: () => null, number: () => 42, text: () => 'some text', emptyText: () => '', symbol: () => Symbol('sym'), bigint: () => 7n, bool: () => false,
  object: () => ({ a: 1 }), nameMessage: () => ({ name: 'N', message: 'M' }), stackOnly: () => ({ stack: 'a stack of its own' }), onlyMessage: () => ({ message: 'M' }), nullProto: () => Object.create(null), fn: () => function thrown() {}, array: () => [1, 2], badText: () => ({ toString() { throw new Error('toString'); } }), badInspect: () => Object.assign(new Error('msg'), { [require('util').inspect.custom]() { throw new Error('inspect'); } }),
  far: () => require('vm').runInNewContext('new Error("far")'), farSyntax: () => { try { new (require('vm').Script)('let a = ;', { filename: 'bad.js' }); } catch (e) { return e; } }, dom: () => new DOMException('dom', 'AbortError'), system: () => { try { fs.readFileSync('/none'); } catch (e) { return e; } },
  long: () => new Error('x'.repeat(3000)), unicode: () => new Error('é \u{1F600} \ud800 \0 end'), subclass: () => new (class MyError extends Error {})('sub'), assert: () => { try { require('assert').strictEqual(1, 2); } catch (e) { return e; } },
};
// Where from.
const places = {
  top(make) { throw make(); }, tick(make) { process.nextTick(() => { throw make(); }); }, timer(make) { setTimeout(() => { throw make(); }, 1); }, immediate(make) { setImmediate(() => { throw make(); }); },
  micro(make) { queueMicrotask(() => { throw make(); }); }, file(make) { fs.stat('/', () => { throw make(); }); }, reject(make) { Promise.reject(make()); }, async(make) { (async () => { await 1; throw make(); })(); }, emitter(make) { new (require('events'))().emit('error', make()); },
  socket(make) { const s = require('net').createServer((c) => { throw make(); }).listen(0, () => require('net').connect(s.address().port)); }, twice(make) { process.on('exit', () => { throw make(); }); throw make(); },
  handled(make) { process.on('uncaughtException', (e, o) => { line('handler', o, typeof e); }); setTimeout(() => line('later'), 5); setTimeout(() => { throw make(); }, 1); throw make(); }, handlerThrows(make) { process.on('uncaughtException', () => { throw make(); }); throw new Error('first'); },
  handlerExits(make) { process.on('uncaughtException', () => { process.exit(9); }); throw make(); }, monitor(make) { process.on('uncaughtExceptionMonitor', (e, o) => { line('monitor', o); }); throw make(); }, monitorThrows(make) { process.on('uncaughtExceptionMonitor', () => { throw new Error('in monitor'); }); throw make(); },
  capture(make) { process.setUncaughtExceptionCaptureCallback((e) => { line('captured', typeof e); }); setTimeout(() => line('later'), 1); throw make(); }, captureThrows(make) { process.setUncaughtExceptionCaptureCallback(() => { throw make(); }); throw new Error('first'); },
  domain(make) { const d = require('domain').create(); d.on('error', (e) => { line('domain', typeof e); }); d.run(() => { setTimeout(() => { throw make(); }, 1); throw make(); }); }, domainThrows(make) { const d = require('domain').create(); d.on('error', () => { throw make(); }); d.run(() => { throw new Error('first'); }); }, domainNone(make) { require('domain').create().run(() => { throw make(); }); },
  exitCode(make) { process.exitCode = 12; throw make(); }, exitSets(make) { process.on('exit', (c) => { line('exit', c); process.exitCode = 13; }); throw make(); }, exitExits(make) { process.on('exit', (c) => { line('exit', c); process.exit(14); }); throw make(); },
  noFatal(make) { process._fatalException = undefined; throw make(); }, fatalThrows(make) { process._fatalException = () => { throw make(); }; throw new Error('first'); }, fatalFalse(make) { process._fatalException = () => false; throw make(); }, fatalTrue(make) { process._fatalException = () => true; setTimeout(() => line('later'), 1); throw make(); }, fatalNothing(make) { process._fatalException = () => {}; setTimeout(() => line('later'), 1); throw make(); }, fatalGetter(make) { Object.defineProperty(process, '_fatalException', { get() { throw new Error('getter'); } }); throw make(); }, fatalExits(make) { process._fatalException = () => process.exit(15); throw make(); },
  prepare(make) { Error.prepareStackTrace = (e, sites) => `prepared ${e.message} ${sites.length > 0}`; throw make(); }, prepareThrows(make) { Error.prepareStackTrace = () => { throw new Error('prepare'); }; throw make(); }, limit(make) { Error.stackTraceLimit = 0; throw make(); },
  deep(make) { (function f() { f(); })(); }, deepLater() { setTimeout(function f() { f(); }, 1); }, fatalNative(make) { require('internal/test/binding').internalBinding('errors').triggerUncaughtException(make(), false); line('not here'); }, fatalNativePromise(make) { require('internal/test/binding').internalBinding('errors').triggerUncaughtException(make(), true); },
  noConsole(make) { fs.closeSync(2); throw make(); }, rethrown(make) { let e; try { throw make(); } catch (x) { e = x; } setTimeout(() => { throw e; }, 1); }, inEval(make) { globalThis.make = make; eval('\n\nthrow make()\n//# sourceURL=named.js'); }, inVm(make) { globalThis.make = make; require('vm').runInThisContext('  throw make()', { filename: '/some/file.js', lineOffset: 20, columnOffset: 4 }); }, inRequire() { require(dir + '/syntax.js'); }, inJson() { require(dir + '/bad.json'); }, inImport() { import(dir + '/syntax.mjs'); }, noFile() { require('./none'); },
  mapped() { require(dir + '/mapped.js'); }, worker(make) { new Worker(__filename, { argv: ['child', 'top', process.argv[4]] }); }, workerHandled(make) { new Worker(__filename, { argv: ['child', 'top', process.argv[4]] }).on('error', (e) => { line('worker error', typeof e, e?.message); }).on('exit', (c) => line('worker exit', c)); }, workerOwn() { new Worker(__filename, { argv: ['child', 'handled', process.argv[4]] }).on('exit', (c) => line('worker exit', c)); },
  tabs(make) {
			/* tabs */ throw make(); }, wide(make) { const é = '日本語'; throw make(é); },
};
const plain = (text) => text.replaceAll(process.execPath, 'BIN').replace(/`(node|edge) --trace/g, '`node --trace').replace(/Node\.js v.*/g, 'Node.js vX').replaceAll(__filename, 'FILE').replaceAll(dir, 'DIR')
  // The inner frames, for which V8's versions make up names of their own.
  .replace(/^(\x1b\[90m)? *at (?!.*(FILE|DIR|named\.js|some\/file)).*\n/gm, '').replace(/^( *)at .*? \(((FILE|DIR|named|\/some).*)\)/gm, '$1at ($2)').replace(/^( *)at ((FILE|DIR|named|\/some)[^ ]*)$/gm, '$1at ($2)').replace(/\(node:\d+\)/g, '(node:P)').replace(/report\.\d{8}\.\d{6}\.\d+/g, 'report.T');

if (process.argv[2] === 'child') {
  places[process.argv[3]](things[process.argv[4]]);
} else {
  const { internalBinding } = require('internal/test/binding');
  const errors = internalBinding('errors');
  const { inspect } = require('util');
  const attempt = (fn) => { try { return fn(); } catch (e) { return `${e?.name}: ${e?.message} ${e?.code}`; } };
  for (const [key, d] of Object.entries(Object.getOwnPropertyDescriptors(errors))) line(key, d.writable, d.enumerable, d.configurable, typeof d.value, typeof d.value === 'function' ? `${d.value.name} ${d.value.length}` : inspect(d.value));
  for (const [name, make] of Object.entries(things)) {
    const value = make();
    line('text', name, JSON.stringify(attempt(() => errors.noSideEffectsToString(value))));
    if (value !== null && typeof value === 'object') line('at', name, plain(inspect(attempt(() => ({ ...errors.getErrorSourcePositions(value) })))).replace(/scriptResourceName: 'node:.*?'/, ''));
  }
  for (const value of [-0, NaN, 1e21, function named() {}, class A {}, Symbol(), [], new Date(0), /x/, new Map(), Object.create({ constructor: function Other() {} }), { toString: () => 'own' }, new (class Z { get [Symbol.toStringTag]() { throw new Error('tag'); } })()]) line('text', JSON.stringify(attempt(() => errors.noSideEffectsToString(value))));

  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir);
  fs.writeFileSync(dir + '/syntax.js', 'let a = 1;\nlet b = ;\n'); fs.writeFileSync(dir + '/syntax.mjs', 'let a = 1;\nlet b = ;\n'); fs.writeFileSync(dir + '/bad.json', '{ "a": }');
  const map = { version: 3, sources: ['original.ts'], sourcesContent: ['// one\n// two\n   function original() { throw new Error("mapped") }\noriginal();\n'], names: [], mappings: 'AAEG,qBAAqB;AACxB' };
  fs.writeFileSync(dir + '/mapped.js', `function original() { throw new Error("mapped") }\noriginal();\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString('base64')}\n`);
  const run = (name, flags, place, thing, options) => {
    const r = spawnSync(process.execPath, ['--expose-internals', ...flags, __filename, 'child', place, thing], { encoding: 'utf8', cwd: dir, ...options });
    line(`# ${name}\n${plain(r.stdout)}--\n${plain(r.stderr).slice(0, 5000)}-- ${r.status} ${r.signal}`);
    for (const f of fs.readdirSync(dir).sort()) if (f.startsWith('report')) { const j = JSON.parse(fs.readFileSync(path.join(dir, f))); line('report', j.header.event, j.header.trigger, plain(String(j.javascriptStack.message)), plain((j.javascriptStack.stack ?? []).filter((l) => l.includes(__filename)).join('|')), inspect(j.javascriptStack.errorProperties)); fs.rmSync(path.join(dir, f)); }
  };
  const only = process.argv[2];
  const all = { things() { for (const thing of Object.keys(things)) { run(`${thing} top`, [], 'top', thing); run(`${thing} timer`, [], 'timer', thing); run(`${thing} reject`, [], 'reject', thing); } },
    places() { for (const place of Object.keys(places)) for (const thing of place === 'inVm' ? ['error'] : ['error', 'text', 'object']) run(`${place} ${thing}`, [], place, thing); },
    flags() {
      for (const [name, flags] of Object.entries({ trace: ['--trace-uncaught'], brief: ['--no-extra-info-on-fatal-exception'], report: ['--report-uncaught-exception'], maps: ['--enable-source-maps'], deprecated: ['--trace-warnings', '--pending-deprecation'], warn: ['--unhandled-rejections=warn'], strict: ['--unhandled-rejections=strict'], none: ['--unhandled-rejections=none'], codes: ['--unhandled-rejections=warn-with-error-codes'], limit: ['--stack-trace-limit=1'], both: ['--trace-uncaught', '--report-uncaught-exception', '--no-extra-info-on-fatal-exception'] })) {
        for (const [place, thing] of [['top', 'error'], ['top', 'text'], ['top', 'symbol'], ['top', 'frozen'], ['timer', 'props'], ['reject', 'error'], ['reject', 'symbol'], ['rethrown', 'object'], ['mapped', 'error'], ['handlerThrows', 'error'], ['worker', 'error'], ['fatalThrows', 'error'], ['monitor', 'error']]) run(`${name} ${place} ${thing}`, flags, place, thing);
      }
      // What does not abort: an error that is handled, or a worker's.
      for (const place of ['capture', 'domain', 'workerHandled', 'workerOwn']) run(`abort ${place}`, ['--abort-on-uncaught-exception'], place, 'error');
      for (const place of ['top', 'reject', 'handled', 'emitter']) run(`colors ${place}`, [], place, 'props', { env: { ...process.env, FORCE_COLOR: '1' } });
      run('argv0', [], 'top', 'text', { argv0: '/some/where/called.exe' }); run('no name', [], 'top', 'text', { argv0: '' });
    } };
  for (const [name, fn] of Object.entries(all)) if (only === undefined || only === name) fn();
}
