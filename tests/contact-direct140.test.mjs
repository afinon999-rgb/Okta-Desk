import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {canContactDirect,contactDirectAction} from '../src/client/contact-direct.js';
import {draftKey,editDraft,readDraft} from '../src/client/drafts.js';

const clone=value=>structuredClone(value);
function snapshot(kind='lead',format='brew'){
  const topic={id:kind==='lead'?'lead:brew':'topic-fixture',kind};
  return {id:'peer',person:{id:'peer'},topic,data:{viewer:{id:'viewer',staff_access:true,role:'manager',active_format:format},region:'kmv',topics:kind==='topic'?[topic]:[],rooms:kind==='topic'?[]:[topic],chat_members:[{id:'viewer'},{id:'peer'}]},blocked:''};
}
function harness(input=snapshot()){
  let current=input,fresh=clone(input.data),request=async()=>({id:'dm:fixture'}),refresh=async()=>fresh;
  fresh.rooms.push({id:'dm:fixture',kind:'direct',peer_id:'peer'});
  const calls=[],errors=[],states=[],routes=[];let closes=0;
  const action=contactDirectAction({read:()=>current,request:async(...args)=>{calls.push(args);return request(...args);},refresh:()=>refresh(),close:()=>closes++,navigate:id=>routes.push(id),onBusy:value=>states.push(value),onError:value=>errors.push(value)});
  return {action,calls,errors,states,routes,get closes(){return closes;},set current(value){current=value;},get current(){return current;},get fresh(){return fresh;},set fresh(value){fresh=value;},set request(value){request=value;},set refresh(value){refresh=value;}};
}

for(const kind of ['topic','department','lead','private_group','group_topic'])test(`message contact opens one authorized direct room from ${kind}`,async()=>{
  const h=harness(snapshot(kind));await h.action.open();
  assert.equal(h.calls.length,1);assert.equal(h.calls[0][0],'direct');assert.deepEqual(h.calls[0][1],{person_id:'peer'});
  assert.equal(h.calls[0][2] instanceof AbortSignal,true);assert.deepEqual(h.routes,['dm:fixture']);assert.equal(h.closes,1);assert.deepEqual(h.states,[true,false]);
});
test('Fest uses the same existing personal permissions without reopening its current peer room',async()=>{
  const source=snapshot('topic','fest');assert(canContactDirect(source));
  const initial=harness(clone(source));await initial.action.open();assert.deepEqual(initial.routes,['dm:fixture']);
  source.topic={id:'dm:current',kind:'direct',peer_id:'peer'};source.data.rooms.push(source.topic);
  assert.equal(canContactDirect(source),false);const h=harness(source);await h.action.open();assert.equal(h.calls.length,0);
});
test('self, mismatched contact, no context, nonparticipation and unavailable source/member never post',async()=>{
  const variants=[null,{},snapshot(),snapshot(),snapshot(),snapshot(),snapshot(),snapshot()];
  variants[2].id='other';variants[3].data.viewer.staff_access=false;variants[4].data.viewer.profile={participates:false};
  variants[5].data.chat_members=[];variants[6].data.rooms=[];variants[7].id='viewer';variants[7].person={id:'viewer'};
  for(const current of variants){assert.equal(canContactDirect(current),false);const h=harness();h.current=current;await h.action.open();assert.equal(h.calls.length,0);}
});
test('attachments block the transition with an explanation and neither draft is edited or copied',async()=>{
  const h=harness(),groupKey=draftKey('fixture-140','group','global'),directKey=draftKey('fixture-140','direct','global');
  const file=new File(['fixture'],'attachment.txt',{type:'text/plain'});
  editDraft(groupKey,{text:'Групповой черновик',file,material:'material-fixture'});editDraft(directKey,{text:'Личный черновик'});
  const group=readDraft(groupKey),direct=readDraft(directKey);
  h.current.blocked='Сначала отправьте или уберите вложения.';await h.action.open();assert.equal(h.calls.length,0);assert.match(h.errors.at(-1),/вложения/);
  h.current.blocked='';await h.action.open();assert.deepEqual(h.routes,['dm:fixture']);
  assert.equal(readDraft(groupKey),group);assert.equal(readDraft(groupKey).file,file);assert.equal(readDraft(directKey),direct);
});
test('a double tap shares one pending request; a failure stays open and can be retried',async()=>{
  const h=harness();let reject;h.request=()=>new Promise((_,no)=>{reject=no;});
  const first=h.action.open();await h.action.open();assert.equal(h.calls.length,1);reject(Error('offline'));await first;
  assert.equal(h.closes,0);assert.equal(h.errors.at(-1),'offline');assert.equal(h.states.at(-1),false);
  h.request=async()=>({id:'dm:fixture'});await h.action.open();assert.deepEqual(h.routes,['dm:fixture']);assert.equal(h.calls.length,2);
});
test('close cancels the request and a late successful answer never refreshes or navigates',async()=>{
  const h=harness();let answer,reads=0;h.request=()=>new Promise(resolve=>{answer=resolve;});h.refresh=async()=>{reads++;return h.fresh;};
  const pending=h.action.open();h.action.cancel();assert.equal(h.calls[0][2].aborted,true);answer({id:'dm:fixture'});await pending;
  assert.equal(reads,0);assert.equal(h.closes,0);assert.deepEqual(h.routes,[]);
});
for(const change of ['account','format','topic','region','member','access','attachment'])test(`a ${change} change invalidates a late direct response`,async()=>{
  const h=harness();let answer;h.request=()=>new Promise(resolve=>{answer=resolve;});const pending=h.action.open();const next=clone(h.current);
  if(change==='account')next.data.viewer.id='different';if(change==='format')next.data.viewer.active_format='fest';
  if(change==='topic')next.topic={id:'other',kind:'topic'};if(change==='region')next.data.region='domodedovo';
  if(change==='member')next.data.chat_members=[];if(change==='access')next.data.viewer.staff_access=false;if(change==='attachment')next.blocked='Подготовка вложения';
  h.current=next;answer({id:'dm:fixture'});await pending;assert.deepEqual(h.routes,[]);assert.equal(h.closes,0);
});
for(const defect of ['missing','id','peer','kind','account','format','participant','source'])test(`refreshed ${defect} mismatch cannot open another or unavailable conversation`,async()=>{
  const h=harness();if(defect==='missing')h.fresh=null;
  else if(['id','peer','kind'].includes(defect)){const room=h.fresh.rooms.at(-1);if(defect==='id')room.id='dm:other';if(defect==='peer')room.peer_id='stranger';if(defect==='kind')room.kind='private_group';}
  else if(defect==='account')h.fresh.viewer.id='other';else if(defect==='format')h.fresh.viewer.active_format='fest';
  else if(defect==='participant')h.fresh.chat_members=[];else h.fresh.rooms=h.fresh.rooms.filter(room=>room.kind==='direct');
  await h.action.open();assert.deepEqual(h.routes,[]);assert.equal(h.closes,0);assert.match(h.errors.at(-1),/подтвердить доступ/);
});
test('the chat alone opts in; messages, file selections and other profile entry points keep their own paths',()=>{
  const chat=readFileSync(new URL('../src/client/chat.jsx',import.meta.url),'utf8');
  assert.match(chat,/StaffContact key=.*chat=\{\{data,topic,refresh,blocked:/);
  assert.match(chat,/if\(panel==='stickers'\)/);
  assert.match(chat,/filePreparationRef.current\|\|preparingJpeg\|\|current.file\|\|current.fileHint\|\|current.material/);
  for(const path of ['views.jsx','group-members.jsx','chat-participants.jsx']){
    const source=readFileSync(new URL('../src/client/'+path,import.meta.url),'utf8');assert.doesNotMatch(source,/<StaffContact[^>]*\bchat=/);
  }
  const source=readFileSync(new URL('../src/client/staff-contact.jsx',import.meta.url),'utf8');
  assert.match(source,/onCancel=.*dismiss/);assert.match(source,/onClick=\{dismiss\}>Закрыть/);assert.match(source,/aria-busy=\{opening\}/);
});

test('close during refresh discards a late fresh snapshot without closing another dialog',async()=>{
  const h=harness();let answer,started;const refreshing=new Promise(resolve=>{started=resolve;});
  h.refresh=()=>{started();return new Promise(resolve=>{answer=resolve;});};
  const pending=h.action.open();await refreshing;h.action.cancel();answer(h.fresh);await pending;
  assert.equal(h.closes,0);assert.deepEqual(h.routes,[]);
});
test('an account change while refresh is pending cannot navigate after a valid old snapshot',async()=>{
  const h=harness();let answer,started;const refreshing=new Promise(resolve=>{started=resolve;});
  h.refresh=()=>{started();return new Promise(resolve=>{answer=resolve;});};
  const pending=h.action.open();await refreshing;const next=clone(h.current);next.data.viewer.id='different';h.current=next;
  answer(h.fresh);await pending;assert.equal(h.closes,0);assert.deepEqual(h.routes,[]);
});
