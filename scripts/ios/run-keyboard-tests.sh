#!/usr/bin/env bash
set -euo pipefail

udid=${OKTA_IOS_SIMULATOR_UDID:?}
output=${RUNNER_TEMP:?}
bundle="$output/keyboard.xcresult"
log="$output/keyboard-xcode.log"
xcode=(xcodebuild -project "$output/keyboard-test/Keyboard.xcodeproj" -scheme Keyboard
  -destination "platform=iOS Simulator,id=$udid" -parallel-testing-enabled NO
  -derivedDataPath "$output/keyboard-derived" -resultBundlePath "$bundle")

"${xcode[@]}" test -only-testing:KeyboardTests/KeyboardTests/testPrivateVideoNotePlaysAndComposerOpens 2>&1 | tee "$log"
