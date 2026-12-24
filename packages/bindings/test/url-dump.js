'use strict';
// Prints what internalBinding('url') does, for a diff between Node and Edge.js: its shape, parse and its components
// over many URLs and bases, canParse, getOrigin, format with every set of flags, update with every action, the domain
// functions, pathToFileURL, its errors, and the public APIs over it. Run with --expose-internals.
const { internalBinding } = require('internal/test/binding');
const url = require('url');
const { Worker } = require('worker_threads');
const binding = internalBinding('url');

const out = (...a) => console.log(a.map((x) => typeof x === 'string' ? x : JSON.stringify(x)).join(' '));
class Thrown {
  constructor(e) {
    const extra = e && typeof e === 'object' ?
      Object.keys(e).filter((k) => k !== 'code').map((k) => `${k}=${JSON.stringify(e[k])}`).join(',') : '';
    this.text = `${e?.constructor?.name} ${e?.code}: ${e?.message}${extra ? ` {${extra}}` : ''}`;
  }
}
const attempt = (fn) => { try { return fn(); } catch (e) { return new Thrown(e); } };
const shown = (x) => x instanceof Thrown ? x.text : x;
const components = () => [...binding.urlComponents].map((n) => n === 0xffffffff ? '-' : n).join(',');
const reset = () => binding.urlComponents.fill(7);

out('-- shape');
out('keys', Object.keys(binding));
for (const k of Object.getOwnPropertyNames(binding)) {
  const d = Object.getOwnPropertyDescriptor(binding, k);
  const v = d.value;
  out(k, typeof v, d.writable, d.enumerable, d.configurable, typeof v === 'function' ? [v.name, v.length] :
    [Object.prototype.toString.call(v), v.length, v.byteOffset, v.buffer.byteLength]);
}

const inputs = [
  'https://example.com', 'https://example.com/', 'HTTPS://EXAMPLE.COM:443/a/../b/./c?x=1#y',
  'http://user:pass@host:8080/p?q#h', 'http://user@host/', 'http://:pass@host/', 'http://@host/', 'http://a:b@c:1/',
  'https://example.com:0/', 'https://example.com:65535', 'https://example.com:65536', 'http://example.com:80/',
  'ftp://x:21/', 'ws://x:80/', 'wss://x:443/', 'http://[::1]:3000/', 'http://[2001:db8::1]/', 'http://[::ffff:1.2.3.4]/',
  'http://[::1', 'http://1.2.3.4/', 'http://0x7f.1/', 'http://4294967295/', 'http://4294967296/', 'http://1.2.3.4.5/',
  'http://münchen.de/', 'http://xn--mnchen-3ya.de/', 'http://日本語.jp/', 'http://ß.de/', 'http://a..b/',
  'http://%41.com/', 'http://a b/', 'http://a<b/', 'http://exa%mple/', 'http://xn--/', 'http://💩.la/',
  'file:///etc/passwd', 'file://localhost/etc/passwd', 'file://host/share/x', 'file:///C:/x', 'file:c:\\x',
  'file:///a/../../b', 'file://', 'file:', 'file:/x', 'file:///%2F', 'file:///a%20b',
  'mailto:someone@example.com', 'data:text/plain,hi', 'javascript:alert(1)', 'about:blank', 'blob:https://a/b',
  'urn:isbn:123', 'sc://host/path', 'sc://host', 'sc:/path', 'sc:path', 'sc://@/x', 'sc://ñ/', 'sc://x:9/',
  'web+demo:/.//not-a-host/', 'web+demo://x//y', 'non-spec:/..//p', 'x:/a/b/../../..//c',
  '', ' ', '  https://a/  ', '\thttps://a/\n', 'https://a/\u0000', 'https:\\\\a\\b\\c', 'https:a', 'https:/a',
  'https:///a', 'https://a/%zz', 'https://a/ü', 'https://a/?ü', 'https://a/#ü', 'https://a/\ud800',
  'https://a/?\ud83d\ude00', 'https://a/`{}', "https://a/?'", "ws://a/?'", 'https://a/#\u0000', 'a', '/a', '//a',
  '?q', '#h', '..', 'http://', 'http:', '://x', 'h ttp://x', '1http://x', 'http://x/\u00a0', 'http://\u00ad/',
  'https://a.b.c.d.e.f.g.h.i.j.k/', 'HTTP://Ex.COM/%7e%7E', 'http://x/%2e%2E/y', 'http://x/a/%2e./b',
];
const bases = [undefined, 'https://base.example/dir/file?q#h', 'file:///home/u/', 'sc://host/a/b', 'mailto:x',
  'not a url', ''];

out('-- parse');
for (const base of bases) {
  for (const input of inputs) {
    reset();
    const href = attempt(() => binding.parse(input, base, false));
    const parsed = components();
    reset();
    const raised = attempt(() => binding.parse(input, base, true));
    out('parse', input, base ?? '-', shown(href), href === undefined ? '' : parsed, href === undefined ? shown(raised) : '');
  }
}
out('parse no raise arg', shown(attempt(() => binding.parse('x'))), shown(attempt(() => binding.parse('x', undefined))));
out('parse truthy raise', shown(attempt(() => binding.parse('x', undefined, 1))), shown(attempt(() => binding.parse('x', undefined, 'yes'))));
out('parse base kinds', [1, null, {}, ['https://a/'], { toString: () => 'https://a/' }, true].map((b) =>
  shown(attempt(() => binding.parse('p', b, true)))));
out('parse this', shown(attempt(() => binding.parse.call(null, 'https://a/b'))), shown(attempt(() => binding.parse.call(42, 'https://a/c'))));

out('-- canParse');
for (const base of bases) {
  out('canParse', base ?? '-', inputs.map((i) => binding.canParse(i, base) ? 1 : 0).join(''));
}
out('canParse base kinds', [1, null, {}, true].map((b) => binding.canParse('p', b)), binding.canParse('https://a/', 5));

out('-- getOrigin');
for (const input of inputs) out('getOrigin', input, shown(attempt(() => binding.getOrigin(input))));

out('-- format');
const valid = inputs.filter((i) => URL.canParse(i));
for (const input of valid) {
  const href = new URL(input).href;
  const rows = [];
  for (let flags = 0; flags < 16; flags++) {
    rows.push(binding.format(href, !!(flags & 1), !!(flags & 2), !!(flags & 4), !!(flags & 8)));
  }
  out('format', href, rows.join(' | '));
}
out('format non-booleans', binding.format('http://u:p@xn--mnchen-3ya.de/?q#h', 1, 'true', {}, []),
  binding.format('http://u:p@xn--mnchen-3ya.de/?q#h', true, true, true, true, 'extra'));

out('-- update');
const actions = ['protocol', 'host', 'hostname', 'port', 'username', 'password', 'pathname', 'search', 'hash', 'href'];
const values = ['', 'https', 'ftp:', 'file', 'sc', 'x y', 'example.org', 'EXAMPLE.org:99', 'münchen.de', '[::1]',
  '1.2.3.4', '8080', '99999', '-1', '80', 'a:b', 'us er', 'p@ss', '/a/b', 'a/../c', '\\x', '?q=1', 'q=ü', '#f',
  'f g', 'https://other/x', 'not a url', 'xn--', '%41', 'h\u0000', '\ud800'];
const subjects = ['https://u:p@example.com:8443/p/q?s=1#h', 'http://example.com/', 'file:///a/b', 'sc://h/p?s#f',
  'mailto:a@b', 'data:,x', 'https://[::1]/'];
for (const href of subjects) {
  for (let action = 0; action < actions.length; action++) {
    const row = values.map((v) => {
      reset();
      const r = attempt(() => binding.update(href, action, v));
      return r === false ? 'false' : `${shown(r)}${typeof r === 'string' ? ` [${components()}]` : ''}`;
    });
    out('update', href, actions[action], row.join(' | '));
  }
}
out('update action numbers', [1.9, -0, NaN, 2 ** 32 + 2, Infinity].map((a) =>
  shown(attempt(() => binding.update('https://a/', a, 'b.example')))));

out('-- domainToASCII and domainToUnicode');
const domains = ['', 'example.com', 'EXAMPLE.COM', 'münchen.de', 'xn--mnchen-3ya.de', 'xn--', 'a..b', '.', 'a.',
  '日本語.jp', 'ß.de', 'a b', 'a%20b', '%41.com', '[::1]', '[::1', '::1', '1.2.3.4', '0x7f.1', '4294967296',
  'a\u0000b', 'a/b', 'a?b', 'a#b', 'a:b', 'a@b', '\ud800.com', '😀.com', 'xn--ls8h', 'Ⅻ.com', '\u00ad.com',
  'a'.repeat(63) + '.com', 'a'.repeat(64) + '.com', 'xn--a-ecp', 'faß.de', 'XN--MNCHEN-3YA.DE', '١.٢'];
for (const d of domains) {
  out('domain', JSON.stringify(d), JSON.stringify(binding.domainToASCII(d)), JSON.stringify(binding.domainToUnicode(d)),
    JSON.stringify(url.domainToASCII(d)), JSON.stringify(url.domainToUnicode(d)));
}

out('-- pathToFileURL');
const paths = ['/', '/a', '/a/b c', '/a#b', '/a?b', '/a%b', '/a\\b', '/a\tb', '/a\nb', '/a\rb', '/a\u0000b', '/a"b',
  '/a[b]', '/a^b', '/a|b', '/a~b', '/a!$&\'()*+,;=b', '/ü', '/日本', '/\ud800', '/a/../b', '/a/./b', '//x/y',
  'C:\\a\\b', 'C:\\a b\\c#d', '\\\\server\\share\\f', 'C:/x', 'relative', '/%2F', '/a`b{c}d'];
for (const p of paths) {
  reset();
  const posix = attempt(() => binding.pathToFileURL(p, false));
  const posixComponents = components();
  reset();
  const windows = attempt(() => binding.pathToFileURL(p, true));
  out('pathToFileURL', JSON.stringify(p), shown(posix), posixComponents, shown(windows), components());
}
for (const host of [undefined, 'server', 'SERVER', 'münchen.de', '1.2.3.4', 'localhost']) {
  reset();
  const r = attempt(() => binding.pathToFileURL('/share/f', true, host));
  out('pathToFileURL host', host ?? '-', shown(r), components());
}
out('pathToFileURL posix host ignored', binding.pathToFileURL('/f', false, 'server'), binding.pathToFileURL('/f', false, 5));

out('-- urlComponents');
const original = binding.urlComponents;
const replacement = new Uint32Array(9);
binding.urlComponents = replacement;
binding.parse('https://user:pw@replaced.example:99/p?q#h', undefined, false);
out('replaced', [...original], [...replacement], binding.urlComponents === replacement);
binding.urlComponents = original;
delete binding.urlComponents;
binding.parse('http://deleted.example/', undefined, false);
out('deleted', [...original], 'urlComponents' in binding);
binding.urlComponents = original;
binding.parse('https://a/', undefined, false);
const before = [...original];
binding.parse('nope', undefined, false);
binding.update('https://a/', 3, 'x');
out('untouched by a failure', before.join(), [...original].join() === before.join());
original.fill(0);
binding.canParse('https://canparse.example/');
binding.format('https://format.example/', true, true, true, true);
binding.getOrigin('https://origin.example/');
out('untouched by others', [...original].join());

out('-- errors');
for (const [input, base] of [['nope', undefined], ['nope', 'also nope'], ['rel', 'https://ok/'], ['\ud800', undefined],
  ['https://a', 'b']]) {
  const e = attempt(() => new URL(input, base));
  const raw = (() => { try { binding.parse(input, base, true); } catch (x) { return x; } })();
  out('error', JSON.stringify(input), JSON.stringify(base), shown(e), raw && [raw.name, raw.constructor === TypeError,
    Object.keys(raw), Object.getOwnPropertyNames(raw), raw.stack.split('\n')[0]]);
}
const originError = (() => { try { binding.getOrigin('nope'); } catch (x) { return x; } })();
out('getOrigin error', originError.name, Object.keys(originError), originError.stack.split('\n')[0]);
const fileError = (() => { try { binding.pathToFileURL('/a', false, 'x'); return 'none'; } catch (x) { return shown(new Thrown(x)); } })();
out('pathToFileURL posix with host', fileError);

out('-- the public API');
for (const input of ['https://u:p@münchen.de:8080/a/b?c=d&e=f#g', 'file:///a/b%20c', 'sc://x/y', 'blob:https://a.b/c']) {
  const u = new URL(input);
  out('URL', input, [u.href, u.origin, u.protocol, u.username, u.password, u.host, u.hostname, u.port, u.pathname,
    u.search, u.hash, String(u.searchParams), JSON.stringify(u), u.toString()]);
  u.protocol = 'http'; u.hostname = 'xn--mnchen-3ya.de'; u.port = '81'; u.username = 'a b'; u.password = 'c';
  u.pathname = '/x y'; u.search = '?q=ü'; u.hash = 'h i';
  out('URL set', u.href);
  u.searchParams.append('k', 'v w');
  out('URL params', u.href, u.search);
  u.href = 'https://reset.example/';
  out('URL href set', u.href, shown(attempt(() => { u.href = 'not a url'; })), u.href);
  for (const opts of [undefined, { unicode: true }, { auth: false }, { search: false, fragment: false }, { unicode: true, auth: false }]) {
    out('url.format', JSON.stringify(opts), url.format(new URL(input), opts));
  }
}
out('URL.canParse', URL.canParse('https://a/'), URL.canParse('a'), URL.canParse('a', 'https://b/'), URL.canParse('a', 'b'));
out('URL.parse', URL.parse('a', 'https://b/c')?.href, URL.parse('a'));
out('fileURLToPath', url.fileURLToPath('file:///a/b%20c'), shown(attempt(() => url.fileURLToPath('file://host/a'))),
  shown(attempt(() => url.fileURLToPath('file:///a%2Fb'))), shown(attempt(() => url.fileURLToPath('https://a/'))));
out('pathToFileURL', url.pathToFileURL('/a b/#c?d').href, url.pathToFileURL('/x/', { windows: true }).href,
  url.pathToFileURL('\\\\server\\share\\f', { windows: true }).href, url.pathToFileURL('C:\\a\\b', { windows: true }).href);
out('legacy', url.parse('http://u:p@münchen.de:8/a?b#c').host, url.resolve('http://a/b/c', '../d'),
  url.format({ protocol: 'http', host: 'münchen.de', pathname: '/x' }));
out('import.meta.url', require('path').basename(url.pathToFileURL(__filename).href));
out('inspect', require('util').inspect(new URL('https://a:b@c/d?e#f')).split('\n').length);
out('long', (() => {
  const u = new URL('https://a/' + 'x/'.repeat(50000) + '?' + 'q'.repeat(100000));
  return [u.href.length, u.pathname.length, u.search.length, components()];
})());

out('-- worker');
const w = new Worker(`
  const { internalBinding } = require('internal/test/binding');
  const { parentPort } = require('worker_threads');
  const b = internalBinding('url');
  b.parse('https://worker.example:5/x?y#z', undefined, false);
  parentPort.postMessage([...b.urlComponents]);
`, { eval: true });
original.fill(1);
w.on('message', (m) => out('worker', m, [...original].join()));
w.on('exit', (code) => out('worker exit', code));
