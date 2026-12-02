import test from 'node:test';
import assert from 'node:assert/strict';
import {handleApi} from '../src/server/api.js';
import {database} from '../scripts/local-db.mjs';
import {registrationDetails,approveFixture} from './registration-fixture.mjs';

test('thread validators follow the authorized page, live identity, moderation, pins and receipts',async t=>{
  const db=database(),env={DB:db,TEAM_OWNER_EMAIL:'owner@example.test'};
  t.after(()=>db.close());
  function call(user,route,body,tag){
    const headers=new Headers({'Content-Type':'application/json'});
    if(user){headers.set('oai-authenticated-user-id',user);headers.set('oai-authenticated-user-email',user+'@example.test');}
    if(tag)headers.set('If-None-Match',tag);
    return handleApi(new Request('https://example.test/api/'+route,{headers,method:body?'POST':'GET',body:body&&JSON.stringify(body)}),env);
  }
  async function ok(user,route,body){
    const r=await call(user,route,body);
    assert.equal(r.status,200,await r.clone().text());
    return r.json();
  }
  for(const user of ['owner','alice','ben']){
    await ok(user,'format/choose',{...registrationDetails(user+'@example.test'),format:'brew',role:'barista'});
    await approveFixture(db,user);
  }
  await ok('owner','state');
  const message=await ok('owner','message',{topic_id:'bar',body:'Первая смена',token:crypto.randomUUID()});
  const long='☕️ Вторая смена '.repeat(60).trim();
  for(const roomId of ['bar',(await ok('alice','direct',{person_id:'owner'})).id]){
    await ok('owner','message',{topic_id:roomId,body:long,token:crypto.randomUUID()});
  }
  const compact=await ok('alice','state?materials=cards'),full=await ok('alice','state');
  for(const pick of [s=>s.topics.find(topic=>topic.id==='bar'),s=>s.rooms.find(topic=>topic.kind==='direct')]){
    assert.equal(pick(compact).last_body,Array.from(long).slice(0,180).join(''));
    assert.equal(pick(full).last_body,long);
  }
  const room='thread?id=bar',initial=await call('alice',room);
  const tag=initial.headers.get('ETag');
  assert.match(tag,/^"[a-f0-9]{64}"$/);
  assert.equal((await initial.json()).messages.at(-1).body,long);
  const unchanged=await call('alice',room,null,tag);
  assert.equal(unchanged.status,304);assert.equal(await unchanged.text(),'');
  assert.match(unchanged.headers.get('Cache-Control'),/no-store/);
  for(const [who,path] of [['ben',room],['alice',room+'&around='+message.seq],['alice',room+'&region=domodedovo']]){
    const fresh=await call(who,path,null,tag);assert.equal(fresh.status,200);assert.notEqual(fresh.headers.get('ETag'),tag);
  }
  await ok('owner','message/pin',{topic_id:'bar',seq:message.seq,enabled:true});
  const pinned=await call('alice',room,null,tag);assert.equal(pinned.status,200);assert.equal((await pinned.json()).pinned.seq,message.seq);
  const pinnedTag=pinned.headers.get('ETag');
  // Only another reader of this regional conversation can acknowledge a sender's row.
  await ok('owner','read',{topic_id:'bar',seq:message.seq});
  const sent=await call('owner',room),senderTag=sent.headers.get('ETag');
  assert.equal((await sent.json()).messages.find(row=>row.seq===message.seq).read_by_other,false);
  const otherRegion=await ok('owner','message?region=domodedovo',{topic_id:'bar',body:'Другая площадка',token:crypto.randomUUID()});
  await ok('ben','read?region=domodedovo',{topic_id:'bar',seq:otherRegion.seq});
  assert.equal((await call('owner',room,null,senderTag)).status,304);
  await ok('alice','read',{topic_id:'bar',seq:message.seq});
  const acknowledged=await call('owner',room,null,senderTag);assert.equal(acknowledged.status,200);
  const senderRows=(await acknowledged.json()).messages;
  assert.equal(senderRows.find(row=>row.seq===message.seq).read_by_other,true);
  assert.equal(senderRows.at(-1).read_by_other,false);
  assert.ok((await ok('ben',room)).messages.every(row=>!Object.hasOwn(row,'read_by_other')));

  const read=await call('alice',room,null,pinnedTag);assert.equal(read.status,200);assert.equal((await read.json()).read_through,message.seq);
  await ok('owner','profile',{name:'Новое имя'});
  const renamed=await call('alice',room,null,read.headers.get('ETag'));assert.equal(renamed.status,200);assert.equal((await renamed.json()).messages[0].name,'Новое имя');
  await ok('owner','chat/moderation',{topic_id:'bar',member_id:'alice',version:0,duration:'hour'});
  const muted=await call('alice',room,null,renamed.headers.get('ETag'));assert.equal(muted.status,200);assert.ok((await muted.json()).moderation.self.until);
  await db.prepare("UPDATE staff_registration SET approval_status='pending' WHERE member_id='alice'").run();
  const rejected=await call('alice',room,null,muted.headers.get('ETag'));assert.equal(rejected.status,403);assert.equal(rejected.headers.get('ETag'),null);
  assert.equal((await call(null,room,null,tag)).status,401);
});
