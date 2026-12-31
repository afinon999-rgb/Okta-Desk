import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {handleApi} from '../src/server/api.js';
import {approveFixture,registrationDetails} from './registration-fixture.mjs';
import {saveManualPayroll} from '../src/server/payroll-manual.js';
import {saveProfileExtras,staffGrants} from '../src/server/staff-delegation.js';
const uid=()=>crypto.randomUUID();
async function fixture(t){
 const db=database(),env={DB:db,TEAM_OWNER_EMAIL:'owner@bottom.test'};t.after(()=>db.close());
 async function call(user,path,body){return handleApi(new Request('https://bottom.test/api/'+path,{method:body===undefined?'GET':'POST',headers:{origin:'https://bottom.test','content-type':'application/json','oai-authenticated-user-id':user,'oai-authenticated-user-email':user+'@bottom.test'},...(body===undefined?{}:{body:JSON.stringify(body)})}),env);}
 async function ok(...args){const r=await call(...args);assert.equal(r.status,200,await r.clone().text());return r.json();}
 for(const user of ['owner','chef','worker','peer']){await ok(user,'format/choose',{...registrationDetails(user+'@bottom.test'),format:'brew',role:'barista'});await approveFixture(db,user);}
 await db.prepare("UPDATE members SET role='sousChef' WHERE id='chef'").run();await db.prepare("UPDATE members SET role='cook' WHERE id='worker'").run();
 return {db,env,call,ok};
}
test('delegated staff access is explicit, separated, role bound and revocable without changing payroll',async t=>{
 const {db,env,call,ok}=await fixture(t);
 assert.equal((await ok('chef','state')).viewer.payroll_grant,false);
 assert.equal((await call('chef','account/staff-profile?id=worker')).status,200);
 assert.equal((await call('chef','payroll')).status,403);
 const grant={id:'chef',action:'grant',scope:'profiles',role:'sousChef',confirm:true};
 assert.equal((await call('peer','account/profile-extras',grant)).status,403);
 assert.equal((await call('owner','account/profile-extras',{...grant,confirm:false})).status,400);
 await ok('owner','account/profile-extras',grant);
 const {person}=await ok('chef','account/staff-profile?id=worker');assert.equal(person.can_assign,true);assert.equal(person.email,undefined);assert.equal(person.owner_note,undefined);
 const fields={id:'worker',revision:person.revision,name:'Тестовая кухня',full_name:person.full_name,birth_date:person.birth_date,gender:person.gender};
 await ok('chef','account/staff-profile',fields);
 const current=(await ok('chef','account/staff-profile?id=worker')).person;
 assert.equal((await call('chef','account/staff-profile',{...fields,revision:current.revision,role:'owner'})).status,400);

 assert.equal((await call('chef','account/staff-profile?id=peer')).status,200);
 for(const id of ['chef','owner'])assert.equal((await call('chef','account/staff-profile?id='+id)).status,403);
 assert.equal((await call('chef','role',{id:'worker',role:'manager'})).status,403);
 assert.equal((await call('chef','payroll')).status,403);
 await ok('owner','account/profile-extras',{...grant,scope:'payroll'});
 assert.equal((await ok('chef','state')).viewer.payroll_grant,true);await ok('chef','payroll');
 assert.equal((await call('chef','payroll/matrix')).status,403);
 const bonus={action:'bonus',week:'2026-12-19',date:'2026-12-19',id:uid(),person:'worker',amount:'10',note:'Синтетика'};
 await ok('chef','payroll',bonus);await ok('chef','payroll',bonus);
 for(const person of ['chef','owner'])assert.equal((await call('chef','payroll',{...bonus,id:uid(),person})).status,403);
 assert.equal((await call('chef','payroll',{action:'add-person',week:bonus.week,name:'Сторонний тест'})).status,403);

 const rate={id:'worker',action:'rate',amount:'125,50',unit:'за час',token:uid(),confirm:true};
 const saved=await ok('chef','account/profile-extras',rate);assert.equal(saved.rates[0].amount,12550);await ok('chef','account/profile-extras',rate);assert.equal((await ok('chef','account/profile-extras?id=worker')).rates.length,1);
 for(const id of ['chef','owner'])assert.equal((await call('chef','account/profile-extras',{...rate,id,token:uid()})).status,404);
 const grants=await staffGrants(db,{id:'chef',role:'sousChef',staff_access:true,active_format:'brew'});
 const stale={id:'chef',active_format:'brew',...grants};
 await ok('owner','account/profile-extras',{...grant,scope:'payroll',action:'revoke'});
 await assert.rejects(saveManualPayroll(db,stale,'2026-12-19','2026-12-25',{action:'bonus',id:uid(),person:'worker',amount:'10',date:'2026-12-19',note:'Тест'},[{id:'worker',full_name:'Тест'}],[],Date.now()),e=>e.status===409);
 await assert.rejects(saveProfileExtras(db,stale,{...rate,token:uid()}));
 assert.equal((await call('chef','payroll')).status,403);
 await ok('owner','account/profile-extras',{...grant,action:'revoke'});
 const {saveOwnerProfile}=await import('../src/server/owner-profiles.js');
 await assert.rejects(saveOwnerProfile(env,{id:'chef',role:'sousChef',staff_access:true,active_format:'brew',profile_grant:true},{...fields,name:'Не должно сохраниться',revision:current.revision}),e=>e.status===409);
 await ok('owner','role',{id:'chef',role:'barista'});await ok('owner','role',{id:'chef',role:'sousChef'});
 assert.equal((await ok('chef','state')).viewer.profile_grant,false);
});
test('expense choice is private to author and wallet, explicit only, repeat safe and resettable',async t=>{
 // Just after midnight in Moscow the UTC month still points to December.
 t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-31T21:05:00Z')});
 const {ok}=await fixture(t),wallet='personal:owner',description='  Своя   Покупка ',id=uid();
 const add={action:'add',id,wallet,description,amount_kopecks:500,category:'home',learn_choice:true};await ok('owner','expenses',add);
 const suggest=(user,wallet)=>ok(user,'expenses/suggestion',{wallet,description:'своя покупка'});
 assert.deepEqual(await suggest('owner',wallet),{category:'home',learned:true});
 assert.deepEqual(await suggest('owner','shared:owner'),{category:'other',learned:false});
 assert.deepEqual(await suggest('peer','personal:peer'),{category:'other',learned:false});
 await ok('owner','expenses',{...add,id:uid(),category:'groceries',learn_choice:false});assert.equal((await suggest('owner',wallet)).category,'home');
 await ok('owner','expenses',{...add,id:uid(),category:'shops'});await ok('owner','expenses',add);assert.equal((await suggest('owner',wallet)).category,'shops');
 await ok('owner','expenses',{...add,id:uid(),category:'other',learn_choice:false,forget_choice:true});assert.deepEqual(await suggest('owner',wallet),{category:'other',learned:false});
 await ok('owner','expenses',{...add,id:uid(),category:'pharmacy'});assert.equal((await suggest('owner',wallet)).category,'pharmacy');
 await ok('owner','expenses',{action:'add',id:uid(),wallet,text:'Своя покупка 20'});
 const ledger=await ok('owner','expenses/ledger?'+new URLSearchParams({wallet,month:'2027-01'}));
 assert.equal(ledger.items[0].day,'2027-01-01');
 assert.equal(ledger.items[0].category,'pharmacy');
});

test('mobile viewport ignores resting visual gaps and restores after keyboard and rotation',async()=>{
 const {readFileSync}=await import('node:fs');const vm=await import('node:vm');
 const frames=[],events=new Map(),styles=new Map(),attributes=new Map();let editing=false;
 const root={clientWidth:393,clientHeight:852,style:{setProperty:(k,v)=>styles.set(k,v)},toggleAttribute:(k,v)=>attributes.set(k,v)};
 const viewport={height:762,scale:1,offsetTop:0,addEventListener:(k,fn)=>events.set(k,fn)};
 const document={documentElement:root,activeElement:{matches:()=>editing,closest:()=>null},querySelector:()=>null,addEventListener:(k,fn)=>events.set(k,fn)};
 const window={visualViewport:viewport,innerHeight:852,addEventListener:()=>{}};
 const source=readFileSync(new URL('../src/client/viewport.js',import.meta.url),'utf8').replace("import { useLayoutEffect } from 'react';",'').replace('export function','function');
 vm.runInNewContext(source+'\nuseMobileViewport();',{document,window,useLayoutEffect:fn=>fn(),performance:{now:()=>0},requestAnimationFrame:fn=>{frames.push(fn);return frames.length;},setTimeout:()=>1,clearTimeout:()=>{}});
 function measure(){events.get('resize')({type:'resize'});while(frames.length)frames.shift()();}
 assert.equal(attributes.get('data-viewport-pan'),false);assert.equal(styles.get('--visible-height'),'852px');
 editing=true;viewport.height=420;measure();assert.equal(attributes.get('data-viewport-pan'),true);assert.equal(styles.get('--visible-height'),'420px');
 editing=false;measure();assert.equal(attributes.get('data-viewport-pan'),true);assert.equal(styles.get('--visible-height'),'420px');
 viewport.height=762;measure();assert.equal(attributes.get('data-viewport-pan'),false);assert.equal(styles.get('--covered-bottom'),'0px');
 root.clientWidth=852;root.clientHeight=393;viewport.height=303;measure();assert.equal(attributes.get('data-viewport-pan'),false);assert.equal(styles.get('--visible-height'),'393px');
 viewport.height=193;viewport.offsetTop=40;measure();assert.equal(attributes.get('data-viewport-pan'),true);assert.equal(styles.get('--visible-top'),'40px');
});

test('payroll delegation retains existing leader comments while keeping them closed to nonleaders',async t=>{
 const {ok,call}=await fixture(t),week='2026-12-19';
 await ok('owner','payroll',{action:'bonus',week,date:week,id:uid(),person:'worker',amount:'10',note:'Синтетика'});
 const comment=()=>({action:'comment',id:uid(),week,person:'worker',comment:'Синтетическая проверка'});
 await ok('owner','account/profile-extras',{id:'chef',action:'grant',scope:'payroll',role:'sousChef',confirm:true});
 assert.equal((await call('chef','payroll',comment())).status,403);
 await ok('owner','role',{id:'chef',role:'barChef'});
 await ok('chef','payroll',comment());
 await ok('owner','account/profile-extras',{id:'chef',action:'grant',scope:'payroll',role:'barChef',confirm:true});
 await ok('chef','payroll',comment());
});

test('profile delegation preserves the existing directory field boundary before grant and after revoke',async t=>{
 const {db,call,ok}=await fixture(t);
 await ok('manager','format/choose',{...registrationDetails('manager@bottom.test'),format:'brew',role:'barista'});
 await approveFixture(db,'manager');
 await db.prepare("UPDATE members SET role='manager' WHERE id='manager'").run();
 const directory=user=>ok(user,'account/owner-directory');
 const delegatedBefore=await directory('chef');
 const privilegedBefore={owner:await directory('owner'),manager:await directory('manager')};
 const privateFields=['email','gender','owner_note','birth_date'];
 function minimal(result){
  assert(result.role_catalog.manager);
  for(const person of result.members)for(const field of privateFields)assert.equal(Object.hasOwn(person,field),false,person.id+' '+field);
  for(const id of ['worker','peer','owner'])assert(result.members.some(person=>person.id===id));
 }
 minimal(delegatedBefore);
 for(const result of Object.values(privilegedBefore)){
  assert(result.role_catalog.manager);
  for(const id of ['worker','peer','owner']){
   const person=result.members.find(person=>person.id===id);
   assert(Object.hasOwn(person,'workplace'));
   assert(Array.isArray(person.workplaces));
  }
 }
 const grant={id:'chef',action:'grant',scope:'profiles',role:'sousChef',confirm:true};
 await ok('owner','account/profile-extras',grant);
 const delegatedAfter=await directory('chef');minimal(delegatedAfter);
 assert.deepEqual(delegatedAfter,delegatedBefore);
 const {person}=await ok('chef','account/staff-profile?id=worker');
 assert.equal(person.id,'worker');assert(Array.isArray(person.workplaces));
 assert.equal((await call('chef','account/staff-profile?id=owner')).status,403);
 assert.equal((await call('chef','account/staff-profile?id=peer')).status,200);
 for(const actor of ['owner','manager'])assert.deepEqual(await directory(actor),privilegedBefore[actor]);
 await ok('owner','account/profile-extras',{...grant,action:'revoke'});
 const revoked=await directory('chef');minimal(revoked);assert.deepEqual(revoked,delegatedBefore);
 assert.equal((await call('chef','account/staff-profile?id=worker')).status,200);
 for(const actor of ['owner','manager'])assert.deepEqual(await directory(actor),privilegedBefore[actor]);
});
