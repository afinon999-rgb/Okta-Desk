#!/usr/bin/env python3
"""Install accepted queue copies only. Never starts services or changes site files."""
import argparse
import hashlib
import os
from pathlib import Path
import shutil
import tempfile

FILES = ('service.mjs', 'protocol.mjs', 'okta-owner-ai.service', 'install-queue.py')

def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()

def verify(source, manifest_hash, node, node_hash):
    manifest = source / 'queue.sha256'
    if manifest.is_symlink() or digest(manifest) != manifest_hash:
        raise ValueError('Accepted manifest SHA256 mismatch')
    records = {}
    for line in manifest.read_text().splitlines():
        value, name = line.split('  ', 1)
        records[name] = value
    if set(records) != set(FILES):
        raise ValueError('Unexpected queue manifest files')
    for name in FILES:
        item = source / name
        if item.is_symlink() or not item.is_file() or digest(item) != records[name]:
            raise ValueError('Queue module checksum mismatch: ' + name)
    if node.is_symlink() or not node.is_file() or digest(node) != node_hash:
        raise ValueError('Accepted Node SHA256 mismatch')

def install(source, node):
    destination = Path('/opt/okta-owner-ai')
    if destination.is_symlink():
        raise ValueError('Queue directory must not be a symlink')
    destination.mkdir(mode=0o755, exist_ok=True)
    info = destination.stat()
    if info.st_uid != 0 or info.st_mode & 0o022:
        raise ValueError('Queue directory must be protected and root-owned')
    for name, origin in [('node', node), *[(name, source / name) for name in FILES]]:
        with tempfile.NamedTemporaryFile(dir=destination, delete=False) as output:
            temporary = Path(output.name)
            with origin.open('rb') as incoming:
                shutil.copyfileobj(incoming, output)
            output.flush()
            os.fsync(output.fileno())
        try:
            os.chown(temporary, 0, 0)
            os.chmod(temporary, 0o755 if name == 'node' else 0o644)
            os.replace(temporary, destination / name)
        finally:
            temporary.unlink(missing_ok=True)

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', required=True, type=Path)
    parser.add_argument('--manifest-sha256', required=True)
    parser.add_argument('--node-sha256', required=True)
    parser.add_argument('--verify-only', action='store_true')
    parser.add_argument('--node', type=Path, default=Path('/srv/okta-desk/node'))
    args = parser.parse_args()
    if not args.verify_only and (os.geteuid() != 0 or args.node != Path('/srv/okta-desk/node')):
        parser.error('Installation requires root and the accepted site Node binary')
    verify(args.source, args.manifest_sha256, args.node, args.node_sha256)
    if not args.verify_only:
        install(args.source, args.node)
    print('Queue copies verified.' if args.verify_only else 'Queue copies installed; services unchanged.')
