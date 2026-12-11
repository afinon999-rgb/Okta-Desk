#!/usr/bin/env bash
set -euo pipefail

udid=${OKTA_IOS_SIMULATOR_UDID:?}
output=${RUNNER_TEMP:?}
bundle="$output/keyboard.xcresult"
log="$output/keyboard-xcode.log"
xcode=(xcodebuild -project "$output/keyboard-test/Keyboard.xcodeproj" -scheme Keyboard
  -destination "platform=iOS Simulator,id=$udid" -parallel-testing-enabled NO
  -derivedDataPath "$output/keyboard-derived" -resultBundlePath "$bundle")

# Check the single scenario that never opened Safari in the full run.
"${xcode[@]}" test -only-testing:KeyboardTests/KeyboardTests/testSectionTabsSwipeBothDirections 2>&1 | tee "$log"
grep -Eq 'Test Case .*testSectionTabsSwipeBothDirections.* passed \(' "$log"
grep -Eq 'Executed 1 test, with 0 failures' "$log"
