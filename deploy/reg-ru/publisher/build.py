"""Pack the restricted SSH receiver upgrade and its trusted release tools."""
import hashlib
import os
from pathlib import Path
import re
import sys
import tempfile
import zipfile

source = Path(__file__).resolve().parent
parent = source.parent
managed = (parent/'prepare-upload.sh').read_bytes().split(b"<<'OKTA_RECEIVER'\n", 1)[1].split(b'\nOKTA_RECEIVER\n', 1)[0] + b'\n'
legacy, count = re.subn(rb'^    publish-ready\|publish\\ \*\).*?;;\n', b'', managed, count=1, flags=re.M | re.S)
if count != 1 or hashlib.sha256(legacy).hexdigest() != '0f0b59cb2ea7068f306792284cf887e674f5ab54524258c6b0ff136e876f2092':
    raise ValueError('Recheck the installed v1 receiver before packaging the upgrade.')
files = {f.name:f.read_bytes() for f in (source/'__main__.py', source/'okta-desk-publish-restart.socket',
                                           source/'okta-desk-publish-restart@.service', parent/'stage.py')}
files.update({'web_update.py':(parent/'update-web.py').read_bytes(), 'upload.original':legacy, 'upload.managed':managed})
out = Path(sys.argv[1])
with tempfile.NamedTemporaryFile(dir=out.parent, delete=False) as temp:
    path = Path(temp.name)
try:
    with zipfile.ZipFile(path, 'w') as archive:
        for name, data in sorted(files.items()):
            item = zipfile.ZipInfo(name)
            item.external_attr = 0o100644 << 16
            archive.writestr(item, data, compress_type=zipfile.ZIP_DEFLATED)
    os.replace(path, out)
finally:
    path.unlink(missing_ok=True)
