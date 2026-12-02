import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {handleApi} from '../src/server/api.js';
import {parseRoute} from '../src/client/navigation.js';
import {registrationDetails,approveFixture} from './registration-fixture.mjs';

test('only the owner sees the registration count in both formats, before the applicant sends a note',async t=>{
  const DB=database(),env={DB,TEAM_OWNER_EMAIL:'owner@desk.test'};
  t.after(()=>DB.close());
  const call=(id,path,body)=>handleApi(new Request('https://desk.test/api/'+path,{
    method:body?'POST':'GET',
    headers:{'Content-Type':'application/json','oai-authenticated-user-id':id,'oai-authenticated-user-email':id+'@desk.test'},
    body:body?JSON.stringify(body):undefined
  }),env);
  async function ok(id,path,body){
    const response=await call(id,path,body);
    assert.equal(response.status,200,await response.clone().text());
    return response.json();
  }
  const signup=(id,format)=>ok(id,'format/choose',{...registrationDetails(id+'@desk.test',format),format,role:'barista'});
  await signup('owner','brew');
  await signup('lead','brew');await approveFixture(DB,'lead');
  await DB.prepare("UPDATE members SET role='manager' WHERE id='lead'").run();
  await signup('colleague','fest');await approveFixture(DB,'colleague');

  assert.equal((await ok('owner','state')).pending_applications,0);
  await signup('applicant','fest');
  let state=await ok('owner','state');
  assert.equal(state.pending_applications,1);
  assert(state.application_contact_at>0);
  const list=await ok('owner','staff/applications');
  assert.deepEqual(list.applications.filter(a=>a.status==='pending').map(a=>a.id),['applicant']);
  for(const id of ['applicant','lead','colleague']){
    const privateState=await ok(id,'state');
    assert(!Object.hasOwn(privateState,'pending_applications'));
    assert(!Object.hasOwn(privateState,'application_contact_at'));
    assert(!privateState.members.some(m=>m.id==='applicant'));
    assert.equal((await call(id,'staff/applications')).status,403);
  }
  await ok('applicant','staff/contact',{note:'Хочу присоединиться к команде.'});
  await ok('owner','format/switch',{format:'fest'});
  state=await ok('owner','state');
  assert.equal(state.pending_applications,1);
  assert(state.application_contact_at>0);
  await ok('owner','staff/decision',{id:'applicant',previous:'pending',status:'declined'});
  assert.equal((await ok('owner','state')).pending_applications,0);
});

test('the queue notification opens the applications tab directly',()=>{
  assert.deepEqual(parseRoute('#settings/team/applications'),{name:'team',id:'applications',day:''});
  assert.deepEqual(parseRoute('#settings/team'),{name:'team',id:'',day:''});
});
