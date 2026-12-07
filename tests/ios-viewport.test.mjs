import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
