import test from 'node:test';
import {execFileSync} from 'node:child_process';
test('Mobile installer permissions and old generated input pins stay isolated',()=>{
 execFileSync('python3',['tests/mobile_installer_policy.py'],{stdio:'pipe'});
});
