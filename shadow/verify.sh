#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
/usr/bin/node --test test/*.test.mjs
(
  cd releases/compass-hot-v03
  PYTHONPATH="$PWD/overlay:$PWD/test" /usr/bin/python3 -B -m unittest -v test_m5_hot_adjustment
)
bash shadow/bench.sh
