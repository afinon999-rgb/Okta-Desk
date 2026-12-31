import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {registrationDetails,approveFixture} from './registration-fixture.mjs';
import {handleApi} from '../src/server/api.js';
import {commonChatId} from '../src/topics.js';
import {chatRemovalKind} from '../src/client/chat-removal-policy.js';
import {normalizeChatSearch} from '../src/chat-search.js';
async function fixture(t){
  const DB=database(),env={DB,TEAM_OWNER_EMAIL:'owner@test.cafe'};t.after(()=>DB.close());
  const request=(user,path,body)=>handleApi(new Request('https://desk.test/api/'+path,{method:body===undefined?'GET':'POST',headers:{'oai-authenticated-user-id':user,'oai-authenticated-user-email':user+'@test.cafe',...body!==undefined&&{'Content-Type':'application/json'}},body:body===undefined?undefined:JSON.stringify(body)}),env);
  async function ok(...args){const result=await request(...args);assert.equal(result.status,200,await result.clone().text());return result.json();}
  for(const [id,format] of [['owner','brew'],['reader','brew'],['other','brew'],['festival','fest']]){
    await ok(id,'format/choose',{...registrationDetails(id+'@test.cafe',format),format,role:'barista'});await approveFixture(DB,id);
  }
  await ok('owner','state');
  await DB.prepare("INSERT INTO topics(id,title,description,area,created_at,region) VALUES('search-room','Рецепт Ёлка','История','','1','both')").run();
  async function message(seq,body,region='kmv',topic='search-room'){
    await DB.prepare('INSERT INTO messages(seq,token,topic_id,author,body,region,created_at) VALUES(?,?,?,\'owner\',?,?,?)').bind(seq,'synthetic-'+seq,topic,body,region,Date.now()).run();
  }
  return {DB,request,ok,message};
}
test('search normalizes Russian ё/е and NFKC, returns full-history excerpts and only current tab/city',async t=>{
  const {request,ok,message}=await fixture(t);assert.equal(normalizeChatSearch(' ЁЛКА ＡＢＣ '),'елка abc');
  await message(1,'Начало: ЁЛКА ＡＢＣ конец');await message(2,'Елка ABC чужой регион','domodedovo');
  await message(3,'Елка ABC закрытая кухня','kmv','okta-cooks');
  const result=await ok('reader','chat/search?q='+encodeURIComponent('елка abc')+'&region=kmv');assert.deepEqual(result.items.map(row=>row.seq),[1]);assert.equal(result.items[0].author,'owner');assert.match(result.items[0].fragment,/ЁЛКА/);
  const title=await ok('reader','chat/search?q='+encodeURIComponent('елка')+'&region=kmv');assert.ok(title.topics.some(row=>row.topic_id==='search-room'));
  assert.equal((await request('reader','chat/search?q=елка&topic=okta-cooks&region=kmv')).status,404);
  const fest=await ok('festival','chat/search?q=елка&region=kmv');assert.deepEqual(fest.items.map(row=>row.seq),[1]);assert.ok(fest.topics.some(row=>row.topic_id==='search-room'));
});
test('search pages over an empty scan and can reach old messages without a gap',async t=>{
  const {DB,ok}=await fixture(t);
  await DB.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<205)
    INSERT INTO messages(seq,token,topic_id,author,body,region,created_at) SELECT i,'page-'||i,'search-room','owner',CASE WHEN i=1 THEN 'Старая искомая запись' ELSE 'Новый текст' END,'kmv',1 FROM n`).run();
  const first=await ok('reader','chat/search?q=искомая&region=kmv');assert.equal(first.items.length,0);assert.equal(first.next,6);
  const second=await ok('reader','chat/search?q=искомая&region=kmv&before='+first.next);assert.deepEqual(second.items.map(row=>row.seq),[1]);assert.equal(second.next,null);
});
test('search and message info follow private membership and revoke immediately',async t=>{
  const {DB,ok,request,message}=await fixture(t);const direct=await ok('reader','direct',{person_id:'other'});
  await message(10,'Секретное совпадение','global',direct.id);
  assert.deepEqual((await ok('reader','chat/search?q=совпадение&view=direct')).items.map(row=>row.seq),[10]);
  assert.equal((await ok('festival','chat/search?q=совпадение&view=direct')).items.length,0);
  assert.equal((await request('festival','chat/message-info?topic='+encodeURIComponent(direct.id)+'&seq=10')).status,404);
  await DB.prepare("UPDATE staff_registration SET approval_status='pending' WHERE member_id='reader'").run();
  assert.notEqual((await request('reader','chat/search?q=совпадение&view=direct')).status,200);
});
test('message info returns named reactions and proven read positions, without invented time or cross-city reads',async t=>{
  const {DB,ok,request,message}=await fixture(t);await message(20,'Проверка чтения');await message(21,'Другой регион','domodedovo');
  await DB.prepare("INSERT INTO regional_reads(topic_id,member_id,region,through_seq) VALUES('search-room','other','kmv',20),('search-room','festival','domodedovo',99)").run();
  await DB.prepare("INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace) VALUES('reaction','chat-reaction','','20','','','👍','other',1,'ready','','brew')").run();
  const result=await ok('reader','chat/message-info?topic=search-room&seq=20&region=kmv');assert.deepEqual(result.reactions,[{id:'other',name:'other',emoji:'👍'}]);assert.deepEqual(result.readers,[{id:'other',name:'other',through_seq:20}]);assert.doesNotMatch(JSON.stringify(result),/read_at|time|phone|email/);
  assert.equal((await request('reader','chat/message-info?topic=search-room&seq=21&region=kmv')).status,404);
  await DB.prepare("INSERT INTO settings(id) VALUES('room-excluded/'||hex('other')||'/search-room')").run();
  const changed=await ok('reader','chat/message-info?topic=search-room&seq=20&region=kmv');assert.equal(changed.reactions.length,0);assert.equal(changed.readers.length,0);
});
test('common room hide is personal, reversible and does not change read access or mute; protected system histories cannot be deleted',async t=>{
  const {DB,ok,request,message}=await fixture(t);await DB.prepare("UPDATE topics SET kind='topic',title='Общий чат двух форматов',emoji='💬' WHERE id=?").bind(commonChatId).run();
  await message(30,'Общий чат','kmv',commonChatId);
  await DB.prepare("INSERT INTO message_mentions(message_seq,member_id,kind) VALUES(30,'reader','mention')").run();
  assert.equal((await ok('reader','activity?chat=all')).total,0);
  const hits=await ok('reader','chat/search?view=topic&q='+encodeURIComponent('Общий чат'));
  assert.deepEqual(hits.topics,[]);assert.deepEqual(hits.items,[]);
  for(const id of ['reader','festival']){
    const state=await ok(id,'state?chat=1&region=kmv');
    assert.equal(state.chat_archive.id,commonChatId);
    assert.ok(!state.topics.some(row=>row.id===commonChatId));
    assert.equal((await request(id,'message',{topic_id:commonChatId,token:crypto.randomUUID(),body:'Только архив'})).status,403);
  }
  await ok('reader','topic/preference',{topic:commonChatId,flag:'hidden',enabled:true});
  assert.equal((await ok('reader','state?chat=1')).chat_archive.personal_hidden,true);
  assert.equal((await ok('other','state?chat=1')).chat_archive.personal_hidden,false);
  assert.ok((await ok('reader','thread?id='+commonChatId+'&region=kmv')).messages.some(row=>row.seq===30));
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM settings WHERE id='chat-muted/'||hex('reader')||'/'||?").bind(commonChatId).first('n'),0);
  await ok('reader','topic/preference',{topic:commonChatId,flag:'hidden',enabled:false});assert.equal((await ok('reader','state?chat=1')).chat_archive.personal_hidden,false);
  for(const id of [commonChatId,'okta-cooks'])assert.notEqual((await request('owner','topic/removal?id='+id)).status,200);
  assert.equal((await request('reader','topic/preference',{topic:'search-room',flag:'hidden',enabled:true})).status,400);
});
test('one removal policy rejects denied leadership, protects cooks and keeps owner/author exceptions',()=>{
  const manager={id:'manager',active_format:'brew',role:'manager',profile:{lead:true,permissions:[],area:'all'}};
  assert.equal(chatRemovalKind({id:'ordinary',kind:'topic'},manager),null);
  assert.equal(chatRemovalKind({id:'okta-cooks',kind:'department'},{...manager,is_owner:true}),null);
  assert.equal(chatRemovalKind({id:commonChatId,kind:'topic'},manager),null);
  assert.equal(chatRemovalKind({id:'g',kind:'private_group',group_creator:'manager'},manager),'delete');
});
