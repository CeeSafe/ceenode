'use strict';
// internalBinding('http_parser') as Node gives it: the binding's shape, every callback of a parse with its arguments
// over requests, responses, errors, lenient flags, inputs split anywhere, pauses and exceptions; ConnectionsList; the
// async_hooks events of a parser; and HTTP servers on TCP and on a pipe, whose sockets the parser consumes. Run with
// --expose-internals.
const { internalBinding } = require('internal/test/binding');
const async_hooks = require('async_hooks');
const http = require('http');
const net = require('net');
const path = require('path');
const os = require('os');
const b = internalBinding('http_parser');
const { HTTPParser, ConnectionsList } = b;
const out = (...a) => console.log(...a);
const desc = (o, k) => {
  const x = Object.getOwnPropertyDescriptor(o, k);
  return `${'value' in x ? typeof x.value : 'accessor'}${x.writable ? 'w' : ''}${x.enumerable ? 'e' : ''}${x.configurable ? 'c' : ''}`;
};
const attempt = (f) => {
  try { return show(f()); } catch (e) { return `threw ${e && e.constructor && e.constructor.name} ${e && e.message}`; }
};
// After a parse error, llhttp keeps the position of the error in the input it had then, and a pause has none: what an
// execute reports as bytesParsed then is a distance from another buffer, so it is not shown.
let stale = false;
function show(v) {
  if (v instanceof Error) {
    return `Error(${v.message} code=${v.code} reason=${JSON.stringify(v.reason)} bytesParsed=${stale || v.code === 'HPE_PAUSED' ? '?' : v.bytesParsed} ` +
      `keys=${Object.keys(v).join(',')})`;
  }
  if (Buffer.isBuffer(v)) return `Buffer(${JSON.stringify(v.toString('latin1'))})`;
  if (typeof v === 'string') return JSON.stringify(v);
  return String(v);
}

// The shape.
out('keys', Reflect.ownKeys(b).map((k) => `${String(k)}:${desc(b, k)}`).join(' '));
out('HTTPParser', HTTPParser.name, HTTPParser.length, Reflect.ownKeys(HTTPParser)
  .filter((k) => !['arguments', 'caller', 'length', 'name', 'prototype'].includes(k))
  .map((k) => `${String(k)}=${HTTPParser[k]}:${desc(HTTPParser, k)}`).join(' '));
out('prototype', Reflect.ownKeys(HTTPParser.prototype).map((k) => `${String(k)}:${desc(HTTPParser.prototype, k)}`).join(' '));
out('functions', Reflect.ownKeys(HTTPParser.prototype).map((k) => `${HTTPParser.prototype[k].name}/${HTTPParser.prototype[k].length}`).join(' '));
out('ConnectionsList', ConnectionsList.name, ConnectionsList.length,
  Reflect.ownKeys(ConnectionsList.prototype).map((k) => `${String(k)}:${desc(ConnectionsList.prototype, k)}`).join(' '),
  Object.getPrototypeOf(ConnectionsList.prototype) === Object.prototype);
out('methods', b.methods.length, b.methods.join(','));
out('allMethods', b.allMethods.length, b.allMethods.join(','));
out('instance', Reflect.ownKeys(new HTTPParser()).length, Reflect.ownKeys(new ConnectionsList()).length,
  Object.isExtensible(new HTTPParser()));

// A parse, with every callback logged.
function parser(type, options = {}) {
  const p = new HTTPParser();
  const log = [];
  p.log = log;
  p[HTTPParser.kOnMessageBegin] = function() {
    log.push(`begin this=${this === p}${options.bufferIn === 'begin' ? ` current=${show(p.getCurrentBuffer())}` : ''}`);
    if (options.throwIn === 'begin') throw new Error('in begin');
    if (options.pauseIn === 'begin') p.pause();
  };
  p[HTTPParser.kOnHeaders] = function(headers, url) {
    log.push(`headers ${JSON.stringify(headers)} ${JSON.stringify(url)} this=${this === p}`);
    if (options.throwIn === 'headers') throw new Error('in headers');
  };
  p[HTTPParser.kOnHeadersComplete] = function(...args) {
    log.push(`headersComplete ${args.length} ${JSON.stringify(args)}${options.bufferIn === 'headersComplete' ? ` current=${show(p.getCurrentBuffer())}` : ''}`);
    if (options.throwIn === 'headersComplete') throw new Error('in headersComplete');
    if (options.pauseIn === 'headersComplete') p.pause();
    return options.headersReturn;
  };
  p[HTTPParser.kOnBody] = function(chunk) {
    log.push(`body ${show(chunk)} ${chunk.constructor.name}${options.bufferIn === 'body' ? ` current=${show(p.getCurrentBuffer())}` : ''}`);
    if (options.throwIn === 'body') throw new Error('in body');
    if (options.pauseIn === 'body') p.pause();
  };
  p[HTTPParser.kOnMessageComplete] = function() {
    log.push(`complete this=${this === p}`);
    if (options.throwIn === 'complete') throw new Error('in complete');
    if (options.pauseIn === 'complete') p.pause();
  };
  p[HTTPParser.kOnExecute] = () => log.push('execute?');
  const args = [type, {}];
  if ('maxHeaderSize' in options) args.push(options.maxHeaderSize);
  if ('lenient' in options) { if (args.length === 2) args.push(0); args.push(options.lenient); }
  p.initialize(...args);
  return p;
}

function run(name, type, chunks, options = {}) {
  const p = parser(type, options);
  const results = [];
  let failed = false;
  for (const chunk of chunks) {
    const input = typeof chunk === 'string' ? Buffer.from(chunk, 'latin1') : chunk;
    stale = failed;
    let result;
    try { result = p.execute(input); } catch (e) { result = e; failed = true; }
    if (result instanceof Error && !(result.code === 'HPE_PAUSED' && options.resumeAfter)) failed = true;
    results.push(result instanceof Error && !('bytesParsed' in result) ? `threw ${result.message}` : show(result));
    if (options.resumeAfter) p.resume();
  }
  stale = failed;
  if (!options.noFinish) results.push(`finish:${attempt(() => p.finish())}`);
  stale = false;
  out('run', name, '|', p.log.join(' ; '), '|', results.join(' '));
  return p;
}
const bytes = (s) => [...s];
const req = (s) => s.replace(/\n/g, '\r\n');
const R = HTTPParser.REQUEST;
const S = HTTPParser.RESPONSE;

// Requests.
const get = req('GET /path?q=1 HTTP/1.1\nHost: example.com\nAccept: */*\n\n');
run('get', R, [get]);
run('get bytes', R, bytes(get));
run('get halves', R, [get.slice(0, 7), get.slice(7, 20), get.slice(20)]);
const post = req('POST /p HTTP/1.1\nContent-Length: 5\nContent-Type: text/plain\n\nhello');
run('post', R, [post]);
run('post bytes', R, bytes(post));
const chunked = req('POST /c HTTP/1.1\nTransfer-Encoding: chunked\n\n5;ext=1;b="x"\nhello\n6\n world\n0\nTrailer-A: x\nTrailer-B:  y  \n\n');
run('chunked', R, [chunked]);
run('chunked bytes', R, bytes(chunked));
run('trim', R, [req('GET / HTTP/1.1\nA:   spaced \t \nB:\nC:\t\tx\t\nD: a  b\n\n')]);
const many = 'GET /many HTTP/1.1\r\n' + Array.from({ length: 70 }, (_, i) => `H${i}: v${i}\r\n`).join('') + '\r\n';
run('many headers', R, [many]);
run('many headers split', R, [many.slice(0, 300), many.slice(300, 700), many.slice(700)]);
const longUrl = 'GET /' + 'u'.repeat(300) + ' HTTP/1.1\r\n' + Array.from({ length: 40 }, (_, i) => `X-${i}: ${i}\r\n`).join('') + '\r\n';
run('long url flushed', R, [longUrl.slice(0, 100), longUrl.slice(100)]);
run('http/1.0', R, [req('GET / HTTP/1.0\n\n')]);
run('http/1.0 keep-alive', R, [req('GET / HTTP/1.0\nConnection: keep-alive\n\n')]);
run('connection close', R, [req('GET / HTTP/1.1\nConnection: close\n\n')]);
run('upgrade', R, [req('GET /ws HTTP/1.1\nConnection: Upgrade\nUpgrade: websocket\n\n') + 'rest of it']);
run('upgrade then more', R, [req('GET /ws HTTP/1.1\nConnection: Upgrade\nUpgrade: websocket\n\n'), 'more']);
run('connect', R, [req('CONNECT example.com:443 HTTP/1.1\nHost: example.com:443\n\n') + 'tunnel']);
run('pipelined', R, [req('GET /1 HTTP/1.1\n\nGET /2 HTTP/1.1\nX: y\n\nPOST /3 HTTP/1.1\nContent-Length: 1\n\nz')]);
run('every method', R, [b.methods.filter((m) => m !== 'CONNECT').map((m) => `${m} /${m} HTTP/1.1\r\n\r\n`).join('')]);
run('rtsp methods', R, [b.allMethods.filter((m) => !b.methods.includes(m) && m !== 'PRI').map((m) => `${m} /${m} HTTP/1.1\r\n\r\n`).join('')]);
run('absolute url', R, [req('GET http://user:pw@host:8080/a/b?c=d#e HTTP/1.1\n\n')]);
run('asterisk', R, [req('OPTIONS * HTTP/1.1\n\n')]);
run('latin1 header', R, [Buffer.concat([Buffer.from('GET / HTTP/1.1\r\nX: '), Buffer.from([0xe9, 0xff, 0x80]), Buffer.from('\r\n\r\n')])]);
run('view input', R, [new Uint8Array(Buffer.from(get)), Buffer.from('xx' + get).subarray(2)]);

// Errors.
run('bad method', R, [req('XYZ / HTTP/1.1\n\n')]);
run('bad header token', R, [req('GET / HTTP/1.1\nBad Header: x\n\n')]);
run('bad version', R, [req('GET / HTTP/2.5\n\n')]);
run('lenient version', R, [req('GET / HTTP/2.5\n\n')], { lenient: HTTPParser.kLenientVersion });
run('cl and te', R, [req('POST / HTTP/1.1\nContent-Length: 3\nTransfer-Encoding: chunked\n\n0\n\n')]);
run('cl and te lenient', R, [req('POST / HTTP/1.1\nContent-Length: 3\nTransfer-Encoding: chunked\n\n0\n\n')],
  { lenient: HTTPParser.kLenientChunkedLength });
run('bad cl', R, [req('POST / HTTP/1.1\nContent-Length: abc\n\n')]);
run('two cl', R, [req('POST / HTTP/1.1\nContent-Length: 1\nContent-Length: 2\n\nab')]);
run('lf only', R, ['GET / HTTP/1.1\nHost: a\n\n']);
run('cr only', R, ['GET / HTTP/1.1\rHost: a\r\r']);
run('cr only lenient', R, ['GET / HTTP/1.1\rHost: a\r\r'], { lenient: HTTPParser.kLenientOptionalLFAfterCR });
run('bad chunk', R, [req('POST / HTTP/1.1\nTransfer-Encoding: chunked\n\nzz\n')]);
run('chunk no crlf', R, [req('POST / HTTP/1.1\nTransfer-Encoding: chunked\n\n1\nab')]);
run('chunk no crlf lenient', R, [req('POST / HTTP/1.1\nTransfer-Encoding: chunked\n\n1\nab0\n\n')],
  { lenient: HTTPParser.kLenientOptionalCRLFAfterChunk });
run('chunk spaces', R, [req('POST / HTTP/1.1\nTransfer-Encoding: chunked\n\n1  \na\n0\n\n')]);
run('chunk spaces lenient', R, [req('POST / HTTP/1.1\nTransfer-Encoding: chunked\n\n1  \na\n0\n\n')],
  { lenient: HTTPParser.kLenientSpacesAfterChunkSize });
run('chunk extensions overflow', R, ['POST / HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n1;' + 'e'.repeat(17000) + '\r\na\r\n0\r\n\r\n']);
run('chunk extensions at limit', R, ['POST / HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n1;' + 'e'.repeat(16384) + '\r\na\r\n0\r\n\r\n']);
run('chunk extensions split', R, ['POST / HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n1;', 'e'.repeat(9000), '=' + 'v'.repeat(9000), '\r\na\r\n0\r\n\r\n']);
run('te not chunked last', R, [req('POST / HTTP/1.1\nTransfer-Encoding: chunked, gzip\n\nab')]);
run('te not chunked lenient', R, [req('POST / HTTP/1.1\nTransfer-Encoding: chunked, gzip\n\nab')],
  { lenient: HTTPParser.kLenientTransferEncoding });
run('space in header name', R, [req('GET / HTTP/1.1\nA B: c\n\n')], { lenient: HTTPParser.kLenientHeaders });
run('data after close', R, [req('GET / HTTP/1.1\nConnection: close\n\nGET / HTTP/1.1\n\n')]);
run('data after close lenient', R, [req('GET / HTTP/1.1\nConnection: close\n\nGET / HTTP/1.1\n\n')],
  { lenient: HTTPParser.kLenientDataAfterClose });
run('keep-alive lenient', R, [req('GET / HTTP/1.1\nConnection: close\n\n')], { lenient: HTTPParser.kLenientKeepAlive });
run('lenient all', R, ['GET / HTTP/2.5\rA B: c\r\r'], { lenient: HTTPParser.kLenientAll });
run('cr before lf lenient', R, ['GET / HTTP/1.1\nHost: a\n\n'], { lenient: HTTPParser.kLenientOptionalCRBeforeLF });
run('nul in header', R, ['GET / HTTP/1.1\r\nA: b\0c\r\n\r\n']);
run('after error', R, [req('XYZ / HTTP/1.1\n\n'), get]);

// The header limit, its default (16 KiB, from --max-http-header-size), and its overflow.
const header = (n) => `GET / HTTP/1.1\r\nX: ${'a'.repeat(n)}\r\n\r\n`;
run('header 16000', R, [header(16000)]);
run('header 16400', R, [header(16400)]);
run('header 16400 max 0', R, [header(16400)], { maxHeaderSize: 0 });
run('header 30 max 40', R, [header(30)], { maxHeaderSize: 40 });
run('header 40 max 40', R, [header(40)], { maxHeaderSize: 40 });
run('header split max 40', R, [header(30).slice(0, 20), header(30).slice(20)], { maxHeaderSize: 40 });
run('url max 10', R, ['GET /' + 'x'.repeat(20) + ' HTTP/1.1\r\n\r\n'], { maxHeaderSize: 10 });
run('max fractional', R, [header(30)], { maxHeaderSize: 40.9 });
run('max negative', R, [header(30)], { maxHeaderSize: -1 });
run('max huge', R, [header(30)], { maxHeaderSize: 2 ** 60 });
run('max per message', R, [header(30) + header(30)], { maxHeaderSize: 50 });
run('chunk header counts', R, ['POST / HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n' + '1\r\na\r\n'.repeat(20) + '0\r\n' + 'T: x\r\n'.repeat(5) + '\r\n'], { maxHeaderSize: 40 });

// Responses.
run('response', S, [req('HTTP/1.1 200 OK\nContent-Length: 2\n\nhi')]);
run('response bytes', S, bytes(req('HTTP/1.1 404 Not Found\nContent-Length: 3\n\nnah')));
run('response no length', S, [req('HTTP/1.1 200 OK\n\nuntil'), ' the end']);
run('response 1.0', S, [req('HTTP/1.0 200 OK\n\nall of it')]);
run('response 204', S, [req('HTTP/1.1 204 No Content\n\n')]);
run('response 304', S, [req('HTTP/1.1 304 Not Modified\nContent-Length: 10\n\n')]);
run('response 100 then 200', S, [req('HTTP/1.1 100 Continue\n\nHTTP/1.1 200 OK\nContent-Length: 1\n\nx')]);
run('response 101', S, [req('HTTP/1.1 101 Switching Protocols\nUpgrade: websocket\nConnection: Upgrade\n\n') + 'frames']);
run('response no reason', S, [req('HTTP/1.1 200\nContent-Length: 0\n\n')]);
run('response empty reason', S, [req('HTTP/1.1 200 \nContent-Length: 0\n\n')]);
run('response odd reason', S, [Buffer.concat([Buffer.from('HTTP/1.1 299 '), Buffer.from([0xe9, 0x20, 0x41]), Buffer.from('\r\nContent-Length: 0\r\n\r\n')])]);
run('response chunked', S, [req('HTTP/1.1 200 OK\nTransfer-Encoding: chunked\n\n3\nabc\n0\n\n')]);
run('response bad status', S, [req('HTTP/1.1 2000 OK\n\n')]);
run('response many', S, ['HTTP/1.1 200 OK\r\n' + Array.from({ length: 40 }, (_, i) => `H${i}: ${i}\r\n`).join('') + 'Content-Length: 0\r\n\r\n']);
run('response skip body', S, [req('HTTP/1.1 200 OK\nContent-Length: 5\n\nhelloHTTP/1.1 200 OK\nContent-Length: 0\n\n')], { headersReturn: 1 });
run('response skip body 2', S, [req('HTTP/1.1 200 OK\nContent-Length: 5\n\nhello')], { headersReturn: 2 });
run('response headers return -1', S, [req('HTTP/1.1 200 OK\nContent-Length: 0\n\n')], { headersReturn: -1 });
run('response headers return string', S, [req('HTTP/1.1 200 OK\nContent-Length: 0\n\n')], { headersReturn: '1' });
run('response headers return object', S, [req('HTTP/1.1 200 OK\nContent-Length: 5\n\nhello')], { headersReturn: { valueOf() { return 1; } } });
run('response headers return throws', S, [req('HTTP/1.1 200 OK\nContent-Length: 0\n\n')], { headersReturn: { valueOf() { throw new Error('valueOf'); } } });
run('response headers return big', S, [req('HTTP/1.1 200 OK\nContent-Length: 0\n\n')], { headersReturn: 2 ** 32 + 1 });
run('response wrong type', S, [get]);
run('request wrong type', R, [req('HTTP/1.1 200 OK\n\n')]);

// finish() at every kind of end.
run('finish mid headers', R, ['GET / HTTP/1.1\r\nHost:']);
run('finish mid body', R, [req('POST / HTTP/1.1\nContent-Length: 5\n\nhe')]);
run('finish mid chunk', R, [req('POST / HTTP/1.1\nTransfer-Encoding: chunked\n\n5\nhe')]);
run('finish nothing', R, []);
run('finish twice', R, [req('HTTP/1.1 200 OK\n\nbody')], { noFinish: true }).finish();
{
  const p = parser(S);
  p.execute(Buffer.from(req('HTTP/1.1 200 OK\n\nbody')));
  out('finish results', show(p.finish()), show(p.finish()), show(p.execute(Buffer.from('more'))), p.log.join(' ; '));
  stale = false;
}

// Exceptions in callbacks, and pauses.
for (const where of ['begin', 'headers', 'headersComplete', 'body', 'complete']) {
  const input = where === 'headers' ? many : req('POST /x HTTP/1.1\nContent-Length: 2\n\nhiGET /y HTTP/1.1\n\n');
  const p = run(`throw in ${where}`, R, [input], { throwIn: where });
  stale = true;
  out(`after throw in ${where}`, attempt(() => p.execute(Buffer.from(get))), p.log.slice(-1).join(''));
  stale = false;
}
for (const where of ['begin', 'headersComplete', 'body', 'complete']) {
  const input = req('POST /x HTTP/1.1\nContent-Length: 2\n\nhiGET /y HTTP/1.1\n\n');
  run(`pause in ${where}`, R, [input, input], { pauseIn: where });
  run(`pause in ${where} resumed`, R, [input, input], { pauseIn: where, resumeAfter: true });
}
{
  const p = parser(R);
  p.pause();
  out('paused before', show(p.execute(Buffer.from(get))), p.log.join(' ; '));
  p.resume();
  out('resumed', show(p.execute(Buffer.from(get))), p.log.join(' ; '));
  p.resume();
  p.pause(); p.pause(); p.resume();
  out('pause pause resume', show(p.execute(Buffer.from(get))), p.log.length);
}
for (const where of ['begin', 'headersComplete', 'body']) run(`buffer in ${where}`, R, [post], { bufferIn: where });
{
  const p = parser(R);
  out('buffer outside', show(p.getCurrentBuffer()));
}

// Callbacks that are not functions, or missing.
{
  const p = new HTTPParser();
  p.initialize(R, {});
  out('no callbacks', show(p.execute(Buffer.from(post + get))), show(p.finish()));
  const q = new HTTPParser();
  q.initialize(R, {});
  q[HTTPParser.kOnHeadersComplete] = 'x';
  q[HTTPParser.kOnBody] = {};
  out('odd callbacks', show(q.execute(Buffer.from(post))));
  const r = new HTTPParser();
  r.initialize(R, {});
  const seen = [];
  r[HTTPParser.kOnHeaders] = (h, u) => seen.push(`headers ${h.length} ${u.length}`);
  out('only flush', show(r.execute(Buffer.from(many))), seen.join(','));
  const g = new HTTPParser();
  g.initialize(R, {});
  Object.defineProperty(g, HTTPParser.kOnBody, { get() { seen.push('getter'); return (c) => seen.push(`got ${c}`); } });
  out('getter callback', show(g.execute(Buffer.from(post))), seen.join(','));
}

// A parser used again, as the free list does: free, then initialize, with the other type.
{
  const p = parser(R);
  p.execute(Buffer.from(req('POST / HTTP/1.1\nContent-Length: 4\n\nab')));
  p.free();
  p.initialize(S, {});
  out('reused', show(p.execute(Buffer.from(req('HTTP/1.1 200 OK\nContent-Length: 1\n\nz')))), p.log.join(' ; '));
  p.initialize(R, {}, 0, HTTPParser.kLenientAll);
  out('reinitialized', show(p.execute(Buffer.from('GET / HTTP/2.5\r\n\r\n'))), p.log.slice(-2).join(' ; '));
  p.close();
  out('closed', attempt(() => p.execute(Buffer.from(get))), attempt(() => p.finish()), attempt(() => p.getCurrentBuffer()),
    attempt(() => p.pause()), attempt(() => p.remove()), attempt(() => p.free()), attempt(() => p.close()),
    attempt(() => p.initialize(R, {})), attempt(() => p.unconsume()), p.log.length);
}

// ConnectionsList.
{
  const list = new ConnectionsList();
  const names = new Map();
  const make = (name, type = R) => {
    const p = new HTTPParser();
    names.set(p, name);
    p.initialize(type, {}, 0, 0, list);
    return p;
  };
  // Idle parsers are in the order of their addresses: they are sorted by name here. Active ones are in the order
  // their messages began.
  const named = (a) => a.map((p) => names.get(p) || '?').join(',');
  const idle = (a) => a.filter((p) => !list.active().includes(p) && !(other && other.active().includes(p)));
  const all = (l) => [...idle(l.all()).map((p) => names.get(p)).sort(), ...l.all().filter((p) => !idle([p]).length).map((p) => names.get(p))].join(',');
  let other;
  const a = make('a');
  const c = make('c');
  const d = make('d', S);
  out('list', all(list), named(list.active()), idle(list.idle()).map((p) => names.get(p)).sort().join(','), named(list.expired(0, 0)));
  a.execute(Buffer.from(get));
  out('list after a', all(list), named(list.active()), idle(list.idle()).map((p) => names.get(p)).sort().join(','));
  c.execute(Buffer.from('GET / HTTP/1.1\r\n'));
  out('list after c begins', all(list), named(list.active()), idle(list.idle()).map((p) => names.get(p)).sort().join(','));
  const e = make('e');
  e.execute(Buffer.from(get));
  out('list after e', all(list), named(list.active()), idle(list.idle()).map((p) => names.get(p)).sort().join(','));
  c.remove();
  out('list after remove c', all(list), named(list.active()), idle(list.idle()).map((p) => names.get(p)).sort().join(','));
  c.remove();
  d.remove();
  d.close();
  out('list after close d', all(list), named(list.active()), idle(list.idle()).map((p) => names.get(p)).sort().join(','));
  const f = make('f');
  const h = make('h');
  h.execute(Buffer.from(get.slice(0, 10)));
  const start = Date.now();
  while (Date.now() - start < 200) { /* the clock moves on */ }
  out('expired 0 0', named(list.expired(0, 0)));
  out('expired 100 0', named(list.expired(100, 0)), named(list.active()));
  const g = make('g');
  g.execute(Buffer.from(get.slice(0, 10)));
  out('expired 10000 10000', named(list.expired(10000, 10000)), named(list.active()));
  out('expired 0 100', named(list.expired(0, 100)), named(list.active()), all(list));
  out('expired swap', named(list.expired(100000, 100)), named(list.active()));
  f.execute(Buffer.from(get.slice(0, 10)));
  out('list order', all(list), named(list.active()), idle(list.idle()).map((p) => names.get(p)).sort().join(','));
  out('list odd', attempt(() => named(list.expired(-1, 0))), attempt(() => named(list.expired(2 ** 32 + 5, 0))),
    attempt(() => named(list.expired(1.5, 0))));
  f.initialize(R, {}, 0, 0, list);
  out('list reinitialized', all(list), named(list.active()));
  f.initialize(R, {});
  out('list leaves', all(list), named(list.active()));
  other = new ConnectionsList();
  g.initialize(R, {}, 0, 0, other);
  out('list moved', all(list), all(other));
  g.initialize(R, {}, 0, 0, undefined);
  g.initialize(R, {}, 0, 0, null);
  out('list nullish', all(list), all(other));
}

// async_hooks: what a parser's async resource does.
{
  const events = [];
  const ids = new Map();
  const id = (n) => (ids.has(n) ? ids.get(n) : (ids.set(n, `#${ids.size}`), ids.get(n)));
  const resources = [{ name: 'first' }, { name: 'second' }];
  const hook = async_hooks.createHook({
    init(asyncId, type, trigger, resource) {
      if (type.startsWith('HTTP')) events.push(`init ${id(asyncId)} ${type} ${resources.indexOf(resource)} ${trigger === async_hooks.executionAsyncId()}`);
    },
    before(asyncId) { if (ids.has(asyncId)) events.push(`before ${id(asyncId)}`); },
    after(asyncId) { if (ids.has(asyncId)) events.push(`after ${id(asyncId)}`); },
    destroy(asyncId) { if (ids.has(asyncId)) events.push(`destroy ${id(asyncId)}`); },
  }).enable();
  const p = new HTTPParser();
  p[HTTPParser.kOnMessageBegin] = () => { events.push(`begin in ${id(async_hooks.executionAsyncId())} ${async_hooks.executionAsyncResource() === resources[0]}`); };
  p[HTTPParser.kOnHeadersComplete] = () => { events.push(`headersComplete in ${id(async_hooks.executionAsyncId())}`); };
  p[HTTPParser.kOnHeaders] = () => { events.push(`headers in ${id(async_hooks.executionAsyncId())}`); };
  p[HTTPParser.kOnBody] = () => { events.push(`body in ${id(async_hooks.executionAsyncId())} ${async_hooks.triggerAsyncId() === async_hooks.executionAsyncId()}`); };
  p[HTTPParser.kOnMessageComplete] = () => { events.push(`complete in ${id(async_hooks.executionAsyncId())}`); };
  p.initialize(R, resources[0]);
  p.execute(Buffer.from(req('POST / HTTP/1.1\nContent-Length: 2\n\nhi') + many));
  p.free();
  p.initialize(S, resources[1]);
  p.execute(Buffer.from(req('HTTP/1.1 200 OK\nContent-Length: 1\n\nx')));
  p.initialize(R, resources[0]);
  p.close();
  const q = new HTTPParser();
  q.initialize(R, resources[1]);
  q.free();
  q.free();
  setImmediate(() => {
    hook.disable();
    out('async_hooks', events.join(' ; '));
    servers();
  });
}

// HTTP servers, whose sockets' handles the parser consumes, with requests sent raw.
function exchange(listen, connect, requests, done) {
  const seen = [];
  const server = http.createServer({ requireHostHeader: false }, (request, response) => {
    const chunks = [];
    process.nextTick(() => seen.push(`tick after request ${request.url}`));
    Promise.resolve().then(() => seen.push(`microtask after request ${request.url}`));
    request.on('data', (c) => { chunks.push(c); seen.push(`data ${request.url} ${c.length}`); });
    request.on('end', () => {
      seen.push(`request ${request.method} ${request.url} ${request.httpVersion} ${JSON.stringify(request.rawHeaders)} ` +
        `${JSON.stringify(Buffer.concat(chunks).toString('latin1'))} trailers=${JSON.stringify(request.rawTrailers)}`);
      response.setHeader('X-Url', request.url);
      response.end(`you sent ${request.url}`);
    });
  });
  server.on('upgrade', (request, socket, head) => {
    seen.push(`upgrade ${request.url} head=${JSON.stringify(head.toString())}`);
    socket.on('data', (d) => {
      seen.push(`upgraded data ${JSON.stringify(d.toString())}`);
      socket.end('bye');
    });
  });
  server.on('clientError', (error, socket) => {
    seen.push(`clientError ${error.code} ${error.reason} ${error.bytesParsed} ${JSON.stringify(error.rawPacket && error.rawPacket.toString('latin1'))}`);
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
  });
  server.listen(listen, () => {
    const socket = net.connect(connect(server));
    let received = '';
    socket.on('data', (d) => { received += d.toString('latin1'); });
    socket.on('end', () => {
      server.close();
      const responses = received.replace(/Date: [^\r]*\r\n/g, '').split('\r\n');
      done(seen, responses);
    });
    (function send(i) {
      if (i === requests.length) return;
      socket.write(requests[i], () => setTimeout(() => send(i + 1), 20));
    })(0);
  });
}

function servers() {
  const requests = [
    req('GET /one HTTP/1.1\nHost: h\n\n'),
    req('POST /two HTTP/1.1\nHost: h\nContent-Length: 5\n\nhello'),
    req('POST /three HTTP/1.1\nHost: h\nTransfer-Encoding: chunked\n\n3\nabc\n0\nT: v\n\n') + req('GET /four HTTP/1.1\nHost: h\n\n'),
    'GET /' + 'five'.repeat(10) + ' HTTP/1.1\r\n' + Array.from({ length: 40 }, (_, i) => `X-${i}: ${i}\r\n`).join('') + 'Content-Length: 2\r\n\r\nok',
    req('GET /up HTTP/1.1\nHost: h\nConnection: Upgrade\nUpgrade: test\n\nearly'),
    'after upgrade',
  ];
  exchange(0, (server) => ({ port: server.address().port }), requests, (seen, responses) => {
    out('tcp server', seen.join(' ; '));
    out('tcp responses', JSON.stringify(responses));
    const bad = [req('GET /ok HTTP/1.1\nHost: h\n\n'), req('BAD /x HTTP/1.1\n\n')];
    exchange(0, (server) => ({ port: server.address().port }), bad, (seen2, responses2) => {
      out('tcp bad', seen2.join(' ; '));
      out('tcp bad responses', JSON.stringify(responses2));
      const pipe = path.join(os.tmpdir(), `http-parser-dump-${process.pid}.sock`);
      exchange(pipe, () => ({ path: pipe }), requests.slice(0, 4).concat([req('GET /last HTTP/1.1\nHost: h\nConnection: close\n\n')]), (seen3, responses3) => {
        out('pipe server', seen3.join(' ; '));
        out('pipe responses', JSON.stringify(responses3));
        client();
      });
    });
  });
}

// A client, whose parser is a response parser on the socket.
function client() {
  const server = net.createServer((socket) => {
    socket.once('data', () => {
      socket.write(req('HTTP/1.1 200 OK\nX-A: 1\nTransfer-Encoding: chunked\n\n4\nwiki\n'));
      setTimeout(() => socket.end(req('5\npedia\n0\nX-T: t\n\n')), 20);
    });
  });
  server.listen(0, () => {
    http.get({ port: server.address().port, path: '/client', agent: false }, (response) => {
      let body = '';
      response.on('data', (d) => { body += d; });
      response.on('end', () => {
        out('client', response.statusCode, response.statusMessage, JSON.stringify(response.rawHeaders), body,
          JSON.stringify(response.rawTrailers));
        server.close();
      });
    });
  });
}
