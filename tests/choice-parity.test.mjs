import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync,readdirSync} from 'node:fs';
import {signupRoles} from '../src/roles.js';

test('all dropdowns use the same picker in the web client and the Android workspace',()=>{
  const root=new URL('../src/client/',import.meta.url);
  const nativeSelects=readdirSync(root).filter(name=>name.endsWith('.jsx')&&/<select(?:\s|>)/.test(readFileSync(new URL(name,root),'utf8')));
  assert.deepEqual(nativeSelects,['choice-field.jsx']);
  const activity=readFileSync(new URL('../android/src/ru/oktabrew/desk/DeskActivity.java',import.meta.url),'utf8');
  assert.ok(activity.includes('"/register".equals(path)'));
  assert.match(activity,/new TwaLauncher\(this, choice\.provider, SessionStore\.makeSessionId\(getTaskId\(\)\), verified\)/);
  assert.ok(activity.includes('fallback(page)')&&activity.includes('page.buildUpon()'));
  assert.deepEqual(Object.values(signupRoles),['Бариста','Повар','Кухонный рабочий','Другое']);
});
