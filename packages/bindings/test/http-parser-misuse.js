'use strict';
// The http_parser binding misused: the calls where Node stops the process (arguments of the wrong kinds and a second
// consume, which throw here, and consume of what is not a stream, which stops it here too), methods on what is not a
// parser or on a closed one, callbacks that close, free, initialize or execute the parser again, partly, in the middle
// of an execute, inputs detached in a callback, callbacks that throw or return what is not a number, lists whose
// parsers are collected, consumed sockets destroyed and parsers dropped, workers torn down mid-parse, and memory over
// many rounds. Run with --expose-internals --expose-gc. Prints
// "http_parser misuse: ok".
const assert = require('assert');
const net = require('net');
const { internalBinding } = require('internal/test/binding');
const { Worker, isMainThread } = require('worker_threads');
const { spawnSync } = require('child_process');
const { HTTPParser, ConnectionsList } = internalBinding('http_parser');

const badType = { name: 'TypeError' };
const R = HTTPParser.REQUEST;
const get = Buffer.from('GET /a HTTP/1.1\r\nHost: h\r\n\r\n');
const post = Buffer.from('POST /p HTTP/1.1\r\nContent-Length: 5\r\nX: y\r\n\r\nhello');

function parser(callbacks = {}) {
  const p = new HTTPParser();
  p.log = [];
  p[HTTPParser.kOnMessageBegin] = callbacks.begin || (() => p.log.push('begin'));
  p[HTTPParser.kOnHeaders] = callbacks.headers || ((h) => p.log.push(`headers ${h.length}`));
  p[HTTPParser.kOnHeadersComplete] = callbacks.headersComplete || (() => { p.log.push('hc'); });
  p[HTTPParser.kOnBody] = callbacks.body || ((b) => p.log.push(`body ${b}`));
  p[HTTPParser.kOnMessageComplete] = callbacks.complete || (() => p.log.push('complete'));
  p.initialize(R, {});
  return p;
}

async function main() {
  // Where Node CHECKs.
  const p = new HTTPParser();
  for (const type of ['1', 1.5, undefined, 2 ** 31, -0]) assert.throws(() => p.initialize(type, {}), badType);
  for (const type of [0, 3, -1]) assert.throws(() => p.initialize(type, {}), { name: 'RangeError' });
  for (const resource of [undefined, null, 1, 'x']) assert.throws(() => p.initialize(R, resource), badType);
  assert.throws(() => p.initialize(R, {}, '1'), badType);
  assert.throws(() => p.initialize(R, {}, 0, 1.5), badType);
  assert.throws(() => p.initialize(R, {}, 0, 0, 1), badType);
  assert.strictEqual(p.initialize(R, {}, 0, 0, {}), undefined);
  for (const input of [undefined, 'GET', {}, [1], new ArrayBuffer(4)]) assert.throws(() => p.execute(input), badType);
  // consume() of what is not a stream handle stops the process, as Node's CHECK does, which its own test expects.
  for (const handle of ['undefined', '1', '{}', 'new (require("net").Socket)()']) {
    const child = spawnSync(process.execPath, ['--expose-internals', '--no-warnings', '-e',
      `const { HTTPParser } = require('internal/test/binding').internalBinding('http_parser');
       new HTTPParser().consume(${handle}); console.log('went on');`]);
    assert.strictEqual(child.signal, 'SIGABRT', `consume(${handle}): ${child.stderr}`);
    assert(child.stderr.toString().includes('failed') && !child.stdout.toString().includes('went on'));
  }
  const list = new ConnectionsList();
  assert.throws(() => list.expired('1', 0), badType);
  assert.throws(() => list.expired(0), badType);
  for (const [h, r] of [[NaN, 0], [-1, 0], [2 ** 64, 1], [1e300, -1e300], [-0, 0]]) assert(Array.isArray(list.expired(h, r)));
  for (const size of [-1, NaN, 2 ** 64, 2 ** 63, 1.5, Infinity, -Infinity]) {
    const q = parser();
    q.initialize(R, {}, size);
    q.execute(get);
  }

  // What is not a parser or a list: V8's signature check.
  for (const method of ['execute', 'finish', 'initialize', 'close', 'free', 'remove', 'pause', 'resume', 'consume',
    'unconsume', 'getCurrentBuffer']) {
    for (const other of [{}, Object.create(HTTPParser.prototype), list]) {
      assert.throws(() => HTTPParser.prototype[method].call(other, get), badType);
    }
  }
  for (const method of ['all', 'idle', 'active', 'expired']) {
    assert.throws(() => ConnectionsList.prototype[method].call(p, 0, 0), badType);
  }
  assert.throws(() => HTTPParser(), badType);
  assert.throws(() => ConnectionsList(), badType);

  // A closed parser does nothing.
  const closed = parser();
  closed.close();
  for (const method of ['execute', 'finish', 'initialize', 'close', 'free', 'remove', 'pause', 'resume', 'unconsume',
    'getCurrentBuffer']) {
    assert.strictEqual(method === 'initialize' ? closed.initialize(R, {}) : closed[method](get), undefined);
  }

  // Callbacks that close, free, initialize or execute the parser in the middle of an execute.
  for (const where of ['begin', 'headersComplete', 'body', 'complete']) {
    for (const action of ['close', 'free', 'initialize', 'nested', 'partial', 'finish', 'detach', 'pause', 'remove']) {
      let q;
      const act = () => {
        if (action === 'close') q.close();
        else if (action === 'free') q.free();
        else if (action === 'initialize') q.initialize(HTTPParser.RESPONSE, {}, 0, 0, list);
        else if (action === 'nested') q.execute(Buffer.from('HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n'));
        else if (action === 'partial') q.execute(Buffer.from('GET /partial-url-that-goes-on'));
        else if (action === 'finish') q.finish();
        else if (action === 'detach') structuredClone(input.buffer, { transfer: [input.buffer] });
        else if (action === 'pause') q.pause();
        else if (action === 'remove') q.remove();
      };
      const input = new Uint8Array([...post, ...get, ...post]);
      q = parser({ [where]: act });
      q.initialize(R, {}, 0, 0, list);
      for (let i = 0; i < 3; i++) {
        try { q.execute(input.buffer.byteLength ? input : Buffer.from(post)); } catch {}
        try { q.getCurrentBuffer(); q.finish(); } catch {}
      }
    }
  }

  // Callbacks that throw, or whose getters do, or that return what is not a number.
  for (const value of [Symbol('s'), 1n, { valueOf() { throw new Error('valueOf'); } }, { valueOf() { return 2 ** 40; } },
    -1, 3, NaN, 'x', null]) {
    const q = parser({ headersComplete: () => value });
    try { q.execute(post); } catch {}
    try { q.execute(post); } catch {}
  }
  for (const index of [0, 1, 2, 3, 4]) {
    const q = parser();
    Object.defineProperty(q, index, { get() { throw new Error(`getter ${index}`); } });
    let many = 'GET / HTTP/1.1\r\n';
    for (let i = 0; i < 40; i++) many += `H${i}: v\r\n`;
    assert.throws(() => q.execute(index === 1 ? Buffer.from(`${many}\r\n`) : post), /getter/);
  }
  for (const thrown of [1, undefined, null, 'x', Symbol('t')]) {
    const q = parser({ begin() { throw thrown; } });
    assert.throws(() => q.execute(Buffer.from('GET / HTTP/1.1\r\n')), (e) => Object.is(e, thrown));
  }

  // Lists whose parsers are dropped.
  const kept = new ConnectionsList();
  for (let i = 0; i < 2000; i++) {
    const q = parser();
    q.initialize(R, {}, 0, 0, kept);
    if (i % 2) q.execute(get);
  }
  globalThis.gc();
  await new Promise(setImmediate);
  globalThis.gc();
  assert(kept.all().length < 2000, `${kept.all().length} parsers kept`);
  kept.idle();
  kept.active();
  kept.expired(1, 1);

  // Consumed sockets destroyed with the parser still consuming, and parsers dropped while they consume.
  await new Promise((resolve) => {
    let left = 40;
    const server = net.createServer((socket) => {
      const q = parser({ body() { if (left % 3 === 0) socket.destroy(); } });
      q[HTTPParser.kOnExecute] = () => { if (left % 5 === 0) q.unconsume(); };
      q.consume(socket._handle);
      assert.throws(() => q.consume(socket._handle), { code: 'ERR_INVALID_STATE' });
      socket.on('close', () => { if (--left === 0) { server.close(); resolve(); } });
      socket.on('error', () => {});
      if (left % 4 === 0) setImmediate(() => socket.destroy());
    }).listen(0, () => {
      for (let i = 0; i < 40; i++) {
        const client = net.connect(server.address().port, () => {
          client.write(Buffer.concat([post, get, post]));
          setTimeout(() => client.end(), 5);
        });
        client.on('error', () => {});
      }
    });
  });
  globalThis.gc();

  // Workers torn down while they parse.
  for (let i = 0; i < 6; i++) {
    const worker = new Worker(__filename);
    await new Promise((resolve) => worker.once('message', resolve));
    await worker.terminate();
  }

  // Memory over many rounds.
  const churn = () => {
    for (let i = 0; i < 2000; i++) {
      const q = parser();
      q.initialize(R, {}, 0, 0, list);
      q.execute(post);
      q.execute(get);
      q.remove();
      q.free();
      if (i % 2) q.close();
    }
  };
  // N-API's finalizers run in the loop, so each round lets it turn.
  const round = async () => {
    churn();
    globalThis.gc();
    await new Promise(setImmediate);
    globalThis.gc();
    await new Promise(setImmediate);
  };
  for (let i = 0; i < 3; i++) await round();
  const before = process.memoryUsage.rss();
  for (let i = 0; i < 20; i++) await round();
  const grew = process.memoryUsage.rss() - before;
  assert(grew < 32 * 1024 * 1024, `rss grew by ${grew}`);
  console.log('http_parser misuse: ok');
}

if (isMainThread) {
  main();
} else {
  // Parses, with callbacks, while the worker goes.
  const { parentPort } = require('worker_threads');
  const big = Buffer.concat(Array.from({ length: 2000 }, () => post));
  let started = false;
  (function round() {
    for (let i = 0; i < 4; i++) {
      const q = parser({ body() { if (!started) { started = true; parentPort.postMessage('started'); } } });
      q.execute(big);
    }
    setImmediate(round);
  })();
}
