'use strict';
// The cares_wrap binding misused: the calls where Node stops the process (arguments of the wrong kinds, counts or
// values), which throw here; methods on what is not a channel; values whose valueOf or getters throw; oncomplete that
// throws, sends again, cancels, sets servers or is a getter that throws; channels collected with queries pending;
// workers torn down and processes ending mid-lookup; and memory over many rounds.
// Run with --expose-internals --expose-gc. Prints "cares_wrap misuse: ok".
const assert = require('assert');
const dgram = require('dgram');
const { Worker, isMainThread, workerData } = require('worker_threads');
const { spawnSync } = require('child_process');
const { internalBinding } = require('internal/test/binding');
const b = internalBinding('cares_wrap');
const { ChannelWrap, QueryReqWrap, GetAddrInfoReqWrap, GetNameInfoReqWrap } = b;

const badType = { name: 'TypeError' };
const boom = { valueOf() { throw new Error('boom'); }, toString() { throw new Error('boom'); } };
const methods = ['queryA', 'queryAny', 'queryAaaa', 'queryCaa', 'queryCname', 'queryMx', 'queryNaptr', 'queryNs',
  'queryPtr', 'querySrv', 'querySoa', 'queryTlsa', 'queryTxt', 'getHostByAddr'];

// A server that answers every A query with 1.2.3.4, and drops names starting with "drop".
async function server() {
  const s = dgram.createSocket('udp4');
  s.on('message', (m, r) => {
    let at = 12;
    while (m[at] !== 0) at += m[at] + 1;
    const question = m.subarray(12, at + 5);
    if (m.subarray(13, 17).toString() === 'drop') return;
    const header = Buffer.from([m[0], m[1], 0x81, 0x80, 0, 1, 0, 1, 0, 0, 0, 0]);
    const answer = Buffer.from([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 1, 2, 3, 4]);
    s.send(Buffer.concat([header, question, answer]), r.port, r.address);
  });
  await new Promise((resolve) => s.bind(0, '127.0.0.1', resolve));
  s.unref();
  return s.address().port;
}

function channel(port, timeout = 200) {
  const ch = new ChannelWrap(timeout, 1, 0);
  assert.strictEqual(ch.setServers([[4, '127.0.0.1', port]]), 0);
  return ch;
}

function query(ch, method, name) {
  return new Promise((resolve) => {
    const req = new QueryReqWrap();
    req.oncomplete = (...args) => resolve(args);
    const r = ch[method](req, name);
    if (r !== 0) resolve([r]);
  });
}

async function main() {
  const port = await server();

  // Where Node CHECKs.
  for (const args of [[], [1, 4], [1, 4, 0, 0], ['1', 4, 0], [1.5, 4, 0], [1, 4, 2 ** 31], [1, undefined, 0], [-0, 4, 0]]) {
    assert.throws(() => new ChannelWrap(...args), badType, String(args));
  }
  const ch = new ChannelWrap(200, 1, 0);
  for (const method of methods) {
    for (const req of [undefined, null, 1, 'x', Symbol('s')]) assert.throws(() => ch[method](req, 'a.test'), badType);
    for (const name of [undefined, null, 1, {}, ['a'], Symbol('s')]) assert.throws(() => ch[method]({}, name), badType);
    // On what is not a channel, as in Node.
    for (const receiver of [{}, new QueryReqWrap(), Object.create(ChannelWrap.prototype), undefined, 1]) {
      assert.strictEqual(ch[method].call(receiver, {}, 'a.test'), undefined);
    }
  }
  for (const f of ['getServers', 'setServers', 'setLocalAddress', 'cancel']) {
    assert.strictEqual(ch[f].call({}, [], 'x'), undefined);
    assert.strictEqual(ch[f].call(Object.create(ChannelWrap.prototype)), undefined);
  }
  for (const list of [undefined, 1, 'x', {}, { length: 1, 0: [4, '1.1.1.1', 53] }]) assert.throws(() => ch.setServers(list), badType);
  for (const list of [[1], ['x'], [{}], [[0, '1.1.1.1', 53]], [[4, '1.1.1.1', 0]], [['x', '1.1.1.1', 53]],
    [[4, '1.1.1.1', 'x']], [[4, 1, 53]], [[4, null, 53]], [[5, '1.1.1.1', 53]], [[-4, '1.1.1.1', 53]], [[]],
    [[4, '1.1.1.1', 53], 7]]) {
    assert.throws(() => ch.setServers(list), badType, JSON.stringify(list));
  }
  assert.throws(() => ch.setServers([[boom, '1.1.1.1', 53]]), /boom/);
  assert.throws(() => ch.setServers([[4, '1.1.1.1', boom]]), /boom/);
  assert.throws(() => ch.setServers([[4, { toString() { throw new Error('ip'); } }, 53]]), badType);
  const getter = [4, '1.1.1.1', 53];
  Object.defineProperty(getter, 1, { get() { throw new Error('getter'); } });
  assert.throws(() => ch.setServers([getter]), /getter/);
  const outer = [];
  Object.defineProperty(outer, 0, { get() { throw new Error('outer'); } });
  assert.throws(() => ch.setServers(outer), /outer/);
  // A list that changes while it is read.
  const shrinking = [[4, '1.1.1.1', 53], [4, '2.2.2.2', 53]];
  Object.defineProperty(shrinking[0], 2, { get() { shrinking.length = 1; return 53; } });
  assert.throws(() => ch.setServers(shrinking), badType);
  for (const args of [[], ['1.2.3.4'], ['1.2.3.4', undefined, 1], [1, undefined], [undefined, undefined],
    ['1.2.3.4', 5], ['1.2.3.4', null], ['1.2.3.4', {}]]) {
    assert.throws(() => ch.setLocalAddress(...args), badType, String(args));
  }
  for (const args of [['x', undefined], ['1.2.3.4', '5.6.7.8'], ['::1', '::2'], ['1.2.3.4', 'y'], ['', undefined]]) {
    assert.throws(() => ch.setLocalAddress(...args), { name: 'TypeError', code: 'ERR_INVALID_ARG_VALUE' });
  }
  for (const req of [undefined, null, 1]) assert.throws(() => b.getaddrinfo(req, 'localhost', 4, 0, 0), badType);
  for (const host of [undefined, 1, {}]) assert.throws(() => b.getaddrinfo({}, host, 4, 0, 0), badType);
  for (const family of ['4', 4.5, undefined, 2 ** 31]) assert.throws(() => b.getaddrinfo({}, 'localhost', family, 0, 0), badType);
  for (const family of [1, 5, -4, 10]) assert.throws(() => b.getaddrinfo({}, 'localhost', family, 0, 0), badType);
  for (const order of [-1, 1.5, '0', undefined, 2 ** 32]) assert.throws(() => b.getaddrinfo({}, 'localhost', 4, 0, order), badType);
  for (const req of [undefined, 1]) assert.throws(() => b.getnameinfo(req, '127.0.0.1', 80), badType);
  for (const ip of [undefined, 1, {}]) assert.throws(() => b.getnameinfo({}, ip, 80), badType);
  for (const ip of ['x', '', '1.2.3', 'localhost']) assert.throws(() => b.getnameinfo({}, ip, 80), badType);
  for (const p of [-1, 1.5, '80', 2 ** 32]) assert.throws(() => b.getnameinfo({}, '127.0.0.1', p), badType);
  for (const C of [GetAddrInfoReqWrap, GetNameInfoReqWrap, QueryReqWrap]) {
    try { C(); } catch (e) { assert(e instanceof TypeError); }
  }
  assert.throws(() => ChannelWrap(200, 1, 0), badType);

  // Odd values that are not misuse.
  for (const x of [boom, Symbol('s')]) {
    assert.throws(() => b.canonicalizeIP(x));
    assert.throws(() => b.convertIpv6StringToBuffer(x));
    assert.throws(() => b.strerror(x));
  }
  for (const flags of [boom, 1.5, '1', -1, 2 ** 40]) {
    const r = await new Promise((resolve) => {
      const req = new GetAddrInfoReqWrap();
      req.oncomplete = (status) => resolve(status);
      assert.strictEqual(b.getaddrinfo(req, 'localhost', 4, flags, 0), 0);
    });
    assert.strictEqual(typeof r, 'number');
  }
  // A host name whose UTF-8 is long, or not one.
  for (const host of ['x'.repeat(100000), '\ud800', 'a\0b', '\u{1F600}.localhost']) {
    await new Promise((resolve) => {
      const req = new GetAddrInfoReqWrap();
      req.oncomplete = resolve;
      const r = b.getaddrinfo(req, host, 0, 0, 0);
      if (r !== 0) resolve();
    });
    await query(channel(port), 'queryA', host);
  }

  // oncomplete misbehaving.
  const q = channel(port);
  await new Promise((resolve) => {
    process.once('uncaughtException', (e) => { assert.strictEqual(e.message, 'getter'); resolve(); });
    const req = new QueryReqWrap();
    Object.defineProperty(req, 'oncomplete', { get() { throw new Error('getter'); } });
    q.queryA(req, 'a.test');
  });
  await new Promise((resolve) => {
    process.once('uncaughtException', (e) => { assert.strictEqual(e.message, 'lookup getter'); resolve(); });
    const req = new GetAddrInfoReqWrap();
    Object.defineProperty(req, 'oncomplete', { get() { throw new Error('lookup getter'); } });
    b.getaddrinfo(req, 'localhost', 4, 0, 0);
  });
  await new Promise((resolve) => {
    process.once('uncaughtException', (e) => { assert.strictEqual(e.message, 'name getter'); resolve(); });
    const req = new GetNameInfoReqWrap();
    Object.defineProperty(req, 'oncomplete', { get() { throw new Error('name getter'); } });
    b.getnameinfo(req, '127.0.0.1', 80);
  });
  await new Promise((resolve) => {
    let thrown = 0;
    const onError = () => { if (++thrown === 3) { process.off('uncaughtException', onError); resolve(); } };
    process.on('uncaughtException', onError);
    for (let i = 0; i < 3; i++) {
      const req = new QueryReqWrap();
      req.oncomplete = () => { throw new Error('thrown'); };
      q.queryA(req, `${'x'.repeat(64)}.test`);
    }
  });
  // Sends again, cancels, sets servers and makes channels from inside oncomplete.
  await new Promise((resolve) => {
    let n = 0;
    const again = () => {
      const req = new QueryReqWrap();
      req.oncomplete = () => {
        q.cancel();
        assert.strictEqual(q.setServers([[4, '127.0.0.1', port]]), 0);
        new ChannelWrap(100, 1, 0).cancel();
        if (++n === 50) resolve(); else again();
      };
      q.queryA(req, n % 2 ? 'a.test' : `${'x'.repeat(64)}.test`);
    };
    again();
  });
  await new Promise((resolve) => {
    const pending = [];
    for (let i = 0; i < 20; i++) {
      pending.push(new Promise((done) => {
        const req = new QueryReqWrap();
        req.oncomplete = (code) => {
          q.cancel();
          const next = new QueryReqWrap();
          next.oncomplete = () => done(code);
          q.queryA(next, 'drop.x');
        };
        q.queryA(req, `drop${i}.test`);
      }));
    }
    assert.strictEqual(q.setServers([[4, '1.1.1.1', 53]]), -1000);
    q.cancel();
    Promise.all(pending).then(resolve);
  });
  assert.strictEqual(q.setServers([[4, '127.0.0.1', port]]), 0);

  // Channels collected with queries pending: the queries hold them.
  for (let i = 0; i < 20; i++) {
    let c = channel(port, 50);
    const done = Promise.all([query(c, 'queryA', 'drop.test'), query(c, 'queryA', 'a.test'), query(c, 'getHostByAddr', '10.0.0.1')]);
    c = null;
    globalThis.gc();
    const [timedOut, answered] = await done;
    assert.deepStrictEqual(timedOut, ['ETIMEOUT']);
    assert.strictEqual(answered[0], 0);
  }
  // Channels and requests made and dropped without a query.
  for (let i = 0; i < 200; i++) { new ChannelWrap(100, 1, 0); new QueryReqWrap(); }
  globalThis.gc();
  await new Promise(setImmediate);

  // Processes that end with lookups and queries pending.
  for (const end of ['', 'process.exit(0);', 'setImmediate(() => process.exit(0));', 'q.cancel();',
    'setTimeout(() => process.exit(0), 20);']) {
    const child = spawnSync(process.execPath, ['--expose-internals', '--no-warnings', '-e',
      `const b = require('internal/test/binding').internalBinding('cares_wrap');
       const q = new b.ChannelWrap(100, 1, 0);
       q.setServers([[4, '127.0.0.1', ${port}]]);
       for (let i = 0; i < 10; i++) {
         const r = new b.QueryReqWrap(); r.oncomplete = () => {}; q.queryA(r, 'drop' + i + '.test');
         const s = new b.QueryReqWrap(); s.oncomplete = () => {}; q.queryA(s, 'x'.repeat(64));
         const g = new b.GetAddrInfoReqWrap(); g.oncomplete = () => {}; b.getaddrinfo(g, 'localhost', 0, 0, 0);
         const n = new b.GetNameInfoReqWrap(); n.oncomplete = () => {}; b.getnameinfo(n, '127.0.0.1', 80);
       }
       console.log('ended'); ${end}`], { timeout: 20000 });
    assert.strictEqual(child.status, 0, `${end}: ${child.stderr}`);
    assert(child.stdout.toString().includes('ended'));
  }

  // Workers torn down mid-lookup.
  for (let i = 0; i < 8; i++) {
    const worker = new Worker(__filename, { workerData: { port, mode: i % 2 } });
    await new Promise((resolve) => worker.once('message', resolve));
    await worker.terminate();
  }
  for (let i = 0; i < 4; i++) {
    const worker = new Worker(__filename, { workerData: { port, mode: 2 } });
    await new Promise((resolve) => worker.once('exit', resolve));
  }

  // Memory over many rounds.
  const churn = async () => {
    const c = channel(port);
    const all = [];
    for (let i = 0; i < 100; i++) {
      all.push(query(c, 'queryA', 'a.test'), query(c, 'queryAny', 'a.test'), query(c, 'queryTxt', `${'x'.repeat(64)}`),
        query(c, 'getHostByAddr', '::1'));
      all.push(new Promise((resolve) => {
        const req = new GetAddrInfoReqWrap();
        req.oncomplete = resolve;
        b.getaddrinfo(req, 'localhost', 0, 0, 0);
      }));
    }
    c.getServers();
    c.setLocalAddress('127.0.0.1', '::1');
    await Promise.all(all);
    for (let i = 0; i < 50; i++) new ChannelWrap(100, 1, 0);
  };
  // N-API's finalizers run in the loop, so each round lets it turn.
  const round = async () => {
    await churn();
    globalThis.gc();
    await new Promise(setImmediate);
    globalThis.gc();
    await new Promise(setImmediate);
  };
  for (let i = 0; i < 3; i++) await round();
  const before = process.memoryUsage.rss();
  for (let i = 0; i < 15; i++) await round();
  const grew = process.memoryUsage.rss() - before;
  assert(grew < 32 * 1024 * 1024, `rss grew by ${grew}`);
  console.log('cares_wrap misuse: ok');
}

if (isMainThread) {
  main();
} else {
  // Lookups and queries, some never answered, while the worker goes; or, in mode 2, until it ends by itself.
  const { parentPort } = require('worker_threads');
  const { port, mode } = workerData;
  const q = new ChannelWrap(mode === 2 ? 50 : 5000, 1, 0);
  q.setServers([[4, '127.0.0.1', port]]);
  let sent = 0;
  (function round() {
    for (let i = 0; i < 10; i++) {
      const r = new QueryReqWrap();
      r.oncomplete = () => {};
      q.queryA(r, i % 2 ? `drop${i}.test` : 'a.test');
      const g = new GetAddrInfoReqWrap();
      g.oncomplete = () => {};
      b.getaddrinfo(g, mode ? 'localhost' : '127.0.0.1', 0, 0, 0);
      const n = new GetNameInfoReqWrap();
      n.oncomplete = () => {};
      b.getnameinfo(n, '127.0.0.1', 80);
    }
    if (++sent === 3) parentPort.postMessage('started');
    if (mode !== 2 || sent < 5) setImmediate(round);
  })();
}
