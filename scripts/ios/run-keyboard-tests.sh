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

# A screenshot request can time out inside XCTest while Safari and the form are
# still operational. Recover only a suite where that infrastructure issue was
# the sole failure, then run the complete registration scenario again. No
# assertion is skipped: the retry must capture and verify all three viewports.
if (( status != 0 )) &&
   grep -Fq 'Failed to get screenshot: Timed out while requesting screenshot.' "$log" &&
   grep -Fq "testRegistrationWithSystemKeyboard]' failed" "$log" &&
   grep -Fq 'Executed 5 tests, with 1 failure (0 unexpected)' "$log" &&
   [[ $(grep -Ec 'Test Case .* passed \(' "$log") == 4 ]] &&
   [[ $(grep -Ec 'Test Case .* failed \(' "$log") == 1 ]]; then
  echo 'XCTest screenshot service timed out once. The other four tests passed; restarting the simulator and rerunning registration completely.'
  grep -E 'Test Case .* passed \(' "$log"
  mv "$log" "$output/keyboard-before-screenshot-retry.log"
  if [[ -d "$bundle" ]]; then mv "$bundle" "$output/keyboard-before-screenshot-retry.xcresult"; fi
  xcrun simctl shutdown "$udid"
  xcrun simctl bootstatus "$udid" -b
  status=0
  "${xcode[@]}" test-without-building \
    -only-testing:KeyboardTests/KeyboardTests/testRegistrationWithSystemKeyboard \
    2>&1 | tee "$log" || status=$?
fi

# Xcode 26.3 can stop receiving animation notifications after the native Hide
# keyboard tap even though Safari keeps both drafts and the other scenarios pass.
# Retry only that isolated infrastructure signature. The old partial viewport
# evidence is set aside: a fresh registration must capture and verify all three
# phases, including a real keyboard dismissal, without weakening any assertion.
if (( status != 0 )) &&
   grep -Fq 'The system keyboard did not dismiss after Hide Keyboard.' "$log" &&
   grep -Fq 'App animations complete notification not received' "$log" &&
   grep -Fq "testRegistrationWithSystemKeyboard]' failed" "$log" &&
   grep -Fq 'Executed 5 tests, with 1 failure (0 unexpected)' "$log" &&
   [[ $(grep -Ec 'Test Case .* passed \(' "$log") == 4 ]] &&
   [[ $(grep -Ec 'Test Case .* failed \(' "$log") == 1 ]]; then
  echo 'XCTest did not observe the native keyboard dismissal. The other four tests passed; restarting the simulator and rerunning registration completely with fresh viewport evidence.'
  grep -E 'Test Case .* passed \(' "$log"
  mv "$log" "$output/keyboard-before-keyboard-retry.log"
  if [[ -d "$bundle" ]]; then mv "$bundle" "$output/keyboard-before-keyboard-retry.xcresult"; fi
  if [[ -f "$output/geometry.jsonl" ]]; then
    mv "$output/geometry.jsonl" "$output/geometry-before-keyboard-retry.jsonl"
  fi
  : > "$output/geometry.jsonl"
  xcrun simctl shutdown "$udid"
  xcrun simctl bootstatus "$udid" -b
  status=0
  "${xcode[@]}" test-without-building \
    -only-testing:KeyboardTests/KeyboardTests/testRegistrationWithSystemKeyboard \
    2>&1 | tee "$log" || status=$?
fi

viewport_status=0
python3 scripts/ios/viewport-server.py verify "$output/geometry.jsonl" "$log" || viewport_status=$?
if (( status != 0 )); then exit "$status"; fi
exit "$viewport_status"
