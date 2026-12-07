import assert from 'node:assert/strict';
import test from 'node:test';
import {database} from '../scripts/local-db.mjs';
import {handleApi} from '../src/server/api.js';
import {registrationDetails,approveFixture} from './registration-fixture.mjs';

async function board(t){
  const DB=database(),env={DB,TEAM_OWNER_EMAIL:'owner@desk.test'};
  t.after(()=>DB.close());
  const request=(who,path,body)=>handleApi(new Request('https://desk.test/api/'+path,{
    method:body?'POST':'GET',headers:{'Content-Type':'application/json','oai-authenticated-user-id':who,'oai-authenticated-user-email':who+'@desk.test'},
    body:JSON.stringify(body)
  }),env);
  async function ok(...args){
    const response=await request(...args);
    assert.equal(response.status,200,await response.clone().text());
    return response.json();
  }
  for(const who of ['owner','staff','manager']){
    await ok(who,'format/choose',{...registrationDetails(who+'@desk.test'),role:'barista',format:'brew'});
    await approveFixture(DB,who);
  }
  await ok('owner','role',{id:'manager',role:'manager'});
  const state=(who='owner',region='kmv')=>ok(who,'state?region='+region);
  const save=(who,ids,version=0,kind='topic',region='kmv')=>request(who,'topic/order?region='+region,{ids,kind,version});
  return {DB,ok,state,save};
}
const topicIds=state=>state.topics.map(topic=>topic.id);
const leadIds=state=>state.rooms.filter(topic=>topic.kind==='lead').map(topic=>topic.id);

test('only the owner sets shared topic order for a region; later messages and pins leave it in place',async t=>{
  const {ok,state,save}=await board(t);
  const original=topicIds(await state()),chosen=[...original].reverse();
  assert.deepEqual((await state()).topic_order_versions,{topic:0,lead:0});
  assert.equal((await save('staff',chosen)).status,403);
  assert.equal((await save('manager',chosen)).status,403);
  assert.equal((await save('owner',chosen)).status,200);
  assert.equal((await save('owner',chosen)).status,200); // Retry after an interrupted response.
  await ok('staff','message',{body:'Передача смены',topic_id:'kitchen',token:crypto.randomUUID()});
  await ok('manager','topic/pin',{topic_id:'kitchen',enabled:true});
  assert.deepEqual(topicIds(await state('staff')),chosen.filter(id=>!['dept:brew:kitchen','okta-cooks'].includes(id)));
  assert.deepEqual(topicIds(await state('staff','domodedovo')),original.filter(id=>!['dept:brew:kitchen','okta-cooks'].includes(id)));
  assert.equal((await state()).topic_order_versions.topic,1);
  assert(!Object.hasOwn(await state('manager'),'topic_order_versions'));
  const id=crypto.randomUUID();
  await ok('manager','topic',{id,region:'kmv',title:'Поставки',description:'',area:'all',emoji:'📦'});
  assert.deepEqual(topicIds(await state('manager')),[...chosen,id]);
  assert.equal((await save('owner',chosen,1)).status,409);
  assert.equal((await save('owner',[...chosen,id],0,'topic','domodedovo')).status,409);
  assert.deepEqual(topicIds(await state('staff','domodedovo')),original.filter(id=>!['dept:brew:kitchen','okta-cooks'].includes(id)));
});

test('concurrent edits, private conversations and unrelated ids cannot overwrite a topic list',async t=>{
  const {ok,state,save}=await board(t);
  const original=topicIds(await state()),one=[...original].reverse(),two=[...original.slice(1),original[0]];
  const results=await Promise.all([save('owner',one),save('owner',two)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  const applied=results[0].status===200?one:two;
  const dm=(await ok('owner','direct',{person_id:'staff'})).id;
  assert.equal((await save('owner',[dm,...applied.slice(1)],1)).status,409);
  assert.equal((await save('owner',[...applied,applied[0]],1)).status,400);
  assert.equal((await save('owner',[dm],0,'direct')).status,400);
  const leaders=leadIds(await state());
  assert(leaders.length>1);
  const swapped=[...leaders].reverse();
  assert.equal((await save('manager',swapped,0,'lead')).status,403);
  assert.equal((await save('owner',swapped,0,'lead','domodedovo')).status,200);
  await ok('manager','message',{body:'Обсудим смену',topic_id:'lead:brew',token:crypto.randomUUID()});
  assert.deepEqual(leadIds(await state('manager','kmv')),swapped);
  const added=await ok('manager','topic',{id:crypto.randomUUID(),kind:'lead',title:'Обмен опытом',area:'all'});
  const withNew=[...swapped,added.id];
  assert.deepEqual(leadIds(await state('manager','domodedovo')),withNew);
  assert.equal((await save('manager',[...withNew].reverse(),1,'lead')).status,403);
  assert.equal((await save('owner',swapped,1,'lead')).status,409);
  assert.equal((await save('owner',[...withNew].reverse(),1,'lead')).status,200);
  assert.deepEqual(leadIds(await state('manager')),withNew.reverse());
  assert.deepEqual(leadIds(await state('staff')),[]);
  assert.deepEqual(topicIds(await state('staff')),applied.filter(id=>!['dept:brew:kitchen','okta-cooks'].includes(id)));
});
