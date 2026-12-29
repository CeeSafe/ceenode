#!/usr/bin/env python3
# Writes src/worker_options_table.cee, the options a worker's execArgv and NODE_OPTIONS are checked against, from Node's
# own: python3 gen-worker-options.py NODE src/worker_options_table.cee, with NODE a Node 24 for Linux. The options
# binding gives the names, the kinds, the aliases and what NODE_OPTIONS may have; which options are the process's own,
# that a worker cannot have, Node says as it makes a worker with each.
import json, subprocess, sys
node, out = sys.argv[1], sys.argv[2]
ASK = """
const { internalBinding } = require('internal/test/binding');
const { options, aliases } = internalBinding('options').getCLIOptionsInfo();
const { Worker } = internalBinding('worker');
const limits = new Float64Array([-1, -1, -1, -1]);
const refused = (args, env) => { const w = new Worker(null, env, args, limits, true, false, ''); return w.invalidExecArgv ?? w.invalidNodeOptions; };
const rows = [...options].map(([name, { type, envVarSettings }]) => {
  const given = type > 2 ? `${name}=1` : name;
  const allowed = envVarSettings === 0;
  const ofProcess = type !== 1 && (allowed ? refused(undefined, { NODE_OPTIONS: given })?.[0].endsWith('is not allowed in NODE_OPTIONS')
    : refused([given], undefined)?.[0] === given);
  return [name, type, allowed, !!ofProcess];
});
console.log(JSON.stringify([rows, [...aliases]]));
process.exit(0);
"""
rows, aliases = json.loads(subprocess.run([node, "--no-warnings", "--expose-internals", "-e", ASK],
                                          check=True, capture_output=True, text=True).stdout)
KINDS = ["NOTHING", "ENGINE", "FLAG", "INTEGER", "INTEGER", "TEXT", "PORT", "LIST"]
NUMBER = {k: i for i, k in enumerate(dict.fromkeys(KINDS))}
rows.sort()
aliases.sort()
assert not any("\t" in part for name, parts in aliases for part in [name, *parts])
def lines(items):
    line = "   "
    for item in items:
        if len(line) + len(item) > 118:
            yield line
            line = "   "
        line += f" {item},"
    yield line
o = ["// The options of Node 24's command line that a worker's are checked against (worker_options.cee), as node_options.cc has",
     "// them on Linux. Written by gen-worker-options.py from Node itself.", "",
     "/// What an option takes: nothing that counts any more, what the engine makes of it, a flag, or a value of a kind.",
     *[f"const OPTION_{k}: u8 = {i};" for k, i in NUMBER.items()],
     "/// Added to that: NODE_OPTIONS may have it; it is the process's own, which a worker cannot have.",
     "const OPTION_ALLOWED: u8 = 8;", "const OPTION_OF_PROCESS: u8 = 16;", "",
     f"const WORKER_OPTIONS: [StringView<static>; {len(rows)}] = [", *lines(f'"{n}"' for n, *_ in rows), "];", "",
     "/// Of each option, those numbers.",
     f"const WORKER_OPTION_KINDS: [u8; {len(rows)}] = [",
     *lines(str(NUMBER[KINDS[t]] + 8 * a + 16 * p) for _, t, a, p in rows), "];", "",
     "/// Another name for an option, and after it what stands for it: arguments, with a tab between them.",
     f"const WORKER_ALIASES: [StringView<static>; {2 * len(aliases)}] = [",
     *['    "%s", "%s",' % (n, "\\t".join(p)) for n, p in aliases], "];", ""]
open(out, "w", encoding="utf8", newline="\n").write("\n".join(o))
