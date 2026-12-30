'use strict';
// What internalBinding('task_queue') does, for comparison with Node's: run with --expose-internals.
const { internalBinding } = require('internal/test/binding');
const { spawnSync } = require('child_process');
const async_hooks = require('async_hooks');

const say = (...what) => console.log(...what);
const run = (name, source, ...flags) => {
  const r = spawnSync(process.execPath, ['--expose-internals', ...flags, '-e', source], { encoding: 'utf8' });
  const text = r.stderr.split('\n').filter((l) => !/^Node\.js v|^\(Use `|node:internal\/process\/execution/.test(l)).join('\n').replaceAll(`(node:${r.pid})`, '(node)').replaceAll(process.execPath, 'node')
    // Where the error of a rejection is said to be thrown is the engine's.
    .replace(flags.length ? /^\S+:\d+\n.*\n *\^+\n\n/ : /^$/, '');
  say(`${name}: exit ${r.status} ${r.signal}\n${r.stdout}${text}`);
};
const queue = internalBinding('task_queue');
const turn = () => new Promise((done) => setImmediate(done));

function shape() {
  for (const key of Reflect.ownKeys(queue)) {
    const { value, writable, enumerable, configurable } = Object.getOwnPropertyDescriptor(queue, key);
    say(key, typeof value === 'function' ? [value.name, value.length] : value.constructor.name, writable, enumerable, configurable);
  }
  say(Object.getOwnPropertyDescriptors(queue.promiseRejectEvents), queue.tickInfo.length);
  say(queue === internalBinding('task_queue'));
}

async function flags() {
  const { tickInfo } = queue;
  await turn();
  const log = [[...tickInfo]];
  process.nextTick(() => log.push(['tick', ...tickInfo]));
  log.push([...tickInfo]);
  queueMicrotask(() => log.push(['micro', ...tickInfo]));
  await turn();
  log.push([...tickInfo]);
  const p = Promise.reject(new Error('caught late'));
  log.push(['rejected', ...tickInfo]);
  p.catch(() => {});
  log.push(['caught', ...tickInfo]);
  await turn();
  log.push([...tickInfo]);
  say(log);
}

async function microtasks() {
  const log = [];
  queue.enqueueMicrotask(function() { log.push(['first', this === undefined || this === globalThis, arguments.length]); queue.enqueueMicrotask(() => log.push('third')); });
  queue.enqueueMicrotask(() => { log.push('second'); queue.runMicrotasks(); log.push('nested does nothing'); });
  say(queue.runMicrotasks(), log.splice(0));
  process.nextTick(() => log.push('tick'));
  queue.enqueueMicrotask(() => log.push('micro'));
  queue.runMicrotasks();
  log.push('sync');
  await turn();
  say(log.splice(0));
  const uncaught = (e) => log.push(`uncaught ${e.message}`);
  process.on('uncaughtException', uncaught);
  queue.enqueueMicrotask(() => { throw new Error('a'); });
  queue.enqueueMicrotask(() => log.push('goes on'));
  log.push(queue.runMicrotasks());
  await turn();
  process.off('uncaughtException', uncaught);
  say(log);
}

async function ticks() {
  const log = [];
  const uncaught = (e) => log.push(`uncaught ${e.message}`);
  process.on('uncaughtException', uncaught);
  process.nextTick(() => { log.push(1); throw new Error('one'); });
  process.nextTick(() => { log.push(2); Promise.resolve().then(() => log.push('then of 2')); });
  process.nextTick(() => { log.push(3); process.nextTick(() => log.push('tick of 3')); throw new Error('three'); });
  process.nextTick((...args) => log.push(args), 1, 2, 3, 4, 5);
  await turn();
  await turn();
  process.off('uncaughtException', uncaught);
  say(log);
}

async function rejections() {
  const log = [];
  const on = {
    unhandledRejection: (reason, promise) => log.push(['unhandled', reason, async_hooks.executionAsyncId() !== 0]),
    rejectionHandled: () => log.push(['handled']),
  };
  for (const name in on) process.on(name, on[name]);
  const late = Promise.reject('late');
  Promise.reject('never');
  Promise.reject('at once').catch(() => {});
  (async () => { throw 'async'; })();
  await turn();
  late.catch(() => {});
  await turn();
  setImmediate(() => Promise.reject('of an immediate'));
  await turn();
  setTimeout(() => Promise.reject('of a timer'), 1);
  await new Promise((done) => setTimeout(done, 20));
  for (const name in on) process.off(name, on[name]);
  say(log);
}

async function contexts() {
  // With hooks a promise has ids, and its rejection is told of in its own context.
  const log = [];
  const promises = new Map();
  const hook = async_hooks.createHook({ init(id, type, trigger, resource) { if (type === 'PROMISE') promises.set(resource, id); } }).enable();
  const own = internalBinding('async_wrap').async_hook_fields;
  let seen;
  const unhandled = (reason, promise) => { seen = [reason, promises.get(promise) === async_hooks.executionAsyncId()]; };
  process.on('unhandledRejection', unhandled);
  const depth = own[internalBinding('async_wrap').constants.kStackLength];
  const made = new Promise((_, reject) => reject('mine'));
  log.push(own[internalBinding('async_wrap').constants.kStackLength] === depth, promises.has(made));
  await turn();
  log.push(seen);
  process.off('unhandledRejection', unhandled);
  hook.disable();
  say(log);
}

function ends() {
  const binding = "const { internalBinding } = require('internal/test/binding'); const q = internalBinding('task_queue');";
  const thrown = "function here() { throw new Error('one'); }";
  run('tick', `process.nextTick(${thrown}); process.nextTick(() => console.log('no'))`);
  run('microtask', `queueMicrotask(${thrown})`);
  run('bare microtask', `${binding} q.enqueueMicrotask(${thrown}); q.enqueueMicrotask(() => console.log('no'))`);
  for (const mode of ['strict', 'warn', 'none', 'throw', 'warn-with-error-codes']) {
    run(mode, `Promise.reject(new Error('one')); setImmediate(() => console.log('goes on'))`, `--unhandled-rejections=${mode}`);
    run(`${mode}, no error`, `Promise.reject(1); setImmediate(() => console.log('goes on'))`, `--unhandled-rejections=${mode}`);
  }
  run('callback throws', `${binding} q.setPromiseRejectCallback(function mine(event) { throw new Error('event ' + event); });
    Promise.reject(1).catch(() => {}); console.log('goes on')`);
  run('callback throws no error', `${binding} q.setPromiseRejectCallback(() => { throw 5; }); Promise.reject(1); console.log('goes on')`);
  run('callback throws an odd one', `${binding} q.setPromiseRejectCallback(() => { throw { toString() { throw 1; } }; }); Promise.reject(1); console.log('goes on')`);
  run('callback of the program', `${binding} q.setPromiseRejectCallback(function(event, promise, value) { console.log(this === undefined || this === globalThis, event, promise, value); });
    const p = Promise.reject(1); p.catch(() => {}); new Promise((_, no) => no(undefined))`);
  run('tick callback of the program', `${binding} q.setTickCallback(function(...args) { console.log(this === process, args.length); q.tickInfo[0] = 0; });
    process.nextTick(() => console.log('no')); setImmediate(() => { q.tickInfo[0] = 1; }); setTimeout(() => {}, 20)`);
  run('exit in a rejection', `process.on('unhandledRejection', () => process.exit(3)); Promise.reject(1); setImmediate(() => console.log('no'))`);
  run('exit in the callback', `${binding} q.setPromiseRejectCallback(() => process.exit(4)); Promise.reject(1); console.log('no')`);
}

(async () => {
  for (const part of [shape, flags, microtasks, ticks, rejections, contexts, ends]) {
    say(`-- ${part.name}`);
    await part();
  }
})();
