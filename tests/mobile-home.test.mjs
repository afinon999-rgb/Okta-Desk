import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {handleApi} from '../src/server/api.js';
import {approveFixture,registrationDetails} from './registration-fixture.mjs';

test('Android home follows live approval, venue format and room membership, and returns only three bounded previews',async t=>{
  const DB=database(),env={DB,TEAM_OWNER_EMAIL:'owner@test.cafe'};
  t.after(()=>DB.close());
  function request(id,path='mobile/home',payload,extra={}){
    const headers=new Headers(extra);
    if(id){
      headers.set('oai-authenticated-user-id',id);headers.set('oai-authenticated-user-email',id+'@test.cafe');
      headers.set('oai-authenticated-user-full-name',id==='owner'?'Owner Test':id);
    }
    if(payload!==undefined)headers.set('Content-Type','application/json');
    return handleApi(new Request('https://desk.test/api/'+path,{method:payload===undefined?'GET':'POST',headers,body:JSON.stringify(payload)}),env);
  }
  async function ok(...args){
    const response=await request(...args);
    assert.equal(response.status,200,await response.clone().text());
    assert.match(response.headers.get('Cache-Control'),/no-store/);
    return response.json();
  }
  const register=(id,format)=>ok(id,'format/choose',{...registrationDetails(id+'@test.cafe',format),role:'barista',format});
  assert.equal((await request(null)).status,401);
  const first=await ok('line');assert.deepEqual(Object.keys(first),['viewer']);assert(first.viewer.registration);assert(!first.viewer.access);
  for(const [id,format] of [['owner','brew'],['line','brew'],['chef','brew'],['fest','fest']])await register(id,format);
  const pending=await ok('line');assert.deepEqual(Object.keys(pending),['viewer']);assert.equal(pending.viewer.approval,'pending');assert(!pending.viewer.access);
  for(const id of ['line','chef','fest'])await approveFixture(DB,id);
  const fest=await ok('fest');assert.deepEqual(Object.keys(fest),['viewer']);assert(fest.viewer.access);assert.equal(fest.viewer.format,'fest');
  assert.equal((await request('owner','mobile/home',{})).status,405);
  const initial=await ok('line');
  assert.deepEqual(Object.keys(initial.viewer).sort(),['access','approval','format','id','name','registration','role']);
  assert.equal(initial.viewer.role,'Бариста');assert.deepEqual(initial.mentions,{total:0,items:[]});assert.deepEqual(initial.news,[]);
  await ok('owner','role',{id:'chef',role:'barChef'});
  const dm=await ok('owner','direct',{person_id:'chef'});
  const post=(topic,body,mentions=[],region='kmv')=>ok('owner','message?region='+region,{topic_id:topic,token:crypto.randomUUID(),body,mentions});
  const tag=[{id:'chef',label:'chef',start:0}];
  await post('bar','@chef проверь бар',tag,'domodedovo');
  await post(dm.id,'@chef личное',tag);
  await post('lead:brew','@chef руководству',tag);
  const long='Объявление '+ 'а'.repeat(260);
  for(const n of [1,2,3,4])await post('lead:brew:news',long+n,[],n%2?'kmv':'domodedovo');
  const home=await ok('chef');
  assert.deepEqual(home.mentions.items.map(item=>item.topic_id),['lead:brew',dm.id,'bar']);assert.equal(home.mentions.total,3);
  const shape=['author','body','created_at','region','seq','topic','topic_id'];
  assert(home.news.every(item=>item.body.length<=250&&item.author==='Owner Test'&&Object.keys(item).sort().join()===shape.join()));
  assert.equal(home.news.length,3);assert.deepEqual(home.news.map(item=>item.region),['both','both','both']);
  assert(home.mentions.items.every(item=>Object.keys(item).sort().join()===shape.join()));
  assert.deepEqual((await ok('line')).mentions,{total:0,items:[]});
  await ok('owner','role',{id:'chef',role:'barista'});
  assert.deepEqual((await ok('chef')).mentions.items.map(item=>item.topic_id),[dm.id,'bar']);
  await ok('chef','mentions/read',{seq:home.mentions.items[1].seq});
  assert.deepEqual((await ok('chef')).mentions.items.map(item=>item.topic_id),['bar']);
  await DB.prepare("UPDATE staff_registration SET approval_status='declined' WHERE member_id='chef'").run();
  const declined=await ok('chef');assert.deepEqual(Object.keys(declined),['viewer']);assert.equal(declined.viewer.approval,'declined');assert(!declined.viewer.access);
});
