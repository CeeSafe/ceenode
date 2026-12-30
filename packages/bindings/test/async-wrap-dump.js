// What internalBinding('async_wrap') and internalBinding('async_context_frame') are and do, for a comparison with Node's:
// run by both with --expose-internals, the output is the same.
'use strict';
if (!globalThis.gc) { require('v8').setFlagsFromString('--expose-gc'); globalThis.gc = require('vm').runInNewContext('gc'); }
const { internalBinding } = require('internal/test/binding');
const binding = internalBinding('async_wrap');
const frames = internalBinding('async_context_frame');
const async_hooks = require('async_hooks');
const internal = require('internal/async_hooks');
const { spawnSync } = require('child_process');
const net = require('net');
const fs = require('fs');
const v8 = require('v8');
const { Worker, isMainThread } = require('worker_threads');

const say = (...parts) => console.log(parts.map((part) => typeof part === 'string' ? part : JSON.stringify(part) ?? String(part)).join(' '));
const shown = (error) => `${error?.name} ${error?.code} ${error?.message}`;
const tried = (name, run) => { try { say(name, run()); } catch (error) { say(name, 'throws', shown(error)); } };
const later = (ms = 0) => new Promise((done) => setTimeout(done, ms));
const { kStackLength, kUsesExecutionAsyncResource } = binding.constants;
const { kExecutionAsyncId, kTriggerAsyncId, kDefaultTriggerAsyncId } = binding.constants;

function shape() {
  for (const [name, object] of [['async_wrap', binding], ['frames', frames], ['constants', binding.constants], ['Providers', binding.Providers]]) {
    say(name, Object.prototype.toString.call(object));
    for (const key of Reflect.ownKeys(object)) {
      const { value, writable, enumerable, configurable, get } = Object.getOwnPropertyDescriptor(object, key);
      const of = typeof value === 'function' ? `function ${value.name} ${value.length}` : typeof value === 'object' ? `${value.constructor?.name} ${value.length}` : value;
      say(' ', String(key), of, writable, enumerable, configurable, get === undefined);
    }
  }
}

function stack() {
  const { async_hook_fields: fields, async_id_fields: ids, execution_async_resources: resources } = binding;
  const now = () => [fields[kStackLength], ids[kExecutionAsyncId], ids[kTriggerAsyncId], ids[kDefaultTriggerAsyncId], resources.length, binding.async_ids_stack.length];
  say('at first', now());
  const first = binding.async_ids_stack;
  for (const depth of [1, 14, 15, 16, 17, 47, 48, 49, 200]) {
    const run = (left) => left === 0 ? say('  within', now(), async_hooks.executionAsyncResource().depth) :
      new async_hooks.AsyncResource('Deep').runInAsyncScope(() => { async_hooks.executionAsyncResource().depth = left; run(left - 1); });
    run(depth);
    say('depth', depth, now(), first === binding.async_ids_stack);
  }
  // The native calls of lib/'s own.
  const id = ids[kExecutionAsyncId];
  binding.pushAsyncContext(1000, 7);
  say('pushed', now(), binding.executionAsyncResource(fields[kStackLength] - 1));
  say('popped', binding.popAsyncContext(1000), now());
  binding.pushAsyncContext(1001, 7);
  binding.pushAsyncContext(1002, 8);
  say('popped', binding.popAsyncContext(1002), binding.popAsyncContext(1001), ids[kExecutionAsyncId] === id);
  for (const index of [0, 1, 5, 100, -1, 4294967295]) say('resource', index, binding.executionAsyncResource(index));
  say('fields', fields.byteLength, fields.buffer.byteLength, ids.byteLength, ids.buffer.byteLength, fields.buffer === ids.buffer);
}

function resources() {
  return new Promise((done) => {
    const seen = (name) => { const it = async_hooks.executionAsyncResource(); say(name, it?.constructor?.name, it === async_hooks.executionAsyncResource(), binding.async_hook_fields[kUsesExecutionAsyncResource] > 0); };
    seen('here');
    fs.stat(__filename, () => {
      seen('fs');
      const server = net.createServer((socket) => { seen('server'); socket.end(); });
      server.listen(0, () => {
        seen('listening');
        net.connect(server.address().port, function() { seen('connected'); this.resume(); this.on('close', () => { seen('closed'); server.close(done); }); });
      });
    });
  });
}

async function hooks() {
  const events = [];
  const names = new Map();
  const nameOf = (id) => names.get(id) ?? 'old';
  const heard = (what, id, more = '') => { if (names.has(id)) events.push([names.get(id), `${what} ${names.get(id)}${more}`]); };
  const hook = async_hooks.createHook({
    init(id, type, trigger, resource) { const by = nameOf(trigger); names.set(id, `${type}${names.size}`); heard('init', id, ` by ${by} ${typeof resource} ${this === hook || typeof this}`); },
    before(id) { heard('before', id, ` ${async_hooks.executionAsyncId() === id}`); },
    after(id) { heard('after', id, ` ${async_hooks.executionAsyncId() === id}`); },
    destroy(id) { heard('destroy', id); },
    promiseResolve(id) { heard('resolve', id); },
  });
  // What each object went through, one after the other: which of two is first may be the thread pool's to say, and what
  // began before is not listed.
  const settled = async (name, start) => {
    hook.enable();
    await new Promise(start);
    await later(20);
    hook.disable();
    say(name);
    for (const of of new Set(names.values())) for (const [whose, event] of events) if (whose === of) say('  ', event);
    await later(5);
    names.clear();
    events.length = 0;
  };
  await settled('stat', (done) => fs.stat(__filename, () => done()));
  await settled('access', (done) => fs.access('/nowhere/at/all', () => queueMicrotask(done)));
  await settled('randomBytes', (done) => require('crypto').randomBytes(8, () => done()));
  await settled('deflate', (done) => require('zlib').deflateRaw('some text', () => done()));
  await settled('AsyncResource', (done) => {
    const one = new async_hooks.AsyncResource('Mine', { requireManualDestroy: true });
    one.runInAsyncScope(() => process.nextTick(done));
    one.emitDestroy();
  });
  await settled('queued', (done) => {
    names.set(3e9, 'whole').set(4.5e9 + 0.5, 'part');
    binding.queueDestroyAsyncId(3e9);
    binding.queueDestroyAsyncId(4.5e9 + 0.5);
    done();
  });
  const counts = { destroy: 0, turns: 0 };
  const many = async_hooks.createHook({ destroy(id) { if (id >= 1e6) counts.destroy++; } }).enable();
  for (let i = 0; i < 16384; i++) binding.queueDestroyAsyncId(1e6 + i);
  await null;
  say('few', counts.destroy);
  binding.queueDestroyAsyncId(2e6);
  await null;
  say('many', counts.destroy);
  await later();
  say('after', counts.destroy);
  many.disable();
  binding.queueDestroyAsyncId(3e6);
  await later();
  say('none', counts.destroy);
}

async function registered() {
  const gone = [];
  const hook = async_hooks.createHook({ destroy(id) { if (id >= 9e6) gone.push(id); } }).enable();
  const bags = [undefined, {}, { destroyed: false }, { destroyed: true }, { destroyed: 0 }, { destroyed: undefined }];
  (() => { bags.forEach((bag, i) => { if (bag === undefined) binding.registerDestroyHook({}, 9e6 + i); else binding.registerDestroyHook({}, 9e6 + i, bag); }); })();
  binding.registerDestroyHook(() => {}, 9e6 + 50);
  for (let i = 0; i < 5; i++) { globalThis.gc(); await later(10); }
  say('collected', gone.sort((a, b) => a - b));
  hook.disable();
}

async function promises() {
  tried('hooks at first', () => binding.getPromiseHooks().map(String));
  const seen = [];
  const stop = v8.promiseHooks.createHook({ init(promise, parent) { seen.push(`init ${parent instanceof Promise}`); }, settled() { seen.push('settled'); }, before() { seen.push('before'); }, after() { seen.push('after'); } });
  say('hooks', binding.getPromiseHooks().map((hook) => typeof hook));
  await Promise.resolve(1).then(() => 2);
  stop();
  say('hooks', binding.getPromiseHooks().map((hook) => typeof hook), seen);
  for (const name of ['onInit', 'onSettled', 'onBefore', 'onAfter'])
    for (const given of [async () => {}, async function() {}, null, undefined, {}, 'x']) tried(`${name}(${String(given)})`, () => typeof v8.promiseHooks[name](given));
}

async function stores() {
  const store = new async_hooks.AsyncLocalStorage();
  const wait = (name, start) => store.run(name, () => new Promise((done) => start(() => { say('store', name, store.getStore()); done(); })));
  await wait('stat', (done) => fs.stat(__filename, done));
  await wait('timer', (done) => setTimeout(done));
  await wait('immediate', setImmediate);
  await wait('tick', process.nextTick);
  await wait('microtask', queueMicrotask);
  await wait('random', (done) => require('crypto').randomBytes(4, done));
  await wait('dns', (done) => require('dns').lookup('localhost', done));
  await wait('spawn', (done) => require('child_process').execFile('/bin/true', done));
  const bound = store.run('bound', () => async_hooks.AsyncLocalStorage.bind(() => store.getStore()));
  say('bound', bound(), store.run('other', bound), store.getStore());
  const frame = frames.getContinuationPreservedEmbedderData();
  store.run('here', () => say('frame', typeof frames.getContinuationPreservedEmbedderData(), frames.getContinuationPreservedEmbedderData() === frame));
  say('back', frames.getContinuationPreservedEmbedderData() === frame);
}

const children = {
  promises: [`const { promiseHooks } = require('v8'); process.on('uncaughtException', (e) => console.log('caught', e.message)); for (const name of ['onInit', 'onSettled', 'onBefore', 'onAfter']) { const stop = promiseHooks[name](() => { console.log('in', name); stop(); throw new Error(name); }); } const p = Promise.resolve(); console.log('made'); p.then(() => console.log('ran')); console.log('end')`],
  // The stack is full in a hook, by who made the promise, who may catch that, and by the hook itself.
  full: [`require('async_hooks').createHook({ init() {}, promiseResolve() {} }).enable(); process.on('uncaughtException', (e) => console.log('not caught', e.message)); const p = Promise.resolve(); for (const make of [() => new Promise(() => {}), () => p.then(() => {}), () => Promise.resolve(1)]) { const fill = () => { make(); fill(); }; try { fill(); } catch (e) { console.log('caught', e.message); } }`],
  fills: [`process.on('uncaughtException', (e) => console.log('not caught', e.message)); const stop = require('v8').promiseHooks.onInit(() => { const fill = () => { fill(); }; fill(); }); Promise.resolve(); stop(); console.log('went on')`],
  after: [`const a = require('internal/async_hooks'); a.emitAfter(a.newAsyncId())`],
  before: [`const a = require('internal/async_hooks'); const id = a.newAsyncId(); a.emitBefore(id, 1, {}); a.emitAfter(id + 5)`],
  pop: [`const { internalBinding } = require('internal/test/binding'); const b = internalBinding('async_wrap'); b.pushAsyncContext(50, 1); console.log('here'); b.popAsyncContext(51)`],
  unchecked: [`const { internalBinding } = require('internal/test/binding'); const b = internalBinding('async_wrap'); b.async_hook_fields[b.constants.kCheck] = 0; b.pushAsyncContext(50, 1); console.log(b.popAsyncContext(51))`],
  uncaught: [`const h = require('async_hooks'); process.on('uncaughtException', (e) => { console.log(e.message, h.executionAsyncId()); }); require('fs').stat('/', () => { throw new Error('one'); }); setTimeout(() => console.log('timer', h.executionAsyncId() > 0), 20)`],
  thrown: [`require('async_hooks').createHook({ init() { throw new Error('from init'); } }).enable(); require('fs').stat('/', () => {})`],
  destroyed: [`require('async_hooks').createHook({ destroy() { throw new Error('from destroy'); } }).enable(); require('fs').stat('/', () => {})`],
  exit: [`require('async_hooks').createHook({ before() { process.exit(5); } }).enable(); require('fs').stat('/', () => console.log('never'))`],
  last: [`let n = 0; require('async_hooks').createHook({ destroy() { n++; } }).enable(); require('fs').stat('/', () => {}); process.on('exit', () => console.log('told', n > 0))`],
  noframes: [`const { internalBinding } = require('internal/test/binding'); const f = internalBinding('async_context_frame'); const s = new (require('async_hooks').AsyncLocalStorage)(); s.run(1, () => require('fs').stat('/', () => console.log(s.getStore(), f.getContinuationPreservedEmbedderData())))`, '--no-async-context-frame'],
};

function processes() {
  for (const [name, [code, ...flags]] of Object.entries(children)) {
    const { status, signal, stdout, stderr } = spawnSync(process.execPath, ['--expose-internals', '--no-warnings', ...flags, '-e', code], { encoding: 'utf8', timeout: 60000 });
    say('child', name, status, signal, stdout.trim(), stderr.split('\n').filter((line) => /corrupted|^Error|stack trace/.test(line)));
  }
}

async function main() {
  shape();
  stack();
  await resources();
  await registered();
  await stores();
  await promises();
  await hooks();
  if (!isMainThread) return;
  processes();
  await new Promise((done) => new Worker(__filename).on('exit', (code) => { say('worker', code); done(); }));
}
main().catch((error) => { console.log('failed', error); process.exitCode = 1; });
