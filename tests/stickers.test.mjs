import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {database} from '../scripts/local-db.mjs';
import {handleApi} from '../src/server/api.js';
import {stickers,stickerBody,stickerMessage,customStickerId,isStickerBody,messageLabel} from '../src/stickers.js';
import {registrationDetails,approveFixture} from './registration-fixture.mjs';

test('the local sticker pack has 20 unique safe assets with responsive CSS motion and strict message tokens',()=>{
  assert.equal(stickers.length,20);assert.equal(new Set(stickers.map(s=>s.id)).size,20);assert.equal(new Set(stickers.map(s=>s.src)).size,20);
  const css=readFileSync(new URL('../src/client/conversation.css',import.meta.url),'utf8');
  assert.match(css,/@media\(prefers-reduced-motion:reduce\)\{\.sticker-art\[data-sticker\]\{animation:none;will-change:auto\}\}/);
  for(const sticker of stickers){
    assert.match(sticker.id,/^vibe-[a-z]+$/);assert.match(sticker.src,/^\/stickers\/vibe-\d{2}-[a-z]+\.svg$/);
    assert(css.includes('[data-sticker="'+sticker.id+'"]'),sticker.id);
    assert.equal(stickerMessage(stickerBody(sticker.id))?.label,sticker.label);
    const svg=readFileSync(new URL('../public'+sticker.src,import.meta.url),'utf8');
    assert.match(svg,/^<svg[^>]+width="160"[^>]+height="160"[^>]+viewBox="0 0 36 36"/);
    assert.doesNotMatch(svg,/<(?:script|foreignObject|image|a|style)\b|\son[a-z]+\s*=|(?:href|src)=["']https?:/i);
  }
  for(const legacy of ['hello','thanks','done','coffee','love','wait']){
    assert(!stickers.some(sticker=>sticker.id===legacy));assert.equal(stickerMessage(stickerBody(legacy))?.src,'/stickers/okta-'+legacy+'.svg');
  }
  assert.equal(stickerMessage('[[sticker:unknown]]'),null);assert.equal(stickerMessage('[[sticker:hello]] trailing'),null);
  const custom=crypto.randomUUID(),body=stickerBody('custom:'+custom);
  assert.equal(customStickerId(body),custom);assert.equal(customStickerId(stickerBody('hello')),null);
  assert.equal(customStickerId(body+' trailing'),null);assert(isStickerBody(body));assert.equal(messageLabel(body),'Стикер');
});

test('a sticker is a normal authorized chat message with a readable room preview',async t=>{
  const db=database(),env={DB:db,TEAM_OWNER_EMAIL:'owner@desk.test'};t.after(()=>db.close());
  async function request(id,route,body){
    const headers={'oai-authenticated-user-id':id,'oai-authenticated-user-email':id+'@desk.test','Content-Type':'application/json'};
    const res=await handleApi(new Request('https://desk.test/api/'+route,{headers,method:body?'POST':'GET',body:body&&JSON.stringify(body)}),env);
    assert.equal(res.status,200,await res.clone().text());return res.json();
  }
  await request('owner','format/choose',{...registrationDetails('owner@desk.test'),format:'brew',role:'barista'});await approveFixture(db,'owner');await request('owner','state');
  const sent=await request('owner','message',{topic_id:'handover',token:crypto.randomUUID(),body:stickerBody('hello'),mentions:[]});
  const thread=await request('owner','thread?region=kmv&id=handover');
  assert.equal(thread.messages.find(m=>m.seq===sent.seq).body,'[[sticker:hello]]');
  const state=await request('owner','state');
  assert.equal(state.topics.find(topic=>topic.id==='handover').last_body,'Стикер');
});
