import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {handleApi} from '../src/server/api.js';
import {registrationDetails} from './registration-fixture.mjs';
import {createSession,issueToken} from '../src/server/local-auth.js';

const origin='https://team.test';
function fixture(t){
  const DB=database(),env={DB,TEAM_OWNER_EMAIL:'owner@team.test'};
  t.after(()=>DB.close());
  const sites=id=>({'oai-authenticated-user-id':id,'oai-authenticated-user-email':id+'@team.test'});
  const req=(who,path,body)=>handleApi(new Request(origin+'/api/'+path,{
    method:body===undefined?'GET':'POST',headers:{origin,'content-type':'application/json',...(typeof who==='string'?sites(who):who)},
    body:body===undefined?undefined:JSON.stringify(body)
  }),env);
  const ok=async(...args)=>{const r=await req(...args);assert.equal(r.status,200,await r.clone().text());return r.json();};
  async function add(id,role='barista',format='brew',status='approved'){
    await ok(id,'format/choose',{...registrationDetails(id+'@team.test',format),role:'barista',format});
    if(id!=='owner')await DB.batch([
      DB.prepare('UPDATE members SET role=? WHERE id=?').bind(role,id),
      DB.prepare('UPDATE staff_registration SET approval_status=? WHERE member_id=?').bind(status,id)
    ]);
  }
  const remove=(who,id,confirm=true)=>req(who,'account/delete',{id,confirm});
  const rows=(table)=>DB.prepare('SELECT * FROM '+table).all().then(r=>r.results);
  return {req,ok,add,remove,rows,env,DB};
}

test('archive revokes local and remote logins and grants, preserves authorship and requires explicit owner confirmation for restoration',async t=>{
  const {DB,add,req,ok,remove,rows,env}=fixture(t);
  await add('owner');await add('worker');await add('other');
  await DB.prepare("UPDATE members SET name='Сотрудник Смены' WHERE id='worker'").run();
  await ok('owner','state');
  await ok('worker','message',{token:crypto.randomUUID(),topic_id:'bar',body:'Рабочий журнал',mentions:[]});
  await ok('other','message',{token:crypto.randomUUID(),topic_id:'bar',body:'@Сотрудник Смены задача готова',mentions:[{id:'worker',label:'Сотрудник Смены',start:0}]});
  const dm=await ok('worker','direct',{person_id:'other'});
  await ok('worker','message',{token:crypto.randomUUID(),topic_id:dm.id,body:'Чат смены',mentions:[]});
  await DB.batch([
    DB.prepare("INSERT INTO local_accounts(member_id,email,password_hash,version) VALUES('worker','worker@team.test','opaque',1)"),
    DB.prepare("INSERT INTO email_access_requests(member_id,purpose,email,requested_at) VALUES('worker','reset','worker@team.test',1)"),
    DB.prepare("INSERT INTO staff_merits VALUES('worker','help','Достижение','owner',1)"),
    DB.prepare("INSERT INTO employment_starts VALUES('other','2020-01-01','worker',1)"),
    DB.prepare("INSERT INTO mention_push_devices(endpoint,member_id,p256dh,auth) VALUES('https://push.test/fake','worker','test','test')"),
    DB.prepare("INSERT INTO assistant_grants(id,name,channel,requested_by,scopes,days,status,created_at) VALUES('grant','test','test','worker','[]',1,'active',1)"),
    DB.prepare("INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature) VALUES('arch','training','bar','branch','2026-02-01','Правила','Текст','worker',1,'ready','s'),('draft','training','bar','branch','2026-02-01','Личное','Скрыто','worker',1,'draft','s')"),
    DB.prepare("INSERT INTO board_uploads(id,entry_id,position,name,mime,size,object_key) VALUES('private','draft',1,'photo.png','image/png',4,'trash/key')"),
    DB.prepare("INSERT INTO tasks(id,title,details,area,audience,person_id,start_date,time,repeat_mode,updated_at,version,sample) VALUES('task-record','Контроль','Текст','all','everyone','worker','2026-01-01','12:00','once',1,1,0)"),
    DB.prepare("INSERT INTO completions(task_id,day,member_id,done_at) VALUES('task-record','2026-01-01','worker',1)"),
    DB.prepare("INSERT INTO chat_mutes VALUES('bar','kmv','other','worker',NULL,1),('bar','kmv','worker','owner',NULL,1)")
  ]);
  const erased=[];env.BUCKET={delete:async keys=>erased.push(...keys)};
  const cookie={Cookie:(await createSession(DB,'worker',1)).split(';')[0]},remote={Cookie:(await createSession(DB,'worker',1)).split(';')[0]};
  await issueToken(DB,'worker','reset');
  assert.equal((await remove(cookie,'worker',false)).status,400);
  assert.equal((await remove(cookie,'worker')).status,403);
  const current=(await ok('owner','account/staff-profile?id=worker')).person;
  const archive={id:'worker',confirm:true,revision:current.revision};
  assert.equal((await req('owner','account/delete',{...archive,revision:'old'})).status,409);
  const result=await req('owner','account/delete',archive);assert.equal(result.status,200,await result.clone().text());
  const receipt=await result.json();assert.ok(receipt.removed&&receipt.revision&&!receipt.self);
  assert.deepEqual(await (await remove('owner','worker')).json(),receipt);
  for(const identity of ['worker',cookie,remote])assert.equal((await req(identity,'state')).status,401);
  const tomb=(await rows('members')).find(m=>m.role==='removed');
  assert.equal(tomb.id,'worker');assert.equal(tomb.name,'Сотрудник Смены');assert.equal(tomb.home_format,'brew');
  assert.equal((await rows('account_removals')).length,0);
  for(const tbl of ['local_sessions','local_auth_tokens','email_access_requests','mention_push_devices'])
    assert(!(await rows(tbl)).some(r=>r.member_id==='worker'),tbl);
  for(const tbl of ['staff_registration','staff_merits','local_accounts'])
    assert((await rows(tbl)).some(r=>r.member_id==='worker'),tbl);
  assert.equal((await rows('assistant_grants'))[0].status,'revoked');assert.deepEqual(erased,[]);
  assert.equal((await rows('employment_starts'))[0].updated_by,tomb.id);
  assert.equal((await rows('chat_mutes'))[0].moderator_id,'worker');assert.equal((await rows('chat_mutes')).length,2);
  assert.equal((await rows('completions')).find(c=>c.task_id==='task-record').member_id,tomb.id);
  assert.equal((await rows('tasks')).find(c=>c.id==='task-record').person_id,tomb.id);
  assert.deepEqual((await rows('board_entries')).filter(e=>e.id==='arch').map(e=>[e.id,e.author]),[['arch',tomb.id]]);
  assert.equal((await ok('other','thread?id=bar')).messages.find(m=>m.body==='Рабочий журнал').name,'Сотрудник Смены');
  const mention=(await ok('other','thread?id=bar')).messages.find(m=>m.body.startsWith('@'));
  assert.equal(JSON.parse(mention.mentions)[0].id,'worker');
  assert.equal((await ok('other','thread?id='+dm.id)).messages[0].name,'Сотрудник Смены');
  assert.equal((await req('other','message',{token:crypto.randomUUID(),topic_id:dm.id,body:'Отправить?',mentions:[]})).status,403);
  assert(!(await ok('other','state')).members.some(m=>m.id===tomb.id||m.id==='worker'));
  assert.equal((await req('other','account/archived-staff')).status,403);
  await ok('worker','auth/recovery',{email:'worker@team.test'});
  assert.equal((await rows('email_access_requests')).length,0);
  const archived=await ok('owner','account/archived-staff');
  assert.equal(archived.items.length,1);assert.equal(archived.items[0].revision,receipt.revision);
  const restore={id:'worker',confirm:true,revision:receipt.revision,role:'barista',role_version:0,dual_access:false};
  assert.equal((await req('other','account/restore',restore)).status,403);
  for(const patch of [{revision:'old'},{role:'manager'},{dual_access:true},{role_version:1}])assert.equal((await req('owner','account/restore',{...restore,...patch})).status,409);
  assert(!(await ok('owner','staff/applications')).applications.some(a=>a.id==='worker'));
  await ok('owner','account/restore',restore);
  assert.equal((await ok('worker','state')).viewer.staff_access,true);
  for(const identity of [cookie,remote])assert.equal((await req(identity,'state')).status,401);
  assert.equal((await rows('assistant_grants'))[0].status,'revoked');
  assert.equal((await rows('board_entries')).filter(e=>e.kind==='staff-history'&&e.branch==='worker'&&e.body==='').length,2);
  assert.equal((await req('owner','account/delete',archive)).status,409);
  assert.equal((await remove('owner','worker')).status,200);
  assert.equal((await req('owner','account/restore',restore)).status,409);

});

test('an owner, pending applicant, managerial scope and explicit confirmation are enforced by deletion endpoints',async t=>{
  const {DB,add,req,ok,remove}=fixture(t);
  await add('owner');await add('manager','manager');await add('peer','manager');await add('chef','barChef');
  await add('line');await add('festline','barista','fest');await add('dual');
  await DB.prepare("UPDATE members SET dual_access=1 WHERE id='dual'").run();
  await add('pending','barista','fest','pending');await add('declined','cook','fest','declined');
  assert.equal((await remove('owner','owner')).status,403);
  assert.equal((await remove('manager','owner')).status,403);
  assert.equal((await remove('chef','peer')).status,200);
  const stale={'oai-authenticated-user-id':'manager','oai-authenticated-user-email':'manager@team.test','X-Okta-Format':'fest'};
  assert.equal((await remove(stale,'line')).status,409);
  assert.equal((await remove('manager','festline')).status,403);
  assert.equal((await remove('manager','dual')).status,403);
  assert.equal((await remove('line','manager')).status,403);
  assert.equal((await remove('manager','pending')).status,403);
  assert.equal((await remove('pending','manager')).status,403);
  assert.equal((await req('pending','account/team')).status,403);
  assert.equal((await req('manager','account/delete')).status,405);
  let team=(await ok('manager','account/team')).members;
  assert.deepEqual(team.map(m=>m.id).sort(),['chef','line']);
  assert(!team.some(m=>Object.hasOwn(m,'email')||Object.hasOwn(m,'snapshot')));
  assert.equal((await remove('manager','chef')).status,200);
  assert.equal((await remove('pending','pending')).status,403);
  assert.equal((await req('pending','state')).status,200);
  await ok('owner','format/switch',{format:'fest'});
  assert.equal((await remove('owner','declined')).status,403);
  assert.equal((await remove('owner','line')).status,403);
  assert.equal((await req('declined','state')).status,200);
  assert.equal((await remove('festline','festline')).status,403);
});


test('database authorization is rechecked when leadership changes before deletion commits',async t=>{
  const {DB,add,remove,env}=fixture(t);
  await add('owner');await add('manager','manager');await add('employee');
  let revoke=true;
  env.DB={...DB,batch:async statements=>{
    if(revoke&&statements.length>10){
      revoke=false;
      await DB.prepare("UPDATE members SET role='barista' WHERE id='manager'").run();
    }
    return DB.batch(statements);
  }};
  assert.equal((await remove('manager','employee')).status,409);
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM staff_registration WHERE member_id='employee'").first('n'),1);
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM account_removals").first('n'),0);
});

test('an in-flight write cannot restore a deleted editor, topic author or structured profile mention',async t=>{
  const {DB,env,add,remove,ok,req}=fixture(t);
  await add('owner');await add('writer','barChef');await add('former','barChef');
  await ok('owner','state');
  const former=(await ok('former','state')).viewer;
  const native=DB.batch;
  let once=true;
  env.DB={...DB,batch:async stmts=>{
    if(!once)return native(stmts);
    once=false;env.DB=DB;
    assert.equal((await remove('owner','former')).status,200);
    return native(stmts);
  }};
  const message={token:crypto.randomUUID(),topic_id:'bar',body:'@'+former.name+', проверьте рецепт.',
    mentions:[{start:0,id:former.id,label:former.name}]};
  assert.equal((await req('writer','message',message)).status,403);
  const {mutate}=await import('../src/server/team-data.js');
  const topic={id:crypto.randomUUID(),title:'Смена',description:'',emoji:'🧑‍🍳',area:'bar',region:'kmv'};
  const material={id:crypto.randomUUID(),title:'Карта',area:'bar',kind:'guide',steps:'Смешать'};
  for(const [action,payload] of [['topic',topic],['material',material]]){
    await assert.rejects(mutate(action,payload,DB,former),{status:403});
  }
  assert.equal(await DB.prepare('SELECT COUNT(*) n FROM messages WHERE token=?').bind(message.token).first('n'),0);
});

test('deletion clears upcoming kitchen rosters and preserves attributed finished or unspecified-time history',async t=>{
  const {DB,add,ok,remove}=fixture(t);
  const today='2026-03-14',future='2026-03-15',yesterday='2026-03-13';
  t.mock.method(Date,'now',()=>Date.parse(today+'T12:00:00+03:00'));
  await add('owner');await add('whole','cook');await add('part','cook');await ok('owner','state');
  for(const day of [yesterday,today,future]){
    for(const [shift,id] of [['full','whole'],['half','part']]){
      await DB.prepare("INSERT INTO schedule_shifts VALUES('kirova',?,?,'kitchen',1,'original')").bind(day,shift).run();
      await DB.prepare("INSERT INTO schedule_assignments VALUES('kirova',?,?,'kitchen',?)").bind(day,shift,id).run();
    }
  }
  for(const id of ['whole','part'])assert.equal((await remove('owner',id)).status,200);
  const {results}=await DB.prepare('SELECT day,shift,member_id FROM schedule_assignments ORDER BY day,shift').all();
  assert.deepEqual(results.map(r=>[r.day,r.shift]),[[yesterday,'full'],[yesterday,'half'],[today,'half']]);
  assert(results.every(r=>r.member_id===(r.shift==='full'?'whole':'part')));
});
