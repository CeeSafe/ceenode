#!/usr/bin/env bash
# Node's secure mode, run as root: copies of each binary that are set-user-id, set-group-id or have file capabilities,
# run as another user, must not read the environment, as Node does not; a copy with only cap_net_bind_service, or none,
# must. Prints one line for each binary and kind, so that two binaries can be compared.
#   credentials-secure.sh <binary>...
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "credentials-secure.sh: run as root" >&2; exit 2; }
user=nobody; group=nogroup
d=$(mktemp -d); chmod 755 "$d"
script="$d/probe.js"
cat > "$script" <<'JS'
const c = require('internal/test/binding').internalBinding('credentials');
const ids = [c.getuid(), c.geteuid(), c.getgid(), c.getegid()].map((id, i, a) => id === a[i & 2] ? 'same' : 'differs');
console.log(JSON.stringify([c.safeGetenv('HOME') ?? 'unread', c.safeGetenv('CRED_SECURE') ?? 'unread', c.getTempDir() ?? 'unread',
  require('os').tmpdir(), process.env.CRED_SECURE ?? 'unset', ids.join()]));
JS
chmod 644 "$script"
for binary in "$@"; do
  for kind in plain cap_net_bind_service cap_net_raw cap_both setuid setgid; do
    copy="$d/$kind-$(basename "$binary")"; cp "$binary" "$copy"; chmod 755 "$copy"
    case $kind in
      cap_net_bind_service) setcap cap_net_bind_service+ep "$copy" ;;
      cap_net_raw) setcap cap_net_raw+ep "$copy" ;;
      cap_both) setcap cap_net_bind_service,cap_net_raw+ep "$copy" ;;
      setuid) chown root:root "$copy"; chmod 4755 "$copy" ;;
      setgid) chown root:root "$copy"; chmod 2755 "$copy" ;;
    esac
    printf '%-22s ' "$kind"
    env -i HOME=/home/secure TMPDIR=/secure/tmp/ CRED_SECURE=yes PATH=/usr/bin:/bin EDGE_BYTECODE_CACHE=0 \
      setpriv --reuid=$user --regid=$group --clear-groups "$copy" --no-warnings --expose-internals "$script" 2>&1 | tail -1
    rm -f "$copy"
  done
done
rm -rf "$d"
