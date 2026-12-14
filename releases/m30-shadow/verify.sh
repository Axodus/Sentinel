#!/bin/bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
base=$(realpath "${1:?Provide the directory containing the pinned predecessor SENTINEL-SHADOW.tar.gz}")
/usr/bin/python3 -IB build.py "$base"
bash -n out/apply.sh
(cd out && sha256sum -c SHA256SUMS)
/usr/bin/python3 -IB test_transaction.py "$base"
cd ../..
/usr/bin/python3 -IB releases/m30-shadow/test_supervisor.py
/usr/bin/python3 -IB releases/m30-shadow/test_trial_v2_authority.py
/usr/bin/python3 -IB releases/m30-shadow/test_measurement.py
/usr/bin/python3 -IB releases/m30-shadow/test_meter_supervisor.py
/usr/bin/python3 -IB releases/m30-shadow/test_wide_entry.py
cd releases/m30-shadow
bash ../../shadow/verify.sh
