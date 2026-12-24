'use strict';
// What internalBinding('credentials') and the public calls on it do, printed so that two builds can be compared line by
// line. Run with --expose-internals, as any user: every setter is given an id it already has, one it may not take, or a
// name nobody has, so the process keeps its ids. It leaves out what Node answers by stopping the process (an argument
// that is neither a uint32 nor a string) and the binding's keys in a worker, from which Node leaves the setters out.
const { internalBinding } = require('internal/test/binding');
const c = internalBinding('credentials');
const os = require('os');
const { Worker, SHARE_ENV } = require('worker_threads');

const out = (...a) => console.log(a.map((x) => typeof x === 'string' ? x : JSON.stringify(x)).join(' '));
const tried = (f) => {
  try { return f(); } catch (e) { return { thrown: e.constructor.name, message: e.message, ...e }; }
};
const show = (label, f) => out(label, tried(f) ?? 'undefined');

function shape() {
  out('-- shape');
  out('keys', Object.keys(c));
  out('implementsPosixCredentials', Object.getOwnPropertyDescriptor(c, 'implementsPosixCredentials'));
  // Node's message names the object '[object Object]': its binding objects come from a V8 template.
  out('assign throws', tried(() => { c.implementsPosixCredentials = false; })?.thrown ?? 'nothing');
  for (const k of Object.keys(c)) {
    if (typeof c[k] === 'function') out(k, c[k].name, c[k].length, typeof c[k].call);
  }
}

function ids() {
  out('-- ids');
  const own = [c.getuid(), c.geteuid(), c.getgid(), c.getegid()];
  out('same as process', own.join() === [process.getuid(), process.geteuid(), process.getgid(), process.getegid()].join());
  out('types', own.map((x) => typeof x));
  const groups = c.getgroups();
  out('groups is an array of uint32', Array.isArray(groups), groups.every((g) => g >>> 0 === g));
  out('effective group among them', groups.includes(c.getegid()));
  out('process.getgroups the same', process.getgroups().join() === groups.join());
  out('extra arguments ignored', c.getuid(1, 2, 3) === own[0], c.getgroups('x').join() === groups.join());
}

function environment() {
  out('-- safeGetenv');
  const env = process.env;
  env.CRED_PLAIN = 'plain';
  env.CRED_EMPTY = '';
  env.CRED_UNICODE = 'h\u00e9llo \u{1F600} \u4e16';
  env.CRED_NUMBER = 42;
  env.CRED_SPACES = '  a b  ';
  delete env.CRED_DELETED;
  env.CRED_DELETED = 'x';
  delete env.CRED_DELETED;
  for (const key of ['CRED_PLAIN', 'CRED_EMPTY', 'CRED_UNICODE', 'CRED_NUMBER', 'CRED_SPACES', 'CRED_DELETED',
    'CRED_NEVER_SET', '', 'CRED_PLAIN\0tail', '\0CRED_PLAIN', 'cred_plain', 'CRED_PLAIN ', 'CRED_PLAIN=']) {
    show(`safeGetenv(${JSON.stringify(key)})`, () => c.safeGetenv(key));
  }
  show('a long name', () => c.safeGetenv('X'.repeat(100000)));
  env.CRED_LONG = 'v'.repeat(200000);
  out('a long value', c.safeGetenv('CRED_LONG')?.length);
  delete env.CRED_LONG;
  env.HOME = '/home/cred-test';
  show('HOME', () => c.safeGetenv('HOME'));

  out('-- getTempDir and os.tmpdir');
  const cases = [
    {}, { TMPDIR: '/var/tmp/' }, { TMPDIR: '/var/tmp//' }, { TMPDIR: '/' }, { TMPDIR: '//' }, { TMPDIR: 'relative/' },
    { TMPDIR: '', TMP: '/from/tmp/' }, { TMPDIR: '', TMP: '', TEMP: '/from/temp' }, { TMP: '/only/tmp', TEMP: '/t' },
    { TEMP: '\u00e9t\u00e9/' }, { TMPDIR: ' ' }, { TMPDIR: '', TMP: '', TEMP: '' },
  ];
  for (const vars of cases) {
    for (const k of ['TMPDIR', 'TMP', 'TEMP']) delete env[k];
    Object.assign(env, vars);
    out(vars, tried(() => c.getTempDir()) ?? 'undefined', os.tmpdir());
  }
}

function setters() {
  out('-- setters');
  const uid = c.getuid();
  const gid = c.getgid();
  const user = os.userInfo().username;
  const values = [uid, 4294967295, '0', String(uid), 'nosuchuser-cred', '',
    `${user}\0tail`, 'x'.repeat(10000)];
  for (const name of ['setuid', 'seteuid']) {
    for (const v of values) show(`${name}(${typeof v === 'string' && v.length > 50 ? 'long' : JSON.stringify(v)})`, () => c[name](v));
    show(`${name}(own name)`, () => c[name](user));
  }
  const groupValues = [gid, 4294967295, '0', String(gid), 'nosuchgroup-cred', ''];
  for (const name of ['setgid', 'setegid']) {
    for (const v of groupValues) show(`${name}(${JSON.stringify(v)})`, () => c[name](v));
  }
  out('ids kept', [c.getuid(), c.geteuid(), c.getgid(), c.getegid()].join() === [uid, uid, gid, gid].join());

  out('-- setgroups');
  show('unknown name first', () => c.setgroups(['nosuchgroup-cred']));
  show('unknown name third', () => c.setgroups([gid, String(gid), 'nosuchgroup-cred']));
  show('unknown name fifth of many', () => c.setgroups([1, 2, 3, 4, 'nosuchgroup-cred', ...Array(1000).fill(1)]));
  show('-0 is a name', () => c.setgroups([-0]));
  show('1.5 is a name', () => c.setgroups([1.5]));
  show('NaN and -1 are names', () => c.setgroups([NaN, -1]));
  show('an object is its string', () => c.setgroups([{ toString() { return 'nosuchgroup-cred'; } }]));
  show('a hole is "undefined"', () => c.setgroups([1, , 2])); // eslint-disable-line no-sparse-arrays
  const throwing = [];
  Object.defineProperty(throwing, 0, { get() { throw new Error('from a getter'); } });
  show('a getter that throws', () => c.setgroups(throwing));
  show('toString that throws', () => c.setgroups([{ toString() { throw new RangeError('from toString'); } }]));
  const shrinking = [1, 2, 3];
  Object.defineProperty(shrinking, 0, { get() { shrinking.length = 1; return 'nosuchgroup-cred'; } });
  show('an array that shrinks', () => c.setgroups(shrinking));
  show('own group', () => c.setgroups([gid]));

  out('-- initgroups');
  show('both unknown', () => c.initgroups('nosuchuser-cred', 'nosuchgroup-cred'));
  show('unknown uid, unknown group', () => c.initgroups(4000000, 'nosuchgroup-cred'));
  show('unknown uid', () => c.initgroups(4000000, gid));
  show('uid 2^32-1', () => c.initgroups(4294967295, gid));
  show('user by name, unknown', () => c.initgroups('nosuchuser-cred', gid));
  show('user by uid string', () => c.initgroups(String(uid), gid));
  show('own uid', () => c.initgroups(uid, gid));
  show('own name', () => c.initgroups(user, gid));

  out('-- public');
  for (const [name, args] of [['setuid', ['0']], ['setuid', ['nosuchuser-cred']], ['setuid', [uid]],
    ['seteuid', ['nosuchuser-cred']], ['setgid', ['nosuchgroup-cred']], ['setegid', [gid]], ['setgid', [-1]],
    ['setgroups', [['nosuchgroup-cred']]], ['setgroups', [[gid, 'nosuchgroup-cred']]], ['setgroups', ['x']],
    ['initgroups', ['nosuchuser-cred', 'nosuchgroup-cred']], ['initgroups', [4000000, gid]], ['initgroups', [uid]]]) {
    show(`process.${name}(${JSON.stringify(args)})`, () => process[name](...args));
  }
}

function inWorker(options, script) {
  return new Promise((resolve) => {
    const w = new Worker(`
      const { parentPort } = require('worker_threads');
      const c = require('internal/test/binding').internalBinding('credentials');
      const result = (() => { ${script} })();
      parentPort.postMessage(result === undefined ? 'undefined' : result);
    `, { eval: true, ...options });
    w.once('message', resolve);
    w.once('error', (e) => resolve(`error: ${e.message}`));
  });
}

async function workers() {
  out('-- workers');
  process.env.CRED_PARENT = 'parent';
  out('sees a copy', await inWorker({}, `return c.safeGetenv('CRED_PARENT')`));
  out('its own env', await inWorker({ env: { CRED_OWN: 'own' } }, `return [c.safeGetenv('CRED_OWN'), c.safeGetenv('CRED_PARENT') ?? 'unset']`));
  out('changes stay there', await inWorker({}, `process.env.CRED_PARENT = 'changed'; delete process.env.HOME; return [c.safeGetenv('CRED_PARENT'), c.safeGetenv('HOME') ?? 'unset']`));
  out('main after', c.safeGetenv('CRED_PARENT'), c.safeGetenv('HOME'));
  out('shared', await inWorker({ env: SHARE_ENV }, `process.env.CRED_SHARED = 'shared'; return c.safeGetenv('CRED_PARENT')`));
  out('main sees shared', c.safeGetenv('CRED_SHARED'));
  out('tmpdir', await inWorker({ env: { TMPDIR: '/worker/tmp/' } }, `return [c.getTempDir(), require('os').tmpdir()]`));
  out('ids', await inWorker({}, `return [c.getuid() === ${c.getuid()}, c.getgroups().length === ${c.getgroups().length}]`));
  out('public setters', await inWorker({}, `try { process.setuid(0); return 'ran'; } catch (e) { return e.code; }`));
}

shape();
ids();
environment();
setters();
workers().then(() => out('-- done'));
