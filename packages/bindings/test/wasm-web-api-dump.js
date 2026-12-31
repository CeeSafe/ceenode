'use strict';
// What internalBinding('wasm_web_api') and WebAssembly.compileStreaming() and instantiateStreaming() do, for a comparison
// with Node.js: run by both with --expose-internals, and the outputs diffed.
const vm = require('vm');
const http = require('http');
const { once } = require('events');
const { spawnSync } = require('child_process');
const { Worker } = require('worker_threads');
const { internalBinding } = require('internal/test/binding');
const { wasmStreamingCallback } = require('internal/wasm_web_api');
const { inspect } = require('util');

const binding = internalBinding('wasm_web_api');
const head = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0];
const empty = Uint8Array.from(head);
const crash = Uint8Array.from([...head, 1, 4, 1, 0x60, 0, 0, 3, 2, 1, 0, 7, 9, 1, 5, 0x63, 0x72, 0x61, 0x73, 0x68, 0, 0, 0xa, 5, 1, 3, 0, 0, 0xb]);
const imports = Uint8Array.from([...head, 1, 4, 1, 0x60, 0, 0, 2, 7, 1, 1, 0x6d, 1, 0x66, 0, 0, 8, 1, 0]);
const typed = { 'Content-Type': 'application/wasm' };
const response = (body, init) => new Response(body, { headers: typed, ...init });
const pieces = (bytes, size, end = (c) => c.close()) => new ReadableStream({ async start(c) { for (let i = 0; i < bytes.length; i += size) { c.enqueue(bytes.slice(i, i + size)); await null; } end(c); } });
const settled = async (promise) => { try { const v = await promise; return ['is', Object.prototype.toString.call(v), inspect(v)]; } catch (e) { return ['throws', e?.constructor?.name, e?.name, e?.code, e?.message ?? inspect(e), e?.cause?.message]; } };
const show = (name, ...rest) => console.log(name, inspect(rest, { depth: 6, breakLength: 200 }));
const says = (name, fn) => { try { show(name, fn()); } catch (e) { show(name, 'throws', e?.constructor?.name, e?.code, e?.message ?? e); } };
// V8's functions have arguments and caller where its API makes them, which N-API's classes have not.
const describe = (object) => Reflect.ownKeys(object).map((k) => { const d = Object.getOwnPropertyDescriptor(object, k); return `${String(k)}:${'value' in d ? typeof d.value : 'accessor'}${d.writable ? 'w' : ''}${d.enumerable ? 'e' : ''}${d.configurable ? 'c' : ''}${typeof d.value === 'function' ? '/' + d.value.name + '/' + d.value.length : ''}`; }).filter((line) => !/^(arguments|caller):/.test(line)).sort();

// Gives the stream's object to `use` in place of lib/'s function, for one source.
const withStream = async (use, start = () => WebAssembly.compileStreaming('a source')) => {
  let told;
  binding.setImplementation(function(stream, source) { told = [source, arguments.length, this === undefined || this === globalThis]; return use(stream, source); });
  const promise = start();
  const got = await settled(promise);
  binding.setImplementation(wasmStreamingCallback);
  return [...told, got];
};

(async () => {
  show('binding', describe(binding), says('returns', () => binding.setImplementation(wasmStreamingCallback)));
  for (const name of ['compileStreaming', 'instantiateStreaming']) show(name, WebAssembly[name].length, WebAssembly[name].name, Object.getOwnPropertyDescriptor(WebAssembly, name).enumerable);

  // The object, and each of its functions.
  let kept;
  show('object', await withStream((s) => {
    kept = s;
    show('own', describe(s), Object.prototype.toString.call(s), s.constructor.name, s.constructor.length);
    show('prototype', describe(Object.getPrototypeOf(s)), Object.keys(Object.getPrototypeOf(s)), Object.getPrototypeOf(Object.getPrototypeOf(s)) === Object.prototype);
    for (const key of ['setURL', 'push', 'finish', 'abort']) says(key + ' strange', () => Reflect.apply(s[key], {}, ['x']));
    for (const chunk of [undefined, null, 1, 'text', {}, [1], Symbol('s'), 1n]) says('push', () => s.push(chunk));
    says('setURL', () => s.setURL('here'));
    says('push nothing', () => [s.push(new Uint8Array(0)), s.push(new ArrayBuffer(0)), s.push(new DataView(new ArrayBuffer(0)))]);
    says('push all', () => [s.push(empty.slice(0, 2)), s.push(empty.slice(2, 4).buffer), s.push(new DataView(empty.buffer, 4, 2)), s.push(new Uint16Array(empty.slice(6).buffer))]);
    says('finish', () => s.finish());
  }));
  await withStream((s) => { show('one class', s.constructor === kept.constructor, s !== kept); s.abort(0); });
  for (const reason of [undefined, null, 5, 'text', new RangeError('mine'), { a: 1 }]) show('abort', await withStream((s) => { s.push(empty); s.abort(reason); }));
  show('abort at once', await withStream((s) => s.abort(new Error('none'))));
  show('finish at once', await withStream((s) => s.finish()));
  show('later', await withStream((s) => { setTimeout(() => { s.push(crash); setImmediate(() => s.finish()); }, 5); }));
  for (const size of [1, 3, 7]) show('views ' + size, await withStream((s) => { const whole = new Uint8Array(100); whole.set(crash, 10); for (let i = 0; i < crash.length; i += size) s.push(whole.subarray(10 + i, 10 + Math.min(i + size, crash.length))); whole.fill(0); s.finish(); }));
  show('shared', await withStream((s) => { const own = new Uint8Array(new SharedArrayBuffer(8)); own.set(empty); s.push(own); s.finish(); }));
  show('resizable', await withStream((s) => { const buffer = new ArrayBuffer(8, { maxByteLength: 64 }); const own = new Uint8Array(buffer); own.set(empty); s.push(own); buffer.resize(4); s.push(own.subarray(4)); s.finish(); }));
  show('detached', await withStream((s) => { const own = empty.slice(); structuredClone(own.buffer, { transfer: [own.buffer] }); s.push(own); s.push(empty); s.finish(); }));

  // lib/'s function, given what a program gives.
  for (const [name, body] of Object.entries({ empty, crash, imports, short: crash.slice(0, -3), head: head.slice(0, 4), none: null, bad: Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]), version: Uint8Array.from([0, 0x61, 0x73, 0x6d, 9, 0, 0, 0]), more: Uint8Array.from([...crash, 0x66, 0x6f, 0x6f]) })) {
    const bytes = body && Uint8Array.from(body);
    for (const how of ['compileStreaming', 'instantiateStreaming']) {
      show(`${how} ${name}`, await settled(WebAssembly[how](response(bytes))), await settled(WebAssembly[how](Promise.resolve(response(bytes)))));
      if (bytes) for (const size of [1, 5]) show(`${how} ${name} by ${size}`, await settled(WebAssembly[how](response(pieces(bytes, size)))));
    }
  }
  show('failing body', await settled(WebAssembly.compileStreaming(response(pieces(crash, 4, (c) => c.error(new RangeError('broken')))))));
  show('text chunks', await settled(WebAssembly.compileStreaming(response(new ReadableStream({ start(c) { c.enqueue('text'); c.close(); } })))));
  for (const source of [undefined, null, 5, 'x', {}, Symbol('s'), Promise.reject(new RangeError('mine')), { then(a, b) { b('thenable'); } }, new Request('http://x/')]) show('source', await settled(WebAssembly.compileStreaming(source)), await settled(WebAssembly.instantiateStreaming(5)));
  says('no source', () => WebAssembly.compileStreaming().catch(() => {}) instanceof Promise);
  for (const init of [{ headers: {} }, { headers: { 'Content-Type': 'application/wasm;' } }, { headers: { 'Content-Type': 'text/html' } }, { status: 404 }, { status: 299 }]) show('response', init, await settled(WebAssembly.compileStreaming(response(empty, init))));
  { const used = response(empty); await used.arrayBuffer(); show('used', await settled(WebAssembly.compileStreaming(used))); }

  // Instances, and their imports.
  let called = 0;
  { const { module, instance } = await WebAssembly.instantiateStreaming(response(imports), { m: { f() { called++; } } }); show('imports', called, WebAssembly.Module.imports(module), Object.keys(instance.exports)); }
  for (const given of [undefined, {}, { m: {} }, { m: { f: 1 } }, 5, { m: { f() { throw new RangeError('start'); } } }, { get m() { throw new EvalError('getter'); } }]) show('imports', (await settled(WebAssembly.instantiateStreaming(response(imports), given))).slice(0, 4));
  { const [a, b] = await Promise.all([1, 2].map(() => WebAssembly.compileStreaming(response(crash)))); show('two', a !== b, WebAssembly.Module.exports(a), structuredClone(b) instanceof WebAssembly.Module); }

  // Where an error's line is said to be from.
  const from = async (stack) => stack.split('\n').slice(0, 2).join('|').replace(/127\.0\.0\.1:\d+/, 'HOST').replace(/wasm:\/\/wasm\/[0-9a-f]+/, 'wasm://wasm/HASH');
  const trap = async (module) => { try { new WebAssembly.Instance(await module).exports.crash(); } catch (e) { return from(e.stack); } };
  // Each has bytes of its own, a section more: V8 may take a module that it has under another name.
  let made = 0; const another = () => Uint8Array.from([...crash, 0, 3, 1, 0x6e, ++made]);
  show('unnamed', await trap(WebAssembly.compileStreaming(response(crash))));
  for (const url of ['here.wasm', '', 'http://x/é ж.wasm', '\ud800', 'a\0b']) { let module; await withStream((s) => { s.setURL('first'); s.setURL(url); s.push(another()); s.finish(); }, () => module = WebAssembly.compileStreaming(1)); show('url', url, await trap(module)); }
  const server = http.createServer((req, res) => { for (const [k, v] of Object.entries(typed)) res.setHeader(k, v); if (req.url === '/cut') { res.setHeader('Content-Length', 100); res.write(crash, () => res.destroy()); } else { const bytes = another(); res.write(bytes.slice(0, 9)); setTimeout(() => res.end(bytes.slice(9)), 5); } }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = (path) => `http://127.0.0.1:${server.address().port}${path}`;
  show('fetched', await trap(WebAssembly.compileStreaming(fetch(url('/a.wasm?q#h')))));
  show('cut', await settled(WebAssembly.compileStreaming(fetch(url('/cut')))));
  server.close(); server.closeAllConnections();

  // Other contexts: whose the promise, the module and the errors are, and what they may.
  const context = vm.createContext({ response, crash, bad: head.slice(0, 5), out: show, Uint8Array });
  show('context', await vm.runInContext('(async () => { const p = WebAssembly.compileStreaming(response(crash)); const m = await p; return [p instanceof Promise, m instanceof WebAssembly.Module, p.constructor === Promise]; })()', context));
  show('context errors', await vm.runInContext('(async () => { const out = []; for (const s of [5, response(new Uint8Array(bad))]) { try { await WebAssembly.compileStreaming(s); } catch (e) { out.push(e.name, e instanceof TypeError, e instanceof WebAssembly.CompileError); } } return out; })()', context));
  show('no code', await settled(vm.runInNewContext('WebAssembly.compileStreaming(response(crash))', { response, crash }, { contextCodeGeneration: { wasm: false } })));

  // lib/'s function gives nothing back, and what it throws.
  const unhandled = []; process.on('unhandledRejection', (e) => unhandled.push(e?.message ?? e));
  binding.setImplementation(() => { throw new Error('from the reader'); });
  let state = 'pending'; WebAssembly.compileStreaming(1).then(() => state = 'done', (e) => state = 'rejected ' + e.message);
  await new Promise((r) => setTimeout(r, 20));
  binding.setImplementation(wasmStreamingCallback);
  show('reader throws', state, unhandled);

  const worker = new Worker(`const { parentPort } = require('worker_threads'); WebAssembly.instantiateStreaming(new Response(new Uint8Array(${JSON.stringify([...crash])}), { headers: { 'Content-Type': 'application/wasm' } })).then(({ instance }) => parentPort.postMessage(Object.keys(instance.exports)));`, { eval: true });
  { const [[message], [code]] = await Promise.all([once(worker, 'message'), once(worker, 'exit')]); show('worker', message, code); }
  // Programs with nothing to do but to wait for V8's threads.
  const wait = "const m = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]); process.on('beforeExit', () => console.log('beforeExit')); process.on('exit', (c) => console.log('exit', c)); const wait = async () => { for (let i = 0; i < 12; i++) { await WebAssembly.compile(m); await WebAssembly.instantiate(m); } console.log('compiled'); };";
  for (const args of [['-e', wait + 'wait()'], ['--input-type=module', '-e', wait + 'await wait()'], ['-e', wait + "let n = 0; process.on('beforeExit', () => { if (n++ < 3) wait(); })"], ['-e', `new (require('worker_threads').Worker)(${JSON.stringify(wait.replace(/process\.on\('beforeExit'.*?\)\); /, '') + 'wait()')}, { eval: true })`], ['-e', wait + 'wait(); process.exit(3)'], ['-e', wait + 'wait(); setTimeout(() => console.log("timer"), 300)']]) {
    const child = spawnSync(process.execPath, args, { encoding: 'utf8' });
    show('waits', args[0], child.status, child.signal, child.stdout.split('\n'), child.stderr);
  }
  for (const [flags, code] of [[[], 'await WebAssembly.compileStreaming(new Response(new ReadableStream({}), { headers: { "Content-Type": "application/wasm" } }))'], [[], 'WebAssembly.compileStreaming(5)'], [['--jitless'], 'console.log(typeof WebAssembly)'], [['--no-experimental-fetch'], 'console.log(typeof WebAssembly.compileStreaming)'], [['--disallow-code-generation-from-strings'], 'console.log(await WebAssembly.compileStreaming(new Response(new Uint8Array([0,97,115,109,1,0,0,0]), { headers: { "Content-Type": "application/wasm" } })))']]) {
    const child = spawnSync(process.execPath, [...flags, '--no-warnings', '--input-type=module', '-e', code], { encoding: 'utf8' });
    show('child', flags, child.status, child.signal, child.stdout, child.stderr.split('\n').filter((l) => /Error/.test(l)));
  }
})().then(() => console.log('end'));
