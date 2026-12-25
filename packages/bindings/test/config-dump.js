'use strict';
// Prints internalBinding('config'): its keys in order, their values and attributes, getDefaultLocale for many locale
// settings, and what Node makes of them. Compared with Node's output. Run with --expose-internals.
// Two values say how a runtime is built and differ between Node's build and Edge.js's: Node's has the full ICU and an
// inspector, so it has no hasSmallICU and hasInspector is true; Edge.js has a small ICU and no inspector. Those two
// are printed as "build"; config-misuse.js checks Edge.js's.
const { internalBinding } = require('internal/test/binding');
const { spawnSync } = require('child_process');

const out = (...parts) => console.log(parts.map(String).join(' '));
const flags = (d) => `${d.writable ? 'w' : '-'}${d.enumerable ? 'e' : '-'}${d.configurable ? 'c' : '-'}`;
const BUILD = new Set(['hasSmallICU', 'hasInspector']);

const config = internalBinding('config');
out('same object', internalBinding('config') === config);
out('extensible', Object.isExtensible(config), Object.isFrozen(config));
for (const key of Reflect.ownKeys(config)) {
  if (key === 'hasSmallICU') continue;
  const d = Object.getOwnPropertyDescriptor(config, key);
  const value = BUILD.has(key) ? 'build' : typeof d.value === 'function' ? 'function' : JSON.stringify(d.value);
  out(key, typeof d.value, value, flags(d));
}
const f = config.getDefaultLocale;
out('getDefaultLocale', f.name, f.length, typeof f(), typeof f.call(null, 1, 2, 3), typeof Reflect.apply(f, {}, []));
out('locale here', JSON.stringify(f()), navigator.language, JSON.stringify(navigator.languages));
const features = { ...process.features };
delete features.inspector;
delete features.cached_builtins;   // whether Node's built-ins are compiled ahead: Edge.js's are not
delete features.typescript;        // Node's flag for TypeScript, which Edge.js does not have
out('features', JSON.stringify(features));

// Changing a value does nothing: they are read-only.
const attempt = (what, g) => { try { out(what, JSON.stringify(g())); } catch (e) { out(what, 'throws', e.name); } };
attempt('assign', () => { config.bits = 1; return config.bits; });
attempt('assign strict', () => { 'use strict'; config.hasIntl = false; });
attempt('redefine', () => { Object.defineProperty(config, 'hasIntl', { value: 'x' }); return config.hasIntl; });
attempt('delete', () => [delete config.noBrowserGlobals, config.noBrowserGlobals]);

// The default locale, for each setting of the environment: the C locale and its names, real locales with their
// encodings, variants, scripts and modifiers, nonsense, and LC_ALL and LC_MESSAGES over LANG.
const script = `
  const f = require('internal/test/binding').internalBinding('config').getDefaultLocale;
  process.env.LANG = 'ja_JP'; process.env.LC_ALL = 'ko_KR';
  console.log(JSON.stringify([f(), navigator.language, f() === navigator.language]));
`;
const settings = [
  {}, { LANG: '' }, { LANG: 'C' }, { LANG: 'C.UTF-8' }, { LANG: 'POSIX' }, { LANG: 'en_US_POSIX' }, { LANG: 'c' },
  { LANG: 'en_US.UTF-8' }, { LANG: 'de_DE.UTF-8' }, { LANG: 'de_DE@euro' }, { LANG: 'fr_CA.ISO-8859-1' },
  { LANG: 'zh_Hant_TW.UTF-8' }, { LANG: 'sr_RS@latin' }, { LANG: 'ca_ES@valencia' }, { LANG: 'ja_JP.eucJP' },
  { LANG: 'nb_NO' }, { LANG: 'iw_IL' }, { LANG: 'no' }, { LANG: 'xx_YY' }, { LANG: 'tlh' }, { LANG: '  ' },
  { LANG: 'a-b_c@d=e;f' }, { LANG: 'en-GB' }, { LANG: 'EN_us' }, { LANG: '_US' }, { LANG: '@x' }, { LANG: '.' },
  { LANG: 'de_DE_PREEURO' }, { LANG: 'es_419' }, { LANG: 'und' }, { LANG: 'root' }, { LANG: 'i-klingon' },
  { LANG: 'x-private' }, { LANG: 'en_US@calendar=buddhist' }, { LANG: 'th_TH_TH' }, { LANG: 'zh_CN.GB18030' },
  { LANG: 'fr_FR', LC_ALL: 'it_IT' }, { LANG: 'fr_FR', LC_MESSAGES: 'de_DE' }, { LC_ALL: 'C', LANG: 'de_DE' },
  { LC_ALL: '', LANG: 'pt_BR' }, { LC_MESSAGES: 'C', LANG: 'pt_BR' }, { LC_CTYPE: 'ru_RU', LANG: 'pt_PT' },
];
for (const env of settings) {
  const r = spawnSync(process.execPath, ['--no-warnings', '--expose-internals', '-e', script], { env });
  out('locale', JSON.stringify(env), r.status, r.stdout.toString().trim());
}

// A Worker has the process's default.
const { Worker } = require('worker_threads');
const w = new Worker(`
  const c = require('internal/test/binding').internalBinding('config');
  require('worker_threads').parentPort.postMessage([c.getDefaultLocale(), Reflect.ownKeys(c).filter((k) => k !== 'hasSmallICU').join()]);
`, { eval: true });
w.on('message', (m) => out('worker', JSON.stringify(m), m[0] === f()));
