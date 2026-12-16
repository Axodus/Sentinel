"""Read-only prerequisite check for the installed M30 shadow trial."""
import json
import os
import pwd
import re
import stat
import time
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

SCOPE = Path('/etc/axodus/sentinel/m30-shadow-read-v1.json')
STAGE = Path('/opt/axodus/sentinel-profile-watch-dev-v1-compass-meter-r2-ui-v2-watchdog-continuous-r1-compass-hot-v03-paper-m1-v1-shadow1-meter-trial')
BASE = '64ec780c6e1871b50df3082b1c170e77ab113b007ab6cf9ae439060f609f5bef'
MANIFEST = 'e516e2a1e9ef3497ab4c38e38e2a6b4c5ef0ffdfb8a71489684373aa40aa6179'
KEYS = {'version','enabled','packageSha256','notBefore','expiresAt','host','maxRequests','endpoints'}
ENDPOINTS = {'/fapi/v1/exchangeInfo','/fapi/v1/ticker/24hr','/fapi/v1/depth','/fapi/v1/klines'}


def protected_json(path, owner, group, mode):
    with os.fdopen(os.open(path,os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK),'rb') as handle:
        info=os.fstat(handle.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_nlink!=1 or info.st_size>4096 or (
                info.st_uid,info.st_gid,stat.S_IMODE(info.st_mode))!=(owner,group,mode):
            raise ValueError('UNTRUSTED_FILE')
        return json.loads(handle.read(4097))


def assess(scope, binding, now):
    if binding!={'schemaVersion':1,'packageSha256':BASE,'manifestSha256':MANIFEST}:
        return {'status':'BLOCKED','reason':'INSTALLED_BINDING_CHANGED'}
    if not isinstance(scope,dict) or set(scope)!=KEYS or scope['version']!='M30_SHADOW_PUBLIC_V1' or (
            scope['enabled'] is not True or type(scope['notBefore']) is not int or
            type(scope['expiresAt']) is not int or
            not 0<scope['expiresAt']-scope['notBefore']<=3_600_000 or
            scope['host']!='fapi.binance.com' or scope['maxRequests']!=2002 or
            not isinstance(scope['endpoints'],list) or len(scope['endpoints'])!=4 or
            not all(isinstance(item,str) for item in scope['endpoints']) or
            set(scope['endpoints'])!=ENDPOINTS or not isinstance(scope['packageSha256'],str) or
            not re.fullmatch('[a-f0-9]{64}',scope['packageSha256'])):
        return {'status':'BLOCKED','reason':'SCOPE_SCHEMA_INVALID'}
    try:
        expiry=datetime.fromtimestamp(scope['expiresAt']/1000,ZoneInfo('America/Sao_Paulo')).isoformat()
    except (ValueError,OverflowError,OSError):
        return {'status':'BLOCKED','reason':'SCOPE_SCHEMA_INVALID'}
    matches=scope['packageSha256']==BASE
    in_window=scope['notBefore']<=now<scope['expiresAt']
    return {'status':'BLOCKED','reason':'DEPTH20_ROUTE_NOT_SCOPED' if matches and in_window
            else 'SCOPE_BINDING_MISMATCH' if not matches else 'SCOPE_OUTSIDE_WINDOW',
            'scopeVersion':'M30_SHADOW_PUBLIC_V1','bindingMatches':matches,
            'currentlyValid':matches and in_window,'expiresBrasilia':expiry,
            'depth20PublicRouteAuthorized':False}


def main():
    try:
        for parent in SCOPE.parents:
            info=parent.lstat()
            if not stat.S_ISDIR(info.st_mode) or info.st_uid!=0 or info.st_mode&0o022:
                raise ValueError('UNTRUSTED_SCOPE_DIRECTORY')
        scope=protected_json(SCOPE,0,pwd.getpwnam('ax-sentinel').pw_gid,0o440)
        binding=protected_json(STAGE/'STAGE-BINDING.json',0,0,0o444)
        return assess(scope,binding,int(time.time()*1000))
    except PermissionError:
        return {'status':'BLOCKED','reason':'SCOPE_UNREADABLE'}
    except FileNotFoundError:
        return {'status':'BLOCKED','reason':'SCOPE_OR_STAGE_MISSING'}
    except (OSError,ValueError,KeyError):
        return {'status':'BLOCKED','reason':'SCOPE_OR_STAGE_UNTRUSTED'}


if __name__=='__main__':
    print(json.dumps(main(),separators=(',',':')))
