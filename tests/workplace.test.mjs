import assert from 'node:assert/strict';
import test from 'node:test';
import {database} from '../scripts/local-db.mjs';
import {handleApi} from '../src/server/api.js';
import {registrationDetails} from './registration-fixture.mjs';

const origin='https://desk.test';
function fixture(t){
  const DB=database();
  t.after(()=>DB.close());
  const env={DB,TEAM_OWNER_EMAIL:'owner@desk.test'};
  const request=(route,body,user)=>{
    const headers={origin,'content-type':'application/json'};
    if(user){
      headers['oai-authenticated-user-id']=user;
      headers['oai-authenticated-user-email']=user+'@desk.test';
    }
    return handleApi(new Request(origin+'/api/'+route,{headers,method:body===undefined?'GET':'POST',
      body:body===undefined?undefined:JSON.stringify(body)}),env);
  };
  const ok=async(...args)=>{const response=await request(...args);assert.equal(response.status,200,await response.clone().text());return response.json();};
  const nativeForm=(user,format,workplace)=>({...registrationDetails(user+'@desk.test',format),role:'barista',format,workplace});
  return {DB,request,ok,nativeForm};
}

test('guest directory separates retail venues from shared internal workplaces before the first staff login',async t=>{
  const {DB,ok,request}=fixture(t);
  const {workplaces,internalWorkplaces}=await ok('auth/workplaces?format=brew');
  assert.equal(workplaces.length,4);
  assert(workplaces.every(v=>Object.keys(v).sort().join(',')==='id,name'));
  assert.match(workplaces.find(v=>v.id==='kirova').name,/Пятигорск.*Кирова/);
  assert.deepEqual(internalWorkplaces,[
    {id:'internal:training-center',name:'Тренинг Центр'},
    {id:'internal:prep-kitchen',name:'ЗЦ'}
  ]);
  assert.deepEqual(await ok('auth/workplaces?format=fest'),{workplaces:[],internalWorkplaces});
  assert.equal(await DB.prepare('SELECT count(*) n FROM members').first('n'),0);
  assert.equal((await request('auth/workplaces?format=other')).status,400);
  assert.equal((await request('auth/workplaces?format=brew',{})).status,405);
  await DB.prepare("INSERT INTO venues(id,workspace,city,place,address,map) VALUES ('terminal','fest','airport','Домодедово','Терминал 1','')").run();
  assert.deepEqual(await ok('auth/workplaces?format=fest'),{workplaces:[{id:'terminal',name:'Домодедово · Терминал 1'}],internalWorkplaces});
});

test('shared departments persist through both approval paths and profile edits, with no operational venue',async t=>{
  const {DB,ok,request,nativeForm}=fixture(t);
  const training='internal:training-center',kitchen='internal:prep-kitchen';
  await ok('format/choose',nativeForm('owner','brew','kirova'),'owner');
  await ok('auth/apply',{...nativeForm('email','brew',training),note:'Прошу доступ',password:'registration test password'});
  await ok('format/choose',nativeForm('site','fest',kitchen),'site');
  // Profiles and the task venue created before the rename keep their original identifiers.
  await DB.prepare('UPDATE staff_registration SET workplace_name=? WHERE member_id=?').bind('Заготовочный Цех','site').run();
  await DB.prepare('UPDATE staff_registration SET extra_workplaces=? WHERE member_id=?')
    .bind(JSON.stringify([{id:kitchen,name:'Заготовочный цех'}]),'owner').run();
  await ok('staff/contact',{note:'Прошу доступ'},'site');
  const applications=(await ok('staff/applications',undefined,'owner')).applications;
  const email=applications.find(a=>a.email==='email@desk.test');
  assert.equal(email.workplace_name,'Тренинг Центр');
  assert.equal(applications.find(a=>a.id==='site').workplace_name,'ЗЦ');
  await ok('staff/email-decision',{id:email.id,status:'approved',format:'fest',role:'barista'},'owner');
  await ok('staff/decision',{id:'site',status:'approved',format:'brew',role:'cook'},'owner');
  assert.equal((await DB.prepare('SELECT workplace FROM staff_registration WHERE member_id=?').bind(email.id).first('workplace')),training);
  assert.equal((await ok('state',undefined,'site')).viewer.workplace_name,'ЗЦ');
  assert.deepEqual(await ok('account/workplace',{workplace:training},'site'),{workplace:training,workplace_name:'Тренинг Центр'});
  const ownerState=await ok('state',undefined,'owner');
  assert.deepEqual(ownerState.viewer.workplaces.find(p=>p.id===kitchen),{id:kitchen,name:'ЗЦ'});
  assert.equal(ownerState.viewer.task_locations.find(p=>p.id===kitchen).place,'ЗЦ');
  assert.equal(ownerState.members.find(m=>m.id==='site').workplace_name,'Тренинг Центр');
  const venues=ownerState.viewer.locations.map(l=>l.id);
  const folders=(await ok('invoice-folders',undefined,'owner')).folders.map(f=>f.branch);
  for(const department of [training,kitchen]){
    assert(!venues.includes(department));
    assert.equal(folders.includes(department),department===kitchen);
    const date='2026-11-21';
    assert.equal((await request('schedule?view=week&day='+date+'&branch='+department,undefined,'owner')).status,400);
    const task=await request('task',{id:crypto.randomUUID(),branch:department,area:'kitchen',title:'Проверить рабочее место',
      audience:'everyone',repeat_mode:'once',start_date:date,time:'09:00'},'owner');
    if(department===kitchen)assert.equal(task.status,200,await task.text());
    else{assert.equal(task.status,400);assert.match(await task.text(),/действующую точку/);}
  }
  assert.equal((await request('format/choose',nativeForm('bad','fest','internal:unknown'),'bad')).status,400);
});

test('both registration paths validate the workplace for the selected format and persist what the reviewer sees',async t=>{
  const {DB,request,ok,nativeForm}=fixture(t);
  await ok('format/choose',nativeForm('owner','brew','essentuki'),'owner');
  const emailForm={...nativeForm('email','brew','kirova'),note:'Заявка сотрудника',password:'workplace test password'};
  for(const bad of [undefined,'Неизвестная точка']){
    assert.equal((await request('auth/apply',{...emailForm,workplace:bad})).status,400);
    assert.equal((await request('format/choose',nativeForm('new','brew',bad),'new')).status,400);
  }
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM staff_registration WHERE member_id='new' OR email='email@desk.test'").first('n'),0);
  await ok('auth/apply',emailForm);
  for(const bad of [' ','1','kirova']){
    assert.equal((await request('format/choose',nativeForm('new','fest',bad),'new')).status,400);
  }
  await ok('format/choose',nativeForm('new','fest','  Бар   на площади  '),'new');
  await ok('staff/contact',{note:'Новая точка'},'new');
  const queue=(await ok('staff/applications',undefined,'owner')).applications;
  const applicant=queue.find(r=>r.email==='email@desk.test');
  assert.equal(applicant.workplace,'kirova');
  assert.match(applicant.workplace_name,/Пятигорск.*Кирова/);
  assert.equal(queue.find(r=>r.id==='new').workplace_name,'Бар на площади');
  assert.equal((await request('account/workplace',{workplace:'Другая точка'},'new')).status,403);
  await ok('staff/decision',{id:'new',status:'approved',format:'brew',role:'cook'},'owner');
  let {viewer}=await ok('state',undefined,'new');
  assert.equal(viewer.home_format,'brew');
  assert.equal(viewer.workplace,null);
  assert.equal(viewer.workplace_name,null);
  await ok('staff/email-decision',{id:applicant.id,status:'approved',format:'both',role:'barista'},'owner');
  for(const member of ['state','account/team']){
    const list=(await ok(member,undefined,'owner')).members;
    assert(list.some(m=>m.id===applicant.id&&m.workplace==='kirova'&&m.workplace_name===applicant.workplace_name));
  }
  const staffDirectory=(await ok('state',undefined,'new')).members;
  assert(staffDirectory.every(m=>!Object.hasOwn(m,'workplace')&&!Object.hasOwn(m,'workplace_name')));
  await DB.prepare("INSERT INTO venues(id,workspace,city,place,address,map) VALUES ('airport','fest','airport','Домодедово','Аэропорт','')").run();
  assert.equal((await request('auth/apply',{...emailForm,format:'fest',workplace:'Другая точка'})).status,400);
  assert.equal((await request('format/choose',nativeForm('other','brew','airport'),'other')).status,400);
  await ok('format/choose',nativeForm('other','fest','airport'),'other');
});

test('legacy accounts retain access and an approved employee can change only their own home-format workplace',async t=>{
  const {DB,request,ok,nativeForm}=fixture(t);
  await ok('format/choose',nativeForm('owner','brew','kirova'),'owner');
  await DB.batch([
    DB.prepare("INSERT INTO members(id,name,role,joined_at,home_format,active_format,dual_access,role_confirmed) VALUES('legacy','Сотрудник','barista',1,'brew','fest',1,1)"),
    DB.prepare("INSERT INTO staff_registration(member_id,email,full_name,birth_date,gender,approval_status) VALUES('legacy','legacy@desk.test','Иван Иванов','1990-01-01','male','approved')")
  ]);
  const before=(await ok('state',undefined,'legacy')).viewer;
  assert.equal(before.needs_registration,false);
  assert(before.staff_access);
  assert.equal(before.workplace_name,null);
  assert.equal((await request('account/workplace',{workplace:'Фест на площади'},'legacy')).status,400);
  for(const extra of [{id:'owner'},{role:'manager'},{format:'fest'},{dual_access:true}])
    assert.equal((await request('account/workplace',{workplace:'yam',...extra},'legacy')).status,400);
  const selected=await ok('account/workplace',{workplace:'yam'},'legacy');
  assert.equal(selected.workplace,'yam');assert.match(selected.workplace_name,/Домодедово/);
  const after=(await ok('state',undefined,'legacy')).viewer;
  for(const k of ['id','role','active_format','home_format','dual_access','staff_access'])assert.equal(after[k],before[k]);
  assert.equal(after.workplace_name,selected.workplace_name);
  assert.equal((await ok('state',undefined,'owner')).viewer.workplace,'kirova');
});

test('one profile stores multiple locations, preserves the primary for old clients and changes roles only at approval',async t=>{
  const {DB,ok,request,nativeForm}=fixture(t);
  const places=['kirova','essentuki','internal:training-center'];
  await ok('format/choose',nativeForm('owner','brew','kirova'),'owner');
  const form={...nativeForm('email','brew','essentuki'),workplaces:places,note:'Работаю на двух точках',password:'тестовыйпароль'};
  for(const role of ['manager','courier','barTrainer','kitchenTrainer','prepCook']){
    assert.equal((await request('auth/apply',{...form,email:role+'-applicant@desk.test',role})).status,400);
    assert.equal((await request('format/choose',{...nativeForm('sites','brew','essentuki'),role,workplaces:places},'sites')).status,400);
  }
  for(const bad of [[],['kirova'],['essentuki','essentuki'],['essentuki','wrong'],[1],{}]){
    assert.equal((await request('format/choose',{...nativeForm('invalid','brew','essentuki'),workplaces:bad},'invalid')).status,400);
  }
  await ok('auth/apply',form);
  await ok('format/choose',{...nativeForm('sites','brew','essentuki'),workplaces:places},'sites');
  await ok('staff/contact',{note:'Первый рабочий день'},'sites');
  const queue=(await ok('staff/applications',undefined,'owner')).applications;
  assert.equal(queue.length,2);
  for(const person of queue){
    assert.deepEqual(person.workplaces.map(p=>p.id),['essentuki','kirova','internal:training-center']);
    await ok(person.source==='email'?'staff/email-decision':'staff/decision',{id:person.id,status:'approved',role:'barTrainer',format:person.id==='sites'?'brew':'fest'},'owner');
  }
  const email=queue.find(person=>person.source==='email');
  const other=await ok('account/staff-profile?id='+encodeURIComponent(email.id),undefined,'owner');
  assert.deepEqual(other.person.workplaces.map(p=>p.id),['internal:training-center']);
  assert.equal(other.person.role,'barTrainer');
  const before=await ok('account/staff-profile?id=sites',undefined,'owner');
  assert.equal((await request('profile',{name:'Подмена',workplaces:['kirova','no-place']},'sites')).status,400);
  await ok('profile',{name:'Новое имя',workplace:'kirova',workplaces:['essentuki','kirova']},'sites');
  const own=(await ok('state',undefined,'sites')).viewer;
  assert.equal(own.name,'Новое имя');assert.equal(own.workplace,'kirova');
  assert.deepEqual(own.workplaces.map(p=>p.id),['kirova','essentuki']);
  assert.equal(own.role,'barTrainer');assert.equal(own.dual_access,0);
  const edit={id:'sites',revision:before.person.revision,name:before.person.name,full_name:before.person.full_name,birth_date:before.person.birth_date,gender:before.person.gender,workplaces:['essentuki']};
  assert.equal((await request('account/staff-profile',edit,'owner')).status,409);
  const current=await ok('account/staff-profile?id=sites',undefined,'owner');
  await ok('account/staff-profile',{...edit,revision:current.person.revision,workplaces:['essentuki','kirova']},'owner');
  await ok('account/workplace',{workplace:'yam'},'sites');
  const directory=await ok('account/owner-directory',undefined,'owner');
  assert.deepEqual(directory.members.find(m=>m.id==='sites').workplaces.map(p=>p.id),['yam','kirova']);
  assert(!(await ok('state',undefined,'sites')).members.some(m=>'workplaces' in m));
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM staff_registration WHERE email='email@desk.test'").first('n'),1);
});
