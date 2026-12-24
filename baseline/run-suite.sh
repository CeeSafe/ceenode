#!/usr/bin/env bash
# Run Node's unmodified test suite against one binary, with no skip list.
# usage: run-suite.sh <label> <binary> <node-src dir> [test.py args / selectors]
set -uo pipefail
label=$1; bin=$2; src=$3; shift 3
suites=("$@")
if [ ${#suites[@]} -eq 0 ]; then
  # Left out: suites that need compiled addons or embedders, the public internet,
  # or that are not behaviour tests. The same set is used for every binary.
  suites=(abort async-hooks client-proxy es-module known_issues message module-hooks
          parallel pseudo-tty report sea sequential sqlite system-ca test-runner)
  have=(); for s in "${suites[@]}"; do [ -f "$src/test/$s/testcfg.py" ] && have+=("$s"); done
  suites=("${have[@]}")
fi
ulimit -c 0
export EDGE_BYTECODE_CACHE=0
unset FORCE_COLOR NO_COLOR
cd "$src"
mkdir -p "/results/$label"
echo "binary: $bin  suites: ${suites[*]}" | tee "/results/$label/info.txt"
start=$SECONDS
python3 tools/test.py --shell "$bin" -p tap --logfile "/results/$label/results.tap" \
  --timeout "${TIMEOUT:-60}" -j "${TEST_JOBS:-8}" "${suites[@]}" > "/results/$label/console.log" 2>&1
echo "exit $? after $((SECONDS-start))s" | tee -a "/results/$label/info.txt"
grep -cE '^ok ' "/results/$label/results.tap"; grep -cE '^not ok ' "/results/$label/results.tap"
