import test from 'node:test';
import {execFileSync} from 'node:child_process';
test('Mobile installer settings checkpoint restores only one recent owned file',()=>{
 execFileSync('python3',['tests/mobile_installer_checkpoint.py'],{stdio:'pipe'});
});
