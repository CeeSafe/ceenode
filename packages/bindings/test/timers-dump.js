'use strict';
// What internalBinding('timers') does, for comparison with Node's: run with --expose-internals.
const { internalBinding } = require('internal/test/binding');
const { spawnSync } = require('child_process');
const async_hooks = require('async_hooks');
const fs = require('fs');
const { Worker } = require('worker_threads');

const say = (...what) => console.log(...what);
const run = (name, source, ...flags) => {
  const r = spawnSync(process.execPath, [...flags, '-e', source], { encoding: 'utf8' });
  const text = r.stderr.split('\n').filter((l) => !/^Node\.js v|^\(Use `/.test(l)).join('\n').replaceAll(`(node:${r.pid})`, '(node)');
  say(`${name}: exit ${r.status} ${r.signal}\n${r.stdout}${text}`);
};

async function shape() {
  const b = internalBinding('timers');
  for (const key of Reflect.ownKeys(b)) {
    const d = Object.getOwnPropertyDescriptor(b, key);
    say(key, typeof d.value === 'function' ? [d.value.name, d.value.length] : d.value.constructor.name + d.value.length,
        d.writable, d.enumerable, d.configurable);
  }
  const now = b.getLibuvNow();
  say(typeof now, Number.isInteger(now), now > 0, b.getLibuvNow() >= now);
  say(b === internalBinding('timers'), b.immediateInfo === internalBinding('timers').immediateInfo);
}

async function counts() {
  const { immediateInfo: i, timeoutInfo: t } = internalBinding('timers');
  const see = (at) => say(at, [...i], [...t], process.getActiveResourcesInfo().filter((n) => n === 'Immediate' || n === 'Timeout'));
  see('none');
  const kept = setImmediate(() => see('in the first'));
  const loose = setImmediate(() => see('in the second')).unref();
  see('two');
  loose.ref();
  see('both kept');
  kept.unref();
  see('one kept again');
  const timer = setTimeout(() => {}, 1e6);
  see('a timer');
  timer.unref();
  see('unref');
  timer.ref();
  clearTimeout(timer);
  see('cleared');
  await new Promise((done) => setImmediate(() => { see('in the third'); setImmediate(done); see('and a fourth'); }));
  see('over');
}

async function order() {
  const log = [];
  const tell = (name, more) => () => {
    log.push(name);
    process.nextTick(() => log.push(`${name} tick`));
    queueMicrotask(() => log.push(`${name} micro`));
    Promise.resolve().then(() => { log.push(`${name} then`); process.nextTick(() => log.push(`${name} then tick`)); });
    more?.();
  };
  await new Promise((done) => {
    let cleared;
    setImmediate(tell('a', () => { clearImmediate(cleared); setImmediate(tell('d', () => setImmediate(done))); }));
    cleared = setImmediate(tell('b'));
    setImmediate(tell('c'));
  });
  say(log.splice(0));
  await new Promise((done) => {
    // Both are due in one turn: the loop's time stands still while this waits.
    const begun = Date.now();
    let cleared;
    setTimeout(tell('t1', () => { clearTimeout(cleared); setTimeout(tell('t4', done), 1); setImmediate(tell('i')); }), 5);
    cleared = setTimeout(tell('t2'), 5);
    setTimeout(tell('t3'), 5);
    while (Date.now() - begun < 20);
  });
  await new Promise((done) => setTimeout(done, 5));
  say(log.filter((name) => !name.startsWith('i')));
}

async function many() {
  // Lists of several lengths, in the order they are due, whatever the order they were made in.
  const log = [];
  const begun = Date.now();
  await new Promise((done) => {
    for (const ms of [30, 10, 20, 1, 30, 10]) setTimeout(() => { log.push(ms); if (log.length === 6) done(); }, ms);
    while (Date.now() - begun < 50);
  });
  say(log);
  let ticks = 0;
  await new Promise((done) => { const every = setInterval(() => { if (++ticks === 5) { clearInterval(every); done(); } }, 1); });
  say('interval', ticks);
  const again = [];
  await new Promise((done) => { const t = setTimeout(() => { again.push('ran'); if (again.length < 3) t.refresh(); else done(); }, 1); });
  say(again);
  const start = performance.now();
  await new Promise((done) => setTimeout(done, 60));
  say('not early', performance.now() - start >= 59);
}

async function errors() {
  const caught = [];
  const on = (e, origin) => caught.push([e.message, origin, async_hooks.executionAsyncId() !== 0]);
  process.on('uncaughtException', on);
  await new Promise((done) => {
    setImmediate(() => { process.nextTick(() => caught.push('tick of 1')); throw new Error('immediate 1'); });
    setImmediate(() => { caught.push('immediate 2'); process.nextTick(() => { throw new Error('tick of 2'); }); });
    setImmediate(() => { caught.push('immediate 3'); queueMicrotask(() => { throw new Error('micro of 3'); }); });
    setImmediate(() => { caught.push('immediate 4'); setImmediate(() => setImmediate(done)); });
  });
  say(caught.splice(0));
  await new Promise((done) => {
    const begun = Date.now();
    setTimeout(() => { process.nextTick(() => caught.push('tick of 1')); throw new Error('timer 1'); }, 2);
    setTimeout(() => { caught.push('timer 2'); process.nextTick(() => { throw new Error('tick of 2'); }); }, 2);
    setTimeout(() => { caught.push('timer 3'); setTimeout(done, 20); }, 2);
    while (Date.now() - begun < 10);
  });
  say(caught.splice(0));
  process.off('uncaughtException', on);
}

async function watched() {
  const log = [];
  const ids = new Map();
  let destroyed = 0;
  const hook = async_hooks.createHook({
    init(id, type) { if (type === 'Immediate' || type === 'Timeout') { ids.set(id, type); log.push(`init ${type}`); } },
    before(id) { if (ids.has(id)) log.push(`before ${ids.get(id)}`); },
    after(id) { if (ids.has(id)) log.push(`after ${ids.get(id)}`); },
    destroy(id) { if (ids.has(id)) destroyed++; }, // when it comes hangs on the time that the loop took
  }).enable();
  const from = () => new Error().stack.split('\n').slice(1).filter((l) => l.includes('node:')).map((l) => l.trim());
  await new Promise((done) => setImmediate(() => { log.push(from()); done(); }));
  await new Promise((done) => setTimeout(() => { log.push(from(), async_hooks.executionAsyncResource().constructor.name); done(); }, 1));
  await new Promise((done) => setImmediate(done));
  while (destroyed < 3) await new Promise((done) => fs.stat('/', done));
  hook.disable();
  say(log, destroyed);
  const store = new async_hooks.AsyncLocalStorage();
  const stores = [];
  await new Promise((done) => {
    store.run('a', () => { setImmediate(() => stores.push(store.getStore())); setTimeout(() => stores.push(store.getStore()), 1); });
    store.run('b', () => setTimeout(() => { stores.push(store.getStore()); store.enterWith('c'); setTimeout(() => { stores.push(store.getStore()); done(); }, 1); }, 10));
  });
  say(stores.sort(), store.getStore());
}

function ends() {
  const thrown = "function here() { throw new Error('one'); }";
  run('immediate', `setImmediate(${thrown}); setImmediate(() => console.log('no'))`);
  run('timer', `setTimeout(${thrown}, 1)`);
  run('tick of a timer', `setTimeout(() => process.nextTick(${thrown}), 1)`);
  run('microtask of an immediate', `setImmediate(() => queueMicrotask(${thrown}))`);
  run('fs', `require('fs').stat('/', ${thrown})`);
  run('no error', `setTimeout(() => { throw null; }, 1)`);
  run('handler throws', `process.on('uncaughtException', () => { throw new Error('two'); }); setTimeout(${thrown}, 1)`);
  run('exit in a timer', `setTimeout(() => { process.nextTick(() => console.log('no')); process.exit(3); }, 1); setTimeout(() => console.log('no'), 1)`);
  run('exit in an immediate', `setImmediate(() => { process.exit(4); }); setImmediate(() => console.log('no'))`);
  run('exit in a tick', `setImmediate(() => process.nextTick(() => process.exit(5))); setImmediate(() => console.log('no'))`);
  run('unref', `setTimeout(() => console.log('no'), 50).unref(); setImmediate(() => console.log('no')).unref(); setInterval(() => console.log('no'), 50).unref()`);
  run('unref and ref', `const t = setTimeout(() => console.log('yes'), 5).unref(); t.ref(); const i = setImmediate(() => console.log('yes')); i.unref(); i.ref()`);
  run('unref while another waits', `setTimeout(() => console.log('loose'), 1).unref(); setTimeout(() => console.log('kept'), 30)`);
  run('beforeExit', `let n = 0; process.on('beforeExit', () => { console.log('before', n); if (n++ < 2) setImmediate(() => console.log('immediate')); else if (n++ < 5) setTimeout(() => console.log('timer'), 1); })`);
  run('domain', `const d = require('domain').create(); d.on('error', (e) => console.log('domain', e.message, process.domain === d)); d.run(() => { setTimeout(() => { throw new Error('t'); }, 50); setImmediate(() => { throw new Error('i'); }); process.nextTick(() => { throw new Error('n'); }); })`);
  run('no code generated', `setImmediate(() => console.log('i')); setTimeout(() => console.log('t'), 20)`, '--disallow-code-generation-from-strings');
  run('frozen', `setImmediate(() => { console.log(globalThis.process === undefined); }); globalThis.process = undefined; setTimeout(() => console.log('t'), 20)`);
}

async function workers() {
  const child = (source) => new Promise((done) => {
    const log = [];
    const w = new Worker(source, { eval: true });
    w.on('message', (m) => { log.push(m); if (m === 'stop me') w.terminate(); });
    w.on('error', (e) => log.push(`error ${e.message}`));
    w.on('exit', (code) => { log.push(`exit ${code}`); done(log); });
  });
  const top = "const { parentPort: p } = require('worker_threads');";
  say(await child(`${top} setTimeout(() => p.postMessage('t'), 1); setImmediate(() => p.postMessage('i')).unref(); setTimeout(() => {}, 1e6).unref();`));
  say(await child(`${top} setTimeout(() => { throw new Error('t'); }, 1); setTimeout(() => p.postMessage('no'), 1e6);`));
  say(await child(`${top} setImmediate(() => { process.nextTick(() => p.postMessage('no')); process.exit(3); }); setImmediate(() => p.postMessage('no'));`));
  say(await child(`${top} setImmediate(() => p.postMessage('stop me')); (function on() { setImmediate(on); })();`));
  say(await child(`${top} setTimeout(() => { p.postMessage('stop me'); for (;;); }, 1);`));
  say(await child(`${top} p.postMessage('stop me'); (function on() { process.nextTick(on); })();`));
}

(async () => {
  for (const part of [shape, counts, order, many, errors, watched, ends, workers]) {
    say(`-- ${part.name}`);
    await part();
  }
})();
