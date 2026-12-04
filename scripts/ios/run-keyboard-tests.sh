#!/usr/bin/env bash
set -euo pipefail

udid=${OKTA_IOS_SIMULATOR_UDID:?}
output=${RUNNER_TEMP:?}
bundle="$output/keyboard.xcresult"
log="$output/keyboard-xcode.log"
xcode=(xcodebuild -project "$output/keyboard-test/Keyboard.xcodeproj" -scheme Keyboard
  -destination "platform=iOS Simulator,id=$udid" -parallel-testing-enabled NO
  -derivedDataPath "$output/keyboard-derived" -resultBundlePath "$bundle")

status=0
"${xcode[@]}" test 2>&1 | tee "$log" || status=$?
# Apple occasionally fails to start the accessibility daemon before the first
# test. Restart the simulator once in that case, using the same compiled tests.
if (( status != 0 )) &&
   grep -Fq 'The test runner failed to initialize for UI testing' "$log" &&
   grep -Fq 'Timed out waiting for AX loaded notification' "$log" &&
   ! grep -Eq 'Test Case .* (started\.|passed \(|failed \()|Executed [1-9][0-9]* tests?' "$log"; then
  mv "$log" "$output/keyboard-before-reboot.log"
  if [[ -d "$bundle" ]]; then mv "$bundle" "$output/keyboard-before-reboot.xcresult"; fi
  echo 'XCTest did not start any test. Restarting the simulator for its accessibility service.'
  xcrun simctl shutdown "$udid"
  xcrun simctl bootstatus "$udid" -b
  status=0
  "${xcode[@]}" test-without-building 2>&1 | tee "$log" || status=$?
fi

viewport_status=0
python3 scripts/ios/viewport-server.py verify "$output/geometry.jsonl" "$log" || viewport_status=$?
if (( status != 0 )); then exit "$status"; fi
exit "$viewport_status"
