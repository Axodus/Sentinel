#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
/usr/bin/python3 -B build.py
/usr/bin/python3 -IB install_successor.py --validate
/usr/bin/python3 -B -m unittest -v test_install_successor.py
PYTHONPATH="$PWD/overlay:$PWD/test" /usr/bin/python3 -B -m unittest -v test_m5_hot_adjustment
/usr/bin/node --test observe.test.mjs
