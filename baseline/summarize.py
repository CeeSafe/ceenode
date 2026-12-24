#!/usr/bin/env python3
"""Compare the Edge.js run with the Node control run. usage: summarize.py <results> <node-test module-categories>"""
import collections, pathlib, re, sys

root, cats = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
LINE = re.compile(r"^(not ok|ok) \d+ (\S+)(.*)$")

def load(label):
    out, body, name = {}, collections.defaultdict(list), None
    path = root / label / "results.tap"
    if not path.exists():
        return out, body
    for line in path.read_text(encoding="utf8", errors="replace").splitlines():
        m = LINE.match(line)
        if m:
            name = m[2]
            out[name] = "skip" if "# skip" in m[3].lower() else ("pass" if m[1] == "ok" else "fail")
        elif name:
            body[name].append(line)
    return out, body

def merged(label):
    first, body = load(label)
    again, _ = load(label + "-retry")
    flaky = {t for t, r in again.items() if r == "pass" and first.get(t) == "fail"}
    return {t: ("pass" if t in flaky else r) for t, r in first.items()}, flaky, body

node, nflaky, _ = merged("node")
edge, eflaky, ebody = merged("edge")
def show(name, r, flaky):
    c = collections.Counter(r.values())
    print(f"{name}: {len(r)} tests, {c['pass']} pass ({len(flaky)} only on retry), {c['fail']} fail, {c['skip']} skip")
show("node 24.13.1", node, nflaky)
show("edge", edge, eflaky)

base = {t for t, r in node.items() if r == "pass"}
lost = sorted(t for t in base if edge.get(t) == "fail")
skipped = sorted(t for t in base if edge.get(t) == "skip")
missing = sorted(t for t in base if t not in edge)
good = len(base) - len(lost) - len(skipped) - len(missing)
print(f"\nOf {len(base)} tests official Node passes here: edge passes {good} ({100*good/len(base):.1f}%), "
      f"fails {len(lost)}, skips {len(skipped)}, not run {len(missing)}")

where = {}
for f in cats.glob("*.txt"):
    for t in f.read_text(encoding="utf8").split():
        where.setdefault(re.sub(r"\.(m?js|cjs|out)$", "", t), f.stem.replace("node_", "node:"))
def table(title, key, only_gaps=False):
    tot = collections.defaultdict(collections.Counter)
    for t in base:
        tot[key(t)][edge.get(t, "missing")] += 1
    print(f"\n{title}\n{'':28}{'tests':>7}{'pass':>7}{'fail':>6}{'skip':>6}{'pass %':>8}")
    for k, c in sorted(tot.items(), key=lambda kv: kv[1]["pass"] - sum(kv[1].values())):
        n = sum(c.values())
        if not only_gaps or c["pass"] < n:
            print(f"{k:28}{n:7}{c['pass']:7}{c['fail']:6}{c['skip']:6}{100*c['pass']/n:7.1f}%")

FEATURES = [  # first match on the test name wins; a rough sorting, by name only
    ("inspector / debugger", r"inspector|debugger|debug-|cpu-prof|heap-prof"),
    ("permission model", r"permission"),
    ("startup snapshot", r"snapshot-(?!.*heap)|test-snapshot|startup-snapshot"),
    ("heap snapshot / GC / v8", r"heap|gc\b|gc-|-gc|v8-|test-v8"),
    ("trace events", r"trace-event"),
    ("TypeScript stripping", r"typescript|strip-types"),
    ("SQLite / web storage", r"sqlite|webstorage"),
    ("single executable", r"^sea/|single-executable|sea-"),
    ("ShadowRealm", r"shadow-realm"),
    ("vm", r"test-vm"),
    ("async hooks / context", r"async-hooks|async-wrap|async-local|promise-hook|async-context|^async-hooks/"),
    ("module loading", r"^module-hooks/|^es-module/|module|esm|compile-cache|require"),
    ("workers", r"worker"),
    ("wasm", r"wasm|wasi"),
]
def feature(t):
    return next((n for n, r in FEATURES if re.search(r, t)), "everything else")

table("By suite", lambda t: t.split("/")[0])
table("By module (Edge.js's own category lists)", lambda t: where.get(t, "uncategorised"))
gaps = {t for t in base if edge.get(t) != "pass"}
print(f"\nGaps by feature ({len(gaps)} tests)")
c = collections.defaultdict(collections.Counter)
for t in gaps: c[feature(t)][edge.get(t, "missing")] += 1
for k, v in sorted(c.items(), key=lambda kv: -sum(kv[1].values())):
    print(f"  {k:28}{sum(v.values()):5}   fail {v['fail']}, skip {v['skip']}")
(root / "edge-gaps.txt").write_text("".join(f"{edge.get(t)}\t{feature(t)}\t{t}\n" for t in sorted(gaps)), encoding="utf8", newline="\n")
