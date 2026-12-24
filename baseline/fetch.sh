#!/usr/bin/env bash
# Fetch the pinned Edge.js, its needed submodules, and candidate Node releases.
set -euo pipefail
. /ceenode/baseline/versions.env
cd /work
if [ ! -d edgejs/.git ]; then git init -q edgejs; git -C edgejs remote add origin "$EDGE_REPO"; fi
cd edgejs
git fetch -q --depth 1 origin "$EDGE_COMMIT" && git checkout -q "$EDGE_COMMIT"
git submodule update --init --depth 1 napi test ssl-certs
cd /work
for v in 24.13.1 24.14.0; do
  [ -d "node-src-$v" ] || git clone -q --depth 1 --branch "v$v" --filter=blob:none https://github.com/nodejs/node "node-src-$v"
  f="node-v$v-linux-x64.tar.xz"
  if [ ! -d "node-v$v-linux-x64" ]; then
    curl -fsSLO "https://nodejs.org/dist/v$v/$f"
    curl -fsSL "https://nodejs.org/dist/v$v/SHASUMS256.txt" | grep " $f\$" | sha256sum -c -
    tar xJf "$f" && rm "$f"
  fi
done
for v in 24.13.1 24.14.0; do
  echo "lib vs $v:  $(diff -rq edgejs/lib node-src-$v/lib | wc -l) files differ;  test/parallel (fork) vs $v: $(diff -rq edgejs/test/parallel node-src-$v/test/parallel | wc -l)"
done
