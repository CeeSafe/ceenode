#!/usr/bin/env bash
# Build Edge.js with CeeSafe's bindings in place of its C++ ones, into build-cee; build-edge stays the C++ build.
set -euo pipefail
E=/work/edgejs
export NAPI_INCLUDE=$E/napi/include NODE_API_INCLUDE=$E/include UV_INCLUDE=$E/deps/uv/include
cd $E
# Only what the patch changed is touched, so that make rebuilds no more than it must.
patch=/ceenode/edge/patches/0001-ceesafe-bindings.patch
# A file the patch makes is not tracked, so checking the tree out leaves it: it goes before the patch is applied again.
if ! diff -q <(git add -N $(sed -n 's#^+++ b/##p' $patch) 2>/dev/null; git diff) $patch > /dev/null; then
  git reset -q && git checkout -q -- .
  for f in $(sed -n 's#^+++ b/##p' $patch); do git cat-file -e "HEAD:$f" 2>/dev/null || rm -f -- "$f"; done
  git apply $patch
fi
rm -rf /work/packages && cp -r /ceenode/packages /work/packages
cd /work/packages/bindings && mkdir -p out
ceesafec build --emit lib --cc clang --cflag -O2 --cflag -g1 --cflag -fPIC --cflag -D_GNU_SOURCE -o out/libceesafe_bindings.a
# A new archive is not a reason to link again for make, so the old binary goes.
rm -f $E/build-cee/edge
cd $E && make build BUILD_DIR=build-cee CMAKE_BUILD_TYPE=Release JOBS="${JOBS:-8}" \
  EXTRA_CMAKE_ARGS="-DEDGE_CEESAFE_BINDINGS=/work/packages/bindings/out/libceesafe_bindings.a"
