#!/usr/bin/env python3
# Writes src/options_table.cee, Node's command line, from Node's own: python3 gen-options.py NODE src/options_table.cee,
# with NODE a Node 24 for Linux. The options binding gives the names, the kinds, the texts, the values that options have
# when none is given, the aliases, and what NODE_OPTIONS and a config file may have, all in the order that it has them in;
# which options are the process's own, that a worker cannot have, Node says as it makes a worker with each.
import json, os, subprocess, sys, tempfile
node, out = sys.argv[1], sys.argv[2]
ASK = """
const { internalBinding } = require('internal/test/binding');
const binding = internalBinding('options');
const { options, aliases } = binding.getCLIOptionsInfo();
const values = binding.getCLIOptionsValues();
const { Worker } = internalBinding('worker');
const limits = new Float64Array([-1, -1, -1, -1]);
const refused = (args, env) => { const w = new Worker(null, env, args, limits, true, false, ''); return w.invalidExecArgv ?? w.invalidNodeOptions; };
const rows = [...options].map(([name, { type, envVarSettings, defaultIsTrue, helpText }]) => {
  const given = type > 2 ? `${name}=1` : name;
  const allowed = envVarSettings === 0;
  const ofProcess = type !== 1 && (allowed ? refused(undefined, { NODE_OPTIONS: given })?.[0].endsWith('is not allowed in NODE_OPTIONS')
    : refused([given], undefined)?.[0] === given);
  return { name, type, allowed, ofProcess: !!ofProcess, defaultIsTrue, helpText, value: values[name] };
});
const order = Object.keys(values).filter((name) => options.has(name));
const spaces = [...binding.getNamespaceOptionsInputType()].map(([name, of]) => [name, [...of.keys()]]);
console.log(JSON.stringify({ rows, order, aliases: [...aliases], spaces }));
process.exit(0);
"""
with tempfile.TemporaryDirectory() as folder:
    path = os.path.join(folder, "ask.js")
    open(path, "w").write(ASK)
    said = json.loads(subprocess.run([node, "--expose-internals", path], check=True, capture_output=True, text=True,
                                     env={"NODE_NO_WARNINGS": "1"}).stdout)
rows, aliases, spaces = said["rows"], said["aliases"], said["spaces"]
assert said["order"] == [r["name"] for r in rows]
assert not any("\t" in part for name, parts in aliases for part in [name, *parts])
# This is off in a Node that is built without what strips the types, as Edge.js is.
for r in rows:
    if r["name"] == "--strip-types": r["value"] = r["defaultIsTrue"] = False
KINDS = ["NOTHING", "ENGINE", "FLAG", "INTEGER", "UNSIGNED", "TEXT", "PORT", "LIST"]

def text(s):
    return '"%s"' % s.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n")

def default(r):
    """The value as text: a flag's is in its kind, and one that is not there is empty."""
    value, kind = r.get("value"), KINDS[r["type"]]
    if kind in ("INTEGER", "UNSIGNED"): return str(value)
    if kind == "PORT": return f"{value['host']}:{value['port']}"
    if kind == "LIST": assert value == []
    return value if kind == "TEXT" else ""

def number(r):
    # --expose-internals is on in the Node that is asked.
    on = r.get("value") is True and r["name"] != "--expose-internals"
    return r["type"] + 8 * r["allowed"] + 16 * r["ofProcess"] + 32 * on + 64 * r["defaultIsTrue"]

def lines(items):
    line = "   "
    for item in items:
        if len(line) + len(item) > 118 and line.strip():
            yield line
            line = "   "
        line += f" {item},"
    yield line

n = len(rows)
o = ["// The options of Node 24's command line, as node_options.cc has them on Linux, in the order that its options binding",
     "// lists them in. Written by gen-options.py from Node itself.", "",
     "/// What an option takes, which are Node's numbers for it: nothing that counts any more, what the engine makes of it, a",
     "/// flag, or a value of a kind.",
     *[f"const OPTION_{k}: u8 = {i};" for i, k in enumerate(KINDS)],
     "/// Added to that: NODE_OPTIONS may have it; it is the process's own, which a worker cannot have; the flag is on when it",
     "/// is not given; and Node says of it that it is on by default.",
     "const OPTION_ALLOWED: u8 = 8;", "const OPTION_OF_PROCESS: u8 = 16;", "const OPTION_IS_ON: u8 = 32;", "const OPTION_BY_DEFAULT: u8 = 64;", "",
     f"const OPTIONS: [StringView<static>; {n}] = [", *lines(text(r["name"]) for r in rows), "];", "",
     "/// Of each option, those numbers.",
     f"const OPTION_KINDS: [u8; {n}] = [", *lines(str(number(r)) for r in rows), "];", "",
     "/// Of each option, its number, its text or its host:port when it is not given.",
     f"const OPTION_DEFAULTS: [StringView<static>; {n}] = [", *lines(text(default(r)) for r in rows), "];", "",
     "/// Of each option, what --help says.",
     f"const OPTION_HELP: [StringView<static>; {n}] = [", *[f"    {text(r['helpText'])}," for r in rows], "];", "",
     "/// Another name for an option, and after it what stands for it: arguments, with a tab between them.",
     f"const OPTION_ALIASES: [StringView<static>; {2 * len(aliases)}] = [",
     *["    %s, %s," % (text(a), text("\t".join(p)).replace("\t", "\\t")) for a, p in aliases], "];", "",
     "/// The parts that a config file has beside nodeOptions, and after each its options, with a tab between them.",
     f"const OPTION_SPACES: [StringView<static>; {2 * len(spaces)}] = [",
     *["    %s,\n    %s," % (text(s), text("\t".join(p)).replace("\t", "\\t")) for s, p in spaces], "];", ""]
open(out, "w", encoding="utf8", newline="\n").write("\n".join(o))
