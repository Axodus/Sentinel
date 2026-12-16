#!/usr/bin/env python3
"""Install a verified bundle under an explicit local prefix; never control services."""
import argparse, hashlib, io, json, os, shutil, stat, tarfile, tempfile
from pathlib import Path, PurePosixPath

def sha(data): return hashlib.sha256(data).hexdigest()

def verify(raw, expected):
    if len(raw)>32_000_000 or sha(raw)!=expected: raise ValueError('ARCHIVE_HASH_MISMATCH')
    with tarfile.open(fileobj=io.BytesIO(raw),mode='r:gz') as tar:
        members=tar.getmembers()
        if len(members)>1000 or sum(m.size for m in members)>64_000_000:
            raise ValueError('ARCHIVE_TOO_LARGE')
        files={}
        for m in members:
            path=PurePosixPath(m.name)
            if not m.isfile() or m.mode!=0o444 or m.uid or m.gid or path.is_absolute() or \
               '..' in path.parts or str(path)!=m.name or m.name in files:
                raise ValueError('ARCHIVE_MEMBER_INVALID')
            files[m.name]=tar.extractfile(m).read()
    manifest=json.loads(files.pop('MANIFEST.json'))
    if manifest.get('schemaVersion')!=1: raise ValueError('MANIFEST_VERSION_INVALID')
    rows=manifest['files']
    expected_files={r['path']:(r['size'],r['sha256'],r['mode']) for r in rows}
    actual={n:(len(b),sha(b),0o444) for n,b in files.items()}
    if len(expected_files)!=len(rows) or actual!=expected_files: raise ValueError('MANIFEST_MISMATCH')
    return files

def prefix_path(value):
    p=Path(value)
    if not p.is_absolute() or p==Path('/') or p.resolve()!=p: raise ValueError('PREFIX_INVALID')
    p.mkdir(mode=0o700,parents=True,exist_ok=True)
    st=p.lstat()
    if not stat.S_ISDIR(st.st_mode) or st.st_uid!=os.getuid() or st.st_mode&0o022:
        raise ValueError('PREFIX_UNTRUSTED')
    return p

def target(p,name):
    link=p/name
    if not link.is_symlink():
        if link.exists(): raise ValueError('POINTER_INVALID')
        return None
    value=os.readlink(link)
    if not value.startswith('releases/') or len(value)!=73 or any(c not in '0123456789abcdef' for c in value[9:]):
        raise ValueError('POINTER_INVALID')
    if not (p/value).is_dir() or (p/value).is_symlink(): raise ValueError('RELEASE_MISSING')
    return value

def point(p,name,value):
    tmp=p/(name+'.next')
    if tmp.exists() or tmp.is_symlink(): raise ValueError('POINTER_BUSY')
    os.symlink(value,tmp)
    os.replace(tmp,p/name)

def main():
    ap=argparse.ArgumentParser()
    sub=ap.add_subparsers(dest='command',required=True)
    ins=sub.add_parser('install')
    for key in ('prefix','archive','sha256'): ins.add_argument('--'+key,required=True)
    for name in ('rollback','status'): sub.add_parser(name).add_argument('--prefix',required=True)
    args=ap.parse_args(); p=prefix_path(args.prefix)
    current,previous=target(p,'current'),target(p,'previous')
    if args.command=='install':
        raw=Path(args.archive).read_bytes(); files=verify(raw,args.sha256)
        releases=p/'releases'; releases.mkdir(mode=0o700,exist_ok=True)
        if releases.is_symlink() or releases.stat().st_uid!=os.getuid() or releases.stat().st_mode&0o022:
            raise ValueError('RELEASES_UNTRUSTED')
        dest=releases/args.sha256
        if dest.exists() or dest.is_symlink(): raise ValueError('RELEASE_ALREADY_EXISTS')
        stage=Path(tempfile.mkdtemp(prefix='.stage-',dir=releases))
        try:
            for name,data in files.items():
                path=stage/name; path.parent.mkdir(parents=True,exist_ok=True)
                with path.open('xb') as f: f.write(data)
                path.chmod(0o444)
            stage.rename(dest)
        finally:
            if stage.exists(): shutil.rmtree(stage)
        if current: point(p,'previous',current)
        point(p,'current','releases/'+args.sha256)
    elif args.command=='rollback':
        if not current or not previous: raise ValueError('NO_PREVIOUS_RELEASE')
        point(p,'current',previous); point(p,'previous',current)
    print(json.dumps({'status':args.command.upper(),'current':target(p,'current'),'previous':target(p,'previous')}))

if __name__=='__main__':
    try: main()
    except (ValueError,OSError,KeyError,tarfile.TarError) as e: raise SystemExit(str(e))
