#!/usr/bin/env python3
# Writes src/http2_constants.cee from Node's own internalBinding('http2').constants: python3 gen-http2.py NODE
# src/nghttp2.cee src/http2_constants.cee, with NODE a Node 24. Node gives the names, their order and their values; those
# that nghttp2.cee declares come from there, where the C compiler checks them.
import json, re, subprocess, sys
node, declared, out = sys.argv[1:4]
WALK = """
const b = require('internal/test/binding').internalBinding('http2');
const rows = [];
for (const k of Reflect.ownKeys(b.constants)) {
  const d = Object.getOwnPropertyDescriptor(b.constants, k);
  if (d.writable || d.configurable) throw new Error(k + ' is not a constant');
  rows.push([k, d.value, d.enumerable]);
}
console.log(JSON.stringify([rows, b.nameForErrorCode]));
"""
rows, codes = json.loads(subprocess.run([node, "--no-warnings", "--expose-internals", "-e", WALK],
                                        check=True, capture_output=True, text=True).stdout)
names = dict(re.findall(r"^    const (\w+): \w+ = (-?\d+);", open(declared, encoding="utf8").read(), re.M))
o = []
w = o.append
w("import napi;")
w("")
w("// The constants of internalBinding('http2'), as Node 24's node_http2.cc and node_http_common.h define them, in their order.")
w("// Written by gen-http2.py from Node's own binding: do not edit, regenerate it. nghttp2's come from nghttp2.cee.")
w("")
w("/// A constant that is a string.")
w("struct ConstantText<region n> { name: CStr<n>; value: StringView<n>; }")
w("")
w("fn defineTexts(object: Value, constants: Slice<ConstantText>) -> Result<void, Failure> {")
w("    for (constant in constants) { object.define(constant.name, object.env().string(constant.value)?, false, true, false)?; }")
w("    return Ok();")
w("}")
w("")

def value(k, v):
    if k in names:
        if int(names[k]) != v: raise SystemExit(f"{k} is {v} to Node and {names[k]} to nghttp2")
        return k + " as i64"
    return str(v)

w("/// constants: read-only, and the first of them, which are for lib/ alone, not enumerable.")
w("fn h2Constants<region s>(env: Env<s>) -> Result<Value<s>, Failure> {")
w("    let constants = env.object()?;")
runs = []
for k, v, enumerable in rows:
    if not enumerable:
        if runs: raise SystemExit(k + " is hidden, after others")
        w(f'    constants.define(c"{k}", env.int64({value(k, v)})?, false, false, false)?;')
        continue
    text = isinstance(v, str)
    if not runs or runs[-1][0] != text: runs.append((text, []))
    runs[-1][1].append((k, v))
for text, entries in runs:
    w(f"    {'defineTexts' if text else 'defineAll'}(constants, [")
    for k, v in entries:
        w(f'        ConstantText {{ name: c"{k}", value: {json.dumps(v)} }},' if text else f'        Constant {{ name: c"{k}", value: {value(k, v)} }},')
    w("    ][..])?;")
w("    return Ok(constants);")
w("}")
w("")
w("/// nameForErrorCode: the names of the protocol's error codes, by their numbers.")
w("fn h2CodeNames<region s>(env: Env<s>) -> Result<Value<s>, Failure> {")
w("    let list = env.array(0)?;")
for i, k in enumerate(codes): w(f'    list.setAt({i}, env.string("{k}")?)?;')
w("    return Ok(list);")
w("}")
open(out, "w", encoding="utf8", newline="\n").write("\n".join(o) + "\n")
