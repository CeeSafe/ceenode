'use strict';
// Workers that end while libuv's pool still has requests of theirs: file operations, file handles, directories, blobs,
// watchers of stats, lookups, compression, digests, random bytes, primes, keys, ciphers, signatures and derivation. libuv can be
// done with those when the worker's env is gone, and nothing of the env may be touched then; when something is, the heap is
// corrupted and the process ends by a signal.
// Run with --expose-internals. PARTS=handle,watch runs only those; ROUNDS is how many workers each has.
const { Worker, isMainThread, workerData } = require('worker_threads');
const fs = require('fs');
const os = require('os');
const path = require('path');

if (isMainThread) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pool-end-'));
  for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(dir, `f${i}`), 'x'.repeat(1000));
  const all = 'stat,promise,readdir,mkdirp,read,open,handle,stream,opendir,blob,watch,lookup,names,gzip,hash,random,prime,keys,cipher,sign,derive,agree';
  const parts = (process.env.PARTS || all).split(',');
  const rounds = Number(process.env.ROUNDS || 0);
  const ways = ['terminate', 'spin', 'exit', 'throw'];
  const jobs = [];
  for (const part of parts) {
    const count = rounds || (part === 'handle' || part === 'watch' ? 60 : 16);
    for (let i = 0; i < count; i++) jobs.push({ dir, part, how: ways[i % ways.length] });
  }
  const run = (job) => new Promise((resolve) => {
    const worker = new Worker(__filename, { workerData: job });
    worker.on('error', () => {});
    worker.on('exit', resolve);
    if (job.how === 'terminate' || job.how === 'spin') setTimeout(() => worker.terminate(), 30 + Math.random() * 90);
  });
  const lane = async () => { while (jobs.length > 0) await run(jobs.pop()); };
  Promise.all(Array.from({ length: 6 }, lane)).then(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    console.log('pool end misuse: ok');
  });
} else {
  const { internalBinding } = require('internal/test/binding');
  const binding = internalBinding('fs');
  const dns = internalBinding('cares_wrap');
  const { dir, part, how } = workerData;
  const file = path.join(dir, 'f0');
  const buffer = Buffer.alloc(1 << 16);
  const request = (oncomplete) => Object.assign(new binding.FSReqCallback(), { oncomplete });
  const parts = {
    stat: () => binding.stat(dir, false, request(again)),
    promise: () => binding.stat('none', false, binding.kUsePromises).then(again, again),
    readdir: () => binding.readdir(dir, 'utf8', true, request(again)),
    mkdirp: () => binding.mkdir(path.join(dir, 'made', String(Math.random()), 'a'), 0o777, true, binding.kUsePromises).then(again, again),
    read: () => {
      const fd = fs.openSync(file);
      binding.read(fd, buffer, 0, buffer.length, -1, request(() => { fs.closeSync(fd); again(); }));
    },
    open: () => binding.open(file, 0, 0, request((error, fd) => { if (!error) fs.closeSync(fd); again(); })),
    handle: () => binding.openFileHandle(file, 0, 0, binding.kUsePromises).then((handle) => handle.close()).then(again, again),
    stream: () => fs.promises.open(file).then((handle) => handle.createReadStream().on('data', () => {}).on('close', again)),
    opendir: () => fs.promises.opendir(dir).then(async (entries) => { for await (const entry of entries) entry.name; }).then(again, again),
    blob: () => fs.openAsBlob(file).then((blob) => blob.text()).then(again, again),
    watch: () => {
      for (let i = 0; i < 5; i++) {
        const watcher = new binding.StatWatcher(false);
        watcher.onchange = () => {};
        watcher.start(path.join(dir, 'none'), 1);
      }
    },
    lookup: () => dns.getaddrinfo(Object.assign(new dns.GetAddrInfoReqWrap(), { oncomplete: again }), '127.0.0.1', 0, 0, 0),
    names: () => dns.getnameinfo(Object.assign(new dns.GetNameInfoReqWrap(), { oncomplete: again }), '127.0.0.1', 80),
    gzip: () => require('zlib').gzip(buffer, again),
    hash: () => crypto.subtle.digest('SHA-256', buffer).then(again, again),
    random: () => require('crypto').randomFill(new Uint8Array(1 << 16), again),
    prime: () => require('crypto').generatePrime(1024, { safe: true }, again),
    keys: () => require('crypto').generateKeyPair('rsa', { modulusLength: 1024 }, () => crypto.subtle.generateKey('X25519', true, ['deriveKey']).then((pair) => crypto.subtle.exportKey('spki', pair.publicKey)).then(again, again)),
    cipher: () => crypto.subtle.importKey('raw', new Uint8Array(16), 'AES-GCM', false, ['encrypt']).then((key) => crypto.subtle.encrypt({ name: 'AES-GCM', iv: new Uint8Array(12) }, key, buffer)).then(again, again),
    sign: () => { const { sign, verify, generateKeyPairSync } = require('crypto'); pair ??= generateKeyPairSync('rsa', { modulusLength: 2048 }); sign('sha256', buffer, pair.privateKey, (error, signature) => verify('sha256', buffer, pair.publicKey, signature, again)); },
    derive: () => { const { hkdf, pbkdf2, scrypt, argon2 } = require('crypto'); hkdf('sha256', 'key', 'salt', 'info', 5000, () => pbkdf2('pass', 'salt', 2000, 64, 'sha512', () => scrypt('pass', 'salt', 64, { N: 1024 }, () => argon2('argon2id', { message: 'pass', nonce: 'saltsalt', parallelism: 4, tagLength: 64, memory: 512, passes: 2 }, again)))); },
    agree: () => { const { diffieHellman, encapsulate, decapsulate, generateKeyPairSync } = require('crypto'); kem ??= generateKeyPairSync('ml-kem-768'); x ??= generateKeyPairSync('x25519'); diffieHellman(x, () => encapsulate(kem.publicKey, (error, made) => decapsulate(kem.privateKey, made.ciphertext, again))); },
  };
  let pair, kem, x;
  function again() { parts[part](); }
  for (let i = 0; i < (part === 'watch' ? 1 : 6); i++) again();
  if (how === 'spin') { const end = Date.now() + 100; while (Date.now() < end); }
  if (how === 'exit') setTimeout(() => process.exit(), 20);
  if (how === 'throw') setTimeout(() => { throw new Error('the worker ends'); }, 20);
}
