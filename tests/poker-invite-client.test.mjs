import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {parseRoute} from '../src/client/navigation.js';

test('poker notification routes select only an existing table',t=>{
  const original=globalThis.window;
  t.after(()=>{if(original===undefined)delete globalThis.window;else globalThis.window=original;});
  globalThis.window={location:{hash:'#poker?table=2'}};
  assert.equal(parseRoute().table,2);
  for(const hash of ['#poker','#poker?table=0','#poker?table=4','#poker?table=nope','#overview?table=2']){
    window.location.hash=hash;assert.equal(parseRoute().table,undefined,hash);
  }
});

test('the poker client opens the invited table and exposes invite only to a seated live player',()=>{
  const source=readFileSync(new URL('../src/client/poker.jsx',import.meta.url),'utf8');
  assert.match(source,/useState\(\(\)=>parseRoute\(\)\.table\?\?null\)/);
  assert.match(source,/mine&&!me\.leaving&&!practice&&<button[^>]+className="button secondary pk-invite"/);
  assert.match(source,/command:\s*'invite'/);
});

test('poker and chat sounds keep independent deduplication markers',()=>{
  const activity=readFileSync(new URL('../src/client/activity.jsx',import.meta.url),'utf8');
  const sound=readFileSync(new URL('../src/client/chat-sound.js',import.meta.url),'utf8');
  assert.match(activity,/ring\(Date\.now\(\),'poker'\)/);
  assert.match(sound,/channel==='chat'\?'\/last':'\/last-'\+channel/);
});
