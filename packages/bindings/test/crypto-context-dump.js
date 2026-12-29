'use strict';
// What the crypto binding's secure contexts and root certificates give, for Node and for CeeSafe's binding: the same lines.
// Needs --expose-internals, and Node's test/fixtures in FIXTURES. Runs itself again, for how a process is started.
const { internalBinding } = require('internal/test/binding');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { once } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const tls = require('tls');
const util = require('util');
const b = internalBinding('crypto');
const fixtures = process.env.FIXTURES || '/work/node-src-24.13.1/test/fixtures';
const keys = path.join(fixtures, 'keys');
const file = (name) => fs.readFileSync(path.join(keys, name));

const digest = (v) => crypto.createHash('sha1').update(v).digest('hex');
const show = (v) => {
  if (Buffer.isBuffer(v)) return `Buffer ${v.length} ${digest(v)}`;
  return util.inspect(v, { depth: 5, maxStringLength: null, breakLength: Infinity });
};
// OpenSSL's own lines have the thread's number and where it was built.
const plain = (text) => text.replace(/\b[0-9A-F]{12,16}:error:/g, 'error:').replace(/[^:]*\/deps\/openssl\//g, 'deps/openssl/').replaceAll('\n', '\\n');
const errorOf = (e) => [e?.name, e?.code, e?.message, e?.library, e?.reason, e?.function, e?.opensslErrorStack, Object.getPrototypeOf(e ?? {})?.constructor?.name, Object.keys(e ?? {})];
const tell = (name, f) => {
  let out;
  try { out = show(f()); } catch (e) { out = `throws ${show(errorOf(e))}`; }
  console.log(name, plain(out));
};
const list = (certs) => `${certs.length} ${digest(certs.join('|'))}`;

if (process.argv[2] === 'roots') {
  const c = new b.SecureContext();
  c.init(undefined, 0, 0);
  if (process.argv[3] === 'early') b.startLoadingCertificatesOffThread();
  if (process.argv[3] === 'use') c.addRootCerts();
  console.log('bundled', list(b.getBundledRootCertificates()), 'system', list(b.getSystemCACertificates()), 'extra', list(b.getExtraCACertificates()), 'default', list(tls.getCACertificates()));
  return;
}

const context = (least = 0, most = 0, method) => { const c = new b.SecureContext(); c.init(method, least, most); return c; };

// The class.
const { SecureContext } = b;
const describe = (o) => Object.entries(Object.getOwnPropertyDescriptors(o)).filter(([name]) => !['prototype', 'arguments', 'caller'].includes(name)).sort(([x], [y]) => (x < y ? -1 : 1))
  .map(([name, d]) => [name, d.enumerable, d.configurable, d.writable, typeof d.value === 'function' ? ['function', name === 'constructor' || d.value.name, d.value.length] : d.value, d.get && [d.get.name, d.get.length], d.set]);
tell('class', () => [SecureContext.name, SecureContext.length, describe(SecureContext)]);
for (const line of describe(SecureContext.prototype)) tell('prototype', () => line);
tell('instance', () => { const c = new SecureContext(); return [Reflect.ownKeys(c), String(c), util.inspect(c._external), /^\[External: [0-9a-f]{6,}\]$/.test(util.inspect(context()._external)), util.types.isExternal(c._external)]; });
for (const name of ['getBundledRootCertificates', 'getSystemCACertificates', 'getExtraCACertificates', 'getUserRootCertificates', 'resetRootCertStore', 'startLoadingCertificatesOffThread']) {
  const { enumerable, configurable, writable, value } = Object.getOwnPropertyDescriptor(b, name);
  tell(name, () => [enumerable, configurable, writable, value.name, value.length]);
}

// init(), and versions.
const versions = [0, 0x300, 0x301, 0x302, 0x303, 0x304, 0x305, 1, -1, 0xfefd];
const methods = [undefined, null, 5];
for (const name of ['SSLv2', 'SSLv3', 'SSLv23', 'TLS', 'TLSv1', 'TLSv1_1', 'TLSv1_2', 'TLSv1_3', 'DTLS', '']) for (const side of ['', '_method', '_server_method', '_client_method', '_other_method']) methods.push(name + side);
methods.push('tls_method', 'TLS_method ', 'TLS_method\0x', '\0', 'ünknown_method');
for (const method of methods) {
  for (const [least, most] of [[0, 0], [0x302, 0x303], [0x304, 0x301]]) {
    tell(`init ${JSON.stringify(method)} ${least} ${most}`, () => { const c = context(least, most, method); return [c.getMinProto(), c.getMaxProto()]; });
  }
}
for (const version of versions.filter((v) => ![0x305, 1, -1, 0xfefd].includes(v))) {
  tell(`least ${version}`, () => { const c = context(); return [c.setMinProto(version), c.getMinProto(), c.getMaxProto()]; });
  tell(`most ${version}`, () => { const c = context(); return [c.setMaxProto(version), c.getMinProto(), c.getMaxProto()]; });
}

// Keys and certificates.
const names = fs.readdirSync(keys).sort();
for (const name of names.filter((n) => /\.(pem|key|crt|cer)$/.test(n))) {
  for (const pass of [undefined, '', 'password', 'wrong']) tell(`key ${name} ${pass}`, () => { const c = context(); return pass === undefined ? c.setKey(file(name)) : c.setKey(file(name), pass); });
  tell(`cert ${name}`, () => { const c = context(); return [c.setCert(file(name)), c.getCertificate(), c.getIssuer()]; });
  tell(`cert and roots ${name}`, () => { const c = context(); c.addRootCerts(); return [c.setCert(file(name).toString()), c.getCertificate(), c.getIssuer()]; });
  tell(`ca ${name}`, () => context().addCACert(file(name)));
  tell(`crl ${name}`, () => context().addCRL(file(name)));
  tell(`dh ${name}`, () => context().setDHParam(file(name)));
}
const one = (name) => file(name).toString();
const chains = {
  'agent1 ca1': ['agent1-cert.pem', 'ca1-cert.pem'],
  'ca1 agent1': ['ca1-cert.pem', 'agent1-cert.pem'],
  'agent1 agent2 ca1 ca1': ['agent1-cert.pem', 'agent2-cert.pem', 'ca1-cert.pem', 'ca1-cert.pem'],
  'agent6 ca3 ca1': ['agent6-cert.pem', 'ca3-cert.pem', 'ca1-cert.pem'],
  'leaf intermediate': ['leaf-from-intermediate-cert.pem', 'intermediate-ca.pem'],
  'agent1 key': ['agent1-cert.pem', 'agent1-key.pem'],
  'key agent1 key ca1': ['agent1-key.pem', 'agent1-cert.pem', 'agent1-key.pem', 'ca1-cert.pem'],
};
for (const [name, parts] of Object.entries(chains)) {
  const pem = parts.map(one).join('\n');
  tell(`chain ${name}`, () => { const c = context(); return [c.setCert(pem), c.getCertificate(), c.getIssuer()]; });
  tell(`chain damaged ${name}`, () => { const c = context(); return [c.setCert(pem.slice(0, -200)), c.getCertificate(), c.getIssuer()]; });
  tell(`chain broken ${name}`, () => { const c = context(); return [c.setCert(`${pem}\n-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n`), c.getCertificate(), c.getIssuer()]; });
  tell(`chain twice ${name}`, () => { const c = context(); c.setCert(one('agent2-cert.pem')); let error; try { c.setCert(pem); } catch (e) { error = e.message; } return [error, c.getCertificate(), c.getIssuer()]; });
}
for (const [cert, issuer] of [['agent1', 'ca1'], ['agent2', 'ca1'], ['agent3', 'ca2'], ['agent6', 'ca3'], ['agent10', 'ca4'], ['ca1', 'ca1']]) {
  tell(`issuer known ${cert} ${issuer}`, () => { const c = context(); c.addCACert(file(`${issuer}-cert.pem`)); c.setCert(file(`${cert}-cert.pem`)); return [c.getCertificate(), c.getIssuer()]; });
  tell(`issuer late ${cert} ${issuer}`, () => { const c = context(); c.setCert(file(`${cert}-cert.pem`)); c.addCACert(file(`${issuer}-cert.pem`)); return [c.getCertificate(), c.getIssuer()]; });
}
tell('key, then another cert', () => { const c = context(); c.setKey(file('agent1-key.pem')); return [c.setCert(file('agent2-cert.pem')), c.getCertificate()]; });
tell('cert, then another key', () => { const c = context(); c.setCert(file('agent2-cert.pem')); return c.setKey(file('agent1-key.pem')); });
tell('cert, then another kind of key', () => { const c = context(); c.setCert(file('agent2-cert.pem')); return c.setKey(file('ec-key.pem')); });
for (const text of ['', 'x', '\0', '-----BEGIN CERTIFICATE-----', '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n']) {
  for (const method of ['setKey', 'setCert', 'addCACert', 'addCRL', 'setDHParam']) tell(`${method} ${JSON.stringify(text)}`, () => { const c = context(); return [c[method](text), c.getCertificate(), c.getIssuer()]; });
}
tell('none', () => { const c = context(); return [c.getCertificate(), c.getIssuer(), new b.SecureContext().getCertificate()]; });
tell('dh auto', () => context().setDHParam(true));

// PKCS #12.
for (const name of names.filter((n) => /\.pfx$/.test(n))) {
  for (const pass of [undefined, '', 'sample', 'password', 'wrong', 'sam\0ple']) {
    tell(`pfx ${name} ${JSON.stringify(pass)}`, () => { const c = context(); const out = pass === undefined ? c.loadPKCS12(file(name)) : c.loadPKCS12(file(name), Buffer.from(pass)); return [out, c.getCertificate(), c.getIssuer()]; });
  }
}
for (const bytes of ['', 'x', file('agent1.pfx').subarray(0, 100), file('agent1-cert.pem')]) tell(`pfx ${bytes.length}`, () => context().loadPKCS12(Buffer.from(bytes), Buffer.from('sample')));
tell('pfx none', () => context().loadPKCS12());

// Lists.
const lists = ['', ':', 'x', 'ALL', 'HIGH:!aNULL', 'AES128-SHA', 'AES128-SHA:nothing', 'nothing:AES128-SHA', 'TLS_AES_128_GCM_SHA256', 'TLS_AES_128_GCM_SHA256:TLS_AES_256_GCM_SHA384', 'TLS_AES_128_GCM_SHA256:x', 'AES128-SHA\0x', 'P-256', 'prime256v1', 'P-256:P-384', 'X25519:P-256',
  'P-256:none', 'auto', 'auto:P-256', 'secp256k1', 'ffdhe2048', 'X25519MLKEM768', '?none:P-256', 'RSA+SHA256', 'RSA+SHA256:ECDSA+SHA384', 'rsa_pss_rsae_sha256', 'RSA+NONE', 'ed25519', '@SECLEVEL=0:ALL', '@SECLEVEL=9', 'DEFAULT@SECLEVEL=0', 'PSK', 'é', 'x'.repeat(5000), tls.DEFAULT_CIPHERS];
for (const text of lists) for (const method of ['setCiphers', 'setCipherSuites', 'setSigalgs', 'setECDHCurve']) tell(`${method} ${JSON.stringify(text.slice(0, 80))} ${text.length}`, () => context()[method](text));

// The rest.
for (const id of ['', 'x', 'x'.repeat(32), 'x'.repeat(33), 'é'.repeat(16), 'é'.repeat(17), 'a\0b']) tell(`session id ${id.length}`, () => context().setSessionIdContext(id));
for (const options of [0, 1, crypto.constants.SSL_OP_ALL, 2 ** 40, -1, 1.5, NaN, Infinity]) tell(`options ${options}`, () => context().setOptions(options));
for (const seconds of [0, 1, 300, 2 ** 31 - 1]) tell(`timeout ${seconds}`, () => context().setSessionTimeout(seconds));
tell('partial', () => context().setAllowPartialTrustChain());
tell('ticket keys', () => {
  const c = context();
  const first = c.getTicketKeys();
  const own = Buffer.from(Array.from({ length: 48 }, (_, i) => i));
  const out = [first.length, Buffer.isBuffer(first), first.equals(c.getTicketKeys()), first.equals(context().getTicketKeys()), c.setTicketKeys(own), c.getTicketKeys(), c.setTicketKeys(new DataView(own.buffer, own.byteOffset, 48))];
  own.fill(0);
  return [...out, c.getTicketKeys(), c.getTicketKeys() === c.getTicketKeys()];
});
tell('ticket keys before init', () => new b.SecureContext().getTicketKeys().length);
tell('ticket callback', () => context().enableTicketKeyCallback());
tell('close', () => { const c = context(); c.setCert(file('agent1-cert.pem')); c.addCACert(file('ca1-cert.pem')); return [c.close(), c.getCertificate(), c.getIssuer(), c.close(), c.init(undefined, 0, 0), c.getMinProto()]; });
tell('init twice', () => { const c = context(0x303, 0x303); c.setCert(file('agent1-cert.pem')); c.init(undefined, 0x302, 0x304); return [c.getMinProto(), c.getMaxProto()]; });
for (const [name, engine] of [['', ''], ['key', 'none'], ['x', '/none.so'], ['é', 'é']]) {
  tell(`engine key ${name} ${engine}`, () => context().setEngineKey(name, engine));
  tell(`engine ${engine}`, () => context().setClientCertEngine(engine));
}

// Roots. What a context has trusted goes on, whatever comes after.
tell('bundled', () => list(b.getBundledRootCertificates()));
tell('system', () => list(b.getSystemCACertificates()));
tell('extra', () => b.getExtraCACertificates());
tell('add roots', () => { const c = context(); return [c.addRootCerts(), c.addRootCerts(), c.addCACert(file('ca1-cert.pem')), c.addCRL(file('ca2-crl.pem'))]; });
const ca = (n) => one(`ca${n}-cert.pem`);
for (const [name, certs] of Object.entries({
  'none': [], 'one': [ca(1)], 'order': [ca(3), ca(1), ca(2)], 'twice': [ca(2), ca(1), ca(2), ca(1)], 'in one': [ca(1) + ca(2), ca(1)], 'bytes': [Buffer.from(ca(1)), new DataView(new Uint8Array(Buffer.from(ca(2))).buffer)],
  'number': [5], 'later number': [ca(1), 5], 'null': [null], 'no certificate': ['x'], 'empty text': [''], 'one and none': [ca(1), 'x'], 'broken': [ca(1), '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n'], 'key': [one('agent1-key.pem')],
  'damaged': [ca(1).slice(0, -100)], 'bundled': b.getBundledRootCertificates(), 'last': [ca(1)],
})) {
  tell(`reset ${name}`, () => b.resetRootCertStore(certs));
  tell(`given ${name}`, () => { const given = b.getUserRootCertificates(); return given.length > 5 ? list(given) : given; });
}

// What connections make of them.
const pair = (agent, more) => ({ key: file(`${agent}-key.pem`), cert: file(`${agent}-cert.pem`), ...more });
const connected = async (name, server, client) => {
  const seen = [];
  const s = tls.createServer(server, (c) => { seen.push(['server', c.authorized, String(c.authorizationError), c.getPeerCertificate()?.subject?.CN, c.isSessionReused()]); c.end('x'); });
  s.on('tlsClientError', (e) => seen.push(['client failed', e.code]));
  s.listen(0);
  await once(s, 'listening');
  let session;
  for (let round = 0; round < 2; round++) {
    const c = tls.connect({ port: s.address().port, rejectUnauthorized: false, checkServerIdentity: () => {}, ...client, session });
    c.on('session', (one) => { session = one; });
    c.on('secureConnect', () => {
      const chain = [];
      for (let at = c.getPeerCertificate(true); at?.subject && !chain.includes(at.subject.CN); at = at.issuerCertificate) chain.push(at.subject.CN);
      const own = c.getCertificate();
      seen.push(['client', c.authorized, String(c.authorizationError), c.getProtocol(), c.getCipher().name, c.isSessionReused(), chain, own?.subject?.CN, c.getEphemeralKeyInfo()]);
    });
    c.on('error', (e) => seen.push(['failed', e.code, e.message]));
    c.resume();
    await once(c, 'close').catch(() => {});
  }
  s.close();
  await once(s, 'close');
  // The two sides' lines come in either order.
  for (const line of seen.map((one) => show(one)).sort()) console.log(`${name}:`, plain(line));
};

const again = (name, args, env, more = 'use') => new Promise((done) => {
  const old = { ...process.env };
  for (const key of ['NODE_EXTRA_CA_CERTS', 'NODE_USE_SYSTEM_CA', 'NODE_OPTIONS', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_DEBUG_NATIVE']) delete old[key];
  execFile(process.execPath, ['--no-warnings', '--expose-internals', ...args, __filename, 'roots', more], { env: { ...old, ...env } }, (error, out, err) => {
    console.log(`${name}:`, error?.code ?? 0, (out + err).replaceAll(process.execPath, 'node').replaceAll('\n', '\\n'));
    done();
  });
});

(async () => {
  const two = { minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2' };
  await connected('default roots', pair('agent1'), {});
  b.resetRootCertStore([ca(2)]);
  await connected('other roots', pair('agent1'), {});
  await connected('own ca', pair('agent1'), { ca: ca(1) });
  await connected('chain', { key: file('agent6-key.pem'), cert: one('agent6-cert.pem') + one('ca3-cert.pem') }, { ca: ca(1) });
  await connected('partial', pair('leaf-from-intermediate'), { ca: file('intermediate-ca.pem'), allowPartialTrustChain: true });
  await connected('not partial', pair('leaf-from-intermediate'), { ca: file('intermediate-ca.pem') });
  await connected('client', pair('agent1', { requestCert: true, rejectUnauthorized: false, ca: ca(2) }), { ...pair('agent3'), ca: ca(1) });
  await connected('client of none', pair('agent1', { requestCert: true, rejectUnauthorized: false, ca: ca(2) }), pair('agent2'));
  await connected('revoked', pair('agent1', { requestCert: true, rejectUnauthorized: false, ca: ca(2), crl: file('ca2-crl.pem') }), pair('agent4'));
  await connected('not revoked', pair('agent1', { requestCert: true, rejectUnauthorized: false, ca: ca(2), crl: file('ca2-crl.pem') }), pair('agent3'));
  await connected('pfx', { pfx: file('agent1.pfx'), passphrase: 'sample', requestCert: true, rejectUnauthorized: false }, { pfx: file('agent1.pfx'), passphrase: 'sample' });
  await connected('two', pair('agent2', two), {});
  await connected('two dh', pair('agent2', { ...two, dhparam: file('dh2048.pem'), ciphers: 'DHE-RSA-AES128-GCM-SHA256' }), {});
  await connected('two dh auto', pair('agent2', { ...two, dhparam: 'auto', ciphers: 'DHE-RSA-AES128-GCM-SHA256' }), {});
  await connected('two curve', pair('agent2', { ...two, ecdhCurve: 'P-384' }), {});
  await connected('three curve', pair('agent2', { ecdhCurve: 'P-521' }), { ecdhCurve: 'P-521:X25519' });
  await connected('no curve', pair('agent2', { ecdhCurve: 'P-521' }), { ecdhCurve: 'P-256' });
  await connected('no cipher', pair('agent2', { ...two, ciphers: 'AES128-SHA256' }), { ciphers: 'AES256-SHA256' });
  await connected('sigalgs', pair('agent2', { sigalgs: 'RSA-PSS+SHA384' }), { sigalgs: 'RSA-PSS+SHA384' });
  await connected('no sigalgs', pair('agent2', { sigalgs: 'RSA-PSS+SHA384' }), { sigalgs: 'RSA-PSS+SHA256' });
  await connected('no version', pair('agent2', two), { minVersion: 'TLSv1.3' });
  await connected('old', pair('agent2', { minVersion: 'TLSv1', maxVersion: 'TLSv1', ciphers: 'DEFAULT@SECLEVEL=0' }), { minVersion: 'TLSv1', ciphers: 'DEFAULT@SECLEVEL=0' });

  // A process's roots, as it is started.
  const extra = path.join(keys, 'ca1-cert.pem');
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'roots-'));
  fs.writeFileSync(path.join(temporary, 'b.pem'), ca(2) + ca(3));
  fs.writeFileSync(path.join(temporary, 'a.pem'), ca(4));
  fs.writeFileSync(path.join(temporary, 'none'), 'x');
  fs.writeFileSync(path.join(temporary, 'part.pem'), ca(5) + '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n' + ca(6));
  fs.mkdirSync(path.join(temporary, 'c.pem'));
  fs.symlinkSync('b.pem', path.join(temporary, 'link'));
  fs.symlinkSync('nowhere', path.join(temporary, 'dead'));
  const own = { SSL_CERT_FILE: extra, SSL_CERT_DIR: temporary };
  for (const [name, args, env] of [
    ['plain', [], {}], ['extra', [], { NODE_EXTRA_CA_CERTS: extra }], ['extra missing', [], { NODE_EXTRA_CA_CERTS: '/nowhere/é.pem' }], ['extra directory', [], { NODE_EXTRA_CA_CERTS: '/' }], ['extra empty', [], { NODE_EXTRA_CA_CERTS: '' }],
    ['extra key', [], { NODE_EXTRA_CA_CERTS: path.join(keys, 'agent1-key.pem') }], ['extra part', [], { NODE_EXTRA_CA_CERTS: '/tmp/roots-part.pem' }],
    ['system', ['--use-system-ca'], {}], ['system file', ['--use-system-ca'], own], ['system none', ['--use-system-ca'], { SSL_CERT_FILE: '/nowhere', SSL_CERT_DIR: '/nowhere' }], ['system empty', ['--use-system-ca'], { SSL_CERT_FILE: '', SSL_CERT_DIR: '' }],
    ['system slash', ['--use-system-ca'], { ...own, SSL_CERT_DIR: `${temporary}/` }],
    ['no system', ['--no-use-system-ca'], own], ['system by env', [], { ...own, NODE_USE_SYSTEM_CA: '1' }], ['system by env 2', [], { ...own, NODE_USE_SYSTEM_CA: '2' }], ['system by env but no', ['--no-use-system-ca'], { ...own, NODE_USE_SYSTEM_CA: '1' }],
    ['system by options', [], { ...own, NODE_OPTIONS: '--use-system-ca' }], ['system by options but no', ['--no-use-system-ca'], { ...own, NODE_OPTIONS: '--use-system-ca' }],
    ['openssl', ['--use-openssl-ca'], own], ['openssl extra', ['--use-openssl-ca'], { ...own, NODE_EXTRA_CA_CERTS: extra }], ['bundled', ['--use-bundled-ca'], own], ['both', ['--use-openssl-ca', '--use-bundled-ca'], own],
    ['told', ['--use-system-ca'], { ...own, NODE_EXTRA_CA_CERTS: extra, NODE_DEBUG_NATIVE: 'crypto' }],
  ]) {
    if (name === 'extra part') fs.copyFileSync(path.join(temporary, 'part.pem'), '/tmp/roots-part.pem');
    await again(name, args, env);
    await again(`${name}, early`, args, env, 'early');
  }
  fs.rmSync(temporary, { recursive: true });
  fs.rmSync('/tmp/roots-part.pem');
})();
