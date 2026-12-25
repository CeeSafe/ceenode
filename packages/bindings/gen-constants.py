#!/usr/bin/env python3
# Writes src/constants.cee from Node's own internalBinding('constants'): python3 gen-constants.py NODE src/constants.cee,
# with NODE a Node 24 for Linux. Node gives the names, their order and their values; this file says where each comes
# from (a header, which the C compiler then checks, libuv's declarations in uv.cee, or Node itself).
import json, subprocess, sys
node, out = sys.argv[1], sys.argv[2]
WALK = """
const c = require('internal/test/binding').internalBinding('constants');
const rows = [];
const walk = (o, path) => {
  for (const k of Reflect.ownKeys(o)) {
    const d = Object.getOwnPropertyDescriptor(o, k);
    if (d.value !== null && typeof d.value === 'object') { walk(d.value, path + k + '.'); continue; }
    if (d.writable || !d.enumerable || d.configurable) throw new Error(path + k + ' is not a constant');
    rows.push([path.slice(0, -1), k, typeof d.value, d.value === Infinity ? 'Infinity' : String(d.value)]);
  }
};
walk(c, '');
console.log(JSON.stringify(rows));
"""
rows = [tuple(r) for r in json.loads(subprocess.run([node, "--no-warnings", "--expose-internals", "-e", WALK],
                                                   check=True, capture_output=True, text=True).stdout)]

NODE_ZLIB = {"Z_MIN_CHUNK", "Z_MAX_CHUNK", "Z_DEFAULT_CHUNK", "Z_MIN_MEMLEVEL", "Z_MAX_MEMLEVEL", "Z_DEFAULT_MEMLEVEL",
             "Z_MIN_LEVEL", "Z_MAX_LEVEL", "Z_DEFAULT_LEVEL", "Z_MIN_WINDOWBITS", "Z_MAX_WINDOWBITS",
             "Z_DEFAULT_WINDOWBITS", "DEFLATE", "INFLATE", "GZIP", "GUNZIP", "DEFLATERAW", "INFLATERAW", "UNZIP",
             "BROTLI_DECODE", "BROTLI_ENCODE", "ZSTD_COMPRESS", "ZSTD_DECOMPRESS"}
UV_CEE = {"UV_UDP_REUSEADDR", "UV_DIRENT_UNKNOWN", "UV_DIRENT_FILE", "UV_DIRENT_DIR", "UV_DIRENT_LINK", "UV_DIRENT_FIFO",
          "UV_DIRENT_SOCKET", "UV_DIRENT_CHAR", "UV_DIRENT_BLOCK", "UV_FS_COPYFILE_EXCL", "UV_FS_COPYFILE_FICLONE",
          "UV_FS_COPYFILE_FICLONE_FORCE", "UV_FS_SYMLINK_DIR", "UV_FS_SYMLINK_JUNCTION"}
I32 = {"os.errno", "os.signals"}   # other files of the package use these as i32

def source(group, name):
    if group in ("trace", "internal") or (group == "zlib" and name in NODE_ZLIB): return "node"
    if group == "os.priority": return "uv:UV_" + name
    if name in UV_CEE: return "uv:" + name
    if name.startswith("COPYFILE_"): return "uv:UV_FS_" + name   # Node's own names for libuv's
    return "header"

HEADERS = {
    "os.errno": ["errno.h"],
    "os.signals": ["signal.h"],
    "os.dlopen": ["dlfcn.h"],
    "fs": ["fcntl.h", "sys/stat.h", "unistd.h", "uv.h"],
    "crypto": ["openssl/opensslv.h", "openssl/ssl.h", "openssl/engine.h", "openssl/ec.h", "openssl/rsa.h", "openssl/dh.h"],
    "zlib": ["zlib.h", "brotli/decode.h", "brotli/encode.h", "zstd.h", "zstd_errors.h"],
}
WHAT = {
    "os.errno": "errno.h's", "os.signals": "signal.h's", "os.dlopen": "dlfcn.h's",
    "fs": "fcntl.h's, sys/stat.h's and unistd.h's, and libuv's", "crypto": "OpenSSL's",
    "zlib": "zlib's, Brotli's and Zstandard's",
}
o = []
w = o.append
w("import napi;")
w("")
w("// internalBinding('constants'): the tables behind os.constants, fs.constants, crypto.constants and zlib.constants, as")
w("// Node 24's node_constants.cc and node_zlib.cc define them on Linux, in their order. Written by gen-constants.py from")
w("// Node's own binding; each value is Node's, and the C compiler checks it against the header that defines it. The")
w("// values Node defines itself (zlib's limits and modes, trace event phases, the module formats) are written here.")
groups = []
for g, n, k, v in rows:
    if g not in groups: groups.append(g)
for g in groups:
    names = [(n, v) for (gg, n, k, v) in rows if gg == g and k == "number" and source(g, n) == "header"]
    if not names: continue
    w("")
    w("@header(" + ", ".join('"%s"' % h for h in HEADERS[g]) + ")")
    w("extern \"C\" {")
    t = "i32" if g in I32 else "i64"
    for n, v in names:
        w("    const %s: %s = %s;" % (n, t, v))
    w("}")
w("""
/// A constant: its name and value.
struct Constant<region n> {
    name: CStr<n>;
    value: i64;
}

/// Defines each constant on `object` as Node's NODE_DEFINE_CONSTANT does: read-only, enumerable, not configurable.
fn defineAll(object: Value, constants: Slice<Constant>) -> Result<void, Failure> {
    for (constant in constants) { object.define(constant.name, object.env().int64(constant.value)?, false, true, false)?; }
    return Ok();
}
""".rstrip("\n"))
FN = {"os": "os", "os.dlopen": "dlopen", "os.errno": "errors", "os.signals": "signals", "os.priority": "priority",
      "fs": "fs", "crypto": "crypto", "zlib": "zlib", "trace": "trace", "internal": "internal"}
def entry(g, n, v):
    s = source(g, n)
    if s == "node": val = v
    elif s.startswith("uv:"): val = s[3:] + " as i64"
    elif g in I32: val = n + " as i64"
    else: val = n
    return "        Constant { name: c\"%s\", value: %s }," % (n, val)
def table(g, var):
    lines, chunk = [], []
    def flush():
        if chunk:
            lines.append("    defineAll(%s, [" % var); lines.extend(chunk); lines.append("    ][..])?;"); chunk.clear()
    for gg, n, k, v in rows:
        if gg != g: continue
        if k == "string":
            flush()
            assert "\\" not in v and '"' not in v and "{" not in v, n
            lines.append("    %s.define(c\"%s\", env.string(\"%s\")?, false, true, false)?;" % (var, n, v))
        elif v == "Infinity":
            flush()
            lines.append("    %s.define(c\"%s\", env.number(1.0 / 0.0)?, false, true, false)?;" % (var, n))
        else:
            chunk.append(entry(g, n, v))
    flush()
    return lines
w("")
w("/// `internalBinding('constants')`, made as Node's CreatePerContextProperties makes it.")
w("fn constants(env: Env) -> Result<Value, Failure> {")
w("    let all = env.nullObject()?;")
w("")
w("    let os = env.nullObject()?;")
o.extend(table("os", "os"))
for sub, key in (("os.dlopen", "dlopen"), ("os.errno", "errno"), ("os.signals", "signals"), ("os.priority", "priority")):
    v = FN[sub]
    w("    let %s = env.nullObject()?;" % v)
    o.extend(table(sub, v))
    w("    os.set(c\"%s\", %s)?;" % (key, v))
w("    all.set(c\"os\", os)?;")
for g in ("fs", "crypto", "zlib", "trace", "internal"):
    w("")
    w("    let %s = env.nullObject()?;" % FN[g])
    o.extend(table(g, FN[g]))
    w("    all.set(c\"%s\", %s)?;" % (g, FN[g]))
w("    return Ok(all);")
w("}")
w("""
/// Safety: `enter`'s; the host's binding registry calls this with its env.
@export("InitConstants")
unsafe fn installConstants(env: *mut napi_env__) -> *mut napi_value__ =>
    enter(env as *mut void, constants) as *mut napi_value__;""")
open(out, "w", encoding="utf8", newline="\n").write("\n".join(o) + "\n")
