import test from 'node:test';
import {execFileSync} from 'node:child_process';
test('old WebView fallback preserves session, manual retry and draft gate',()=>{
 execFileSync('python3',['tests/mobile_web_release.py'],{stdio:'pipe'});
});
