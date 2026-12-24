#!/usr/bin/env bash
# Full baseline: official Node (control), then Edge.js, then Edge.js's own target.
set -uo pipefail
S=/work/node-src-24.13.1
NODE=/work/node-v24.13.1-linux-x64/bin/node
EDGE=/work/edgejs/build-edge/edge
here=/ceenode/baseline
# Edge.js ships openssl-cli beside its binary and tests look for it there.
[ -e "$(dirname $NODE)/openssl-cli" ] || cp /work/edgejs/build-edge/openssl-cli "$(dirname $NODE)/"
for pair in "node $NODE" "edge $EDGE"; do
  set -- $pair
  bash $here/run-suite.sh "$1" "$2" "$S"
  # Second try, one at a time: what passes here was flaky, not missing.
  mapfile -t failed < <(sed -nE 's/^not ok [0-9]+ (\S+).*/\1/p' "/results/$1/results.tap")
  [ ${#failed[@]} -gt 0 ] && TEST_JOBS=1 TIMEOUT=30 bash $here/run-suite.sh "$1-retry" "$2" "$S" "${failed[@]}"
done
cd /work/edgejs && mkdir -p /results/edge-own-target
make -o build-edge/edge test-only TEST_JOBS=8 > /results/edge-own-target/console.log 2>&1
echo "exit $?" > /results/edge-own-target/info.txt
