'use strict';
// Flags: --expose-internals --expose-gc
// What is over a stream (an HTTP/2 session, a TLS connection, an HTTP parser) and goes after it, in a worker that is being
// terminated: the stream tells nobody that it goes then, as no JavaScript may run.
const { Worker, isMainThread, workerData } = require('worker_threads');

const make = {
  http2() {
    const { internalBinding } = require('internal/test/binding');
    const { JSStream } = internalBinding('js_stream');
    const { Http2Session } = internalBinding('http2');
    require('http2');
    return () => { const session = new Http2Session(1); session.consume(new JSStream()); };
  },
  tls() {
    const { internalBinding } = require('internal/test/binding');
    const { JSStream } = internalBinding('js_stream');
    const { wrap } = internalBinding('tls_wrap');
    const { context } = require('tls').createSecureContext();
    return () => { wrap(new JSStream(), context, false, false); };
  },
  parser() {
    const { internalBinding } = require('internal/test/binding');
    const { JSStream } = internalBinding('js_stream');
    const { HTTPParser } = internalBinding('http_parser');
    return () => { const parser = new HTTPParser(); parser.initialize(HTTPParser.REQUEST, {}); parser.consume(new JSStream()); };
  },
};

async function main() {
  for (const over of Object.keys(make)) {
    for (let i = 0; i < 25; i++) {
      const worker = new Worker(__filename, { workerData: over });
      await new Promise((resolve, reject) => { worker.once('message', resolve); worker.once('error', reject); });
      await new Promise((resolve) => setTimeout(resolve, i));
      await worker.terminate();
    }
  }
  console.log('stream under misuse: ok');
}

if (isMainThread) {
  main().catch((e) => { console.error(e); process.exit(1); });
} else {
  const one = make[workerData]();
  one();
  require('worker_threads').parentPort.postMessage('begun');
  // Garbage all the time, which is finalized between turns of the loop and after the last.
  (function round() {
    for (let i = 0; i < 200; i++) one();
    globalThis.gc();
    setImmediate(round);
  })();
}
