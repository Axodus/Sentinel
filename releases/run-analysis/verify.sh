#!/usr/bin/env bash
set -euo pipefail
if [[ $# -ne 1 ]]; then
  printf 'Usage: bash verify.sh /absolute/path/to/pinned-watchdog-r1.tar.gz\n' >&2
  exit 2
fi
predecessor="$(realpath -e -- "$1")"
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
# Use only the pinned predecessor as the build input.
/usr/bin/python3 -B build_release.py "$predecessor"
sha256sum -c SHA256SUMS
/usr/bin/python3 -IB install_successor.py --validate
SENTINEL_R1_ARCHIVE="$predecessor" /usr/bin/python3 -B test_install_successor.py
