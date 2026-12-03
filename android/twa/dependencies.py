"""Prepare the checked TWA code and strings from pinned Maven artifacts."""
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import time
from email.utils import parsedate_to_datetime
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import urlopen
from zipfile import ZipFile
from xml.sax.saxutils import escape

DIRECTORY = Path(__file__).resolve().parent
TRUSTED_HOSTS = {'dl.google.com', 'repo.maven.apache.org'}
MAX_ARTIFACT = 10 * 1024 * 1024


def download(url, name):
    for attempt in range(3):
        try:
            with urlopen(url, timeout=40) as response:
                if urlsplit(response.url).scheme != 'https' or urlsplit(response.url).hostname not in TRUSTED_HOSTS:
                    raise ValueError('Unexpected redirect downloading '+name)
                return response.read(MAX_ARTIFACT + 1)
        except HTTPError as error:
            if error.code != 429 or attempt == 2:
                raise
            delay = 15 * (attempt + 1)
            retry_after = error.headers.get('Retry-After')
            if retry_after:
                delay = int(retry_after) if retry_after.isdecimal() else parsedate_to_datetime(retry_after).timestamp() - time.time()
            if delay > 180:
                raise
            error.close()
            print(f'{name}: HTTP 429; waiting {max(1, delay):.0f}s', file=sys.stderr)
            time.sleep(max(1, delay))


def artifact(url, expected, cache):
    name = Path(urlsplit(url).path).name
    if urlsplit(url).scheme != 'https' or urlsplit(url).hostname not in TRUSTED_HOSTS:
        raise ValueError('Unexpected Maven host: '+name)
    cache.mkdir(parents=True, exist_ok=True)
    path = cache / (expected+'-'+name)
    if path.is_file():
        if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
            raise ValueError('Cached Maven input failed integrity check: '+name)
        return path
    data = download(url, name)
    if len(data) > MAX_ARTIFACT or hashlib.sha256(data).hexdigest() != expected:
        raise ValueError('Maven input failed integrity check: '+name)
    # Concurrent release/rebuild jobs can populate the same cache safely.
    with tempfile.NamedTemporaryFile(dir=cache, delete=False) as output:
        tmp = Path(output.name)
        try:
            output.write(data)
            output.flush()
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)
    return path


def prepare(work, cache):
    deps = work/'dependencies'
    deps.mkdir(parents=True, exist_ok=True)
    notice = (DIRECTORY/'NOTICE.txt').read_text() + '\n\n' + (DIRECTORY/'LICENSE.txt').read_text()
    xml = work/'res'/'xml'
    xml.mkdir(parents=True,exist_ok=True)
    (xml/'twa_license.xml').write_text('<licenses><notice>' + escape(notice) + '</notice></licenses>')
    for library in json.loads((DIRECTORY/'libraries.lock.json').read_text()):
        url = library['url']
        name = Path(urlsplit(url).path).name
        package = artifact(url, library['sha256'], cache)
        if name.endswith('.jar'):
            (deps/name).symlink_to(package.resolve())
            continue
        with ZipFile(package) as archive:
            (deps/(Path(name).stem+'.jar')).write_bytes(archive.read('classes.jar'))
            if name.startswith('androidbrowserhelper-'):
                # The fallback UI only needs strings. No other library components are exported.
                for locale in ('values','values-ru'):
                    values = work/'res'/locale
                    values.mkdir(parents=True, exist_ok=True)
                    (values/'twa_strings.xml').write_bytes(archive.read(f'res/{locale}/{locale}.xml'))


if __name__ == '__main__':
    if len(sys.argv) != 3:
        raise SystemExit('Usage: dependencies.py BUILD_DIRECTORY MAVEN_CACHE')
    prepare(Path(sys.argv[1]), Path(sys.argv[2]))
