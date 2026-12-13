"""Check the exact published wrapper's copied-byte path without sudo or a live install."""
from pathlib import Path
import ast,subprocess,tempfile,hashlib
here=Path(__file__).resolve().parent
runbook=(here/'OPERATIONS.md').read_text()
block=runbook.split('sudo /usr/bin/python3 -IB - "$ACTION" <<\'PY\'\n',1)[1].split('\nPY',1)[0]
ast.parse(block)
assert hashlib.sha256((here/'install_successor.py').read_bytes()).hexdigest() in block
assert hashlib.sha256((here/'out/SENTINEL-WATCH.tar.gz').read_bytes()).hexdigest() in block
with tempfile.TemporaryDirectory(prefix='sentinel-watch-wrapper-') as root:
    safe=block.replace("('install','rollback','observe')","('install','rollback','observe','validate')")
    safe=safe.replace("dir='/run'",f"dir={root!r}")
    result=subprocess.run(['/usr/bin/python3','-IB','-','validate'],input=safe,
        text=True,capture_output=True,check=True)
    assert 'PACKAGE_VALIDATED' in result.stdout
    assert not list(Path(root).iterdir()),'temporary execution copy left behind'
print('PASS exact wrapper syntax/hash/copy/cleanup with validate-only adaptation')
