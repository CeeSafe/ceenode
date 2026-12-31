// internalBinding('module_wrap'), vm's module classes over it, and ES modules as programs, for Node and for the port: what
// a module object is, linking, instantiating and evaluating in every order, errors and where they say they are, contexts
// with their own microtasks, limits, import(), import.meta, synthetic modules, facades and code caches.
// Run with --expose-internals --no-warnings.
'use strict';
const { inspect } = require('util');
const vm = require('vm');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
if (!process.execArgv.includes('--experimental-vm-modules')) {
  process.exit(spawnSync(process.execPath, ['--experimental-vm-modules', ...process.execArgv, __filename], { stdio: 'inherit' }).status);
}
const { internalBinding } = require('internal/test/binding');
const binding = internalBinding('module_wrap');
const { ModuleWrap } = binding;
const { privateSymbols, isInsideNodeModules } = internalBinding('util');
const symbols = internalBinding('symbols');
const line = (...a) => fs.writeSync(1, a.map((v) => (typeof v === 'string' ? v : show(v))).join(' ') + '\n');
const show = (v) => { try { return inspect(v, { depth: 3, compact: 9, breakLength: Infinity }); } catch (e) { return `inspect: ${e.message}`; } };
const told = (e) => (e !== null && typeof e === 'object' && 'message' in e ? `${e.name}: ${e.message} ${e.code} ${e instanceof Error} ${Object.getOwnPropertyNames(e)}` : `threw ${String(e)}`);
const attempt = (fn) => { try { return fn(); } catch (e) { return told(e); } };
const arrow = (e) => (e !== null && typeof e === 'object' ? show(e[privateSymbols.arrow_message_private_symbol]) : '-');
const described = (d) => (d === undefined ? '-' : `${d.writable} ${d.enumerable} ${d.configurable} ${d.get ? 'get' : ''}${d.set ? 'set' : ''} ${'value' in d ? typeof d.value : ''}`);
const shape = (o) => { for (const k of Reflect.ownKeys(o)) { const d = attempt(() => Object.getOwnPropertyDescriptor(o, k)); line(' ', String(k), typeof d === 'string' ? d : described(d), typeof d?.value === 'function' ? `${d.value.name} ${d.value.length}` : ''); } };
const settled = (p) => p.then((v) => `fulfilled ${show(v)}`, (e) => `rejected ${told(e)} ${arrow(e)}`);
const quiet = (e) => line('unhandled', told(e));
process.on('unhandledRejection', quiet);

// The binding.
line('#', Reflect.ownKeys(binding).join(' '));
shape(binding);
line(described(Object.getOwnPropertyDescriptor(ModuleWrap, 'prototype')), ModuleWrap.name, ModuleWrap.length);
shape(ModuleWrap.prototype);
line(Object.getPrototypeOf(ModuleWrap) === Function.prototype, Object.getPrototypeOf(ModuleWrap.prototype));
const source = (text, name = 'm', ...more) => new ModuleWrap(name, undefined, text, 0, 0, ...more);
const synthetic = (names, steps = () => {}, name = 's', ...more) => new ModuleWrap(name, undefined, names, steps, ...more);
const ready = (wrap, ...deps) => { wrap.link(deps); wrap.instantiate(); return wrap; };

const contexts = {
  none: () => undefined,
  plain: () => vm.createContext({ line, from: 'sandbox' }),
  bare: () => vm.createContext(vm.constants.DONT_CONTEXTIFY),
  own: () => vm.createContext({ line, from: 'own' }, { microtaskMode: 'afterEvaluate' }),
};
const sources = {
  empty: '', plain: 'export const a = 1; export default 2; export let b; export function f() {} export class C {}',
  imports: 'import x from "x"; import { y as z } from "y"; import * as w from "w"; import "side"; export * from "all"; export * as named from "named"; export { q } from "q"; export { z }',
  repeated: 'import a from "x"; import { b } from "x"; import * as c from "x"; export * from "x"; import d from "X"',
  attributes: 'import a from "x" with { type: "json" }; import b from "x"; import c from "x" with { type: "json", more: "yes" }; import d from "x" with { more: "yes", type: "json" }; import e from "x" with {}',
  phases: 'import source s from "w"; import w from "w"; import source t from "v"',
  awaits: 'await 0; export const later = 1', forAwait: 'for await (const x of []) {}', nestedAwait: 'async () => { await 0 }',
  urls: 'export {};\n//# sourceURL=other.js\n//# sourceMappingURL=other.map', strict: 'export const that = this; export const kind = (function() { return this })()',
  meta: 'export const meta = import.meta', unicode: 'export const \u00fc = "\u{1f600}"; export { \u00fc as "a string", \u00fc as "\u{1f600}" }',
};
for (const [name, text] of Object.entries(sources)) {
  for (const [where, make] of Object.entries(contexts)) {
    line('#', name, where);
    const wrap = attempt(() => new ModuleWrap(`${name}.mjs`, make(), text, 0, 0, Symbol('id')));
    if (typeof wrap === 'string') { line(wrap); continue; }
    if (where !== 'none' && name !== 'plain') { line(wrap.getModuleRequests().length, wrap.getStatus()); continue; }
    line(wrap, wrap instanceof ModuleWrap); shape(wrap);
    const requests = wrap.getModuleRequests();
    line(requests, Array.isArray(requests), Object.isFrozen(requests), requests.every((r) => Object.isFrozen(r) && Object.isFrozen(r.attributes)));
    for (const r of requests.slice(0, 2)) { shape(r); shape(r.attributes); line(Object.getPrototypeOf(r), Object.getPrototypeOf(r.attributes)); }
    line(wrap.getModuleRequests() === requests, wrap.getStatus(), attempt(() => wrap.hasAsyncGraph), attempt(() => wrap.getNamespace()), attempt(() => wrap.instantiate()), attempt(() => wrap.getModuleSourceObject()));
    line(wrap[privateSymbols.host_defined_option_symbol], wrap[privateSymbols.source_map_data_private_symbol]);
  }
}
line('#', 'ids');
line(source('', 'url')[privateSymbols.host_defined_option_symbol], source('', 'url', Symbol('given'))[privateSymbols.host_defined_option_symbol], source('', 'url', symbols.source_text_module_default_hdo)[privateSymbols.host_defined_option_symbol], synthetic([])[privateSymbols.host_defined_option_symbol]);
for (const key of Object.getOwnPropertyNames(ModuleWrap.prototype).filter((k) => k !== 'constructor')) line(key, attempt(() => ModuleWrap.prototype[key].call({})));

// Sources that do not compile.
const bad = {
  token: 'export const a = 1;\n  const = 2;\n', export: 'export { nothing }', twice: 'export const a = 1; export { a };', letTwice: 'let a; let a;', octal: 'const a = 010;', with: 'with ({}) {}', await: 'function f() { await 0 }',
  unfinished: 'const a = `', regexp: '/(/', import: 'function f() { import x from "x" }', html: '<!-- hm', attribute: 'import x from "x" with { type: 1 }', attributes: 'import x from "x" with { a: "1", a: "2" }', surrogate: 'export { a as "\\ud800" }; const a = 1',
  long: `const a = "${'x'.repeat(200)}" oops`, tabs: '\t\tconst a = ;',
};
for (const [name, text] of Object.entries(bad)) {
  for (const [where, make] of Object.entries(contexts)) {
    if (where !== 'none' && name !== 'token') continue;
    try { new ModuleWrap(`file:///${name}.mjs`, make(), text, 3, 5); line('compiled', name); } catch (e) { line('#', name, where, told(e), arrow(e), e.stack.split('\n').slice(0, 3)); }
  }
}

// Linking.
line('#', 'linking');
{
  const x = synthetic(['default', 'b'], undefined, 'x'); const other = synthetic(['default', 'b'], undefined, 'other');
  const names = ['repeated', 'attributes', 'phases', 'imports'];
  for (const name of names) {
    const wrap = source(sources[name], name); const count = wrap.getModuleRequests().length;
    line(name, count, attempt(() => wrap.link(Array(count).fill(x))), attempt(() => wrap.link(Array(count).fill(other))));
    for (let i = 0; i < count; i++) line(' ', i, attempt(() => wrap.link(Array(count).fill(x).with(i, other))));
  }
  line(source('').link([]), attempt(() => synthetic([]).link([])), synthetic(['a']).getModuleRequests());
  const evil = source('import a from "it\'s %s %d \\"quoted\\" \\n"; import source b from "it\'s %s %d \\"quoted\\" \\n"', 'evil');
  line(attempt(() => evil.link([x, other])));
}

// Instantiating.
line('#', 'instantiating');
const failing = {
  missing: ['import { nothing } from "s"', ['a']], missingDefault: ['\n\n  import nothing from "s"; nothing', ['a']], missingAgain: ['import { a } from "s"; import { b } from "s"', ['a']], reexport: ['export { nothing } from "s"', []], fine: ['import { a } from "s"; export { a }; export * from "s"', ['a']],
};
for (const [name, [text, names]] of Object.entries(failing)) {
  for (const [where, make] of Object.entries(contexts)) {
    const context = make(); const wrap = new ModuleWrap(`file:///${name}.mjs`, context, text, 0, 0); wrap.link([new ModuleWrap('s', context, names, () => {})]);
    try { line(name, where, wrap.instantiate(), wrap.getStatus(), wrap.hasAsyncGraph, wrap.instantiate()); } catch (e) { line(name, where, told(e), arrow(e), e.stack.split('\n').slice(0, 2), wrap.getStatus()); }
    line(attempt(() => wrap.instantiate()), wrap.getStatus());
  }
}
{
  const inner = source('import "deep%s"', 'inner%d'); const outer = source('import "inner"', 'outer'); outer.link([inner]);
  line(attempt(() => outer.instantiate()), outer.getStatus(), inner.getStatus());
  inner.link([synthetic([])]); line(attempt(() => outer.instantiate()), outer.getStatus(), inner.getStatus());
  for (const [where, make] of Object.entries(contexts)) {
    const context = make(); const a = new ModuleWrap('a', context, 'import "b"', 0, 0); a.link([new ModuleWrap('b', context, 'import "c"', 0, 0)]);
    try { a.instantiate(); } catch (e) { line(where, told(e), arrow(e), e.stack.split('\n')[0]); }
  }
  const p = source('import { q, r } from "q"; export let p = 1; export const seen = () => [p, q, r()]', 'p'); const q = source('import { p, seen } from "p"; export let q = 2; export function r() { return p }', 'q');
  p.link([q]); q.link([p]); p.instantiate(); line(p.getStatus(), q.getStatus());
  p.evaluate(-1, false); line(p.getStatus(), q.getStatus(), p.getNamespace(), p.getNamespace().seen(), q.getNamespace());
  const self = source('import * as self from "self"; export { self }; export default 1', 'self'); self.link([self]); self.instantiate(); line(self.evaluateSync(), self.getNamespace().self === self.getNamespace());
  const star1 = synthetic(['same', 'one']), star2 = synthetic(['same', 'two']);
  const star = source('export * from "1"; export * from "2"', 'star'); star.link([star1, star2]); star.instantiate(); line(star.evaluateSync());
  const ambiguous = source('import { same } from "star"', 'file:///ambiguous.mjs'); ambiguous.link([star]); line(attempt(() => ambiguous.instantiate()));
}
// Source phase imports.
{
  const w = synthetic(['default'], undefined, 'w'); const wrap = source('import source s from "w"; import w from "w"; export { s }', 'phases'); wrap.link([w, w]);
  try { wrap.instantiate(); } catch (e) { line(told(e), arrow(e)); }
  const object = {}; line(w.setModuleSourceObject(object), w.getModuleSourceObject() === object, wrap.getStatus());
  line(attempt(() => { wrap.instantiate(); return wrap.evaluateSync().s === object; }));
}

const main = async () => {
  // Evaluating.
  const bodies = {
    empty: '', value: 'export const a = 1; 5', throws: 'export const a = 1;\n\n  throw new TypeError("thrown")', throwsValue: 'throw 5', throwsNull: 'throw null', throwsObject: 'throw { message: "an object" }', throwsFrozen: 'throw Object.freeze(new Error("frozen"))', reference: '\n nowhere', tdz: 'a; let a',
    awaits: 'export let a = 1; await 0; a = 2', awaitsThrow: 'await 0;\n throw new RangeError("later")', rejects: 'await Promise.reject(new Error("rejected"))', stalls: 'export let a = 1; await new Promise(() => {}); a = 2', deep: 'throw function f() {}', microtasks: 'export let a = 1; Promise.resolve().then(() => { a = 2 })', strictly: 'undeclared = 1',
  };
  for (const [name, text] of Object.entries(bodies)) {
    for (const [where, make] of Object.entries(contexts)) {
      line('#', 'evaluate', name, where);
      const wrap = ready(new ModuleWrap(`file:///${name}.mjs`, make(), text, 0, 0));
      line(wrap.hasAsyncGraph, wrap.getStatus());
      const promise = wrap.evaluate(-1, false);
      line(promise instanceof Promise, where === 'own' ? '' : promise, wrap.getStatus(), wrap.getNamespace());
      if (name !== 'stalls') line(await settled(promise)); else promise.catch(() => {});
      line(wrap.getStatus(), wrap.getNamespace(), wrap.getStatus() === binding.kErrored ? told(wrap.getError()) : '');
      const again = wrap.evaluate(-1, false); line(again === promise, wrap.getStatus());
      if (name !== 'stalls') line(await settled(again));
      line(described(Object.getOwnPropertyDescriptor(wrap, 'hasAsyncGraph')), wrap.instantiate());
    }
  }
  for (const [name, text] of Object.entries(bodies)) {
    for (const where of ['none', 'plain', 'own']) {
      const wrap = ready(new ModuleWrap(`file:///${name}.mjs`, contexts[where](), text, 0, 0));
      if (wrap.hasAsyncGraph) continue;
      try { line('# sync', name, where, wrap.evaluateSync('this.mjs', 'parent.js')); } catch (e) { line('# sync', name, where, told(e), arrow(e), typeof e?.stack === 'string' ? e.stack.split('\n').slice(0, 2) : ''); }
      line(wrap.getStatus(), attempt(() => wrap.evaluateSync()));
    }
  }
  await new Promise(setImmediate);
  // An error of a dependency's is everybody's.
  {
    const bottom = source('throw new Error("bottom")', 'bottom'); const middle = source('import "bottom"', 'middle'); const top = source('import "middle"; import "bottom"', 'top');
    bottom.link([]); middle.link([bottom]); top.link([middle, bottom]); top.instantiate();
    const p = top.evaluate(-1, false); line(await settled(p), bottom.getStatus(), middle.getStatus(), top.getStatus(), top.getError() === bottom.getError(), middle.getError() === bottom.getError());
    const order = []; globalThis.order = order;
    const c = ready(source('order.push("c"); await 0; order.push("c after")', 'c')); const d = ready(source('order.push("d")', 'd')); const e = source('import "c"; import "d"; order.push("e")', 'e');
    e.link([c, d]); e.instantiate(); const q = e.evaluate(-1, false); line(e.hasAsyncGraph, e.hasTopLevelAwait, d.hasAsyncGraph, e.getStatus()); await q; line(order);
  }

  // Synthetic modules.
  line('#', 'synthetic');
  {
    let that; const cjs = { cjs: true };
    const wrap = new ModuleWrap('syn', undefined, ['a', 'default', 'a b'], function(...args) { that = [this === wrap, args.length, wrap.getStatus()]; wrap.setExport('a', 1); this.setExport('default', () => 2); }, cjs);
    line(wrap, wrap[symbols.imported_cjs_symbol] === cjs); shape(wrap);
    line(wrap.getStatus(), attempt(() => wrap.hasAsyncGraph), attempt(() => wrap.getNamespace()), attempt(() => wrap.setExport('a', 'early')));
    line(wrap.instantiate(), wrap.hasAsyncGraph, wrap.getNamespace());
    const p = wrap.evaluate(-1, false); line(p, that, wrap.getStatus(), wrap.getNamespace()); line(await p);
    line(attempt(() => wrap.setExport('nowhere', 1)), wrap.setExport('a', 'after'), wrap.getNamespace().a, wrap.evaluate(-1, false) === p, wrap.evaluateSync());
    for (const [name, steps] of Object.entries({ throws() { throw new Error('steps'); }, value() { return 5; }, promise() { return Promise.reject(new Error('unseen')); }, primitive() { throw 7; } })) {
      const one = ready(synthetic(['a'], steps, name)); line(name, await settled((async () => one.evaluate(-1, false))()), one.getStatus());
      const two = ready(synthetic(['a'], steps, name)); line(name, attempt(() => two.evaluateSync('f', 'p')), two.getStatus());
      const user = source('import { a } from "s"; export { a }', 'user'); user.link([synthetic(['a'], steps, name)]); user.instantiate(); line(name, await settled((async () => user.evaluate(-1, false))()));
    }
    for (const [where, make] of Object.entries(contexts)) { const s = new ModuleWrap('s', make(), ['a'], function() { this.setExport('a', [where]); }); line(where, attempt(() => new ModuleWrap('s', make(), ['a', 'a'], () => {}).getStatus()), ready(s).evaluateSync(), await settled((async () => s.evaluate(-1, false))())); }
    line(attempt(() => new ModuleWrap('s', undefined, [''], () => {}).getStatus()));
  }

  // Limits.
  line('#', 'limits');
  for (const [where, make] of Object.entries(contexts)) {
    const loop = ready(new ModuleWrap('loop', make(), 'while (true);', 0, 0)); try { loop.evaluate(20, false); } catch (e) { line(where, told(e), arrow(e), loop.getStatus()); }
    line(where, await settled(ready(new ModuleWrap('quick', make(), '1', 0, 0)).evaluate(1000, true)));
    line(where, attempt(() => ready(new ModuleWrap('s', make(), ['a'], () => { for (;;); })).evaluate(20, false)));
  }
  line(attempt(() => ready(new ModuleWrap('own', contexts.own(), 'Promise.resolve().then(() => { for (;;); })', 0, 0)).evaluate(20, false)));
  line(attempt(() => ready(new ModuleWrap('own', contexts.own(), 'await 0; for (;;);', 0, 0)).evaluate(20, false)));
  line(attempt(() => { const inner = ready(source('for (;;);')); return ready(synthetic([], () => { inner.evaluate(20, false); })).evaluate(100000, false); }));

  // import() and import.meta.
  line('#', 'import');
  const { SourceTextModule, SyntheticModule } = vm;
  const target = new SyntheticModule(['x'], function() { this.setExport('x', 1); }); await target.link(() => {}); await target.evaluate();
  const dynamic = async (specifier, referrer, attributes, phase) => { line('asked', specifier, referrer === undefined ? 'undefined' : referrer.constructor.name, attributes, Object.isFrozen(attributes), Object.getPrototypeOf(attributes), phase); if (specifier === 'fails') throw new Error('refused'); if (specifier === 'odd') return 5; return target; };
  for (const [where, make] of Object.entries(contexts)) {
    const context = make();
    const m = new SourceTextModule('export const got = await Promise.allSettled([import("a"), import("b", { with: { type: "json", k: "v" } }), import("fails"), import("odd"), import(5), import("x", { with: 5 }), import("x", { with: { a: 1 } }), import({ toString() { throw new Error("no text") } })]); export const ours = import("a") instanceof Promise;', { context, identifier: `dynamic ${where}`, importModuleDynamically: dynamic, initializeImportMeta(meta, module) { line('meta', module === m, Object.getPrototypeOf(meta), Reflect.ownKeys(meta)); meta.url = 'mine'; } });
    if (where === 'own') { m.linkRequests([]); m.instantiate(); m.evaluate().catch(() => {}); continue; }
    await m.link(() => {}); await m.evaluate(); line(where, m.namespace.ours, m.namespace.got.map((r) => (r.status === 'rejected' ? told(r.reason) : r.value)));
    const s = new vm.Script('import("a")', { importModuleDynamically: dynamic }); const p = context === undefined ? s.runInThisContext() : s.runInContext(context); line(p instanceof Promise, await p);
    const meta = new SourceTextModule('export const meta = import.meta; export const same = meta === import.meta', { context, initializeImportMeta(meta) { meta.url = 'mine'; if (where === 'bare') throw new Error('meta'); } });
    await meta.link(() => {}); line(await settled(meta.evaluate()), attempt(() => meta.namespace.meta), attempt(() => meta.namespace.same));
    line(await settled((context === undefined ? vm.runInThisContext : (c) => vm.runInContext(c, context))('import("fs")')));
    const none = new SourceTextModule('export const p = import("a"); export const m = import.meta; p.catch(() => {})', { context }); await none.link(() => {}); await none.evaluate(); line(await settled(none.namespace.p), none.namespace.m);
  }
  line(Object.keys(await import('fs')).length > 50, await settled(import('./nowhere.mjs')).then((t) => t.split('\n')[0].replace(__dirname, '')), await settled(import('data:text/javascript,export default 5')), await settled(import('data:text/javascript,throw new Error("data")')));
  line(await settled(eval('import("data:text/javascript,export default 6")')), await settled(new Function('return import("data:text/javascript,export default 7")')()), await settled((0, eval)('import("data:text/javascript,export default 8")')));

  // What an evaluation that fails tells the process.
  line('#', 'rejections');
  { const wrap = ready(source('throw new Error("seen to")')); line(attempt(() => wrap.evaluateSync())); await new Promise(setImmediate);
    ready(source('throw new Error("nobody sees")')).evaluate(-1, false); await new Promise(setImmediate);
    const p = Promise.reject(new Error('given')); line(attempt(() => binding.throwIfPromiseRejected(p))); await new Promise(setImmediate);
    line(binding.throwIfPromiseRejected(Promise.resolve(1)), binding.throwIfPromiseRejected(new Promise(() => {})), binding.throwIfPromiseRejected(5), binding.throwIfPromiseRejected());
    for (const value of [5, null, undefined, 'text', { a: 1 }]) line(attempt(() => binding.throwIfPromiseRejected(Promise.reject(value)))); await new Promise(setImmediate); }

  // Facades.
  line('#', 'facades');
  { const wrap = ready(source('export default 1; export const a = 2; export let b = 3; export const set = (v) => { b = v }', 'original')); wrap.evaluateSync();
    const facade = binding.createRequiredModuleFacade(wrap); line(facade, Reflect.ownKeys(facade), facade.set(9), facade.b, binding.createRequiredModuleFacade(wrap) === facade); shape(facade); }

  // Code caches.
  line('#', 'caches');
  { const text = 'export const a = 1; export function f() { return a }'; const wrap = source(text, 'cached'); const data = wrap.createCachedData(); line(Buffer.isBuffer(data), data.length > 100);
    const user = ready(source(text, 'cached', data)); line(user.evaluateSync().f(), attempt(() => source(`${text};`, 'cached', data)), attempt(() => source(text, 'cached', Buffer.alloc(10))), attempt(() => source(text, 'cached', new Uint8Array(0))), attempt(() => source(text, 'cached', new DataView(data.buffer, data.byteOffset, data.length)).getStatus()));
    line(ready(source(text)).createCachedData().length > 100, attempt(() => source('const = ', 'cached', data)));
    const m = new SourceTextModule(text); line(m.createCachedData().length > 100); await m.link(() => {}); await m.evaluate(); line(attempt(() => m.createCachedData())); }

  // vm's classes.
  line('#', 'classes');
  for (const [where, make] of Object.entries(contexts)) {
    if (where === 'own') continue;
    const context = make(); const steps = []; const m = new SourceTextModule('import { a } from "dep"; import source s from "src"; export const sum = a + 1; export default s', { context, identifier: 'top' });
    line(m, m.status, m.dependencySpecifiers, m.moduleRequests, attempt(() => m.namespace), attempt(() => m.error), attempt(() => m.hasAsyncGraph()), m.hasTopLevelAwait());
    line(await settled(m.evaluate()), await settled((async () => m.instantiate())()), attempt(() => m.linkRequests([])));
    line(where, await settled(m.link(async (specifier, referencing, extra) => { steps.push([specifier, referencing === m, extra]); const d = new SyntheticModule(['a'], function() { this.setExport('a', 1); }, { context, identifier: specifier }); await d.link(() => {}); return d; })), steps, m.status);
  }
  for (const linker of [() => 5, () => { throw new Error('linker'); }, async () => { throw new Error('linker'); }, () => new SourceTextModule('', { context: vm.createContext({}) }), () => new SourceTextModule('syntax error')]) { const m = new SourceTextModule('import "x"'); line(await settled(m.link(linker)), m.status, m.status === 'errored' ? told(m.error) : ''); }
  { const m = new SourceTextModule('import { b } from "b"; export const a = b'); const b = new SourceTextModule('export const b = 5'); m.linkRequests([b]); b.linkRequests([]); m.instantiate(); line(m.status, b.status, m.hasAsyncGraph()); await m.evaluate(); line(m.status, b.status, m.namespace, await settled(m.evaluate()), await settled(m.link(() => {}))); }
  { const m = new SourceTextModule('while (true);'); await m.link(() => {}); line(await settled(m.evaluate({ timeout: 20 })), m.status, attempt(() => m.error)); }
  line(await settled((async () => new SyntheticModule(['a', 'a'], () => {}))()), attempt(() => new SyntheticModule(['a'], () => {}).setExport('a', 1)), attempt(() => new SyntheticModule(5, () => {})), attempt(() => new SourceTextModule('', { context: {} })));

  programs();
};

// Programs.
const programs = () => {
  const dir = path.join(os.tmpdir(), 'module-wrap-dump'); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const files = {
    'syntax.mjs': 'const a = 1;\n  const = 2;\n', 'missing.mjs': 'import { nothing } from "./ok.mjs";\n', 'missingdep.mjs': 'import "./missing.mjs";\n', 'nomodule.mjs': 'import "./nowhere.mjs";\n', 'ok.mjs': 'export const ok = 1; export default 2; console.log("ok ran");\n', 'throws.mjs': 'import "./ok.mjs";\nfunction f() {\n  throw new TypeError("thrown");\n}\nf();\n',
    'throwsvalue.mjs': 'throw 5;\n', 'reference.mjs': '\nmodule.exports = 5;\n', 'later.mjs': 'await 1;\nthrow new Error("later");\n', 'stalls.mjs': 'import "./ok.mjs";\n  await new Promise(() => {});\n', 'stallsdep.mjs': 'import "./stalls.mjs";\nawait 0;\n', 'exits.mjs': 'process.on("exit", (c) => console.log("exit", c));\nawait new Promise(() => {});\n', 'code.mjs': 'process.exitCode = 4;\nawait new Promise(() => {});\n',
    'timer.mjs': 'await new Promise((r) => setTimeout(r, 5)); console.log("waited");\n', 'never.mjs': 'import("./stalls.mjs").then(() => console.log("no")); console.log("goes on");\n', 'meta.mjs': 'console.log(Reflect.ownKeys(import.meta), import.meta.filename, import.meta.dirname, import.meta.main, import.meta.resolve("./x"), import.meta.url);\n',
    'cycle1.mjs': 'import { b } from "./cycle2.mjs"; export const a = 1; console.log(b);\n', 'cycle2.mjs': 'import { a } from "./cycle1.mjs"; export const b = typeof (() => a); try { a } catch (e) { console.log(e.message) }\n', 'json.mjs': 'import j from "./j.json" with { type: "json" }; console.log(j);\n', 'nojson.mjs': 'import j from "./j.json";\n', 'j.json': '{"a":1}\n', 'fromcjs.mjs': 'import c, { named } from "./c.cjs"; console.log(c, named);\n', 'c.cjs': 'exports.named = 1; exports.other = 2;\n', 'nonamed.mjs': 'import { nowhere } from "./c.cjs";\n',
    'req.cjs': 'console.log(require("./ok.mjs"), require("./ok.mjs") === require("./ok.mjs"));\n', 'reqtla.cjs': 'require("./later.mjs");\n', 'reqthrows.cjs': 'require("./throws.mjs");\n', 'reqreference.cjs': 'try { require("./reference.mjs") } catch (e) { console.log(e.message) }\nrequire("./reference.mjs");\n', 'reqsyntax.cjs': 'require("./syntax.mjs");\n', 'reqmissing.cjs': 'require("./missing.mjs");\n', 'reqcycle.mjs': 'import "./back.cjs"; export const x = 1;\n', 'back.cjs': 'require("./reqcycle.mjs");\n', 'reqstalls.cjs': 'try { require("./stalls.mjs") } catch (e) { console.log(e.code) }\n', 'esmodule.cjs': 'const m = require("./named.mjs"); console.log(m, m.__esModule);\n', 'named.mjs': 'export default class X {}; export const n = 1;\n', 'exportsname.cjs': 'console.log(require("./exp.mjs"));\n', 'exp.mjs': 'const v = { whole: true }; export { v as "module.exports" }; export const n = 1;\n',
    'ambiguous.js': 'const fs = require("fs");\nawait 0;\n', 'detected.js': 'import fs from "fs"; console.log(typeof fs, typeof require);\n', 'tla.js': 'await 0; console.log("tla", typeof module);\n', 'evalimport.cjs': 'import("./ok.mjs").then((m) => console.log(m)); vm = require("vm"); console.log(vm.runInThisContext("5"));\n', 'worker.mjs': 'import { Worker, isMainThread } from "worker_threads"; if (isMainThread) new Worker(new URL(import.meta.url)).on("exit", (c) => console.log("worker", c)); else { await import("./ok.mjs"); await new Promise(() => {}); }\n',
  };
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  const run = (args, env = {}) => { const r = spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env } }); line('#', args.join(' '), r.status, r.signal); for (const s of [r.stdout, r.stderr]) line(s.replace(/Node\.js v[\d.]+/, 'Node.js').replace(/\n {4}at (?!file:|Object\.<anonymous>)[^\n]*/g, '').replace(/^node:internal\/.*?:\d+$/gm, 'internal').replace(/\(node:\d+\)/g, '(node)').replace('`edge --trace', '`node --trace').replaceAll(process.execPath, 'node')); };
  for (const name of Object.keys(files)) if (!/^(j\.json|c\.cjs|back\.cjs|named\.mjs|exp\.mjs)$/.test(name)) run([name]);
  run(['--no-warnings', 'stalls.mjs']); run(['--no-warnings', 'stallsdep.mjs']); run(['--experimental-print-required-tla', 'reqtla.cjs']); run(['--experimental-print-required-tla', 'reqstalls.cjs']); run(['--input-type=module', '-e', 'await new Promise(() => {})']); run(['--input-type=module', '-e', 'console.log(import.meta.url, typeof require); throw new Error("e")']); run(['--import', './ok.mjs', '-p', '1']); run(['--check', 'syntax.mjs']); run(['--trace-uncaught', 'later.mjs']); run(['--unhandled-rejections=warn', 'later.mjs']);
  const cache = path.join(dir, 'cache'); for (let i = 0; i < 3; i++) run(['throws.mjs'], { NODE_COMPILE_CACHE: cache });
  const kept = fs.readdirSync(cache, { recursive: true }).filter((f) => fs.statSync(path.join(cache, f)).isFile()); line('kept', kept.length);
  fs.rmSync(dir, { recursive: true, force: true });
};
main().catch((e) => { line('failed', e?.stack ?? e); process.exitCode = 1; });
