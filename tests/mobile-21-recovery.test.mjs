import test from 'node:test';
import {execFileSync} from 'node:child_process';
test('Mobile21 actual Java restores bounded private recovery without duplicate presentation',()=>{
 execFileSync('python3',['-B','tests/mobile_push21.py'],{stdio:'pipe'});
});
test('Mobile21 isolated generation preserves 12–20 and installer20, rejects unreviewed retry jobs',()=>{
 execFileSync('python3',['-B','tests/mobile_push21_generation.py'],{stdio:'pipe'});
});
test('Mobile22 keeps a rotated Firebase registration until a current positive acknowledgement',()=>{
 execFileSync('python3',['-B','tests/mobile_push21.py','--rotation'],{stdio:'pipe'});
});
