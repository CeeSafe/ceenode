'use strict';
// A program that puts functions of its own in place of the language's, before the bindings that it uses are loaded: they
// go on as if it had not, in the main thread and in a worker. Prints "builtins misuse: ok".
const { writeSync } = require('fs');
const { Worker, isMainThread } = require('worker_threads');
const failed = [];
const loud = (name) => function() { throw new Error(`the program's ${name}`); };
const { stringify } = JSON;

for (const name of ['create', 'defineProperty', 'defineProperties', 'getOwnPropertyDescriptor', 'setPrototypeOf', 'getPrototypeOf', 'freeze', 'keys', 'assign']) Object[name] = loud(`Object.${name}`);
for (const name of ['construct', 'apply', 'get', 'set', 'defineProperty', 'setPrototypeOf', 'ownKeys']) Reflect[name] = loud(`Reflect.${name}`);
for (const [of, names] of [[Map, ['get', 'set', 'has']], [Set, ['add', 'has']], [RegExp, ['test']], [ArrayBuffer, ['transfer']]]) for (const name of names) of.prototype[name] = loud(`${of.name}.prototype.${name}`);
const own = { Uint8Array, SharedArrayBuffer, Map };
for (const name of ['Map', 'Set', 'WeakMap', 'RegExp', 'Uint8Array', 'SharedArrayBuffer', 'ArrayBuffer', 'Reflect', 'Function']) globalThis[name] = loud(name);

const t = (name, f) => { try { f(); } catch (e) { failed[failed.length] = `${name}: ${e.message}`; } };
const modules = ['net', 'tls', 'http', 'https', 'http2', 'crypto', 'dns', 'dgram', 'zlib', 'worker_threads', 'child_process', 'vm', 'perf_hooks', 'url', 'fs', 'os', 'tty', 'util', 'stream', 'readline', 'cluster', 'string_decoder'];
for (let i = 0; i < modules.length; i++) t(modules[i], () => require(modules[i]));
const socket = '/tmp/ceenode-builtins-' + process.pid + (isMainThread ? '' : 'w');
let tcp, udp;
t('Server', () => { tcp = require('net').createServer((s) => s.end('x')).listen(socket, () => t('connect', () => require('net').connect(socket).resume().on('end', () => tcp.close()))); });
t('dgram', () => { udp = require('dgram').createSocket('udp4'); udp.close(); });
t('hash', () => require('crypto').createHash('sha1').update('a').digest('hex'));
t('keys', () => require('crypto').generateKeyPairSync('ec', { namedCurve: 'P-256' }));
t('dh', () => require('crypto').getDiffieHellman('modp14').verifyError);
t('secure context', () => require('tls').createSecureContext());
t('http2', () => require('http2').createServer().close());
t('zlib', () => require('zlib').inflateSync(require('zlib').deflateSync('abc')));
t('stat', () => require('fs').statSync('/'));
t('opendir', () => require('fs').opendirSync('/').closeSync());
t('watchFile', () => { require('fs').watchFile('/tmp', () => {}); require('fs').unwatchFile('/tmp'); });
t('watch', () => require('fs').watch('/tmp').close());
t('FileHandle', () => require('fs').promises.open('/dev/null').then((h) => h.close(), (e) => { failed[failed.length] = `FileHandle: ${e.message}`; }));
t('MessageChannel', () => { const { port1, port2 } = new MessageChannel(); port1.postMessage({ a: [1] }); if (require('worker_threads').receiveMessageOnPort(port2).message.a[0] !== 1) throw new Error('not received'); port1.close(); });
t('structuredClone', () => structuredClone(new own.Uint8Array(4)));
t('Blob', () => new Blob(['a']).arrayBuffer());
t('histogram', () => { const h = require('perf_hooks').createHistogram(); h.record(5); if (h.percentile(50) !== 5) throw new Error('wrong'); });
t('TextDecoder', () => { if (new TextDecoder().decode(new own.Uint8Array(new own.SharedArrayBuffer(2))).length !== 2) throw new Error('wrong'); });
t('URLPattern', () => { if (!new URLPattern({ pathname: '/:a' }).test('http://a/b')) throw new Error('wrong'); });
t('URL', () => new URL('http://a/b?c=d').searchParams.get('c'));
t('errors', () => require('util').getSystemErrorName(-2));
t('constants', () => require('os').constants.signals.SIGINT);
t('spawnSync', () => { if (require('child_process').spawnSync('true').status !== 0) throw new Error('wrong'); });
t('spawn', () => require('child_process').spawn('true'));
t('vm', () => require('vm').runInNewContext('1'));
t('MessagePort in a context', () => { const { port1 } = new MessageChannel(); require('worker_threads').moveMessagePortToContext(port1, require('vm').createContext()).close(); });
t('dns', () => require('dns').lookup('127.0.0.1', () => {}));
process.on('exit', () => {
  for (let i = 0; i < failed.length; i++) writeSync(1, `${isMainThread ? '' : 'worker '}${failed[i]}\n`);
  if (failed.length) process.exitCode = 1;
});
if (isMainThread) {
  new Worker(__filename).on('error', (e) => { failed[failed.length] = `worker: ${e.message}`; }).on('exit', (code) => {
    if (code !== 0) failed[failed.length] = `worker ended with ${code}`;
    else if (!failed.length) writeSync(1, 'builtins misuse: ok\n');
  });
}
