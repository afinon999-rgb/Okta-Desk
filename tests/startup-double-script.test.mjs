import test from 'node:test';
import {execFileSync} from 'node:child_process';
test('double blocked external scripts keep a usable neutral startup screen in Chromium and WebKit',()=>{
 console.log(execFileSync('python3',[new URL('./startup-double-script-browser.py',import.meta.url).pathname],{encoding:'utf8'}).trim());
});
