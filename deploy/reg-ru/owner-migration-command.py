"""Print the receipt-bound PowerShell command for a reviewed schema migration on the managed REG.RU VPS."""
import argparse
import hashlib
from pathlib import Path
import re
import runpy
import tarfile
import tempfile

MIGRATOR = 'deploy/reg-ru/migrate-staff-desk.py'
operator = runpy.run_path(str(Path(__file__).with_name('migrate-staff-desk.py')))
MIGRATIONS = operator['MIGRATIONS']


def checksum(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def owner_command(directory, receipt, schema='0032'):
    change = MIGRATIONS[schema]
    members = (MIGRATOR, *change.files)
    if not re.fullmatch(r'[0-9a-f]{64}', receipt):
        raise ValueError('Укажите SHA-256 из подтверждения приёма комплекта на VPS.')
    sums = (directory/'SHA256SUMS.txt').read_bytes()
    pattern = (rb'([0-9a-f]{64})  (Okta-Desk-[0-9]+\.[0-9]+\.[0-9]+\.apk)\n'
               rb'([0-9a-f]{64})  (Okta-Desk-REG-RU-web[1-9][0-9]*\.tar\.gz)\n')
    match = re.fullmatch(pattern, sums)
    if not match:
        raise ValueError('Неверный формат SHA256SUMS.txt выпуска.')
    apk_sum, apk_name, kit_sum, kit_name = (field.decode('ascii') for field in match.groups())
    for name, wanted in ((apk_name, apk_sum), (kit_name, kit_sum)):
        if checksum(directory/name) != wanted:
            raise ValueError('Скачанный файл отличается от выпущенного: '+name)

    # Reproduce the exact transport constructed by reg-ru-stage.yml using GNU tar.
    with tempfile.TemporaryDirectory() as tmp:
        bundle = Path(tmp)/'candidate.tar'
        with tarfile.open(bundle, 'w', format=tarfile.USTAR_FORMAT) as archive:
            for name in ('SHA256SUMS.txt', apk_name, kit_name):
                entry = tarfile.TarInfo(name)
                entry.mode, entry.uname, entry.gname = 0o644, 'root', 'root'
                entry.size = (directory/name).stat().st_size
                with (directory/name).open('rb') as file:
                    archive.addfile(entry, file)
        # GNU tar 1.35 and Python leave device numbers NUL-filled for regular
        # files; GNU tar 1.34 writes zero-filled octal fields. Accept either
        # exact receipt for the same three files, rejecting every other change.
        if checksum(bundle) != receipt:
            data = bytearray(bundle.read_bytes())
            with tarfile.open(bundle) as archive:
                for entry in archive:
                    start = entry.offset
                    data[start+329:start+337] = b'0000000\0'
                    data[start+337:start+345] = b'0000000\0'
                    data[start+148:start+156] = b'        '
                    digest = sum(data[start:start+512])
                    data[start+148:start+156] = f'{digest:06o}\0 '.encode('ascii')
            bundle.write_bytes(data)
            if checksum(bundle) != receipt:
                raise ValueError('Подтверждение VPS относится к другому комплекту.')

    with tarfile.open(directory/kit_name, 'r:gz') as kit:
        contents = kit.getmembers()
        for name in members:
            matches = [member for member in contents if member.name == name]
            if len(matches) != 1 or not matches[0].isreg():
                raise ValueError('Проверьте файл миграции в выпуске: '+name)
        if kit.extractfile(MIGRATOR).read() != Path(__file__).with_name(Path(MIGRATOR).name).read_bytes():
            raise ValueError('Утилита миграции отличается от сверенной ревизии.')

        for name, digest in change.files.items():
            data = operator['migration_payload'](name, kit.extractfile(name).read(), change)
            if hashlib.sha256(data).hexdigest() != digest:
                raise ValueError('Файл не соответствует выбранной схеме: '+name)

    # Plain ASCII also works with Windows PowerShell 5.1 and its native command encoding.
    return f"""@'
set -euo pipefail
umask 077
kit_dir=$(mktemp -d)
trap 'rm -rf -- "$kit_dir"' EXIT
cd "$kit_dir"
cp -- /srv/okta-desk-upload/incoming/candidate.tar candidate.tar
printf '%s  candidate.tar\\n' '{receipt}' | sha256sum -c -
tar -xOf candidate.tar {kit_name} > verified.tar.gz
printf '%s  verified.tar.gz\\n' '{kit_sum}' | sha256sum -c -
tar -xzf verified.tar.gz -- {' '.join(members)}
python3 -I {MIGRATOR} --schema {schema}
'@ | ssh.exe -T -o StrictHostKeyChecking=yes -o HostKeyAlgorithms=ssh-ed25519 root@80.78.246.138 "tr -d '\\r' | bash"
""".rstrip()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path, help='каталог трёх файлов, скачанных из проверенного выпуска GitHub')
    parser.add_argument('receipt', help='SHA-256, подтверждённая VPS в журнале успешной передачи')
    parser.add_argument('--schema', choices=MIGRATIONS, default='0032')
    options = parser.parse_args()
    try:
        print(owner_command(options.directory.resolve(), options.receipt, options.schema))
    except (OSError, ValueError, tarfile.TarError) as error:
        parser.exit(1, str(error)+'\n')
