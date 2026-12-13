#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
# Only the disposable namespace gets a loopback device. No external interfaces.
exec unshare --user --map-current-user --keep-caps --net /bin/bash -euc '
  ip link set lo up
  test "$(ip -o link | wc -l)" -eq 1
  test -z "$(ip route show)"
  exec /usr/bin/node shadow/bench.mjs
'
