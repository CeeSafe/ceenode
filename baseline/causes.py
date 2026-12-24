#!/usr/bin/env python3
"""Group failures in a results.tap by their first telling line. usage: causes.py <results.tap>"""
import collections, re, sys
text = open(sys.argv[1], encoding="utf8", errors="replace").read()
groups = collections.defaultdict(list)
TELL = re.compile(r"(Error|Mismatched|bad option|Fatal|not (a function|supported|defined|implemented)|No such|timeout)")
for block in re.split(r"(?m)^(?=(?:not )?ok \d+ )", text):
    m = re.match(r"not ok \d+ (\S+)", block)
    if not m:
        continue
    code = re.search(r"exitcode: (\S+)", block)
    lines = [l.strip() for l in block.split("stack: |-")[-1].splitlines() if l.strip() and l.strip() != "..."]
    key = next((l for l in lines if TELL.search(l)), lines[0] if lines else "(no output)")
    key = re.sub(r"'[^']*/[^']*'", "'PATH'", key)
    key = re.sub(r"\d{3,}", "N", key)[:140]
    groups[(code[1] if code else "timeout?", key)].append(m[1])
for (code, key), names in sorted(groups.items(), key=lambda kv: -len(kv[1])):
    print(len(names), f"[{code}]", key, "|", " ".join(names[:4]))
