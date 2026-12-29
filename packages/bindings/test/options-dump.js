// The options binding, and what many command lines, NODE_OPTIONS and files of options and of variables come to, for Node
// and for the port.
'use strict';
const { internalBinding } = require('internal/test/binding');
const { inspect } = require('util');
const binding = internalBinding('options');
// Edge.js is built without what strips types, so that is off by itself.
const build = (k) => /^--(no-)?(experimental-)?strip-types$/.test(k);
const line = (...a) => console.log(a.join(' '));
const show = (v) => (typeof v === 'string' ? v : inspect(v, { depth: 9, maxArrayLength: null, breakLength: Infinity }));

if (process.argv[2] === 'child') {
  // What differs from the options of a process that is given none, which the first child tells in full.
  const values = binding.getCLIOptionsValues();
  const given = process.argv[3] === 'all' ? {} : JSON.parse(require('fs').readFileSync(process.argv[3], 'utf8'));
  const told = {};
  for (const k of Object.keys(values)) if (!build(k) && JSON.stringify(values[k]) !== JSON.stringify(given[k])) told[k] = values[k];
  line(JSON.stringify(told));
  if (process.argv[3] === 'all') return;
  line('flags', JSON.stringify(binding.getOptionsAsFlags().filter((k) => !build(k))));
  line('execArgv', JSON.stringify(process.execArgv), JSON.stringify(process.argv.slice(4)), process.title === process.argv0 ? '' : process.title, typeof gc, Error.stackTraceLimit);
  line('variables', JSON.stringify(Object.entries(process.env).filter(([k]) => /^(NODE|ONE|TWO)/.test(k)).sort()));
  return;
}

const fs = require('fs');
const { execFile } = require('child_process');
const dir = '/tmp/ceenode-options';
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir);
process.chdir(dir);
const file = (name, text) => fs.writeFileSync(name, text);

// The binding.
for (const [k, d] of Object.entries(Object.getOwnPropertyDescriptors(binding))) line(k, typeof d.value === 'function' ? `${d.value.name} ${d.value.length}` : show(d.value), d.writable, d.enumerable, d.configurable);
const values = binding.getCLIOptionsValues();
line('values', Object.getPrototypeOf(values), Object.keys(values).length);
for (const k of Object.keys(values)) if (!build(k)) line(k, show(values[k]));
const info = binding.getCLIOptionsInfo();
line('info', Object.keys(info), Object.getPrototypeOf(info), info.options.constructor.name, info.aliases.constructor.name);
for (const [k, x] of info.options) if (!build(k)) line(k, show(x));
for (const [k, x] of info.aliases) line(k, show(x));
for (const f of ['getOptionsAsFlags', 'getEmbedderOptions', 'getEnvOptionsInputType', 'getNamespaceOptionsInputType']) line(f, show(binding[f]()));

// Command lines, and variables before a lone +.
file('one.env', 'ONE=1\nNODE_X="a b"\nTWO=2 # c\n');
file('two.env', 'TWO=3\nexport ONE=9\n');
file('opt.env', 'NODE_OPTIONS="--title=named --no-warnings"\nONE=1\n');
file('bad.env', 'NODE_OPTIONS="--bogus"\n');
const configs = ['{}', '[]', '{', '', '5', ' {"nodeOptions":{}} x', '{"other":5,"$schema":"x"}', '{"nodeOptions":[]}',
  ...['{"title":"cfg","warnings":false,"conditions":["a","b"]}', '{"title":5}', '{"warnings":"x"}', '{"bogus":true}', '{"eval":"1"}', '{"title":"a","title":"b"}', '{"max-http-header-size":100}', '{"max-http-header-size":-1}',
    '{"max-http-header-size":1.5}', '{"max-http-header-size":1e3}', '{"max-http-header-size":"5"}', '{"conditions":["a",5]}', '{"conditions":"x"}', '{"import":[],"title":null}', '{"title":"a b c"}', '{"title":"a\\" --no-warnings"}',
    '{"title":"\\u00e9\\ud83d\\ude00\\\\"}', '{"http-parser":"x"}', '{"expose-gc":true}', '{"inspect-port":5,"disable-warning":["DEP0001"]}', '{"test-only":true}', '{"title":{}}'].map((o) => `{"nodeOptions":${o}}`),
  '{"testRunner":{"test-only":true,"test-timeout":5}}', '{"testRunner":{"title":"x"}}', '{"testRunner":{"test-name-pattern":["a","b"],"test-concurrency":2}}', '{"watch":{"watch-preserve-output":true}}'];
configs.forEach((text, i) => file(`c${i}.json`, text));
const lines = [];
const alone = /^\[|^--(run|build-snapshot.*|experimental-sea-config|cpu-prof|heap-prof|prof-process|watch|test|interactive|inspect.*|debug.*|v8-options|check|eval|print|env-file.*|experimental-config-file|experimental-loader|import|require|snapshot-blob|entry-url|completion-bash|help|version|openssl-config|icu-data-dir|trace-e.*|security-revert|secure-heap.*|title|perf-.*|enable-fips|force-fips|watch-path|huge-max-old-generation-size|max-.*|stack-trace-limit)$/;
for (const [k, { type }] of info.options) {
  if (alone.test(k) || build(k)) continue;
  if (type <= 2) lines.push([k, '--no' + k.slice(1)], ['--no' + k.slice(1)], [k.replaceAll('-', '_').replace('__', '--')]);
  else lines.push([k + '=7'], [k + '=x'], [k + '='], [k + '=-5'], [k], ['--no' + k.slice(1)], [k + '=70000', k + '=2']);
  lines.push([`NODE_OPTIONS=${k}${type > 2 ? '=1' : ''}`, '+']);
}
const env = (...a) => [...a, '+'];
lines.push(['-c', '-e', '1'], ['--test', '-c'], ['--test', '-e', '1'], ['--test', '-i'], ['--test', '--watch-path=.'], ['--watch', '-c'], ['--watch', '-e', '1'], ['--watch', '-i'], ['--watch', '--test-force-exit'], ['--watch', '--run', 'x'],
  ['--test-isolation=x'], ['--test-coverage-lines=101'], ['--use-openssl-ca', '--use-bundled-ca'], ['--tls-min-v1.3', '--tls-max-v1.2'], ['--heapsnapshot-near-heap-limit=-1'], ['--trace-require-module=all'], ['--trace-require-module=no-node-modules'],
  ['--bogus'], ['--no-bogus'], ['--bogus=1'], ['-x'], ['--no-'], ['--no'], ['--_'], ['--no-eval'], ['--no-title'], ['--no_warnings'], ['--no-no-warnings'], ['--no-warnings=1'], ['--warnings', '--no-warnings'],
  ['--secure-heap=3'], ['--secure-heap=16', '--secure-heap-min=3'], ['--secure-heap=65536'], ['--security-revert=x'], ['--security-revert'], ['--title=x y'], ['--title', 'x'], ['--title', '-x'], ['--title', '\\-x'], ['--title=\\-x'], ['--title'],
  ['--stack-trace-limit=5'], ['--stack_trace_limit=5'], ['--expose_gc'], ['--jitless'], ['--v8-pool-size=2'], ['--max-old-space-size=100'], ['--max-old-space-size-percentage=0'], ['--max-old-space-size-percentage=101'], ['--max-old-space-size-percentage=x'],
  ['--conditions', 'a', '-C', 'b', '-C=c'], ['-Cx'], ['--require', 'fs', '-r', 'path'], ['--require='], ['--inspect-port=x'], ['--inspect-port=1'], ['--inspect-port=70000'], ['--inspect-port=a:80'], ['--inspect-port=[::1]:80'], ['--inspect-port=:80'], ['--inspect-port='], ['--debug-port=1024'], ['--inspect-publish-uid=x'], ['--inspect-publish-uid=stderr,http'], ['--debug'], ['--debug-brk'],
  ['--cpu-prof-name=x'], ['--heap-prof-interval=5'], ['--permission', '--allow-fs-read=*'], ['--permission', '--allow-fs-read=*', '--allow-fs-write=/tmp,/x', '--allow-worker'], ['--allow-fs-read=*'],
  ['--env-file=/nowhere'], ['--env-file-if-exists=/nowhere'], ['--env-file'], ['--env-file-x'], ['--env-file=one.env'], ['--env-file', 'one.env', '--env-file=two.env'], ['--env-file=opt.env'], ['--env-file=bad.env'], ['--env-file=opt.env', '--title=given'], env('NODE_OPTIONS=--title=outer').concat(['--env-file=opt.env']), env('ONE=7').concat(['--env-file=one.env']),
  ['--experimental-config-file=/nowhere'], ['--experimental-default-config-file'], ['--experimental-config-file=c8.json', '--title=given'], ...configs.map((_, i) => ['--experimental-config-file=c' + i + '.json']),
  ...['--no-warnings --title=a', '"--title=a b"', '"--title=a\\"b"', '"--title=a', '--title=a\\', 'a', '-- x', '--title a', '--title', ' ', '--eval 1', '-r fs', '--expose_internals', '--expose-gc', '--stack-trace-limit=4', '--bogus', '--version', '-v', '--test', '--permission --allow-fs-read=*', '\\', '""'].map((o) => env('NODE_OPTIONS=' + o)),
  ...['NODE_NO_WARNINGS=1', 'NODE_NO_WARNINGS=0', 'NODE_PENDING_DEPRECATION=1', 'NODE_PRESERVE_SYMLINKS=1', 'NODE_PRESERVE_SYMLINKS_MAIN=1', 'NODE_REDIRECT_WARNINGS=x', 'NODE_USE_SYSTEM_CA=1', 'NODE_USE_ENV_PROXY=1', 'NODE_USE_ENV_PROXY=0', 'NODE_ICU_DATA=/nowhere'].map((v) => env(v)),
  env('NODE_USE_SYSTEM_CA=1').concat(['--no-use-system-ca']), ['--no-help'], ['--trace-env'], ['--trace-env-js-stack']);

const bin = process.execPath;
const plain = { PATH: process.env.PATH, EDGE_BYTECODE_CACHE: '0' };
const said = (error, out, err) => (out + err).replaceAll(bin, 'BIN').replaceAll(__filename, 'FILE').replace(/\((node|edge):\d+\)/g, '(node:P)').replace(/`(node|edge) --trace/g, '`node --trace')
    .replace(/^    at .*\n/mg, '').replace(/^(\d+: ).* \((.*)\)$/mg, '$1$2').replace(/^Failed to execute builtin.*\n/m, '').replace(/^Node\.js v.*\n/m, '').replace(/^\[--trace-env\] .*EDGE_.*\n/mg, '').replaceAll('Edge.js', 'Node.js') + `${error?.code ?? 0} ${error?.signal ?? null}`;
execFile(bin, ['--expose-internals', '--no-warnings', __filename, 'child', 'all'], { env: plain }, (error, out) => {
  file('defaults', out);
  const results = [];
  let next = 0;
  let told = 0;
  const start = () => {
    if (next === lines.length) return;
    const at = next++;
    const words = lines[at];
    const plus = words.indexOf('+');
    const variables = Object.fromEntries(words.slice(0, Math.max(plus, 0)).map((w) => [w.slice(0, w.indexOf('=')), w.slice(w.indexOf('=') + 1)]));
    const child = execFile(bin, ['--expose-internals', ...words.slice(plus + 1), __filename, 'child', dir + '/defaults', 'one', '-two'], { env: { ...plain, ...variables }, timeout: 60000 }, (error, out, err) => {
      results[at] = said(error, out, err);
      for (; results[told] !== undefined; told++) line('# ' + lines[told].join(' ') + '\n' + results[told]);
      start();
      if (told === lines.length) fs.rmSync(dir, { recursive: true, force: true });
    });
    child.stdin.end();
  };
  for (let i = 0; i < 8; i++) start();
});
