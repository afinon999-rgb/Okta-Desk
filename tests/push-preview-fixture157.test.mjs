import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {installFixtureWorker,bindFixtureEvent,fixtureDevice,fixtureSubscription} from '../scripts/push-preview-fixture.mjs';
import {validPreviewBinding} from '../src/server/push-preview-binding.js';import {sha256} from '../src/server/common.js';
test('isolated fixture injects binding only in its worker env, serves current SW and blocks every provider request',async t=>{
 const original=globalThis.fetch;let relayed=0,local=0,observed;
 globalThis.fetch=async()=>{local++;return new Response('local');};t.after(()=>globalThis.fetch=original);
 const worker={fetch:async(_req,env)=>{relayed++;observed=env;return new Response('fixture');}},input={DB:{fixture:true},BUCKET:{fixture:true}};installFixtureWorker(worker);
 const sw=await worker.fetch(new Request('http://127.0.0.1/sw.js'),input);assert.equal(await sw.text(),readFileSync(new URL('../public/sw.js',import.meta.url),'utf8'));assert.equal(relayed,0);
 await worker.fetch(new Request('http://127.0.0.1/api/activity/notices'),input);assert.equal(relayed,1);assert.equal(input.OKTA_PUSH_PRIVATE_KEY,undefined);assert.equal(observed.DB,input.DB);assert.equal(observed.BUCKET,input.BUCKET);assert.equal(typeof observed.OKTA_PUSH_PRIVATE_KEY,'string');
 await globalThis.fetch('http://127.0.0.1/fixture');assert.equal(local,1);for(const host of ['https://web.push.apple.com','https://fcm.googleapis.com','https://oauth2.googleapis.com'])assert.throws(()=>globalThis.fetch(host),/blocks external/);assert.equal(local,1);
 const event={kind:'message',seq:7,path:'/#topics/test?message=7'};event.previewBinding=await bindFixtureEvent(event);const proof=await sha256(JSON.stringify([fixtureSubscription.endpoint,fixtureSubscription.keys.p256dh,fixtureSubscription.keys.auth]));assert.equal(await validPreviewBinding(observed,fixtureDevice.member_id,proof,event),true);assert.equal(await validPreviewBinding(observed,'different-account',proof,event),false);assert.equal(await validPreviewBinding(observed,fixtureDevice.member_id,proof,{...event,seq:8}),false);
});
