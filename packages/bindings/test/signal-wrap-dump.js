'use strict';
// What internalBinding('signal_wrap') and the signal events do, printed so that two builds can be compared line by line.
// Run with --expose-internals. It leaves out what Node answers by stopping the process: start twice, and start or stop
// on a closing handle.
const { internalBinding } = require('internal/test/binding');
const { Signal } = internalBinding('signal_wrap');
const ah = require('async_hooks');
const fs = require('fs');

const out = (...a) => fs.writeSync(1, a.map((x) => typeof x === 'string' ? x : JSON.stringify(x)).join(' ') + '\n');
const tried = (f) => { try { return f(); } catch (e) { return `${e.name}: ${e.message}`; } };
const later = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
const keep = setInterval(() => {}, 1000); // signal handles are unref'd: something must keep the loop running

// async_hooks: each SIGNALWRAP's events, by the order its resources were made.
const ids = new Map();
const name = (id) => `signal${ids.get(id)}`;
ah.createHook({
  init(id, type, trigger, resource) {
    if (type !== 'SIGNALWRAP') return;
    ids.set(id, ids.size);
    out('init', name(id), 'trigger is current:', trigger === ah.executionAsyncId(), 'resource is a Signal:', resource instanceof Signal);
  },
  before(id) { if (ids.has(id)) out('before', name(id)); },
  after(id) { if (ids.has(id)) out('after', name(id)); },
  destroy(id) { if (ids.has(id)) out('destroy', name(id)); },
}).enable();

async function events() {
  out('-- process.on');
  const seen = [];
  const a = (...args) => { seen.push(['a', ...args]); out('a', args, 'in its resource:', ids.has(ah.executionAsyncId())); };
  const b = (...args) => seen.push(['b', ...args]);
  process.on('SIGUSR2', a);
  process.on('SIGUSR2', b);
  process.kill(process.pid, 'SIGUSR2');
  await later();
  out('both', seen);
  process.removeListener('SIGUSR2', a);
  process.kill(process.pid, 'SIGUSR2');
  await later();
  out('one', seen.length);
  process.removeListener('SIGUSR2', b);
  await later();
  process.on('SIGUSR2', a);
  process.kill(process.pid, 'SIGUSR2');
  await later();
  process.removeAllListeners('SIGUSR2');
  await later();

  out('-- a listener that throws');
  const caught = (e) => {
    out('uncaught', e.message);
    process.nextTick(() => out('tick in uncaught'));
  };
  process.on('uncaughtException', caught);
  process.on('SIGUSR1', () => {
    process.nextTick(() => out('tick in the listener'));
    Promise.resolve().then(() => out('microtask in the listener'));
    throw new Error('thrown');
  });
  process.kill(process.pid, 'SIGUSR1');
  await later();
  process.removeAllListeners('SIGUSR1');
  process.removeListener('uncaughtException', caught);
  await later();

  out('-- two signals at once');
  const order = [];
  process.on('SIGUSR2', () => order.push('usr2'));
  process.on('SIGHUP', () => order.push('hup'));
  process.kill(process.pid, 'SIGUSR2');
  process.kill(process.pid, 'SIGHUP');
  await later();
  out(order.sort());
  process.removeAllListeners('SIGUSR2');
  process.removeAllListeners('SIGHUP');
  await later();
}

async function binding() {
  out('-- Signal');
  out('name', Signal.name, Signal.length, typeof Signal);
  out('own', Object.keys(Signal.prototype).filter((k) => ['start', 'stop'].includes(k)).sort());
  const s = new Signal();
  out('new', s.hasRef());
  s.unref(); out('unref', s.hasRef());
  s.unref(); out('unref again', s.hasRef());
  s.ref(); out('ref', s.hasRef());
  out('ref returns', s.ref(), s.unref(), s.ref());

  out('-- start');
  for (const n of [-5, 0, 65, 10000, NaN, undefined, null, true, '', 'x', 1.5, -0, 2 ** 32 + 12]) {
    const t = new Signal();
    out('start', String(n), t.start(n));
    t.close();
  }
  for (const [label, n] of [['"12"', '12'], ['valueOf 12', { valueOf() { return 12; } }], ['12.9', 12.9], ['[12]', [12]]]) {
    const t = new Signal();
    out('start', label, t.start(n), t.stop());
    t.close();
  }
  out('start symbol', tried(() => new Signal().start(Symbol('s'))));
  out('start valueOf throws', tried(() => new Signal().start({ valueOf() { throw new RangeError('no'); } })));
  out('stop before start', s.stop(), s.stop());
  out('start, stop, start', s.start(12), s.stop(), s.start(10), s.stop());

  out('-- onsignal');
  // SIGWINCH, whose default is to do nothing: a stopped handle lets it go, and no other handle takes it.
  const t = new Signal();
  t.unref();
  t.onsignal = function (...args) { out('onsignal', args, 'this is the handle:', this === t); };
  out('start', t.start(28));
  process.kill(process.pid, 'SIGWINCH');
  await later();
  t.onsignal = 7;
  process.kill(process.pid, 'SIGWINCH');
  await later();
  delete t.onsignal;
  process.kill(process.pid, 'SIGWINCH');
  await later();
  t.onsignal = () => { throw new Error('from onsignal'); };
  const caught = (e) => out('uncaught', e.message);
  process.on('uncaughtException', caught);
  process.kill(process.pid, 'SIGWINCH');
  await later();
  process.removeListener('uncaughtException', caught);
  out('stop', t.stop());
  t.onsignal = () => out('not after stop');
  process.kill(process.pid, 'SIGWINCH');
  await later();
  out('start again', t.start(28));
  t.onsignal = () => out('after a second start');
  process.kill(process.pid, 'SIGWINCH');
  await later();

  out('-- close');
  const closedWith = [];
  t.close(function (...args) { closedWith.push(['first', this === t, args.length]); });
  out('closing', t.hasRef(), t.close(() => closedWith.push(['second'])), t.ref(), t.unref());
  out('closing ref', t.ref(), t.hasRef(), t.unref(), t.hasRef(), t.ref(), t.hasRef());
  t.onsignal = () => out('not after close');
  process.kill(process.pid, 'SIGWINCH');
  await later();
  out('closed with', closedWith);
  out('closed', t.hasRef(), t.close(), t.ref(), t.unref(), t.hasRef());

  const u = new Signal();
  u.close(5);
  u.close(() => out('not the second close'));
  await later();
  out('close with no function: done');

  const v = new Signal();
  v.start(10);
  v.close(() => {
    out('onclose of a started handle');
    process.nextTick(() => out('tick in onclose'));
  });
  await later();

  const w = new Signal();
  const caughtClose = (e) => out('uncaught', e.message);
  process.on('uncaughtException', caughtClose);
  w.close(() => { throw new Error('from onclose'); });
  await later();
  process.removeListener('uncaughtException', caughtClose);

  out('-- receivers');
  const { BlockList } = internalBinding('block_list');
  for (const m of ['start', 'stop', 'close', 'ref', 'unref', 'hasRef']) {
    out(m, tried(() => Signal.prototype[m].call({}, 12)), tried(() => Signal.prototype[m].call(5, 12)),
      tried(() => Signal.prototype[m].call(new BlockList(), 12)), tried(() => ({ m: new Signal()[m] }).m(12)));
  }
  out('BlockList', tried(() => BlockList.prototype.check.call(new Signal(), 1)));
  s.close();
}

(async () => {
  await events();
  await binding();
  await later();
  out('-- done');
  clearInterval(keep);
})();
