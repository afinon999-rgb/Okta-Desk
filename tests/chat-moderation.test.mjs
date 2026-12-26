import assert from 'node:assert/strict';
import test from 'node:test';
import {database} from '../scripts/local-db.mjs';
import {handleApi} from '../src/server/api.js';
import {handleMcp} from '../src/server/assistant.js';
import {pdfFile} from './media-samples.mjs';
import {registrationDetails,approveFixture} from './registration-fixture.mjs';

async function board(t){
  const db=database(),env={DB:db,TEAM_OWNER_EMAIL:'owner@desk.test'};
  t.after(()=>db.close());
  const headers=id=>({'oai-authenticated-user-id':id,'oai-authenticated-user-email':id+'@desk.test'});
  function req(id,path,body){
    const form=body instanceof FormData;
    return handleApi(new Request('https://desk.test/api/'+path,{method:body?'POST':'GET',
      headers:{...headers(id),...body&&!form&&{'Content-Type':'application/json'}},body:form?body:JSON.stringify(body)}),env);
  }
  async function json(...args){const res=await req(...args);assert.equal(res.status,200,await res.clone().text());return res.json();}
  for(const [id,role,format] of [['owner','barista'],['chef','barista'],['barista','barista'],['kitchen','cook'],['chief','cook'],['pending','cook'],['fest','barista','fest']]){
    await json(id,'format/choose',{format:format||'brew',role,...registrationDetails(id+'@desk.test',format)});
    if(id!=='pending')await approveFixture(db,id);
  }
  await json('owner','state');
  await json('owner','role',{id:'chef',role:'barChef'});
  await json('owner','role',{id:'chief',role:'kitchenChef'});
  const manage=(id,target,duration='hour',version=0,topic='bar',region='kmv')=>req(id,'chat/moderation?region='+region,{topic_id:topic,member_id:target,duration,version});
  const thread=(id,topic='bar',region='kmv')=>json(id,'thread?'+new URLSearchParams({id:topic,region}));
  const roster=(id,topic='bar',region='kmv')=>json(id,'chat/moderation?'+new URLSearchParams({topic_id:topic,region}));
  const post=(id,topic='bar',region='kmv',rest={})=>req(id,'message?region='+region,{topic_id:topic,token:crypto.randomUUID(),body:'Сообщение',...rest});
  return {db,env,req,json,thread,roster,manage,post,headers};
}

test('only approved leaders with the assigned function manage eligible staff, with owner, peers, DMs and leadership protected',async t=>{
  const {req,json,thread,roster,manage,post}=await board(t);
  assert.equal((await thread('chef')).moderation.can_manage,true);
  assert.deepEqual((await roster('chef')).members.map(p=>p.id).sort(),['barista','fest']);
  assert.deepEqual((await roster('owner','lead:brew')).members.map(p=>p.id).sort(),['chef','chief']);
  for(const id of ['owner','chief','chef','kitchen','pending'])assert.equal((await manage('chef',id)).status,403);
  for(const id of ['barista','pending','fest'])assert.equal((await manage(id,'kitchen')).status,403);
  assert.equal((await req('barista','chat/moderation?topic_id=bar')).status,403);
  assert.equal((await thread('chef','lead:brew')).moderation.can_manage,false);
  assert.equal((await manage('chef','chief','hour',0,'lead:brew')).status,403);
  assert.equal((await manage('owner','barista','hour',0,'lead:brew')).status,403);
  assert.equal((await manage('owner','chef','unlimited',0,'lead:brew')).status,200);
  assert.deepEqual((await thread('chef','lead:brew','domodedovo')).moderation.self,{until:null});
  assert.equal((await post('chef','lead:brew','domodedovo')).status,403);
  assert.equal((await post('chief','lead:brew')).status,200);
  assert.equal((await req('barista','thread?id=lead:brew')).status,404);
  const {id}=await json('chef','direct',{person_id:'barista'});
  assert.deepEqual((await thread('chef',id)).moderation,{can_manage:false,self:null});
  assert.equal((await manage('chef','barista','unlimited',0,id)).status,403);
  assert.equal((await post('chef',id)).status,200);
  const {role_catalog}=await json('owner','state'),profile=role_catalog.barChef;
  await json('owner','role/profile',{...profile,permissions:profile.permissions.filter(key=>key!=='chat.mute')});
  assert.equal((await thread('chef')).moderation.can_manage,false);
  assert.equal((await manage('chef','barista')).status,403);
});

test('one chat and region stay read-only, mentions and queued sends are denied, files and notifications cannot outlive a denied send',async t=>{
  const {db,env,req,json,thread,manage,post,headers}=await board(t);
  const base=await (await post('chef')).json(),objects=new Set();
  let putCount=0;
  env.BUCKET={put:async(key,bytes)=>{putCount++;objects.add(key);assert.equal((await manage('chef','barista','unlimited')).status,200);return {size:bytes.byteLength};},
    delete:async keys=>{for(const key of Array.isArray(keys)?keys:[keys])objects.delete(key);}};
  function file(){const form=new FormData();form.append('file',new Blob([pdfFile()]),'Файл.pdf');form.append('message',JSON.stringify({body:'',token:crypto.randomUUID()}));return form;}
  const before=await db.prepare('SELECT count(*) n FROM messages').first('n');
  // The moderator acts while storage is writing, after the initial upload permission check.
  assert.equal((await req('barista','chat-file-message?topic=bar',file())).status,403);
  assert.equal(objects.size,0);assert.equal(putCount,1);
  assert.equal((await req('barista','chat-file-message?topic=bar',file())).status,403);assert.equal(putCount,1);
  assert.equal(await db.prepare('SELECT count(*) n FROM chat_files').first('n'),0);
  const alerts=await db.prepare('SELECT COUNT(*) n FROM message_mentions').first('n');
  const queued={token:crypto.randomUUID(),body:'@chef',mentions:[{id:'chef',label:'chef',start:0}],reply_to:base.seq};
  for(let i=0;i<2;i++)assert.equal((await post('barista','bar','kmv',queued)).status,403);
  assert.equal(await db.prepare('SELECT count(*) n FROM messages').first('n'),before);
  assert.equal(await db.prepare('SELECT count(*) n FROM message_mentions').first('n'),alerts);
  assert((await thread('barista')).messages.some(m=>m.seq===base.seq));
  assert.deepEqual((await json('barista','thread?id=bar&around='+base.seq)).moderation,{can_manage:false,self:{until:null}});
  assert.equal((await thread('barista','bar','domodedovo')).moderation.self,null);
  assert.equal((await thread('chef')).moderation.self,null);
  assert.equal((await post('barista','bar','domodedovo')).status,200);
  assert.equal((await post('barista','handover')).status,200);
  const {id}=await json('barista','direct',{person_id:'chef'});
  assert.equal((await post('barista',id)).status,200);
  await json('owner','grants/request',{id:crypto.randomUUID(),name:'Помощник',channel:'mcp',account:'barista',scopes:['chat.write'],days:7});
  async function bot(region){
    const response=await handleMcp(new Request('https://desk.test/mcp',{method:'POST',headers:{...headers('barista'),'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'post_message',arguments:{request_id:crypto.randomUUID(),topic:'bar',region,text:'Проверка'}}})}),env);
    return (await response.json()).result;
  }
  assert.equal((await bot('kmv')).isError,true);assert(!(await bot('domodedovo')).isError);
});

test('timed expiry, concurrent moderators, stale offline update and unmuting preserve scope when a single-region topic moves',async t=>{
  const {db,json,roster,manage,post,thread}=await board(t);
  const id=crypto.randomUUID();await json('owner','topic',{id,title:'Сезон',area:'bar',region:'kmv'});
  const start=Date.now();const updates=await Promise.all([manage('chef','barista','hour',0,id),manage('owner','barista','day',0,id)]);
  assert.deepEqual(updates.map(r=>r.status).sort(),[200,409]);
  const time=(await updates.find(r=>r.status===200).json()).mute.until;
  assert([3600000,86400000].some(d=>time>=start+d&&time<=Date.now()+d));
  assert.equal((await manage('owner','barista','unlimited',0,id,'domodedovo')).status,404);
  await json('owner','topic/move',{id,region:'domodedovo'});
  assert.equal((await thread('barista',id,'domodedovo')).moderation.self.until,time);
  assert.equal((await post('barista',id,'domodedovo')).status,403);
  await db.prepare("UPDATE chat_mutes SET until=? WHERE topic_id=? AND region='global' AND member_id='barista'").bind(Date.now()-1,id).run();
  assert.equal((await thread('barista',id,'domodedovo')).moderation.self,null);
  assert.equal((await post('barista',id,'domodedovo')).status,200);
  const member=(await roster('chef',id,'domodedovo')).members.find(p=>p.id==='barista');assert.equal(member.version,1);assert.equal(member.mute,null);
  assert.equal((await manage('chef','barista','unlimited',1,id,'domodedovo')).status,200);
  assert.deepEqual((await thread('barista',id,'domodedovo')).moderation.self,{until:null});
  assert.equal((await manage('owner','barista','off',2,id,'domodedovo')).status,200);
  assert.equal((await manage('chef','barista','unlimited',1,id,'domodedovo')).status,409);
  assert.equal((await post('barista',id,'domodedovo')).status,200);
});
