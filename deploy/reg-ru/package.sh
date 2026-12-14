#!/bin/bash
set -euo pipefail

if (( $# != 1 )); then
  echo 'Usage: bash deploy/reg-ru/package.sh /path/to/Okta-Desk-REG-RU.tar.gz' >&2
  exit 2
fi

target=$(realpath -m -- "$1")
cd "$(git rev-parse --show-toplevel)"
if [[ ! -f dist/server/index.js ]]; then
  echo 'Run npm run release:check before packaging.' >&2
  exit 1
fi

# Package the verified bundle and named source files. Runtime configuration and staff data live outside this list.
files=(package.json agents.md project.md android/release.json ios/release.json
  scripts/local-db.mjs scripts/local-bucket.mjs scripts/staff-sheet-sync.md
  docs/schedule-publication.md docs/review-2026-11-27.md
  deploy/reg-ru/README.md deploy/reg-ru/nginx-http.conf.example deploy/reg-ru/nginx.conf.example deploy/reg-ru/okta-desk.service
  deploy/reg-ru/restore.py deploy/reg-ru/init-owner.py deploy/reg-ru/stage.py deploy/reg-ru/update-web.py deploy/reg-ru/publish-https.py
  deploy/reg-ru/owner-ai/service.mjs deploy/reg-ru/owner-ai/client.mjs deploy/reg-ru/owner-ai/protocol.mjs deploy/reg-ru/owner-ai/install-queue.py deploy/reg-ru/owner-ai/queue.sha256 deploy/reg-ru/owner-ai/setup-wsl.sh deploy/reg-ru/owner-ai/README.md deploy/reg-ru/owner-ai/okta-owner-ai.service deploy/reg-ru/retention.mjs deploy/reg-ru/server.mjs deploy/reg-ru/migrate-staff-desk.py)
git ls-files --error-unmatch -- "${files[@]}" >/dev/null
[[ -f drizzle/meta/_journal.json ]]
# A portable operator can be extracted from the delivered kit without replacing the running application.
python3 - <<'PY'
import io
import os
import tempfile
import zipfile
from pathlib import Path

source = Path('deploy/reg-ru')
destination = Path('dist/reg-ru/okta-https.zip')
buffer = io.BytesIO()
with zipfile.ZipFile(buffer, 'w') as bundle:
    for src, name in [('publish-https.py', '__main__.py'), ('nginx-http.conf.example', 'nginx-http.conf.example'),
                      ('nginx.conf.example', 'nginx.conf.example')]:
        info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
        info.external_attr = 0o100644 << 16
        bundle.writestr(info, (source / src).read_bytes(), compress_type=zipfile.ZIP_DEFLATED)
with tempfile.NamedTemporaryFile(dir=destination.parent, delete=False) as output:
    temp = Path(output.name)
    output.write(buffer.getvalue())
try:
    os.replace(temp, destination)
finally:
    temp.unlink(missing_ok=True)
PY
python3 deploy/reg-ru/publisher/build.py dist/reg-ru/okta-publisher.pyz
epoch=$(git log -1 --format=%ct)
archive=$(mktemp --tmpdir="$(dirname -- "$target")" .okta-desk-release.XXXXXXXX)
trap 'rm -f -- "$archive"' EXIT
{
  printf '%s\0' dist/server/index.js dist/client/desk-version.json dist/reg-ru/fresh.mjs dist/reg-ru/s3.mjs dist/reg-ru/okta-https.zip dist/reg-ru/okta-publisher.pyz "${files[@]}"
  git ls-files -z -- 'drizzle/*.sql' 'drizzle/meta/*.json'
} | LC_ALL=C sort -z | tar --format=gnu --mtime="@$epoch" --owner=0 --group=0 \
    --mode=0644 --null --verbatim-files-from -T - -cf - | gzip -n > "$archive"
# An existing release must never be overwritten or briefly exposed as a partial download.
ln -- "$archive" "$target"
