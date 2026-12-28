import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('Chromium and WebKit keep the launch screen and full support replies in both formats',()=>{
  const path=file=>fileURLToPath(new URL(file,import.meta.url));
  console.log(execFileSync('python3',[path('./mobile-start170.py'),path('../dist/client/')],{encoding:'utf8'}).trim());
});

test('visible chat recovers its static assets once, never on a hidden or abandoned page',()=>{
  const script=fileURLToPath(new URL('./module-retry157.py',import.meta.url));
  console.log(execFileSync('python3',[script],{encoding:'utf8'}).trim());
});
