import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {handleApi} from '../src/server/api.js';
import {findRole} from '../src/server/role-profiles.js';
import {cafeDay} from '../src/shared.js';
import {registrationDetails,approveFixture} from './registration-fixture.mjs';

const id=()=>crypto.randomUUID();
async function fixture(t){
  const db=database(),env={DB:db,TEAM_OWNER_EMAIL:'owner@desk.test'};
  t.after(()=>db.close());
  async function request(actor,route,body){
    const headers=new Headers();
    if(actor){headers.set('oai-authenticated-user-id',actor);headers.set('oai-authenticated-user-email',actor+'@desk.test');}
    if(body!==undefined){headers.set('Content-Type','application/json');body=JSON.stringify(body);}
    return handleApi(new Request('https://desk.test/api/'+route,{headers,method:body===undefined?'GET':'POST',body}),env);
  }
  async function ok(...args){const response=await request(...args);assert.equal(response.status,200,await response.clone().text());return response.json();}
  async function join(actor,role='barista',format='brew',approved=true){
    await ok(actor,'format/choose',{...registrationDetails(actor+'@desk.test',format),format,role:'barista'});
    if(approved)await approveFixture(db,actor);
    await db.prepare('UPDATE members SET role=?,name=? WHERE id=?').bind(role,actor,actor).run();
  }
  return {db,request,ok,join};
}
function profilePayload(person,extra={}){
  return {id:person.id,revision:person.revision,name:person.name,full_name:person.full_name,
    birth_date:person.birth_date,gender:person.gender,...extra};
}

test('staff managers edit employee details and local roles without exposing owner-only accounts, notes or applications',async t=>{
  const {db,request,ok,join}=await fixture(t);
  await join('owner','manager');await join('manager','manager');await join('employee','barista');
  await join('chef','barChef');await join('fest-only','barista','fest');await join('partner','manager');
  await db.prepare("INSERT INTO settings(id) VALUES('owner/partner')").run();
  const endpoint='account/staff-profile';
  const original=(await ok('owner',endpoint+'?id=employee')).person;
  await ok('owner',endpoint,profilePayload(original,{owner_note:'Приватная синтетическая заметка'}));

  const directory=await ok('manager','account/owner-directory');
  assert(directory.role_catalog.manager.permissions.includes('tasks.manage'));
  assert(directory.members.find(person=>person.id==='employee').workplaces.length>0);
  assert(!directory.members.some(person=>person.id==='fest-only'));
  for(const actor of ['chef','employee']){
    const safe=await (await request(actor,'account/owner-directory')).json();
    assert(Array.isArray(safe.members));assert.equal(Boolean(safe.role_catalog),actor==='chef');
    for(const person of safe.members)for(const key of ['email','full_name','birth_date','gender','owner_note','phone',...(actor==='employee'?['role','role_label','is_owner']:[])])assert(!Object.hasOwn(person,key),key);
    assert.equal((await request(actor,'role/profile',{})).status,403);
  }
  const managed=await ok('manager',endpoint+'?id=employee');
  assert(!Object.hasOwn(managed.person,'owner_note'));
  assert.equal(managed.person.can_view_owner_note,false);
  assert.equal(managed.person.can_manage_owner,false);
  assert(!managed.roles.some(role=>role.id==='owner'));
  const saved=await ok('manager',endpoint,profilePayload(managed.person,{
    name:'Синтетический сотрудник',workplace:'essentuki'
  }));
  assert.deepEqual(saved,{});
  assert.equal((await db.prepare("SELECT owner_note FROM staff_registration WHERE member_id='employee'").first('owner_note')),'Приватная синтетическая заметка');
  const after=(await ok('manager',endpoint+'?id=employee')).person;
  assert.equal(after.role,'barista');assert.equal(after.dual_access,0);
  for(const patch of [{owner_note:'Недоступно'},{owner_access:true},{role:'owner'},{dual_access:true}])
    assert.equal((await request('manager',endpoint,profilePayload(after,patch))).status,400);
  assert.equal((await request('manager',endpoint+'?id=owner')).status,403);
  assert.equal((await request('manager',endpoint+'?id=partner')).status,403);
  assert.equal((await request('manager',endpoint,profilePayload(after,{id:'partner'}))).status,403);
  assert.equal((await request('manager','staff/applications')).status,403);
  assert.equal((await request('owner','staff/applications')).status,200);

  const custom='custom:'+id();
  assert.equal((await request('manager','role/profile',{id:custom,title:'Синтетическая роль',area:'all',lead:true,
    permissions:['tasks.manage','tasks.delete'],permission_matrix:2,version:0})).status,200);
  await ok('owner','role/profile',{id:custom,title:'Синтетическая роль',area:'all',lead:true,permissions:['tasks.manage','tasks.delete'],permission_matrix:2,version:0});
  assert.equal((await request('manager','role',{id:'employee',role:custom})).status,403);
  await ok('owner','role',{id:'employee',role:custom});
  assert.equal((await ok('employee','state')).viewer.role,custom);
  assert.equal((await request('manager','role',{id:'manager',role:'barista'})).status,403);
  assert.equal((await request('manager','role',{id:'owner',role:'barista'})).status,403);
  assert.equal((await request('manager','role',{id:'partner',role:'barista'})).status,403);
});

test('independent section rights are enforced and legacy role saves preserve new switches',async t=>{
  const {db,request,ok,join}=await fixture(t);
  await join('owner','manager');await join('manager','manager');
  const catalog=async()=>(await ok('owner','state')).role_catalog;
  const setRole=async permissions=>ok('owner','role/profile',{...(await catalog()).manager,permissions,permission_matrix:2});
  const task=()=>({id:id(),title:'Синтетическая задача',details:'',area:'all',audience:'everyone',
    branch:'kirova',start_date:cafeDay(),time:'09:00',repeat_mode:'once'});

  const first=task();await ok('manager','task',first);await ok('manager','removeTask',{id:first.id,version:1});
  let current=(await catalog()).manager;
  await setRole(current.permissions.filter(key=>key!=='tasks.delete'));
  const second=task();await ok('manager','task',second);
  assert.equal((await request('manager','removeTask',{id:second.id,version:1})).status,403);
  current=(await catalog()).manager;
  await ok('owner','role/profile',current);
  assert(!(await catalog()).manager.permissions.includes('tasks.delete'));
  assert.equal((await request('manager','removeTask',{id:second.id,version:1})).status,403);
  await setRole([...current.permissions,'tasks.delete']);
  current=(await catalog()).manager;
  await ok('owner','role/profile',current);
  assert((await catalog()).manager.permissions.includes('tasks.delete'));
  await ok('manager','removeTask',{id:second.id,version:1});

  current=(await catalog()).manager;
  await setRole(current.permissions.filter(key=>key!=='topics.delete'));
  const topic={id:id(),title:'Синтетическая тема',area:'all',region:'kmv'};
  await ok('manager','topic',topic);
  const removal=await ok('owner','topic/removal?id='+topic.id);
  assert.equal((await request('manager','topic/remove',{id:topic.id,confirm:topic.id,through_seq:removal.through_seq})).status,200);
  await setRole([...(await catalog()).manager.permissions,'topics.delete']);
  await ok('manager','topic/remove',{id:topic.id,confirm:topic.id,through_seq:removal.through_seq});

  current=(await catalog()).manager;
  await setRole(current.permissions.filter(key=>key!=='duties.manage'));
  const duty={id:id(),kind:'duties',title:'Синтетическая должностная',duties:'Проверить независимое право'};
  assert.equal((await request('manager','work-materials',duty)).status,403);
  await setRole([...(await catalog()).manager.permissions,'duties.manage']);
  await ok('manager','work-materials',duty);

  current=(await catalog()).manager;
  await setRole(current.permissions.filter(key=>key!=='warehouses.manage'));
  const sheet={id:'prep',version:0,url:'https://docs.google.com/spreadsheets/d/matrix/edit'};
  assert.equal((await ok('manager','warehouses')).editable,false);
  assert.equal((await request('manager','warehouses',sheet)).status,403);
  await setRole([...(await catalog()).manager.permissions,'warehouses.manage']);
  await ok('manager','warehouses',sheet);

  await db.prepare(`INSERT INTO role_profiles(id,title,title_key,area,lead,permissions,version)
    VALUES('kitchenChef','Шеф кухни','шеф кухни','kitchen',1,'["tasks.manage","materials.manage"]',1)
    ON CONFLICT(id) DO UPDATE SET permissions=excluded.permissions,version=excluded.version`).run();
  const legacy=await findRole(db,'kitchenChef');
  for(const key of ['topics.delete','tasks.delete','duties.manage','warehouses.manage'])assert(legacy.permissions.includes(key),key);
  assert(!legacy.permissions.includes('materials.delete'));
  await ok('owner','role/profile',legacy);
  const stored=await db.prepare("SELECT permissions FROM role_profiles WHERE id='kitchenChef'").first('permissions');
  for(const key of ['topics.delete','tasks.delete','duties.manage','warehouses.manage'])assert(JSON.parse(stored).includes(key),key);
  assert(JSON.parse(stored).includes('!materials.delete'));
});

test('material deletion needs its own right and remains limited by role and department',async t=>{
  const {request,ok,join}=await fixture(t);
  await join('owner','manager');await join('manager','manager');await join('chef','barChef');
  const material=(area,kind='guide')=>({id:id(),area,kind,title:'Синтетический материал',steps:'Проверить удаление'});
  const managerCard=material('kitchen');await ok('owner','material',managerCard);
  await ok('manager','material/remove',{id:managerCard.id,version:1});

  const chefCard=material('bar');await ok('chef','material',chefCard);
  assert.equal((await request('chef','material/remove',{id:chefCard.id,version:1})).status,403);
  const role=(await ok('owner','state')).role_catalog.barChef;
  const permissions=[...role.permissions.filter(key=>key!=='materials.manage'),'materials.delete'];
  await ok('owner','role/profile',{...role,permissions,permission_matrix:2});
  assert.equal((await request('chef','material',material('bar'))).status,403);
  await ok('chef','material/remove',{id:chefCard.id,version:1});

  const otherDepartment=material('kitchen');await ok('owner','material',otherDepartment);
  assert.equal((await request('chef','material/remove',{id:otherDepartment.id,version:1})).status,403);
  const note=material('bar','note');await ok('owner','material',note);
  assert.equal((await request('chef','material/remove',{id:note.id,version:1})).status,403);
});

for(const change of ['revision','permission','role','approval','format'])test('topic body race rechecks '+change+' without changing identity or publishing partially',async t=>{
 const {db,ok,join}=await fixture(t);await join('owner','manager');await join('manager','manager');await ok('manager','state');
 const base=await findRole(db,'manager');await db.prepare('INSERT INTO role_profiles(id,title,title_key,area,lead,permissions,version) VALUES(?,?,?,?,?,?,?)').bind('manager',base.title,'synthetic-manager',base.area,1,JSON.stringify(base.permissions),1).run();
 const id=crypto.randomUUID(),body={id,title:'Синтетическая тема',area:'all',region:'kmv',emoji:'☕'};
 const headers={'oai-authenticated-user-id':'manager','oai-authenticated-user-email':'manager@desk.test','content-type':'application/json'};
 const request=new Request('https://desk.test/api/topic',{method:'POST',headers,body:JSON.stringify(body)}),text=request.text.bind(request);
 request.text=async()=>{
  if(change==='revision')await db.prepare("UPDATE role_profiles SET version=version+1 WHERE id='manager'").run();
  if(change==='permission'){const row=await db.prepare("SELECT permissions FROM role_profiles WHERE id='manager'").first();await db.prepare("UPDATE role_profiles SET permissions=?,version=version+1 WHERE id='manager'").bind(JSON.stringify(JSON.parse(row.permissions).filter(p=>p!=='topics.create').concat('!topics.create'))).run();}
  if(change==='role')await db.prepare("UPDATE members SET role='barista' WHERE id='manager'").run();
  if(change==='approval')await db.prepare("UPDATE staff_registration SET approval_status='rejected' WHERE member_id='manager'").run();
  if(change==='format')await db.prepare("UPDATE members SET active_format='fest' WHERE id='manager'").run();
  return text();
 };
 const result=await handleApi(request,{DB:db,TEAM_OWNER_EMAIL:'owner@desk.test'});
 assert.equal(result.status,change==='revision'?200:403,await result.clone().text());
 const count=await db.prepare('SELECT count(*) n FROM topics WHERE id=?').bind(id).first('n');assert.equal(count,change==='revision'?1:0);
 if(change==='revision'){assert.equal((await result.json()).id,id);assert.equal((await ok('manager','topic',body)).id,id);const state=await ok('manager','state');assert.equal(state.viewer.profile.version,state.role_catalog.manager.version);}
});

test('state reconciles viewer profile with catalog read after authentication',async t=>{
 const {db,ok,join}=await fixture(t);await join('owner','manager');await join('manager','manager');await ok('manager','state');
 const {memberFor,state}=await import('../src/server/team-data.js'),env={DB:db,TEAM_OWNER_EMAIL:'owner@desk.test'},request=new Request('https://desk.test/api/state',{headers:{'oai-authenticated-user-id':'manager','oai-authenticated-user-email':'manager@desk.test'}}),viewer=await memberFor(request,env),profile=await findRole(db,'manager');
 await db.prepare('INSERT INTO role_profiles(id,title,title_key,area,lead,permissions,version) VALUES(?,?,?,?,?,?,?)').bind('manager','Synthetic refreshed manager','synthetic-refreshed','all',1,JSON.stringify(profile.permissions.filter(key=>key!=='topics.create').concat('!topics.create')),7).run();
 const result=await state(env,viewer,cafeDay(),'kmv');assert.equal(result.viewer.profile.version,7);assert.equal(result.viewer.profile.title,'Synthetic refreshed manager');assert(!result.viewer.profile.permissions.includes('topics.create'));assert.deepEqual(result.viewer.profile,result.role_catalog.manager);
});

for(const second of ['revision','permission','role','approval','removed','success-first','success-retry'])test('second topic guard distinguishes revision, revocation and committed writes: '+second,async t=>{
 const {db,ok,join}=await fixture(t);await join('owner','manager');await join('manager','manager');await ok('manager','state');
 const {memberFor,mutate}=await import('../src/server/team-data.js'),env={DB:db,TEAM_OWNER_EMAIL:'owner@desk.test'},profile=await findRole(db,'manager');
 await db.prepare('INSERT INTO role_profiles(id,title,title_key,area,lead,permissions,version) VALUES(?,?,?,?,?,?,?)').bind('manager',profile.title,'synthetic-conflict','all',1,JSON.stringify(profile.permissions),1).run();
 const viewer=await memberFor(new Request('https://desk.test/api/topic',{headers:{'oai-authenticated-user-id':'manager','oai-authenticated-user-email':'manager@desk.test'}}),env);
 if(second!=='success-first')await db.prepare("UPDATE role_profiles SET version=2 WHERE id='manager'").run();
 const prepare=db.prepare.bind(db);let attempts=0;
 db.prepare=sql=>{
  const wrap=statement=>({...statement,bind:(...args)=>wrap(statement.bind(...args)),run:async()=>{
    attempts++;
    if(attempts===2){
      if(second==='revision')await prepare("UPDATE role_profiles SET version=3 WHERE id='manager'").run();
      if(second==='permission')await prepare("UPDATE role_profiles SET version=3,permissions='[]' WHERE id='manager'").run();
      if(second==='role')await prepare("UPDATE members SET role='barista' WHERE id='manager'").run();
      if(second==='approval')await prepare("UPDATE staff_registration SET approval_status='rejected' WHERE member_id='manager'").run();
      if(second==='removed')await prepare("UPDATE members SET role='removed' WHERE id='manager'").run();
    }
    const result=await statement.run();
    if(result.meta.changes&&second.startsWith('success-'))await prepare("UPDATE role_profiles SET version=version+1,permissions='[]' WHERE id='manager'").run();
    return result;
   }});
  return sql.startsWith('INSERT INTO topics(')?wrap(prepare(sql)):prepare(sql);
 };
 const id=crypto.randomUUID(),pending=mutate('topic',{id,title:'Synthetic race',area:'all',region:'kmv'},db,viewer),committed=second.startsWith('success-');
 if(committed)assert.equal((await pending).id,id);else await assert.rejects(pending,error=>error.status===(second==='revision'?409:403));
 assert.equal(attempts,second==='success-first'?1:2);assert.equal(await db.prepare('SELECT count(*) n FROM topics WHERE id=?').bind(id).first('n'),committed?1:0);
});

test('only the five staff management roles see colleagues’ roles in the team directory of each format',async t=>{
  const {join,ok}=await fixture(t);
  await join('owner','manager');
  for(const format of ['brew','fest']){
    const employee='cook-'+format;
    await join(employee,'cook',format);
    await ok('owner','format/switch',{format});
    for(const role of ['owner','manager','kitchenChef','barChef','sousChef','barista']){
      const actor=role==='owner'?'owner':role+'-'+format;
      if(actor!=='owner')await join(actor,role,format);
      const directory=await ok(actor,'account/owner-directory');
      const person=directory.members.find(m=>m.id===employee);
      assert.ok(person,role+' '+format);
      if(role==='barista'){
        for(const key of ['role','role_label','is_owner'])assert(!Object.hasOwn(person,key),key);
        assert.equal(directory.role_catalog,undefined);
      }else{
        assert.equal(person.role,'cook',role);
        assert.equal(person.role_label,directory.role_catalog.cook.title,role);
      }
    }
  }
});
