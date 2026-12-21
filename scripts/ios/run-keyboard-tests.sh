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
  -only-testing:KeyboardTests/KeyboardTests/testCFirstStandaloneChat \
  -only-testing:KeyboardTests/KeyboardTests/testDFirstStandaloneProfile test 2>&1 | tee "$log" || status=$?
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
# Attempt 2 runs only the two new standalone tests. The two Safari controls
# passed on 58561e2 and are neither rerun nor counted in this result.
passed=0
for target in chat profile; do
  if grep -Fq "OKTA_HOME_STANDALONE_PASS $target" "$log"; then passed=$((passed+1)); fi
done
if (( passed == 2 )); then
  echo 'OKTA_HOME_RESULT STANDALONE_ONLY_PASS 2/2: actual Home-screen standalone; Safari controls not rerun'
elif grep -Fq 'OKTA_HOME_BLOCKED' "$log"; then
  echo "OKTA_HOME_RESULT STANDALONE_ONLY_BLOCKED ${passed}/2 passed: actual Home-screen coverage unavailable; Safari controls not rerun"
  # Keep a blocked diagnostic distinguishable from a successful verification and
  # trigger the existing workflow to export screenshots/xcresult attachments.
  exit 2
else
  echo 'OKTA_HOME_RESULT ERROR: required standalone evidence missing'
  exit 3
fi
