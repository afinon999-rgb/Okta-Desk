"""Verify the owner command using the exact transport format from the REG.RU upload action."""
import hashlib
import io
import os
from pathlib import Path
import runpy
import subprocess
import tarfile
import tempfile

root = Path(__file__).resolve().parents[1]
operator = runpy.run_path(str(root/'deploy/reg-ru/owner-migration-command.py'))


def exercise(temp, schema):
    change = operator['MIGRATIONS'][schema]
    work = Path(temp)
    source = work/'release'
    source.mkdir()
    apk_name, kit_name = 'Okta-Desk-1.8.0.apk', 'Okta-Desk-REG-RU-web50.tar.gz'
    apk, kit = source/apk_name, source/kit_name
    apk.write_bytes(b'fixture APK')
    candidate = work/'candidate.tar'

    def stage(migration, bad_schema=False):
        with tarfile.open(kit, 'w:gz') as archive:
            for name in (operator['MIGRATOR'], *change.files):
                data = migration if name == operator['MIGRATOR'] else (root/name).read_bytes()
                if bad_schema and name == change.sql:
                    data = b'changed SQL'
                entry = tarfile.TarInfo(name)
                entry.size = len(data)
                archive.addfile(entry, io.BytesIO(data))
        sums = source/'SHA256SUMS.txt'
        sums.write_bytes(''.join(f'{operator["checksum"](p)}  {p.name}\n' for p in (apk, kit)).encode())
        # GitHub runs GNU tar on Linux, independently of the generator's Python implementation.
        subprocess.run(['tar','--format=ustar','--mtime=@0','--owner=0','--group=0','--mode=0644',
                        '-cf',str(candidate),sums.name,apk_name,kit_name],cwd=source,check=True)
        return hashlib.sha256(candidate.read_bytes()).hexdigest()

    receipt = stage((root/operator['MIGRATOR']).read_bytes())
    command = operator['owner_command'](source, receipt, schema)
    assert command.isascii() and command.startswith("@'\n") and 'StrictHostKeyChecking=yes' in command
    assert "tr -d '\\r' | bash" in command.splitlines()[-1]

    # GNU tar 1.34 writes octal zeroes in regular-file device fields, while
    # GNU tar 1.35 writes NULs. Both exact receipts must work on either runner.
    original = candidate.read_bytes()
    for device_field in (b'0000000\0', b'\0' * 8):
        data = bytearray(original)
        with tarfile.open(candidate) as archive:
            for entry in archive:
                start = entry.offset
                data[start+329:start+337] = device_field
                data[start+337:start+345] = device_field
                data[start+148:start+156] = b'        '
                digest = sum(data[start:start+512])
                data[start+148:start+156] = f'{digest:06o}\0 '.encode('ascii')
        alternate_receipt = hashlib.sha256(data).hexdigest()
        alternate = operator['owner_command'](source, alternate_receipt, schema)
        assert alternate.isascii() and alternate.startswith("@'\n")

    # Run the generated shell in a sandbox. Substitute only the incoming path and the final admin process.
    shell = '\n'.join(command.splitlines()[1:-1]).replace('/srv/okta-desk-upload/incoming/candidate.tar', str(candidate))
    fake = work/'python3'
    fake.write_text("""#!/bin/sh
set -eu
[ "$1" = -I ] && [ "$2" = deploy/reg-ru/migrate-staff-desk.py ]
[ "$3" = --schema ] && [ "$4" = "$TEST_SCHEMA" ]
cmp "$2" "$MIGRATION_FIXTURE"
echo TEST_ONLY
""")
    fake.chmod(0o755)
    environment = dict(os.environ, TEST_SCHEMA=schema, PATH=str(work)+os.pathsep+os.environ['PATH'], MIGRATION_FIXTURE=str(root/operator['MIGRATOR']))
    def run_owner_shell():
        return subprocess.run(['bash','-c',shell],env=environment,text=True,capture_output=True)
    success = run_owner_shell()
    assert success.returncode == 0 and 'TEST_ONLY' in success.stdout
    candidate.write_bytes(b'different upload')
    changed = run_owner_shell()
    assert changed.returncode != 0 and 'TEST_ONLY' not in changed.stdout
    def rejects(bad_receipt):
        try:
            operator['owner_command'](source, bad_receipt, schema)
        except ValueError:
            return
        raise AssertionError('command emitted for incorrect receipt, SQL or migrator')

    rejects('ab' * 32)
    rejects(stage(b'changed migration'))
    rejects(stage((root/operator['MIGRATOR']).read_bytes(), bad_schema=True))

for schema in operator['MIGRATIONS']:
    with tempfile.TemporaryDirectory() as temp:
        exercise(temp, schema)
