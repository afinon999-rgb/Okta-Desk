#!/bin/bash
# The cache holds only official database files and, when needed, the CDN's next permitted check.
set -euo pipefail
export LC_ALL=C TZ=UTC
state="$RUNNER_TEMP/clam-state"
mkdir -p "$state" "$CLAMAV_DB_DIR"
if [[ -s "$state/retry-after" && $(date +%s) -le $(date -d "$(cat "$state/retry-after")" +%s) ]]; then
  echo "FreshClam CDN: следующий запрос после $(cat "$state/retry-after") UTC." >&2
  exit 1
fi

shopt -s nullglob
previous=("$state"/*.cvd "$state"/*.cld "$state"/*-*.cvd.sign)
if (( ${#previous[@]} )); then cp -- "${previous[@]}" "$CLAMAV_DB_DIR/"; fi
cat > "$RUNNER_TEMP/freshclam.conf" <<EOF
DatabaseDirectory $CLAMAV_DB_DIR
DatabaseOwner $(id -un)
DatabaseMirror database.clamav.net
CVDCertsDirectory $CVD_CERTS_DIR
MaxAttempts 1
EOF
log="$RUNNER_TEMP/freshclam.log"
status=0
freshclam --config-file="$RUNNER_TEMP/freshclam.conf" 2>&1 | tee "$log" || status=$?
deadline=$(sed -nE 's/.*[Cc]ool-down until after: ([0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}).*/\1/p' "$log" | tail -1)
if [[ -n "$deadline" ]]; then
  date -d "$deadline" '+%F %T' > "$state/retry-after"
  echo 'save=true' >> "$GITHUB_OUTPUT"
  exit 1
fi
(( status == 0 )) || exit "$status"
# An authentic database can seed the next incremental update even after its release window expires.
current=()
for name in main bytecode daily; do
  databases=("$CLAMAV_DB_DIR"/"$name".c[vl]d)
  if (( ${#databases[@]} != 1 )); then
    echo "Expected exactly one official $name database." >&2
    exit 1
  fi
  database=${databases[0]}
  report=$(sigtool --info "$database")
  grep -Fxq 'Verification OK.' <<< "$report"
  version=$(sed -nE 's/^Version: ([0-9]+)$/\1/p' <<< "$report")
  built=$(sed -n 's/^Build time: //p' <<< "$report")
  [[ $version =~ ^[0-9]+$ && -n "$built" ]]
  echo "ClamAV $name: version $version, built $built"
  current+=("$database")
  signature="$CLAMAV_DB_DIR/$name-$version.cvd.sign"
  if [[ $database == *.cvd && -f "$signature" ]]; then
    sigtool --verify "$database" --cvdcertsdir "$CVD_CERTS_DIR"
    current+=("$signature")
  fi
done
# A new immutable cache entry is only needed if the official files or cooldown changed.
changed=false
if (( ${#previous[@]} != ${#current[@]} )) || [[ -f "$state/retry-after" ]]; then changed=true; fi
for file in "${current[@]}"; do
  if ! cmp -s "$file" "$state/${file##*/}"; then changed=true; break; fi
done
if [[ $changed == true ]]; then
  rm -f -- "${previous[@]}" "$state/retry-after"
  cp -- "${current[@]}" "$state/"
  echo 'save=true' >> "$GITHUB_OUTPUT"
fi

# The same mandatory release gate runs after the verified input cache is prepared.
python3 -c "import runpy; runpy.run_path('scripts/verify-android-release.py')['databases']()"
