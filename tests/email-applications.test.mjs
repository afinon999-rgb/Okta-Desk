import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {handleApi} from '../src/server/api.js';
import {registrationDetails} from './registration-fixture.mjs';

const origin='https://desk.test',password='лимонады',changed='changed password for local fixtures';
function fixture(t){
  const DB=database(),env={DB,TEAM_OWNER_EMAIL:'owner@desk.test'};
  t.after(()=>DB.close());
  const request=(route,body,identity={})=>handleApi(new Request(origin+'/api/'+route,{
    method:body===undefined?'GET':'POST',headers:{origin,'content-type':'application/json',...identity},
    body:body===undefined?undefined:JSON.stringify(body)
  }),env);
  const ok=async(...args)=>{const r=await request(...args);assert.equal(r.status,200,await r.clone().text());return r.json();};
  const sites=id=>({'oai-authenticated-user-id':id,'oai-authenticated-user-email':id+'@desk.test'});
  async function registerSites(id){
    await ok('format/choose',{...registrationDetails(id+'@desk.test'),format:'brew',role:'barista'},sites(id));
    if(id!=='owner')await DB.prepare("UPDATE staff_registration SET approval_status='approved' WHERE member_id=?").bind(id).run();
    return sites(id);
  }
  async function login(email,secret=password){
    const r=await request('auth/login',{email,password:secret});assert.equal(r.status,200,await r.clone().text());
    return {Cookie:r.headers.get('Set-Cookie').split(';')[0]};
  }
  const form=(email='new@desk.test')=>({...registrationDetails(email),role:'barista',format:'brew',note:'Начинаю работу в баре.',password});
  const token=link=>new URL(link.url).hash.split('/')[1];
  return {request,ok,sites,registerSites,login,form,DB,env,token};
}

test('owner-appointed trainers and prep cooks appear in their department, and keep staff access after a training grant',async t=>{
  const {ok,form,registerSites,login,request}=fixture(t);
  const owner=await registerSites('owner');
  const positions=[
    ['barTrainer','Тренер бара','bar'],
    ['kitchenTrainer','Тренер кухни','kitchen'],
    ['prepCook','Заготовщик','kitchen']
  ];
  for(const [role,title,area] of positions){
    const applicant=form(role+'@desk.test');
    assert.equal((await request('auth/apply',{...applicant,role})).status,400);
    await ok('auth/apply',applicant);
    const session=await login(applicant.email);
    const pending=await ok('state',undefined,session);
    assert.equal(pending.viewer.staff_access,false);
    const queue=await ok('staff/applications',undefined,owner);
    const person=queue.applications.find(p=>p.id===pending.viewer.id);
    assert.equal(person.role,applicant.role);
    await ok('staff/email-decision',{id:person.id,status:'approved',role,format:'brew'},owner);

    const state=await ok('state',undefined,session);
    assert.equal(state.viewer.profile.title,title);
    assert.equal(state.viewer.profile.area,area);
    assert.equal(state.viewer.profile.lead,false);
    assert(!state.rooms.some(room=>room.kind==='lead'));
    const schedule=await ok('schedule?branch=kirova&day=2026-11-21',undefined,owner);
    const candidate=schedule.candidates.find(c=>c.id===person.id);
    assert.deepEqual([candidate.role,candidate.area],[title,area]);

    if(role==='barTrainer'){
      const lesson={id:crypto.randomUUID(),kind:'training',area,day:'2026-11-21',title:'Приготовление напитка',body:'Инструкция',files:[]};
      assert.equal((await request('entry/begin',lesson,session)).status,403);
      const profile=(await ok('state',undefined,owner)).role_catalog[role];
      await ok('role/profile',{...profile,permissions:[...profile.permissions,'training.publish']},owner);
      await ok('entry/begin',lesson,session);
      assert.equal((await request('entry/begin',{...lesson,id:crypto.randomUUID(),area:'kitchen'},session)).status,403);
      assert.equal((await request('thread?id=lead%3Abrew',undefined,session)).status,404);
      await ok('role',{id:person.id,role:'prepCook'},owner);
      assert.equal((await ok('state',undefined,session)).viewer.profile.title,'Заготовщик');
    }
  }
});

test('direct signup is atomic, private while pending, owner approval immediately opens the same session',async t=>{
  const {ok,request,form,registerSites,login,DB}=fixture(t),owner=await registerSites('owner'),staff=await registerSites('previous');
  const b=form();
  assert.equal((await request('auth/apply',{...form('invalid1@desk.test'),role:'manager'})).status,400);
  assert.equal((await request('auth/apply',{...form('invalid2@desk.test'),note:'x'.repeat(601)})).status,400);
  assert.equal((await request('auth/apply',{...form('invalid3@desk.test'),birth_date:'1996-02-30'})).status,400);
  assert.equal((await request('auth/apply',{...form('invalid4@desk.test'),full_name:'БезФамилии'})).status,400);
  assert.equal((await request('auth/apply',b,{Origin:'https://other.test'})).status,403);
  const [submitted,retried]=await Promise.all([ok('auth/apply',b),ok('auth/apply',b)]);
  assert.deepEqual(submitted,retried);
  assert.deepEqual(submitted,{accepted:true});
  assert.deepEqual(await ok('auth/apply',{...b,email:'  NEW@DESK.TEST ',password:changed}),submitted);
  for(const email of ['owner@desk.test','previous@desk.test'])assert.deepEqual(await ok('auth/apply',form(email)),submitted);
  assert.equal(await DB.prepare('SELECT COUNT(*) n FROM local_accounts').first('n'),1);
  const competingSites={'oai-authenticated-user-id':'sites-new','oai-authenticated-user-email':b.email};
  assert.equal((await request('format/choose',{...registrationDetails(b.email),format:'brew',role:'barista'},competingSites)).status,409);
  assert.equal((await ok('state',undefined,competingSites)).viewer.needs_registration,true);
  assert.equal(await DB.prepare('SELECT COUNT(*) n FROM staff_registration WHERE email=?').bind(b.email).first('n'),1);
  assert.equal((await request('auth/login',{email:b.email,password:changed})).status,401);
  const signed=await login(b.email),waiting=await ok('state',undefined,signed);
  assert.equal(waiting.viewer.staff_access,false);assert.deepEqual(waiting.members,[]);assert.match(waiting.viewer.mailbox_code,/^OD-[A-F0-9]{12}$/);
  assert.equal((await request('thread?id=bar',undefined,signed)).status,403);
  const queue=await ok('staff/applications',undefined,owner),row=queue.applications[0];
  assert.equal(row.source,'email');assert.equal(row.contact_note,b.note);assert.equal(row.mailbox_code,waiting.viewer.mailbox_code);
  await ok('format/switch',{format:'fest'},owner);
  const decision={id:row.id,status:'approved',role:'barChef',format:'both'};
  for(const identity of [signed,staff])assert.equal((await request('staff/email-decision',decision,identity)).status,403);
  await ok('staff/email-decision',decision,owner);
  const running=await ok('state',undefined,signed);
  assert(running.viewer.staff_access);assert.equal(running.viewer.role,'barChef');assert(running.viewer.dual_access);
  assert.equal(running.viewer.mailbox_code,undefined);
  assert.equal(await DB.prepare('SELECT mailbox_verified_at FROM staff_registration WHERE member_id=?').bind(row.id).first('mailbox_verified_at'),null);
  assert.equal(await DB.prepare('SELECT COUNT(*) n FROM local_auth_tokens').first('n'),0);
  assert.equal((await request('staff/email-decision',{...decision,role:'manager'},owner)).status,409);
});

test('an email applicant can omit the owner note and the owner can approve immediately',async t=>{
  const {ok,form,registerSites,login}=fixture(t),owner=await registerSites('owner');
  for(const [index,note] of [undefined,'  '].entries()){
    const applicant={...form('no-note-'+index+'@desk.test'),note};
    await ok('auth/apply',applicant);
    const signed=await login(applicant.email),waiting=await ok('state',undefined,signed);
    assert.equal(waiting.viewer.staff_access,false);
    const {applications}=await ok('staff/applications',undefined,owner);
    const row=applications.find(r=>r.id===waiting.viewer.id);
    assert.equal(row.contact_note,'');
    await ok('staff/email-decision',{id:row.id,role:'barista',format:'brew',status:'approved'},owner);
    assert.equal((await ok('state',undefined,signed)).viewer.staff_access,true);
  }
});

test('recovery is generic, purpose-bound, owner-issued and single-use; rejected mailbox holder may correct dossier after recovery',async t=>{
  const {ok,request,form,registerSites,login,DB,token}=fixture(t),owner=await registerSites('owner'),b=form();
  await ok('auth/apply',b);
  const old=await login(b.email),id=(await ok('state',undefined,old)).viewer.id;
  await ok('staff/email-decision',{id,status:'declined'},owner);
  const reset={id,purpose:'reset'};
  assert.equal((await request('staff/email-link',reset,owner)).status,409);
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM local_auth_tokens WHERE purpose='reset'").first('n'),0);
  assert.deepEqual(await ok('auth/recovery',{email:b.email}),await ok('auth/recovery',{email:'unknown@desk.test'}));
  const first=await ok('staff/email-link',reset,owner),second=await ok('staff/email-link',reset,owner);
  assert.equal(first.email,b.email);assert(second.url.startsWith(origin+'/#reset/'));
  for(const [path,raw] of [['reset',token(first)],['activate',token(second)]])
    assert.equal((await request('auth/'+path,{token:raw,password:changed})).status,400);
  const responses=await Promise.all([1,2].map(()=>request('auth/reset',{token:token(second),password:changed})));
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,400]);
  assert.equal((await request('state',undefined,old)).status,401);
  const recovered=await login(b.email,changed);
  assert.equal((await ok('state',undefined,recovered)).viewer.can_reapply,true);
  assert.equal((await request('auth/apply',{...b,note:'Исправленное обращение'},recovered)).status,400);
  await ok('auth/apply',{...b,note:'Исправленное обращение',role:'cook',password:changed},recovered);
  const q=await ok('staff/applications',undefined,owner);
  assert.equal(q.applications[0].contact_note,'Исправленное обращение');assert.equal(q.applications[0].status,'pending');
  assert.equal(q.applications[0].role,'cook');assert.deepEqual(q.email_requests,[]);
  assert(await DB.prepare('SELECT mailbox_verified_at FROM staff_registration WHERE member_id=?').bind(id).first('mailbox_verified_at'));
});

test('trusted legacy account setup retains the original member ID; public signup cannot bootstrap owner or attach to employees',async t=>{
  const {ok,request,form,registerSites,sites,login,DB,token}=fixture(t),owner=await registerSites('owner'),legacy=await registerSites('veteran');
  assert.deepEqual(await ok('auth/apply',form('owner@desk.test')),{accepted:true});
  assert.equal((await request('auth/login',{email:'owner@desk.test',password})).status,401);
  assert.equal((await request('staff/email-link',{id:'owner',purpose:'activate'},owner)).status,403);
  assert.equal((await request('staff/email-self',{}, {...legacy,'oai-authenticated-user-email':'different@desk.test'})).status,403);
  const info=await ok('staff/email-self',{},legacy);
  assert.deepEqual(info,{requested:true,email:'veteran@desk.test'});
  const rs=await ok('staff/applications',undefined,owner);assert.equal(rs.email_requests[0].id,'veteran');
  const self=await ok('staff/email-self',{},owner);
  const link=await ok('staff/email-link',{id:'veteran',purpose:'activate'},owner);
  for(const [id,receipt] of [['owner',self],['veteran',link]]){
    assert.equal((await request('auth/reset',{token:token(receipt),password})).status,400);
    await ok('auth/activate',{token:token(receipt),password});
    const signed=await login(id+'@desk.test');
    const state=await ok('state',undefined,signed);
    assert.equal(state.viewer.id,id);assert.equal(state.viewer.is_owner,id==='owner');
    assert.equal((await request('staff/email-self',{},signed)).status,403);
    assert.equal((await request('auth/activate',{token:token(receipt),password})).status,400);
  }
  assert.equal(await DB.prepare('SELECT COUNT(*) n FROM members').first('n'),2);
  assert.equal((await request('staff/email-self',{},sites('veteran'))).status,409);
});

test('Other starts with viewing access, waits for approval, and can be promoted without a new login',async t=>{
  t.mock.method(Date,'now',()=>Date.parse('2026-12-03T12:00:00+03:00'));
  const {DB,ok,request,form,login,registerSites}=fixture(t);
  const owner=await registerSites('owner');
  const applicant={...form('viewer@desk.test'),role:'other',note:''};
  await ok('auth/apply',applicant);
  const session=await login(applicant.email);
  const pending=await ok('state',undefined,session);
  assert.equal(pending.viewer.staff_access,false);
  assert.equal((await request('thread?id=bar',undefined,session)).status,403);
  const id=pending.viewer.id;
  const queue=await ok('staff/applications',undefined,owner);
  assert.equal(queue.applications.find(row=>row.id===id).role,'other');
  await ok('staff/email-decision',{id,status:'approved',role:'other',format:'brew'},owner);
  const result=await ok('state',undefined,session);
  assert.equal(result.viewer.profile.title,'Другое');
  assert.equal(result.viewer.profile.participates,false);
  assert.deepEqual(result.viewer.profile.permissions,[]);
  assert.ok(!result.rooms.some(r=>r.kind==='lead'));
  await ok('thread?id=bar',undefined,session);
  await ok('news',undefined,session);
  await ok('home-materials',undefined,session);
  const token=crypto.randomUUID(),message={topic_id:'bar',token,body:'Решаю рабочую задачу'};
  const dm=await ok('direct',{person_id:'owner'},session);
  const sent=await ok('message',{...message,topic_id:dm.id,token:crypto.randomUUID()},session);
  assert.equal((await ok('thread?id='+dm.id,undefined,owner)).messages[0].seq,sent.seq);
  for(const [path,body] of [['message',message],['done',{}],['direct/scheduled',{}],['chat-file?message=1',undefined],['invoice-download?branch=kirova',undefined],['calendar?id=test',undefined]]){
    assert.equal((await request(path,body,session)).status,403,path);
  }
  for(const path of ['voice-message','chat-file-message']){
    const upload=await handleApi(new Request(origin+'/api/'+path,{method:'POST',headers:{...session,Origin:origin},body:new FormData()}),{DB});
    assert.equal(upload.status,403,path);
  }
  assert.equal(await DB.prepare('SELECT 1 FROM messages WHERE token=?').bind(token).first(),null);
  assert.equal((await ok('poker',undefined,session)).tables.length,3);
  await ok('role',{id,role:'cook'},owner);
  assert.equal((await ok('state',undefined,session)).viewer.profile.participates,true);
  await ok('message',message,session);
  await ok('role',{id,role:'other'},owner);
  const profile={id:'other',area:'all',title:'Другое',lead:false,permissions:[],version:0,participates:true};
  assert.equal((await request('role/profile',profile,session)).status,403);
  await ok('role/profile',profile,owner);
  await ok('message',{...message,token:crypto.randomUUID()},session);
  await ok('role/profile',{...profile,participates:false,version:1},owner);
  assert.equal((await request('direct',{person_id:'owner'},session)).status,403);
  assert.equal((await request('message',{...message,token:crypto.randomUUID()},session)).status,403);
});

test('Sites signup accepts Other and pending messages re-check participation when the owner changes the role',async t=>{
  const {ok,sites,registerSites,DB,env}=fixture(t);
  const owner=await registerSites('owner'),peer=await registerSites('peer');
  await ok('format/choose',{...registrationDetails('observer@desk.test'),format:'brew',role:'other'},sites('observer'));
  const application=(await ok('staff/applications',undefined,owner)).applications.find(p=>p.id==='observer');
  assert.equal(application.role,'other');
  await ok('staff/decision',{id:'observer',status:'approved',role:'barista',format:'brew'},owner);
  const session=sites('observer'),topic=await ok('direct',{person_id:'peer'},session),due=Date.now()+10000,id=crypto.randomUUID();
  await ok('direct/scheduled',{id,topic_id:topic.id,body:'Отложено до смены роли',due_at:due},session);
  await ok('role',{id:'observer',role:'other'},owner);
  const {dispatchScheduled}=await import('../src/server/scheduled-direct.js');
  await dispatchScheduled(env,origin,null,due+1000);
  assert.equal(await DB.prepare('SELECT 1 FROM messages WHERE token=?').bind('scheduled:'+id).first(),null);
  const page=await ok('thread?id='+topic.id,undefined,peer);
  assert.ok(!page.messages.some(m=>m.body==='Отложено до смены роли'));
});

test('owner safely corrects pending and declined application access before making a decision',async t=>{
  const {ok,request,form,registerSites,login,DB}=fixture(t),owner=await registerSites('owner');
  const applicant=form('correct-access@desk.test');
  await ok('auth/apply',applicant);
  const session=await login(applicant.email),id=(await ok('state',undefined,session)).viewer.id;
  let row=(await ok('staff/applications',undefined,owner)).applications.find(item=>item.id===id);
  assert.match(row.revision,/^[a-f0-9]{64}$/);
  const correction={id,revision:row.revision,format:'both',role:'barChef'};
  assert.equal((await request('staff/application-edit',correction,session)).status,403);
  assert.equal((await request('staff/application-edit',{...correction,revision:'0'.repeat(64)},owner)).status,409);
  assert.equal((await request('staff/application-edit',{...correction,role:'unknown'},owner)).status,400);
  assert.equal((await request('staff/application-edit',{...correction,status:'approved'},owner)).status,400);

  const saved=await ok('staff/application-edit',correction,owner);
  assert.equal(saved.status,'pending');assert.notEqual(saved.revision,row.revision);
  assert.deepEqual(await ok('staff/application-edit',correction,owner),saved);
  let stored=await DB.prepare(`SELECT m.home_format,m.active_format,m.role,m.dual_access,r.approval_status,r.approved_format,r.approved_role
    FROM members m JOIN staff_registration r ON r.member_id=m.id WHERE m.id=?`).bind(id).first();
  assert.deepEqual({...stored},{home_format:'brew',active_format:'brew',role:'barChef',dual_access:1,approval_status:'pending',approved_format:'both',approved_role:'barChef'});
  assert.equal((await ok('state',undefined,session)).viewer.staff_access,false);
  assert.equal((await request('staff/application-edit',{...correction,format:'fest',role:'cook'},owner)).status,409);

  const changed=await ok('staff/application-edit',{...correction,revision:saved.revision,format:'fest',role:'cook'},owner);
  assert.equal(changed.status,'pending');
  stored=await DB.prepare(`SELECT m.home_format,m.role,m.dual_access,r.workplace,r.workplace_name,r.extra_workplaces,r.approval_status
    FROM members m JOIN staff_registration r ON r.member_id=m.id WHERE m.id=?`).bind(id).first();
  assert.deepEqual({...stored},{home_format:'fest',role:'cook',dual_access:0,workplace:null,workplace_name:null,extra_workplaces:'[]',approval_status:'pending'});
  await ok('staff/email-decision',{id,status:'declined'},owner);
  row=(await ok('staff/applications',undefined,owner)).applications.find(item=>item.id===id);
  assert.equal(row.status,'declined');assert.equal(row.home_format,'fest');assert.equal(row.role,'cook');
  const declined=await ok('staff/application-edit',{id,revision:row.revision,format:'both',role:'barista'},owner);
  assert.equal(declined.status,'declined');
  await ok('staff/email-decision',{id,status:'approved',previous:'declined',format:'both',role:'barista'},owner);
  const viewer=(await ok('state',undefined,session)).viewer;
  assert.equal(viewer.staff_access,true);assert.equal(viewer.role,'barista');assert.equal(viewer.dual_access,1);
  assert.equal((await request('staff/application-edit',{id,revision:declined.revision,format:'brew',role:'cook'},owner)).status,409);
  assert.equal((await DB.prepare('SELECT role FROM members WHERE id=?').bind(id).first('role')),'barista');
});

test('registration trims and folds the same mailbox, retries once, and permits the same full name at another address',async t=>{
  const {ok,form,DB}=fixture(t);
  await ok('auth/apply',form('unique@desk.test'));
  const original=await DB.prepare("SELECT member_id FROM staff_registration WHERE email='unique@desk.test'").first('member_id');
  await DB.prepare("UPDATE staff_registration SET email=' \tUNIQUE@DESK.TEST\r ' WHERE member_id=?").bind(original).run();
  for(const email of [' UNIQUE@DESK.TEST ','unique@desk.test'])await ok('auth/apply',{...form(email),full_name:'  Иванова   Мария Сергеевна  '});
  assert.equal(await DB.prepare('SELECT COUNT(*) n FROM staff_registration').first('n'),1);
  await ok('auth/apply',form('another@desk.test'));
  assert.equal(await DB.prepare('SELECT COUNT(*) n FROM staff_registration').first('n'),2);
  assert.equal(await DB.prepare('SELECT COUNT(*) n FROM local_accounts').first('n'),2);
  assert.equal(await DB.prepare('SELECT email FROM staff_registration WHERE member_id=?').bind(original).first('email'),' \tUNIQUE@DESK.TEST\r ');
});

test('Sites signup cannot duplicate an existing trimmed mailbox via another identity',async t=>{
  const {ok,registerSites,request,DB}=fixture(t);
  await registerSites('same');
  await DB.prepare("UPDATE staff_registration SET email=' SAME@DESK.TEST ' WHERE member_id='same'").run();
  const identity={'oai-authenticated-user-id':'another-sites','oai-authenticated-user-email':'same@desk.test'};
  const body={...registrationDetails(' SAME@DESK.TEST '),format:'brew',role:'barista'};
  assert.equal((await request('format/choose',body,identity)).status,409);
  assert.equal((await request('format/choose',body,identity)).status,409);
  assert.equal(await DB.prepare('SELECT COUNT(*) n FROM staff_registration').first('n'),1);
});
