#!/usr/bin/env bash
# Node's whole test suite against the build with CeeSafe's bindings, to compare with baseline/results/edge.
# Tests that differ from the C++ build's result are run again on both, one at a time.
set -uo pipefail
S=/work/node-src-24.13.1; run=/ceenode/baseline/run-suite.sh
bash $run edge-ceesafe /work/edgejs/build-cee/edge $S
list() { sed -nE 's/^(ok|not ok) [0-9]+ (\S+)(.*)$/\2 \1\3/p' "$1" | sed -E 's/ # skip.*/ skip/I; s/ # .*//' | sort; }
mapfile -t differ < <(diff <(list /results/edge/results.tap) <(list /results/edge-ceesafe/results.tap) | sed -nE 's/^[<>] (\S+).*/\1/p' | sort -u)
echo "differ from the C++ build: ${#differ[@]}"; printf '  %s\n' "${differ[@]}"
[ ${#differ[@]} -eq 0 ] && exit
for i in 1 2 3; do
  TEST_JOBS=1 bash $run edge-ceesafe-again-$i /work/edgejs/build-cee/edge $S "${differ[@]}" > /dev/null
  TEST_JOBS=1 bash $run edge-again-$i /work/edgejs/build-edge/edge $S "${differ[@]}" > /dev/null
done
for t in "${differ[@]}"; do
  echo "$t"; for l in edge-again edge-ceesafe-again; do
    echo "  $l: $(grep -hE "^(not )?ok [0-9]+ $t( |$)" /results/$l-[123]/results.tap | sed -E 's/ [0-9]+ .*//' | tr '\n' ',')"; done
done
