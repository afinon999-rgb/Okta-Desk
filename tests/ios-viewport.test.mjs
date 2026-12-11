import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('Safari screenshots use the latest DOM state at capture even if another tab subsequently resizes the form', t => {
  const dir = mkdtempSync(join(tmpdir(), 'desk-native-viewport-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const report = join(dir, 'geometry.jsonl');
  const log = join(dir, 'native.log');
  const verifier = fileURLToPath(new URL('../scripts/ios/viewport-server.py', import.meta.url));
  const session = 1796166901174;
  function sample(at, focus, height, formBottom = height) {
    const complete = at >= 85000;
    return { session, at, focus, top: 0, cssTop: 0, height, formTop: 0, formBottom,
      emailComplete: at >= 50000, trustedEmailInputs: at >= 50000 ? 1 : 0,
      noteLength: complete ? 5 : 0, complete, trustedNoteInputs: complete ? 5 : 0 };
  }
  const rows = [
    sample(100, '', 1094), sample(50000, 'email', 757), sample(85000, 'note', 757),
    sample(102521, 'note', 1094), sample(103728, 'note', 954.5, 1094),
    sample(103930, 'note', 954.5, 954), sample(119222, 'note', 1094), sample(121632, 'note', 1028),
  ];
  const captures = [['email', 757, 62000], ['note', 757, 95000], ['closed', 954, 113000]];
  writeFileSync(log, captures.map(([phase, height, at]) =>
    `OKTA_PAINT ${phase} top=86.0 height=${height}.0 at=${session + at} native=test`).join('\n'));

  function verify(extra = []) {
    writeFileSync(report, [...rows, ...extra].map(row => JSON.stringify(row)).join('\n'));
    return spawnSync('python3', [verifier, 'verify', report, log], { encoding: 'utf8' });
  }
  const pass = verify();
  assert.equal(pass.status, 0, pass.stderr);

  // A previous good sample and a later recovery must never hide a clipped capture.
  const clipped = verify([sample(112500, 'note', 1028, 954)]);
  assert.notEqual(clipped.status, 0);
  assert.match(clipped.stderr, /Form height clipped at closed screenshot/);

  const wrongFocus = verify([sample(61000, 'note', 757)]);
  assert.notEqual(wrongFocus.status, 0);
  assert.match(wrongFocus.stderr, /Unexpected focus at email screenshot/);

  const partialDraft = verify([{ ...sample(94000, 'note', 757), noteLength: 1, complete: false }]);
  assert.notEqual(partialDraft.status, 0);
  assert.match(partialDraft.stderr, /The typed draft was lost/);

  const untrustedDraft = verify([{ ...sample(112500, 'note', 954), trustedNoteInputs: 0 }]);
  assert.notEqual(untrustedDraft.status, 0);
  assert.match(untrustedDraft.stderr, /The typed draft was lost/);
});

function runKeyboardRunnerFixture(t, animationFailure) {
  const dir = mkdtempSync(join(tmpdir(), 'desk-native-runner-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'bin'), output = join(dir, 'output');
  mkdirSync(bin); mkdirSync(output);
  const executable = (name, source) => {
    const path = join(bin, name);
    writeFileSync(path, source); chmodSync(path, 0o755);
  };
  executable('xcodebuild', `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "$XCODE_CALLS"
if [[ " $* " == *" test-without-building "* ]]; then
  echo "Test Case '-[KeyboardTests.KeyboardTests testRegistrationWithSystemKeyboard]' passed (1.000)"
  echo 'Executed 1 test, with 0 failures (0 unexpected) in 1.000 (1.000) seconds'
  exit 0
fi
${animationFailure ? "echo 'App animations complete notification not received, will attempt to continue.'" : ''}
echo 'The system keyboard did not dismiss after Hide Keyboard.'
echo "Test Case '-[KeyboardTests.KeyboardTests testRegistrationWithSystemKeyboard]' failed (1.000)"
for name in testPrivateVideoNotePlaysAndComposerOpens testSectionTabsSwipeBothDirections testStaffDiaryShowsIconsAndOpensExpenses testSystemLongPressDoesNotOpenSelectionCallout testSystemSwipeControlAfterTappingChatLink testSystemSwipeFromColdChatNotification; do
  echo "Test Case '-[KeyboardTests.KeyboardTests $name]' passed (1.000)"
done
echo 'Executed 7 tests, with 1 failure (0 unexpected) in 6.000 (6.000) seconds'
exit 65
`);
  executable('xcrun', '#!/usr/bin/env bash\nset -euo pipefail\nprintf \'%s\\n\' "$*" >> "$XCRUN_CALLS"\n');
  executable('python3', '#!/usr/bin/env bash\nexit 0\n');
  const xcodeCalls = join(dir, 'xcode.calls'), xcrunCalls = join(dir, 'xcrun.calls');
  writeFileSync(join(output, 'geometry.jsonl'), 'old-partial-evidence\n');
  const runner = fileURLToPath(new URL('../scripts/ios/run-keyboard-tests.sh', import.meta.url));
  const cwd = fileURLToPath(new URL('..', import.meta.url));
  const result = spawnSync('bash', [runner], { cwd, encoding: 'utf8', env: {
    ...process.env, PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: output,
    OKTA_IOS_SIMULATOR_UDID: 'synthetic-simulator', XCODE_CALLS: xcodeCalls, XCRUN_CALLS: xcrunCalls,
  } });
  return { result, output, xcodeCalls, xcrunCalls };
}

test('Safari retries only the isolated native keyboard animation failure with fresh viewport evidence', t => {
  const { result, output, xcodeCalls, xcrunCalls } = runKeyboardRunnerFixture(t, true);
  assert.equal(result.status, 0, result.stderr);
  const calls = readFileSync(xcodeCalls, 'utf8');
  assert.match(calls, / test\n/);
  assert.match(calls, / test-without-building /);
  assert.equal((calls.match(/test-without-building/g) || []).length, 1);
  assert.match(readFileSync(xcrunCalls, 'utf8'), /simctl shutdown synthetic-simulator/);
  assert.match(readFileSync(xcrunCalls, 'utf8'), /simctl bootstatus synthetic-simulator -b/);
  assert.equal(readFileSync(join(output, 'geometry-before-keyboard-retry.jsonl'), 'utf8'), 'old-partial-evidence\n');
  assert.equal(readFileSync(join(output, 'geometry.jsonl'), 'utf8'), '');
  assert.match(readFileSync(join(output, 'keyboard-before-keyboard-retry.log'), 'utf8'), /did not dismiss/);
  assert.match(readFileSync(join(output, 'keyboard-xcode.log'), 'utf8'), /registration.*passed|testRegistrationWithSystemKeyboard.*passed/);
});

test('Safari does not retry an ordinary keyboard scenario failure', t => {
  const { result, output, xcodeCalls } = runKeyboardRunnerFixture(t, false);
  assert.equal(result.status, 65);
  assert.doesNotMatch(readFileSync(xcodeCalls, 'utf8'), /test-without-building/);
  assert.equal(readFileSync(join(output, 'geometry.jsonl'), 'utf8'), 'old-partial-evidence\n');
  assert.equal(existsSync(join(output, 'keyboard-before-keyboard-retry.log')), false);
});
