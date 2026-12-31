import assert from 'node:assert/strict';
import test from 'node:test';
import {database} from '../scripts/local-db.mjs';
import {handleApi} from '../src/server/api.js';
import {createSession} from '../src/server/local-auth.js';
import {registrationDetails} from './registration-fixture.mjs';

const origin='https://desk.test';
function fixture(t){
  const DB=database(),env={DB,TEAM_OWNER_EMAIL:'owner@desk.test'};
  t.after(()=>DB.close());
  const request=(who,path,body,context={})=>handleApi(new Request(origin+'/api/'+path,{
    method:body===undefined?'GET':'POST',headers:{origin,'content-type':'application/json',...context,
      ...(typeof who==='string'?{'oai-authenticated-user-id':who,'oai-authenticated-user-email':who+'@desk.test'}:who)},
    body:body===undefined?undefined:JSON.stringify(body)
  }),env);
  const ok=async(...args)=>{const r=await request(...args);assert.equal(r.status,200,await r.clone().text());return r.json();};
  return {DB,request,ok,async add(id,role='barista'){
    await ok(id,'format/choose',{...registrationDetails(id+'@desk.test'),role:'barista',format:'brew'});
    await DB.batch([DB.prepare('UPDATE members SET role=? WHERE id=?').bind(role,id),
      DB.prepare("UPDATE staff_registration SET approval_status='approved' WHERE member_id=?").bind(id)]);
  }};
}
test('chat and home can request material cards while the library retains full instructions',async t=>{
  const {DB,add,ok}=fixture(t);
  await add('employee');
  const full=await ok('employee','state');
  const cards=await ok('employee','state?materials=cards');
  assert.equal(cards.material_cards_only,true);
  assert.equal(full.material_cards_only,undefined);
  assert.deepEqual(cards.materials,full.materials.map(({id,title,summary,kind,area,recipe_region,photo,file_type,sample,version})=>
    ({id,title,summary,kind,area,recipe_region,photo,file_type,sample,...(photo||file_type?.startsWith('image/')?{version}:{})})));
  assert(full.materials.some(card=>card.kind==='checklist'&&card.steps));
  await DB.prepare("UPDATE staff_registration SET approval_status='declined' WHERE member_id='employee'").run();
  assert.deepEqual((await ok('employee','state?materials=cards')).materials,[]);
});

test('local recipe uploads are closed in both workspaces and ordinary documents remain editable',async t=>{
  const {request,ok,add}=fixture(t);
  await add('owner','manager');await add('employee');
  const draft={id:crypto.randomUUID(),title:'Тестовый документ',area:'bar',steps:'Проверить'};
  assert.equal((await request('owner','material',{...draft,kind:'recipe',recipe_region:'kmv'})).status,410);
  assert.equal((await request('employee','material',{...draft,kind:'recipe',recipe_region:'moscow'})).status,403);
  await ok('owner','material',{...draft,kind:'guide'});
  assert.equal((await request('owner','material',{...draft,edit:true,version:1,kind:'recipe'})).status,410);
  const card=await ok('employee','material?id='+draft.id);
  assert.equal(card.kind,'guide');assert.equal(card.version,1);
});

test('the optional alarm date returns only visible completions in the same venue and day-specific snapshot',async t=>{
  const {DB,request,ok,add}=fixture(t);
  await add('owner','manager');await add('staff');await add('outsider');
  await ok('owner','state');
  const other=await DB.prepare("SELECT id FROM venues WHERE id<>'kirova' AND workspace='brew' LIMIT 1").first('id');
  for(const [id,branch,audience] of [['visible','kirova','barista'],['private','kirova','cook'],['elsewhere',other,'barista']]){
    await DB.prepare(`INSERT INTO tasks(id,title,details,area,audience,branch,start_date,time,repeat_mode,updated_at,sample,version)
      VALUES(?,?,'','all',?,?,'2026-10-01','07:00','daily',1,0,1)`).bind(id,id,audience,branch).run();
  }
  for(const day of ['2026-10-04','2026-10-05']){
    await DB.prepare(`INSERT INTO completions(task_id,day,member_id,done_at)
      SELECT id,?,'owner',? FROM tasks WHERE id IN ('visible','private','elsewhere')`).bind(day,day.endsWith('4')?1:2).run();
  }
  const path='state?tasks=venue&branch=kirova&home_pins=0';
  const combined=await ok('staff',path+'&day=2026-10-04&alarm_day=2026-10-05');
  const otherDay=await ok('staff',path+'&day=2026-10-05');
  await DB.prepare(`INSERT INTO tasks(id,title,details,area,audience,branch,start_date,time,repeat_mode,updated_at,sample,version)
    VALUES('past','past','details','all','barista','kirova','2026-09-01','07:00','once',1,0,1)`).run();
  const url=path+'&day=2026-10-04&alarm_day=2026-10-05&materials=cards';
  const chat=await ok('staff',url+'&chat=1&compact=1');
  assert.equal(chat.compact_state,true);assert.equal(chat.task_branch,undefined);
  assert.deepEqual(chat.tasks.map(task=>task.id),['visible']);
  assert.deepEqual(chat.completions,combined.completions);
  assert.deepEqual(chat.alarm_completions,otherDay.completions);
  assert.deepEqual(chat.materials,combined.materials.map(({id,title,kind,area,sample})=>({id,title,kind,area,sample})));
  for(const lookup of [url,url+'&compact=1&task_id=past']){
    const diary=await ok('staff',lookup);
    assert.equal(diary.task_branch,'kirova');
    assert.equal(diary.tasks.find(task=>task.id==='past').details,'details');
  }
  assert.deepEqual(combined.alarm_completions,otherDay.completions);
  assert.deepEqual(combined.completions.map(c=>[c.task_id,c.done_at]),[['visible',1]]);
  assert.deepEqual(combined.alarm_completions.map(c=>[c.task_id,c.done_at]),[['visible',2]]);
  assert(!Object.hasOwn(otherDay,'alarm_completions'));
  assert.equal((await request('staff',path+'&alarm_day=invalid')).status,400);
  await DB.prepare("UPDATE staff_registration SET approval_status='declined' WHERE member_id='staff'").run();
  assert.deepEqual((await ok('staff',path+'&alarm_day=2026-10-05')).alarm_completions,[]);
});

test('thread receipts track region, legacy fallback and direct messages independently',async t=>{
  const {DB,add,ok}=fixture(t);
  await add('a');await add('b');await ok('a','state');
  const post=async(id,region)=>ok('b','message',{token:crypto.randomUUID(),topic_id:id,body:region,mentions:[]},{'X-Okta-Region':region});
  const kmv=(await post('bar','kmv')).seq,dom=(await post('bar','domodedovo')).seq;
  await DB.prepare("INSERT INTO reads(topic_id,member_id,through_seq) VALUES('bar','a',?)").bind(kmv).run();
  assert.equal((await ok('a','thread?id=bar&region=kmv')).read_through,kmv);
  await ok('a','read',{topic_id:'bar',seq:dom},{'X-Okta-Region':'domodedovo'});
  assert.equal((await ok('a','thread?id=bar&region=domodedovo')).read_through,dom);
  assert.equal((await ok('a','thread?id=bar&region=kmv')).read_through,kmv);
  const dm=(await ok('a','direct',{person_id:'b'})).id,direct=(await post(dm,'kmv')).seq;
  assert.equal((await ok('a','thread?id='+dm)).read_through,0);
  await ok('a','read',{topic_id:dm,seq:direct});
  assert.equal((await ok('a','thread?id='+dm+'&region=domodedovo')).read_through,direct);
});

test('an email workspace refresh reads revocation and custom-role changes immediately, keeping internal auth details private',async t=>{
  const {DB,add,ok,request}=fixture(t);
  await add('member');await add('owner','manager');
  await DB.prepare("INSERT INTO local_accounts(member_id,email,password_hash) VALUES('member','member@desk.test','unused')").run();
  const current={Cookie:(await createSession(DB,'member',1)).split(';')[0],
    'oai-authenticated-user-id':'owner','oai-authenticated-user-email':'owner@desk.test'};
  const initial=(await ok(current,'state')).viewer;
  assert.equal(initial.id,'member');assert(!initial.is_owner);
  for(const key of ['login_email','role_record','owner_marker','workspace_seeded','account_email'])assert(!Object.hasOwn(initial,key),key);
  await ok('owner','role/profile',{id:'barista',title:'Бариста',area:'bar',lead:false,version:0,permissions:['topics.pin']});
  assert.deepEqual((await ok(current,'state')).viewer.profile.permissions,['topics.pin']);
  await DB.prepare("UPDATE local_accounts SET version=version+1 WHERE member_id='member'").run();
  assert.equal((await request(current,'state')).status,401);
});

test('home selection uses current regional cards, limits editing by both departments and handles concurrent changes',async t=>{
  const {DB,request,add,ok}=fixture(t);
  await add('owner','manager');await add('chef','barChef');await add('employee','barista');
  const home='home-materials',get=()=>ok('employee',home);
  assert.deepEqual((await get()).cards,[]);
  for (const [id,area,order] of [['first','bar',5],['second','kitchen',4],['third','bar',3],['fourth','bar',2],['fifth','bar',1]]) {
    await DB.prepare("INSERT INTO materials(id,title,area,kind,steps,summary,ingredients,yield_text,version,sample,updated_at) VALUES(?,?,?,'checklist','Test','','','',1,0,?)").bind(id,id,area,order).run();
  }
  const initial=(await get()).cards;
  assert.deepEqual(initial.map(c=>c.id),['first','second','third']);
  const change={slot:1,version:0,source:'team',id:'fourth'};
  assert.equal((await request('employee',home,change)).status,403);
  assert.equal((await request('chef',home,{...change,slot:2})).status,403);
  assert.equal((await request('chef',home,{...change,id:'second'})).status,403);
  assert.equal((await request('owner',home,{...change,id:'third'})).status,409);
  assert.equal((await request('owner',home,{...change,source:'catalog'})).status,404);
  const results=await Promise.all([request('chef',home,change),request('owner',home,{...change,id:'fifth'})]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  const saved=(await get()).cards[0];assert.equal(saved.version,1);
  assert.ok(['fourth','fifth'].includes(saved.id));
  await DB.prepare("UPDATE materials SET kind='note' WHERE id=?").bind(saved.id).run();
  const recovered=(await get()).cards;
  assert.deepEqual(recovered.map(c=>c.id),['first','second','third']);
  assert.ok(recovered.every(c=>c.source==='team'));
});

test('overview returns upcoming personal assignments across venues, keeping completed, role and other assignments out',async t=>{
  const {DB,add,ok}=fixture(t);
  await add('owner','manager');await add('employee');
  const day='2026-11-27',path='state?tasks=venue&day='+day;
  const base=await ok('owner',path),other=base.viewer.locations.find(venue=>venue.id!=='kirova').id;
  assert(!Object.hasOwn(base,'home_tasks'));
  const rows=[
    ['mine-overdue','owner','kirova','2026-11-26','once'],
    ['mine-today','owner',other,day,'daily'],
    ['mine-weekday','owner','kirova','2026-11-24','weekdays'],
    ['mine-later','owner',other,'2026-12-01','once'],
    ['mine-finished','owner','kirova',day,'once'],
    ['role',null,'kirova',day,'daily'],
    ['theirs','employee','kirova',day,'once']
  ];
  for(const [id,person,branch,start,repeat] of rows){
    await DB.prepare(`INSERT INTO tasks(id,title,details,area,audience,person_id,branch,start_date,time,repeat_mode,updated_at,sample,version)
      VALUES(?,?,'','all','everyone',?,?,?,'09:00',?,1,0,1)`).bind(id,id,person,branch,start,repeat).run();
  }
  await DB.prepare("INSERT INTO completions(task_id,day,member_id,done_at) SELECT id,?,'owner',1 FROM tasks WHERE id IN ('mine-weekday','mine-finished')").bind(day).run();
  const snapshot=await ok('owner',path+'&home=1');
  assert.deepEqual(snapshot.tasks,[]);
  assert.deepEqual(snapshot.home_tasks.map(({id,day,branch})=>[id,day,branch]),[
    ['mine-overdue','2026-11-26','kirova'],['mine-today',day,other],['mine-weekday','2026-11-30','kirova'],['mine-later','2026-12-01',other]
  ]);
  assert.deepEqual((await ok('employee',path+'&home=1')).home_tasks.map(t=>t.id),['theirs']);
  assert.deepEqual((await ok('owner',path+'&branch=kirova&home=1')).home_tasks,snapshot.home_tasks);
});

test('overview excerpts and note detail are private, bounded, limited to active notes and available to Fest leadership',async t=>{
  const {add,ok,request}=fixture(t);
  await add('owner','manager');await add('chef','barChef');await add('line');
  const save=(who,body)=>ok(who,'notebook',{action:'save',id:crypto.randomUUID(),version:0,body});
  const long='Напомнить про поставку. '.repeat(20),mine=await save('owner',long),finished=await save('owner','Выполнено');
  await ok('owner','notebook',{action:'done',...finished,done:true});
  const other=await save('chef','Проверить оборудование');
  assert(!Object.hasOwn(await ok('owner','state'),'home_notes'));
  const notes=(await ok('owner','state?home=1')).home_notes;
  assert.deepEqual(notes,[{id:mine.id,excerpt:long.slice(0,145),due_at:null}]);
  assert.equal((await ok('owner','notebook?id='+mine.id)).item.body,long.trim());
  assert.equal((await request('owner','notebook?id='+other.id)).status,404);
  assert.equal((await request('line','notebook?id='+mine.id)).status,403);
  assert(!Object.hasOwn(await ok('line','state?home=1'),'home_notes'));
  await ok('owner','format/switch',{format:'fest'});
  const fest=await ok('owner','state?home=1');
  assert.deepEqual(fest.home_notes,notes);
  assert(!Object.hasOwn(fest,'home_tasks'));
});
