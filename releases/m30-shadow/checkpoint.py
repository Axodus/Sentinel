"""Checkpoint only the invoking user's running read-only trial before a change."""
import hashlib
import json
import os
from pathlib import Path
import stat
import sys
import time


def snapshot(proc, destination):
    if proc.stat().st_uid != os.getuid():
        return False
    args=(proc/'cmdline').read_bytes().decode().rstrip('\0').split('\0')
    if (len(args)!=4 or Path(args[0]).name!='node' or
            Path(args[1]).name!='m5-hot-trial.mjs' or args[2]!='--output'):
        return False
    file=Path(args[3])
    if not file.is_absolute():
        file=(proc/'cwd').resolve()/file
    directory=file.parent.stat()
    if (file.suffix!='.jsonl' or file.resolve()!=file or directory.st_uid!=os.getuid()
            or directory.st_mode&0o077):
        raise RuntimeError('TRIAL_SOURCE_UNVERIFIED')
    with os.fdopen(os.open(file,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as stream:
        info=os.fstat(stream.fileno())
        if (not stat.S_ISREG(info.st_mode) or info.st_uid!=os.getuid() or info.st_nlink!=1 or
                stat.S_IMODE(info.st_mode)!=0o600 or not 0<info.st_size<=64000000):
            raise RuntimeError('TRIAL_OUTPUT_UNVERIFIED')
        data=stream.read(info.st_size)
        if len(data)!=info.st_size:
            raise RuntimeError('TRIAL_OUTPUT_CHANGED')
    with os.fdopen(os.open(destination,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600),'wb') as copy:
        copy.write(data)
        copy.flush()
        os.fsync(copy.fileno())
    print(json.dumps(dict(event="PRE_TRANSITION_TRIAL_CHECKPOINT",bytes=len(data),
        sha256=hashlib.sha256(data).hexdigest(),utc=time.strftime("%Y-%m-%dT%H:%M:%SZ",time.gmtime()))))
    return True


if __name__=="__main__":
    found=0
    for item in Path('/proc').glob('[0-9]*/comm'):
        try:
            if item.stat().st_uid!=os.getuid() or item.read_text().strip()!='node':
                continue
            if snapshot(item.parent,sys.argv[1]+'.trial-'+str(found)+'.jsonl'):
                found+=1
        except (ProcessLookupError, FileNotFoundError):
            if item.exists():
                raise
    if not found:
        print('NO_ACTIVE_OWNER_TRIAL_FOUND')
