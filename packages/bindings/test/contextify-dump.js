// internalBinding('contextify') and vm over it, for Node and for the port: contexts over sandboxes of every kind and what
// each operation leaves on the sandbox and on the global, scripts, functions, their errors, code caches, and limits.
// Run with --expose-internals --no-warnings.
'use strict';
const { inspect } = require('util');
const vm = require('vm');
const fs = require('fs');
const { internalBinding } = require('internal/test/binding');
const contextify = internalBinding('contextify');
const { privateSymbols } = internalBinding('util');
const line = (...a) => fs.writeSync(1, a.map((v) => (typeof v === 'string' ? v : show(v))).join(' ') + '\n');
const show = (v) => { try { return inspect(v, { depth: 3, compact: 9, breakLength: Infinity }); } catch (e) { return `inspect: ${e.message}`; } };
const attempt = (fn) => { try { return fn(); } catch (e) { return e !== null && typeof e === 'object' ? `${e.name}: ${e.message} ${e.code} ${e instanceof Error}` : `threw ${String(e)}`; } };
const describe = (d) => (d === undefined ? '-' : `${d.writable} ${d.enumerable} ${d.configurable} ${d.get ? 'get' : ''}${d.set ? 'set' : ''} ${'value' in d ? typeof d.value : ''}`);
const shape = (o) => { for (const [k, d] of Object.entries(Object.getOwnPropertyDescriptors(o))) line(' ', k, describe(d), typeof d.value === 'function' ? `${d.value.name} ${d.value.length}` : ''); };

// The binding.
line('#', Reflect.ownKeys(contextify).join(' '));
shape(contextify); line(describe(Object.getOwnPropertyDescriptor(contextify.ContextifyScript, 'prototype')));
shape(contextify.constants); shape(contextify.constants.measureMemory); shape(contextify.constants.measureMemory.mode); shape(contextify.constants.measureMemory.execution);
line(contextify.constants);
shape(contextify.ContextifyScript.prototype);
line(Reflect.ownKeys(contextify.ContextifyScript.prototype), Object.getPrototypeOf(contextify.ContextifyScript) === Function.prototype);

// Contexts.
const calls = [];
const sandboxes = {
  plain: () => ({ a: 1, f() { return this; } }),
  empty: () => ({}),
  bare: () => Object.create(null),
  frozen: () => Object.freeze({ a: 1 }),
  sealed: () => Object.seal({ a: 1 }),
  closed: () => Object.preventExtensions({ a: 1 }),
  accessors: () => { let n = 1; return { get a() { return n; }, set a(v) { n = v * 2; }, get onlyGet() { return 'g'; }, set onlySet(v) { calls.push(v); }, get thrower() { throw new TypeError('getter'); }, set thrower(v) { throw new TypeError('setter'); } }; },
  inherited: () => Object.create({ a: 'up', get up() { return 'inherited getter'; }, set down(v) { this.downed = v; } }, { own: { value: 1, enumerable: true, writable: true, configurable: true } }),
  readonly: () => Object.defineProperties({}, { a: { value: 1, enumerable: true }, b: { value: 2, writable: true }, c: { value: 3, configurable: true } }),
  indexed: () => ({ 0: 'zero', 7: 'seven', 4294967295: 'no index', '-1': 'minus', a: 1 }),
  symbols: () => ({ [Symbol.for('s')]: 1, [Symbol.toStringTag]: 'Tagged', a: 1 }),
  array: () => [1, 2, 3],
  function: () => Object.assign(function named() {}, { a: 1 }),
  classy: () => new (class Special { constructor() { this.a = 1; } m() { return 'm'; } })(),
  date: () => Object.assign(new Date(0), { a: 1 }),
  map: () => Object.assign(new Map([[1, 2]]), { a: 1 }),
  shadowing: () => ({ Object: 'mine', Array: 1, undefined: 2, globalThis: 'g', eval: 'e', a: 1 }),
  proxy: () => new Proxy({ a: 1 }, {}),
  liar: () => new Proxy({ a: 1 }, { get(t, k) { return k === 'a' ? 'lie' : Reflect.get(t, k); }, has() { return true; } }),
};
const operations = {
  read: 'a', readMissing: 'typeof nowhere', readThis: 'this.a', readMissingName: 'nowhere', write: 'a = 5; a', writeNew: 'n = 5; n', writeThis: 'this.n = 5; n', strictNew: '"use strict"; n = 5', strictThis: '"use strict"; this.n = 5; n', strictWrite: '"use strict"; a = 6; a',
  declareVar: 'var v = 1; v', declareVarA: 'var a; a', declareVarAValue: 'var a = 9; a', declareLet: 'let l = 1; l', declareLetA: 'let a = 9; a', declareConst: 'const k = 1; typeof this.k', declareClass: 'class C {}; typeof C',
  declareFunction: 'function fn() { return 1 } fn()', declareFunctionA: 'function a() { return 1 } typeof a', strictDeclareFunction: '"use strict"; function fn() { return 1 } typeof this.fn', twice: 'var v = 1; var v = 2; v',
  remove: 'delete a', removeThis: 'delete this.a', removeNew: 'n = 1; delete n', removeVar: 'var v = 1; delete v', removeMissing: 'delete this.nowhere', removeBuiltin: 'delete this.Map; typeof Map',
  define: 'Object.defineProperty(this, "a", { value: 7 }); a', defineNew: 'Object.defineProperty(this, "n", { value: 7 }); n', defineOpen: 'Object.defineProperty(this, "n", { value: 7, writable: true, enumerable: true, configurable: true }); n = 8; n',
  defineClosed: 'Object.defineProperty(this, "n", { value: 7 }); n = 8; n', defineClosedStrict: '"use strict"; Object.defineProperty(this, "n", { value: 7 }); n = 8; n', defineTwice: 'Object.defineProperty(this, "n", { value: 7 }); Object.defineProperty(this, "n", { value: 8 }); n',
  defineAccessor: 'Object.defineProperty(this, "n", { get() { return 11 }, set(v) { this.was = v }, configurable: true }); n = 3; n + String(this.was)', defineGetter: 'Object.defineProperty(this, "n", { get() { return 11 } }); n = 3; n', defineSetter: 'Object.defineProperty(this, "n", { set(v) {} }); n',
  defineEmpty: 'Object.defineProperty(this, "n", {}); n', defineIndex: 'Object.defineProperty(this, 9, { value: 7, enumerable: true }); this[9]', defineSymbol: 'Object.defineProperty(this, Symbol.for("d"), { value: 7 }); this[Symbol.for("d")]', defineReflect: 'Reflect.defineProperty(this, "a", { value: 3 })',
  descriptor: 'JSON.stringify(Object.getOwnPropertyDescriptor(this, "a"))', descriptorNew: 'n = 1; JSON.stringify(Object.getOwnPropertyDescriptor(this, "n"))', descriptorBuiltin: 'JSON.stringify(Object.getOwnPropertyDescriptor(this, "Map"))', descriptorMissing: 'Object.getOwnPropertyDescriptor(this, "nowhere")', descriptorIndex: 'JSON.stringify(Object.getOwnPropertyDescriptor(this, 0))',
  keys: 'Object.keys(this).join()', names: 'Object.getOwnPropertyNames(this).filter((n) => !/^[A-Z]|^(eval|parse|is|decode|encode|escape|unescape|undefined|globalThis|console)/.test(n)).sort().join()', symbols: 'Object.getOwnPropertySymbols(this).map(String).sort().join()', owned: 'Reflect.ownKeys(this).filter((n) => typeof n === "symbol" || !/^[A-Z]/.test(n)).length > 3', forIn: 'let s = ""; for (const k in this) s += k + ";"; s',
  has: '"a" in this', hasNowhere: '"nowhere" in this', hasInherited: '"toString" in this', hasOwn: 'Object.prototype.hasOwnProperty.call(this, "a")', hasOwnInherited: 'Object.prototype.hasOwnProperty.call(this, "up")', enumerable: 'Object.prototype.propertyIsEnumerable.call(this, "a")', has0: '0 in this',
  index: 'this[0]', indexWrite: 'this[1] = "one"; this[1]', indexRemove: 'delete this[0]', indexKeys: 'Object.keys(this).filter((k) => k >= 0).join()', symbol: 'this[Symbol.for("s")]', symbolWrite: 'this[Symbol.for("w")] = 1; this[Symbol.for("w")]', symbolRemove: 'delete this[Symbol.for("s")]',
  tag: 'Object.prototype.toString.call(this)', constructorName: 'typeof constructor', proto: 'Object.getPrototypeOf(this) === Object.prototype', setProto: 'Object.setPrototypeOf(this, { grand: 1 }); this.grand', freeze: 'Object.freeze(this); Object.isFrozen(this)', prevent: 'Object.preventExtensions(this); this.n = 1; typeof n', assign: 'Object.assign(this, { a: 2, n: 3 }); a + n', reflectSet: 'Reflect.set(this, "n", 3)', reflectSetA: 'Reflect.set(this, "a", 3)',
  self: 'self = this; self === this', method: 'typeof f === "function" ? f() === this : "none"', methodThis: 'typeof f === "function" ? this.f() === globalThis : "none"', onlyGet: 'this.onlyGet = 1; this.onlyGet', onlySet: 'onlySet = 4; this.onlySet', strictOnlyGet: '"use strict"; this.onlyGet = 1', thrower: 'thrower', throwerWrite: 'thrower = 1', up: 'up', down: 'down = 4; this.downed', m: 'typeof m',
  increment: 'a++; a', compound: 'a += "x"; a', logical: 'this.n ??= 4; n', destructure: '({ a: x, ...rest } = { a: 1, q: 2 }); JSON.stringify([x, rest])', evaluated: 'eval("var e = 1; e")', indirect: '(0, eval)("var e = 1"); e', builtin: 'Array.isArray([])', builtinWrite: 'Map = 5; Map', nan: 'NaN = 1; String(NaN)', undefinedWrite: 'undefined = 1; String(undefined)', infinity: '"use strict"; Infinity = 1', math: 'Math.max(1, 2)', functions: 'new Function("return this")() === this', typeofFunction: 'typeof function() {}', json: 'JSON.stringify(this)',
};
// What the port answers in its own way, which contextify-misuse.js has: names behind a proxy, and strict `a = 1` of a name
// that the sandbox inherits.
const own = { inherited: /^strictWrite$/, proxy: /^(has|hasNowhere|has0|hasOwn|enumerable|keys|forIn|json|remove|strictNew)$/ };
own.liar = own.proxy;
for (const [kind, make] of Object.entries(sandboxes)) {
  line('==', kind);
  for (const [name, code] of Object.entries(operations)) {
    if (own[kind]?.test(name)) continue;
    const sandbox = make();
    const context = attempt(() => vm.createContext(sandbox));
    if (context !== sandbox) { line(name, context); continue; }
    const result = String(attempt(() => vm.runInContext(code, sandbox))).replace(/^TypeError: .*/, 'TypeError');
    const after = Reflect.ownKeys(sandbox).map((k) => `${String(k)}:${describe(Reflect.getOwnPropertyDescriptor(sandbox, k)).trim()}`).join(',');
    line(name, result, '|', after, '|', attempt(() => vm.runInContext('Object.getOwnPropertyNames(globalThis).filter((n) => n.length < 9 && /^[a-z0-9]/.test(n) && !/^(eval|is|parse|escape|console)/.test(n)).sort().join()', sandbox)));
  }
}
line(calls);

// Without a sandbox, and what a context is made with.
{
  const bare = vm.createContext(vm.constants.DONT_CONTEXTIFY);
  line(typeof bare, vm.isContext(bare), vm.runInContext('globalThis', bare) === bare, Object.prototype.toString.call(bare));
  bare.outer = 1; line(vm.runInContext('outer = outer + 1; var v = 1; outer', bare), bare.outer, bare.v, Object.keys(bare));
  line(attempt(() => { vm.runInContext('Object.freeze(globalThis)', bare); return vm.runInContext('"use strict"; q = 1', bare); }), attempt(() => vm.runInContext('"use strict"; outer = 9', bare)));
  line(vm.isContext({}), vm.isContext(globalThis), attempt(() => vm.isContext(5)), attempt(() => vm.createContext(bare) === bare), attempt(() => vm.createContext(null)), attempt(() => vm.createContext(5)));
  const own = vm.createContext({}); line(vm.createContext(own) === own, vm.isContext(own), vm.isContext(vm.runInContext('globalThis', own)), typeof own[privateSymbols.contextify_context_private_symbol], typeof own[privateSymbols.host_defined_option_symbol]);
  line(Reflect.ownKeys(own[privateSymbols.contextify_context_private_symbol]), Object.prototype.toString.call(own[privateSymbols.contextify_context_private_symbol]));
  const made = contextify.makeContext({}, 'n', undefined, true, true, false, Symbol('id')); line(made, typeof made[privateSymbols.host_defined_option_symbol]);
  for (const codeGeneration of [undefined, {}, { strings: false }, { wasm: false }, { strings: false, wasm: false }]) {
    const c = vm.createContext({}, { codeGeneration, name: 'c', origin: 'http://x' });
    line(codeGeneration, attempt(() => vm.runInContext('eval("1")', c)), attempt(() => vm.runInContext('new Function("return 2")()', c)), attempt(() => vm.runInContext('new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])) + ""', c)), attempt(() => vm.runInContext('try { eval("1"); true } catch (e) { e instanceof EvalError }', c)));
  }
  line(vm.runInNewContext('typeof Intl.v8BreakIterator'), typeof Intl.v8BreakIterator, vm.runInNewContext('Object.getOwnPropertyNames(globalThis).sort().join()'));
  line(vm.runInNewContext('[typeof console, typeof process, typeof require, typeof setTimeout, typeof WebAssembly, typeof SharedArrayBuffer, typeof Atomics].join()'));
  const a = vm.createContext({ shared: {} }); const b = vm.createContext({ shared: a.shared, other: a });
  line(vm.runInContext('shared.x = 1; other.y = 2; Object.keys(other).join()', b), a, vm.runInContext('y', a), vm.runInContext('Array', a) === vm.runInContext('Array', b), vm.runInContext('[] instanceof Array', a), vm.runInContext('[]', a) instanceof Array);
  const inherits = vm.createContext({ p: 1 }); const g = vm.runInContext('globalThis', inherits);
  line(vm.runInContext('Object.create(globalThis).p', inherits), vm.runInContext('var o = Object.create(globalThis); o.p = 2; [o.p, p, Object.keys(o)].join()', inherits));
  g.fromOutside = 1; line(inherits, g.p, delete g.p, inherits, Object.keys(g), attempt(() => { g.strict = 5; return inherits.strict; }), g === inherits);
  inherits.late = () => 'late'; line(vm.runInContext('late()', inherits)); inherits.g = g; line(vm.runInContext('g === globalThis', inherits), vm.runInContext('g', inherits) === g);
  inherits.s = inherits; line(vm.runInContext('s === globalThis', inherits), vm.runInContext('s', inherits) === g);
  const nested = vm.createContext({ vm, line }); line(vm.runInContext('vm.runInNewContext("x + 1", { x: 1 })', nested), vm.runInContext('vm.runInThisContext("typeof x")', nested));
}
// Functions that are declared keep their names after the script, and see what the sandbox gets later.
{
  const c = vm.createContext({ n: 1 }); const { get } = vm.runInContext('({ get: () => typeof n + n })', c);
  c.n = 2; line(get()); delete c.n; line(attempt(get)); c.n = 'back'; line(get());
  vm.runInContext('let scoped = 1; const fixed = 2; class Kept {}', c); line(vm.runInContext('scoped + fixed', c), c, attempt(() => vm.runInContext('let scoped', c)), attempt(() => vm.runInContext('fixed = 1', c)), attempt(() => vm.runInContext('var scoped', c)));
  c.scoped = 'sandbox'; line(vm.runInContext('scoped', c), vm.runInContext('globalThis.scoped', c));
  line(attempt(() => vm.runInContext('let n = 1', c)), attempt(() => vm.runInContext('var z; let z', c)), attempt(() => vm.runInContext('let undefined', c)));
}

// Scripts.
const { ContextifyScript } = contextify;
const frames = (e, n = 4) => String(e?.stack).split('\n').slice(0, n + 5).filter((l) => !/node:|contextify-dump|^\s*$/.test(l)).join('\\n');
{
  const s = new ContextifyScript('this', 'f.js', 0, 0, undefined, false, undefined, Symbol('own')); line(s, Reflect.ownKeys(s), Object.prototype.toString.call(s), s instanceof ContextifyScript, s[privateSymbols.host_defined_option_symbol]);
  const id = Symbol('id'); const full = new ContextifyScript('1;\n//# sourceURL=named.js\n//# sourceMappingURL=m.map', 'f.js', 3, 4, undefined, true, undefined, id);
  line(Reflect.ownKeys(full), full.sourceURL, full.sourceMapURL, full.cachedDataProduced, Buffer.isBuffer(full.cachedData), full[privateSymbols.host_defined_option_symbol] === id); shape(full);
  for (const produceCachedData of [undefined, false, true]) for (const importModuleDynamically of [undefined, vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER]) line(Reflect.ownKeys(new vm.Script('1', { produceCachedData, importModuleDynamically })));
  const code = 'function big() { return 42 } big()'; const cache = new vm.Script(code).createCachedData();
  line(Buffer.isBuffer(cache), cache.length > 50, cache.buffer.byteLength === cache.length);
  for (const [name, cachedData] of Object.entries({ good: cache, view: new DataView(cache.buffer, cache.byteOffset, cache.length), words: new Uint8Array(cache), bad: Buffer.from('nonsense'), empty: Buffer.alloc(0), cut: cache.subarray(0, cache.length - 8), other: new vm.Script('3').createCachedData() })) {
    const got = new vm.Script(code, { cachedData }); line(name, got.cachedDataRejected, got.runInThisContext(), Reflect.ownKeys(got));
  }
  const both = new vm.Script(code, { cachedData: cache, produceCachedData: true }); line(both.cachedDataRejected, both.cachedDataProduced, both.cachedData?.length > 50, Reflect.ownKeys(both));
  const run = new vm.Script('counter = (typeof counter === "undefined" ? 0 : counter) + 1'); const c = vm.createContext({}); run.runInContext(c); run.runInContext(c); line(c, run.runInNewContext({ counter: 5 }), run.runInThisContext(), delete globalThis.counter);
  line(attempt(() => ContextifyScript.prototype.runInContext.call({}, null, -1, true, false, false)), attempt(() => ContextifyScript.prototype.createCachedData.call({})), attempt(() => new vm.Script('1').runInContext(null, -1, true, false, false)));
  class Sub extends vm.Script { constructor(c) { super(c); this.mine = 1; } } line(new Sub('6').runInThisContext(), new Sub('6') instanceof ContextifyScript, Object.keys(new Sub('6')));
  line(attempt(() => structuredClone(new vm.Script('1'))));
}

// Errors: where they are from, and what is put before their stacks.
{
  const cases = {
    syntax: 'let 1', syntaxLater: '\n\n  foo bar', token: '}', throwError: '\nthrow new Error("boom")', throwObject: 'throw { plain: 1 }', throwString: '\n throw "text"', throwNull: 'throw null', throwNested: 'function deep() { throw new RangeError("deep") }\ndeep()', reference: '  missing()', type: 'null.x',
    emoji: '"\u{1F600}"; nope', tabs: '\t\tnope', long: `${'x;'.repeat(3)}${'/*' + 'c'.repeat(200) + '*/'} nope`, frozen: 'throw Object.freeze(new Error("frozen"))', noStack: 'const e = new Error("n"); delete e.stack; e.stack = undefined; throw e', numberStack: 'const e = new Error("n"); e.stack = 5; throw e', sourceUrl: 'throw new Error("u")\n//# sourceURL=other.js', evalThrow: 'eval("throw new Error(\\"in eval\\")")', marker: 'throw new Error("m") // node-do-not-add-exception-line',
  };
  const x = 'var x; '; void x;
  for (const [name, code] of Object.entries(cases)) for (const displayErrors of [true, false]) for (const [lineOffset, columnOffset] of [[0, 0], [10, 3]]) for (const how of ['this', 'new', 'function']) {
    let e = 'none';
    try {
      if (how === 'function') vm.compileFunction(code, [], { filename: 'case.js', lineOffset, columnOffset })();
      else { const s = new vm.Script(code.replace(/\bx;/g, 'typeof x;').replace('const e', 'var e = 0; const q'), { filename: 'case.js', lineOffset, columnOffset }); how === 'this' ? s.runInThisContext({ displayErrors }) : s.runInNewContext({ e: 0 }, { displayErrors }); }
    } catch (err) { e = err; }
    line(name, displayErrors, lineOffset, how, e !== null && typeof e === 'object' ? [e.name, e.message, typeof e.stack, Object.getOwnPropertyDescriptor(e, 'stack') && Reflect.ownKeys(e).join(), e[privateSymbols.arrow_message_private_symbol], e[privateSymbols.decorated_private_symbol], frames(e)] : String(e));
  }
  let again; try { vm.runInThisContext('throw new Error("once")', 'a.js'); } catch (e) { again = e; }
  globalThis.again = again; const first = again.stack; try { vm.runInThisContext('\n\nthrow again', 'b.js'); } catch (e) { line(e === again, e.stack === first, frames(e)); } delete globalThis.again;
}

// compileFunction.
{
  const id = Symbol('fn');
  const r = contextify.compileFunction('return a + b;\n//# sourceMappingURL=q.map', 'c.js', 0, 0, undefined, false, undefined, undefined, ['a', 'b'], id);
  line(r, Reflect.ownKeys(r), Object.getPrototypeOf(r), r.function(1, 2), r.function[privateSymbols.host_defined_option_symbol] === id); shape(r);
  const p = contextify.compileFunction('return 1', 'c.js', 0, 0, undefined, true, undefined, undefined, undefined, id); line(p.cachedDataProduced, Buffer.isBuffer(p.cachedData), p.sourceURL, p.sourceMapURL);
  for (const cachedData of [p.cachedData, Buffer.from('bad'), Buffer.alloc(0)]) line(contextify.compileFunction('return 1', 'c.js', 0, 0, cachedData, false, undefined, undefined, undefined, id).cachedDataRejected);
  const c = vm.createContext({ inside: 'in' });
  line(vm.compileFunction('return typeof inside + typeof process', [], { parsingContext: c })(), vm.compileFunction('return [e1, e2, typeof inside].join()', [], { contextExtensions: [{ e1: 1 }, { e2: 2, inside: 0 }] })(), vm.compileFunction('return this', [], { parsingContext: c })() === vm.runInContext('globalThis', c));
  line(vm.compileFunction('e1 = 5; return e1', [], { contextExtensions: [{ e1: 1 }] })(), vm.compileFunction('', ['a', 'b']).toString.call(vm.compileFunction('return 1', ['a'])), vm.compileFunction('', ['a', 'b']).length, vm.compileFunction('').name);
  for (const bad of [['}{', []], ['let a', ['a']], ['', ['a', 'a']], ['"use strict"', ['a', 'a']], ['await 1', []], ['import("x")', []]]) line(bad, attempt(() => typeof vm.compileFunction(...bad)));
  line(attempt(() => Object.keys(vm.compileFunction('return 1', [], { produceCachedData: true }))), attempt(() => Object.keys(vm.compileFunction('return 1', [], { cachedData: Buffer.from('x') }))));
  line(vm.compileFunction('return new Error("at").stack', [], { filename: 'at.js', lineOffset: 5, columnOffset: 7 })().split('\n')[1]);
}

// The CommonJS loader's.
{
  const texts = { plain: 'exports.a = 1', import: 'import fs from "fs"', export: 'export const a = 1', meta: 'import.meta.url', redeclares: 'const module = 1', redeclaresRequire: 'const require = 1; export {}', filename: 'let __filename = 2', awaits: 'await 1', awaitsCall: 'f(await 1)', awaitsIf: 'if (await 1) {}', broken: 'foo bar', brokenEsm: 'const module = 1; foo bar', dynamic: 'import("fs")', sourceMap: 'exports.a = 1\n//# sourceMappingURL=x.map\n//# sourceURL=y.js', returns: 'return 1', hashbang: '#!/usr/bin/env node\n1', strictOnly: 'with ({}) {}', both: 'const module = 1; with ({}) {}' };
  for (const [name, code] of Object.entries(texts)) {
    line(name, attempt(() => contextify.containsModuleSyntax(code, '/a/b.js')), attempt(() => contextify.containsModuleSyntax(code, '/a/b.js', 'file:///a/b.js')), attempt(() => contextify.containsModuleSyntax(code, '[eval]', undefined, 'no CJS variables')));
    const r = attempt(() => contextify.compileFunctionForCJSLoader(code, '/a/b.js', false, true)); line(r, typeof r === 'object' ? [Reflect.ownKeys(r), Object.getPrototypeOf(r), r.function?.length] : '');
    try { contextify.compileFunctionForCJSLoader(code, '/a/b.js', false, false); } catch (e) { line(e.name, e.message, frames(e), e[privateSymbols.arrow_message_private_symbol]); }
  }
}

// Limits, own microtask queues, and signals.
(async () => {
  for (const [name, code] of Object.entries({ loop: 'for (;;);', done: '5', throws: 'throw new Error("t")', caught: 'try { for (;;); } catch { "caught" } finally { 1 }', recursion: 'function r() { r() } r()' })) for (const timeout of [undefined, 50, 5000]) if (name !== 'loop' && name !== 'caught' || timeout === 50) line(name, timeout, attempt(() => vm.runInNewContext(code, {}, { timeout })));
  const nested = vm.createContext({ vm, attempt }); line(attempt(() => vm.runInContext('attempt(() => vm.runInNewContext("for (;;);", {}, { timeout: 40 }))', nested, { timeout: 4000 })), attempt(() => vm.runInContext('attempt(() => vm.runInNewContext("for (;;);", {}, { timeout: 4000 }))', nested, { timeout: 40 })));
  const order = []; globalThis.order = order;
  const queued = vm.createContext({ order, Promise: undefined }, { microtaskMode: 'afterEvaluate' }); vm.runInContext('(async () => { order.push("a1"); await null; order.push("a2") })(); order.push("a3")', queued); order.push('out');
  const plain = vm.createContext({ order }); vm.runInContext('(async () => { order.push("b1"); await null; order.push("b2") })(); order.push("b3")', plain); order.push('out');
  await null; await null; line(order);
  line(attempt(() => vm.runInNewContext('(async () => { await null; for (;;); })(); 1', {}, { timeout: 40, microtaskMode: 'afterEvaluate' })));
  line(attempt(() => vm.runInThisContext('process.kill(process.pid, "SIGINT"); for (;;);', { breakOnSigint: true })), attempt(() => vm.runInThisContext('7', { breakOnSigint: true })), attempt(() => vm.runInThisContext('process.kill(process.pid, "SIGINT"); for (;;);', { breakOnSigint: true, timeout: 5000 })), attempt(() => vm.runInThisContext('for (;;);', { breakOnSigint: true, timeout: 40 })));
  line(contextify.startSigintWatchdog(), contextify.watchdogHasPendingSigint(), contextify.stopSigintWatchdog()); contextify.startSigintWatchdog(); process.kill(process.pid, 'SIGINT'); const until = Date.now() + 5000; while (!contextify.watchdogHasPendingSigint() && Date.now() < until); line(contextify.watchdogHasPendingSigint(), contextify.stopSigintWatchdog(), contextify.watchdogHasPendingSigint());
  process.once('SIGINT', (s) => line('handler', s)); line(attempt(() => vm.runInThisContext('process.kill(process.pid, "SIGINT"); for (;;);', { breakOnSigint: true })), process.listenerCount('SIGINT')); process.kill(process.pid, 'SIGINT'); await new Promise((r) => setTimeout(r, 50));
  for (const mode of ['summary', 'detailed']) { const m = await vm.measureMemory({ mode, execution: 'eager' }); line(mode, Object.keys(m), Object.keys(m.total), typeof m.total.jsMemoryEstimate, m.total.jsMemoryRange.length); }
  // Rejections and errors out of a context have its realm's types.
  line(await vm.runInNewContext('Promise.reject(new TypeError("r"))').catch((e) => [e instanceof TypeError, e.name, Object.prototype.toString.call(e)]));
})();
