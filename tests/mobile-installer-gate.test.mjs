import test from 'node:test';
import {execFileSync} from 'node:child_process';
test('Mobile 15 native gate preserves a tap and binds it to the approved release and session',()=>{
 execFileSync('python3',['tests/mobile_installer_gate.py'],{stdio:'pipe'});
});
