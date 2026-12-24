#!/usr/bin/env bash
# Regenerate the raw N-API declarations from the headers in $NAPI_INCLUDE and $NODE_API_INCLUDE.
set -euo pipefail
cd "$(dirname "$0")"
# NAPI_AUTO_LENGTH is SIZE_MAX, which has no value that is right on every target; NAPI_VERSION is the build's choice.
ceesafec cbind --cc clang --header js_native_api_types.h --header js_native_api.h --header node_api.h -I "$NAPI_INCLUDE" -I "$NODE_API_INCLUDE" \
  --leave NAPI_AUTO_LENGTH,NAPI_VERSION --out-dir src
