"""Synthetic manifest checks and exact generated-input regression; never reads a signing key."""
import importlib.util
from pathlib import Path
import subprocess
import tempfile
import unittest
import os
ROOT=Path(__file__).resolve().parents[1]
import runpy
import hashlib
PINS={12:'0f9b3990d55ff345a3286d9b7b89ed831f42789475cd1f889515cefc244c4d26',
      13:'829e7699c14d9ee87d2013c6673b824cbb81a13bf454ece8b459ee23875b1c04',
      14:'a62e901966e2bdeda297a4d1f301288262c649ef4091cccd285a7b1b2443cb86'}
prepare=runpy.run_path(str(ROOT/'android/mobile/build.py'))['prepare']
class InstallerPolicy(unittest.TestCase):
    def test_old_generated_inputs_unchanged(self):
        # Pins were independently compared with the exact previous generated input trees.
        for code,expected in PINS.items():
            with tempfile.TemporaryDirectory() as temp:
                root=Path(temp)
                prepare(root,'2.0.'+str(code-12),code,None)
                digest=hashlib.sha256()
                for file in sorted(p for p in root.rglob('*') if p.is_file()):
                    digest.update(file.relative_to(root).as_posix().encode()+b'\0'+hashlib.sha256(file.read_bytes()).digest())
                self.assertEqual(digest.hexdigest(),expected,str(code))
    def test_new_manifest_privileges_are_conditional(self):
        with tempfile.TemporaryDirectory() as temp:
            path=Path(temp);prepare(path,'2.0.3',15,None)
            text=(path/'AndroidManifest.xml').read_text()
            for value in ['REQUEST_INSTALL_PACKAGES','MobileInstallerActivity','MobileUpdateActivity','MobileUpdateFiles','ru.oktabrew.desk.mobile.update']:
                self.assertIn(value,text)
            self.assertNotIn('android.permission.INSTALL_PACKAGES',text)
            self.assertNotIn('REQUEST_DELETE_PACKAGES',text)
if __name__=='__main__':unittest.main()
