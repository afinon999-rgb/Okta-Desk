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

test('authors edit text and mentions for ten minutes in team, direct and news chats',async t=>{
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
  assert.equal((await ok('owner','state?region=kmv')).topics.find(t=>t.id==='handover').unread_mention,1);
  assert.equal((await ok('barista','state?region=kmv')).topics.find(t=>t.id==='handover').unread_mention,0);
  await db.prepare('UPDATE messages SET created_at=? WHERE seq=?').bind(Date.now()-600001,sent.seq).run();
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

test('the original send time controls the inclusive ten-minute edit window, deletion remains two minutes',async t=>{
  const {db,request,ok}=await fixture(t);
  const dm=await ok('pastry','direct',{person_id:'barista'});
  const now=Date.now();
  t.mock.method(Date,'now',()=>now);
  for(const [author,topic_id] of [['pastry','handover'],['pastry',dm.id],['owner','lead:brew:news']]){
    const {seq}=await ok(author,'message',{topic_id,token:crypto.randomUUID(),body:'Первая версия'});
    const age=ms=>db.prepare('UPDATE messages SET created_at=? WHERE seq=?').bind(now-ms,seq).run();
    await age(120001);
    assert.equal((await request(author,'message/delete',{topic_id,seq})).status,410);
    await ok(author,'message/edit',{topic_id,seq,body:'Обновление'});
    await age(600000);
    await ok(author,'message/edit',{topic_id,seq,body:'Последняя правка'});
    await age(600001);
    const late=await request(author,'message/edit',{topic_id,seq,body:'Поздно'});
    assert.equal(late.status,410);assert.match((await late.json()).error,/10 минут/);
    assert.equal(await db.prepare('SELECT body FROM messages WHERE seq=?').bind(seq).first('body'),'Последняя правка');
  }
});

test('message edits reject invalid bodies and cannot bypass chat access',async t=>{
  const {request,ok}=await fixture(t);
  const sent=await ok('pastry','message',{topic_id:'dept:brew:kitchen',token:crypto.randomUUID(),body:'Кухня',mentions:[]});
  assert.equal((await request('barista','message/edit',{topic_id:'dept:brew:kitchen',seq:sent.seq,body:'Обход доступа',mentions:[]})).status,404);
  assert.equal((await request('pastry','message/edit',{topic_id:'dept:brew:kitchen',seq:sent.seq,body:'',mentions:[]})).status,400);
  assert.equal((await request('pastry','message/edit',{topic_id:'dept:brew:kitchen',seq:sent.seq,body:'@owner',mentions:[{id:'owner',label:'owner',start:99}]})).status,400);
  assert.equal((await ok('pastry','thread?region=kmv&id=dept%3Abrew%3Akitchen')).messages.find(m=>m.seq===sent.seq).body,'Кухня');
});

test('authors delete their own messages for two minutes with retries, pin, reply and mention cleanup',async t=>{
  const {db,request,ok}=await fixture(t);
  const sent=await ok('pastry','message',{topic_id:'handover',token:crypto.randomUUID(),body:'@owner, удалим это',mentions:[{id:'owner',label:'owner',start:0}]});
  const replyToken=crypto.randomUUID();
  const reply=await ok('owner','message',{topic_id:'handover',token:replyToken,body:'Ответ остаётся',mentions:[],reply_to:sent.seq});
  await ok('owner','message/pin',{topic_id:'handover',seq:sent.seq,enabled:true});
  assert.equal((await request('barista','message/delete',{topic_id:'handover',seq:sent.seq})).status,403);
  const payload={topic_id:'handover',seq:sent.seq};
  assert.deepEqual(await ok('pastry','message/delete',payload),{seq:sent.seq});
  assert.deepEqual(await ok('pastry','message/delete',payload),{seq:sent.seq});
  assert.equal((await request('barista','message/delete',payload)).status,404);
  const page=await ok('owner','thread?region=kmv&id=handover');
  assert(!page.messages.some(message=>message.seq===sent.seq));assert.equal(page.pinned,null);
  const retained=page.messages.find(message=>message.seq===reply.seq);assert.equal(retained.body,'Ответ остаётся');assert.equal(retained.reply_to,null);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM message_mentions WHERE message_seq=?').bind(sent.seq).first('n'),0);
  assert(!(await ok('owner','activity?chat=all')).items.some(item=>item.seq===sent.seq));
  const replyMarkers=(await db.prepare("SELECT id,branch,body FROM board_entries WHERE kind='chat-reply' AND (id='chat-reply:'||? OR body=?)").bind(replyToken,String(sent.seq)).all()).results;
  assert.deepEqual(replyMarkers,[]);

  const late=await ok('pastry','message',{topic_id:'handover',token:crypto.randomUUID(),body:'Слишком поздно',mentions:[]});
  await db.prepare('UPDATE messages SET created_at=? WHERE seq=?').bind(Date.now()-120001,late.seq).run();
  assert.equal((await request('pastry','message/delete',{topic_id:'handover',seq:late.seq})).status,410);
  assert((await ok('pastry','thread?region=kmv&id=handover')).messages.some(message=>message.seq===late.seq));

  const news=await ok('owner','message',{topic_id:'lead:brew:news',token:crypto.randomUUID(),body:'Удаляемая новость',mentions:[]});
  await ok('owner','message/delete',{topic_id:'lead:brew:news',seq:news.seq});
  assert(!(await ok('barista','thread?region=kmv&id=announcements')).messages.some(message=>message.seq===news.seq));
});


test('edit marker ranges isolate decimal prefixes and retain one marker across ordinary and around pages',async t=>{
  const {db,request,ok}=await fixture(t);
  for(const seq of [1,10,100]){
    await db.prepare("INSERT INTO messages(seq,token,topic_id,author,body,created_at,region) VALUES(?,?,'handover','pastry','initial',?,'kmv')").bind(seq,crypto.randomUUID(),Date.now()).run();
    for(const stamp of [1,2])await db.prepare('INSERT INTO settings(id) VALUES(?)').bind('message-edit/'+seq+'/'+stamp).run();
  }
  for(const seq of [1,10,100]){
    const before=await request('pastry','thread?id=handover&around='+seq);
    const edited=await ok('pastry','message/edit',{topic_id:'handover',seq,body:'edited '+seq});
    const again=await ok('pastry','message/edit',{topic_id:'handover',seq,body:'final '+seq});
    const markers=(await db.prepare('SELECT id FROM settings WHERE id>=? AND id<?').bind('message-edit/'+seq+'/', 'message-edit/'+seq+'0').all()).results;
    assert.deepEqual(markers.map(row=>row.id),['message-edit/'+seq+'/'+again.edited_at]);
    for(const page of ['thread?id=handover&around='+seq,'thread?id=handover&before='+(seq+1)]){
      const response=await request('pastry',page),data=await response.json();
      const row=data.messages.find(m=>m.seq===seq);
      assert.equal(row.edited_at,again.edited_at);assert.equal(row.body,'final '+seq);
      assert.notEqual(response.headers.get('ETag'),before.headers.get('ETag'));
    }
    assert(edited.edited_at<=again.edited_at);
    for(const other of [1,10,100].filter(other=>other>seq))assert.equal(await db.prepare('SELECT COUNT(*) n FROM settings WHERE id>=? AND id<?').bind('message-edit/'+other+'/', 'message-edit/'+other+'0').first('n'),2);
  }
});

test('same-millisecond edits remain idempotent while authorization and expiry still apply',async t=>{
 const {db,request,ok}=await fixture(t);
 const sent=await ok('pastry','message',{topic_id:'handover',token:crypto.randomUUID(),body:'initial'});
 const now=Date.now(),clock=Date.now;Date.now=()=>now;
 try{
  const first=await ok('pastry','message/edit',{topic_id:'handover',seq:sent.seq,body:'first'});
  const before=await request('pastry','thread?id=handover');
  const second=await ok('pastry','message/edit',{topic_id:'handover',seq:sent.seq,body:'second'});
  assert.equal(first.edited_at,second.edited_at);
  const after=await request('pastry','thread?id=handover');assert.notEqual(before.headers.get('ETag'),after.headers.get('ETag'));
  assert.equal((await after.json()).messages.find(m=>m.seq===sent.seq).body,'second');
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM settings WHERE id>=? AND id<?').bind('message-edit/'+sent.seq+'/', 'message-edit/'+sent.seq+'0').first('n'),1);
  assert.equal((await request('owner','message/edit',{topic_id:'handover',seq:sent.seq,body:'foreign'})).status,403);
  await db.prepare('UPDATE messages SET created_at=? WHERE seq=?').bind(now-600001,sent.seq).run();
  assert.equal((await request('pastry','message/edit',{topic_id:'handover',seq:sent.seq,body:'late'})).status,410);
 }finally{Date.now=clock;}
});
