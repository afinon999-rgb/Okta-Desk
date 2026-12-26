import test from 'node:test';
import {execFileSync} from 'node:child_process';
test('Mobile20/21 hand off verified APK once, retain Mobile19→21 behavior and generated inputs 12–19',()=>{
 execFileSync('python3',['-B','tests/mobile_installer20.py'],{stdio:'pipe'});
});
