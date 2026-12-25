'use strict';
// The url_pattern binding misused: arguments it does not expect, and patterns that ada does not define, which throw or
// follow the URLPattern Standard here; getters and options that throw or change the pattern while it is read;
// an `exec` of a program's own that throws, gives odd results or makes patterns; receivers that are not patterns; long
// and deep patterns and inputs; many envs (workers) with their regular expressions of their own; and memory over many
// rounds, where a pattern, a regular expression or a reference that this did not let go would show. Run with
// --expose-internals --expose-gc. Prints "url_pattern misuse: ok".
const assert = require('assert');
const { internalBinding } = require('internal/test/binding');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const { URLPattern } = internalBinding('url_pattern');

if (!isMainThread) {
  // Each env makes its patterns, and runs them, with its own primordials.
  RegExp.prototype.exec = function() { throw new Error('only in the worker'); };
  const p = new URLPattern({ pathname: `/w${workerData}/:id(\\d+)` });
  let seen = 0;
  for (let i = 0; i < 2000; i++) {
    try { p.exec({ pathname: `/w${workerData}/${i}` }); } catch (e) { if (e.message === 'only in the worker') seen++; }
  }
  parentPort.postMessage(seen);
  return;
}

function throws(fn, check) {
  let error;
  try { fn(); } catch (e) { error = e; }
  assert(error, `expected a throw from ${fn}`);
  if (check) check(error);
}
const typeError = (e) => assert(e instanceof TypeError, e.stack);
const code = (c) => (e) => { typeError(e); assert.strictEqual(e.code, c, e.stack); };
const rss = () => process.memoryUsage().rss;

// Options given twice.
throws(() => new URLPattern({}, {}, {}), code('ERR_INVALID_ARG_TYPE'));
throws(() => new URLPattern('https://a/', { ignoreCase: true }, { ignoreCase: true }), code('ERR_INVALID_ARG_TYPE'));
// Named groups inside a regular expression's group: each name takes the capture at its place.
const nested = new URLPattern({ pathname: '/(a(?<x>b))' });
const r = nested.exec({ pathname: '/ab' });
assert.deepStrictEqual(Object.keys(r.pathname.groups), ['0']);
assert.strictEqual(r.pathname.groups[0], 'ab');
assert.deepStrictEqual({ ...new URLPattern({ pathname: '/(a(?<y>b)(?<z>c))/:n' }).exec({ pathname: '/abc/d' }).pathname.groups }, { 0: 'abc', n: 'b' });
// Groups with a prefix, in each component that has no prefix code point.
for (const component of ['protocol', 'username', 'password', 'hostname', 'port', 'search', 'hash']) {
  const value = component === 'port' ? '{8:n}' : '{x:name}';
  const p = new URLPattern({ [component]: value });
  assert.strictEqual(p[component], component === 'port' ? '{8:n}' : '{x:name}');
}
assert.strictEqual(new URLPattern({ hostname: '{a.:b}c' }).hostname, '{a.:b}c');
// A name that goes on past ID_Continue's last range, and a pathname that starts with a tab.
assert.strictEqual(new URLPattern({ pathname: '/:a\u{10FFFF}' }).pathname, '/:a\u{10FFFF}');
assert.strictEqual(typeof new URLPattern({ pathname: '\t:name' }).pathname, 'string');
for (const pathname of ['\t', '\t\t:a', ':a\t', '{\t}:a', '\n(a)']) {
  const made = (() => { try { return new URLPattern({ pathname }); } catch (e) { return e; } })();
  assert(made instanceof URLPattern || made instanceof TypeError, `${JSON.stringify(pathname)}: ${made}`);
}

// Not patterns: each is refused, as Node refuses it.
const proto = URLPattern.prototype;
const getters = ['protocol', 'username', 'password', 'hostname', 'port', 'pathname', 'search', 'hash', 'hasRegExpGroups'];
for (const receiver of [{}, null, undefined, 1, 'x', proto, Object.create(proto), new Proxy(new URLPattern(), {}), [],
                        () => {}, new (class extends Object {})()]) {
  for (const g of getters) {
    throws(() => Object.getOwnPropertyDescriptor(proto, g).get.call(receiver), typeError);
  }
  throws(() => proto.exec.call(receiver, 'https://a/'), typeError);
  throws(() => proto.test.call(receiver, {}), typeError);
}
throws(() => URLPattern(), code('ERR_CONSTRUCT_CALL_REQUIRED'));
throws(() => URLPattern.call(new URLPattern()), code('ERR_CONSTRUCT_CALL_REQUIRED'));

// Getters that throw, or change what is read after them, and options read once.
let reads = 0;
const shifting = { get protocol() { reads++; return 'https'; }, get pathname() { this.hash = 'late'; return '/p'; } };
const shifted = new URLPattern(shifting);
assert.strictEqual(reads, 1);
assert.strictEqual(shifted.hash, 'late');
for (const key of ['protocol', 'username', 'password', 'hostname', 'port', 'pathname', 'search', 'hash', 'baseURL']) {
  throws(() => new URLPattern({ get [key]() { throw new RangeError(key); } }), (e) => assert(e instanceof RangeError));
  throws(() => new URLPattern().exec({ get [key]() { throw new RangeError(key); } }), (e) => assert(e instanceof RangeError));
  throws(() => new URLPattern().test({ get [key]() { throw new RangeError(key); } }), (e) => assert(e instanceof RangeError));
}
throws(() => new URLPattern({}, { get ignoreCase() { throw new RangeError('options'); } }), (e) => assert(e instanceof RangeError));
throws(() => new URLPattern({}, new Proxy({}, { get() { throw new SyntaxError('trap'); } })), (e) => assert(e instanceof SyntaxError));
const values = { toString() { throw new Error('never converted'); } };
assert.strictEqual(new URLPattern({ pathname: values, search: 5, hash: null }).pathname, '*');
// A pattern made inside a getter of the init it is made from, and a pattern run inside its own input's getter.
const inner = { get pathname() { return new URLPattern({ pathname: '/in' }).pathname; } };
assert.strictEqual(new URLPattern(inner).pathname, '/in');
const reentrant = new URLPattern({ pathname: '/:x' });
assert.strictEqual(reentrant.exec({ get pathname() { return reentrant.exec({ pathname: '/y' }).pathname.input; } }).pathname.groups.x, 'y');

// An `exec` of the program's own: it throws, gives what is not a result, makes patterns, or runs the pattern again.
const regexpPattern = new URLPattern({ pathname: '/:a(\\d+)/:b', search: '(x|y)' });
const builtin = RegExp.prototype.exec;
try {
  RegExp.prototype.exec = function() { throw new SyntaxError('own'); };
  throws(() => regexpPattern.exec({ pathname: '/1/x' }), (e) => assert(e instanceof SyntaxError));
  throws(() => regexpPattern.test({ pathname: '/1/x' }), (e) => assert(e instanceof SyntaxError));
  for (const odd of [5, 'x', true, 1n, Symbol('s'), undefined]) {
    RegExp.prototype.exec = () => odd;
    throws(() => regexpPattern.exec({ pathname: '/1/x' }), typeError);
  }
  RegExp.prototype.exec = () => ({ length: 2 ** 32 - 1 });
  assert.notStrictEqual(regexpPattern.exec({ pathname: '/1/x', search: 'x' }), undefined);
  RegExp.prototype.exec = () => ({ length: -1, 1: 'a' });
  assert.deepStrictEqual(Object.keys(regexpPattern.exec({ pathname: '/1/x', search: 'x' }).pathname.groups), []);
  RegExp.prototype.exec = () => new Proxy([], { get(t, k) { if (k === 'length') return 3; throw new Error(`get ${String(k)}`); } });
  throws(() => regexpPattern.exec({ pathname: '/1/x' }), (e) => assert.strictEqual(e.message, 'get 1'));
  let depth = 0;
  RegExp.prototype.exec = function(s) {
    if (depth++ < 50) regexpPattern.test({ pathname: '/2/y' });
    new URLPattern({ pathname: '/:made(a|b)' });
    return builtin.call(this, s);
  };
  assert.strictEqual(regexpPattern.test({ pathname: '/1/x', search: 'y' }), true);
  RegExp.prototype.exec = function(s) { delete RegExp.prototype.exec; return builtin.call(this, s); };
  assert.strictEqual(regexpPattern.exec({ pathname: '/1/x', search: 'x' }).pathname.groups.a, '1');
  Object.setPrototypeOf(RegExp.prototype, null);
  assert.strictEqual(regexpPattern.test({ pathname: '/1/x', search: 'x' }), true);
} finally {
  Object.setPrototypeOf(RegExp.prototype, Object.prototype);
  RegExp.prototype.exec = builtin;
}
// Globals changed: the pattern is made and run with what was there when the binding was made.
const saved = { RegExp: globalThis.RegExp, create: Object.create, defineProperty: Object.defineProperty };
try {
  globalThis.RegExp = function() { throw new Error('global RegExp'); };
  Object.create = () => { throw new Error('create'); };
  Object.defineProperty = () => { throw new Error('defineProperty'); };
  const p = new URLPattern({ pathname: '/:q(a|b)' });
  assert.strictEqual(Object.getPrototypeOf(p.exec({ pathname: '/a' })), null);
  assert.strictEqual(p.exec({ pathname: '/a' }).pathname.groups.q, 'a');
} finally {
  Object.assign(globalThis, { RegExp: saved.RegExp });
  Object.create = saved.create;
  Object.defineProperty = saved.defineProperty;
}

// Bad regular expressions are a TypeError, and leave nothing pending.
for (const pathname of ['/([)', '/(\\p{Nope})', '/(a{2,1})', '/((?<n>a)(?<n>b))', '/(\\k<x>)', '/(?<=)', '/(a)\\1(']) {
  throws(() => new URLPattern({ pathname }), code('ERR_INVALID_URL_PATTERN'));
}
assert.strictEqual(new URLPattern({ pathname: '/ok' }).test({ pathname: '/ok' }), true);

// Long and deep: patterns of many parts, a long regular expression, and long inputs.
const many = Array.from({ length: 500 }, (_, i) => `/:g${i}`).join('');
const manyPattern = new URLPattern({ pathname: many });
const manyResult = manyPattern.exec({ pathname: Array.from({ length: 500 }, (_, i) => `/${i}`).join('') });
assert.strictEqual(Object.keys(manyResult.pathname.groups).length, 500);
assert.strictEqual(manyResult.pathname.groups.g499, '499');
throws(() => new URLPattern({ pathname: '/' + '('.repeat(5000) }), typeError);
assert.strictEqual(typeof new URLPattern({ pathname: '/' + '{a}'.repeat(5000) }).pathname, 'string');
assert.strictEqual(new URLPattern({ pathname: '/(' + 'a|'.repeat(20000) + 'b)' }).test({ pathname: '/b' }), true);
const longInput = '/' + 'x'.repeat(1 << 20);
assert.strictEqual(new URLPattern({ pathname: '/*' }).exec({ pathname: longInput }).pathname.groups[0], longInput.slice(1));
assert.strictEqual(new URLPattern({ pathname: '/:a' }).test('https://a' + longInput), true);
assert.strictEqual(new URLPattern({ hostname: '*' }).test({ hostname: 'é'.repeat(1 << 16) }), true);
assert.strictEqual(new URLPattern({ pathname: 'é'.repeat(1 << 16) }).pathname.length > 0, true);
throws(() => new URLPattern('\ud800'.repeat(1 << 16)), code('ERR_INVALID_URL_PATTERN'));

// Workers, each with its regular expressions and its primordials, and ended while they match.
let left = 8;
for (let i = 0; i < 8; i++) {
  const w = new Worker(__filename, { workerData: i });
  w.on('message', (m) => assert.strictEqual(m, 2000));
  w.on('error', (e) => assert.fail(e));
  if (i % 2) setTimeout(() => w.terminate(), i * 3);
  w.on('exit', () => { if (--left === 0) setImmediate(rounds); });
}

// Memory over many rounds, with the loop turning between them: patterns made and dropped, each with up to eight
// regular expressions, matched or not.
async function rounds() {
  globalThis.gc();
  const before = rss();
  for (let round = 0; round < 30; round++) {
    // N-API finalizers run in the event loop: each round lets it turn.
    await new Promise(setImmediate);
    for (let i = 0; i < 1000; i++) {
      const p = new URLPattern(`http{s}?://:sub.example.com/:a(\\d+)/*?q=${i % 7}#:h`);
      p.exec(`https://s${i}.example.com/${i}/rest?q=${i % 7}#frag`);
      p.test({ pathname: `/${i}/x` });
      p.exec('nope');
      new URLPattern({ pathname: '/:x' }, { ignoreCase: true }).exec({ pathname: '/X' });
      try { new URLPattern({ pathname: '/([)' + i }); } catch {}
      try { new URLPattern('/no-base'); } catch {}
      new URLPattern('/rel/:id', 'https://base.example/').test('https://base.example/rel/' + i);
      void p.pathname, p.hostname, p.hasRegExpGroups;
    }
    globalThis.gc();
  }
  globalThis.gc();
  assert(rss() - before < 80e6, `rounds kept ${rss() - before} bytes`);
  console.log('url_pattern misuse: ok');
}
