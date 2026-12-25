#!/usr/bin/env bash
# Regenerate the libuv declarations from the headers in $UV_INCLUDE. os.cee declares what cbind cannot: the interface
# address, which holds unions, and the socket address, which another header defines; cares_wrap.cee getaddrinfo's
# address info, whose fields it reads.
set -euo pipefail
cd "$(dirname "$0")"
ceesafec cbind --cc clang -D _GNU_SOURCE --header uv.h -I "$UV_INCLUDE" \
  --leave uv_interface_address_s,sockaddr,sockaddr_in6,addrinfo -o src/uv.cee
