#!/usr/bin/env python3
"""Generate or verify the Worker lookup using official databases already verified by FreshClam.

Example: python scripts/refresh-threat-hashes.py /var/lib/clamav --check
Omit --check to refresh the committed lookup and the accompanying upstream COPYING.
No network access or staff files are needed. Use the functionality level of the upstream
engine whose active file hashes you intend to select (libclamav cl_retflevel).
"""
import argparse
import hashlib
import io
import json
import re
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / 'src/server/threat-data'
SHA256 = re.compile(r'[a-fA-F0-9]{64}')
SUFFIXES = {'.hsb', '.hdb', '.fp', '.sfp', '.ign', '.ign2', '.info'}


def archive(directory, stem):
    choices = [directory / (stem + ext) for ext in ('.cld', '.cvd')]
    path = next((p for p in choices if p.is_file()), None)
    if not path:
        raise ValueError('Missing official ' + stem + '.cvd or .cld')
    files = {}
    with path.open('rb') as handle:
        header = handle.read(512).rstrip(b'\0 ').decode('ascii').split(':')
        if header[0] != 'ClamAV-VDB':
            raise ValueError('Invalid database header')
        with tarfile.open(fileobj=handle, mode='r|*') as tar:
            for entry in tar:
                if not entry.isfile() or '/' in entry.name:
                    continue
                if entry.name != 'COPYING' and Path(entry.name).suffix not in SUFFIXES:
                    continue
                if entry.name in files:
                    raise ValueError('Duplicate database component')
                with tar.extractfile(entry) as contents:
                    files[entry.name] = contents.read()
    # Validate the rule components against the database's matching published manifest.
    info = files[stem + '.info'].decode('ascii').splitlines()
    if info[0].split(':')[2] != header[2]:
        raise ValueError('Database version mismatch')
    verified = set()
    for line in info[1:]:
        name, _, expected = line.partition(':')
        if name not in files:
            continue
        size, sha = expected.split(':')
        if len(files[name]) != int(size) or hashlib.sha256(files[name]).hexdigest() != sha:
            raise ValueError('Database component integrity failure: ' + name)
        verified.add(name)
    if set(files) - {stem + '.info','COPYING'} != verified:
        raise ValueError('A rules component was missing from the official database manifest')
    return {'version': int(header[2]), 'published': header[1]}, files


def index(databases, level):
    dbs = {}
    candidates = []
    allowed = set()
    ignored = set()
    license_text = None
    for stem in ('main', 'daily'):
        dbs[stem], files = archive(databases, stem)
        if license_text is not None and license_text != files['COPYING']:
            raise ValueError('Upstream license changed; review before refreshing')
        license_text = files['COPYING']
        for name, data in files.items():
            kind = Path(name).suffix
            if kind not in {'.hsb', '.hdb', '.fp', '.sfp', '.ign', '.ign2'}:
                continue
            for raw in io.BytesIO(data):
                raw = raw.rstrip(b'\r\n')
                if not raw or raw.startswith(b'#'):
                    continue
                fields = raw.decode('ascii').split(':')
                if kind == '.ign2':
                    ignored.add(tuple(fields))
                elif kind == '.ign':
                    # Historical format is database:line:signature-name.
                    ignored.add((fields[-1],))
                elif SHA256.fullmatch(fields[0]):
                    digest = fields[0].lower()
                    if kind in {'.fp', '.sfp'}:
                        allowed.add(digest)
                    else:
                        size, label = fields[1:3]
                        lo = int(fields[3]) if len(fields)>3 and fields[3] else 0
                        hi = int(fields[4]) if len(fields)>4 and fields[4] else level
                        if lo <= level <= hi:
                            candidates.append((digest, -1 if size == '*' else int(size), label, raw))
    sizes = {}
    for digest, size, label, raw in candidates:
        if digest in allowed or (label,) in ignored:
            continue
        if (label, hashlib.md5(raw, usedforsecurity=False).hexdigest()) in ignored:
            continue
        sizes.setdefault(digest, set()).add(size)
    hashes = {}
    for digest, values in sorted(sizes.items()):
        hashes[digest] = -1 if -1 in values else min(values) if len(values)==1 else sorted(values)
    if not hashes:
        raise ValueError('Empty SHA-256 lookup')
    packed = json.dumps(hashes, separators=(',', ':'), sort_keys=True).encode('ascii')
    revision = 'clamav-sha256-%d-%d-%s' % (dbs['main']['version'], dbs['daily']['version'],hashlib.sha256(packed).hexdigest()[:20])
    payload = {'revision': revision, 'sources': dbs, 'functionalityLevel':level, 'hashes':hashes}
    return (json.dumps(payload,indent=2)+'\n').encode(),license_text


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('database_dir', type=Path)
    parser.add_argument('--functionality-level',default=235,type=int)
    parser.add_argument('--check',action='store_true')
    args = parser.parse_args()
    data, license_text = index(args.database_dir,args.functionality_level)
    for filename, value in [('whole-file-sha256.json',data),('COPYING',license_text)]:
        path = ROOT / filename
        if args.check:
            if path.read_bytes() != value:
                raise SystemExit(filename+' differs from the verified official inputs')
        else:
            path.write_bytes(value)
    print(json.loads(data)['revision'],len(json.loads(data)['hashes']),'whole-file hashes')


if __name__ == '__main__':
    main()
