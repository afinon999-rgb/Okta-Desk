import test from 'node:test';
import {execFileSync} from 'node:child_process';
test('Mobile20 immediately hands off verified APK, handles permission return once and preserves generated inputs 12–19',()=>{
 execFileSync('python3',['-B','tests/mobile_installer20.py'],{stdio:'pipe'});
});
