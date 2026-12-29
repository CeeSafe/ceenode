'use strict';
// The zlib binding misused: the calls where Node stops the process (arguments of the wrong kinds or out of range, a
// handle used before init, after close or while a write runs), getters that close, write or detach while a write's
// arguments are read, output buffers detached or shrunk under a write on the pool, writes started from a write's
// callback, throwing callbacks, handles dropped with writes running, workers torn down mid-write, and memory over many
// rounds. Run with --expose-internals --expose-gc. Prints "zlib misuse: ok".
const assert = require('assert');
const zlib = require('zlib');
const { internalBinding } = require('internal/test/binding');
const { Worker, isMainThread, workerData } = require('worker_threads');
const { Zlib, BrotliEncoder, BrotliDecoder, ZstdCompress, ZstdDecompress, crc32 } = internalBinding('zlib');
const c = zlib.constants;

const text = Buffer.from('The quick brown fox jumps over the lazy dog. '.repeat(400));

function zlibHandle(mode = c.DEFLATE, callback = () => {}, onerror) {
  const handle = new Zlib(mode);
  handle.state = new Uint32Array(2);
  if (onerror) handle.onerror = onerror;
  handle.init(15, 6, 8, 0, handle.state, callback, undefined);
  return handle;
}
const brotliParams = () => new Uint32Array(c.BROTLI_PARAM_LARGE_WINDOW + 10).fill(0xffffffff);

function deflateWith(handle, input) {
  const out = Buffer.alloc(input.length + 1024);
  handle.writeSync(c.Z_FINISH, input, 0, input.length, out, 0, out.length);
  return out.subarray(0, out.length - handle.state[0]);
}

const invalidState = { code: 'ERR_INVALID_STATE' };
const outOfRange = { code: 'ERR_OUT_OF_RANGE' };
const badType = { code: 'ERR_INVALID_ARG_TYPE' };

async function main() {
  // Constructors.
  assert.throws(() => new Zlib('1'), badType);
  // A mode Zlib does not know: its stream never starts, and a write reports Z_STREAM_ERROR.
  for (const mode of [0, 8, 12, -1]) {
    let reported;
    const odd = new Zlib(mode);
    odd.onerror = (message, errno, code) => { reported = code; };
    odd.init(15, 6, 8, 0, new Uint32Array(2), () => {}, undefined);
    odd.writeSync(c.Z_FINISH, text, 0, 10, Buffer.alloc(64), 0, 64);
    odd.reset();
    odd.params(1, 0);
    odd.close();
    assert.strictEqual(reported, 'Z_STREAM_ERROR');
  }
  assert.throws(() => new BrotliEncoder(1.5), badType);
  new BrotliEncoder(c.BROTLI_DECODE);
  new ZstdCompress('ignored');

  // Before init.
  {
    const h = new Zlib(c.DEFLATE);
    const out = Buffer.alloc(16);
    assert.throws(() => h.writeSync(c.Z_NO_FLUSH, null, 0, 0, out, 0, 16), invalidState);
    assert.throws(() => h.write(c.Z_NO_FLUSH, null, 0, 0, out, 0, 16), invalidState);
    assert.throws(() => h.close(), invalidState);
    for (const H of [BrotliEncoder, BrotliDecoder]) assert.throws(() => new H(c.BROTLI_ENCODE).close(), invalidState);
    assert.throws(() => new ZstdCompress().close(), invalidState);
    h.reset(); // reset and params before init: zlib's lazy start fails, and onerror is not a function
    h.params(1, 0);
    // An inflate started by a reset before init, which zlib takes for a valid start, then used and closed.
    const i = new Zlib(c.INFLATE);
    i.reset();
    i.params(1, 0);
    i.state = new Uint32Array(2);
    i.init(15, 6, 8, 0, i.state, () => {}, undefined);
    const deflated = deflateWith(zlibHandle(), text);
    const inflated = Buffer.alloc(text.length);
    i.writeSync(c.Z_FINISH, deflated, 0, deflated.length, inflated, 0, inflated.length);
    assert.deepStrictEqual(inflated, text);
    i.close();
  }

  // init's arguments.
  {
    const s = new Uint32Array(2);
    const f = () => {};
    const make = () => new Zlib(c.DEFLATE);
    assert.throws(() => make().init(15, 6, 8, 0, s, f), badType);
    assert.throws(() => make().init(16, 6, 8, 0, s, f, undefined), outOfRange);
    assert.throws(() => make().init(0, 6, 8, 0, s, f, undefined), outOfRange);
    new Zlib(c.INFLATE).init(0, 6, 8, 0, s, f, undefined);
    assert.throws(() => make().init(15, 10, 8, 0, s, f, undefined), outOfRange);
    assert.throws(() => make().init(15, 6, 0, 0, s, f, undefined), outOfRange);
    assert.throws(() => make().init(15, 6, 8, 5, s, f, undefined), outOfRange);
    assert.throws(() => make().init(15, 6, 8, 0, new Uint32Array(1), f, undefined), badType);
    assert.throws(() => make().init(15, 6, 8, 0, new Int32Array(2), f, undefined), badType);
    assert.throws(() => make().init(15, 6, 8, 0, s, null, undefined), badType);
    assert.throws(() => new BrotliEncoder(c.BROTLI_ENCODE).init(brotliParams(), s), badType);
    assert.throws(() => new BrotliEncoder(c.BROTLI_ENCODE).init([], s, f), badType);
    assert.throws(() => new BrotliEncoder(c.BROTLI_ENCODE).init(brotliParams(), [0, 0], f), badType);
    assert.throws(() => new ZstdCompress().init(new Uint32Array(0), -1, s, f), { code: 'ERR_INVALID_ARG_VALUE' });
    assert.throws(() => new ZstdCompress().init(new Uint32Array(0), undefined, s, f, {}), badType);
    assert.throws(() => new ZstdCompress().init([], undefined, s, f), badType);
    assert.throws(() => new ZstdCompress().init(new Uint32Array(0), undefined, s), badType);
    new ZstdCompress().init(new Uint32Array(0), Infinity, s, f);
    new ZstdCompress().init(new Uint32Array(0), NaN, s, f, undefined);
    // A dictionary of any view, and one detached by a getter of an earlier argument.
    const dictionary = new Float64Array([1, 2, 3]);
    new Zlib(c.DEFLATE).init(15, 6, 8, 0, s, f, new DataView(dictionary.buffer));
    const detached = new Uint8Array(64);
    new Zlib(c.DEFLATE).init({ valueOf() { detached.buffer.transfer(); return 15; } }, 6, 8, 0, s, f, detached);
    // A parameter Brotli refuses: onerror, then a throw.
    const params = new Uint32Array(100).fill(0xffffffff);
    params[99] = 1; // a parameter Brotli does not know
    const e = new BrotliEncoder(c.BROTLI_ENCODE);
    let reported;
    e.onerror = (message, errno, code) => { reported = [message, errno, code]; };
    assert.throws(() => e.init(params, s, f), { code: 'ERR_ZLIB_INITIALIZATION_FAILED', message: 'Initialization failed' });
    assert.deepStrictEqual(reported, ['Setting parameter failed', -1, 'ERR_BROTLI_PARAM_SET_FAILED']);
    const z = new ZstdCompress();
    reported = undefined;
    z.onerror = (message, errno, code) => { reported = [message, errno, code]; };
    const zparams = new Uint32Array(c.ZSTD_c_compressionLevel + 1).fill(0xffffffff);
    zparams[c.ZSTD_c_compressionLevel] = 0x7fffffff;
    z.init(zparams, undefined, s, f); // zstd clamps the level
    const bad = new Uint32Array(400).fill(0xffffffff);
    bad[399] = 1;
    assert.throws(() => z.init(bad, undefined, s, f), { code: 'ERR_ZLIB_INITIALIZATION_FAILED', message: 'Setting parameter failed' });
    assert.deepStrictEqual(reported, ['Setting parameter failed', -1, 'ERR_ZSTD_PARAM_SET_FAILED']);
  }

  // write's arguments.
  {
    const h = zlibHandle();
    const out = Buffer.alloc(64);
    assert.throws(() => h.writeSync(c.Z_NO_FLUSH, null, 0, 0, out, 0), badType);
    assert.throws(() => h.writeSync(undefined, null, 0, 0, out, 0, 64), badType);
    assert.throws(() => h.writeSync(6, null, 0, 0, out, 0, 64), outOfRange);
    assert.throws(() => h.writeSync(-1, null, 0, 0, out, 0, 64), outOfRange);
    assert.throws(() => h.writeSync(0, {}, 0, 0, out, 0, 64), badType);
    assert.throws(() => h.writeSync(0, 'abc', 0, 3, out, 0, 64), badType);
    assert.throws(() => h.writeSync(0, null, 0, 0, [], 0, 64), badType);
    assert.throws(() => h.writeSync(0, text, 1, text.length, out, 0, 64), outOfRange);
    assert.throws(() => h.writeSync(0, text, 2 ** 32 - 1, 2, out, 0, 64), outOfRange);
    assert.throws(() => h.writeSync(0, null, 0, 0, out, 1, 64), outOfRange);
    assert.throws(() => h.write(0, null, 0, 0, out, 65, 0), outOfRange);
    // Views of any kind, at their offsets.
    const wide = new Float64Array(8);
    const view = new DataView(new ArrayBuffer(64), 8, 32);
    h.writeSync(c.Z_NO_FLUSH, wide, 0, 64, view, 0, 32);
    h.writeSync(c.Z_SYNC_FLUSH, new Uint16Array(text.buffer, text.byteOffset, 100), 0, 200, new BigInt64Array(16), 8, 120);
    // A getter that closes the handle, one that writes on it, and one that detaches the output.
    assert.throws(() => h.writeSync({ valueOf() { h.close(); return 0; } }, null, 0, 0, out, 0, 64), invalidState);
    const g = zlibHandle();
    let nested = false;
    g.writeSync(0, text, { valueOf() { g.writeSync(0, text, 0, 10, Buffer.alloc(64), 0, 64); nested = true; return 0; } }, 10, out, 0, 64);
    assert(nested);
    const small = new Uint8Array(64);
    assert.throws(() => g.writeSync(0, null, 0, 0, small, 0, { valueOf() { small.buffer.transfer(); return 64; } }), outOfRange);
    const r = new ArrayBuffer(64, { maxByteLength: 128 });
    assert.throws(() => g.writeSync(0, null, 0, 0, new Uint8Array(r), 0, { valueOf() { r.resize(8); return 64; } }), outOfRange);
    // Wrong receivers, and one class's methods on another's handle.
    assert.throws(() => Zlib.prototype.writeSync.call({}, 0, null, 0, 0, out, 0, 64));
    assert.throws(() => Zlib.prototype.close.call(Object.create(Zlib.prototype)));
    BrotliEncoder.prototype.params.call(g, 1, 0);
    const b = new BrotliEncoder(c.BROTLI_ENCODE);
    b.init(brotliParams(), new Uint32Array(2), () => {});
    Zlib.prototype.params.call(b, 1, 0);
  }

  // crc32's arguments.
  assert.throws(() => crc32('abc'), badType);
  assert.throws(() => crc32('abc', -1), badType);
  assert.throws(() => crc32('abc', 1.5), badType);
  assert.throws(() => crc32('abc', -0), badType);
  assert.throws(() => crc32({}, 0), badType);
  assert.throws(() => crc32(new ArrayBuffer(4), 0), badType);
  assert.strictEqual(crc32(new DataView(text.buffer, text.byteOffset, 9), 0), crc32(text.subarray(0, 9), 0));
  assert.strictEqual(crc32(new Float32Array(0), 7), 7);
  assert.strictEqual(crc32('\u{1F600}', 0), crc32(Buffer.from('\u{1F600}'), 0));

  // While a write is on the pool: everything but close refuses, close waits for it, and its callback still runs.
  await new Promise((resolve) => {
    const out = Buffer.alloc(text.length + 1024);
    const h = zlibHandle(c.DEFLATE, () => {
      assert.throws(() => h.writeSync(0, null, 0, 0, out, 0, 1), invalidState);
      resolve();
    });
    h.write(c.Z_FINISH, text, 0, text.length, out, 0, out.length);
    assert.throws(() => h.write(0, null, 0, 0, out, 0, 1), invalidState);
    assert.throws(() => h.writeSync(0, null, 0, 0, out, 0, 1), invalidState);
    assert.throws(() => h.params(1, 0), invalidState);
    assert.throws(() => h.reset(), invalidState);
    assert.throws(() => h.init(15, 6, 8, 0, h.state, () => {}, undefined), invalidState);
    h.close();
    h.close();
  });

  // Output buffers detached or shrunk under a write on the pool: onerror, and no callback.
  for (const spoil of [(u8) => u8.buffer.transfer(), (u8) => u8.buffer.resize(4)]) {
    await new Promise((resolve) => {
      const buffer = new ArrayBuffer(text.length + 1024, { maxByteLength: text.length + 1024 });
      const out = new Uint8Array(buffer);
      const h = zlibHandle(c.DEFLATE, () => assert.fail('callback after the output went'), (message, errno, code) => {
        assert.strictEqual(code, 'ERR_INVALID_STATE');
        resolve();
      });
      h.write(c.Z_FINISH, text, 0, text.length, out, 0, out.length);
      spoil(out);
    });
  }

  // Writes started from the write callback, in chunks, then the whole inflated back.
  {
    const chunks = [];
    const out = Buffer.alloc(97);
    let at = 0;
    await new Promise((resolve) => {
      const h = zlibHandle(c.GZIP, () => {
        chunks.push(Buffer.from(out.subarray(0, out.length - h.state[0])));
        const left = h.state[1];
        if (left > 0 || h.state[0] === 0) {
          const from = at - left;
          return h.write(at >= text.length ? c.Z_FINISH : c.Z_NO_FLUSH, text, from, left, out, 0, out.length);
        }
        if (at < text.length) {
          const length = Math.min(333, text.length - at);
          at += length;
          return h.write(at >= text.length ? c.Z_FINISH : c.Z_NO_FLUSH, text, at - length, length, out, 0, out.length);
        }
        h.close();
        resolve();
      });
      at = 333;
      h.write(c.Z_NO_FLUSH, text, 0, 333, out, 0, out.length);
    });
    assert.deepStrictEqual(zlib.gunzipSync(Buffer.concat(chunks)), text);
  }

  // Throwing callbacks: the exception is the process's, and the handle stays usable.
  for (const where of ['callback', 'onerror']) {
    await new Promise((resolve) => {
      process.once('uncaughtException', (e) => {
        assert.strictEqual(e.message, where);
        setImmediate(resolve);
      });
      const out = Buffer.alloc(64);
      const h = zlibHandle(c.INFLATE, () => { throw new Error('callback'); }, () => { throw new Error('onerror'); });
      if (where === 'callback') h.write(c.Z_NO_FLUSH, deflateWith(zlibHandle(), text), 0, 10, out, 0, 64);
      else h.write(c.Z_NO_FLUSH, text, 0, 10, out, 0, 64);
    });
  }

  // Each kind of handle dropped: idle, initialised, closed, and with a write on the pool.
  {
    let callbacks = 0;
    for (let i = 0; i < 300; i++) {
      new Zlib(c.DEFLATE);
      zlibHandle(c.UNZIP);
      zlibHandle().close();
      const big = Buffer.alloc(1 << 16, i);
      zlibHandle(c.DEFLATE, () => callbacks++).write(c.Z_FINISH, big, 0, big.length, Buffer.alloc(1 << 17), 0, 1 << 17);
      const b = new BrotliEncoder(c.BROTLI_ENCODE);
      b.init(brotliParams(), new Uint32Array(2), () => callbacks++);
      b.write(c.BROTLI_OPERATION_FINISH, big, 0, big.length, Buffer.alloc(1 << 17), 0, 1 << 17);
      const z = new ZstdDecompress();
      z.init(new Uint32Array(0), undefined, new Uint32Array(2), () => {});
    }
    // However long a busy machine takes for them.
    for (let i = 0; i < 300 && (i < 2 || callbacks < 600); i++) {
      globalThis.gc();
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    assert.strictEqual(callbacks, 600);
  }

  // Workers torn down with writes on the pool.
  for (let i = 0; i < 12; i++) {
    const worker = new Worker(__filename, { workerData: i });
    await new Promise((resolve) => worker.once('message', resolve));
    await worker.terminate();
  }

  // Memory: many handles of each kind, written sync and async, closed or dropped.
  const round = async () => {
    for (let i = 0; i < 40; i++) {
      const compressed = zlib.deflateSync(text);
      assert.strictEqual(zlib.inflateSync(compressed).length, text.length);
      zlib.brotliDecompressSync(zlib.brotliCompressSync(text.subarray(0, 2000)));
      zlib.zstdDecompressSync(zlib.zstdCompressSync(text));
      await new Promise((resolve) => zlib.gzip(text, (e, data) => zlib.gunzip(data, resolve)));
      zlibHandle(c.GUNZIP);
    }
    globalThis.gc();
  };
  for (let i = 0; i < 5; i++) await round();
  const before = process.memoryUsage.rss();
  for (let i = 0; i < 40; i++) await round();
  const grew = process.memoryUsage.rss() - before;
  assert(grew < 48 * 1024 * 1024, `rss grew by ${grew}`);

  console.log('zlib misuse: ok');
}

if (isMainThread) {
  main().catch((e) => { console.error(e); process.exit(1); });
} else {
  // Writes on the pool, of every kind, while the worker goes.
  const big = Buffer.alloc(1 << 20, workerData);
  for (let i = 0; i < 8; i++) {
    zlibHandle(c.DEFLATE).write(c.Z_FINISH, big, 0, big.length, Buffer.alloc(1 << 21), 0, 1 << 21);
    const b = new BrotliEncoder(c.BROTLI_ENCODE);
    b.init(brotliParams(), new Uint32Array(2), () => {});
    b.write(c.BROTLI_OPERATION_FINISH, big, 0, big.length, Buffer.alloc(1 << 21), 0, 1 << 21);
    const z = new ZstdCompress();
    z.init(new Uint32Array(0), undefined, new Uint32Array(2), () => {});
    z.write(c.ZSTD_e_end, big, 0, big.length, Buffer.alloc(1 << 21), 0, 1 << 21);
  }
  zlib.gzip(big, () => {});
  require('worker_threads').parentPort.postMessage('started');
}
