import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {handleApi} from '../src/server/api.js';
import {handleMcp} from '../src/server/assistant.js';
import {ApiError,sha256} from '../src/server/common.js';
import {blockedFileSignature,deniedChange,recordDenied} from '../src/server/security-alerts.js';
import {approveFixture,registrationDetails} from './registration-fixture.mjs';

async function fixture(t){
  const DB=database(),env={DB,TEAM_OWNER_EMAIL:'owner@desk.test'};
  t.after(()=>DB.close());
  function call(id,path,body,headers={}){
    return handleApi(new Request('https://desk.test/api/'+path,{
      method:body?'POST':'GET',headers:{'Content-Type':'application/json',
        ...(id&&{'oai-authenticated-user-id':id,'oai-authenticated-user-email':id+'@desk.test'}),...headers},
      body:body?JSON.stringify(body):undefined
    }),env);
  }
  async function ok(id,path,body){
    const r=await call(id,path,body);assert.equal(r.status,200,await r.clone().text());return r.json();
  }
  for(const id of ['owner','lead','worker']){
    await ok(id,'format/choose',{...registrationDetails(id+'@desk.test'),format:'brew',role:'barista'});
    await approveFixture(DB,id);
  }
  await DB.prepare("UPDATE members SET role='manager' WHERE id='lead'").run();
  return {DB,env,call,ok};
}

test('authenticated denied changes notify only the owner, repeated attempts group and known data is never echoed',async t=>{
  const {DB,call,ok}=await fixture(t);
  const privateValue='private material from form';
  const denied=(id)=>call(id,'role/profile',{title:privateValue,secret:privateValue});
  assert.equal((await denied(null)).status,401);
  assert.equal((await call('worker','grants')).status,403);
  assert.equal((await call('owner','role/profile',{title:''})).status,400);
  await ok('worker','profile',{name:'Аня К.'});
  assert.equal((await ok('owner','activity')).unread_security,0);
  for(const result of await Promise.all([denied('worker'),denied('worker')]))assert.equal(result.status,403);
  const feed=await ok('owner','security/alerts');
  assert.equal(feed.items.length,1);
  const [item]=feed.items;
  assert.equal(item.kind,'roles');assert.equal(item.actor_kind,'staff');assert.equal(item.actor_name,'Аня К.');
  assert.equal(item.attempts,2);assert.equal(item.unread,1);assert(!JSON.stringify(feed).includes(privateValue));
  assert(!Object.hasOwn(item,'actor_id'));
  assert(!Object.hasOwn(await ok('lead','activity'),'unread_security'));
  assert.equal((await call('lead','security/alerts')).status,403);
  assert.equal((await call('lead','security/read',{ids:[item.id]})).status,403);
  assert.equal((await ok('owner','activity')).unread_security,2);
  await ok('owner','security/read',{ids:[item.id]});
  await denied('worker');
  const again=(await ok('owner','security/alerts')).items.find(x=>x.id===item.id);
  assert.equal(again.attempts,3);assert.equal(again.unread,0);
  await ok('owner','format/switch',{format:'fest'});
  assert.equal((await ok('owner','activity')).unread_security,1);
  assert.equal((await ok('owner','security/alerts')).items.length,2);
  assert.equal((await DB.prepare("SELECT COUNT(*) n FROM security_alerts WHERE kind='roles'").first('n')),1);
});

test('bot alerts use only an active grant identity, on REST and MCP, and cannot access the owner journal',async t=>{
  const {DB,env,call,ok}=await fixture(t),grant=crypto.randomUUID(),native=crypto.randomUUID(),token='okb_'+'a'.repeat(64);
  const secretText='secret content';
  for(const [id,channel,label] of [[grant,'api','Бот смен'],[native,'mcp','MCP команды']]){
    await ok('owner','grants/request',{id,name:label,channel,days:7,scopes:['chat.read'],account:'lead'});
  }
  await ok('owner','grants/claim',{id:grant,digest:await sha256(token)});
  const command={tool:'post_message',arguments:{topic:'bar',text:secretText,request_id:crypto.randomUUID()}};
  const headers={'X-Okta-Token':token};
  assert.equal((await call(null,'assistant/run',command,{'X-Okta-Token':'invalid'})).status,401);
  assert.equal((await call(null,'assistant/run',{tool:'chat_topics'},headers)).status,200);
  assert.equal((await call(null,'assistant/run',command,headers)).status,403);
  assert.equal((await call('owner','role',{id:'worker',role:'manager'},headers)).status,403);
  assert.equal((await call('owner','security/alerts',null,headers)).status,403);
  const rpc=await handleMcp(new Request('https://desk.test/mcp',{method:'POST',headers:{'Content-Type':'application/json',
    'oai-authenticated-user-id':'lead','oai-authenticated-user-email':'lead@desk.test'},
    body:JSON.stringify({id:2,jsonrpc:'2.0',method:'tools/call',params:{name:'create_reminder',arguments:{title:secretText}}})}),env);
  assert.equal((await rpc.json()).result.isError,true);
  const items=(await ok('owner','security/alerts')).items;
  assert.deepEqual(items.map(i=>[i.actor_kind,i.actor_name,i.kind]).sort(),[
    ['bot','Бот смен','bot_write'],['bot','Бот смен','roles'],['bot','MCP команды','bot_write']].sort());
  // Even a legacy mirror with an unset display flag stays read-only for an approved writing bot.
  await DB.prepare('UPDATE assistant_grants SET scopes=? WHERE id=?').bind(JSON.stringify(['chat.write']),grant).run();
  await DB.prepare("UPDATE topics SET official=0 WHERE id='announcements'").run();
  for(const [topic,status] of [['announcements',403],['lead:brew:news',404]]){
    const write={tool:'post_message',arguments:{topic,text:secretText,request_id:crypto.randomUUID()}};
    assert.equal((await call(null,'assistant/run',write,headers)).status,status);
  }
  const stored=(await DB.prepare('SELECT * FROM security_alerts').all()).results;
  assert(!JSON.stringify(stored).includes(secretText));assert(!JSON.stringify(stored).includes(token));
  await ok('owner','grants/revoke',{id:grant});
  assert.equal((await call(null,'assistant/run',command,headers)).status,401);
  assert.equal((await ok('owner','activity')).unread_security,4);
});

test('only verified malware signals on a write and permission-rejected sensitive changes are counted; groups expire',async t=>{
  assert.equal(deniedChange('PUT','entry/upload',blockedFileSignature('test')),'file_signature');
  assert.equal(deniedChange('GET','attachment',blockedFileSignature('test')),null);
  assert.equal(deniedChange('POST','chat-file-message',new ApiError(415,'bad format')),null);
  assert.equal(deniedChange('POST','letters/read',new ApiError(403,'denied')),null);
  const {DB,ok}=await fixture(t),now=Date.now();
  await recordDenied(DB,'staff','worker','brew','roles',now-32*86400000);
  await recordDenied(DB,'staff','worker','brew','roles',now-2*3600000);
  await recordDenied(DB,'staff','worker','brew','roles',now);
  const feed=await ok('owner','security/alerts');
  assert.equal(feed.items.length,2);assert.equal(feed.items[0].attempts,1);
  assert.equal((await ok('owner','security/alerts?before='+feed.items[0].id)).items.length,1);
  assert.equal(await DB.prepare('SELECT COUNT(*) n FROM security_alerts').first('n'),2);
});

test('a blocked write to the public announcements signals only the category; a personal letter stays anonymous',async t=>{
  const {DB,ok,call}=await fixture(t);
  await ok('worker','state');
  const visible=await DB.prepare("SELECT id FROM topics WHERE id='announcements'").first('id');
  assert.ok(visible);
  const body='private details bound only to the original channel';
  const letterId=crypto.randomUUID(),key='3'.repeat(64);
  await ok('worker','letters/create',{id:letterId,key,subject:'Лично',body,token:crypto.randomUUID()});
  assert.equal((await ok('owner','activity')).unread_security,0);
  const rejected=await call('worker','message',{topic_id:visible,body,token:crypto.randomUUID()});
  assert.equal(rejected.status,403);
  const hiddenRoom='lead:brew:news';
  assert.equal((await call('worker','thread?id='+hiddenRoom)).status,404);
  assert.equal((await call('worker','read',{topic_id:hiddenRoom,seq:1})).status,404);
  assert.equal((await call('worker','message',{topic_id:hiddenRoom,body,token:crypto.randomUUID()})).status,404);
  const [alert]=(await ok('owner','security/alerts')).items;
  assert.equal(alert.kind,'news');assert.equal(alert.attempts,2);
  const saved=JSON.stringify((await DB.prepare('SELECT * FROM security_alerts').all()).results);
  for(const value of [body,key,letterId,visible,hiddenRoom])assert(!saved.includes(value));
});
