"""Build checked unmodified 17/18 and a separate, disposable instrumentation APK."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import urllib.parse
import zipfile

SOURCE = '9c7476ad75a331e5192f18f2f703177e6afa91ce'
DIGESTS = {17: '481097c60b1661af2ea31e258e61a27dfb58b5548792ca0afef30ffdb2dfce68',
           18: '79de0bae4693375d9486f6a0e1b5a0653abf29e076e32fd581574ed58fcff989'}
HERE = Path(__file__).resolve().parent


def run(args, **kwargs):
    return subprocess.check_output([str(arg) for arg in args], **kwargs).decode().strip()


def normalize(raw, destination, tools):
    # Same ZIP canonicalization as the reviewed signer tools/mobile.py normalize.
    # No payload bytes change. The supplied unsigned hashes refer to this container.
    canonical = raw.with_suffix('.canonical.zip')
    with zipfile.ZipFile(raw) as before, zipfile.ZipFile(canonical, 'w') as after:
        members = before.infolist()
        assert len({item.filename for item in members}) == len(members)
        assert sum(item.file_size for item in members) <= 24 * 1024 * 1024 * 5
        for original in sorted(members, key=lambda item: item.filename):
            assert not original.filename.upper().startswith('META-INF/')
            assert original.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
            entry = zipfile.ZipInfo(original.filename, (2000, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            after.writestr(entry, before.read(original), compress_type=original.compress_type, compresslevel=9)
    run([tools / 'zipalign', '-f', '-p', '4', canonical, destination])
    run([tools / 'zipalign', '-c', '-p', '4', destination])
    assert destination.stat().st_size <= 24 * 1024 * 1024
    with zipfile.ZipFile(raw) as before, zipfile.ZipFile(destination) as after:
        assert set(before.namelist()) == set(after.namelist())
        assert all(before.read(name) == after.read(name) for name in before.namelist())


def check_cache(source):
    cache = Path(os.environ['DESK_ANDROID_MAVEN_CACHE']).resolve()
    # Fail before any build on a cache miss. Build scripts will only read these files.
    for lock in ['android/twa/libraries.lock.json', 'android/mobile/push/libraries.lock.json']:
        for item in json.loads((source / lock).read_text()):
            name = Path(urllib.parse.urlsplit(item['url']).path).name
            path = cache / (item['sha256'] + '-' + name)
            assert path.is_file() and hashlib.sha256(path.read_bytes()).hexdigest() == item['sha256'], name


def prepare(source, work):
    assert run(['git', '-C', source, 'rev-parse', 'HEAD']) == SOURCE
    assert not run(['git', '-C', source, 'status', '--porcelain', '--untracked-files=no'])
    check_cache(source)
    tools = Path(os.environ['ANDROID_BUILD_TOOLS_DIR'])
    platform = Path(os.environ.get('ANDROID_PLATFORM', str(Path(os.environ.get('ANDROID_HOME', '/nonexistent')) / 'platforms/android-35'))) / 'android.jar'
    work.mkdir(parents=True, exist_ok=True)
    for code, version in [(17, '2.0.5'), (18, '2.0.6')]:
        apk = work / f'{code}-unsigned.apk'
        subprocess.run(['python3', str(source / 'android/mobile/build.py'), '--version-name', version,
                        '--version-code', str(code), str(work / f'{code}-raw.apk')], check=True)
        print(f'Raw {code} SHA-256: ' + hashlib.sha256((work / f'{code}-raw.apk').read_bytes()).hexdigest())
        normalize(work / f'{code}-raw.apk', apk, tools)
        assert hashlib.sha256(apk.read_bytes()).hexdigest() == DIGESTS[code], f'Unsigned {code} differs'
        if code == 18:
            with zipfile.ZipFile(apk) as archive:
                inspection = work / 'inspection.dex'
                inspection.write_bytes(archive.read('classes.dex'))
            listing = run([tools / 'dexdump', inspection])
            descriptor = "Class descriptor  : 'Lru/oktabrew/desk/mobile/DeskPushClient;'"
            start = listing.index(descriptor)
            end = listing.find('Class #', start)
            import re
            assert re.search(r"name\s*: 'show'\s+type\s*: '\(Landroid/content/Context;Ljava/lang/String;Lorg/json/JSONObject;\)Z'\s+access\s*: 0x000a \(PRIVATE STATIC\)", listing[start:end])
            inspection.unlink()
        assert f"versionCode='{code}' versionName='{version}'" in run([tools / 'aapt2', 'dump', 'badging', apk])
    build_probe(tools, platform, work)
    print('Exact unsigned 17/18 and instrumentation compilation verified.')


def build_probe(tools, platform, work):
    generated, classes, dex = [work / name for name in ['generated', 'classes', 'dex']]
    for directory in [generated, classes, dex]: directory.mkdir(exist_ok=True)
    base = work / 'probe-unsigned.apk'
    run([tools / 'aapt2', 'link', '-I', platform, '--manifest', HERE / 'AndroidManifest.xml', '--java', generated, '-o', base])
    run(['java', '-m', 'jdk.compiler/com.sun.tools.javac.Main', '-source', '8', '-target', '8', '-Xlint:-options', '-bootclasspath', platform,
         '-d', classes, HERE / 'SystemUiProbe.java'])
    jar = work / 'probe.jar'
    with zipfile.ZipFile(jar, 'w') as archive:
        for path in classes.rglob('*.class'): archive.write(path, path.relative_to(classes))
    run(['java', '-cp', tools / 'lib/d8.jar', 'com.android.tools.r8.D8', '--min-api', '23', '--lib', platform, '--output', dex, jar])
    with zipfile.ZipFile(base, 'a', compression=zipfile.ZIP_STORED) as archive:
        archive.write(dex / 'classes.dex', 'classes.dex')
    run([tools / 'zipalign', '-f', '-p', '4', base, work / 'probe-aligned.apk'])
    run([tools / 'zipalign', '-c', '-p', '4', work / 'probe-aligned.apk'])


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('source', type=Path)
    parser.add_argument('work', type=Path)
    args = parser.parse_args()
    prepare(args.source.resolve(), args.work.resolve())
