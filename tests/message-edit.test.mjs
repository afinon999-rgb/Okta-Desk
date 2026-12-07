import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {handleApi} from '../src/server/api.js';
import {registrationDetails,approveFixture} from './registration-fixture.mjs';

async function fixture(t){
  const db=database(),env={DB:db,TEAM_OWNER_EMAIL:'owner@desk.test'};
  t.after(()=>db.close());
  function request(id,route,body){
    const headers={'oai-authenticated-user-id':id,'oai-authenticated-user-email':id+'@desk.test'};
    if(body!==undefined){headers['Content-Type']='application/json';body=JSON.stringify(body);}
    return handleApi(new Request('https://desk.test/api/'+route,{headers,method:body===undefined?'GET':'POST',body}),env);
  }
  async function ok(...args){const res=await request(...args);assert.equal(res.status,200,await res.clone().text());return res.json();}
  for(const [id,role] of [['owner','barista'],['pastry','cook'],['barista','barista']]){
    await ok(id,'format/choose',{...registrationDetails(id+'@desk.test'),format:'brew',role});await approveFixture(db,id);
  }
  await ok('owner','state');
  return {db,request,ok};
}

test('authors edit text and mentions for two minutes in team, direct and news chats',async t=>{
  const {db,request,ok}=await fixture(t);
  const sent=await ok('pastry','message',{topic_id:'handover',token:crypto.randomUUID(),body:'Первая версия',mentions:[]});
  assert.equal((await request('owner','message/edit',{topic_id:'handover',seq:sent.seq,body:'Чужая правка',mentions:[]})).status,403);
  assert.equal((await request('barista','message/edit',{topic_id:'handover',seq:sent.seq,body:'@owner',mentions:[{id:'owner',label:'wrong',start:0}]})).status,403);
  const before=await request('pastry','thread?region=kmv&id=handover');
  const edited=await ok('pastry','message/edit',{topic_id:'handover',seq:sent.seq,body:'Готово, @owner',mentions:[{id:'owner',label:'owner',start:8}]});
  assert.equal(edited.seq,sent.seq);assert.ok(edited.edited_at>0);
  const after=await request('pastry','thread?region=kmv&id=handover');
  assert.notEqual(before.headers.get('ETag'),after.headers.get('ETag'));
  const page=await after.json(),row=page.messages.find(m=>m.seq===sent.seq);
  assert.equal(row.body,'Готово, @owner');assert.equal(row.edited_at,edited.edited_at);
  assert.equal(await db.prepare("SELECT kind FROM message_mentions WHERE message_seq=? AND member_id='owner'").bind(sent.seq).first('kind'),'mention');
  await db.prepare('UPDATE messages SET created_at=? WHERE seq=?').bind(Date.now()-120001,sent.seq).run();
  assert.equal((await request('pastry','message/edit',{topic_id:'handover',seq:sent.seq,body:'Слишком поздно',mentions:[]})).status,410);
  assert.equal((await ok('pastry','thread?region=kmv&id=handover')).messages.find(m=>m.seq===sent.seq).body,'Готово, @owner');

  const dm=await ok('pastry','direct',{person_id:'barista'});
  const personal=await ok('pastry','message',{topic_id:dm.id,token:crypto.randomUUID(),body:'Личное сообщение',mentions:[]});
  await ok('pastry','message/edit',{topic_id:dm.id,seq:personal.seq,body:'Исправленное личное сообщение',mentions:[]});
  assert.equal((await ok('barista','thread?region=kmv&id='+encodeURIComponent(dm.id))).messages.find(m=>m.seq===personal.seq).body,'Исправленное личное сообщение');

  const news=await ok('owner','message',{topic_id:'lead:brew:news',token:crypto.randomUUID(),body:'Новость смены',mentions:[]});
  await ok('owner','message/edit',{topic_id:'lead:brew:news',seq:news.seq,body:'Исправленная новость',mentions:[]});
  assert.equal((await ok('barista','thread?region=kmv&id=announcements')).messages.find(m=>m.seq===news.seq).body,'Исправленная новость');
});

test('message edits reject invalid bodies and cannot bypass chat access',async t=>{
  const {request,ok}=await fixture(t);
  const sent=await ok('pastry','message',{topic_id:'dept:brew:kitchen',token:crypto.randomUUID(),body:'Кухня',mentions:[]});
  assert.equal((await request('barista','message/edit',{topic_id:'dept:brew:kitchen',seq:sent.seq,body:'Обход доступа',mentions:[]})).status,404);
  assert.equal((await request('pastry','message/edit',{topic_id:'dept:brew:kitchen',seq:sent.seq,body:'',mentions:[]})).status,400);
  assert.equal((await request('pastry','message/edit',{topic_id:'dept:brew:kitchen',seq:sent.seq,body:'@owner',mentions:[{id:'owner',label:'owner',start:99}]})).status,400);
  assert.equal((await ok('pastry','thread?region=kmv&id=dept%3Abrew%3Akitchen')).messages.find(m=>m.seq===sent.seq).body,'Кухня');
});
