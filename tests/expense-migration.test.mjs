import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('the REG.RU expense migration can finish an interrupted handoff without replacing its backup', () => {
  execFileSync('python3', [fileURLToPath(new URL('./expense_migration.py', import.meta.url))]);
});
