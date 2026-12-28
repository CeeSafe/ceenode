#!/usr/bin/env bash
# Build Edge.js with CeeSafe's bindings in place of its C++ ones, into build-cee; build-edge stays the C++ build.
set -euo pipefail
E=/work/edgejs
export NAPI_INCLUDE=$E/napi/include NODE_API_INCLUDE=$E/include UV_INCLUDE=$E/deps/uv/include
# The constants binding checks its values against the headers of the libraries Edge.js builds: OpenSSL's for this
# machine first, so that its configuration.h is the one found.
export OPENSSL_CONFIG_INCLUDE=$E/deps/openssl/config/archs/linux-x86_64/asm/include OPENSSL_INCLUDE=$E/deps/openssl/openssl/include
export ZLIB_INCLUDE=$E/deps/zlib BROTLI_INCLUDE=$E/deps/brotli/c/include ZSTD_INCLUDE=$E/deps/zstd/lib ICU_INCLUDE=$E/deps/icu-small/source/common LLHTTP_INCLUDE=$E/deps/llhttp/include CARES_INCLUDE=$E/deps/cares/include NGHTTP2_INCLUDE=$E/deps/nghttp2/lib/includes
# zlib's zconf.h is made when CMake configures, after this; its template has every macro the binding reads.
export ZCONF_INCLUDE=/work/packages/zconf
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
mkdir -p $ZCONF_INCLUDE && cp $E/deps/zlib/zconf.h.in $ZCONF_INCLUDE/zconf.h
cd /work/packages/bindings && mkdir -p out
ceesafec build --emit lib --cc clang --cflag -O2 --cflag -g1 --cflag -fPIC --cflag -D_GNU_SOURCE -o out/libceesafe_bindings.a
# A new archive is not a reason to link again for make, so the old binary goes.
rm -f $E/build-cee/edge
cd $E && make build BUILD_DIR=build-cee CMAKE_BUILD_TYPE=Release JOBS="${JOBS:-8}" \
  EXTRA_CMAKE_ARGS="-DEDGE_CEESAFE_BINDINGS=/work/packages/bindings/out/libceesafe_bindings.a"
