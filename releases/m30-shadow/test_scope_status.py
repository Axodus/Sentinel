import importlib.util
import unittest
from pathlib import Path
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('scope_status',Path(__file__).with_name('scope-status.py'))
audit=importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)


class ScopeStatus(unittest.TestCase):
    def test_scope_v1_cannot_grant_depth20_even_in_window(self):
        binding={'schemaVersion':1,'packageSha256':audit.BASE,'manifestSha256':audit.MANIFEST}
        now=1_800_000_000_000
        scope=dict(version='M30_SHADOW_PUBLIC_V1',enabled=True,packageSha256=audit.BASE,
                   host='fapi.binance.com',maxRequests=2002,notBefore=now-1000,
                   expiresAt=now+3000,endpoints=sorted(audit.ENDPOINTS))
        result=audit.assess(scope,binding,now)
        self.assertEqual(result['reason'],'DEPTH20_ROUTE_NOT_SCOPED')
        self.assertTrue(result['currentlyValid'])
        self.assertFalse(result['depth20PublicRouteAuthorized'])
        self.assertTrue(result['expiresBrasilia'].endswith('-03:00'))
        self.assertEqual(audit.assess(scope,binding,now+3000)['reason'],'SCOPE_OUTSIDE_WINDOW')
        self.assertEqual(audit.assess(dict(scope,packageSha256='a'*64),binding,now)['reason'],
                         'SCOPE_BINDING_MISMATCH')
        self.assertEqual(audit.assess(dict(scope,websocket=['/public/stream']),binding,now)['reason'],
                         'SCOPE_SCHEMA_INVALID')

    def test_unreadable_scope_is_reported_without_its_contents(self):
        with patch.object(audit,'protected_json',side_effect=PermissionError):
            self.assertEqual(audit.main(),{'status':'BLOCKED','reason':'SCOPE_UNREADABLE'})


if __name__=='__main__':
    unittest.main(verbosity=2)
