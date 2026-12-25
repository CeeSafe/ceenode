'use strict';
// Prints what internalBinding('url_pattern') does, for a diff between Node and Edge.js: the class's shape, every
// pattern of WPT's URLPattern data with its getters (or its error) and every input's exec and test, groups in the order
// their keys come, patterns of many groups, the argument errors, what getters and options throw, and results made where
// prototypes have setters and the globals have changed. Run with --expose-internals.
const { internalBinding } = require('internal/test/binding');
const fs = require('fs');
const path = require('path');
const { URLPattern } = internalBinding('url_pattern');

const out = (...a) => console.log(a.map((x) => typeof x === 'string' ? x : JSON.stringify(x, marked)).join(' '));
function marked(key, value) {
  if (value === undefined) return '<undefined>';
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const proto = Object.getPrototypeOf(value);
    const tag = proto === null ? 'null' : proto === Object.prototype ? 'object' :
      Object.getPrototypeOf(proto) === Object.prototype && Object.getOwnPropertyNames(proto).length === 0 ? 'fresh' :
        'other';
    if (tag !== 'object') return { '<proto>': tag, ...value };
  }
  return value;
}
const thrown = (e) => `${e?.constructor?.name} ${e?.code}: ${e?.message}`;
const attempt = (fn) => { try { return fn(); } catch (e) { return thrown(e); } };
const getters = ['protocol', 'username', 'password', 'hostname', 'port', 'pathname', 'search', 'hash',
                 'hasRegExpGroups'];
const shape = (p) => getters.map((g) => p[g]);

out('-- shape');
out('binding', Object.getOwnPropertyNames(internalBinding('url_pattern')));
out('class', URLPattern.name, URLPattern.length, typeof URLPattern);
const proto = URLPattern.prototype;
out('prototype', Object.getOwnPropertyNames(proto));
for (const k of Object.getOwnPropertyNames(proto)) {
  const d = Object.getOwnPropertyDescriptor(proto, k);
  if ('value' in d) {
    out(k, typeof d.value, d.writable, d.enumerable, d.configurable, d.value.name, d.value.length);
  } else {
    out(k, 'accessor', typeof d.get, d.set, d.enumerable, d.configurable, d.get.name, d.get.length);
  }
}
out('instance keys', Object.keys(new URLPattern()), Object.getOwnPropertyNames(new URLPattern()));
out('empty', shape(new URLPattern()));
out('exec()', new URLPattern().exec());
out('test()', new URLPattern().test());

out('-- wpt');
const data = path.join(process.env.NODE_SRC || '/work/node-src-24.13.1',
                       'test/fixtures/wpt/urlpattern/resources/urlpatterntestdata.json');
for (const entry of JSON.parse(fs.readFileSync(data, 'utf8'))) {
  const made = attempt(() => new URLPattern(...entry.pattern));
  if (typeof made === 'string') {
    out('pattern', entry.pattern, made);
    continue;
  }
  out('pattern', entry.pattern, shape(made));
  if (!entry.inputs) continue;
  out('  exec', entry.inputs, attempt(() => made.exec(...entry.inputs)));
  out('  test', attempt(() => made.test(...entry.inputs)));
}

out('-- order');
for (const n of [1, 2, 3, 4, 5, 8, 9, 12, 13, 14, 17, 18, 20, 40, 100]) {
  const names = Array.from({ length: n }, (_, i) => `g${(i * 7919) % 1000}x${i}`);
  const p = new URLPattern({ pathname: names.map((g) => `/:${g}`).join('') });
  const r = p.exec({ pathname: names.map((g, i) => `/${i}`).join('') });
  out(n, Object.keys(r.pathname.groups).join(','));
}
for (const pattern of ['/:alpha/:beta/:gamma/:delta/:eps', '/:z/:y/:x/(.*)/(\\d+)', '/:aaaaaaaa/:bbbbbbbbbbbbbbbb/:c',
                       '/:\u00e9t\u00e9/:\u0434\u0430/:$/:_x', '/(a)/:b(b)?/*', '/:a{-:b}*{.:c}+']) {
  const p = new URLPattern({ pathname: pattern });
  out(pattern, p.pathname, Object.keys(p.exec({ pathname: p.pathname.replace(/[^/]+/g, 'v') })?.pathname.groups ?? {}));
}

out('-- names and parts');
for (const pathname of ['/:a\u{F0000}', '/:a\u{E01EF}', '/:a\u{E01F0}', '/:a\u{10FFFF}', '/:\u{F0000}', '/:a\u0301',
                        '/:1', '/:a-b', '/{x:name}', '/{/x:name}', '/{:a}b', '/:a\\b', '/(\\d+)\\:x', '/:a(.*)',
                        '/:a([^/]+?)', '/(foo)(bar)', '/\\*', '/{a}?b', '/a+', '/:a+/:b*/:c?', '/((?:a))', '/(a|b)',
                        '/(?a)', '/()', '/(a', '/(a(b))', '/(\u00e9)', '/(\\\u00e9)', '/:', '/\\', '/{', '/}', '/{a',
                        '/a}', '/{a}{b}', '/{:a:b}', '/:a:a', '/{(a)(b)}']) {
  const p = attempt(() => new URLPattern({ pathname }));
  out(pathname, typeof p === 'string' ? p : [p.pathname, p.hasRegExpGroups]);
}
for (const [k, v] of [['protocol', 'HTTP'], ['protocol', 'ht+tp'], ['protocol', '1http'], ['protocol', '\\:'],
                      ['protocol', 'http:'], ['protocol', '(ht|f)tp(s)?'], ['hostname', 'EXAMPLE.com'],
                      ['hostname', '\u00e9x.com'], ['hostname', 'a b'], ['hostname', '[::1]'], ['hostname', '[::G]'],
                      ['hostname', '{[}::1]'], ['hostname', '*.example.com'], ['port', '0080'], ['port', '65535'],
                      ['port', '65536'], ['port', '80abc'], ['port', '\t8\n0'], ['port', 'x'], ['username', 'a b@'],
                      ['password', ':/;'], ['search', '?a=b c'], ['search', 'a#b'], ['hash', '#a b`'],
                      ['pathname', 'a b'], ['pathname', '/a/../b'], ['pathname', '/%2e/./x'],
                      ['pathname', '\u00e9'], ['pathname', 'x?y']]) {
  const p = attempt(() => new URLPattern({ [k]: v }));
  out(k, v, typeof p === 'string' ? p : shape(p));
}
for (const [init, input] of [
  [{ protocol: 'file', port: '0' }, 'file:///x'], [{ protocol: 'https', port: '443' }, 'https://a/'],
  [{ protocol: 'ftp', port: '21' }, 'ftp://a:21/'], [{ protocol: 'data', pathname: 'a,b' }, 'data:a,b'],
  [{ protocol: 'javascript', pathname: 'alert(1)' }, 'javascript:alert(1)'],
  [{ baseURL: 'https://e.com/p?q#h' }, { baseURL: 'https://e.com/p?q#h' }],
  [{ pathname: 'x', baseURL: 'https://e.com/a/b' }, 'https://e.com/a/x'],
  [{ pathname: 'x', baseURL: 'data:text' }, 'data:x'], [{ hostname: 'a]:8080' }, 'https://a]/'],
]) {
  const p = attempt(() => new URLPattern(init));
  if (typeof p === 'string') { out(init, p); continue; }
  out(init, shape(p), attempt(() => p.exec(input)), attempt(() => p.test(input)));
}
for (const text of ['https://a]:8080/x', 'https://[::1]:8080/x', 'https://user:pass@h:1/p?q#f', 'http{s}?://*.e.com',
                    '/no/protocol', '#hash', '?search', 'data\\:x', 'a:b', 'https://(a|b).com/:p*', 'https://a/(x',
                    'https://{a}b', 'https://e.com:8080', 'https://e.com/?x#', '{a}://x', '(a)://x']) {
  for (const base of [undefined, 'https://base.example/dir/f?q#h']) {
    const p = attempt(() => base === undefined ? new URLPattern(text) : new URLPattern(text, base));
    out(text, base, typeof p === 'string' ? p : shape(p));
  }
}
for (const [pattern, input] of [['https://e.com/*', 'HTTPS://E.COM/A'], ['https://e.com/:a', 'https://e.com/%41']]) {
  for (const options of [{ ignoreCase: true }, { ignoreCase: false }]) {
    const p = new URLPattern(pattern, options);
    out(pattern, options, p.test(input), attempt(() => p.exec(input)?.pathname));
  }
}
const ic = new URLPattern({ pathname: '/aBc', search: 'Q', hash: 'H' }, { ignoreCase: true });
out('ignoreCase', ic.exec({ pathname: '/ABC', search: 'q', hash: 'h' })?.pathname, ic.test({ pathname: '/abc' }));

out('-- inputs');
const all = new URLPattern();
for (const args of [[], [{}], ['https://a/b?c#d'], ['b', 'https://a/'], ['b', 'not a url'], ['not a url'],
                    [{ pathname: '/x', baseURL: 'https://a/' }], [{ pathname: 1, search: null, hash: ['x'] }],
                    [{ protocol: 'HTTP', hostname: 'A', port: '80' }], [{ protocol: '1' }], [{ port: 'x' }],
                    [{ hostname: 'a b' }], [{ baseURL: 'x' }], [{ protocol: ':' }], [{ protocol: '::' }],
                    [{ search: '??x', hash: '##y' }], [Object.assign(() => {}, { pathname: '/f' })],
                    [['a']], [{}, 'https://a/'], [{}, undefined], ['x', 1], [1], [null], [undefined],
                    [Symbol('s')], ['\ud800https://a/'], ['https://a/\ud800']]) {
  out('exec', args.map(String), attempt(() => all.exec(...args)), attempt(() => all.test(...args)));
}

out('-- errors');
for (const [what, fn] of [
  ['call', () => URLPattern()], ['number', () => new URLPattern(1)], ['null', () => new URLPattern(null)],
  ['undefined', () => new URLPattern(undefined)], ['symbol', () => new URLPattern(Symbol())],
  ['{}, 1', () => new URLPattern({}, 1)], ['{}, undefined', () => new URLPattern({}, undefined)],
  ['{}, null', () => new URLPattern({}, null)], ['{}, "", 1', () => new URLPattern({}, '', 1)],
  ['{}, {}', () => new URLPattern({}, {})], ['{}, {ignoreCase: 1}', () => new URLPattern({}, { ignoreCase: 1 })],
  ['{}, base', () => new URLPattern({}, 'https://a/')], ['text without base', () => new URLPattern('/x')],
  ['text, base, options', () => shape(new URLPattern('/x', 'https://a/', { ignoreCase: true }))],
  ['text, base, 1', () => new URLPattern('/x', 'https://a/', 1)],
  ['text, base, fn', () => shape(new URLPattern('/x', 'https://a/', Object.assign(() => {}, { ignoreCase: false })))],
  ['bad regexp', () => new URLPattern({ pathname: '/([)' })], ['bad regexp 2', () => new URLPattern({ pathname: '/(\\p{Foo})' })],
  ['exec 1', () => all.exec(1)], ['exec "", 1', () => all.exec('', 1)], ['exec {}, base', () => all.exec({}, 'https://a/')],
  ['test {}, base', () => all.test({}, 'https://a/')], ['test 1', () => all.test(1)],
  ['exec on {}', () => proto.exec.call({})], ['test on {}', () => proto.test.call({}, 'x')],
  ['getter on {}', () => Object.getOwnPropertyDescriptor(proto, 'protocol').get.call({})],
  ['getter on proto', () => proto.hash], ['hasRegExpGroups on 1', () =>
    Object.getOwnPropertyDescriptor(proto, 'hasRegExpGroups').get.call(1)],
]) {
  out(what, attempt(fn));
}
const order = [];
const spy = new Proxy({}, { get(t, k) { order.push(String(k)); return k === 'pathname' ? '/x' : undefined; } });
attempt(() => new URLPattern(spy));
out('read', order.splice(0));
attempt(() => all.exec(spy));
out('read by exec', order.splice(0));
attempt(() => new URLPattern('/x', 'https://a/', new Proxy({}, { get(t, k) { order.push(String(k)); return true; } })));
out('options read', order.splice(0));
for (const key of ['protocol', 'hash', 'baseURL']) {
  out('throws', key, attempt(() => new URLPattern({ get [key]() { throw new Error(`boom ${key}`); } })));
}
out('throws ignoreCase', attempt(() => new URLPattern({}, { get ignoreCase() { throw new RangeError('boom'); } })));
out('throws in exec', attempt(() => all.exec({ get search() { throw new TypeError('in exec'); } })));
out('throws in test', attempt(() => all.test({ get port() { throw 7; } })));
out('subclass', attempt(() => {
  class Sub extends URLPattern {}
  const s = new Sub({ pathname: '/s' });
  return [s instanceof Sub, s.pathname, s.test({ pathname: '/s' })];
}));
out('reflect', attempt(() => Reflect.construct(URLPattern, [{ pathname: '/r' }], Object).pathname));

out('-- globals');
const keep = new URLPattern({ pathname: '/:a(\\d+)/:b' });
Object.defineProperty(Object.prototype, 'groups', { set(v) { out('setter groups'); }, configurable: true });
Object.defineProperty(Object.prototype, 'input', { set(v) { out('setter input'); }, configurable: true });
Object.defineProperty(Object.prototype, 'a', { set(v) { out('setter a'); }, configurable: true });
Object.defineProperty(Array.prototype, '0', { set(v) { out('setter 0'); }, configurable: true });
out('with setters', keep.exec({ pathname: '/1/x' }));
delete Object.prototype.groups;
delete Object.prototype.input;
delete Object.prototype.a;
delete Array.prototype[0];
const saved = { exec: RegExp.prototype.exec, create: Object.create, RegExp: globalThis.RegExp };
RegExp.prototype.exec = () => { throw new Error('patched exec'); };
Object.create = () => { throw new Error('patched create'); };
globalThis.RegExp = function() { throw new Error('patched RegExp'); };
out('patched', attempt(() => keep.exec({ pathname: '/2/y' })), attempt(() => keep.test({ pathname: '/x/y' })),
    attempt(() => shape(new URLPattern({ pathname: '/:q(a|b)' }))));
RegExp.prototype.exec = saved.exec;
Object.create = saved.create;
globalThis.RegExp = saved.RegExp;

out('-- relative');
const wide = new URLPattern();
for (const text of ['', '?q', '#f', '/x', '//h/p', '//u:p@h:8/p?q#f', '..', '.', 'a/../b', 'a\\b', '\\x', 'x y',
                    '1http://x', 'http://a b/', '%zz', 'a?b#c', '\t\n', ' x', '#', '?', 'C|/x', 'a:b c']) {
  out(JSON.stringify(text), attempt(() => wide.exec(text)), attempt(() => wide.test(text)));
}

out('-- exec of its own');
const own = new URLPattern({ pathname: '/:a(\\d+)/:b' });
const builtin = RegExp.prototype.exec;
for (const [what, fake] of [
  ['seen', function(s) { out('exec on', this.source, this.flags, s, Object.getPrototypeOf(this) === RegExp.prototype); return builtin.call(this, s); }],
  ['number', () => 5], ['string', () => 'x'], ['undefined', () => undefined], ['object', () => ({ length: 3, 1: 'q', 2: 7 })],
  ['array', () => ['all', 1, undefined, 'z']], ['function', () => Object.assign(() => {}, { 1: 'f' })],
  ['throws', () => { throw new SyntaxError('own'); }], ['not callable', 5],
  ['getter', { get 1() { out('get 1'); return 'g'; }, length: 2 }],
]) {
  RegExp.prototype.exec = typeof fake === 'function' || typeof fake === 'number' ? fake : () => fake;
  out(what, attempt(() => own.exec({ pathname: '/1/x' })?.pathname), attempt(() => own.test({ pathname: '/1/x' })));
}
RegExp.prototype.exec = builtin;
