// TLS over a stream (TLSWrap), printed so that two runtimes' outputs can be compared: the binding and its prototypes, a
// TLSWrap over nothing, handshakes of both versions with what each callback is given and each getter says, sessions,
// tickets, ALPN, SNI, OCSP, keys shared before, certificates and their chains, errors on both sides, writes and
// shutdowns with their requests and what streamBaseState has, where exceptions go, the async resources, a connection
// that is destroyed in each callback, and TLS in TLS.
// Run with --expose-internals, in Node's test folder or with TLS_KEYS as that of its fixtures/keys.
'use strict';
const { internalBinding } = require('internal/test/binding');
const async_hooks = require('async_hooks');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const tls = require('tls');
const { duplexPair } = require('stream');
const binding = internalBinding('tls_wrap');
const { TLSWrap } = binding;
const { WriteWrap, ShutdownWrap, streamBaseState } = internalBinding('stream_wrap');
const { TCP, constants: { SOCKET } } = internalBinding('tcp_wrap');
const { JSStream } = internalBinding('js_stream');
const { onpskexchange } = internalBinding('symbols');
const keys = process.env.TLS_KEYS || '/work/node-src-24.13.1/test/fixtures/keys';
const pem = (name) => fs.readFileSync(path.join(keys, `${name}.pem`));

const lines = [];
const out = (...a) => lines.push(a.map((x) => (typeof x === 'string' ? x : show(x))).join(' '));
function show(v, depth = 0) {
  if (typeof v === 'function') return `[function ${v.name}]`;
  if (v instanceof Error) {
    const more = Object.keys(v).filter((k) => k !== 'code').map((k) => `${k}=${show(v[k], 2)}`).join(' ');
    return `${v.name}: ${v.message.replace(/^[0-9A-F]+:/, '#:').replace(/[\w./-]+\.(cc|c):\d+/g, 'file')}${v.code ? ` [${v.code}]` : ''}${more ? ` {${more}}` : ''}`;
  }
  if (typeof v === 'bigint') return `${v}n`;
  if (typeof v === 'symbol') return v.toString();
  if (v === null || typeof v !== 'object') return typeof v === 'string' ? JSON.stringify(v) : String(v);
  if (ArrayBuffer.isView(v)) return `${v.constructor.name}(${v.byteLength}:${crypto.createHash('sha1').update(v).digest('hex').slice(0, 8)})`;
  if (depth > 3) return Array.isArray(v) ? '[...]' : '{...}';
  if (Array.isArray(v)) return `[${v.map((x) => show(x, depth + 1)).join(', ')}]`;
  return `{${Object.keys(v).map((k) => `${k}: ${show(v[k], depth + 1)}`).join(', ')}}`;
}
const attempt = (label, f) => { try { out(label, f()); } catch (e) { out(label, 'throws', e); } };
const tick = (n = 1) => new Promise((resolve) => { const f = () => (n-- > 0 ? setImmediate(f) : resolve()); f(); });
const size = (v) => (ArrayBuffer.isView(v) ? `${v.constructor.name} of ${v.byteLength > 0 ? 'some' : 'none'}` : show(v));
const base = () => Array.from(streamBaseState).join(',');
const caught = [];
process.on('uncaughtException', (e) => caught.push(show(e)));
process.on('exit', () => { if (caught.length) console.log('uncaught at the end', caught.join('; ')); });
const tellCaught = () => { for (const e of caught.splice(0)) out('  uncaught', e); };

// The binding.
out('binding', Object.keys(binding));
for (const k of Object.keys(binding)) out(' ', k, Object.getOwnPropertyDescriptor(binding, k));
const describe = (o) => Reflect.ownKeys(o).filter((k) => k !== 'arguments' && k !== 'caller').map((k) => {
  const d = Object.getOwnPropertyDescriptor(o, k);
  const flags = `${d.writable ? 'w' : '-'}${d.enumerable ? 'e' : '-'}${d.configurable ? 'c' : '-'}`;
  if (!('value' in d)) return `${String(k)} ${flags} ${d.get ? `get ${JSON.stringify(d.get.name)}/${d.get.length}` : ''} ${d.set ? `set ${JSON.stringify(d.set.name)}/${d.set.length}` : ''}`;
  return `${String(k)} ${flags} ${typeof d.value === 'function' ? `function ${JSON.stringify(d.value.name)}/${d.value.length}` : Object(d.value) === d.value ? typeof d.value : show(d.value)}`;
});
for (const line of describe(TLSWrap)) out('TLSWrap', line);
for (const line of describe(TLSWrap.prototype)) out('prototype', line);
for (let p = Object.getPrototypeOf(TLSWrap.prototype), i = 0; p && p !== Object.prototype; p = Object.getPrototypeOf(p), i++) for (const line of describe(p)) out(`above ${i}`, line);
out('function above', Object.getPrototypeOf(TLSWrap).name);

// A TLSWrap over nothing.
{
  const none = new TLSWrap();
  out('over nothing', Object.keys(none), none.getAsyncId() > 0, none.getProviderType());
  const args = {
    readStart: [], readStop: [], shutdown: [new ShutdownWrap()], useUserBuffer: [Buffer.alloc(4)], writev: [new WriteWrap(), [Buffer.from('a')], true],
    writeBuffer: [new WriteWrap(), Buffer.from('a')], writeAsciiString: [new WriteWrap(), 'a'], writeUtf8String: [new WriteWrap(), 'a'], writeUcs2String: [new WriteWrap(), 'a'], writeLatin1String: [new WriteWrap(), 'a'],
    setServername: ['a'], setVerifyMode: [true, true], receive: [Buffer.from('a')], loadSession: [Buffer.from('a')], setSession: [Buffer.from('a')], setOCSPResponse: [Buffer.from('a')],
    setALPNProtocols: [Buffer.from('\x01a')], setMaxSendFragment: [512], setPskIdentityHint: ['a'], exportKeyingMaterial: [4, 'a'], getPeerCertificate: [true],
  };
  for (const name of Object.keys(TLSWrap.prototype)) {
    if (name === 'onread' || name === '_externalStream') continue;
    if (typeof Object.getOwnPropertyDescriptor(TLSWrap.prototype, name).get === 'function') { attempt(`  ${name}`, () => none[name]); continue; }
    if (typeof TLSWrap.prototype[name] !== 'function') continue;
    attempt(`  ${name}()`, () => none[name](...(args[name] || [])));
  }
  attempt('  onread', () => none.onread);
  for (const name of ['start', 'getCipher', 'verifyError', 'fd', 'writeQueueSize', 'readStart']) {
    const d = Object.getOwnPropertyDescriptor(TLSWrap.prototype, name);
    attempt(`${name} on another`, () => (d.get || d.value).call({}));
    attempt(`${name} on a TCP`, () => (d.get || d.value).call(new TCP(SOCKET)));
  }
}

// Handles alone, over streams in JavaScript whose writes this passes on.
const agent1 = { key: pem('agent1-key'), cert: pem('agent1-cert') };
const contextOf = (o = {}) => tls.createSecureContext(o).context;
function pair(serverContext, clientContext, { log = false, before = () => {} } = {}) {
  const ends = ['server', 'client'].map((name) => {
    const js = new JSStream();
    js.queue = [];
    js.isClosing = () => false;
    js.onreadstart = () => 0;
    js.onreadstop = () => 0;
    js.onread = () => out(`  ${name}, read past TLS`, streamBaseState[0] > 0);
    js.onwrite = (req, bufs) => { js.queue.push(...bufs.map((b) => Buffer.from(b))); if (log) out(`  ${name} writes`, bufs.length > 0); setImmediate(() => { attempt(`  ${name} write over`, () => js.finishWrite(req, 0)); }); return 0; };
    js.onshutdown = (req) => { js.shut = true; setImmediate(() => { attempt(`  ${name} shutdown over`, () => js.finishShutdown(req, 0)); }); return 0; };
    const handle = binding.wrap(js, name === 'server' ? serverContext : clientContext, name === 'server', false);
    const told = [];
    handle.told = told;
    for (const event of ['onhandshakestart', 'onhandshakedone', 'onclienthello', 'onkeylog', 'onnewsession', 'oncertcb', 'onocspresponse', 'onerror']) {
      handle[event] = (...a) => { told.push(`${event}(${a.map((x) => (event === 'onhandshakestart' ? typeof x : event === 'onkeylog' ? String(x).split(' ')[0] : event === 'onnewsession' ? size(x) : show(x))).join(', ')})`); if (event === 'onnewsession') { handle.session = a[1]; handle.newSessionDone(); } };
    }
    handle.onread = (buffer) => { const n = streamBaseState[0]; told.push(`read ${n > 0 ? Buffer.from(buffer, streamBaseState[1], n).toString().slice(0, 20) : n}`); };
    handle.js = js;
    handle.name = name;
    return handle;
  });
  const [server, client] = ends;
  before(server, client);
  const run = async (rounds = 30) => {
    for (let i = 0; i < rounds; i++) {
      for (const [from, to] of [[client, server], [server, client]]) {
        for (const chunk of from.js.queue.splice(0)) attempt('', () => to.js.readBuffer(chunk));
      }
      await tick();
    }
    while (lines.at(-1) === ' undefined' || /^ {2}(server|client) (write|shutdown) over undefined$/.test(lines.at(-1))) lines.pop();
    for (let i = lines.length - 1; i >= 0; i--) if (lines[i] === ' undefined' || /^ {2}(server|client) (write|shutdown) over undefined$/.test(lines[i])) lines.splice(i, 1);
    for (const h of ends) for (const t of h.told.splice(0)) out(`  ${h.name}`, t);
    tellCaught();
  };
  return { server, client, run };
}
const getters = (h, live = true) => {
  for (const name of ['getCipher', 'verifyError', 'getEphemeralKeyInfo', 'getProtocol', 'isSessionReused', 'getServername', 'getALPNNegotiatedProtocol', 'getSharedSigalgs']) {
    if (live || ['getCipher', 'verifyError'].includes(name)) attempt(`  ${h.name}.${name}()`, () => h[name]());
  }
  for (const name of ['getFinished', 'getPeerFinished', 'getSession', 'getTLSTicket']) if (live || name.includes('Finished')) attempt(`  ${h.name}.${name}()`, () => size(h[name]()));
  for (const name of ['getCertificate', 'getPeerCertificate']) attempt(`  ${h.name}.${name}()`, () => { const c = h[name](); return c && [c.subject, c.serialNumber, c.fingerprint256]; });
  for (const name of ['getX509Certificate', 'getPeerX509Certificate']) attempt(`  ${h.name}.${name}()`, () => { const c = h[name](); return c && [c.serialNumber(), c.getIssuerCert()?.serialNumber()]; });
  out(`  ${h.name} fd`, h.fd, 'queue', h.writeQueueSize, 'read', h.bytesRead > 0, 'written', h.bytesWritten);
};
// Only where there is a cipher, without which Node stops.
const verified = (h) => (h.getCipher() ? h.verifyError() : 'no cipher');
// What a callback throws in start() is lost in Node when the stream in JavaScript under it is then asked to write: over a
// socket it is not.
const startOver = (p) => { try { p.client.start(); } catch { /* lost there */ } };
const chainOf = (c) => { const names = []; const seen = new Set(); while (c && !seen.has(c)) { seen.add(c); names.push(c.subject?.CN); c = c.issuerCertificate; } return names.concat(c ? 'itself' : 'none'); };

async function main() {
  for (const version of ['TLSv1.2', 'TLSv1.3']) {
    out('--', version);
    const { server, client, run } = pair(contextOf({ ...agent1, minVersion: version, maxVersion: version }), contextOf({ minVersion: version, maxVersion: version }), {
      before(s, c) { s.setVerifyMode(false, false); c.setVerifyMode(true, true); c.enableSessionCallbacks(); c.enableKeylogCallback(); s.enableKeylogCallback(); c.setServername('a.example'); },
    });
    for (const h of [server, client]) out(` before, ${h.name}`, h.getCipher(), h.getPeerCertificate(), h.getProtocol(), h.getSession(), h.isSessionReused(), h.getFinished(), h.getServername());
    attempt(' start', () => client.start());
    await run();
    getters(server);
    getters(client);
    const material = (h, ...a) => h.exportKeyingMaterial(...a);
    out(' keying', material(server, 32, 'label').equals(material(client, 32, 'label')), material(server, 32, 'label', Buffer.from('c')).equals(material(client, 32, 'label', Buffer.from('c'))),
        material(server, 32, 'label').equals(material(server, 32, 'label', Buffer.alloc(0))), material(server, 32, 'label').equals(material(server, 32, 'other')));
    attempt(' keying of a length', () => material(server, 0, 'label').length);
    attempt(' setMaxSendFragment', () => [server.setMaxSendFragment(511), server.setMaxSendFragment(512), server.setMaxSendFragment(16385), server.setMaxSendFragment(16384)]);
    // Writes, each with its request.
    for (const [name, ...args] of [['writeBuffer', Buffer.from('buffer')], ['writeLatin1String', 'latin1 é'], ['writeUtf8String', 'utf8 é'], ['writeUcs2String', 'ucs2'], ['writeAsciiString', 'ascii'], ['writeBuffer', Buffer.alloc(0)], ['writeBuffer', Buffer.alloc(100000, 'x')],
                                   ['writev', [Buffer.from('one'), Buffer.from('two')], true], ['writev', ['one', 'latin1', 'two', 'utf8'], false]]) {
      const req = new WriteWrap();
      req.oncomplete = function(...a) { client.told.push(`${name} over ${a.map((x) => (x === client ? 'handle' : show(x))).join(', ')} error ${show(this.error)}`); };
      attempt(` ${name}`, () => client[name](req, ...args));
      out('  state', base(), 'queue', client.writeQueueSize > 0);
      await run(4);
    }
    if (version === 'TLSv1.2') {
      attempt(' renegotiate', () => client.renegotiate());
      client.writeBuffer(new WriteWrap(), Buffer.from('again'));
      await run();
    } else attempt(' renegotiate', () => client.renegotiate());
    const shutdown = new ShutdownWrap();
    shutdown.oncomplete = (...a) => client.told.push(`shutdown over ${a.map((x) => (x === client ? 'the TLS handle' : x === client.js ? 'the handle under it' : show(x))).join(', ')}`);
    attempt(' shutdown', () => client.shutdown(shutdown));
    await run();
    out(' under', client.js.shut);
    attempt(' reading after the end', () => [server.readStart(), server.readStop()]);
    attempt(' destroySSL', () => client.destroySSL());
    attempt(' destroySSL again', () => client.destroySSL());
    getters(client, false);
    const late = new WriteWrap();
    late.oncomplete = () => client.told.push('late');
    attempt(' a write after', () => client.writeBuffer(late, Buffer.from('x')));
    out('  error', late.error, base());
    attempt(' reading after', () => [client.readStart(), client.readStop(), client.fd]);
    server.destroySSL();
    await run(4);

    // The session, again.
    const again = pair(contextOf({ ...agent1, minVersion: version, maxVersion: version, ticketKeys: Buffer.alloc(48, 1) }), contextOf({ minVersion: version, maxVersion: version }), { before(s, c) { c.enableSessionCallbacks(); } });
    again.client.start();
    await again.run();
    const third = pair(contextOf({ ...agent1, minVersion: version, maxVersion: version, ticketKeys: Buffer.alloc(48, 1) }), contextOf({ minVersion: version, maxVersion: version }), {
      before(s, c) { attempt(' setSession', () => c.setSession(again.client.session || again.client.getSession())); attempt(' setSession of nothing', () => c.setSession(Buffer.from('nothing'))); },
    });
    third.client.start();
    await third.run();
    out(' reused', third.server.isSessionReused(), third.client.isSessionReused(), third.client.verifyError(), third.client.getPeerCertificate()?.subject);
    third.client.destroySSL(); third.server.destroySSL(); again.client.destroySSL(); again.server.destroySSL();
  }

  out('-- a server that keeps sessions');
  {
    const kept = new Map();
    const sc = contextOf({ ...agent1, maxVersion: 'TLSv1.2', sessionIdContext: 'x', secureOptions: crypto.constants.SSL_OP_NO_TICKET }), cc = contextOf({ maxVersion: 'TLSv1.2' });
    let session;
    for (let i = 0; i < 2; i++) {
      const p = pair(sc, cc, { before(s, c) {
        s.enableSessionCallbacks();
        s.onclienthello = (hello) => { s.told.push(`hello ${size(hello.sessionId)} ${show(hello.servername)} ${show(hello.tlsTicket)}`); const found = kept.get(hello.sessionId.toString('hex')); setImmediate(() => { attempt('  loadSession', () => s.loadSession(found)); attempt('  endParser', () => s.endParser()); }); };
        s.onnewsession = (id, data) => { s.told.push(`new ${id.length} ${size(data)}`); kept.set(id.toString('hex'), Buffer.from(data)); setImmediate(() => s.newSessionDone()); };
        c.setServername('kept.example');
        if (session) c.setSession(session);
      } });
      p.client.start();
      await p.run();
      out(' reused', p.server.isSessionReused(), p.client.isSessionReused());
      session = p.client.getSession();
      p.client.destroySSL(); p.server.destroySSL();
    }
  }

  out('-- ALPN');
  const list = (...names) => Buffer.concat(names.map((n) => Buffer.concat([Buffer.from([n.length]), Buffer.from(n)])));
  for (const [label, theirs, ours, chooser] of [
    ['both', list('h2', 'http/1.1'), list('http/1.1', 'h2')], ['none', list('a'), list('b')], ['no list', undefined, list('b')], ['client none', list('a'), undefined],
    ['chosen', undefined, list('x', 'yy'), (b) => { out('  asked', b.toString('hex')); return 2; }], ['refused', undefined, list('x'), () => undefined], ['thrown', undefined, list('x'), () => { throw new Error('from ALPNCallback'); }],
  ]) {
    out(' ', label);
    const p = pair(contextOf(agent1), contextOf(), { before(s, c) { if (theirs) s.setALPNProtocols(theirs); if (chooser) { s.enableALPNCb(); s.ALPNCallback = chooser; } if (ours) c.setALPNProtocols(ours); } });
    p.client.start();
    await p.run(8);
    out('  got', p.server.getALPNNegotiatedProtocol(), p.client.getALPNNegotiatedProtocol());
    p.client.destroySSL(); p.server.destroySSL();
  }

  out('-- names and certificates');
  for (const [label, make] of [
    ['a context for the name', () => contextOf({ key: pem('agent2-key'), cert: pem('agent2-cert') })], ['no context', () => undefined], ['a wrong one', () => ({})], ['a number', () => 7],
  ]) {
    for (const when of ['sni_context', 'certCbDone', 'setKeyCert']) {
      out(' ', label, when);
      const p = pair(contextOf(agent1), contextOf(), { before(s, c) {
        c.setServername('b.example');
        if (when === 'sni_context') s.sni_context = make();
        else {
          s.enableCertCb();
          s.oncertcb = (info) => { s.told.push(`oncertcb ${show(info)}`); setImmediate(() => { if (when === 'setKeyCert') attempt('  setKeyCert', () => s.setKeyCert(make())); else s.sni_context = make(); attempt('  certCbDone', () => s.certCbDone()); }); };
        }
      } });
      p.client.start();
      await p.run(10);
      out('  got', p.client.getPeerCertificate()?.subject, p.server.servername, p.server.getServername());
      p.client.destroySSL(); p.server.destroySSL();
    }
  }
  {
    const p = pair(contextOf(agent1), contextOf(), { before(s, c) { s.enableCertCb(); s.oncertcb = (info) => { s.told.push(`oncertcb ${show(info)}`); attempt('  at once', () => s.certCbDone()); }; } });
    p.client.start();
    await p.run(8);
    p.client.destroySSL(); p.server.destroySSL();
  }

  out('-- OCSP');
  for (const response of [Buffer.from('a response'), undefined]) {
    const p = pair(contextOf(agent1), contextOf(), { before(s, c) {
      c.requestOCSP();
      s.enableCertCb();
      s.oncertcb = (info) => { s.told.push(`oncertcb ${show(info)}`); if (response) attempt('  setOCSPResponse', () => s.setOCSPResponse(response)); s.certCbDone(); };
    } });
    p.client.start();
    await p.run(8);
    p.client.destroySSL(); p.server.destroySSL();
  }
  {
    const p = pair(contextOf(agent1), contextOf());
    attempt(' setOCSPResponse()', () => p.server.setOCSPResponse());
    attempt(' setOCSPResponse("")', () => p.server.setOCSPResponse(''));
    attempt(' setSession()', () => p.client.setSession());
    attempt(' setSession("")', () => p.client.setSession(''));
    attempt(' setALPNProtocols("")', () => p.client.setALPNProtocols(''));
    attempt(' setKeyCert({})', () => p.server.setKeyCert({}));
    attempt(' setPskIdentityHint', () => p.server.setPskIdentityHint('x'.repeat(200)));
    await p.run(1);
    p.client.destroySSL(); p.server.destroySSL();
  }

  out('-- keys shared before');
  const psk = Buffer.from('d731ef57be09e5204f0b205b60627028', 'hex');
  for (const maxVersion of ['TLSv1.2', 'TLSv1.3']) {
    for (const [label, forClient, forServer] of [
      ['right', () => ({ psk, identity: 'me é' }), () => psk], ['none', () => undefined, () => psk], ['a wrong key', () => ({ psk, identity: 'me' }), () => Buffer.alloc(16)], ['unknown', () => ({ psk, identity: 'me' }), () => undefined],
      ['no key', () => ({ identity: 'me' }), () => psk], ['no name', () => ({ psk }), () => psk], ['too long a key', () => ({ psk: Buffer.alloc(1000), identity: 'me' }), () => psk], ['too long a name', () => ({ psk, identity: 'x'.repeat(300) }), () => psk],
      ['thrown', () => { throw new Error('from the client'); }, () => psk], ['thrown there', () => ({ psk, identity: 'me' }), () => { throw new Error('from the server'); }],
    ]) {
      out(' ', maxVersion, label);
      const o = { ciphers: 'PSK+HIGH:TLS_AES_128_GCM_SHA256', maxVersion };
      const p = pair(contextOf(o), contextOf(o), { before(s, c) {
        s.enablePskCallback(); c.enablePskCallback(); s.setPskIdentityHint('a hint é');
        s[onpskexchange] = (...a) => { s.told.push(`psk ${show(a)}`); return forServer(); };
        c[onpskexchange] = (...a) => { c.told.push(`psk ${show(a)}`); return forClient(); };
      } });
      startOver(p);
      await p.run(8);
      out('  got', verified(p.client), p.server.getCipher()?.name);
      p.client.destroySSL(); p.server.destroySSL();
    }
  }

  out('-- certificates of clients, and chains');
  for (const [label, server, client, mode] of [
    ['agent6 with its chain', { key: pem('agent6-key'), cert: pem('agent6-cert') }, {}, [false, false]],
    ['agent6, trusted', { key: pem('agent6-key'), cert: pem('agent6-cert') }, { ca: pem('ca1-cert') }, [false, false]],
    ['agent1, trusted', agent1, { ca: pem('ca1-cert') }, [false, false]],
    ['agent2, its own', { key: pem('agent2-key'), cert: pem('agent2-cert') }, {}, [false, false]],
    ['a client that has one', { ...agent1, ca: pem('ca1-cert') }, { ...agent1, ca: pem('ca1-cert') }, [true, true]],
    ['a client that has none', agent1, {}, [true, false]],
    ['a client that must', agent1, {}, [true, true]],
    ['a client that has a chain', { ...agent1, ca: pem('ca1-cert') }, { key: pem('agent6-key'), cert: pem('agent6-cert') }, [true, false]],
    ['an EC key', { key: pem('ec10-key'), cert: pem('ec10-cert') }, {}, [false, false]],
  ]) {
    out(' ', label);
    const p = pair(contextOf(server), contextOf(client), { before(s) { s.setVerifyMode(...mode); } });
    p.client.start();
    await p.run(8);
    for (const h of [p.client, p.server]) {
      out(`  ${h.name}`, verified(h));
      for (const whole of [true, false, true]) attempt('   chain', () => { const c = h.getPeerCertificate(whole); return c && chainOf(c); });
      attempt('   handle', () => { const c = h.getPeerX509Certificate(); return c && [c.subject(), c.getIssuerCert()?.subject()]; });
      attempt('   key', () => h.getEphemeralKeyInfo());
    }
    p.client.destroySSL(); p.server.destroySSL();
  }
  for (const [ciphers, ecdhCurve, dhparam] of [['ECDHE-RSA-AES128-GCM-SHA256', 'prime256v1'], ['ECDHE-RSA-AES128-GCM-SHA256', 'X448'], ['DHE-RSA-AES128-GCM-SHA256', undefined, 'auto'], ['AES128-SHA256']]) {
    const p = pair(contextOf({ ...agent1, ciphers, ecdhCurve, dhparam, maxVersion: 'TLSv1.2' }), contextOf({ ciphers, ecdhCurve, maxVersion: 'TLSv1.2' }));
    p.client.start();
    await p.run(8);
    out(' ', ciphers, ecdhCurve, p.client.getEphemeralKeyInfo(), p.server.getEphemeralKeyInfo(), p.client.getCipher());
    p.client.destroySSL(); p.server.destroySSL();
  }

  out('-- errors');
  for (const [label, server, client] of [
    ['versions', { ...agent1, minVersion: 'TLSv1.3' }, { maxVersion: 'TLSv1.2' }], ['ciphers', { ...agent1, ciphers: 'AES128-SHA256', maxVersion: 'TLSv1.2' }, { ciphers: 'AES256-SHA256', maxVersion: 'TLSv1.2' }], ['no certificate', {}, {}],
  ]) {
    out(' ', label);
    const p = pair(contextOf(server), contextOf(client));
    p.client.start();
    await p.run(8);
    p.client.destroySSL(); p.server.destroySSL();
  }
  for (const [label, bytes] of [['HTTP', Buffer.from('GET / HTTP/1.1\r\n\r\n')], ['nothing', Buffer.alloc(0)], ['a record too long', Buffer.from([22, 3, 1, 255, 255, 1])], ['zeroes', Buffer.alloc(64)]]) {
    for (const parsed of [false, true]) {
      out(' ', label, parsed);
      const p = pair(contextOf(agent1), contextOf(), { before(s) { if (parsed) s.enableSessionCallbacks(); } });
      attempt('  receive', () => p.server.receive(bytes));
      attempt('  read', () => p.server.js.readBuffer(bytes));
      attempt('  end', () => p.server.js.emitEOF());
      attempt('  end again', () => p.server.js.emitEOF());
      await p.run(4);
      p.client.destroySSL(); p.server.destroySSL();
    }
  }
  {
    out('  a failing write under it');
    const p = pair(contextOf(agent1), contextOf());
    p.client.js.onwrite = () => { p.client.told.push('asked to write'); return -32; };
    attempt('  start', () => p.client.start());
    await p.run(2);
    const q = pair(contextOf(agent1), contextOf());
    q.client.start();
    await q.run(8);
    q.client.js.onwrite = () => -32;
    const req = new WriteWrap();
    req.oncomplete = (...a) => q.client.told.push(`over ${show(a[0])}`);
    attempt('  write', () => q.client.writeBuffer(req, Buffer.from('x')));
    out('  state', base(), req.error);
    q.client.js.onwrite = (r) => { q.client.held = r; return 0; };
    await q.run(2);
    const held = new WriteWrap();
    held.oncomplete = function(...a) { q.client.told.push(`held over ${show(a[0])} ${show(this.error)}`); };
    q.server.js.onwrite = () => 0;
    attempt('  a write', () => q.server.writeBuffer(held, Buffer.from('x')));
    held.oncomplete = function(...a) { q.server.told.push(`held over ${show(a[0])} ${show(this.error)}`); };
    attempt('  destroyed meanwhile', () => q.server.destroySSL());
    await q.run(2);
    q.client.destroySSL(); p.client.destroySSL(); p.server.destroySSL();
  }

  out('-- what callbacks throw, from JavaScript');
  for (const event of ['onhandshakestart', 'onhandshakedone', 'onkeylog', 'onnewsession', 'oncertcb', 'onerror', 'onread', 'oncomplete']) {
    out(' ', event);
    const p = pair(contextOf(agent1), contextOf(), { before(s, c) { c.enableKeylogCallback(); s.enableCertCb(); s.oncertcb = () => s.certCbDone(); c.enableSessionCallbacks(); } });
    const h = event === 'oncertcb' ? p.server : p.client;
    if (event !== 'oncomplete') h[event] = () => { h.told.push(event); throw new Error(`from ${event}`); };
    startOver(p);
    await p.run(6);
    if (event === 'onerror') attempt('  a wrong record', () => p.client.js.readBuffer(Buffer.from('nothing that TLS knows')));
    if (event === 'onread') { p.server.writeBuffer(new WriteWrap(), Buffer.from('x')); await p.run(3); }
    if (event === 'oncomplete') { const w = new WriteWrap(); w.oncomplete = () => { throw new Error('from oncomplete'); }; attempt('  write', () => p.client.writeBuffer(w, Buffer.from('x'))); await p.run(3); }
    p.client.destroySSL(); p.server.destroySSL();
  }

  out('-- destroyed in a callback');
  for (const event of ['onclienthello', 'onerror', 'onread', 'oncomplete']) {
    out(' ', event);
    const p = pair(contextOf(agent1), contextOf(), { before(s, c) { c.enableKeylogCallback(); c.enableSessionCallbacks(); s.enableCertCb(); s.oncertcb = () => s.certCbDone(); if (event === 'onclienthello') s.enableSessionCallbacks(); if (event === 'ALPNCallback') { s.enableALPNCb(); c.setALPNProtocols(list('x')); } } });
    const h = ['oncertcb', 'onclienthello', 'ALPNCallback'].includes(event) ? p.server : p.client;
    if (event !== 'oncomplete') h[event] = () => { h.told.push(event); h.destroySSL(); return 0; };
    attempt('  start', () => p.client.start());
    await p.run(6);
    if (event === 'onerror') attempt('  a wrong record', () => p.client.js.readBuffer(Buffer.from('nothing that TLS knows')));
    if (event === 'onread') { p.server.writeBuffer(new WriteWrap(), Buffer.alloc(40000)); await p.run(3); }
    if (event === 'oncomplete') { const w = new WriteWrap(); w.oncomplete = (e) => { h.told.push(`oncomplete ${e}`); h.destroySSL(); }; attempt('  write', () => p.client.writeBuffer(w, Buffer.from('x'))); await p.run(3); }
    attempt('  fd', () => h.fd);
    p.client.destroySSL(); p.server.destroySSL();
  }

  out('-- a write before this one is not over');
  {
    const js = new JSStream();
    js.isClosing = () => false; js.onwrite = () => { out('  written'); return 0; }; js.onreadstart = js.onreadstop = () => 0;
    const handle = binding.wrap(js, contextOf(), false, true);
    attempt('  start', () => handle.start());
    attempt('  writesIssuedByPrevListenerDone', () => handle.writesIssuedByPrevListenerDone());
    handle.destroySSL();
  }

  out('-- async resources');
  {
    const ids = [], events = [], held = [];
    const named = (id) => { const at = ids.indexOf(id); return at === -1 ? 'another' : `#${at}`; };
    const hook = async_hooks.createHook({
      init(id, type, trigger, resource) { if (!/^(TLSWRAP|JSSTREAM|WRITEWRAP|SHUTDOWNWRAP)$/.test(type)) return; ids.push(id); held.push(resource); events.push(`init ${type} ${named(id)} by ${named(trigger)} ${resource.constructor.name}`); },
      before(id) { if (ids.includes(id)) events.push(`before ${named(id)}`); },
      after(id) { if (ids.includes(id)) events.push(`after ${named(id)}`); },
    }).enable();
    const p = pair(contextOf(agent1), contextOf());
    p.client.start();
    await p.run(6);
    const w = new WriteWrap(), q = new ShutdownWrap();
    w.oncomplete = q.oncomplete = () => events.push(`over in ${named(async_hooks.executionAsyncId())} by ${named(async_hooks.triggerAsyncId())}`);
    p.client.writeBuffer(w, Buffer.from('x'));
    await p.run(3);
    p.client.shutdown(q);
    await p.run(3);
    hook.disable();
    for (const e of events) out(' ', e);
    p.client.destroySSL(); p.server.destroySSL();
  }

  // Through lib/, over TCP, and TLS in TLS.
  out('-- sockets');
  const server = tls.createServer({ ...agent1, ALPNProtocols: ['x'] }, (socket) => { socket.on('error', () => {}); socket.on('data', (d) => socket.write(d)); socket.on('end', () => socket.end()); }).listen(0);
  await tick();
  const over = async (label, options) => {
    const log = [];
    await new Promise((resolve) => {
      const c = tls.connect({ rejectUnauthorized: false, ALPNProtocols: ['x'], servername: 'localhost', ...options }, () => { log.push(`${c.getProtocol()} ${c.alpnProtocol} ${c.authorizationError}`); c.write('a'); c.write('b'); c.end('c'.repeat(200000)); });
      let n = 0;
      c.on('data', (d) => { n += d.length; }).on('end', () => log.push(`end ${n}`)).on('error', (e) => log.push(show(e))).on('close', (e) => { log.push(`close ${e}`); resolve(); });
    });
    for (const l of log) out(` ${label}`, l);
  };
  const port = server.address().port;
  await over('tcp', { port });
  await over('a socket', { socket: net.connect(port) });
  const inner = tls.createServer(agent1, (raw) => { const s = new tls.TLSSocket(raw, { isServer: true, ...agent1 }); s.on('error', () => {}); s.on('data', (d) => s.write(d)); s.on('end', () => s.end()); }).listen(0);
  await tick();
  await over('TLS in TLS', { socket: tls.connect({ port: inner.address().port, rejectUnauthorized: false }), ALPNProtocols: undefined });
  const [a, b] = duplexPair();
  const s = new tls.TLSSocket(a, { isServer: true, ...agent1 });
  s.on('data', (d) => s.write(d)); s.on('end', () => s.end());
  await over('a pair', { socket: b, ALPNProtocols: undefined });
  await over('no TLS there', { port: await new Promise((resolve) => { const plain = net.createServer((x) => x.end('hello, no TLS here')).listen(0, () => resolve(plain.address().port)); plain.unref(); }) });
  server.close();
  inner.close();
  tellCaught();
}
let ended = false;
process.on('exit', () => { console.log(lines.join('\n')); if (!ended) console.log('it ended early'); });
main().then(() => { ended = true; process.exit(0); }, (e) => { lines.push(`failed ${e.stack}`); process.exit(1); });
