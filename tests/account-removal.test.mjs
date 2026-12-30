import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {groupActions,groupRoster,canInviteGroup} from '../src/client/group-members.js';
import {markUnread} from '../src/server/chat-unread.js';
import {removeAccount} from '../src/server/accounts.js';
import {memberFor} from '../src/server/team-data.js';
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

for(const format of ['brew','fest'])test('archiving a creator atomically revokes all group roles and personal markers in '+format,async t=>{
  const {DB,add,req,ok,env}=fixture(t);
  await add('owner');
  for(const user of ['creator','admin','member','peer'])await add(user,'barista',format);
  await ok('owner','format/switch',{format});
  const group=async(actor,members)=>(await ok(actor,'direct/group',{id:crypto.randomUUID(),title:'Пример',members})).id;
  const root=await group('creator',['admin','member']),alone=await group('creator',['member','peer']);
  const managed=await group('peer',['creator','member']),control=await group('member',['peer']);
  const child=(await ok('creator','group-topic',{id:crypto.randomUUID(),parent_id:root,title:'Тема',emoji:'📋'})).id;
  const room=async(id,user='member')=>(await ok(user,'state?chat=1')).rooms.find(r=>r.id===id);
  const grant=(actor,id,target)=>ok(actor,'direct/group-member',{id,target,operation:'admin',version:''});
  await grant('creator',root,'admin');await grant('peer',managed,'creator');
  const stale=(await room(root)).group_version;
  const posts=new Map();
  const mark=(user,topic_id)=>ok(user,'message/unread',{topic_id,seq:posts.get(topic_id),enabled:true});
  for(const topic_id of [root,child,alone,managed,control]){
    const {seq}=await ok('member','message',{token:crypto.randomUUID(),topic_id,body:'Учебный пример'});
    posts.set(topic_id,seq);
    await mark('member',topic_id);
    if(topic_id!==control){
      await ok('creator','read',{topic_id,seq});
      await mark('creator',topic_id);
    }
  }
  await DB.prepare("UPDATE board_entries SET workspace='fest' WHERE kind='chat-unread' AND area=?").bind(child).run();
  const markers=async user=>(await DB.prepare("SELECT area,signature FROM board_entries WHERE kind='chat-unread' AND author=? ORDER BY area").bind(user).all()).results;
  const retained=await markers('member'),prior=await markers('creator');
  const readState=async()=>(await DB.prepare("SELECT * FROM regional_reads WHERE member_id='creator' ORDER BY topic_id").all()).results;
  const reads=await readState();
  assert.equal(prior.length,4);assert.equal(retained.length,5);
  const deletion={id:'creator',confirm:true,revision:(await ok('owner','account/staff-profile?id=creator')).person.revision};
  const archive=()=>req('owner','account/delete',deletion);
  const batch=DB.batch.bind(DB);
  // Fail the last statement of the real batch. Earlier member and marker writes roll back.
  const request=new Request(origin+'/api/account/delete',{method:'POST',headers:{origin,'content-type':'application/json','oai-authenticated-user-id':'owner','oai-authenticated-user-email':'owner@team.test'},body:JSON.stringify(deletion)});
  const actor=await memberFor(request,env);
  const failing={...DB,batch:statements=>batch([...statements,DB.prepare("INSERT INTO settings(id) VALUES('owner/owner')")])};
  await assert.rejects(removeAccount(request,{...env,DB:failing},null,actor),/UNIQUE constraint failed/);
  assert.deepEqual(await markers('creator'),prior);
  assert.equal((await room(root)).group_version,stale);
  assert.equal((await room(root)).group_creator,'creator');
  const before=await room(control);
  let revision;
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM settings WHERE id LIKE 'private-group-transfer/%'").first('n'),0);
  assert.equal(await DB.prepare(`SELECT COUNT(*) n FROM chat_topic_orders WHERE kind LIKE 'membership:%' AND json_extract(ids,'$."'||hex('creator')||'"') IS NOT NULL`).first('n'),3);
  const late={...DB,batch:async statements=>{
    const response=await archive();assert.equal(response.status,200,await response.clone().text());
    revision=(await response.json()).revision;
    return batch(statements);
  }};
  await assert.rejects(markUnread(late,{id:'creator',active_format:format,region:'kmv'},
    {topic_id:child,seq:posts.get(child),enabled:true}),{status:404});
  assert.ok(revision);
  assert.equal((await (await archive()).json()).revision,revision);
  assert.deepEqual(await markers('creator'),[]);
  assert.deepEqual(await markers('member'),retained);
  assert.deepEqual(await readState(),reads);
  assert.deepEqual(await room(control),before);
  const updated=await room(root);
  assert.ok(updated.group_version);assert.notEqual(updated.group_version,stale);
  for(const id of [root,alone,managed]){
    const settings=await DB.prepare("SELECT id FROM settings WHERE id LIKE 'private-group-version/'||hex(?)||'/%'").bind(id).all();
    assert.deepEqual(settings.results.map(row=>row.id),[(await room(id)).group_version]);
    assert.ok(await DB.prepare("SELECT 1 FROM settings WHERE id='private-group-revoked/'||?").bind(id).first());
  }
  assert.equal((await room(child)).group_version,updated.group_version);
  assert.equal(updated.group_creator,null);assert.deepEqual(updated.group_admins,['admin']);
  assert.ok((await room(alone)).group_version);assert.deepEqual((await room(alone)).group_admins,['member']);
  assert.deepEqual((await room(managed)).group_admins,[]);
  assert.equal(await room(root,'owner'),undefined);
  assert.equal((await req('owner','thread?id='+root)).status,404);
  assert.equal((await req('peer','direct/group-invite',{id:alone,members:['admin'],version:(await room(alone)).group_version})).status,403);
  await ok('member','message',{token:crypto.randomUUID(),topic_id:alone,body:'Продолжаем'});
  await ok('owner','account/restore',{id:'creator',revision,role:'barista',role_version:0,dual_access:false,confirm:true});
  assert.deepEqual(await markers('creator'),[]);
  for(const topic of [root,child,alone,managed])assert.equal((await req('creator','thread?id='+topic)).status,404);
  const invite={id:root,members:['creator']};
  for(const version of [undefined,'',stale])assert.equal((await req('admin','direct/group-invite',{...invite,version})).status,409);
  assert.equal((await req('creator','direct/group-invite',{id:root,members:['peer'],version:updated.group_version})).status,403);
  await ok('admin','direct/group-invite',{...invite,version:updated.group_version});
  await ok('peer','direct/group-invite',{id:managed,members:['creator'],version:(await room(managed)).group_version});
  assert.equal((await room(child,'creator')).topic_creator,null);
  assert.equal((await room(root,'creator')).group_creator,null);
  assert.deepEqual((await room(managed)).group_admins,[]);
  assert.equal(await DB.prepare("SELECT author FROM topics WHERE id=?").bind(root).first('author'),'creator');
  assert.equal((await ok('creator','thread?id='+child)).messages[0].seq,posts.get(child));
  assert.equal((await req('creator','group-topic/pin',{id:child,pinned:true})).status,403);
  assert.equal((await req('creator','group-topic/order',{parent_id:root,version:0,ids:[child]})).status,403);
  for(const topic of [root,child,managed]){
    assert.equal((await req('creator','topic/removal?id='+topic)).status,403);
    assert.equal((await req('creator','direct/group-invite',{id:topic,members:['peer'],version:(await room(topic)).group_version})).status,403);
  }
  const form=new FormData();
  for(const [k,v] of Object.entries({kind:'group',id:root,remove:'1',version:'0'}))form.set(k,v);
  const avatar=await handleApi(new Request(origin+'/api/avatar',{method:'POST',headers:{origin,'oai-authenticated-user-id':'creator','oai-authenticated-user-email':'creator@team.test'},body:form}),env);
  assert.equal(avatar.status,403);
  await mark('creator',root);await mark('creator',child);await mark('creator',managed);
  assert.equal((await archive()).status,409);assert.equal((await markers('creator')).length,3);
  const version=(await room(root)).group_version;
  assert.equal((await req('creator','direct/group-member',{id:root,target:'member',operation:'admin',version})).status,409);
  await ok('admin','direct/group-member',{id:root,target:'creator',operation:'remove',version});
  assert.deepEqual((await markers('creator')).map(m=>m.area),[managed]);
  assert.deepEqual(await markers('member'),retained);
});


async function groupFixture(t,format,names){
  const f=fixture(t),{DB,add,ok}=f;
  await add('owner');await ok('owner','format/switch',{format});
  for(const name of names)await add(name,'barista',format);
  const create=(members,actor='creator')=>ok(actor,'direct/group',{id:crypto.randomUUID(),title:'Пример',members}).then(r=>r.id);
  const room=async(id,user)=>(await ok(user,'state?chat=1')).rooms.find(r=>r.id===id);
  const version=async(id,user)=>(await room(id,user)).group_version;
  const change=async(actor,id,target,operation)=>ok(actor,'direct/group-member',{id,target,operation,version:await version(id,actor)});
  const invite=async(actor,id,...members)=>ok(actor,'direct/group-invite',{id,members,version:await version(id,actor)});
  const archive=async id=>ok('owner','account/delete',{id,confirm:true,revision:(await ok('owner','account/staff-profile?id='+id)).person.revision});
  const readOrder=async id=>{
    const row=await DB.prepare("SELECT ids,version FROM chat_topic_orders WHERE kind='membership:'||?").bind(id).first();
    return row?{last:row.version,...Object.fromEntries(Object.entries(JSON.parse(row.ids)).map(([key,n])=>[Buffer.from(key,'hex').toString(),n]))}:null;
  };
  const events=async id=>DB.prepare("SELECT COUNT(*) n FROM settings WHERE id LIKE 'private-group-transfer/'||hex(?)||'/%'").bind(id).first('n');
  const mute=(id,user)=>DB.prepare("INSERT INTO chat_mutes VALUES(?,'global',?,'owner',NULL,1)").bind(id,user).run();
  return {...f,create,room,change,invite,version,archive,readOrder,events,mute};
}

for(const format of ['brew','fest']){
  test('legacy '+format+' group freezes surviving insertion order before editing and appoints only its oldest eligible member',async t=>{
    const {DB,ok,req,create,version,room,invite,change,archive,readOrder,events,mute}=await groupFixture(t,format,['creator','alpha','zulu','beta','extra']);
    const id=await create(['alpha','zulu']);
    const peer=await create(['beta','alpha'],'zulu');
    const child=(await ok('creator','group-topic',{id:crypto.randomUUID(),parent_id:id,title:'Вопросы',emoji:'📋'})).id;
    const history=await ok('creator','message',{token:crypto.randomUUID(),topic_id:child,body:'Общее обсуждение'});
    const moveToEnd=user=>DB.prepare("INSERT OR REPLACE INTO settings(id) VALUES('private-group/'||hex(?)||'/'||?)").bind(user,id).run();
    await DB.prepare("DELETE FROM chat_topic_orders WHERE kind='membership:'||?").bind(id).run();
    await moveToEnd('alpha');
    assert.equal((await req('creator','direct/group-invite',{id,members:['beta'],version:'old'})).status,409);
    assert.equal(await readOrder(id),null);
    await invite('creator',id,'beta','zulu');
    assert.deepEqual(await readOrder(id),{last:4,creator:1,zulu:2,alpha:3,beta:4});
    await moveToEnd('zulu');
    await invite('creator',id,'alpha','zulu');
    await change('creator',id,'beta','admin');await change('creator',id,'beta','member');
    assert.deepEqual(await readOrder(id),{last:4,creator:1,zulu:2,alpha:3,beta:4});
    assert.equal(await events(id),0);
    const control=await readOrder(peer),controlVersion=await version(peer,'alpha');
    const stale=await version(id,'creator');await mute(id,'creator');
    const receipt=await archive('creator');
    assert.deepEqual(Object.keys(receipt).sort(),['removed','revision','self']);
    assert.equal(await events(id),1);
    assert.deepEqual(await readOrder(id),{last:4,zulu:2,alpha:3,beta:4});
    const viewer={id:'zulu',role:'barista'};
    for(const topic of [id,child]){
      const group=await room(topic,'zulu');
      assert.deepEqual(group.group_admins,['zulu']);assert.equal(group.group_creator,null);
      assert.equal(groupRoster(group,viewer).find(r=>r.id==='zulu').admin,true);
      assert.equal(canInviteGroup(group,viewer),true);
      assert.deepEqual(groupActions(group,viewer,{id:'alpha'}),['remove']);
      assert.equal(await room(topic,'owner'),undefined);
      assert.equal((await req('owner','thread?id='+topic)).status,404);
      assert.equal((await req('zulu','topic/removal?id='+topic)).status,403);
    }
    assert.equal((await ok('alpha','thread?id='+child)).messages[0].seq,history.seq);
    const form=new FormData();
    for(const [k,v] of Object.entries({kind:'group',id,remove:'1',version:'0'}))form.set(k,v);
    const avatar=await handleApi(new Request(origin+'/api/avatar',{method:'POST',headers:{origin,'oai-authenticated-user-id':'zulu','oai-authenticated-user-email':'zulu@team.test'},body:form}),{DB,TEAM_OWNER_EMAIL:'owner@team.test'});
    assert.equal(avatar.status,403);
    assert.equal((await req('zulu','group-topic/pin',{id:child,pinned:true})).status,403);
    assert.equal((await req('zulu','group-topic/order',{parent_id:id,ids:[child],version:0})).status,403);
    const v=await version(id,'zulu');
    assert.notEqual(stale,v);
    assert.equal((await req('zulu','direct/group-member',{id,target:'alpha',operation:'admin',version:v})).status,409);
    assert.equal((await req('zulu','direct/group-invite',{id,members:['extra'],version:stale})).status,409);
    await invite('zulu',id,'extra');await change('zulu',id,'extra','remove');
    assert.equal(await room(id,'extra'),undefined);assert.equal(await events(id),1);
    assert.equal(await version(peer,'alpha'),controlVersion);assert.deepEqual(await readOrder(peer),control);
    await archive('zulu');assert.deepEqual((await room(id,'beta')).group_admins,['alpha']);
    await archive('alpha');assert.deepEqual((await room(id,'beta')).group_admins,['beta']);
    assert.equal(await events(id),3);assert.deepEqual(await readOrder(id),{last:5,beta:4});
  });

  test('new '+format+' groups retain the high-water mark, reject old replays and serialize competing removals',async t=>{
    const {DB,ok,req,room,version,invite,change,archive,readOrder,events}=await groupFixture(t,format,['creator','zed','able','middle','manager','extra']);
    await DB.prepare("UPDATE members SET role='manager' WHERE id='manager'").run();
    const payload={id:crypto.randomUUID(),title:'Пример',members:['zed','able','middle']};
    const {id}=await ok('creator','direct/group',payload);
    await ok('creator','direct/group',payload);
    assert.deepEqual(await readOrder(id),{last:4,creator:1,zed:2,able:3,middle:4});
    await change('creator',id,'middle','remove');
    assert.equal((await req('creator','direct/group',payload)).status,409);
    assert.deepEqual(await readOrder(id),{last:4,creator:1,zed:2,able:3});
    assert.equal(await room(id,'middle'),undefined);
    await invite('creator',id,'middle','able');await change('creator',id,'zed','remove');
    await invite('creator',id,'zed','manager');
    assert.deepEqual(await readOrder(id),{last:7,creator:1,able:3,middle:5,zed:6,manager:7});
    await archive('creator');assert.deepEqual((await room(id,'manager')).group_admins,['able']);
    const action={id,target:'able',operation:'remove',version:await version(id,'manager')};
    const remove=()=>req('manager','direct/group-member',action);
    const outcomes=await Promise.all([remove(),remove()]);
    assert.deepEqual(outcomes.map(r=>r.status).sort(),[200,409]);
    assert.deepEqual((await room(id,'manager')).group_admins,['middle']);
    assert.equal(await events(id),2);
    assert.deepEqual(await readOrder(id),{last:7,middle:5,zed:6,manager:7});
    await invite('middle',id,'able');
    assert.deepEqual(await readOrder(id),{last:8,middle:5,zed:6,manager:7,able:8});
    assert.equal((await remove()).status,409);
    const at=await version(id,'middle');
    const [exit,invited]=await Promise.all([
      req('manager','direct/group-member',{id,target:'middle',operation:'remove',version:at}),
      req('middle','direct/group-invite',{id,members:['extra'],version:at})]);
    assert.equal([exit,invited].filter(r=>r.status===200).length,1);
    const removed=exit.status===200;
    assert.deepEqual((await room(id,'manager')).group_admins,[removed?'zed':'middle']);
    assert.equal(await events(id),removed?3:2);
    const order=await readOrder(id);assert.equal(Boolean(order.extra),!removed);assert.equal(Boolean(order.middle),!removed);
  });
}


for(const format of ['brew','fest'])test('succession in '+format+' checks actual participation across formats without granting access to observers',async t=>{
  const blocked=['text','tech','silenced','muted','inactive','pending','service','archived','left','excluded'];
  const {DB,ok,add,room,create,archive,readOrder,change,events,mute}=await groupFixture(t,format,['creator','managed','admin',...blocked]);
  await add('other-format','barista',format==='brew'?'fest':'brew');
  const id=await create([...blocked,'other-format']);
  const nobody=await create(['tech','text','pending','inactive','archived','silenced','muted']);
  const survivor=await create(['other-format','admin']);
  const creatorRemains=await create(['creator','other-format'],'managed');
  await change('creator',survivor,'admin','admin');
  await change('managed',creatorRemains,'creator','admin');
  await change('creator',id,'left','remove');
  await DB.prepare("DELETE FROM chat_topic_orders WHERE kind='membership:'||?").bind(id).run();
  await DB.batch([
    DB.prepare("UPDATE members SET role='other' WHERE id='text'"),
    DB.prepare("UPDATE members SET role='techSpecialist' WHERE id='tech'"),
    DB.prepare("UPDATE members SET role='assistant' WHERE id='service'"),
    DB.prepare("UPDATE members SET role='removed' WHERE id='inactive'"),
    DB.prepare("UPDATE staff_registration SET approval_status='pending' WHERE member_id='pending'"),
    DB.prepare("INSERT INTO settings(id) VALUES('room-excluded/'||hex('excluded')||'/'||?)").bind(id)
  ]);
  for(const [member,permission] of [['silenced','!team.participate'],['archived','role.archived.v1']]){
    const role='custom:'+crypto.randomUUID();
    await DB.prepare("INSERT INTO role_profiles VALUES(?,?,?,'all',0,?,1)").bind(role,member,member,JSON.stringify([permission])).run();
    await DB.prepare("UPDATE members SET role=? WHERE id=?").bind(role,member).run();
  }
  await mute(id,'muted');await mute(nobody,'muted');await mute(survivor,'admin');
  await DB.prepare("UPDATE members SET role='other' WHERE id='creator'").run();
  const result=await archive('creator');
  assert.equal(await events(id),1);
  assert.deepEqual((await room(id,'other-format')).group_admins,['other-format']);
  assert.equal((await readOrder(id))['other-format'],blocked.length+1);
  assert.equal(await events(nobody),0);
  assert.deepEqual((await room(nobody,'text')).group_admins,[]);
  assert.equal((await room(nobody,'text')).group_creator,null);
  assert.deepEqual((await room(survivor,'other-format')).group_admins,['admin']);
  assert.equal(await events(survivor),0);
  assert.equal((await room(creatorRemains,'other-format')).group_creator,'managed');
  assert.deepEqual((await room(creatorRemains,'other-format')).group_admins,[]);
  assert.equal(await events(creatorRemains),0);
  const publicState=await ok('owner','state?chat=1');
  for(const group of [id,nobody,survivor,creatorRemains]){
    for(const response of [result,publicState])assert(!JSON.stringify(response).includes(group));
  }
  for(const response of [result,publicState,await ok('other-format','state?chat=1')]){
    assert.doesNotMatch(JSON.stringify(response),/membership:|private-group-transfer/);
  }
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM board_entries WHERE kind='staff-history' AND branch='creator' AND title='staff-archive'").first('n'),1);
});

test('group removal clears the join ledger, keeps the deletion tombstone and leaves unrelated groups alone',async t=>{
  const {ok,req,create,readOrder,version,room,events,DB}=await groupFixture(t,'brew',['creator','first','second']);
  const payload={id:crypto.randomUUID(),title:'Пример',members:['first','second']};
  const {id}=await ok('creator','direct/group',payload);
  const control=await create(['second','first']),before=await readOrder(control);
  const v=await version(id,'creator');
  const userAction={id,target:'first',operation:'remove',version:v};
  assert.equal((await req('second','direct/group-member',userAction)).status,409);
  assert.equal((await room(id,'first')).group_version,v);
  assert.deepEqual(await readOrder(id),{last:3,creator:1,first:2,second:3});
  await DB.prepare("INSERT INTO settings(id) VALUES('private-group-transfer/'||hex(?)||'/fixture/2')").bind(id).run();
  assert.equal(await events(id),1);
  const removal={id,confirm:id,through_seq:0};
  await ok('creator','topic/remove',removal);await ok('creator','topic/remove',removal);
  assert.equal(await readOrder(id),null);assert.equal(await events(id),0);
  assert.equal((await req('creator','direct/group',payload)).status,409);
  assert.equal(await DB.prepare('SELECT kind FROM topics WHERE id=?').bind(id).first('kind'),'removed');
  assert.equal(await room(id,'first'),undefined);
  assert.deepEqual(await readOrder(control),before);
});

for(const format of ['brew','fest']){
  test(format+' private group self-leave revokes inherited access and preserves history and other members',async t=>{
    const {DB,ok,req,create,room,change,invite,version,readOrder}=await groupFixture(t,format,['creator','member','reader','outside']);
    const id=await create(['member','reader','owner']),other=await create(['member']);
    const child=(await ok('member','group-topic',{id:crypto.randomUUID(),parent_id:id,title:'Вопросы',emoji:'📋'})).id;
    const post=async topic_id=>ok('member','message',{token:crypto.randomUUID(),topic_id,body:'Обсуждение'});
    const {seq}=await post(child);
    await ok('member','read',{topic_id:child,seq});
    for(const topic_id of [id,child,other]){
      const message=topic_id===child?seq:(await post(topic_id)).seq;
      for(const actor of ['member','creator'])await ok(actor,'message/unread',{topic_id,seq:message,enabled:true});
    }
    const marks=async author=>(await DB.prepare("SELECT area FROM board_entries WHERE kind='chat-unread' AND author=? ORDER BY area").bind(author).all()).results.map(r=>r.area);
    const retained=await marks('creator'),initial=await version(id,'member');
    const leave=(actor,version,target=actor,root=id)=>req(actor,'direct/group-member',{id:root,target,operation:'leave',version});
    for(const actor of ['creator','outside'])assert.equal((await leave(actor,initial)).status,409);
    assert.equal((await leave('member',initial,'member',child)).status,409);
    assert.equal((await leave('member',undefined)).status,409);
    await change('creator',id,'member','admin');
    const current=await version(id,'member');
    assert.equal((await leave('member',initial)).status,409);
    assert.equal((await leave('member',current,'reader')).status,409);
    assert.equal((await req('member','topic/removal?id='+id)).status,403);
    assert.equal((await marks('member')).length,3);
    const notice=await ok('creator','message',{token:crypto.randomUUID(),topic_id:child,body:'@member перепроверка',mentions:[{start:0,id:'member',label:'member'}]});
    const notifications=()=>ok('member','activity/notifications',{notifications:[{seq:notice.seq,room:child}]});
    const search=async()=>(await ok('member','chat/search?view=direct&q=перепроверка')).items.map(m=>m.seq);
    assert.deepEqual(await notifications(),{keep:[0]});assert.deepEqual(await search(),[notice.seq]);
    const attempts=await Promise.all([leave('member',current),leave('member',current)]);
    assert.deepEqual(attempts.map(r=>r.status).sort(),[200,409]);
    for(const topic of [id,child]){
      assert.equal(await room(topic,'member'),undefined);
      assert.equal((await req('member','thread?id='+topic)).status,404);
      assert.deepEqual((await room(topic,'creator')).group_admins,[]);
    }
    assert.deepEqual(await notifications(),{keep:[]});assert.deepEqual(await search(),[]);
    for(const path of ['chat/target?seq='+seq,'chat/forward-targets?source='+seq,'chat/message-info?topic='+child+'&seq='+seq])
      assert.equal((await req('member',path)).status,404);
    assert.equal((await req('member','message',{token:crypto.randomUUID(),topic_id:child,body:'Позднее'})).status,404);
    assert.deepEqual(await marks('member'),[other]);assert.deepEqual(await marks('creator'),retained);
    assert.equal((await readOrder(id)).member,undefined);
    assert.equal(await DB.prepare("SELECT through_seq FROM regional_reads WHERE topic_id=? AND member_id='member'").bind(child).first('through_seq'),seq);
    assert.equal((await ok('creator','thread?id='+child)).messages[0].author,'member');
    for(const version of [current,undefined])assert.equal((await req('creator','direct/group-invite',{id,members:['member'],version})).status,409);
    await invite('creator',id,'member');
    assert.equal((await leave('member',current)).status,409);
    assert.deepEqual((await room(id,'member')).group_admins,[]);
    assert.equal((await ok('member','thread?id='+child)).messages[0].seq,seq);
    await DB.prepare("UPDATE members SET role='other' WHERE id='reader'").run();
    for(const actor of ['member','reader','owner'])await change(actor,id,actor,'leave');
    assert.deepEqual((await room(id,'creator')).group_members,['creator']);
  });
}

test('self-leave by the last administrator transfers management, never authorship or deletion rights',async t=>{
  const {req,create,room,change,archive,events}=await groupFixture(t,'brew',['creator','first','second']);
  const id=await create(['first','second']);
  await archive('creator');
  assert.deepEqual((await room(id,'first')).group_admins,['first']);
  await change('first',id,'first','leave');
  const remaining=await room(id,'second');
  assert.equal(remaining.group_creator,null);assert.deepEqual(remaining.group_admins,['second']);
  assert.equal(await events(id),2);
  assert.equal((await req('second','topic/removal?id='+id)).status,403);
  await change('second',id,'second','leave');
  assert.equal(await room(id,'second'),undefined);
});
