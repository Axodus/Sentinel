#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
/usr/bin/python3 -B ../compass-hot-v03/build.py
/usr/bin/python3 -B build.py
(cd out && sha256sum --check ../SHA256SUMS)
/usr/bin/python3 -IB out/install_successor.py --validate
/usr/bin/python3 -B test_transaction.py
# Exercise only the default, nonmutating branch of the documented operator.
sed -n '/^\/usr\/bin\/python3 -IB - /,/^PY$/p' OPERATIONS.md | env -u ACTION bash -eu
