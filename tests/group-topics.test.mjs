import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {handleApi} from '../src/server/api.js';
import {registrationDetails,approveFixture} from './registration-fixture.mjs';
import {filterDirectChats} from '../src/topics.js';
import {parseRoute} from '../src/client/navigation.js';

const id=()=>crypto.randomUUID();
function fixture(t){
  const DB=database(),env={DB,TEAM_OWNER_EMAIL:'owner@test.cafe'};t.after(()=>DB.close());
  const request=(user,path,body)=>{
    const headers=new Headers({'oai-authenticated-user-id':user,'oai-authenticated-user-email':user+'@test.cafe'});
    if(body!==undefined)headers.set('Content-Type','application/json');
    return handleApi(new Request('https://board.test/api/'+path,{headers,method:body===undefined?'GET':'POST',body:body===undefined?undefined:JSON.stringify(body)}),env);
  };
  const ok=async(...args)=>{const response=await request(...args);assert.equal(response.status,200,await response.clone().text());return response.json();};
  const choose=async user=>{await ok(user,'format/choose',{...registrationDetails(user+'@test.cafe','brew'),format:'brew',role:'barista'});await approveFixture(DB,user);};
  return {DB,request,ok,choose};
}
async function groupFixture(t,people=['creator','member','outsider']){
  const context=fixture(t);for(const person of people)await context.choose(person);
  const group=await context.ok('creator','direct/group',{id:id(),title:'Закрытая группа',members:['member']});
  return {...context,group};
}
const room=async(ok,user,id)=>(await ok(user,'state')).rooms.find(topic=>topic.id===id);

test('group members create and use nested topics while the creator pins and orders them with optimistic retries',async t=>{
  const {DB,request,ok,group}=await groupFixture(t,['creator','member','outsider','invited']);
  const input={id:id(),parent_id:group.id,title:'Планы',emoji:'📋'};
  const created=await ok('member','group-topic',input);
  assert.equal(created.kind,'group_topic');assert.equal(created.parent_id,group.id);assert.ok(created.id.startsWith('gtopic:'));
  assert.deepEqual(await ok('member','group-topic',input),created);
  assert.equal((await request('member','group-topic',{...input,title:'Другой текст'})).status,409);
  assert.equal((await request('outsider','group-topic',{...input,id:id()})).status,404);
  assert.equal(parseRoute('#topics/'+created.id).view,'direct');
  assert.equal(parseRoute('#topics/'+created.id).id,created.id);

  let state=await ok('member','state'),parent=state.rooms.find(room=>room.id===group.id),topic=state.rooms.find(room=>room.id===created.id);
  assert.equal(parent.group_order_version,0);assert.equal(topic.parent_title,'Закрытая группа');assert.equal(topic.topic_creator,'member');
  assert.deepEqual(topic.group_members.sort(),['creator','member']);
  assert.ok(!filterDirectChats(state.rooms,'').some(room=>room.id===created.id));
  assert.equal((await request('outsider','thread?id='+created.id)).status,404);

  const message=await ok('member','message',{token:id(),topic_id:created.id,body:'Первое сообщение'});
  assert.equal((await ok('creator','thread?id='+created.id)).messages[0].body,'Первое сообщение');
  const target=await ok('creator','chat/target?seq='+message.seq);
  assert.equal(target.topic_id,created.id);assert.equal(target.view,'direct');
  assert.equal((await room(ok,'creator',created.id)).unread,1);
  await ok('creator','read',{topic_id:created.id,seq:message.seq});
  assert.equal((await room(ok,'creator',created.id)).unread,0);

  const second=await ok('member','group-topic',{id:id(),parent_id:group.id,title:'Вопросы',emoji:'❓'});
  assert.equal((await request('member','group-topic/order',{parent_id:group.id,version:0,ids:[second.id,created.id]})).status,403);
  const order={parent_id:group.id,version:0,ids:[second.id,created.id]};
  assert.deepEqual(await ok('creator','group-topic/order',order),{version:1});
  assert.deepEqual(await ok('creator','group-topic/order',order),{version:1});
  assert.equal((await request('creator','group-topic/order',{...order,ids:[created.id,second.id]})).status,409);
  const targets=await ok('creator','chat/forward-targets?source='+message.seq);
  assert.ok(targets.some(target=>target.id===second.id));
  const forwarding={source:message.seq,topic_id:second.id,token:id()};
  const forwarded=await ok('creator','chat/forward?region=kmv',forwarding);
  assert.deepEqual(await ok('creator','chat/forward?region=kmv',forwarding),forwarded);
  const copied=(await ok('member','thread?id='+second.id)).messages.find(item=>item.seq===forwarded.seq);
  assert.equal(copied.body,'Первое сообщение');assert.equal(copied.author,'creator');assert.equal(copied.forwarded,true);
  state=await ok('member','state');
  assert.deepEqual(state.rooms.filter(room=>room.kind==='group_topic').map(room=>room.id),[second.id,created.id]);
  assert.equal(state.rooms.find(room=>room.id===group.id).group_order_version,1);

  assert.equal((await request('member','group-topic/pin',{id:created.id,pinned:true})).status,403);
  await ok('creator','group-topic/pin',{id:created.id,pinned:true});
  await ok('creator','group-topic/pin',{id:created.id,pinned:true});
  state=await ok('member','state');
  assert.deepEqual(state.rooms.filter(room=>room.kind==='group_topic').map(room=>room.id),[created.id,second.id]);
  assert.equal(state.rooms.find(room=>room.id===created.id).pinned,1);
  await ok('member','topic/preference?region=kmv',{topic:second.id,flag:'pinned',enabled:true});
  state=await ok('member','state');
  assert.equal(state.rooms.filter(room=>room.kind==='group_topic')[0].id,second.id,'a personal pin stays ahead of the group pin');
  await ok('member','topic/preference?region=kmv',{topic:second.id,flag:'muted',enabled:true});
  assert.equal((await room(ok,'member',second.id)).muted,true);

  await ok('creator','direct/group-invite',{id:group.id,members:['invited']});
  assert.equal((await ok('invited','thread?id='+created.id)).messages[0].body,'Первое сообщение');
  assert.deepEqual((await room(ok,'invited',created.id)).group_members.sort(),['creator','invited','member']);

  const memberState=await ok('member','state'),name=memberState.viewer.name;
  const mention=await ok('creator','message',{token:id(),topic_id:created.id,body:'@'+name+' проверка',mentions:[{id:'member',label:name,start:0}]});
  assert.ok(mention.seq>message.seq);
  assert.equal((await DB.prepare('SELECT kind FROM topics WHERE id=?').bind(created.id).first()).kind,'group_topic');
});

test('nested topic removal checks author, creator, stale history and idempotent retries without removing its parent',async t=>{
  const {DB,request,ok,group}=await groupFixture(t,['creator','member','other','outsider']);
  await ok('creator','direct/group-invite',{id:group.id,members:['other']});
  const topic=await ok('member','group-topic',{id:id(),parent_id:group.id,title:'Удаляемая тема',emoji:'🗑️'});
  const sent=await ok('member','message',{token:id(),topic_id:topic.id,body:'До удаления'});
  assert.equal((await request('other','topic/removal?id='+topic.id)).status,403);
  assert.equal((await request('outsider','topic/removal?id='+topic.id)).status,403);
  const info=await ok('creator','topic/removal?id='+topic.id);
  assert.equal(info.count,1);assert.equal(info.through_seq,sent.seq);assert.equal(info.nested_count,0);
  await ok('other','message',{token:id(),topic_id:topic.id,body:'Новое сообщение'});
  assert.equal((await request('creator','topic/remove?region=kmv',{id:topic.id,confirm:topic.id,through_seq:info.through_seq})).status,409);
  const fresh=await ok('member','topic/removal?id='+topic.id);assert.equal(fresh.count,2);
  const removal={id:topic.id,confirm:topic.id,through_seq:fresh.through_seq};
  await ok('member','topic/remove?region=kmv',removal);await ok('member','topic/remove?region=kmv',removal);
  assert.equal((await request('creator','thread?id='+topic.id)).status,404);
  assert.equal(await DB.prepare('SELECT COUNT(*) n FROM messages WHERE topic_id=?').bind(topic.id).first('n'),0);
  assert.equal((await DB.prepare('SELECT kind FROM topics WHERE id=?').bind(topic.id).first()).kind,'removed');
  assert.ok(await room(ok,'creator',group.id));
});

test('deleting a private group cascades all nested history and rejects a stale aggregate receipt',async t=>{
  const {DB,request,ok,group}=await groupFixture(t);
  const first=await ok('member','group-topic',{id:id(),parent_id:group.id,title:'Первая',emoji:'1️⃣'});
  const second=await ok('creator','group-topic',{id:id(),parent_id:group.id,title:'Вторая',emoji:'2️⃣'});
  await ok('creator','group-topic/order',{parent_id:group.id,version:0,ids:[second.id,first.id]});
  await ok('member','message',{token:id(),topic_id:group.id,body:'Общий чат'});
  const firstMessage=await ok('member','message',{token:id(),topic_id:first.id,body:'Первая тема'});
  const last=await ok('member','message',{token:id(),topic_id:second.id,body:'Вторая тема'});
  await ok('member','read',{topic_id:first.id,seq:firstMessage.seq});
  const info=await ok('creator','topic/removal?id='+group.id);
  assert.equal(info.count,3);assert.equal(info.nested_count,2);assert.equal(info.through_seq,last.seq);
  const newer=await ok('member','message',{token:id(),topic_id:first.id,body:'Нельзя потерять незаметно'});
  assert.equal((await request('creator','topic/remove?region=kmv',{id:group.id,confirm:group.id,through_seq:info.through_seq})).status,409);
  const fresh=await ok('creator','topic/removal?id='+group.id);assert.equal(fresh.count,4);assert.equal(fresh.through_seq,newer.seq);
  const removal={id:group.id,confirm:group.id,through_seq:fresh.through_seq};
  await ok('creator','topic/remove?region=kmv',removal);await ok('creator','topic/remove?region=kmv',removal);
  for(const topic of [group.id,first.id,second.id]){
    assert.equal((await DB.prepare('SELECT kind FROM topics WHERE id=?').bind(topic).first()).kind,'removed');
    assert.equal(await DB.prepare('SELECT COUNT(*) n FROM messages WHERE topic_id=?').bind(topic).first('n'),0);
    assert.equal(await DB.prepare('SELECT COUNT(*) n FROM regional_reads WHERE topic_id=?').bind(topic).first('n'),0);
  }
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM settings WHERE id LIKE 'private-group/%' AND substr(id,-?)=?").bind(String(group.id).length+1,'/'+group.id).first('n'),0);
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM chat_topic_orders WHERE kind='group:'||?").bind(group.id).first('n'),0);
  assert.ok(!(await ok('member','state')).rooms.some(room=>[group.id,first.id,second.id].includes(room.id)));
});
