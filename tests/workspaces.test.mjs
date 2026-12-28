import test from 'node:test';
import {registrationDetails,approveFixture} from './registration-fixture.mjs';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {mutate} from '../src/server/team-data.js';
import {handleApi} from '../src/server/api.js';
import {draftKey} from '../src/client/drafts.js';
import {parseRoute} from '../src/client/navigation.js';
import {allTopics,commonChatId,filterTopics} from '../src/topics.js';
import {canDo,ownerRoleId,ownerTitle,roleFunctions,roleName} from '../src/roles.js';
import {randomBytes} from 'node:crypto';

function fixture(t){
  const DB=database(),env={DB,TEAM_OWNER_EMAIL:'owner@test.cafe'};
  t.after(()=>DB.close());
  const request=(user,path,body,extra={})=>{
    const headers=new Headers(extra);
    if(user){headers.set('oai-authenticated-user-id',user);headers.set('oai-authenticated-user-email',user+'@test.cafe');}
    if(body!==undefined)headers.set('Content-Type','application/json');
    return handleApi(new Request('https://board.test/api/'+path,{headers,method:body===undefined?'GET':'POST',body:body===undefined?undefined:JSON.stringify(body)}),env);
  };
  const ok=async(...args)=>{const r=await request(...args);assert.equal(r.status,200,await r.clone().text());return r.json();};
  const choose=async(user,format='brew',role='barista')=>{
    const result=await ok(user,'format/choose',{...registrationDetails(user+'@test.cafe',format),format,role});
    await approveFixture(DB,user);
    return result;
  };
  return {DB,env,request,ok,choose};
}
const id=()=>crypto.randomUUID();
test('only the verified owner keeps all management functions and both formats independently of the manager role',async t=>{
  const {request,ok,choose}=fixture(t);
  await choose('owner');await choose('manager');
  await ok('owner','role',{id:'manager',role:'manager',dual_access:false});
  await ok('owner','role/profile',{id:'manager',title:'Управляющий',area:'bar',lead:true,
    participates:false,permissions:[],version:0});
  const {viewer,members,role_catalog}=await ok('owner','state');
  assert.equal(roleName(viewer),ownerTitle);
  assert.equal(viewer.profile.title,ownerTitle);
  assert.equal(viewer.profile.participates,true);
  assert.equal(viewer.profile.area,'all');
  assert.equal(viewer.dual_access,1);
  assert.deepEqual([...viewer.profile.permissions].sort(),Object.keys(roleFunctions).sort());
  for(const key of Object.keys(roleFunctions))assert.ok(canDo(viewer,key,'kitchen'),key);
  assert.equal(members.find(person=>person.id==='owner').role_label,ownerTitle);
  assert.equal(members.find(person=>person.id==='owner').role_area,'all');
  assert.ok(!Object.values(role_catalog).some(profile=>profile.title===ownerTitle));
  const {person,roles}=await ok('owner','account/staff-profile?id=owner');
  assert.equal(person.is_owner,true);assert.equal(person.dual_access,1);assert.equal(person.can_assign,false);assert.deepEqual(roles,[]);
  await ok('owner','format/switch',{format:'fest'});
  const directory=await ok('owner','account/owner-directory');
  assert.equal(directory.members.find(person=>person.id==='owner').role_label,ownerTitle);
  await ok('owner','format/switch',{format:'brew'});
  const manager=(await ok('manager','state')).viewer;
  assert.equal(manager.is_owner,false);assert.equal(roleName(manager),'Управляющий');
  assert.equal(canDo(manager,'news.publish'),false);
  assert.equal((await request('manager','account/owner-directory')).status,200);
  assert.equal((await request('owner','role',{id:'manager',role:'owner',dual_access:true})).status,400);
  assert.equal((await request('owner','role/profile',{id:'custom:'+id(),title:ownerTitle,area:'all',
    lead:true,permissions:[],version:0})).status,400);
});
test('onboarding persists, a single format is enforced, and the owner can grant and revoke dual access across formats',async t=>{
  const {request,ok,choose}=fixture(t);
  assert.equal((await request(null,'state')).status,401);
  const initial=await ok('fest-user','state');assert.equal(initial.viewer.home_format,null);assert.deepEqual(initial.materials,[]);
  assert.equal((await request('fest-user','thread?id=bar')).status,409);
  await choose('fest-user','fest');await choose('fest-user','fest');await choose('owner');await choose('manager');await choose('barista');
  await ok('owner','role',{id:'manager',role:'manager'});
  assert.equal((await ok('fest-user','state')).viewer.active_format,'fest');
  assert.equal((await request('fest-user','format/choose',{format:'brew'})).status,409);
  assert.equal((await request('fest-user','format/switch',{format:'brew'})).status,403);
  assert.equal((await request('fest-user','thread?id=bar')).status,200);
  for(const path of ['file?id=open-bar','invoice-folders','entries?kind=training','grants','attachment?id='+id()])
    assert.equal((await request('fest-user',path)).status,403,path);
  assert.equal((await request('fest-user','topic',{id:id(),title:'Не должно сохраниться',area:'all'})).status,403);
  assert.equal((await request('manager','role',{id:'barista',role:'barista',dual_access:true})).status,403);
  await ok('owner','role',{id:'barista',role:'barista',dual_access:true});
  assert.equal((await ok('barista','state')).viewer.dual_access,1);
  assert(!(await ok('barista','state')).members.some(m=>m.id==='fest-user'));
  assert((await ok('owner','state')).members.some(m=>m.id==='fest-user'&&m.home_format==='fest'));
  await ok('owner','role',{id:'fest-user',role:'cook',dual_access:true});
  await ok('fest-user','format/switch',{format:'brew'});assert((await ok('fest-user','state')).materials.length>0);
  assert.equal((await request('fest-user','invoice-folders',undefined,{'X-Okta-Format':'fest'})).status,409);
  await ok('owner','role',{id:'fest-user',role:'cook',dual_access:false});
  assert.equal((await ok('fest-user','state')).viewer.active_format,'fest');
  assert.equal((await request('fest-user','format/switch',{format:'brew'})).status,403);
  await ok('owner','format/switch',{format:'fest'});assert.equal((await ok('owner','state')).topics.length,0);
  await ok('owner','format/switch',{format:'brew'});
  const staff=await ok('barista','state');assert.equal(staff.viewer.locations.length,4);
  assert.deepEqual(staff.viewer.locations.map(v=>v.phone),['+79620090912','+79064621805','+79887057769','+79691111850']);
  assert.equal((await request('manager','venue',{id:'kirova',phone:'+79001112233'})).status,403);
  await ok('owner','venue',{id:'kirova',phone:'8 (900) 111-22-33'});
  assert.equal((await ok('barista','state')).viewer.locations.find(v=>v.id==='kirova').phone,'+79001112233');
});
test('both formats share chat by room and city while retaining the workspace and membership boundaries',async t=>{
  const {DB,request,ok,choose}=fixture(t);
  await choose('owner');await choose('coffee');await choose('festival','fest');await choose('outside','fest');
  await ok('owner','role',{id:'festival',role:'manager'});
  await ok('coffee','profile',{name:'Кофейня'});
  await DB.prepare("UPDATE members SET name=? WHERE id='festival'").bind('Фестиваль').run();
  await ok('pending','format/choose',{...registrationDetails('pending@test.cafe','fest'),format:'fest',role:'barista'});
  const chatState=who=>ok(who,'state?chat=1&region=kmv');
  const brew=await chatState('coffee'),fest=await chatState('festival');
  assert(!brew.topics.some(topic=>topic.id===commonChatId));
  assert(fest.topics.some(topic=>topic.id==='handover'));
  assert(fest.rooms.some(topic=>topic.id==='lead:brew'));
  assert.deepEqual([fest.viewer.active_format,fest.viewer.home_format],['fest','fest']);
  assert.deepEqual(fest.chat_members.map(p=>p.id).sort(),['coffee','festival','outside','owner']);
  assert(fest.chat_members.every(p=>!('email' in p)&&!('workplace' in p)&&!('locations' in p)));
  assert.deepEqual([fest.materials,fest.tasks,fest.members],[[],[],[]]);
  assert.deepEqual((await ok('festival','state')).topics,[]);
  assert.equal((await request('pending','thread?id='+commonChatId)).status,403);
  assert.equal((await request(null,'thread?id='+commonChatId)).status,401);
  for(const path of ['thread?id=handover','thread?id=dept:brew:kitchen','thread?id=lead:brew'])
    assert.equal((await request('festival',path)).status,200,path);
  for(const path of ['file?id=open-bar','invoice-folders','entries?kind=writeoff'])
    assert.equal((await request('festival',path)).status,403,path);

  const send=(who,room,body,options={},region='kmv')=>ok(who,'message?region='+region,{topic_id:room,body,token:id(),...options});
  const thread=(who,room,region='kmv')=>ok(who,'thread?region='+region+'&id='+encodeURIComponent(room));
  const allowed=await send('coffee','handover','@Фестиваль, проверка',{mentions:[{start:0,id:'festival',label:'Фестиваль'}]});
  const reply=await send('festival','handover','Принято',{reply_to:allowed.seq});
  assert.deepEqual((await thread('festival','handover','domodedovo')).messages,[]);
  assert.equal((await thread('coffee','handover')).messages.at(-1).reply_to,allowed.seq);
  assert.equal((await ok('festival','activity?chat=all')).launcher_unread,1);
  await ok('festival','read?region=kmv',{topic_id:'handover',seq:allowed.seq});
  assert.deepEqual(await ok('festival','activity/notifications',{notifications:[{seq:allowed.seq,room:'handover'}]}),{keep:[]});
  await ok('coffee','message/reaction',{topic_id:'handover',seq:reply.seq,emoji:'👍'});
  assert.equal((await thread('festival','handover')).messages.at(-1).reactions[0].count,1);
  await DB.prepare("UPDATE topics SET kind='topic',title='Общий чат двух форматов',emoji='💬' WHERE id='formats-common'").run();
  assert.equal((await request('coffee','message',{topic_id:commonChatId,token:id(),material_id:'open-bar'})).status,403);
  assert.equal((await request('owner','topic/removal?id='+commonChatId)).status,404);

  const {id:dm}=await ok('coffee','direct',{person_id:'festival'});
  assert.equal((await ok('festival','direct',{person_id:'coffee'})).id,dm);
  await send('coffee',dm,'Карта кофейни',{material_id:'open-bar'});
  assert.equal((await thread('coffee',dm)).messages[0].material_id,'open-bar');
  assert.equal((await thread('festival',dm)).messages[0].material_id,null);
  assert.equal((await request('outside','thread?id='+dm)).status,404);
  const scheduled=await ok('festival','direct/scheduled',{id:id(),topic_id:dm,body:'Позже',due_at:Date.now()+60000});
  assert.equal((await ok('festival','direct/scheduled?topic='+dm)).items[0].id,scheduled.id);

  const {id:group}=await ok('festival','direct/group',{id:id(),title:'Обсуждение смен',members:['coffee','owner']});
  const {id:child}=await ok('festival','group-topic',{id:id(),parent_id:group,title:'Смена',emoji:'💬'});
  await ok('festival','group-topic/pin',{id:child,pinned:true});
  await ok('festival','group-topic/order',{parent_id:group,ids:[child],version:0});
  const privatePost=await send('coffee',child,'Пример для участников');
  assert.equal((await thread('festival',child)).messages[0].seq,privatePost.seq);
  assert.equal((await request('outside','thread?id='+child)).status,404);
  assert.equal((await request('outside','chat/target?seq='+privatePost.seq)).status,404);
  assert.equal((await ok('owner','activity?chat=all')).items.some(x=>x.seq===privatePost.seq),true);
  await ok('owner','format/switch',{format:'fest'});
  assert.equal((await thread('owner',child)).messages[0].seq,privatePost.seq);
  assert.equal((await ok('owner','activity?chat=all')).items.some(x=>x.seq===privatePost.seq),true);
  await ok('festival','topic/remove',{id:group,confirm:group,through_seq:privatePost.seq});
  assert.equal((await request('coffee','thread?id='+child)).status,404);
  assert.equal((await ok('festival','topic/remove',{id:group,confirm:group,through_seq:privatePost.seq})).id,group);
  await DB.prepare("UPDATE staff_registration SET approval_status='pending' WHERE member_id='festival'").run();
  assert.equal((await request('festival','thread?id='+dm)).status,403);
  assert.equal((await request('coffee','message',{topic_id:dm,token:id(),body:'После отзыва'})).status,403);
});
test('existing shared history has a read-only archive while messages, read markers and drafts stay regional',async t=>{
  const {DB,request,ok,choose}=fixture(t);await choose('owner');await choose('a');await choose('b');await ok('owner','state');
  await DB.prepare("INSERT INTO topics(id,title,area,description,created_at) VALUES('old-custom','Старая своя тема','bar','',1)").run();
  await DB.prepare("INSERT INTO messages(token,topic_id,author,body,created_at) VALUES('old','old-custom','a','Прежнее сообщение',1)").run();
  for(const region of ['kmv','domodedovo']){
    assert((await ok('b','state?region='+region)).topics.some(x=>x.id==='old-custom'));
    assert((await ok('b','state?region='+region)).topics.find(t=>t.id==='old-custom').has_region_archive);
    const history=await ok('b','thread?id=old-custom&history=shared&region='+region);
    assert.deepEqual(history.messages.map(m=>m.body),['Прежнее сообщение']);
    const oldLink=await ok('b','thread?id=old-custom&region='+region+'&around='+history.messages[0].seq);
    assert.equal(oldLink.archive_anchor,history.messages[0].seq);assert.deepEqual(oldLink.messages,[]);
    await ok('a','message?region='+region,{token:id(),topic_id:'old-custom',body:region});
  }
  const kmv=await ok('b','thread?id=old-custom&region=kmv'),dom=await ok('b','thread?id=old-custom&region=domodedovo');
  assert.deepEqual(kmv.messages.map(x=>x.body),['kmv']);
  assert.deepEqual(dom.messages.map(x=>x.body),['domodedovo']);
  await ok('b','read?region=domodedovo',{topic_id:'old-custom',seq:dom.messages.at(-1).seq});
  const topic=async region=>(await ok('b','state?region='+region)).topics.find(t=>t.id==='old-custom');
  assert.equal((await topic('kmv')).unread,1);assert.equal((await topic('domodedovo')).unread,0);
  const created=await ok('owner','topic',{id:id(),title:'Новая точка',area:'bar',region:'domodedovo'});
  assert(!(await ok('a','state?region=kmv')).topics.some(t=>t.id===created.id));
  assert.equal((await request('a','thread?id='+created.id+'&region=kmv')).status,404);
  await ok('a','message?region=domodedovo',{topic_id:created.id,token:id(),body:'Переезд'});
  await ok('owner','topic/move?region=domodedovo',{id:created.id,region:'kmv'});
  assert.equal((await ok('a','thread?id='+created.id+'&region=kmv')).messages[0].body,'Переезд');
  assert.equal((await request('owner','topic/move',{id:'old-custom',region:'domodedovo'})).status,409);
  assert.notEqual(draftKey('a','bar','kmv'),draftKey('a','bar','domodedovo'));
  assert.equal(parseRoute('#topics/bar?region=domodedovo').region,'domodedovo');
  assert.equal(parseRoute('#settings/team').name,'team');
});
test('private letters omit account and workspace, only owner reads the inbox and the receipt restores an anonymous two-way thread',async t=>{
  const {DB,request,ok,choose}=fixture(t);await choose('owner');await choose('barista');await choose('manager');await choose('another','fest');
  await ok('owner','role',{id:'manager',role:'manager'});
  const key=randomBytes(32).toString('hex'),letter=id(),first={id:letter,key,token:id(),subject:'Рабочий вопрос',body:'Описание ситуации'};
  await ok('barista','letters/create',first);await ok('barista','letters/create',first);
  for(const user of ['manager','barista','another']){
    assert.equal((await request(user,'letters/inbox')).status,403);
    assert.equal((await request(user,'letters/read',{id:letter,inbox:true})).status,403);
    assert.equal((await request(user,'letters/read',{id:letter,key:'0'.repeat(64)})).status,404);
  }
  assert.equal((await ok('manager','letters/mine',{keys:[]})).items.length,0);
  const inbox=await ok('owner','letters/inbox');assert.equal(inbox.items.length,1);
  const feedback={id:letter,inbox:true,body:'Спасибо, проверю поставку',token:id()};
  await ok('owner','letters/reply',feedback);await ok('owner','letters/reply',feedback);
  const thread=await ok('another','letters/read',{id:letter,key});
  assert.deepEqual(thread.messages.map(m=>m.side),['employee','owner']);
  assert.equal(thread.messages[1].body,feedback.body);
  assert.equal((await ok('another','letters/mine',{keys:[{id:letter,key}]})).items[0].last_side,'owner');
  await ok('another','letters/reply',{id:letter,key,body:'Дополнение',token:id(),side:'owner'});
  assert.equal((await ok('owner','letters/read',{id:letter,inbox:true})).messages.at(-1).side,'employee');
  const mine=(await ok('barista','letters/mine',{keys:[{id:letter,key}]})).items[0];
  assert.equal(mine.last_owner_seq,thread.messages[1].seq);
  assert(mine.last_seq>mine.last_owner_seq);
  assert.deepEqual((await ok('another','letters/mine',{keys:[{id:letter,key:'0'.repeat(64)}]})).items,[]);
  const fields=JSON.stringify([inbox,thread,await DB.prepare('SELECT * FROM owner_letters').all(),await DB.prepare('SELECT * FROM owner_letter_messages').all()]);
  for(const secret of [key,'barista','manager@test.cafe','home_format','member_id','workspace','author_id'])assert(!fields.includes(secret),secret);
});

test('mentions attach to selected people, remain private and open the exact message in the correct city',async t=>{
  const {DB,request,ok,choose}=fixture(t);
  for(const user of ['owner','barista','chef','coworker'])await choose(user);
  await choose('fest','fest');
  for(const user of ['barista','chef'])await ok(user,'profile',{name:'Анна Иванова'});
  const topic=(await ok('owner','topic',{id:id(),title:'Обжарка',area:'bar',region:'domodedovo'})).id;
  const body='☕️ @Анна Иванова, проверьте помол. @Анна Иванова';
  const spans=[{start:body.indexOf('@'),id:'barista',label:'Анна Иванова'},{start:body.lastIndexOf('@'),id:'barista',label:'Анна Иванова'}];
  const message={topic_id:topic,token:id(),body,mentions:spans};
  const send='message?region=domodedovo';
  const {seq}=await ok('owner',send,message);
  await ok('owner',send,message);
  assert.equal((await ok('barista','activity')).total,1);
  assert.equal((await ok('chef','activity')).total,0);
  assert.equal((await ok('owner','activity')).total,0);
  assert.equal((await ok('fest','activity')).total,0);
  assert.equal((await request('owner',send,{...message,mentions:spans.map(s=>({...s,id:'chef'}))})).status,409);
  assert.equal((await request('owner',send,{...message,token:id(),mentions:spans.map(s=>({...s,id:'fest'}))})).status,400);
  assert.equal((await request('owner',send,{...message,token:id(),mentions:[{...spans[0],start:1}]})).status,400);
  await ok('barista','profile',{name:'Анна Новая'});await ok('owner',send,message);
  for(let i=0;i<58;i++)await DB.prepare("INSERT INTO messages(token,topic_id,author,body,region,created_at) VALUES(?,?,'owner','Текст','domodedovo',?)").bind(id(),topic,Date.now()).run();
  assert(!(await ok('barista','thread?region=domodedovo&id='+topic)).messages.some(m=>m.seq===seq));
  await ok('owner','topic/move?region=domodedovo',{id:topic,region:'kmv'});
  const item=(await ok('barista','activity')).items[0];
  assert.deepEqual([item.topic_id,item.seq,item.region],[topic,seq,'kmv']);
  assert.equal((await request('barista','thread?region=domodedovo&id='+topic+'&around='+seq)).status,404);
  assert.deepEqual(await ok('barista','mentions/target?seq='+seq),{topic_id:topic,region:'kmv'});
  assert.equal((await request('chef','mentions/target?seq='+seq)).status,404);
  const targeted=await ok('barista','thread?region=kmv&id='+topic+'&around='+seq);
  assert.deepEqual(JSON.parse(targeted.messages.find(m=>m.seq===seq).mentions),spans);
  await ok('chef','mentions/read',{seq});assert.equal((await ok('barista','activity')).total,1);
  await ok('barista','mentions/read',{seq});await ok('barista','mentions/read',{seq});assert.equal((await ok('barista','activity')).total,0);
  assert.equal(parseRoute('#topics/'+topic+'?region=domodedovo&message='+seq).message,seq);
});

test('owner envelope counts unread conversations across formats, clears on opening, and lights up on the next employee reply',async t=>{
  const {ok,choose}=fixture(t);await choose('owner','fest');await choose('author');await choose('other');
  const first={id:id(),key:randomBytes(32).toString('hex'),token:id(),subject:'Заявка',body:'Письмо'};
  await ok('author','letters/create',first);
  assert.equal((await ok('owner','activity')).unread_letters,1);assert(!('unread_letters' in await ok('other','activity')));
  assert.equal((await ok('owner','letters/inbox')).items[0].unread,1);
  await ok('owner','letters/read',{id:first.id,inbox:true,before:Number.MAX_SAFE_INTEGER});
  await ok('author','letters/read',first);
  assert.equal((await ok('owner','activity')).unread_letters,1);
  await ok('owner','letters/read',{id:first.id,inbox:true});assert.equal((await ok('owner','activity')).unread_letters,0);
  await ok('owner','letters/reply',{id:first.id,inbox:true,body:'Ответ',token:id()});
  for(let i=0;i<2;i++)await ok('author','letters/reply',{...first,body:'Дополнение',token:id()});
  assert.equal((await ok('owner','activity')).unread_letters,1);
  await ok('owner','format/switch',{format:'brew'});assert.equal((await ok('owner','letters/inbox')).items[0].unread,1);
  await ok('owner','letters/read',{id:first.id,inbox:true});assert.equal((await ok('owner','activity')).unread_letters,0);
});

test('shift boundaries include closing and preserve out-of-hours tasks, while text edits retain only intact mentions',async()=>{
  const {shiftForTime}=await import('../src/shared.js');
  const {moveSpans,mentionQuery,normalizedMessage}=await import('../src/client/mention-text.js');
  for(const [time,expected] of Object.entries({'06:59':null,'07:00':'first','14:59':'first','15:00':'second','22:59':'second','23:00':'second','23:01':null})){
    assert.equal(shiftForTime(time)?.id||null,expected,time);
  }
  const text='☕ @Анна идём',span={start:2,id:'a',label:'Анна'};
  assert.equal(mentionQuery('почта@анна',10,[]),null);
  assert.equal(mentionQuery('Ну, @Анна И',11,[]).query,'Анна И');
  assert.equal(mentionQuery(text,7,[span]),null);
  assert.deepEqual(moveSpans(text,' '+text,[span]),[{...span,start:3}]);
  assert.deepEqual(moveSpans(text,text.replace('Анна','Инна'),[span]),[]);
  const twins=[{id:'a',label:'Анна',start:0},{id:'b',label:'Анна',start:6}];
  assert.deepEqual(moveSpans('@Анна @Анна','@Анна',twins,0),[{...twins[1],start:0}]);
  assert.deepEqual(moveSpans('@Анна @Анна','@Анна',twins,5),[twins[0]]);
  assert.deepEqual(normalizedMessage({text:' '+text+' ',mentions:[{...span,start:3}]}),{body:text,mentions:[span]});
});

test('selecting a venue scopes the day, both shifts and schedules, and preserves unassigned history',async t=>{
  const {ok,choose,request,DB}=fixture(t);await choose('owner');await choose('staff');
  const base={title:'Сверить остатки',area:'all',audience:'everyone',start_date:'2026-11-21',time:'15:00',repeat_mode:'daily'};
  const before=await ok('owner','state?tasks=venue');assert.deepEqual(before.tasks,[]);assert.equal(before.viewer.locations.length,4);
  assert.equal((await request('owner','task',{...base,id:id()})).status,400);
  assert.equal((await request('owner','task',{...base,branch:'missing',id:id()})).status,400);
  const first={...base,id:id(),branch:'kirova'},second={...base,id:id(),branch:'yam',time:'07:00'};
  await ok('owner','task',first);await ok('owner','task',first);await ok('owner','task',second);
  assert.equal((await request('owner','task',{...first,branch:'yam'})).status,409);
  for(const task of [first,second]){
    const state=await ok('staff','state?tasks=venue&day=2026-11-21&branch='+task.branch);
    assert.deepEqual(state.tasks.map(t=>[t.id,t.branch,t.time]),[[task.id,task.branch,task.time]]);
  }
  await ok('staff','done',{id:first.id,day:'2026-11-21',done:true});
  assert.equal((await request('staff','done',{id:first.id,day:'2026-11-21',done:false,branch:'yam'})).status,409);
  assert.equal((await request('owner','task',{...first,edit:true,version:1,branch:'yam'})).status,409);
  assert.equal((await ok('staff','state?tasks=venue&branch=kirova&day=2026-11-21')).completions.length,1);
  assert.deepEqual((await ok('staff','state?tasks=venue&branch=yam&day=2026-11-21')).completions,[]);
  assert.equal((await ok('owner','state?tasks=venue&task_id='+second.id)).tasks[0].branch,'yam');
  assert.equal(await DB.prepare('SELECT COUNT(*) AS n FROM tasks WHERE branch IS NULL AND sample=1').first('n'),3);
  assert.equal((await request('staff','task',{...base,id:id(),branch:'yam'})).status,403);
});
test('direct rooms are unique per pair, span both cities and their contents and notifications stay between participants',async t=>{
  const {ok,choose,request,DB}=fixture(t);
  for(const who of ['owner','a','b','other'])await choose(who);await choose('fest','fest');
  await ok('a','profile',{name:'Анна'});await ok('b','profile',{name:'Борис'});
  assert.equal((await request('a','direct',{person_id:'a'})).status,400);
  const dm=await ok('a','direct',{person_id:'b'});
  assert(!(await ok('b','state')).rooms.some(r=>r.id===dm.id));
  const [again,reverse]=await Promise.all([ok('a','direct',{person_id:'b'}),ok('b','direct',{person_id:'a'})]);
  assert.equal(again.id,reverse.id);assert.equal(again.id,dm.id);
  const message={topic_id:dm.id,token:id(),body:'Поменяемся сменами?'};
  const post=await ok('a','message?region=domodedovo',message);await ok('a','message?region=kmv',message);
  const item=(await ok('b','activity?chat=all')).items[0];assert.equal(item.kind,'message');assert.equal(item.view,'direct');assert.equal(item.topic,'Анна');
  assert.equal((await ok('a','activity?chat=all')).total,0);
  assert.equal((await ok('b','state')).rooms.find(x=>x.id===dm.id).unread,1);
  assert.equal((await ok('b','thread?id='+dm.id+'&region=kmv')).messages[0].body,message.body);
  for(const who of ['owner','other']){
    const s=await ok(who,'state');assert(!s.rooms.some(r=>r.id===dm.id));assert(!s.topics.some(r=>r.id===dm.id));
    assert.equal((await request(who,'thread?id='+dm.id)).status,404);
    assert.equal((await request(who,'message',{...message,token:id()})).status,404);
    assert.equal((await request(who,'read',{topic_id:dm.id,seq:post.seq})).status,404);
    assert.equal((await request(who,'chat/target?seq='+post.seq)).status,404);
    assert.equal((await ok(who,'activity?chat=all')).total,0);
  }
  assert.equal((await request('a','message',{topic_id:dm.id,body:'@other',token:id(),mentions:[{id:'other',label:'other',start:0}]})).status,400);
  await ok('b','read?region=domodedovo',{topic_id:dm.id,seq:post.seq});
  assert.equal((await ok('b','state?region=kmv')).rooms.find(x=>x.id===dm.id).unread,0);
  const cleared=await ok('b','activity?chat=all');assert.equal(cleared.total,0);assert.equal(cleared.latest.seq,post.seq);
  assert.equal(await DB.prepare("SELECT COUNT(*) AS n FROM topics WHERE kind='direct'").first('n'),1);
});
test('leadership visibility follows current roles for lists, history, posting, mentions, push targeting and role revocation',async t=>{
  const {ok,choose,request}=fixture(t);
  for(const who of ['owner','manager','bar','kitchen','line'])await choose(who);
  for(const [person,role] of Object.entries({manager:'manager',bar:'barChef',kitchen:'kitchenChef',line:'barista'}))await ok('owner','role',{id:person,role});
  const input={id:id(),kind:'lead',title:'Новости и обновления',description:'Внутреннее обсуждение',area:'all',emoji:'📋'};
  assert.equal((await request('line','topic',input)).status,403);
  const [lead,retry]=await Promise.all([ok('manager','topic',input),ok('manager','topic?region=domodedovo',input)]);
  assert.deepEqual(lead,{id:'lead:brew:'+input.id,region:'global',kind:'lead'});assert.deepEqual(retry,lead);
  assert.equal(parseRoute('#topics/'+encodeURIComponent(lead.id)).view,'lead');
  for(const who of ['owner','bar','kitchen']){
    const state=await ok(who,'state?region=domodedovo');
    assert(state.rooms.some(r=>r.id==='lead:brew'));assert(state.rooms.some(r=>r.id==='lead:brew:news'));
    assert.equal(state.rooms.filter(r=>r.id===lead.id).length,1);
    assert(!state.topics.some(r=>r.id===lead.id));
  }
  const line=await ok('line','state');
  assert(![...line.topics,...line.rooms,...line.pinned_topics].some(r=>r.id===lead.id));
  assert.equal((await request('line','thread?id='+lead.id)).status,404);
  const message={topic_id:lead.id,token:id(),body:'@bar сверим график',mentions:[{id:'bar',label:'bar',start:0}]};
  const post=await ok('owner','message',message);
  assert.equal((await ok('bar','activity?chat=all')).items[0].kind,'mention');assert.equal((await ok('kitchen','activity?chat=all')).items[0].view,'lead');
  assert.equal((await ok('line','activity?chat=all')).total,0);
  assert.equal((await ok('line','news')).items.length,0);
  assert.equal((await ok('line','thread?id=announcements')).messages.length,0);
  const matchingUnread=async(user,region)=>{
    const state=await ok(user,'state?region='+region);
    return filterTopics(state.rooms.filter(room=>room.kind==='lead'),{...allTopics,query:'📋',area:'all',unreadOnly:true}).map(room=>room.id);
  };
  assert.deepEqual(await matchingUnread('manager','kmv'),[lead.id]);
  assert.deepEqual(await matchingUnread('line','kmv'),[]);
  await ok('manager','read?region=domodedovo',{topic_id:lead.id,seq:post.seq});
  assert.deepEqual(await matchingUnread('manager','kmv'),[]);
  await ok('manager','message/pin',{topic_id:lead.id,seq:post.seq,enabled:true});
  assert.equal((await ok('kitchen','thread?id='+lead.id+'&region=domodedovo')).pinned.seq,post.seq);
  assert.equal((await request('manager','topic/pin',{topic_id:lead.id,enabled:true})).status,403);
  assert.equal((await request('bar','message',{topic_id:lead.id,token:id(),body:'@line',mentions:[{id:'line',label:'line',start:0}]})).status,400);
  await ok('owner','role',{id:'bar',role:'barista'});
  assert(!(await ok('bar','state')).rooms.some(r=>r.id===lead.id));
  assert.equal((await ok('bar','activity?chat=all')).total,0);assert.equal((await ok('bar','activity')).total,0);
  for(const path of ['thread?id='+lead.id,'chat/target?seq='+post.seq,'mentions/target?seq='+post.seq])assert.equal((await request('bar',path)).status,404);
  assert.equal((await request('bar','message',{...message,token:id()})).status,404);
  assert.equal((await request('line','thread?id='+lead.id+'&around='+post.seq)).status,404);
});

test('changing a topic creation retry cannot change its audience, impersonate a reserved room or create a new public copy',async t=>{
  const {ok,choose,request}=fixture(t);await choose('owner');
  const draft={id:id(),kind:'lead',title:'Проверка смены',area:'bar'};
  const privateRoom=await ok('owner','topic',draft);
  assert.equal((await request('owner','topic',{...draft,kind:'topic'})).status,409);
  assert.equal((await request('owner','topic',{...draft,title:'Другая'})).status,409);
  assert.equal((await request('owner','topic',{...draft,id:privateRoom.id})).status,400);
  assert.equal((await request('owner','topic',{...draft,id:'lead:brew:news'})).status,400);
  for(const kind of ['direct',null,'unknown'])assert.equal((await request('owner','topic',{...draft,id:id(),kind})).status,400);
  assert.equal((await request('owner','topic',{...draft,id:id(),region:'kmv'})).status,400);
  const shared={...draft,id:id(),kind:'topic'};
  assert.deepEqual(await ok('owner','topic',shared),{id:shared.id,region:'kmv'});
  assert.equal((await request('owner','topic',{...shared,kind:'lead'})).status,409);
  const sharedAndPrivate={...draft,id:id()};
  const concurrent=await Promise.all(['topic','lead'].map(kind=>request('owner','topic',{...sharedAndPrivate,kind})));
  assert.deepEqual(concurrent.map(response=>response.status).sort(),[200,409]);
});

test('an ordinary topic message alerts eligible coworkers once, gives mentions priority, and respects the message city',async t=>{
  const {ok,choose}=fixture(t);for(const person of ['owner','worker','chef'])await choose(person);await choose('fast','fest');
  const body='@worker проверим бар';const input={topic_id:'bar',body,token:id(),mentions:[{id:'worker',start:0,label:'worker'}]};
  const msg=await ok('owner','message?region=domodedovo',input);await ok('owner','message?region=domodedovo',input);
  const feed=user=>ok(user,'activity?chat=all');
  assert.deepEqual((await feed('worker')).items.map(x=>[x.seq,x.kind,x.region]),[[msg.seq,'mention','domodedovo']]);
  assert.deepEqual((await feed('chef')).items.map(x=>[x.seq,x.kind,x.region]),[[msg.seq,'message','domodedovo']]);
  assert.equal((await feed('owner')).total,0);assert.equal((await feed('fast')).total,1);
  await ok('chef','read?region=kmv',{topic_id:'bar',seq:msg.seq});assert.equal((await feed('chef')).total,1);
  await ok('chef','read?region=domodedovo',{topic_id:'bar',seq:msg.seq});assert.equal((await feed('chef')).total,0);
});

test('launcher badge follows all unmuted rooms and mentions, and visible receipts clear each room',async t=>{
  const {ok,request,choose}=fixture(t);for(const person of ['owner','worker','chef'])await choose(person);
  const badge=async user=>(await ok(user,'activity?chat=all')).launcher_unread;
  const mentionBody='@worker проверьте смену';
  const mention=await ok('owner','message?region=domodedovo',{topic_id:'bar',body:mentionBody,token:id(),mentions:[{id:'worker',label:'worker',start:0}]});
  assert.equal(await badge('worker'),1);assert.equal(await badge('chef'),1);

  const group=(await ok('owner','direct/group',{id:id(),title:'Закрытая группа',members:['worker','chef']})).id;
  await ok('owner','message',{topic_id:group,body:'Обычное сообщение группы',token:id()});
  assert.equal(await badge('worker'),2);assert.equal(await badge('chef'),2);
  const groupMentionBody='@worker в группе';
  const groupMention=await ok('owner','message',{topic_id:group,body:groupMentionBody,token:id(),mentions:[{id:'worker',label:'worker',start:0}]});
  assert.equal(await badge('worker'),3);

  const dm=(await ok('owner','direct',{person_id:'worker'})).id;
  const directBody='@worker личное сообщение';
  const direct=await ok('owner','message',{topic_id:dm,body:directBody,token:id(),mentions:[{id:'worker',label:'worker',start:0}]});
  assert.equal(await badge('worker'),4,'a direct @mention must not be counted twice');
  const news=await ok('owner','message',{topic_id:'lead:brew:news',body:'Новость для всей команды',token:id()});
  assert.equal(await badge('worker'),5);assert.equal(await badge('chef'),4);

  assert.equal((await request('worker','read?region=domodedovo',{topic_id:'bar',seq:mention.seq+10000})).status,200);
  assert.equal(await badge('worker'),5,'an invalid receipt must not clear older messages');
  const later=await ok('owner','message?region=domodedovo',{topic_id:'bar',body:'Последующее сообщение',token:id()});
  await ok('worker','read?region=domodedovo',{topic_id:'bar',seq:later.seq});
  assert.equal(await badge('worker'),4);
  assert.equal((await ok('worker','activity')).total,2,'only the unread group mention and direct mention remain');
  await ok('worker','read',{topic_id:group,seq:groupMention.seq});assert.equal(await badge('worker'),2);
  await ok('worker','read',{topic_id:dm,seq:direct.seq});assert.equal(await badge('worker'),1);
  await ok('worker','read?region=kmv',{topic_id:'announcements',seq:news.seq});assert.equal(await badge('worker'),0);
  await ok('chef','read?region=domodedovo',{topic_id:'announcements',seq:news.seq});
  await ok('chef','read?region=domodedovo',{topic_id:'bar',seq:later.seq});
  await ok('chef','read',{topic_id:group,seq:groupMention.seq});
  assert.equal(await badge('chef'),0);
});

test('registration requires a line role once and only the owner can promote an employee',async t=>{
  const {request,ok,choose,DB}=fixture(t);
  for(const role of [undefined,'manager','barChef','member','assistant','custom:unassigned','courier','barTrainer','kitchenTrainer','prepCook']){
    assert.equal((await request('new','format/choose',{...registrationDetails('new@test.cafe'),format:'brew',role})).status,400);
    assert.equal((await ok('new','state')).viewer.home_format,null);
  }
  for(const role of ['cook','barista','utility']){
    await choose(role,'brew',role);
    assert.equal((await ok(role,'state')).viewer.role,role);
    assert.equal((await ok(role,'state')).viewer.needs_role,false);
  }
  await choose('new','fest','utility');
  assert.equal((await request('new','format/choose',{format:'fest',role:'manager'})).status,403);
  await choose('owner');
  await ok('owner','role',{id:'cook',role:'kitchenChef'});
  assert.equal((await request('cook','role',{id:'barista',role:'barChef'})).status,403);
  assert.equal((await request('cook','role',{id:'barista',role:'utility'})).status,403);
  await DB.prepare("INSERT INTO members(id,name,role,joined_at,home_format,active_format) VALUES('legacy','Лена','member',1,'brew','brew')").run();
  const old=await ok('legacy','state');assert(old.viewer.needs_role);assert.deepEqual(old.topics,[]);
  assert.equal((await request('legacy','thread?id=bar')).status,409);
  assert.equal((await request('legacy','format/choose',{format:'fest',role:'barista'})).status,409);
  await choose('legacy','brew','barista');
  assert.equal((await ok('legacy','state')).viewer.role,'barista');
  await choose('legacy','brew','barista');
  assert.equal((await request('legacy','format/choose',{format:'brew',role:'cook'})).status,403);
});

test('built-in and custom staff roles stay read-only in the schedule even with a legacy editor grant',async t=>{
  const {DB,ok,request,choose}=fixture(t);
  await choose('owner');
  await choose('employee','brew','barista');
  const member='employee',custom='custom:'+id();
  const slot={day:'2026-11-21',branch:'kirova',shift:'first',area:'bar',members:[member],version:0};
  const schedule='schedule?branch=kirova&day='+slot.day;
  const legacyGrant=['invoices.upload','schedule.manage'];
  for(const [role,title] of [['barista','Бариста'],[custom,'Сотрудник бара']]){
    const profile={id:role,title,area:'bar',lead:false,permissions:legacyGrant,version:0};
    assert.equal((await request('owner','role/profile',profile)).status,400);
    await DB.prepare('INSERT INTO role_profiles(id,title,title_key,area,lead,permissions,version) VALUES(?,?,?,?,0,?,1)')
      .bind(role,title,title.toLowerCase(),'bar',JSON.stringify(legacyGrant)).run();
    await ok('owner','role',{id:member,role});
    const reported=(await ok(member,'state')).viewer.profile.permissions;
    assert.deepEqual(reported,['invoices.upload']);
    assert.deepEqual((await ok('owner','state')).role_catalog[role].permissions,reported);
    assert.deepEqual((await ok(member,schedule+'&view=week')).editable,[]);
    assert.deepEqual((await ok(member,schedule)).candidates,[]);
    assert.equal((await request(member,schedule+'&view=roster&shift=first&area=bar')).status,403);
    assert.equal((await request(member,'schedule/save',slot)).status,403);
  }
  const lead={id:'custom:'+id(),title:'Управляющий баром',area:'bar',lead:true,permissions:['schedule.manage'],version:0};
  await ok('owner','role/profile',lead);
  await ok('owner','role',{id:member,role:lead.id});
  assert.deepEqual((await ok(member,schedule)).editable,['bar']);
  await ok(member,'schedule/save',slot);
  await ok('owner','role',{id:member,role:custom});
  assert.equal((await request(member,'schedule/save',{...slot,version:1,members:[]})).status,403);
  const after=(await ok(member,schedule)).shifts.find(s=>s.shift===slot.shift&&s.area===slot.area);
  assert.deepEqual(after.members.map(p=>p.id),[member]);
  assert.equal(after.version,1);
});

test('the approved Brew workspace selects distinct configured Google schedule links for owner and staff',async t=>{
  const {env,ok,request,choose}=fixture(t);
  const base='https://docs.google.com/spreadsheets/d/';
  const ownerUrl=base+'test_owner-binder/edit?usp=drivesdk';
  const staffUrl=base+'e/test_staff-board/pubhtml?gid=123&single=true';
  const link=async user=>(await ok(user,'state')).viewer.schedule_sheet_url;
  await choose('owner');
  await choose('employee');
  await choose('manager');
  await ok('owner','role',{id:'manager',role:'manager'});
  assert.equal(await link('owner'),undefined);
  assert.equal(await link('employee'),undefined);
  env.OKTA_OWNER_SCHEDULE_URL=ownerUrl;
  assert.equal(await link('owner'),ownerUrl);
  assert.equal(await link('employee'),undefined);
  assert.equal(await link('manager'),undefined);
  env.OKTA_STAFF_SCHEDULE_URL=staffUrl;
  await choose('bar-for-links');assert.equal(await link('bar-for-links'),undefined);
  await ok('owner','role',{id:'employee',role:'other'});
  assert.equal(await link('employee'),undefined);
  await choose('cook-for-links');await ok('owner','role',{id:'cook-for-links',role:'cook'});
  assert.equal(await link('cook-for-links'),undefined);
  const state=await ok('manager','state');
  assert.equal(state.viewer.schedule_sheet_url,staffUrl);
  assert(!JSON.stringify(state).includes(ownerUrl));
  assert.equal((await request(null,'state')).status,401);
  assert.equal(await link('applicant'),undefined);
  await ok('applicant','format/choose',{...registrationDetails('applicant@test.cafe'),format:'brew',role:'barista'});
  assert.equal(await link('applicant'),undefined);
  await choose('fest-schedule','fest');
  assert.equal(await link('fest-schedule'),undefined);
  await ok('owner','format/switch',{format:'fest'});
  assert.equal(await link('owner'),undefined);
  for(const path of ['board-id/view','board-id/preview#gid=10','board-id/pubhtml']){
    env.OKTA_STAFF_SCHEDULE_URL=base+path;
    assert.equal(await link('manager'),base+path);
  }
  for(const invalid of ['','/relative',base+'board-id/export',base+'e/test/edit','https://docs.google.com.evil.test/spreadsheets/d/test/edit',
    staffUrl.replace('https:','http:'),staffUrl.replace('docs.google.com','docs.google.com:8080'),staffUrl.replace('docs.google.com','user@docs.google.com')]){
    env.OKTA_STAFF_SCHEDULE_URL=invalid;
    assert.equal(await link('manager'),undefined);
  }
});

test('role functions and custom leadership are owner-controlled and applied to real operations',async t=>{
  const {request,ok,choose}=fixture(t);await choose('owner');await choose('worker');await choose('peer');
  const role={id:'custom:'+id(),title:'Старший бариста',area:'bar',lead:true,permissions:['topics.create','tasks.manage','materials.manage','news.publish','training.publish'],version:0};
  assert.equal((await request('worker','role/profile',role)).status,403);
  await ok('owner','role/profile',role);await ok('owner','role/profile',role);
  assert.equal((await request('peer2','format/choose',{...registrationDetails('peer2@test.cafe'),format:'brew',role:role.id})).status,400);
  await ok('owner','role',{id:'worker',role:role.id});
  const user=await ok('worker','state');assert(user.rooms.some(r=>r.kind==='lead'));assert.equal(user.viewer.profile.title,role.title);
  assert.equal(user.members.find(p=>p.id==='worker').role_label,role.title);
  const task={id:id(),title:'Проверить бар',branch:'kirova',area:'bar',audience:role.id,start_date:'2026-11-21',time:'10:00',repeat_mode:'once'};
  await ok('worker','task',task);
  assert.equal((await request('worker','task',{...task,id:id(),area:'kitchen'})).status,403);
  assert.equal((await request('worker','material',{id:id(),title:'Карта',area:'bar',kind:'note',steps:'Содержание'})).status,403);
  assert.equal((await request('worker','work-materials',{id:id(),kind:'duties',title:'Старший бариста',duties:'Недоступное изменение'})).status,403);
  const training={id:id(),kind:'training',area:'bar',day:'2026-11-21',title:'Урок',body:'Инструкция',files:[]};
  await ok('worker','entry/begin',training);
  await ok('owner','role/profile',{...role,version:1,permissions:[]});
  assert.equal((await request('worker','entry/publish',{id:training.id})).status,403);
  assert.equal((await request('worker','topic',{id:id(),title:'Новая',area:'bar'})).status,403);
  assert.equal((await request('worker','message',{topic_id:'announcements',token:id(),body:'новость'})).status,403);
  assert.equal((await request('worker','task',{...task,id:id()})).status,403);
  assert.equal((await request('owner','role/profile',{...role,version:1,permissions:['topics.pin']})).status,409);
  await ok('owner','role',{id:'worker',role:'barista'});
  assert(!(await ok('worker','state')).rooms.some(r=>r.kind==='lead'));
  assert.equal((await request('worker','thread?id=lead%3Abrew')).status,404);
  const line=(await ok('owner','state')).role_catalog.barista;
  assert.equal((await request('owner','role/profile',{...line,lead:true})).status,400);
  await ok('owner','role/profile',{...line,permissions:['topics.pin']});
  await ok('worker','topic/pin',{topic_id:'bar',enabled:true});
  assert.equal((await request('worker','role',{id:'peer',role:'manager'})).status,403);
  assert.equal((await request('worker','entry/begin',{...training,kind:'invoices'})).status,403);
  assert.equal((await request('worker','entry/begin',{...training,kind:'content'})).status,400);
});

test('only leadership broadcasts reach Home and the read-only announcements mirror, across cities and retries',async t=>{
  const {request,ok,choose,DB}=fixture(t);await choose('owner');await choose('staff');await choose('other');
  const source='lead:brew:news',mirror='announcements';
  const post=(topic,body,extra={})=>({token:id(),topic_id:topic,body,...extra});
  assert.deepEqual((await ok('staff','state')).pinned_topics.map(x=>x.id),['handover']);
  await ok('owner','topic/pin',{topic_id:'handover',enabled:false});
  assert.deepEqual((await ok('staff','state')).pinned_topics,[]);
  const town=await ok('owner','topic',{id:id(),title:'Открытие точки',area:'all',region:'domodedovo'});
  await ok('owner','topic/pin?region=domodedovo',{topic_id:town.id,enabled:true});
  assert.equal((await ok('staff','state?region=kmv')).pinned_topics[0].region,'domodedovo');
  assert((await ok('owner','state')).rooms.some(room=>room.id===source));
  assert(!(await ok('staff','state')).rooms.some(room=>room.id===source));
  assert.equal((await request('staff','thread?id='+source)).status,404);
  assert.equal((await request('staff','message',post(source,'Отозванные полномочия'))).status,404);
  for(const actor of ['owner','staff']){
    assert.equal((await request(actor,'message',post(mirror,'Напрямую'))).status,403);
    assert.equal((await request(actor,'topic',{id:id(),title:'Свой источник',area:'all',official:true})).status,403);
  }
  const dm=await ok('owner','direct',{person_id:'other'});
  for(const room of ['bar','lead:brew',dm.id]){
    const result=await ok('owner','message',post(room,'Не для публикации',{lead_broadcast:1,as_news:1}));
    assert.equal((await request('owner','message/news',{topic_id:room,seq:result.seq,enabled:true})).status,403);
  }
  await DB.prepare("INSERT INTO messages(token,topic_id,author,body,created_at,as_news) VALUES('old-flag','bar','staff','Прежняя отметка',1,1),('old-announcement','announcements','owner','Прежнее объявление',2,1)").run();
  assert.deepEqual((await ok('staff','news')).items,[]);
  assert.deepEqual((await ok('owner','thread?id='+source)).messages,[]);
  assert((await ok('staff','thread?id='+mirror)).messages.some(m=>m.body==='Прежнее объявление'));
  const payload=post(source,'@staff новое меню',{mentions:[{id:'staff',label:'staff',start:0}],material_id:'open-bar'});
  const [first,retry]=await Promise.all([ok('owner','message',payload),ok('owner','message',payload)]);
  assert.equal(first.seq,retry.seq);
  for(const region of ['kmv','domodedovo']){
    const home=(await ok('staff','state?region='+region)).news.items;
    assert.equal(home.length,1);assert.deepEqual([home[0].seq,home[0].topic_id,home[0].region,home[0].material_title],[first.seq,mirror,'both','Открытие бара']);
    const target=await ok('staff','thread?id='+home[0].topic_id+'&region='+region+'&around='+home[0].seq);
    assert(target.messages.some(m=>m.body===payload.body));
  }
  assert.deepEqual((await ok('owner','thread?id='+source)).messages.map(m=>m.seq),[first.seq]);
  assert.equal((await ok('staff','mentions/target?seq='+first.seq)).topic_id,mirror);
  assert.equal((await ok('staff','activity')).total,1);
  await ok('owner','message/pin',{topic_id:source,seq:first.seq,enabled:true});
  assert.equal((await ok('owner','thread?id='+source)).pinned.seq,first.seq);
  assert.equal((await ok('staff','thread?id='+mirror)).pinned,null);
  for(const n of [2,3,4])await ok('owner','message',post(source,'Изменение '+n));
  const news=(await ok('staff','state')).news;
  assert.equal(news.items.length,3);
  assert.deepEqual((await ok('staff','news?before='+news.cursor)).items.map(m=>m.seq),[first.seq]);
  const seq=news.items[0].seq;
  await ok('staff','read?region=kmv',{topic_id:mirror,seq});
  assert.equal((await ok('staff','state?region=domodedovo')).topics.find(r=>r.id===mirror).unread,1); // legacy announcement
  await ok('owner','role',{id:'other',role:'barChef'});
  await ok('other','read',{topic_id:source,seq});
  assert.equal((await ok('other','state')).rooms.find(r=>r.id===source).unread,0);
  await ok('owner','role/profile',{id:'barChef',title:'Шеф бара',area:'bar',lead:true,permissions:['topics.create'],version:0});
  assert.equal((await request('other','message',post(source,'Права отозваны'))).status,403);
  await DB.prepare("UPDATE role_profiles SET lead=0 WHERE id='barChef'").run();
  assert(!(await ok('other','state')).rooms.some(room=>room.kind==='lead'));
  assert.equal((await request('other','thread?id='+source)).status,404);
});

test('message pins remain inside the chat and region, and replacing a pin survives retries and stale unpins',async t=>{
  const {request,ok,choose}=fixture(t);await choose('owner');await choose('a');await choose('b');await choose('outside');
  const say=(user,topic,region)=>ok(user,'message?region='+region,{token:id(),topic_id:topic,body:topic+' '+region});
  const k=await say('a','bar','kmv'),d=await say('b','bar','domodedovo'),k2=await say('a','bar','kmv');
  const pin=(user,topic,seq,region,enabled=true)=>request(user,'message/pin?region='+region,{topic_id:topic,seq,enabled});
  assert.equal((await pin('a','bar',k.seq,'kmv')).status,403);
  assert.equal((await pin('owner','bar',d.seq,'kmv')).status,404);
  assert.equal((await pin('owner','kitchen',k.seq,'kmv')).status,404);
  for(const item of [k,k2,k2])assert.equal((await pin('owner','bar',item.seq,'kmv')).status,200);
  await pin('owner','bar',k.seq,'kmv',false);
  assert.equal((await ok('a','thread?id=bar&region=kmv')).pinned.seq,k2.seq);
  assert.equal((await ok('a','thread?id=bar&region=domodedovo')).pinned,null);
  await pin('owner','bar',d.seq,'domodedovo');await pin('owner','bar',k2.seq,'kmv',false);
  assert.equal((await ok('a','thread?id=bar&region=kmv')).pinned,null);
  assert.equal((await ok('a','thread?id=bar&region=domodedovo')).pinned.seq,d.seq);
  const dm=await ok('a','direct',{person_id:'b'}),m=await say('a',dm.id,'kmv');
  assert.equal((await pin('b',dm.id,m.seq,'domodedovo')).status,200);
  assert.equal((await ok('a','thread?id='+dm.id)).pinned.seq,m.seq);
  assert.equal((await pin('owner',dm.id,m.seq,'kmv')).status,404);
  assert.equal((await request('outside','thread?id='+dm.id)).status,404);
});

test('registration validates the authenticated email and personal fields atomically; colleagues cannot read the private record',async t=>{
  const {request,ok,choose,DB}=fixture(t);
  const user='trainee',email=user+'@test.cafe',form={...registrationDetails(email),role:'barista',format:'brew'};
  const submit=body=>request(user,'format/choose',body);
  const initial=await ok(user,'state');
  assert.equal(initial.viewer.account_email,email);
  for(const patch of [
    {email:undefined}, {email:'other@test.cafe'}, {email:'not-an-address'},
    {full_name:''}, {full_name:'Иван'}, {full_name:'123 456'},
    {birth_date:'1999-02-29'}, {birth_date:'2020-13-01'}, {birth_date:'2999-01-01'}, {birth_date:null},
    {gender:''}, {gender:undefined}, {gender:'invalid'}, {role:'manager'}
  ]){
    const response=await submit({...form,...patch});
    assert.equal(response.status,400,await response.text());
  }
  assert.equal(await DB.prepare('SELECT count(*) n FROM staff_registration').first('n'),0);
  assert.equal((await ok(user,'state')).viewer.home_format,null);
  const complete={...form,email:'  TRAINEE@TEST.CAFE ',full_name:'  Ким   Анна '};
  assert.equal((await submit(complete)).status,200);
  assert.equal((await submit(complete)).status,200);
  const saved=await DB.prepare('SELECT * FROM staff_registration WHERE member_id=?').bind(user).first();
  assert.equal(saved.full_name,'Ким Анна');assert.equal(saved.email,email);assert.equal(saved.birth_date,form.birth_date);
  assert.equal(saved.gender,'female');
  await submit({...form,full_name:'Подмена Имени'});
  assert.equal(await DB.prepare('SELECT full_name FROM staff_registration WHERE member_id=?').bind(user).first('full_name'),'Ким Анна');
  assert.equal((await ok(user,'state')).viewer.account_email,undefined);
  await approveFixture(DB,user);await choose('coworker');
  const directory=(await ok('coworker','state')).members;
  const record=directory.find(member=>member.id===user);assert(record);
  for(const key of ['full_name','email','account_email','birth_date','gender'])assert.equal(record[key],undefined);
  await DB.prepare("INSERT INTO members(id,name,role,joined_at,home_format,active_format,role_confirmed) VALUES('registered','Анна','barista',1,'brew','brew',1)").run();
  assert((await ok('registered','state')).viewer.needs_registration);
  assert.equal((await request('registered','format/choose',{format:'brew'})).status,400);
  assert.equal(await DB.prepare("SELECT member_id FROM staff_registration WHERE member_id='registered'").first(),null);
});

test('only registered, approved staff receive workspace data and an authenticated owner decides each application',async t=>{
  const {request,ok,DB}=fixture(t);
  const register=(id,format)=>ok(id,'format/choose',{...registrationDetails(id+'@test.cafe',format),format,role:'barista',approval_status:'approved',is_owner:true});
  const decide=(id,status,previous='pending')=>request('owner','staff/decision',{id,status,previous,...status==='approved'&&{role:'barista',format:'brew'}});
  assert.equal((await decide('candidate','approved')).status,409);
  await register('candidate','brew');await register('owner','fest');await register('second','fest');
  let waiting=await ok('candidate','state');
  assert.equal(waiting.viewer.staff_access,false);assert.equal(waiting.viewer.staff_approval,'pending');assert.deepEqual(waiting.materials,[]);assert.equal(waiting.viewer.locations,undefined);
  const origins=['file?id=open-bar','attachment?id=one','thread?id=bar','calendar?id=one','activity','news','entries?kind=training','invoice-archive','grants','push/config','poker','achievements','letters/inbox','staff/applications'];
  for(const path of origins)assert.equal((await request('candidate',path)).status,403,path);
  for(const path of ['format/switch','letters/send','role','staff/decision','message','entry/begin','push/device'])
    assert.equal((await request('candidate',path,{})).status,403,path);
  assert.equal((await request('second','letters/inbox')).status,403);
  for(const method of ['HEAD','PUT']){
    const resource=method==='HEAD'?'attachment?id=hidden':'entry/upload?id=hidden';
    const req=new Request('https://board.test/api/'+resource,{method,headers:{'oai-authenticated-user-id':'candidate','oai-authenticated-user-email':'candidate@test.cafe'}});
    const response=await handleApi(req,{DB,TEAM_OWNER_EMAIL:'owner@test.cafe'});assert.equal(response.status,403,method);
  }
  const owner=await ok('owner','state');assert.equal(owner.viewer.staff_access,true);
  assert.equal(owner.viewer.staff_approval,'approved');
  const applications=await ok('owner','staff/applications');assert.deepEqual(applications.applications.map(r=>r.id).sort(),['candidate','second']);
  const person=applications.applications.find(r=>r.id==='candidate');assert.equal(person.email,'candidate@test.cafe');assert.equal(person.status,'pending');
  assert(!('birth_date' in person)&&!('gender' in person));
  assert.equal(person.contact_note,'');
  assert.equal((await decide('candidate','declined')).status,200);assert.equal((await decide('candidate','declined')).status,200);
  await register('candidate','brew');assert.equal((await ok('candidate','state')).viewer.staff_approval,'declined');
  assert.equal((await decide('candidate','approved')).status,409);
  assert.equal((await decide('candidate','approved','declined')).status,200);assert.equal((await decide('candidate','approved','declined')).status,200);
  assert.equal((await ok('candidate','state')).viewer.staff_access,true);assert.equal((await request('candidate','thread?id=bar')).status,200);
  assert.equal((await request('candidate','staff/applications')).status,403);assert.equal((await request('candidate','staff/decision',{id:'second',status:'approved'})).status,403);
  assert(!(await ok('candidate','state')).members.some(p=>p.id==='second'));
  await DB.prepare("INSERT INTO members(id,name,role,joined_at,home_format,active_format,role_confirmed) VALUES('legacy-lead','Шеф','barChef',1,'brew','brew',1)").run();
  assert.equal((await request('legacy-lead','thread?id=bar')).status,409);
  await ok('legacy-lead','format/choose',{...registrationDetails('legacy-lead@test.cafe'),format:'brew'});
  assert.equal((await ok('legacy-lead','state')).viewer.role,'barChef');assert.equal((await request('legacy-lead','thread?id=bar')).status,403);
});

test('a stale tab cannot submit an action as the next employee after a shared-device account switch',async t=>{
  const {choose,request,ok}=fixture(t);await choose('alice');await choose('bob');
  const before=await ok('bob','state');
  const stale=await request('bob','profile',{name:'Не мой профиль'},{'X-Okta-Account':'alice'});
  assert.equal(stale.status,409);
  assert.equal((await ok('bob','state')).viewer.name,before.viewer.name);
  const fresh=await request('bob','profile',{name:'Борис'},{'X-Okta-Account':'bob'});
  assert.equal(fresh.status,200);
});

test('optional private notes and legacy applications allow an explicit, atomic owner decision',async t=>{
  const {request,ok,choose,DB}=fixture(t);await choose('owner');
  const register=(id,format,note)=>ok(id,'format/choose',{...registrationDetails(id+'@test.cafe',format),format,role:'barista',note});
  const decision=(id,format,role,previous='pending')=>request('owner','staff/decision',{id,status:'approved',format,role,previous});
  const note='Выходим в смену в баре.';
  for(const id of ['dual','move','legacy','contest'])await register(id,'fest',id==='move'?note:undefined);
  const firstQueue=await ok('owner','staff/applications');
  assert.equal(firstQueue.applications.find(row=>row.id==='move').contact_note,note);
  assert.equal((await request('unregistered','staff/contact',{note})).status,409);
  assert.equal((await request('dual','staff/contact',{id:'move',note})).status,400);
  for(const text of [12, 'a'.repeat(601)])assert.equal((await request('dual','staff/contact',{note:text})).status,400);
  await ok('dual','staff/contact',{note:'  '});
  // Applications created by older Sites clients could lack a contact timestamp.
  await DB.prepare("UPDATE staff_registration SET contacted_at=NULL WHERE member_id IN ('legacy','contest')").run();
  const summary=async()=>(await import('../src/server/staff-approval.js')).pendingApplicationsSummary(DB,'owner');
  assert.equal((await summary()).pending_applications,4);assert((await summary()).application_contact_at>0);
  for(const id of ['dual','move'])await ok(id,'staff/contact',{note});
  await ok('dual','staff/contact',{note});assert.equal((await summary()).pending_applications,4);assert((await summary()).application_contact_at>0);
  assert.equal((await request('dual','staff/contact',{note:'Заменённое обращение'})).status,409);
  assert((await ok('dual','state')).viewer.staff_contacted);
  assert(!(await ok('legacy','state')).viewer.staff_contacted);
  assert(!JSON.stringify(await ok('dual','state')).includes(note));
  const queue=await ok('owner','staff/applications');assert.equal(queue.applications.find(r=>r.id==='dual').contact_note,note);
  assert.equal((await request('dual','staff/applications')).status,403);
  for(const [format,role] of [[undefined,'cook'],['brew',undefined],['foreign','cook'],['fest','owner'],['brew','assistant']]){
    assert.equal((await decision('dual',format,role)).status,400);
  }
  assert.equal((await decision('dual','both','barChef')).status,200);
  assert.equal((await decision('dual','both','barChef')).status,200);
  let employee=(await ok('dual','state')).viewer;assert.equal(employee.role,'barChef');assert.equal(employee.active_format,'fest');assert(employee.dual_access);
  await ok('dual','format/switch',{format:'brew'});
  await ok('owner','role',{id:'dual',role:'cook',dual_access:false});
  assert.equal((await decision('dual','both','barChef')).status,200);
  employee=(await ok('dual','state')).viewer;assert.equal(employee.role,'cook');assert(!employee.dual_access);
  assert.equal((await decision('dual','brew','manager')).status,409);
  assert.equal((await decision('move','brew','kitchenChef')).status,200);
  employee=(await ok('move','state')).viewer;assert.equal(employee.home_format,'brew');assert.equal(employee.active_format,'brew');assert(!employee.dual_access);
  assert.equal((await request('move','format/switch',{format:'fest'})).status,403);
  const results=await Promise.all([decision('contest','fest','courier'),decision('contest','both','barChef')]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  const winner=results[0].status===200?'courier':'barChef',actual=(await ok('contest','state')).viewer;
  assert.equal(actual.role,winner);assert.equal(Boolean(actual.dual_access),winner==='barChef');
  await DB.prepare("UPDATE staff_registration SET approval_status='declined' WHERE member_id='legacy'").run();
  await ok('legacy','staff/contact',{note});assert.equal((await ok('legacy','state')).viewer.staff_approval,'pending');
  assert.equal((await summary()).pending_applications,1);
  assert.equal((await request('owner','staff/contact',{note})).status,403);
});


test('initializing a venue directory fills canonical phones without overriding later owner deletions or corrections',async t=>{
  const {DB,ok,choose}=fixture(t);
  await choose('owner');await ok('owner','state');
  await DB.prepare("DELETE FROM settings WHERE id='workspaces-v1'").run();
  await DB.prepare("UPDATE venues SET phone='' WHERE id='yam'").run();
  await DB.prepare("UPDATE venues SET phone='+79990000000' WHERE id='kirova'").run();
  const phone=(state,id)=>state.viewer.locations.find(place=>place.id===id)?.phone;
  const upgraded=await ok('owner','state');
  assert.equal(phone(upgraded,'yam'),'+79691111850');
  assert.equal(phone(upgraded,'kirova'),'+79990000000');
  await ok('owner','venue',{id:'yam',phone:''});
  assert.equal(phone(await ok('owner','state'),'yam'),'');
  await ok('owner','venue',{id:'yam',phone:'+79991111111'});
  assert.equal(phone(await ok('owner','state'),'yam'),'+79991111111');
});

test('owner and manager edit employee details while owner-only fields and unrelated profiles stay private',async t=>{
  const {DB,request,ok,choose}=fixture(t);
  for(const user of ['owner','chief','staff','peer'])await choose(user);
  await choose('fast','fest');
  await ok('owner','role',{id:'chief',role:'manager'});
  const endpoint='account/staff-profile',read=id=>ok('owner',endpoint+'?id='+id);
  const managed=await ok('chief',endpoint+'?id=staff');
  assert(!Object.hasOwn(managed.person,'owner_note'));assert(!managed.person.can_manage_owner);
  assert.equal((await request('chief',endpoint,{id:'staff'})).status,400);
  assert.equal((await request('chief','account/owner-directory')).status,200);
  for(const user of ['staff','fast']){
    assert.equal((await request(user,endpoint+'?id=staff')).status,403);
    assert.equal((await request(user,endpoint,{id:'staff'})).status,403);
    const safe=await (await request(user,'account/owner-directory')).json();
    assert(Array.isArray(safe.members));assert.equal(safe.role_catalog,undefined);
    for(const person of safe.members)for(const key of ['email','full_name','birth_date','gender','owner_note','phone','role','role_label','is_owner'])assert(!Object.hasOwn(person,key),key);
  }
  assert.equal((await request(null,endpoint+'?id=staff')).status,401);
  const first=(await read('staff')).person;
  const edit={id:first.id,revision:first.revision,name:'Лена С.',full_name:'Соколова Елена',gender:'female',
    birth_date:'1992-02-29',workplace:'essentuki',role:'barChef',dual_access:true,owner_note:'Освоила новую кофемашину'};
  await ok('owner',endpoint,edit);
  await ok('owner',endpoint,edit);
  const after=await read('staff');assert(after.roles.some(r=>r.id==='barChef'));
  for(const [k,v] of Object.entries(edit))if(!['revision','dual_access'].includes(k))assert.equal(after.person[k],v);
  assert.equal(after.person.dual_access,1);assert.equal(after.person.email,first.email);
  const state=await ok('peer','state?materials=cards');
  const person=state.members.find(m=>m.id==='staff');
  assert.equal(person.name,edit.name);assert.equal(person.role,'barChef');
  for(const field of ['birth_date','gender','owner_note','workplace','email','full_name'])assert(!Object.hasOwn(person,field));
  assert(!JSON.stringify(await ok('staff','state')).includes(edit.owner_note));
  assert(!JSON.stringify(await ok('owner','account/owner-directory')).includes(edit.owner_note));
  assert.equal((await request('owner',endpoint,{...edit,name:'Старая форма'})).status,409);
  for(const field of ['email','is_owner','password','approval_status']){
    assert.equal((await request('owner',endpoint,{...edit,revision:after.person.revision,[field]:'new'})).status,400);
  }
  assert.equal((await request('owner',endpoint,{...edit,revision:after.person.revision,birth_date:'2025-02-29'})).status,400);
  assert.equal((await read('staff')).person.revision,after.person.revision);
  await ok('staff','profile',{name:'Своё имя'});
  assert.equal((await request('owner',endpoint,{...edit,revision:after.person.revision,name:'Исправление'})).status,409);
  await ok('staff','format/switch',{format:'fest'});
  await ok('owner','format/switch',{format:'fest'});
  await ok('owner',endpoint,{...edit,revision:(await read('staff')).person.revision,dual_access:false});
  assert.equal((await ok('staff','state')).viewer.active_format,'brew');
  const own=(await read('owner')).person;
  const self={id:own.id,revision:own.revision,full_name:own.full_name,birth_date:own.birth_date,gender:own.gender,name:'Владелец команды',owner_note:'Для себя'};
  assert.equal(own.can_assign,false);
  assert.equal((await request('owner',endpoint,{...self,role:'cook'})).status,400);
  await ok('owner',endpoint,self);assert((await ok('owner','state')).viewer.is_owner);
  const pending={...registrationDetails('pending@test.cafe'),format:'brew',role:'barista'};
  await ok('pending','format/choose',pending);
  const applicant=(await read('pending')).person;
  assert(!applicant.can_assign);
  await ok('owner',endpoint,{id:'pending',revision:applicant.revision,name:'Кандидат',full_name:applicant.full_name,birth_date:applicant.birth_date,gender:applicant.gender,owner_note:'Готовит документы'});
  assert.equal((await ok('pending','state')).viewer.staff_approval,'pending');
  for(const kind of ['assistant','removed']){
    await DB.prepare('UPDATE members SET role=? WHERE id=?').bind(kind,'pending').run();
    assert.equal((await request('owner',endpoint+'?id=pending')).status,404);
  }
});

test('owner can change the leadership level of appointed custom roles after creation, initially selectable roles remain staff',async t=>{
  const {ok,request,choose}=fixture(t);
  await choose('owner');await choose('a');
  const role={id:'custom:'+id(),title:'Наставник смены',area:'bar',permissions:[],lead:false,version:0};
  await ok('owner','role/profile',role);
  await ok('owner','role',{id:'a',role:role.id});
  await ok('owner','format/switch',{format:'fest'});
  const elevated={...role,version:1,lead:true,permissions:['topics.create']};
  await ok('owner','role/profile',elevated);
  assert((await ok('a','state')).rooms.some(r=>r.kind==='lead'));
  const downgrade={...role,version:2,lead:false};
  assert.equal((await request('owner','role/profile',{...downgrade,permissions:['news.publish']})).status,400);
  await ok('owner','role/profile',downgrade);
  assert(!(await ok('a','state')).rooms.some(r=>r.kind==='lead'));
  assert.equal((await request('a','thread?id=lead%3Abrew%3Anews')).status,404);
});

test('hiding a DM affects only its recipient list and survives retries without hiding a newer message',async t=>{
  const {ok,request,choose}=fixture(t);
  for(const person of ['a','b','outside','owner'])await choose(person);
  const {id:room}=await ok('a','direct',{person_id:'b'});
  const listed=async who=>(await ok(who,'state')).rooms.some(r=>r.id===room);
  const hide=(who,seq)=>request(who,'direct/hide',{id:room,through_seq:seq});
  assert.equal((await hide('a',0)).status,200);assert.equal(await listed('a'),false);
  await ok('a','direct',{person_id:'b'});assert.equal(await listed('a'),true);
  const send=who=>ok(who,'message',{topic_id:room,body:'Тестовая реплика',token:id()});
  const first=await send('a');
  assert.equal((await hide('outside',first.seq)).status,404);
  assert.equal((await hide('a',first.seq)).status,200);assert.equal(await listed('b'),true);assert.equal(await listed('a'),false);
  assert.equal((await request('owner','topic/removal?id='+room)).status,404);
  assert.equal((await request('owner','topic/remove',{id:room,confirm:room,through_seq:first.seq})).status,404);
  assert.equal((await ok('b','thread?id='+room)).messages.length,1);
  const second=await send('b');assert.equal(await listed('a'),true);
  assert.equal((await hide('a',first.seq)).status,200);assert.equal(await listed('a'),true);
  assert.equal((await hide('a',second.seq)).status,200);assert.equal(await listed('a'),false);
  await ok('b','direct',{person_id:'a'});assert.equal(await listed('a'),false);
  await ok('a','direct',{person_id:'b'});assert.equal(await listed('a'),true);
  assert.deepEqual((await ok('a','thread?id='+room)).messages.map(m=>m.seq),[first.seq,second.seq]);
});

test('department groups separate both cities and preserve notification, membership and role checks',async t=>{
  const {ok,request,choose,DB}=fixture(t);
  await choose('owner');await choose('chef');await choose('cook','brew','cook');await choose('bar');
  await choose('utility','brew','utility');await choose('outside','brew','other');
  await ok('owner','role',{id:'chef',role:'barChef'});
  const kitchen='dept:brew:kitchen',bar='dept:brew:bar';
  const rooms=async who=>(await ok(who,'state')).topics.filter(s=>s.department_access).map(s=>s.id).sort();
  for(const who of ['chef','owner'])assert.deepEqual(await rooms(who),[bar,kitchen,'okta-cooks']);
  for(const who of ['cook','utility'])assert.deepEqual(await rooms(who),[kitchen,'okta-cooks']);
  assert.deepEqual(await rooms('bar'),[bar]);assert.deepEqual(await rooms('outside'),[]);
  assert((await ok('bar','state')).topics.some(s=>s.id==='kitchen'));
  await ok('owner','topic/pin',{topic_id:kitchen,enabled:true});
  assert(!(await ok('bar','state')).pinned_topics.some(s=>s.id===kitchen));
  const msg=await ok('cook','message?region=kmv',{topic_id:kitchen,body:'Тестовый состав',token:id()});
  assert.deepEqual((await ok('cook','thread?region=domodedovo&id='+kitchen)).messages,[]);
  const domMsg=await ok('cook','message?region=domodedovo',{topic_id:kitchen,body:'Другая площадка',token:id()});
  assert.deepEqual((await ok('cook','thread?region=kmv&id='+kitchen)).messages.map(m=>m.seq),[msg.seq]);
  assert.equal((await request('bar','thread?id='+kitchen)).status,404);
  assert.equal((await request('cook','message',{topic_id:bar,body:'Тест',token:id()})).status,404);
  const recipients=(await DB.prepare('SELECT member_id FROM message_mentions WHERE message_seq=? ORDER BY member_id').bind(msg.seq).all()).results.map(r=>r.member_id);
  assert.deepEqual(recipients,['chef','owner','utility']);
  await ok('utility','read?region=domodedovo',{topic_id:kitchen,seq:msg.seq});
  assert.equal((await ok('utility','state?region=kmv')).topics.find(s=>s.id===kitchen).unread,1);
  await ok('utility','read?region=domodedovo',{topic_id:kitchen,seq:domMsg.seq});
  assert.equal((await ok('utility','state?region=domodedovo')).topics.find(s=>s.id===kitchen).unread,0);
  assert.equal((await ok('utility','state?region=kmv')).topics.find(s=>s.id===kitchen).unread,1);
  await ok('owner','role',{id:'utility',role:'barista'});
  assert.deepEqual(await rooms('utility'),[bar]);
  assert(!(await ok('utility','activity?chat=all')).items.some(m=>m.seq===msg.seq));
  assert.equal((await request('utility','chat/target?seq='+msg.seq)).status,404);
});

test('only a private group creator removes its complete history, membership markers and attachments',async t=>{
  const {ok,request,choose,env,DB}=fixture(t);
  for(const person of ['creator','member','other'])await choose(person);
  const created=await ok('creator','direct/group',{id:id(),title:'Личная группа',members:['member']});
  const send=(who,body)=>ok(who,'message',{topic_id:created.id,body,token:id()});
  const first=await send('member','Первое сообщение');
  assert.equal((await request('other','topic/removal?id='+created.id)).status,403);
  assert.equal((await request('member','topic/removal?id='+created.id)).status,403);
  assert.equal((await request('other','topic/remove',{id:created.id,confirm:created.id,through_seq:first.seq})).status,403);
  const initial=await ok('creator','topic/removal?id='+created.id);assert.equal(initial.kind,'private_group');
  const last=await send('creator','Новое сообщение');
  assert.equal((await request('creator','topic/remove',{id:created.id,confirm:created.id,through_seq:initial.through_seq})).status,409);
  const key='chat/'+id();
  await DB.prepare('INSERT INTO chat_files(message_seq,object_key,name,size,digest) VALUES(?,?,?,?,?)').bind(last.seq,key,'note.txt',4,'b'.repeat(64)).run();
  await ok('member','read',{topic_id:created.id,seq:last.seq});
  await DB.prepare("INSERT INTO chat_pins(topic_id,region,message_seq) VALUES(?,'global',?)").bind(created.id,last.seq).run();
  env.BUCKET={async delete(){throw Error('offline');}};
  const through=(await ok('creator','topic/removal?id='+created.id)).through_seq;
  assert.equal((await request('creator','topic/remove',{id:created.id,confirm:created.id,through_seq:through})).status,200);
  assert.equal((await request('creator','topic/remove',{id:created.id,confirm:created.id,through_seq:through})).status,200);
  assert.equal((await request('member','thread?id='+created.id)).status,404);
  assert(!(await ok('member','state')).rooms.some(room=>room.id===created.id));
  assert.equal(await DB.prepare("SELECT COUNT(*) AS n FROM settings WHERE id LIKE 'private-group/%' AND substr(id,-?)=?").bind(created.id.length+1,'/'+created.id).first('n'),0);
  for(const table of ['messages','regional_reads','chat_pins'])assert.equal(await DB.prepare('SELECT COUNT(*) AS n FROM '+table+' WHERE topic_id=?').bind(created.id).first('n'),0);
  assert.equal(await DB.prepare('SELECT COUNT(*) AS n FROM message_mentions WHERE message_seq IN (?,?)').bind(first.seq,last.seq).first('n'),0);
  assert.equal(await DB.prepare('SELECT COUNT(*) AS n FROM chat_files WHERE object_key=?').bind(key).first('n'),0);
  assert.equal(await DB.prepare('SELECT COUNT(*) AS n FROM voice_object_cleanup WHERE object_key=?').bind(key).first('n'),1);
  assert.equal((await request('creator','direct/group',{id:created.id.replace(/^dmgroup:/,''),title:'Личная группа',members:['member']})).status,409);
});

test('a leader confirms the current history before retiring an ordinary topic and preserving its attachments',async t=>{
  const {ok,request,choose,env,DB}=fixture(t);
  await choose('owner');await choose('manager');await choose('employee');
  await ok('owner','role',{id:'manager',role:'kitchenChef'});
  const room=id(),create={id:room,title:'Временная группа',description:'Стенд',area:'all',region:'kmv'};
  await ok('manager','topic',create);
  const send=topic_id=>ok('employee','message',{topic_id,body:'Сообщение стенда',token:id()});
  const other=await send('handover'),stored=await send(room);
  const info=()=>ok('manager','topic/removal?id='+room);
  const remove=(who,seq)=>request(who,'topic/remove',{id:room,confirm:room,through_seq:seq});
  const first=await info();assert.equal(first.count,1);
  assert.equal((await request('employee','topic/removal?id='+room)).status,403);
  assert.equal((await remove('employee',stored.seq)).status,403);
  const last=await send(room);
  assert.equal((await remove('manager',first.through_seq)).status,409);
  assert.equal((await ok('employee','thread?id='+room)).messages.length,2);
  assert.equal((await request('manager','topic/remove',{id:room,through_seq:last.seq})).status,400);
  const key='chat/'+id();
  await DB.prepare('INSERT INTO chat_files(message_seq,object_key,name,size,digest) VALUES(?,?,?,?,?)').bind(last.seq,key,'note.txt',4,'a'.repeat(64)).run();
  await ok('manager','message/pin',{topic_id:room,seq:last.seq,enabled:true});
  await ok('employee','read',{topic_id:room,seq:last.seq});
  await DB.prepare('INSERT INTO reads(topic_id,member_id,through_seq) VALUES(?,?,?)').bind(room,'employee',last.seq).run();
  env.BUCKET={async delete(){throw Error('offline');}};
  assert.equal((await remove('manager',(await info()).through_seq)).status,200);
  assert.equal((await remove('manager',last.seq)).status,200);
  assert.equal((await request('employee','thread?id='+room)).status,404);
  assert(!(await ok('owner','state')).topics.some(s=>s.id===room));
  assert.equal((await request('manager','topic',create)).status,409);
  assert.equal((await ok('employee','thread?id=handover')).messages[0].seq,other.seq);
  for(const [table,count] of [['messages',2],['reads',1],['regional_reads',1],['chat_pins',1]])assert.equal(await DB.prepare('SELECT COUNT(*) AS n FROM '+table+' WHERE topic_id=?').bind(room).first('n'),count);
  assert.ok(await DB.prepare('SELECT COUNT(*) AS n FROM message_mentions WHERE message_seq IN (?,?)').bind(stored.seq,last.seq).first('n')>0);
  assert.equal(await DB.prepare('SELECT COUNT(*) AS n FROM chat_files WHERE object_key=?').bind(key).first('n'),1);
  assert.equal(await DB.prepare('SELECT COUNT(*) AS n FROM voice_object_cleanup WHERE object_key=?').bind(key).first('n'),0);
  const {sweepVoiceObjects}=await import('../src/server/voice-cleanup.js');
  const removed=[];env.BUCKET={async delete(keys){removed.push(...keys);}};
  await sweepVoiceObjects(env);assert.deepEqual(removed,[]);
  assert.equal(await DB.prepare('SELECT COUNT(*) AS n FROM voice_object_cleanup').first('n'),0);
  assert.equal((await request('manager','topic/removal?id=announcements')).status,404);
});


test('existing installations receive the cooks room with department access and the staff total refreshes',async t=>{
  const {DB,ok,choose}=fixture(t);
  await choose('owner');await choose('cook','brew','cook');await choose('barista','brew','barista');
  await DB.prepare("INSERT OR IGNORE INTO settings(id) VALUES('workspaces-v1'),('brew-news-v1')").run();
  const owner=await ok('owner','state');
  assert.equal(owner.members.length,3);
  const room=owner.topics.find(topic=>topic.id==='okta-cooks');
  assert.equal(room.title,'Окта повара');assert.equal(room.department_access,'kitchen');
  assert((await ok('cook','state')).topics.some(topic=>topic.id==='okta-cooks'));
  assert(!(await ok('barista','state')).topics.some(topic=>topic.id==='okta-cooks'));
  await choose('new-cook','brew','cook');
  assert.equal((await ok('owner','state')).members.length,4);
});


test('an owner can grant and revoke partner ownership without demoting the primary or last owner',async t=>{
  const {DB,request,ok,choose}=fixture(t);
  for(const user of ['owner','partner','staff'])await choose(user);
  await ok('owner','state');
  const endpoint='account/staff-profile',read=(who,id)=>ok(who,endpoint+'?id='+id);
  const payload=(person,extra={})=>({id:person.id,revision:person.revision,name:person.name,full_name:person.full_name,
    birth_date:person.birth_date,gender:person.gender,workplace:person.workplace,role:person.role,
    dual_access:Boolean(person.dual_access),owner_note:person.owner_note||'',...extra});
  const applicant=(await read('owner','partner')).person;
  assert.equal(applicant.can_manage_owner,true);
  const applicantPage=await read('owner','partner');
  assert.equal(applicantPage.roles[0].id,ownerRoleId);assert.equal(applicantPage.roles[0].title,ownerTitle);
  assert(applicantPage.roles.length>1);
  assert.equal((await request('staff',endpoint,payload(applicant,{owner_access:true}))).status,403);
  const grant=payload(applicant,{owner_access:true});
  await ok('owner',endpoint,grant);
  const promoted=await read('owner','partner');
  assert.equal(promoted.person.is_owner,true);assert.equal(promoted.person.dual_access,1);
  assert.equal(promoted.person.role,applicant.role);assert.equal(promoted.roles[0].id,ownerRoleId);assert(promoted.roles.length>1);
  assert.equal((await ok('partner','state')).viewer.is_owner,true);
  assert.equal((await ok('partner','account/owner-directory')).members.find(p=>p.id==='partner').role_label,ownerTitle);
  assert.equal((await request('owner',endpoint,grant)).status,409);
  const primary=(await read('owner','owner')).person;
  assert.equal(primary.can_manage_owner,false);
  assert.equal((await request('owner',endpoint,payload(primary,{owner_access:false}))).status,400);
  await ok('owner',endpoint,payload((await read('owner','partner')).person,{owner_access:false,dual_access:false}));
  assert.equal((await ok('partner','state')).viewer.is_owner,false);
  await ok('owner',endpoint,payload((await read('owner','partner')).person,{owner_access:true}));
  await DB.prepare("DELETE FROM settings WHERE id='owner/owner'").run();
  const last=(await read('partner','partner')).person;
  assert.equal((await request('partner',endpoint,payload(last,{owner_access:false}))).status,409);
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM settings WHERE id='owner/partner'").first('n'),1);
  assert.equal((await ok('partner','state')).viewer.is_owner,true);
});

test('chat exclusions persist per room, close all reader surfaces and preserve roles and other conversations',async t=>{
  const {DB,request,ok,choose}=fixture(t);
  for(const name of ['owner','manager','employee','chief'])await choose(name);
  await ok('owner','role',{id:'manager',role:'manager',dual_access:false});
  await ok('owner','role',{id:'chief',role:'barChef',dual_access:false});
  const send=(who,room)=>ok(who,'message?region=kmv',{topic_id:room,body:'Синтетическое сообщение',token:id()});
  const message=await send('owner','bar');
  await DB.prepare('INSERT INTO chat_files(message_seq,object_key,name,size,digest) VALUES(?,?,?,?,?)').bind(message.seq,'synthetic-excluded-file','image.png',4,'a'.repeat(64)).run();
  const before=await ok('employee','state');
  const initialCount=(await ok('manager','thread?id='+'bar')).participant_count;
  await ok('manager','read',{topic_id:'bar',seq:message.seq});
  assert.equal((await ok('manager','thread?id='+'bar')).participant_count,initialCount);
  assert.ok((await ok('employee','chat/participants?topic_id='+'bar')).count>=4);
  for(const target of ['manager','owner'])assert.equal((await request('manager','chat/participants',{topic_id:'bar',member_id:target,excluded:true})).status,403);
  assert.equal((await request('employee','chat/participants',{topic_id:'bar',member_id:'chief',excluded:true})).status,403);
  await ok('manager','chat/participants',{topic_id:'bar',member_id:'employee',excluded:true});
  assert.equal((await ok('manager','thread?id='+'bar')).participant_count,initialCount-1);
  await ok('manager','chat/participants',{topic_id:'bar',member_id:'employee',excluded:true});
  for(const path of ['thread?id='+'bar','chat/participants?topic_id='+'bar','chat-file?message='+message.seq,'chat/target?seq='+message.seq])assert.equal((await request('employee',path)).status,404,path);
  for(const [path,body] of [['message',{topic_id:'bar',body:'Закрытый чат',token:id()}],['read',{topic_id:'bar',seq:message.seq}],['message/reaction',{topic_id:'bar',seq:message.seq,emoji:'👍'}]])assert.equal((await request('employee',path,body)).status,404,path);
  const after=await ok('employee','state');
  assert.equal(after.topics.some(t=>t.id==='bar'),false);
  assert.equal(after.pinned_topics?.some(t=>t.id==='bar')||false,false);
  assert.equal(after.viewer.role,before.viewer.role);
  assert.deepEqual((await ok('employee','activity/notifications',{notifications:[{seq:message.seq,room:'bar'}]})).keep,[]);
  await send('employee','handover');
  for(const room of ['handover','dept:brew:bar']){
    await ok('manager','chat/participants',{topic_id:room,member_id:'employee',excluded:true});
    assert.equal((await request('employee','thread?id='+room)).status,404);
    await ok('manager','chat/participants',{topic_id:room,member_id:'employee',excluded:false});
    assert.equal((await request('employee','thread?id='+room)).status,200);
  }
  await ok('manager','chat/participants',{topic_id:'bar',member_id:'employee',excluded:false});
  assert.equal((await request('employee','thread?id='+'bar')).status,200);
  assert.equal((await ok('manager','thread?id='+'bar')).participant_count,initialCount);
  await ok('owner','chat/participants',{topic_id:'lead:brew',member_id:'chief',excluded:true});
  assert.equal((await request('chief','thread?id=lead:brew')).status,404);
  await ok('owner','chat/participants',{topic_id:'lead:brew',member_id:'chief',excluded:false});
  assert.equal((await request('chief','thread?id=lead:brew')).status,200);
});


for(const workspace of ['brew','fest'])for(const format of ['brew','fest']){
  test('move and pin a '+workspace+' topic from '+format+' while preserving links and personal choices',async t=>{
    const {ok,request,DB,choose}=fixture(t);
    await choose('owner',workspace);await choose('coffee');await choose('festival','fest');
    const topic=id(),title='Перепроверка';
    await ok('owner','topic',{id:topic,title,area:'all',region:'kmv'});
    const {seq}=await ok('owner','message',{token:id(),body:title,topic_id:topic});
    await ok('owner','message/pin',{topic_id:topic,seq,enabled:true});
    await ok('coffee','topic/preference',{topic,flag:'pinned',enabled:true});
    await ok('owner','format/switch',{format});
    async function checkPlacement(region,pinned){
      const other=region==='kmv'?'domodedovo':'kmv';
      const stored=await DB.prepare('SELECT workspace,region,pinned FROM topics WHERE id=?').bind(topic).first();
      assert.deepEqual({...stored},{workspace,region,pinned});
      for(const reader of ['coffee','festival']){
        const find=async city=>(await ok(reader,'state?chat=1&region='+city)).topics.find(r=>r.id===topic);
        const row=await find(region);
        assert.equal(row.pinned,pinned);
        assert.equal(row.personal_pinned,reader==='coffee');
        assert.equal(await find(other),undefined);
        const path='thread?id='+topic+'&around='+seq+'&region=';
        const thread=await ok(reader,path+region);
        assert.equal(thread.messages[0].seq,seq);assert.equal(thread.pinned.seq,seq);
        assert.equal((await request(reader,path+other)).status,404);
        assert.deepEqual(await ok(reader,'chat/target?seq='+seq),{topic_id:topic,region});
        for(const suffix of ['','&seq='+seq])assert.deepEqual(
          await ok(reader,'chat/target?topic='+topic+'&region='+other+suffix),{topic_id:topic,region});
        for(const city of [region,other]){
          const results=await ok(reader,'chat/search?q='+encodeURIComponent(title)+'&region='+city);
          assert.equal(results.topics.some(r=>r.topic_id===topic),city===region);
          assert.equal(results.items.some(r=>r.seq===seq),city===region);
        }
      }
    }
    const pin=(user,city,enabled)=>[user,'topic/pin?region='+city,{topic_id:topic,enabled}];
    const move=(user,city,region)=>[user,'topic/move?region='+city,{id:topic,region}];
    assert.equal((await request(...pin('festival','kmv',true))).status,403);
    assert.equal((await request(...move('coffee','kmv','domodedovo'))).status,403);
    await checkPlacement('kmv',0);
    await ok(...pin('owner','kmv',true));await checkPlacement('kmv',1);
    await ok(...move('owner','kmv','domodedovo'));await checkPlacement('domodedovo',1);
    assert.equal((await request(...move('owner','kmv','domodedovo'))).status,404);
    await ok(...pin('owner','domodedovo',false));await checkPlacement('domodedovo',0);
    await ok(...move('owner','domodedovo','kmv'));await checkPlacement('kmv',0);
    assert.equal((await request('owner','topic/pin',{topic_id:'lead:brew',enabled:true})).status,403);
    assert.equal((await request('owner','topic/move',{id:'lead:brew',region:'domodedovo'})).status,409);
    if(format==='fest')assert.equal((await request('owner','topic/pin',{topic_id:'okta-cooks',enabled:true})).status,403);
    for(const invalid of ['lead:brew','okta-cooks',topic+'&seq='+(seq+1)])
      assert.equal((await request('owner','chat/target?topic='+invalid)).status,404);
    await DB.prepare("INSERT INTO settings(id) VALUES('room-excluded/'||hex('festival')||'/'||?)").bind(topic).run();
    for(const suffix of ['','&seq='+seq])
      assert.equal((await request('festival','chat/target?topic='+topic+suffix)).status,404);
  });
}

for(const action of ['topic/move','topic/pin'])test(action+' must win the current snapshot before reporting success',async t=>{
  const {ok,DB,choose}=fixture(t);await choose('owner');await choose('manager','fest');
  await DB.prepare("UPDATE members SET role='manager' WHERE id='manager'").run();
  const topic=id();await ok('owner','topic',{id:topic,title:'Пример',area:'all'});
  const args=action==='topic/pin'?{topic_id:topic,enabled:true}:{id:topic,region:'domodedovo'};
  const viewer={...(await ok('manager','state')).viewer,region:'kmv'};
  async function race(sql,...values){
    const stale={...DB,batch:async statements=>{
      await DB.prepare(sql).bind(...values).run();
      return DB.batch(statements);
    }};
    await assert.rejects(mutate(action,args,stale,viewer),{status:409});
    return {...await DB.prepare('SELECT region,pinned FROM topics WHERE id=?').bind(topic).first()};
  }
  const original={region:'kmv',pinned:0};
  assert.deepEqual(await race("UPDATE members SET role='barista' WHERE id='manager'"),original);
  await DB.prepare("UPDATE members SET role='manager' WHERE id='manager'").run();
  assert.deepEqual(await race("INSERT INTO settings(id) VALUES('room-excluded/'||hex('manager')||'/'||?)",topic),original);
  await DB.prepare("DELETE FROM settings WHERE id='room-excluded/'||hex('manager')||'/'||?").bind(topic).run();
  assert.deepEqual(await race("UPDATE topics SET pinned=1 WHERE id=?",topic),{...original,pinned:1});
  await DB.prepare('UPDATE topics SET pinned=0 WHERE id=?').bind(topic).run();
  await mutate(action,args,DB,viewer);
});

for(const initial of ['brew','fest'])test('lead topic retry after leaving '+initial+' retains identity and rejects conflicting requests',async t=>{
  const {ok,request,DB,choose}=fixture(t);await choose('owner',initial);
  const next=initial==='brew'?'fest':'brew';
  const create={id:id(),title:'Пример',kind:'lead',area:'all',description:'Проверка',emoji:'📋'};
  const send=(input=create)=>ok('owner','topic',input);
  const original=await send();
  const {seq}=await ok('owner','message',{topic_id:original.id,body:'Обсудим',token:id()});
  const stored=()=>DB.prepare('SELECT * FROM topics WHERE id=?').bind(original.id).first();
  const before=await stored();
  await ok('owner','format/switch',{format:next});
  assert.deepEqual(await send(),original);
  assert.deepEqual(await Promise.all([send(),send()]),[original,original]);
  assert.equal((await ok('owner','thread?id='+original.id)).messages[0].seq,seq);
  assert.deepEqual(await stored(),before);
  await choose('manager',next);
  await DB.prepare("UPDATE members SET role='manager' WHERE id='manager'").run();
  assert.equal((await request('manager','topic',create)).status,409);
  for(const change of [{kind:'topic'},{title:'Другое'},{description:'Иная'},{area:'bar'},{emoji:'💬'}])
    assert.equal((await request('owner','topic',{...create,...change})).status,409);
  const count=async()=>DB.prepare('SELECT COUNT(*) AS n FROM topics WHERE title=?').bind(create.title).first('n');
  assert.equal(await count(),1);
  const second={...create,id:id()};
  const [a,b]=await Promise.all([send(second),send(second)]);
  assert.deepEqual(a,b);assert.notEqual(a.id,original.id);assert.equal(await count(),2);
  const own={...create,id:id()};
  const managed=await ok('manager','topic',own);
  await DB.prepare("INSERT INTO settings(id) VALUES('room-excluded/'||hex('manager')||'/'||?)").bind(managed.id).run();
  assert.equal((await request('manager','topic',own)).status,403);
  await DB.prepare("UPDATE members SET role='barista' WHERE id='manager'").run();
  assert.equal((await request('manager','topic',own)).status,403);
  assert.equal(await count(),3);
  assert.deepEqual(await stored(),before);
});

test('chat and news notification totals span both regions and all pages without double counting broadcasts',async t=>{
  const {ok,choose,DB}=fixture(t);
  await choose('owner');await choose('reader');await choose('festival','fest');
  const bulletin={topic_id:'lead:brew:news',body:'Объявление',token:id()};
  const first=await ok('owner','message',bulletin);
  assert.equal((await ok('owner','message',bulletin)).seq,first.seq);
  await DB.prepare(`INSERT INTO messages(token,topic_id,author,body,created_at,as_news,region)
    VALUES('historic','announcements','owner','Старое объявление',1,1,'both')`).run();
  await DB.prepare(`INSERT INTO messages(token,topic_id,author,body,created_at,region)
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<32)
    SELECT 'local-'||i,'bar','owner','Тест',i,CASE WHEN i%2 THEN 'kmv' ELSE 'domodedovo' END FROM n`).run();
  for(const user of ['reader','festival']){
    await DB.prepare(`INSERT INTO message_mentions(message_seq,member_id,kind)
      SELECT seq,?,CASE WHEN token='local-1' THEN 'mention' ELSE 'message' END
      FROM messages WHERE token='historic' OR token LIKE 'local-%'`).bind(user).run();
    const feed=before=>ok(user,'activity?chat=all'+(before?'&before='+before:''));
    const page=await feed(),next=await feed(page.cursor);
    assert.equal(page.items.length,30);
    assert(!page.items.some(item=>item.topic_id==='announcements'));
    assert.equal(next.items.filter(item=>item.lead_broadcast).length,1);
    for(const result of [page,next]){
      assert.deepEqual([result.total,result.launcher_unread,result.chat_unread,result.news_unread],[34,34,33,1]);
      assert.deepEqual(result.chat_regions,{domodedovo:16,kmv:16,shared:1});
    }
    await DB.prepare("INSERT INTO settings(id) VALUES('chat-muted/'||hex(?)||'/bar')").bind(user).run();
    const muted=await feed();
    assert.deepEqual([muted.total,muted.chat_unread,muted.news_unread],[3,2,1]);
    assert.equal(muted.items.filter(item=>item.topic_id==='bar').length,1);
    assert.deepEqual(muted.chat_regions,{domodedovo:0,kmv:1,shared:1});
    await ok(user,'read?region=kmv',{topic_id:'announcements',seq:first.seq});
    assert.equal((await feed()).news_unread,0);
  }
});

test('a personal news marker contributes once to chat and never creates a notification',async t=>{
  const {chatUnread}=await import('../src/client/chat-unread.js');
  const {ok,choose}=fixture(t);await choose('owner');await choose('lead');
  await ok('owner','role',{id:'lead',role:'manager',dual_access:false});
  const source='lead:brew:news',mirror='announcements';
  const post=()=>ok('owner','message',{topic_id:source,body:'Объявление',token:id()});
  const mark=(user,topic_id,seq)=>ok(user,'message/unread?region=kmv',{topic_id,seq,enabled:true});
  const counts=async(user,expected)=>{
    const state=await ok(user,'state?region=kmv');
    assert.deepEqual([state.topics.find(t=>t.id===mirror).unread,state.rooms.find(t=>t.id===source).unread,
      chatUnread(state),(await ok(user,'activity?chat=all')).total],expected);
  };
  const {seq}=await post();
  await mark('owner',source,seq);await counts('owner',[0,1,1,0]);
  await mark('owner',mirror,seq);await counts('owner',[1,1,1,0]);
  await mark('lead',source,seq);await counts('lead',[1,1,1,1]);
  await ok('lead','read?region=kmv',{topic_id:mirror,seq});
  await counts('lead',[0,1,1,0]);
  await post();await counts('lead',[1,2,2,1]);
});
