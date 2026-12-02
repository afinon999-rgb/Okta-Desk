import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('release gate rejects incomplete scans, unreviewed permissions, debug builds and stale signatures', () => {
  const checks = fileURLToPath(new URL('./android/release-gate.py', import.meta.url));
  execFileSync('python3', ['-B', checks], {stdio: 'pipe'});
});
