"""Prepare a new, offline state directory from a SQLite backup and an R2 file export."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import shutil
import sqlite3
import stat
from contextlib import closing

MIGRATIONS = Path(__file__).resolve().parents[2] / 'drizzle'
UUID = r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
OBJECT_KEY = re.compile(rf'(?:files/{UUID}/{UUID}|chat/{UUID})')


def schema(db):
    rows = db.execute("SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'")
    return {(kind, name): re.sub(r'\s+', ' ', sql).strip() for kind, name, sql in rows}


def digest(file):
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def restore(source, objects, destination, new_origin=False):
    source = source.resolve(strict=True)
    objects = objects.resolve(strict=True)
    dest = destination.absolute()
    if not objects.is_dir() or dest.resolve().is_relative_to(objects):
        raise ValueError('Use separate source and destination directories')
    if not dest.parent.is_dir():
        raise ValueError('Create a private parent directory for the new state')
    # mkdir refuses any existing file or directory, including an earlier restore.
    dest.mkdir(mode=0o700)
    try:
        with closing(sqlite3.connect(source.as_uri()+'?mode=ro', uri=True)) as original, \
             closing(sqlite3.connect(dest/'desk.sqlite')) as copy, closing(sqlite3.connect(':memory:')) as reference:
            original.backup(copy)
            if copy.execute('PRAGMA integrity_check').fetchall() != [('ok',)] or copy.execute('PRAGMA foreign_key_check').fetchone():
                raise ValueError('Invalid database or broken foreign keys')
            migrations = sorted(MIGRATIONS.glob('[0-9][0-9][0-9][0-9]_*.sql'))
            for step in migrations:
                reference.executescript(step.read_text())
            required = schema(reference)
            existing = schema(copy)
            for key, definition in required.items():
                if existing.get(key) != definition:
                    raise ValueError('The backup does not match this release at '+key[1])
            for kind, name in existing.keys() - required.keys():
                if not (name.startswith(('_cf_', 'sqlite_')) or name in {'d1_migrations','__drizzle_migrations','_local_migrations'}):
                    raise ValueError('Unrecognized schema object: '+name)
            copy.execute('CREATE TABLE IF NOT EXISTS _local_migrations(name TEXT PRIMARY KEY)')
            if {r[0] for r in copy.execute('SELECT name FROM _local_migrations')} - {p.name for p in migrations}:
                raise ValueError('The backup contains newer migrations')
            copy.executemany('INSERT OR IGNORE INTO _local_migrations(name) VALUES(?)', [(p.name,) for p in migrations])
            if new_origin:
                # A Web Push endpoint is tied to the service worker on the original origin.
                copy.execute('DELETE FROM mention_push_devices')
                copy.execute('DELETE FROM local_sessions')
                copy.execute('DELETE FROM local_auth_tokens')
            copy.commit()
            files = {}
            for (marker,) in copy.execute("SELECT id FROM settings WHERE id GLOB 'bot-wrap-v1/*'"):
                fingerprint = marker.split('/',1)[1]
                if not re.fullmatch(r'[0-9a-f]{64}', fingerprint):
                    raise ValueError('Invalid bot key reference')
                locator = '-'.join([fingerprint[:8],fingerprint[8:12],'0'+fingerprint[13:16],fingerprint[16:20],fingerprint[20:32]])
                files['files/735fef69-9045-0000-8000-19c519f180ac/'+locator] = ('bot-key',32,fingerprint)
            for kind,key,size,checksum in copy.execute(
                """SELECT 'chat',object_key,size,digest FROM chat_files
                   UNION ALL SELECT 'board',object_key,size,NULL FROM board_uploads WHERE object_key IS NOT NULL
                   UNION ALL SELECT 'voice',object_key,size,digest FROM direct_voice_notes
                   UNION ALL SELECT 'support',object_key,size,digest FROM support_reports WHERE object_key IS NOT NULL"""):
                if key in files or not OBJECT_KEY.fullmatch(key) or (kind in ('board','support')) != key.startswith('files/'):
                    raise ValueError('Invalid or duplicate attachment reference')
                if kind in ('voice','support') and not re.fullmatch(r'[0-9a-f]{64}',checksum or ''):
                    raise ValueError('Invalid private attachment checksum')
                files[key] = (kind,size,checksum)
            for (key,) in copy.execute('SELECT object_key FROM voice_object_cleanup'):
                if not OBJECT_KEY.fullmatch(key) or key in files:
                    raise ValueError('Invalid pending private attachment deletion')
        target = dest/'objects'
        target.mkdir(mode=0o700)
        count = 0
        voice_versions = []
        for entry in objects.rglob('*'):
            mode = entry.lstat().st_mode
            if stat.S_ISDIR(mode):
                continue
            key = entry.relative_to(objects).as_posix()
            if not stat.S_ISREG(mode) or not OBJECT_KEY.fullmatch(key):
                raise ValueError('Unexpected object type or name in the export')
            out = target/key
            out.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(entry,out)
            copied = digest(out)
            if digest(entry) != copied:
                raise ValueError('Object changed during restore')
            metadata = files.pop(key,None)
            if metadata:
                kind,size,checksum = metadata
                info = out.stat()
                if size != info.st_size or checksum and checksum != copied:
                    raise ValueError('Stored attachment differs from its database reference')
                if kind == 'voice':
                    # localBucket pins the open file's inode, nanosecond mtime and size.
                    version = f'{info.st_ino}-{info.st_mtime_ns}-{info.st_size}'
                    voice_versions.append((version,version,key))
            count += 1
        if files:
            raise ValueError(f'Missing {len(files)} referenced attachments')
        if voice_versions:
            with closing(sqlite3.connect(dest/'desk.sqlite')) as copy:
                copy.executemany('UPDATE direct_voice_notes SET object_version=?,etag=? WHERE object_key=?',voice_versions)
                copy.commit()
        (dest/'restore-complete').write_text('ok\n')
        print(f'Restored {len(migrations)} migrations and verified {count} objects.')
    except BaseException:
        shutil.rmtree(dest)
        raise


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('sqlite_backup',type=Path)
    parser.add_argument('r2_export',type=Path)
    parser.add_argument('new_directory',type=Path)
    parser.add_argument('--new-origin', action='store_true', help='Reset sessions, one-time auth links and push subscriptions only in the destination copy')
    args = parser.parse_args()
    os.umask(0o077)
    restore(args.sqlite_backup,args.r2_export,args.new_directory,args.new_origin)
