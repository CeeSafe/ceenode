'use strict';
// The crypto binding's digests, HMAC, random bytes and primes misused: wrong receivers and arguments (where Node aborts or
// crashes, this must throw), jobs run twice or never, memory detached, shrunk or moved while a job has it, primes given up
// when their thread is, keys of the wrong kind, and memory over many rounds.
// Run with --expose-internals --expose-gc. Prints "crypto hash misuse: ok".
const assert = require('assert');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const { internalBinding } = require('internal/test/binding');
const { kHandle } = require('internal/crypto/util');
const b = internalBinding('crypto');

if (!isMainThread) {
  if (workerData.kind === 'prime') {
    parentPort.postMessage('up');
    if (workerData.sync) crypto.generatePrimeSync(8192, { safe: true });
    else crypto.generatePrime(8192, { safe: true }, () => {});
  } else {
    // The digests are looked up by many threads at once.
    const names = crypto.getHashes();
    const all = names.map((name) => crypto.hash(name, 'abc', { outputLength: /shake/i.test(name) ? 20 : undefined }));
    parentPort.postMessage([all.join(), Object.keys(b.getCachedAliases()).length]);
  }
  return;
}
if (process.argv[2] === 'secure') {
  const used = b.secureHeapUsed();
  let held = b.secureBuffer(4096);
  assert.strictEqual(typeof b.secureHeapUsed(), 'bigint');
  assert(b.secureHeapUsed() >= used + 4096n);
  held.fill(1);
  assert.throws(() => b.secureBuffer(1 << 22), { code: 'ERR_OPERATION_FAILED', message: 'Allocation failed' });
  const { port1, port2 } = new MessageChannel();
  port1.postMessage(held, [held.buffer]);
  assert.strictEqual(held.length, 0);
  port2.on('message', (m) => {
    held = m;
    assert(held.every((x) => x === 1) && held.length === 4096 && b.secureHeapUsed() >= used + 4096n);
    m = held = null;
    port1.close();
    const wait = (n) => {
      gc();
      if (b.secureHeapUsed() <= used) { console.log('secure ok', typeof crypto.randomUUID()); return; }
      assert(n > 0, `${b.secureHeapUsed()} bytes of the secure heap are still used`);
      setTimeout(wait, 10, n - 1);
    };
    setTimeout(wait, 10, 100);
  });
  return;
}

const throws = (fn, check) => {
  let error;
  try { fn(); } catch (e) { error = e; }
  assert(error, `did not throw: ${fn}`);
  if (check) assert.strictEqual(error.code, check, `${error.code} ${error.message}: ${fn}`);
  return error;
};
const after = (job) => new Promise((r) => { job.ondone = (error, result) => r([error, result]); job.run(); });
const secret = crypto.createSecretKey(Buffer.from('secret'))[kHandle];
const pair = crypto.generateKeyPairSync('ed25519');

(async () => {
  const data = Buffer.from('abc');
  const odd = [undefined, null, 0, 1.5, -1, 'x', Symbol('s'), 1n, {}, [], () => {}, new Proxy({}, {}), new b.Hash('md5', undefined, -1, {}),
               new b.Hmac(), new b.HashJob(1, 'md5', data), data, secret, pair.privateKey[kHandle], globalThis, new Error('x'), new Map()];
  // Wrong receivers.
  const classes = ['Hash', 'Hmac', 'HashJob', 'HmacJob', 'RandomBytesJob', 'RandomPrimeJob', 'CheckPrimeJob'];
  for (const name of classes) {
    throws(() => b[name]());
    for (const k of Object.keys(b[name].prototype)) {
      for (const x of [...odd, Object.create(b[name].prototype), b[name].prototype]) {
        if (x instanceof b[name] && Object.getPrototypeOf(x) === b[name].prototype && Object.getPrototypeOf(x) !== x && odd.includes(x)) continue;
        if (k === 'run' && x === odd[14]) continue; // A job of another kind runs as what it is.
        throws(() => Reflect.apply(b[name].prototype[k], x, ['sha1', 'x']));
      }
    }
  }
  // Wrong arguments, each in every place, next to right ones.
  const right = {
    Hash: ['sha1', undefined, -1, {}],
    HashJob: [1, 'sha1', data, 160],
    HmacJob: [1, 1, 'sha1', secret, data, data],
    RandomBytesJob: [1, Buffer.alloc(8), 0, 8],
    RandomPrimeJob: [1, 16, false, Buffer.from([6]), Buffer.from([1])],
    CheckPrimeJob: [1, Buffer.from([7]), 1],
  };
  for (const [name, args] of Object.entries(right)) {
    throws(() => new b[name]());
    for (let i = 0; i < args.length; i++) {
      for (const x of odd) {
        const given = args.toSpliced(i, 1, x);
        let made;
        try { made = new b[name](...given); } catch (e) { assert(e instanceof Error); continue; }
        if (name === 'Hash') { made.digest(); continue; }
        const done = after(Object.assign(made));
        if (x === undefined && i === 0) assert.fail('a mode of undefined');
        if (made.run === undefined) assert.fail();
        await Promise.race([done, null]);
      }
    }
  }
  for (const x of odd) {
    if (typeof x !== 'string') throws(() => new b.Hmac().init(x, data), 'ERR_INVALID_ARG_TYPE');
    if (typeof x !== 'string' && x !== data && x !== secret) throws(() => new b.Hmac().init('sha1', x), 'ERR_INVALID_ARG_TYPE');
    if (typeof x !== 'string' && x !== data) {
      throws(() => new b.Hash('md5', undefined, -1, {}).update(x), 'ERR_INVALID_ARG_TYPE');
      throws(() => new b.Hmac().update(x), 'ERR_INVALID_ARG_TYPE');
      throws(() => b.timingSafeEqual(x, x), 'ERR_INVALID_ARG_TYPE');
      throws(() => b.oneShotDigest('sha1', -1, {}, x, 'hex', 1, undefined), 'ERR_INVALID_ARG_TYPE');
      throws(() => new b.CheckPrimeJob(1, x, 1), 'ERR_INVALID_ARG_TYPE');
    }
    if (!Number.isInteger(x) || x < 0) throws(() => b.secureBuffer(x), 'ERR_INVALID_ARG_TYPE');
    if (typeof x !== 'string') throws(() => b.setEngine(x, 0), 'ERR_INVALID_ARG_TYPE');
  }
  for (const id of [1e6, -2, 2 ** 31, 4.5, NaN]) {
    try { new b.Hash('sha1', undefined, id, {}); } catch (e) { assert.strictEqual(e.code, 'ERR_OUT_OF_RANGE'); }
  }
  throws(() => b.oneShotDigest('sha1'), 'ERR_MISSING_ARGS');
  throws(() => new b.Hash('nope', undefined, -1, {}));
  throws(() => new b.Hash('nope', undefined, -1, { nope: 3 }));
  new b.Hash('sha1', undefined, -1, Object.freeze({}));
  throws(() => new b.Hash('sha1', undefined, -1, { set sha1(v) { throw new RangeError('mine'); } }));
  throws(() => new b.Hmac().digest('hex'), 'ERR_INVALID_STATE');
  assert.strictEqual(new b.Hmac().update('x'), false);
  throws(() => new b.RandomBytesJob(1, Buffer.alloc(8), 4, 5), 'ERR_OUT_OF_RANGE');
  throws(() => new b.RandomBytesJob(1, Buffer.alloc(8), 0xffffffff, 0xffffffff), 'ERR_OUT_OF_RANGE');
  throws(() => new b.RandomPrimeJob(1, 0, false), 'ERR_OUT_OF_RANGE');
  throws(() => new b.RandomPrimeJob(1, 0xffffffff, false), 'ERR_OUT_OF_RANGE');
  throws(() => crypto.createHmac('sha1', pair.privateKey));
  throws(() => new b.HmacJob(1, 0, 'sha1', pair.publicKey[kHandle], data), 'ERR_INVALID_ARG_TYPE');
  throws(() => new b.HmacJob(1, 0, 'sha1', Object.create(secret), data), 'ERR_INVALID_ARG_TYPE');
  // An Hmac that is begun again, also after a failure.
  {
    const h = new b.Hmac();
    h.init('sha256', 'a'); h.update('x'); h.init('sha1', secret); h.update('x');
    throws(() => h.init('nope', 'k'), 'ERR_CRYPTO_INVALID_DIGEST');
    assert.strictEqual(h.digest('hex'), crypto.createHmac('sha1', 'secret').update('x').digest('hex'));
  }
  // More output than OpenSSL gives at one go.
  throws(() => crypto.hash('shake128', 'x', { outputLength: 2 ** 32 - 1 }));
  assert.strictEqual(crypto.createHash('shake128', { outputLength: 5e6 }).digest().length, 5e6);

  // A job's run(), again and while it runs, and its answers.
  {
    const j = new b.HashJob(0, 'sha1', data);
    let done = 0;
    j.ondone = () => { done++; };
    j.run();
    throws(() => j.run(), 'ERR_INVALID_STATE');
    await new Promise((r) => setTimeout(r, 30));
    assert.strictEqual(done, 1);
    assert.strictEqual(j.run(), undefined);
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(done, 1);
    const never = new b.HashJob(0, 'sha1', data);
    never.ondone = 'no function';
    never.run();
    const thrower = new b.HashJob(0, 'sha1', data);
    Object.defineProperty(thrower, 'ondone', { get() { throw new Error('ondone is read'); } });
    const caught = new Promise((r) => process.once('uncaughtException', r));
    thrower.run();
    assert.strictEqual((await caught).message, 'ondone is read');
    // Run again from its own end.
    const nested = new b.RandomBytesJob(0, Buffer.alloc(4), 0, 4);
    await new Promise((r) => { nested.ondone = () => { throws(() => nested.run(), 'ERR_INVALID_STATE'); r(); }; nested.run(); });
  }
  // What a job was given goes, moves or shrinks meanwhile.
  for (let i = 0; i < 200; i++) {
    const input = new Uint8Array(1e5).fill(i);
    const expected = crypto.createHash('sha256').update(input).digest('hex');
    const hashing = after(new b.HashJob(0, 'sha256', input));
    structuredClone(input, { transfer: [input.buffer] });
    const room = new ArrayBuffer(50000, { maxByteLength: 1e5 });
    const filling = after(new b.RandomBytesJob(0, room, 10, 40000));
    if (i % 3 === 0) room.resize(0); else if (i % 3 === 1) room.resize(100); else room.resize(1e5);
    const plain = new Uint8Array(1e5);
    const plainly = after(new b.RandomBytesJob(0, plain, 0, 1e5));
    const moved = i % 2 ? structuredClone(plain, { transfer: [plain.buffer] }) : plain;
    if (i % 20 === 0) gc();
    assert.strictEqual(Buffer.from((await hashing)[1]).toString('hex'), expected);
    assert.strictEqual((await filling)[0], undefined);
    const bytes = new Uint8Array(room);
    assert(bytes.subarray(0, 10).every((x) => x === 0));
    if (i % 3) assert(bytes.subarray(10, 100).some((x) => x !== 0));
    await plainly;
    assert(moved.subarray(9e4).some((x) => x !== 0));
  }
  // Jobs that nobody keeps.
  let ended = 0;
  for (let i = 0; i < 3000; i++) {
    const j = new b.RandomBytesJob(0, Buffer.alloc(64), 0, 64);
    if (i % 3) { j.ondone = () => { ended++; }; j.run(); }
    if (i % 500 === 0) gc();
  }
  while (ended < 2000 - 1) await new Promise((r) => setTimeout(r, 5));

  // Threads: the digests of all of them at once, and primes that end with their thread.
  const answers = await Promise.all(Array.from({ length: 8 }, () => new Promise((resolve, reject) => {
    const w = new Worker(__filename, { workerData: { kind: 'names' } });
    w.on('message', resolve); w.on('error', reject);
  })));
  for (const a of answers) assert.deepStrictEqual(a, answers[0]);
  for (const sync of [true, false, true, false]) {
    const w = new Worker(__filename, { workerData: { kind: 'prime', sync } });
    await new Promise((r) => w.once('message', r));
    await new Promise((r) => setTimeout(r, 30));
    const begun = Date.now();
    await w.terminate();
    assert(Date.now() - begun < 20000, `the prime went on for ${Date.now() - begun} ms`);
  }

  // The secure heap.
  const child = spawnSync(process.execPath, ['--secure-heap=1048576', '--expose-internals', '--expose-gc', __filename, 'secure'], { encoding: 'utf8' });
  assert.match(child.stdout, /secure ok string/, child.stderr);

  // Memory.
  const round = async () => {
    for (let i = 0; i < 20000; i++) {
      crypto.createHash('sha256').update('x').digest('hex');
      crypto.createHmac('sha256', 'key').update('x').digest();
      crypto.hash('md5', 'x');
      crypto.randomBytes(100);
      new b.HashJob(1, 'sha512', data).run();
      new b.HmacJob(1, 0, 'sha1', secret, data).run();
      try { crypto.createHash('nope'); } catch {}
      if (i % 100 === 0) { crypto.generatePrimeSync(16); crypto.checkPrimeSync(7n); b.secureBuffer(1000); await after(new b.HashJob(0, 'sha1', data)); }
      if (i % 2000 === 0) { gc(); await new Promise(setImmediate); }
    }
    gc();
    await new Promise((r) => setTimeout(r, 20));
    gc();
    return process.memoryUsage().rss;
  };
  await round(); await round();
  const before = await round();
  await round();
  const grown = (await round()) - before;
  assert(grown < 12e6, `grew by ${grown} bytes`);
  console.log('crypto hash misuse: ok');
})();
