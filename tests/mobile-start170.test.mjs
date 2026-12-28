import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('Chromium and WebKit keep the launch screen and full support replies in both formats',()=>{
  const path=file=>fileURLToPath(new URL(file,import.meta.url));
  console.log(execFileSync('python3',[path('./mobile-start170.py'),path('../dist/client/')],{encoding:'utf8'}).trim());
});
