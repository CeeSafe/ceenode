'use strict';
// internalBinding('cares_wrap') as Node gives it: the binding's shape; canonicalizeIP, convertIpv6StringToBuffer and
// strerror; getaddrinfo and getnameinfo of local names and addresses, with every family, order and flag; a channel's
// servers and local addresses; and queries of every type, answered by a DNS server here, over UDP and TCP, with records
// of every kind, errors, no data, malformed answers, timeouts, cancels, refused connections and reverse lookups; the
// async_hooks events and the active resources of each; and dns's own API over it all. Run with --expose-internals.
const { internalBinding } = require('internal/test/binding');
const async_hooks = require('async_hooks');
const dgram = require('dgram');
const dns = require('dns');
const net = require('net');
const util = require('util');
const b = internalBinding('cares_wrap');
const { ChannelWrap, QueryReqWrap, GetAddrInfoReqWrap, GetNameInfoReqWrap } = b;
const out = (...a) => console.log(...a);
const desc = (o, k) => {
  const x = Object.getOwnPropertyDescriptor(o, k);
  let s = `${'value' in x ? typeof x.value : 'accessor'}:${x.writable ? 'w' : ''}${x.enumerable ? 'e' : ''}${x.configurable ? 'c' : ''}`;
  if (typeof x.value === 'function') s += `:${x.value.name}/${x.value.length}`;
  else if (typeof x.value === 'number') s += `=${x.value}`;
  return s;
};
const keys = (o) => Reflect.ownKeys(o).map((k) => `${String(k)}:${desc(o, k)}`).join(' ');
const attempt = (f) => {
  try { return show(f()); } catch (e) { return `threw ${e && e.constructor && e.constructor.name} ${e && e.code} ${e && e.message}`; }
};
// A value with its holes, its own keys in order, and ArrayBuffers' bytes.
function show(v) {
  if (v instanceof ArrayBuffer) return `ArrayBuffer(${Buffer.from(v).toString('hex')})`;
  if (Buffer.isBuffer(v)) return `Buffer(${v.toString('hex')})`;
  if (Array.isArray(v)) {
    const items = [];
    for (let i = 0; i < v.length; i++) items.push(i in v ? show(v[i]) : '<hole>');
    return `[${items.join(', ')}]`;
  }
  if (v && typeof v === 'object') {
    return `{${Reflect.ownKeys(v).map((k) => `${String(k)}${'value' in Object.getOwnPropertyDescriptor(v, k) ? '' : '(accessor)'}: ${show(v[k])}`).join(', ')}}`;
  }
  if (typeof v === 'string') return JSON.stringify(v);
  return String(v);
}

// The binding's shape. AsyncWrap's methods, under the prototypes, are in async-owners-dump.js.
out('keys', keys(b));
for (const C of [GetAddrInfoReqWrap, GetNameInfoReqWrap, QueryReqWrap, ChannelWrap]) out(C.name, keys(C.prototype));
out('instance', keys(new QueryReqWrap()), Object.getPrototypeOf(new GetAddrInfoReqWrap()) === GetAddrInfoReqWrap.prototype);

// The functions that need no lookup.
const ips = ['1.2.3.4', '::1', '0:0::0:1', '::ffff:1.2.3.4', '1.2.3', '01.2.3.4', '255.255.255.255', '256.1.1.1', 'x', '',
  5, null, undefined, {}, '[::1]', 'fe80::1%eth0', '1.2.3.4 ', '1.2.3.4\0junk', '::1\0', '2001:DB8::0:1', '1:2:3:4:5:6:7:8',
  '1:2:3:4:5:6:7:8:9', '::ffff:0:0', '::1.2.3.4', 'é', { toString: () => '::2' }];
out('canonicalizeIP', ips.map((x) => attempt(() => b.canonicalizeIP(x))).join(' '));
out('canonicalizeIP symbol', attempt(() => b.canonicalizeIP(Symbol('s'))), attempt(() => b.canonicalizeIP()));
for (const x of ['::1', '1:2:3:4:5:6:7:8', '::ffff:1.2.3.4', '1.2.3.4', 'x', '', undefined, 6, '::1\0x']) {
  out('convertIpv6StringToBuffer', JSON.stringify(x), attempt(() => b.convertIpv6StringToBuffer(x)));
}
const codes = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 99,
  -1, -1000, -1001, '4', 2 ** 31, 2 ** 32 + 4, 1.9, -0.5, NaN, null, undefined, true, { valueOf: () => 12 }];
for (const c of codes) out('strerror', show(c), attempt(() => b.strerror(c)));
out('strerror none', attempt(() => b.strerror()));

// A DNS server: answers come from `zone`, by name and type, over UDP and over TCP on the same port.
const T = { A: 1, NS: 2, CNAME: 5, SOA: 6, PTR: 12, MX: 15, TXT: 16, AAAA: 28, SRV: 33, NAPTR: 35, OPT: 41, TLSA: 52,
  ANY: 255, CAA: 257 };
const u8 = (n) => Buffer.from([n]);
const u16 = (n) => { const x = Buffer.alloc(2); x.writeUInt16BE(n); return x; };
const u32 = (n) => { const x = Buffer.alloc(4); x.writeUInt32BE(n >>> 0); return x; };
const dnsName = (n) => Buffer.concat([...(n === '' ? [] : n.split('.')).map((l) => {
  const x = Buffer.from(l, 'latin1');
  return Buffer.concat([u8(x.length), x]);
}), u8(0)]);
const str = (s) => { const x = Buffer.isBuffer(s) ? s : Buffer.from(s, 'latin1'); return Buffer.concat([u8(x.length), x]); };
const v4 = (a) => Buffer.from(a.split('.').map(Number));
const v6 = (a) => b.convertIpv6StringToBuffer(a);
const rec = {
  A: (a, ttl = 60) => [T.A, ttl, v4(a)],
  AAAA: (a, ttl = 60) => [T.AAAA, ttl, v6(a)],
  CNAME: (n) => [T.CNAME, 30, dnsName(n)],
  NS: (n) => [T.NS, 30, dnsName(n)],
  PTR: (n) => [T.PTR, 30, dnsName(n)],
  MX: (p, n) => [T.MX, 30, Buffer.concat([u16(p), dnsName(n)])],
  TXT: (...s) => [T.TXT, 30, Buffer.concat(s.map(str))],
  SRV: (p, w, port, n) => [T.SRV, 30, Buffer.concat([u16(p), u16(w), u16(port), dnsName(n)])],
  NAPTR: (o, p, f, s, r, n) => [T.NAPTR, 30, Buffer.concat([u16(o), u16(p), str(f), str(s), str(r), dnsName(n)])],
  SOA: (m, r, ...nums) => [T.SOA, 30, Buffer.concat([dnsName(m), dnsName(r), ...nums.map(u32)])],
  CAA: (flags, tag, value) => [T.CAA, 30, Buffer.concat([u8(flags), str(tag), Buffer.from(value, 'latin1')])],
  TLSA: (u, s, m, data) => [T.TLSA, 30, Buffer.concat([u8(u), u8(s), u8(m), Buffer.from(data, 'hex')])],
  RAW: (type, data) => [type, 30, data],
};
const soa = rec.SOA('ns1.test', 'admin.test', 2024010101, 3600, 0x80000000, 0xffffffff, 300);
const zone = {
  'a.test': [rec.A('1.2.3.4', 60), rec.A('5.6.7.8', 0x7fffffff), rec.A('9.9.9.9', 0x80000000), rec.AAAA('2001:db8::1', 5),
    rec.AAAA('::ffff:1.2.3.4', 0)],
  'cname.test': [rec.CNAME('a.test'), rec.A('1.2.3.4', 20)],
  'mx.test': [rec.MX(10, 'mail.test'), rec.MX(0, ''), rec.MX(65535, 'b.mail.test')],
  'ns.test': [rec.NS('ns1.test'), rec.NS('ns2.test')],
  'ptr.test': [rec.PTR('host.test'), rec.PTR('other.test')],
  'txt.test': [rec.TXT('v=spf1', ' -all'), rec.TXT(''), rec.TXT('é\u00ff', 'x'.repeat(255))],
  'emptytxt.test': [rec.TXT('a'), rec.TXT()],
  'srv.test': [rec.SRV(1, 2, 443, 'svc.test'), rec.SRV(65535, 0, 0, '')],
  'naptr.test': [rec.NAPTR(100, 10, 'S', 'SIP+D2U', '', '_sip._udp.test'), rec.NAPTR(1, 2, '', '', '!^.*$!x!', '')],
  'soa.test': [soa],
  'caa.test': [rec.CAA(0, 'issue', 'ca.test'), rec.CAA(128, 'iodef', 'mailto:x@test'), rec.CAA(1, 'tbs', 'v')],
  'emptycaa.test': [rec.CAA(0, 'issue', '')],
  'tlsa.test': [rec.TLSA(3, 1, 1, 'deadbeef'), rec.CNAME('x.test'), rec.TLSA(0, 0, 0, '00')],
  'all.test': [rec.A('1.1.1.1', 1), rec.AAAA('::2', 2), rec.MX(5, 'mx.all.test'), rec.NS('ns.all.test'),
    rec.TXT('one', 'two'), rec.SRV(1, 1, 1, 'srv.all.test'), rec.PTR('ptr.all.test'),
    rec.NAPTR(1, 1, 'U', 'E2U+sip', '!x!', 'n.test'), soa, rec.TLSA(1, 0, 2, 'cafe'), rec.CAA(0, 'issue', 'all')],
  'anycname.test': [rec.CNAME('target.test'), rec.TXT('t')],
  'anysoa.test': [rec.TXT('first'), soa, rec.SOA('second.test', 'h.test', 1, 2, 3, 4, 5)],
  'latin.test': [rec.CNAME('\u00e9t\u00e9.test'), rec.MX(1, 'ma\u00efl.test'), rec.TXT('caf\u00e9')],
  'many.test': Array.from({ length: 40 }, (_, i) => rec.A(`10.0.${i >> 8}.${i & 255}`, i)),
  '3.2.1.10.in-addr.arpa': [rec.PTR('ten.test'), rec.PTR('alias.test')],
  '1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.8.b.d.0.1.0.0.2.ip6.arpa': [rec.PTR('six.test')],
  'badtxt.test': [rec.RAW(T.TXT, Buffer.from([5, 0x61]))],
  'badmx.test': [rec.RAW(T.MX, Buffer.from([0]))],
  'badsoa.test': [rec.RAW(T.SOA, Buffer.concat([dnsName('a.test'), dnsName('b.test'), u32(1)]))],
};
const special = {
  'nx.test': { rcode: 3 }, 'servfail.test': { rcode: 2 }, 'refused.test': { rcode: 5 }, 'notimp.test': { rcode: 4 },
  'formerr.test': { rcode: 1 }, 'drop.test': { drop: true }, 'empty.test': { answers: [] },
  'tc.test': { tcp: [rec.A('7.7.7.7', 77), rec.TXT('over tcp')] }, 'short.test': { raw: 'short' },
  'badrdlen.test': { answers: [rec.RAW(T.A, Buffer.from([1, 2, 3]))] }, 'wrongid.test': { raw: 'wrongid' },
  'otherq.test': { raw: 'otherq' },
};
const seen = [];

function parseQuery(q) {
  let at = 12;
  const labels = [];
  while (q[at] !== 0) { labels.push(q.subarray(at + 1, at + 1 + q[at]).toString('latin1')); at += q[at] + 1; }
  at += 1;
  return { id: q.readUInt16BE(0), name: labels.join('.'), type: q.readUInt16BE(at), question: q.subarray(12, at + 4) };
}

function answer(q, tcp) {
  const { id, name, type, question } = parseQuery(q);
  const key = name.toLowerCase();
  seen.push(`${tcp ? 'tcp' : 'udp'} ${name} ${type}`);
  const s = special[key] || {};
  if (s.drop) return null;
  let records = s.answers || zone[key] || [];
  let flags = 0x8180 | (s.rcode || 0);
  if (s.tcp) { if (tcp) records = s.tcp; else { flags |= 0x0200; records = []; } }
  if (key.endsWith('echo.test')) records = [rec.TXT(name)];
  if (type !== T.ANY && !s.answers) {
    records = records.filter((r) => r[0] === type || (r[0] === T.CNAME && type !== T.CNAME && key === 'cname.test') ||
      (type === T.TLSA && key === 'tlsa.test'));
  }
  const header = Buffer.concat([u16(id), u16(flags), u16(1), u16(records.length), u16(0), u16(0)]);
  const body = records.map(([t, ttl, data]) => Buffer.concat([dnsName(name), u16(t), u16(1), u32(ttl), u16(data.length), data]));
  const packet = Buffer.concat([header, question, ...body]);
  if (s.raw === 'short') return packet.subarray(0, packet.length - 3);
  if (s.raw === 'wrongid') { packet.writeUInt16BE(id ^ 1, 0); return packet; }
  if (s.raw === 'otherq') return Buffer.concat([header, dnsName('other.test'), u16(type), u16(1)]);
  return packet;
}

let udp, tcp, port, refusedPort;
async function startServer() {
  udp = dgram.createSocket('udp4');
  udp.on('message', (m, r) => { const a = answer(m, false); if (a) udp.send(a, r.port, r.address); });
  await new Promise((resolve) => udp.bind(0, '127.0.0.1', resolve));
  port = udp.address().port;
  tcp = net.createServer((sock) => {
    let data = Buffer.alloc(0);
    sock.on('data', (d) => {
      data = Buffer.concat([data, d]);
      while (data.length >= 2 && data.length >= 2 + data.readUInt16BE(0)) {
        const m = data.subarray(2, 2 + data.readUInt16BE(0));
        data = data.subarray(2 + m.length);
        const a = answer(m, true);
        if (a) sock.write(Buffer.concat([u16(a.length), a]));
      }
    });
    sock.on('error', () => {});
  });
  await new Promise((resolve) => tcp.listen(port, '127.0.0.1', resolve));
  const gone = dgram.createSocket('udp4');
  await new Promise((resolve) => gone.bind(0, '127.0.0.1', resolve));
  refusedPort = gone.address().port;
  await new Promise((resolve) => gone.close(resolve));
}

// A query on the binding: what oncomplete gets.
function query(ch, method, name) {
  return new Promise((resolve) => {
    const req = new QueryReqWrap();
    let r;
    req.oncomplete = (...args) => resolve(`${method}(${JSON.stringify(name)}) -> ${r} ${args.map(show).join(' ')}`);
    r = ch[method](req, name);
    if (r !== 0) resolve(`${method}(${JSON.stringify(name)}) -> ${r} sync`);
  });
}

function lookup(host, family, flags, order) {
  return new Promise((resolve) => {
    const req = new GetAddrInfoReqWrap();
    let r;
    req.oncomplete = (status, addresses) => resolve(`${r} ${status} ${show(addresses)}`);
    r = b.getaddrinfo(req, host, family, flags, order);
    if (r !== 0) resolve(`${r} sync`);
  });
}

function lookupService(ip, p) {
  return new Promise((resolve) => {
    const req = new GetNameInfoReqWrap();
    let r;
    req.oncomplete = (status, host, service) => resolve(`${r} ${status} ${show(host)} ${show(service)}`);
    r = b.getnameinfo(req, ip, p);
    if (r !== 0) resolve(`${r} sync`);
  });
}

const resources = () => process.getActiveResourcesInfo().filter((x) => /Info|Query|Channel|DNS/i.test(x)).join(',');

async function main() {
  // getaddrinfo and getnameinfo.
  const { AF_INET, AF_INET6, AF_UNSPEC, AI_ADDRCONFIG, AI_ALL, AI_V4MAPPED } = b;
  for (const host of ['localhost', '127.0.0.1', '::1', '1.2.3.4', '::ffff:1.2.3.4', '0x7f.1', '', 'ip6-localhost']) {
    for (const family of [0, 4, 6]) {
      for (const order of [0, 1, 2]) out('getaddrinfo', JSON.stringify(host), family, order, await lookup(host, family, 0, order));
    }
  }
  for (const flags of [AI_ADDRCONFIG, AI_ALL | AI_V4MAPPED, AI_V4MAPPED, '32', 1.5, undefined, -1 >>> 31]) {
    out('getaddrinfo flags', show(flags), await lookup('localhost', 6, flags, 0), await lookup('1.2.3.4', 6, flags, 0));
  }
  for (const order of [3, 257, 258, 2 ** 32 - 1]) out('getaddrinfo order', order, await lookup('localhost', 0, 0, order));
  out('getaddrinfo constants', AF_INET, AF_INET6, AF_UNSPEC);
  for (const [ip, p] of [['127.0.0.1', 0], ['127.0.0.1', 80], ['::1', 22], ['127.0.0.1', 65535], ['127.0.0.1', 65536],
    ['1.2.3.4', 1], ['::ffff:127.0.0.1', 443]]) {
    out('getnameinfo', ip, p, await lookupService(ip, p));
  }
  out('getaddrinfo IDNA', await lookup('LOCALHOST', 4, 0, 0), await lookup('l\u0331ocalhost', 4, 0, 0) !== undefined);

  // Active resources and oncomplete's receiver and arguments.
  await new Promise((resolve) => {
    const req = new GetAddrInfoReqWrap();
    req.extra = 1;
    req.oncomplete = function(...args) {
      out('getaddrinfo receiver', this === req, args.length, 'during:', resources());
      setImmediate(() => { out('after:', JSON.stringify(resources())); resolve(); });
    };
    b.getaddrinfo(req, 'localhost', 4, 0, 0);
    out('getaddrinfo pending:', resources());
  });
  await new Promise((resolve) => {
    const req = new GetNameInfoReqWrap();
    req.oncomplete = function(...args) {
      out('getnameinfo receiver', this === req, args.length, 'during:', resources());
      setImmediate(() => { out('after:', JSON.stringify(resources())); resolve(); });
    };
    b.getnameinfo(req, '127.0.0.1', 80);
    out('getnameinfo pending:', resources());
  });
  for (const oncomplete of [undefined, 5, null]) {
    const req = new GetAddrInfoReqWrap();
    req.oncomplete = oncomplete;
    out('getaddrinfo no oncomplete', b.getaddrinfo(req, 'localhost', 4, 0, 0));
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  // A channel's servers and local addresses.
  const ch = new ChannelWrap(-1, 4, 0);
  out('servers', show(ch.getServers()));
  for (const list of [[[4, '127.0.0.1', 53]], [[6, '::1', 5353], [4, '10.0.0.1', 1]], [[4, '1.2.3.4', -1]],
    [[4, '1.2.3.4', 65536]], [[4, '1.2.3.4', 70000]], [[4, 'x', 53], [4, '1.1.1.1', 53]], [[4, '1.1.1.1', 53], [4, 'x', 53]],
    [[6, '1.2.3.4', 53]], [[4, '::1', 53]], [[4, '1.2.3.4', '53']], [['4', '9.9.9.9', 53.9]], [[6, 'fe80::1%lo', 53]],
    [[4, '1.2.3.4\0x', 53]], [[4, ' 1.2.3.4', 53]], [], [[4, '8.8.8.8', 53], [4, '8.8.8.8', 53]]]) {
    out('setServers', show(list), attempt(() => ch.setServers(list)), show(ch.getServers()));
  }
  const counted = [];
  const element = [{ valueOf: () => { counted.push('family'); return 4; } }, '1.2.3.4',
    { valueOf: () => { counted.push('port'); return 99; } }];
  out('setServers valueOf', ch.setServers([element]), counted.join(','), show(ch.getServers()));
  for (const args of [['1.2.3.4', undefined], ['::1', undefined], ['1.2.3.4', '::1'], ['::1', '1.2.3.4'],
    ['1.2.3.4', '5.6.7.8'], ['::1', '::2'], ['x', undefined], ['1.2.3.4', 'x'], ['0.0.0.0', '::']]) {
    out('setLocalAddress', show(args), attempt(() => ch.setLocalAddress(...args)));
  }
  out('cancel idle', show(ch.cancel()));

  await startServer();

  // Queries of each type.
  const q = new ChannelWrap(300, 1, 0);
  q.setServers([[4, '127.0.0.1', port]]);
  out('query servers', show(q.getServers()).replace(String(port), 'PORT'));
  const methods = ['queryA', 'queryAaaa', 'queryAny', 'queryCaa', 'queryCname', 'queryMx', 'queryNaptr', 'queryNs',
    'queryPtr', 'querySrv', 'querySoa', 'queryTlsa', 'queryTxt'];
  const names = ['a.test', 'cname.test', 'mx.test', 'ns.test', 'ptr.test', 'txt.test', 'srv.test', 'naptr.test', 'soa.test',
    'caa.test', 'tlsa.test', 'all.test', 'anycname.test', 'anysoa.test', 'latin.test', 'empty.test'];
  for (const name of names) for (const method of methods) out(await query(q, method, name));
  for (const name of ['many.test', 'nx.test', 'servfail.test', 'refused.test', 'notimp.test', 'formerr.test',
    'tc.test', 'short.test', 'badrdlen.test', 'wrongid.test', 'otherq.test', 'badtxt.test', 'badmx.test', 'badsoa.test',
    'drop.test', 'emptytxt.test', 'emptycaa.test', 'A.TEST', 'a.test.', 'b\u00fccher.echo.test', '\u00e9.echo.test', 'echo.test', '', '.', 'x..test',
    `${'x'.repeat(64)}.test`, `${'x.'.repeat(130)}test`, 'a\0b.test', '\ud800.echo.test', 'xn--zz.echo.test']) {
    out(await query(q, 'queryA', name));
  }
  out(await query(q, 'queryCaa', 'emptycaa.test'));
  for (const name of ['many.test', 'tc.test', 'echo.test', 'b\u00fccher.echo.test', '\u00e9.echo.test', 'A\0b.echo.test',
    'xn--zz.echo.test', 'badtxt.test', 'badsoa.test', 'emptytxt.test', 'emptycaa.test', 'nx.test']) {
    out(await query(q, 'queryAny', name));
    out(await query(q, 'queryTxt', name));
  }
  for (const name of ['10.1.2.3', '2001:db8::1', '127.0.0.1', '10.9.9.9', 'x', '', '1.2.3', '::1%lo', '10.1.2.3\0x']) {
    out(await query(q, 'getHostByAddr', name));
  }
  out('seen', seen.join(' | '));

  // The order of oncomplete and immediates, and queries answered at once.
  await new Promise((resolve) => {
    const order = [];
    setImmediate(() => order.push('immediate before'));
    const req = new QueryReqWrap();
    req.oncomplete = (code) => order.push(`oncomplete ${code}`);
    q.queryA(req, `${'x'.repeat(64)}.test`);
    setImmediate(() => order.push('immediate after'));
    order.push('sync');
    setTimeout(() => { out('order', order.join(', ')); resolve(); }, 30);
  });
  await new Promise((resolve) => {
    const order = [];
    const reqs = ['a', 'b', 'c'].map((tag) => {
      const req = new QueryReqWrap();
      req.oncomplete = (code) => {
        order.push(`${tag} ${code} active=${resources()}`);
        if (order.length === 3) { out('cancelled', order.join(', ')); resolve(); }
      };
      q.queryA(req, `${tag}.drop.test`);
      return req;
    });
    out('pending:', JSON.stringify(resources()), q.setServers([[4, '1.1.1.1', 53]]));
    q.cancel();
    out('cancel called', reqs.length, q.setServers([[4, '127.0.0.1', port]]));
  });
  out(await query(q, 'queryA', 'drop.test'));
  out('timeout seen', seen.filter((x) => x.includes('drop')).length);

  // A query whose oncomplete throws, and one with no oncomplete.
  const plain = new QueryReqWrap();
  out('no oncomplete', q.queryA(plain, 'a.test'));
  await new Promise((resolve) => setTimeout(resolve, 50));
  await new Promise((resolve) => {
    process.once('uncaughtException', (e) => { out('uncaught', e.message); resolve(); });
    const req = new QueryReqWrap();
    req.oncomplete = () => { throw new Error('from oncomplete'); };
    q.queryA(req, 'a.test');
  });

  // Refused, and several servers.
  const refused = new ChannelWrap(300, 2, 0);
  refused.setServers([[4, '127.0.0.1', refusedPort]]);
  out(await query(refused, 'queryA', 'a.test'));
  refused.setServers([[4, '127.0.0.1', refusedPort], [4, '127.0.0.1', port]]);
  out(await query(refused, 'queryA', 'a.test'));
  out(await query(refused, 'queryTxt', 'txt.test'));

  // A channel with a maximum timeout, and one dropped with a query pending.
  const capped = new ChannelWrap(100, 2, 150);
  capped.setServers([[4, '127.0.0.1', port]]);
  const start = Date.now();
  out(await query(capped, 'queryA', 'drop.test'), Date.now() - start >= 100);
  await new Promise((resolve) => {
    let dropped = new ChannelWrap(100, 1, 0);
    dropped.setServers([[4, '127.0.0.1', port]]);
    const req = new QueryReqWrap();
    req.oncomplete = (code) => { out('dropped channel', code); resolve(); };
    dropped.queryA(req, 'drop.test');
    dropped = null;
    if (global.gc) global.gc();
  });

  // async_hooks. When destroy comes is the loop's business, and Edge.js's queue for it runs on another turn than Node's:
  // the destroys are shown apart.
  const events = [];
  const destroyed = [];
  const ids = new Map();
  const id = (n) => { if (!ids.has(n)) ids.set(n, ids.size); return ids.get(n); };
  const ours = new Set();
  const hook = async_hooks.createHook({
    init(asyncId, type, trigger, resource) {
      if (!/DNSCHANNEL|QUERYWRAP|GETADDRINFOREQWRAP|GETNAMEINFOREQWRAP/.test(type)) return;
      ours.add(asyncId);
      events.push(`init ${type} ${id(asyncId)} resource:${resource && resource.constructor && resource.constructor.name}`);
    },
    before(asyncId) { if (ours.has(asyncId)) events.push(`before ${id(asyncId)}`); },
    after(asyncId) { if (ours.has(asyncId)) events.push(`after ${id(asyncId)}`); },
    destroy(asyncId) { if (ours.has(asyncId)) destroyed.push(id(asyncId)); },
  }).enable();
  const hooked = new ChannelWrap(300, 1, 0);
  hooked.setServers([[4, '127.0.0.1', port]]);
  out(await query(hooked, 'queryA', 'a.test'));
  out(await query(hooked, 'queryA', 'nx.test'));
  out('lookup', await lookup('localhost', 4, 0, 0));
  out('lookupService', await lookupService('127.0.0.1', 80));
  await new Promise((resolve) => setTimeout(resolve, 20));
  hook.disable();
  out('hooks', events.join(', '));
  out('destroyed', destroyed.sort((x, y) => x - y).join(','));

  // dns's API.
  const resolver = new dns.Resolver({ timeout: 300, tries: 1 });
  resolver.setServers([`127.0.0.1:${port}`]);
  const call = (f, ...args) => new Promise((resolve) => {
    try {
      resolver[f](...args, (err, ...res) => resolve(`${f}(${args.map(show).join(', ')}) ${err ? `${err.code} ${err.syscall} ${err.hostname}` : res.map(show).join(' ')}`));
    } catch (e) {
      resolve(`${f}(${args.map(show).join(', ')}) threw ${e.code} ${e.message}`);
    }
  });
  out(await call('resolve4', 'a.test'));
  out(await call('resolve4', 'a.test', { ttl: true }));
  out(await call('resolve6', 'a.test', { ttl: true }));
  out(await call('resolveAny', 'all.test'));
  for (const f of ['resolveCname', 'resolveMx', 'resolveNs', 'resolvePtr', 'resolveTxt', 'resolveSrv', 'resolveNaptr',
    'resolveSoa', 'resolveCaa', 'resolveTlsa']) {
    out(await call(f, f.slice(7).toLowerCase() + '.test'));
  }
  out(await call('resolve', 'mx.test', 'MX'));
  out(await call('resolve4', 'nx.test'));
  out(await call('resolve4', 'servfail.test'));
  out(await call('reverse', '10.1.2.3'));
  out(await call('reverse', 'x'));
  out('getServers', show(resolver.getServers()).replace(String(port), 'PORT'));
  const pr = new dns.promises.Resolver({ timeout: 300, tries: 1 });
  pr.setServers([`127.0.0.1:${port}`]);
  out('promises', show(await pr.resolve4('a.test', { ttl: true })), show(await pr.resolveTxt('txt.test')),
    await pr.resolve4('nx.test').catch((e) => `${e.code} ${e.syscall}`));
  const cancelled = new Promise((resolve) => resolver.resolve4('drop.test', (e) => resolve(`${e.code} ${e.message}`)));
  resolver.cancel();
  out('cancel', await cancelled);
  out('lookup', show(await dns.promises.lookup('localhost', { all: true, order: 'ipv4first' })),
    show(await dns.promises.lookup('localhost', { family: 6 })), show(await dns.promises.lookupService('127.0.0.1', 80)));
  out('lookup error', await dns.promises.lookup('', { family: 4 }).then(show, (e) => `${e.code} ${e.syscall}`));
  dns.lookup('localhost', { all: true }, (e, a) => out('lookup callback', e, show(a)));
  await new Promise((resolve) => setTimeout(resolve, 20));

  udp.close();
  tcp.close();
}

main().then(() => out('done'), (e) => { out('failed', e && e.stack); process.exitCode = 1; });
