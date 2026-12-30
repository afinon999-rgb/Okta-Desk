import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {database} from '../scripts/local-db.mjs';
import {handleApi} from '../src/server/api.js';
import {mutate} from '../src/server/team-data.js';
import {chatUnread,chatUnreadDetails} from '../src/client/chat-unread.js';
import {registrationDetails,approveFixture} from './registration-fixture.mjs';

async function fixture(t){
  const DB=database(),env={DB,TEAM_OWNER_EMAIL:'owner@test.cafe'};
  t.after(()=>DB.close());
  function request(user,path,body){
    const headers={'oai-authenticated-user-id':user,'oai-authenticated-user-email':user+'@test.cafe','Content-Type':'application/json'};
    return handleApi(new Request('https://board.test/api/'+path,{headers,method:body===undefined?'GET':'POST',body:JSON.stringify(body)}),env);
  }
  async function ok(...args){
    const response=await request(...args);
    assert.equal(response.status,200,await response.clone().text());
    return response.json();
  }
  for(const [user,format] of [['owner','brew'],['reader','fest'],['peer','brew']]){
    await ok(user,'format/choose',{...registrationDetails(user+'@test.cafe',format),format,role:'barista'});
    await approveFixture(DB,user);
  }
  const state=(user='reader',city='kmv')=>ok(user,'state?chat=1&region='+city);
  const feed=(user='reader')=>ok(user,'activity?chat=all');
  const row=async(id,user,city)=>{
    const data=await state(user,city);
    return [...data.topics,...data.rooms].find(r=>r.id===id);
  };
  const send=(topic_id,city='kmv')=>ok('owner','message?region='+city,{topic_id,body:'Тест',token:crypto.randomUUID()});
  await state();
  return {DB,request,ok,state,feed,row,send};
}
const receipt=room=>({topic_id:room.id,seq:room.last_seq,all:true,...room.unread_signature&&{marker:room.unread_signature}});

test('one chat total includes silent history while both-city notification counts remain independent of pagination',async t=>{
  const {DB,state,feed,ok,row}=await fixture(t);
  await DB.prepare(`INSERT INTO messages(token,topic_id,author,body,created_at,region)
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<327)
    SELECT 'local-'||i,'bar','owner','Тест',i,'kmv' FROM n`).run();
  await DB.prepare(`INSERT INTO message_mentions(message_seq,member_id,kind)
    SELECT seq,'reader',CASE WHEN created_at<=36 THEN 'mention' ELSE 'message' END FROM messages WHERE topic_id='bar'`).run();
  assert.equal((await feed()).total,327);
  await ok('reader','topic/preference',{topic:'bar',flag:'muted',enabled:true});
  const data=await state(),alerts=await feed();
  assert.equal(chatUnread(data),327);
  assert.deepEqual(chatUnreadDetails(data),{total:327,topics:327,lead:0,direct:0,muted:327});
  assert.deepEqual([alerts.chat_unread,alerts.news_unread,alerts.launcher_unread,alerts.items.length],[36,0,36,30]);
  assert.equal(chatUnread(await state('reader','domodedovo')),0);
  await ok('reader','read?region=kmv',receipt(await row('bar')));
  assert.equal(chatUnread(await state()),0);
  assert.equal((await row('bar')).unread_mention,0);
  assert.equal((await feed()).launcher_unread,0);
});

test('read all is scoped to one viewer, one regional snapshot and the original personal marker',async t=>{
  const {send,row,ok,feed,request}=await fixture(t);
  const first=await send('bar');
  await send('bar','domodedovo');
  const mark=()=>ok('reader','message/unread?region=kmv',{topic_id:'bar',enabled:true,seq:first.seq});
  const original=await mark(),snapshot=receipt(await row('bar'));
  assert.equal(snapshot.marker,original.marker.signature);
  assert.equal(snapshot.seq,first.seq);
  const replacement=await mark();
  await send('bar');
  await ok('reader','read?region=kmv',snapshot);
  await ok('reader','read?region=kmv',snapshot);
  const current=await row('bar');
  assert.equal(current.unread_signature,replacement.marker.signature);
  assert.equal(current.unread,2);
  assert.equal((await feed()).total,2);
  assert.equal((await row('bar','peer')).unread,2);
  assert.equal((await request('reader','read?region=domodedovo',receipt(current))).status,404);
  assert.equal((await row('bar','reader','domodedovo')).unread,1);
  await ok('reader','read?region=kmv',receipt(current));
  await ok('reader','read?region=kmv',snapshot);
  assert.equal((await row('bar')).unread,0);
  assert.equal((await feed()).total,1);
  assert.equal((await row('bar','reader','domodedovo')).unread,1);
});

test('group parent, nested topic, private chat and department are acknowledged separately, with membership enforced',async t=>{
  const {send,row,ok,feed,request,state}=await fixture(t);
  const {id:group}=await ok('owner','direct/group',{id:crypto.randomUUID(),title:'Команда',members:['reader']});
  const {id:child}=await ok('owner','group-topic',{id:crypto.randomUUID(),title:'Утро',parent_id:group,emoji:'💬'});
  const {id:dm}=await ok('owner','direct',{person_id:'reader'});
  const department='dept:brew:bar';
  for(const topic of [group,child,dm,department])await send(topic);
  assert.equal((await feed()).total,4);
  assert.equal(chatUnreadDetails(await state()).direct,3);
  assert.equal((await request('peer','read',receipt(await row(child)))).status,404);
  assert.equal((await request('reader','read',{...receipt(await row(child)),topic_id:group})).status,404);
  for(const [index,topic] of [group,child,dm,department].entries()){
    const current=await row(topic);
    assert.equal(current.unread,1);
    await ok('reader','read',receipt(current));
    assert.equal((await row(topic)).unread,0);
    assert.equal((await feed()).total,3-index);
  }
});

test('leadership news and announcements count one broadcast and keep unrelated lead messages',async t=>{
  const {state,send,row,ok,feed}=await fixture(t);
  await ok('owner','role',{id:'reader',role:'manager'});
  const desk='lead:brew:news';
  const post=await send(desk);
  await send('lead:brew');
  assert.equal(chatUnread(await state()),2);
  await ok('reader','read',receipt(await row(desk)));
  assert.equal((await row('announcements')).unread,0);
  assert.equal((await feed()).news_unread,0);
  await ok('reader','message/unread',{topic_id:desk,seq:post.seq,enabled:true});
  assert.equal(chatUnread(await state()),2);
  await ok('reader','read',receipt(await row(desk)));
  assert.equal(chatUnread(await state()),1);
  await ok('reader','read',receipt(await row('lead:brew')));
  assert.equal(chatUnread(await state()),0);
});

test('an exclusion between the lookup and batch leaves cursor, marker and ledger intact',async t=>{
  const {DB,state,send,ok,row}=await fixture(t);
  const {seq}=await send('bar');
  await ok('reader','message/unread',{topic_id:'bar',seq,enabled:true});
  const viewer={...(await state()).viewer,region:'kmv'};
  const snapshot=receipt(await row('bar'));
  const delayed={...DB,batch:async statements=>{
    await DB.prepare("INSERT INTO settings(id) VALUES('room-excluded/'||hex('reader')||'/bar')").run();
    return DB.batch(statements);
  }};
  await assert.rejects(mutate('read',snapshot,delayed,viewer),{status:404});
  await DB.prepare("DELETE FROM settings WHERE id='room-excluded/'||hex('reader')||'/bar'").run();
  assert.equal((await row('bar')).unread_signature,snapshot.marker);
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM regional_reads WHERE topic_id='bar' AND member_id='reader'").first('n'),0);
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM message_mentions WHERE member_id='reader' AND read_at IS NULL").first('n'),1);
});

test('both bell layouts use the navigation total, and settings and long press share the same action',()=>{
  const read=file=>readFileSync(new URL('../src/client/'+file+'.jsx',import.meta.url),'utf8');
  assert.equal((read('app').match(/<MentionInbox\b[^>]*unread=\{unread\}/g)||[]).length,2);
  assert.match(read('activity'),/chatUnreadDetails\(chat\)/);
  assert.match(read('chat-topic-menu'),/Отметить все сообщения как прочитанные/);
  assert.match(read('chat-topic-menu'),/<ReadAllButton topic=/);
  assert.match(read('chat'),/<ReadAllButton details topic=/);
  for(const file of ['chat','chat-list-row','direct-chats','group-topics']){
    const rows=read(file).match(/<(?:ChatTopicMenu|ChatListRow|DirectChats|GroupTopics)\b[^>]*?\sreadAll=\{readAll\}/g);
    assert.ok(rows?.length,file);
    assert.equal(rows.length,read(file).match(/<(?:ChatTopicMenu|ChatListRow|DirectChats|GroupTopics)\b/g).length,file);
  }
});
