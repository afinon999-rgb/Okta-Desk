#!/usr/bin/env bash
# TEMPORARY DIAGNOSTIC BRANCH ONLY: no retries of a failed first tap.
set -euo pipefail
udid=${OKTA_IOS_SIMULATOR_UDID:?}
output=${RUNNER_TEMP:?}
log="$output/keyboard-xcode.log"
status=0
xcodebuild -project "$output/keyboard-test/Keyboard.xcodeproj" -scheme Keyboard \
  -destination "platform=iOS Simulator,id=$udid" -parallel-testing-enabled NO \
  -derivedDataPath "$output/keyboard-derived" -resultBundlePath "$output/keyboard.xcresult" \
  -only-testing:KeyboardTests/KeyboardTests test 2>&1 | tee "$log" || status=$?
# Export even successful evidence into the Actions log; the existing workflow
# uploads XCTest screenshots only on failure. No workflow/permissions changes.
python3 - "$log" <<'PY'
from pathlib import Path
import sys
lines=Path(sys.argv[1]).read_text().splitlines()
for line in lines:
    if 'OKTA_HOME_' in line:print(line)
PY
if (( status != 0 )); then exit "$status"; fi
# A successful process is insufficient if the intended tests never ran.
grep -Fq 'OKTA_HOME_SAFARI_PASS chat' "$log"
grep -Fq 'OKTA_HOME_SAFARI_PASS profile' "$log"
if grep -Fq 'OKTA_HOME_STANDALONE_PASS chat' "$log" && grep -Fq 'OKTA_HOME_STANDALONE_PASS profile' "$log"; then
  echo 'OKTA_HOME_RESULT PASS: Safari and actual Home-screen standalone'
elif grep -Fq 'OKTA_HOME_BLOCKED' "$log"; then
  echo 'OKTA_HOME_RESULT BLOCKED: Safari passed; actual Home-screen coverage unavailable'
  # Keep a blocked diagnostic distinguishable from a successful verification and
  # trigger the existing workflow to export screenshots/xcresult attachments.
  exit 2
else
  echo 'OKTA_HOME_RESULT ERROR: required standalone evidence missing'
  exit 3
fi
