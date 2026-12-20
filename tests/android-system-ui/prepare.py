"""Compile an SDK-only probe with the exact, unmodified Mobile 19 dialog."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import urllib.parse
import zipfile
import xml.etree.ElementTree as ET

SOURCE = 'd177fde16669c6f9c1098d94155d4965384353c8'
DIALOG_SHA256 = '0e0fba997bc1fa3e82fdbfc43b95a9874f0ea2f95097576b9ba322dff1b7fad0'
ACTIVITY_SHA256 = '3ee2ea1104faf14097a45fde182809148b8c5ac6eb0bc5bf484ca9002a15440a'
HERE = Path(__file__).resolve().parent


def run(args):
    return subprocess.check_output([str(arg) for arg in args]).decode().strip()


def check_cache(source):
    cache = Path(os.environ['DESK_ANDROID_MAVEN_CACHE']).resolve()
    for lock in ['android/twa/libraries.lock.json', 'android/mobile/push/libraries.lock.json']:
        for item in json.loads((source / lock).read_text()):
            name = Path(urllib.parse.urlsplit(item['url']).path).name
            path = cache / (item['sha256'] + '-' + name)
            assert path.is_file() and hashlib.sha256(path.read_bytes()).hexdigest() == item['sha256'], name


def strings(activity):
    # Extract the real DeskPushActivity literals. Fail closed if its call shape changes.
    literal = lambda text: json.loads('"' + text + '"')
    one = lambda pattern: literal(re.search(pattern, activity).group(1))
    consent = re.search(r'"(Подключить уведомления[^"\n]*)" \+ account \+ "([^"\n]*)"', activity)
    assert consent
    return {
        'TITLE': one(r'card\("([^"\n]+)",\s*\n\s*"Подключить уведомления'),
        'CONSENT': literal(consent[1]) + 'Синтетический аккаунт' + literal(consent[2]),
        'CONNECT': one(r'"([^"\n]+)", this::allowNotifications'),
        'CANCEL': one(r'this::allowNotifications, "([^"\n]+)"'),
        'LOADING': one(r'loading\("(Подключаем уведомления[^"\n]*)"'),
        'CLOSE': one(r'loading\("Подключаем уведомления[^"\n]*", "([^"\n]+)"'),
        'ERROR': one(r': "(Телефон пока[^"\n]*)"'),
        'DONE': one(r'card\("Уведомления Okta-Desk", message, "([^"\n]+)"'),
    }


def prepare(source, work):
    assert run(['git', '-C', source, 'rev-parse', 'HEAD']) == SOURCE
    assert not run(['git', '-C', source, 'status', '--porcelain', '--untracked-files=no'])
    dialog = (source / 'android/mobile/push19/DeskPushDialog.java').read_bytes()
    activity = (source / 'android/mobile/push19/DeskPushActivity.java').read_bytes()
    assert hashlib.sha256(dialog).hexdigest() == DIALOG_SHA256
    assert hashlib.sha256(activity).hexdigest() == ACTIVITY_SHA256
    manifest = ET.parse(HERE / 'AndroidManifest.xml').getroot()
    assert not manifest.findall('uses-permission')
    assert not manifest.findall('uses-permission-sdk-23')
    tools = Path(os.environ['ANDROID_BUILD_TOOLS_DIR'])
    platform = Path(os.environ['ANDROID_PLATFORM']) / 'android.jar'
    work.mkdir(parents=True, exist_ok=True)
    values = strings(activity.decode())
    (work / 'strings.json').write_text(json.dumps(values, ensure_ascii=False))
    (work / 'DeskPushDialog.java').write_bytes(dialog)
    constants = 'package ru.oktabrew.desk.mobile; final class ProbeStrings {\n' + ''.join(
        'static final String ' + key + '=' + json.dumps(value, ensure_ascii=False) + ';\n' for key, value in values.items()) + '}\n'
    (work / 'ProbeStrings.java').write_text(constants)
    classes, dex = work / 'classes', work / 'dex'
    classes.mkdir(exist_ok=True)
    dex.mkdir(exist_ok=True)
    base, aligned = work / 'probe-unsigned.apk', work / 'probe-aligned.apk'
    run([tools / 'aapt2', 'link', '-I', platform, '--manifest', HERE / 'AndroidManifest.xml', '-o', base])
    run(['java', '-m', 'jdk.compiler/com.sun.tools.javac.Main', '-source', '8', '-target', '8', '-Xlint:-options',
         '-bootclasspath', str(platform) + os.pathsep + str(tools / 'core-lambda-stubs.jar'), '-d', classes, HERE / 'DialogProbe.java', work / 'DeskPushDialog.java', work / 'ProbeStrings.java'])
    jar = work / 'probe.jar'
    with zipfile.ZipFile(jar, 'w') as archive:
        for file in sorted(classes.rglob('*.class')):
            archive.write(file, file.relative_to(classes))
    run(['java', '-cp', tools / 'lib/d8.jar', 'com.android.tools.r8.D8', '--min-api', '23', '--lib', platform, '--output', dex, jar])
    with zipfile.ZipFile(base, 'a', compression=zipfile.ZIP_STORED) as archive:
        archive.write(dex / 'classes.dex', 'classes.dex')
    run([tools / 'zipalign', '-f', '-p', '4', base, aligned])
    run([tools / 'zipalign', '-c', '-p', '4', aligned])
    assert 'uses-permission:' not in run([tools / 'aapt2', 'dump', 'badging', aligned])
    print('SDK-only probe compiled; source pins, original dialog bytes and zero permissions verified.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('source', type=Path)
    parser.add_argument('work', type=Path)
    args = parser.parse_args()
    prepare(args.source.resolve(), args.work.resolve())
