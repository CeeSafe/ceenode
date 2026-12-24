'use strict';
// The url binding misused: the arguments that Node CHECKs and aborts on, a urlComponents array replaced, deleted or
// detached, very long URLs, many envs (workers) with their components of their own, and memory over many rounds, where
// a URL that ada parsed and this did not free would show. Run with --expose-internals --expose-gc. Prints
// "url misuse: ok".
const assert = require('assert');
const { internalBinding } = require('internal/test/binding');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const b = internalBinding('url');

if (!isMainThread) {
  // Each env has its components of its own.
  const host = `w${workerData}.example`;
  for (let i = 0; i < 3000; i++) {
    assert.strictEqual(b.parse(`https://${host}:${1000 + i}/p`, undefined, false), `https://${host}:${1000 + i}/p`);
    assert.strictEqual(b.urlComponents[4], 1000 + i);
    assert.strictEqual(b.urlComponents[3], 8 + host.length);
  }
  parentPort.postMessage(b.update('https://a/', 2, host));
  return;
}

function throws(fn, check) {
  let error;
  try { fn(); } catch (e) { error = e; }
  assert(error, `expected a throw from ${fn}`);
  if (check) check(error);
}
const typeError = (e) => assert(e instanceof TypeError, e.stack);
const rss = () => process.memoryUsage().rss;

// What Node CHECKs, and aborts on: these throw.
const notStrings = [undefined, null, 5, {}, [], Symbol('s'), 1n, new String('x'), () => 'x', true];
for (const bad of notStrings) {
  throws(() => b.parse(bad, undefined, false), typeError);
  throws(() => b.parse(bad, 'https://a/', true), typeError);
  throws(() => b.canParse(bad), typeError);
  throws(() => b.getOrigin(bad), typeError);
  throws(() => b.domainToASCII(bad), typeError);
  throws(() => b.domainToUnicode(bad), typeError);
  throws(() => b.format(bad, true, true, true, true), typeError);
  throws(() => b.update(bad, 0, 'x'), typeError);
  throws(() => b.update('https://a/', 0, bad), typeError);
  throws(() => b.pathToFileURL(bad, false), typeError);
  if (bad !== undefined) throws(() => b.pathToFileURL('/a', true, bad), typeError);
}
throws(() => b.parse(), typeError);
throws(() => b.canParse(), typeError);
throws(() => b.domainToASCII(), typeError);
for (let n = 0; n < 5; n++) throws(() => b.format(...['https://a/', true, true, true].slice(0, n)), typeError);
for (const bad of ['not a url', '', 'a/b']) {
  throws(() => b.format(bad, true, true, true, true), typeError);
  throws(() => b.update(bad, 0, 'x'), typeError);
}
for (const bad of [undefined, '1', null, {}, 1n, true]) throws(() => b.update('https://a/', bad, 'x'), typeError);
for (const bad of [10, 11, 2 ** 31, -1, 4294967295]) throws(() => b.update('https://a/', bad, 'x'), (e) => assert(e instanceof RangeError));
for (const bad of [undefined, 0, 'true', null]) throws(() => b.pathToFileURL('/a', bad), typeError);
throws(() => b.pathToFileURL('', false), typeError);
throws(() => b.pathToFileURL('', true), typeError);
for (const bad of ['a b', 'a<b', '[', '%', 'xn--']) throws(() => b.pathToFileURL('/a', true, bad), typeError);
assert.strictEqual(b.pathToFileURL('/a', true, 'a/b'), 'file://a/a');
assert.strictEqual(b.pathToFileURL('/a', true, undefined), 'file:///a');

// A Thrown error is a TypeError with Node's properties, and the binding goes on.
throws(() => b.parse('nope', 'not either', true), (e) => {
  assert.strictEqual(e.code, 'ERR_INVALID_URL');
  assert.strictEqual(e.input, 'nope');
  assert.strictEqual(e.base, 'not either');
});
assert.strictEqual(b.parse('https://after.example/', undefined, false), 'https://after.example/');

// The components go to the array the binding was made with, whatever happens to the property or its buffer.
const original = b.urlComponents;
b.urlComponents = 'not an array';
assert.strictEqual(b.parse('https://a:1/', undefined, false), 'https://a:1/');
assert.strictEqual(original[4], 1);
delete b.urlComponents;
assert.strictEqual(b.parse('https://a:2/', undefined, false), 'https://a:2/');
assert.strictEqual(original[4], 2);
Object.defineProperty(b, 'urlComponents', { get() { throw new Error('read'); }, configurable: true });
assert.strictEqual(b.parse('https://a:3/', undefined, false), 'https://a:3/');
assert.strictEqual(original[4], 3);
delete b.urlComponents;
b.urlComponents = original;
Object.freeze(original.buffer);
Object.preventExtensions(original);
assert.strictEqual(b.parse('https://a:4/', undefined, false), 'https://a:4/');
assert.strictEqual(original[4], 4);
const kept = new Uint32Array(original.buffer);
const moved = structuredClone(original.buffer, { transfer: [original.buffer] });
assert.strictEqual(original.length, 0);
assert.strictEqual(b.parse('https://a:5/', undefined, false), 'https://a:5/');
assert.strictEqual(b.update('https://a/', 3, '6'), 'https://a:6/');
assert.strictEqual(b.pathToFileURL('/detached', false), 'file:///detached');
assert.strictEqual(kept.length, 0);
assert.strictEqual(new Uint32Array(moved)[4], 4);

// Long URLs, and long parts set.
const longPath = 'https://a/' + 'x/'.repeat(1 << 20);
assert.strictEqual(b.parse(longPath, undefined, false).length, longPath.length);
assert.strictEqual(b.canParse(longPath), true);
const longHost = 'https://' + 'a.'.repeat(1 << 18) + 'b/';
assert.strictEqual(typeof b.parse(longHost, undefined, false), 'string');
assert.strictEqual(b.update('https://a/', 7, 'q'.repeat(1 << 22)).length, 'https://a/?'.length + (1 << 22));
assert.strictEqual(b.update('https://a/', 6, '/é'.repeat(1 << 18)).length, 'https://a'.length + 7 * (1 << 18));
assert.strictEqual(b.format('https://u:p@xn--mnchen-3ya.de/' + 'p'.repeat(1 << 20) + '?q#h', false, true, false, false),
  'https://münchen.de/' + 'p'.repeat(1 << 20));
assert.strictEqual(b.pathToFileURL('/' + '#'.repeat(1 << 20), false).length, 'file:///'.length + 3 * (1 << 20));
assert.strictEqual(b.domainToASCII('a'.repeat(1 << 20)), 'a'.repeat(1 << 20));
assert.strictEqual(typeof b.domainToUnicode('xn--' + 'a'.repeat(1 << 16)), 'string');
throws(() => b.parse('\ud800'.repeat(1 << 20), undefined, true), (e) => assert.strictEqual(e.input.length, 1 << 20));

// Workers, each with its components, and ended while they parse.
let left = 8;
for (let i = 0; i < 8; i++) {
  const w = new Worker(__filename, { workerData: i });
  w.on('message', (m) => assert.strictEqual(m, `https://w${i}.example/`));
  w.on('error', (e) => assert.fail(e));
  if (i % 2) setTimeout(() => w.terminate(), i * 3);
  w.on('exit', () => { if (--left === 0) rounds(); });
}

// Memory over many rounds: every call parses with ada, and many fail.
function rounds() {
  globalThis.gc();
  const before = rss();
  for (let round = 0; round < 30; round++) {
    for (let i = 0; i < 5000; i++) {
      b.parse(`https://u:p@h${i}.example:${i}/a/../b?c#d`, undefined, false);
      b.parse('rel/' + i, 'https://base.example/x/', false);
      b.parse('nope', 'no base', false);
      try { b.parse('nope', undefined, true); } catch {}
      b.canParse('https://a/' + i);
      b.canParse('x', 'https://a/');
      b.getOrigin('https://o.example:' + i);
      try { b.getOrigin('nope'); } catch {}
      b.format('https://u:p@xn--mnchen-3ya.de/p?q#h', i % 2 === 0, true, i % 3 === 0, false);
      b.update('https://a/b', i % 10, 'value' + i);
      b.domainToASCII('münchen' + i + '.de');
      b.domainToUnicode('xn--mnchen-3ya.de');
      b.domainToUnicode('not a host');
      b.pathToFileURL('/a b/' + i, i % 2 === 0, i % 2 === 0 ? 'server' : undefined);
    }
    globalThis.gc();
  }
  globalThis.gc();
  assert(rss() - before < 60e6, `rounds kept ${rss() - before} bytes`);
  console.log('url misuse: ok');
}
