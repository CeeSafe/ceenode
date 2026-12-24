#!/usr/bin/env bash
# Build the test addon and run test.js with each runtime given; SAN=1 adds AddressSanitizer and UBSan.
set -euo pipefail
export NAPI_INCLUDE=/work/edgejs/napi/include NODE_API_INCLUDE=/work/edgejs/include
T=$(mktemp -d); cp -r /ceenode/packages "$T/"; cd "$T/packages/napi-test"; mkdir -p out
flags=(-O2 -g1 -fPIC); link=(); preload=
if [ "${SAN:-}" = 1 ]; then
  flags+=(-fsanitize=address,undefined -fno-sanitize-recover=undefined)
  link=(-fsanitize=address,undefined -shared-libasan)
  preload=$(clang -print-file-name=libclang_rt.asan-x86_64.so)
  export LD_LIBRARY_PATH=$(dirname "$preload") ASAN_OPTIONS=detect_leaks=0   # the runtime keeps blocks at exit
fi
args=(); for f in "${flags[@]}"; do args+=(--cflag "$f"); done
ceesafec build --emit lib --cc clang "${args[@]}" -o out/libtest.a
clang -shared "${link[@]}" -o out/test.node -Wl,--whole-archive out/libtest.a -Wl,--no-whole-archive -lm -lpthread
for runtime in "$@"; do
  echo "== $runtime ${SAN:+(sanitizers)}"
  LD_PRELOAD=$preload EDGE_BYTECODE_CACHE=0 "$runtime" --expose-gc /ceenode/packages/napi-test/test.js out/test.node
done
