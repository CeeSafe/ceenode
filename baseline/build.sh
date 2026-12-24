#!/usr/bin/env bash
# Build Edge.js with its prebuilt V8 (Release, as its CI does).
set -euo pipefail
cd /work/edgejs
time make build CMAKE_BUILD_TYPE=Release JOBS="${JOBS:-8}"
EDGE_BYTECODE_CACHE=0 build-edge/edge -p 'process.version + " " + JSON.stringify(process.versions)'
