import test from 'node:test';
import assert from 'node:assert/strict';
import {chatDraftKeys,resolveReply} from '../src/client/chat-draft.js';
import {draftKey,editDraft,finishSend,forgetDrafts,hasPendingDraftFile,hasUnsentMobileDraft,preferredDraft,prepareSend,readDraft,selectDraft,watchDraft} from '../src/client/drafts.js';

function setup(t){
  const values=new Map(),sessionStorage={
    get length(){return values.size;},key:i=>[...values.keys()][i],
    setItem:(key,value)=>values.set(key,value),getItem:key=>values.get(key),removeItem:key=>values.delete(key)
  };
  const old=globalThis.window;
  globalThis.window={sessionStorage};
  const user=crypto.randomUUID(),topic={kind:'topic',region:'domodedovo',title:'Пример',id:crypto.randomUUID()};
  t.after(()=>{forgetDrafts(user);if(old)globalThis.window=old;else delete globalThis.window;});
  const keys=chatDraftKeys(user,topic,topic.region,'fest');
  return {values,sessionStorage,user,topic,keys};
}
const reload=()=>import('../src/client/drafts.js?'+crypto.randomUUID());

test('one occupied historical slot follows the same topic, never a title or a second account',async t=>{
  const {keys,user,topic,values}=setup(t);
  for(const key of keys){
    const data={text:'@Смена Проверка',mentions:[{start:0,label:'Смена',id:'team'}],token:crypto.randomUUID(),material:'card'};
    values.set(key,JSON.stringify(data));
    const app=await reload();
    for(const region of ['kmv','domodedovo'])for(const format of ['brew','fest']){
      const current=chatDraftKeys(user,{...topic,region},region,format);
      assert.deepEqual(current,keys);
      const selected=current[app.preferredDraft(...current.map(app.readDraft))];
      assert.equal(selected,key);assert.deepEqual(app.prepareSend(selected),data);
      for(const other of [chatDraftKeys(user+'2',topic,region,format),chatDraftKeys(user,{...topic,id:'different'},region,format)])
        assert(other.every(k=>!app.hasDraft(app.readDraft(k))));
    }
    assert.equal(values.size,1);
    app.finishSend(key,data.token);
    assert.equal(app.hasUnsentMobileDraft(),false);assert.equal(values.size,0);
  }
});

test('both city branches and non-territorial format keys stay independent',t=>{
  const {user,topic}=setup(t);
  for(const kind of ['direct','private_group','group_topic','lead']){
    const room={...topic,kind,region:'global'};
    for(const format of ['brew','fest']){
      const [key]=chatDraftKeys(user,room,'global',format);
      assert.equal(key,draftKey(user,(format==='fest'?'fest/':'')+topic.id,'global'));
      editDraft(key,{text:format});
    }
    const [brew]=chatDraftKeys(user,room,'global','brew'),[fest]=chatDraftKeys(user,room,'global','fest');
    assert.equal(readDraft(brew).text,'brew');assert.equal(readDraft(fest).text,'fest');
    finishSend(fest,prepareSend(fest).token);assert.equal(readDraft(brew).text,'brew');
    editDraft(brew,{text:''});
  }
  for(const room of [{...topic,region:'both'},{...topic,department_access:'bar'}]){
    for(const region of ['kmv','domodedovo'])assert.deepEqual(chatDraftKeys(user,room,region,'fest'),[draftKey(user,room.id,region)]);
  }
});

test('two drafts, including equal text, retain distinct selections, replies, files and pending tokens',async t=>{
  const {keys:[a,b],topic,values,sessionStorage,user}=setup(t);
  let updates=0;
  const stop=watchDraft(a,()=>updates++);
  const replyRef={topic:topic.id,seq:7,part:1};
  const files=[new File(['fixture-A'],'a.png'),new File(['fixture-B'],'b.png')];
  editDraft(a,{text:'Ответ',files,replyRef});editDraft(b,{text:'Ответ'});
  const first=prepareSend(a),second=prepareSend(b);
  assert.notEqual(first.token,second.token);assert(hasPendingDraftFile());assert(hasUnsentMobileDraft());
  assert.equal(updates,2);stop();
  selectDraft(b,a);assert.equal(preferredDraft(readDraft(a),readDraft(b)),1);
  selectDraft(a,b);assert.equal(preferredDraft(readDraft(a),readDraft(b)),0);
  assert.equal(readDraft(a).files,files);assert.equal(readDraft(a).token,first.token);
  const stored=JSON.parse(values.get(a));
  assert.deepEqual(stored.replyRef,replyRef);assert(!('file' in stored||'files' in stored));
  assert(!values.get(a).includes('fixture-'));
  const app=await reload();
  assert.equal(app.preferredDraft(app.readDraft(a),app.readDraft(b)),0);
  assert(!app.hasPendingDraftFile());assert.equal(app.readDraft(a).fileHints.length,2);
  app.editDraft(a,{files,photoPending:true});
  app.editDraft(a,{files,photoPending:false});
  assert.equal(app.prepareSend(a).token,first.token);
  const before=values.get(a);
  sessionStorage.setItem=()=>{throw Error('quota');};
  editDraft(a,{text:'Новый ввод'});selectDraft(a,b);finishSend(a,first.token,b);
  assert.equal(values.get(a),before);assert.equal(readDraft(a).text,'Новый ввод');
  finishSend(b,second.token,a);
  assert.equal(readDraft(b).text,'');assert.equal(readDraft(a).text,'Новый ввод');assert(hasUnsentMobileDraft());
  forgetDrafts(user);
  assert.equal(values.size,0);assert(!hasPendingDraftFile());assert(!hasUnsentMobileDraft());
});

test('a late receipt cannot erase a changed reply. Only an exact duplicate operation can be retired together',t=>{
  const {keys:[a,b],topic}=setup(t);
  editDraft(a,{text:'Удалить привязку',replyRef:{topic:topic.id,seq:3}});
  const original=prepareSend(a);
  editDraft(a,{replyRef:null});
  const detached=prepareSend(a);
  assert.notEqual(detached.token,original.token);finishSend(a,original.token,b);
  assert.equal(readDraft(a).token,detached.token);
  editDraft(b,{text:detached.text,replyRef:null});prepareSend(b);
  finishSend(a,detached.token,b);assert(hasUnsentMobileDraft());
  finishSend(b,readDraft(b).token,a);assert(!hasUnsentMobileDraft());
});

test('a matching legacy operation leaves no second pending guard on confirmation',t=>{
  const {keys:[a,b],values}=setup(t);
  const data={text:'Ответ',material:'',mentions:[],token:crypto.randomUUID()};
  for(const key of [a,b])values.set(key,JSON.stringify(data));
  selectDraft(b,a);finishSend(b,data.token,a);
  assert(!hasUnsentMobileDraft());assert.equal(values.size,0);
});

test('recovered reply checks the current authorized original, exact frame, room and city',async()=>{
  const ref={seq:10,topic:'desk'},message={seq:10,topic_id:'desk',body:'Новый текст',album:[{part:0,name:'a.png'},{part:1,name:'b.png'}]};
  const read=async path=>{
    const params=new URLSearchParams(path.split('?')[1]);
    assert.deepEqual(Object.fromEntries(params),{id:'desk',region:'domodedovo',around:'10'});
    return {value:{messages:[message]}};
  };
  const check=(r,source=read)=>resolveReply(r,'desk','domodedovo',null,source);
  assert.equal((await check(ref)).body,message.body);
  const selected={...ref,part:1};
  assert.equal((await check(selected)).photoLabel,'Фото 2 из 2');
  await assert.rejects(check({...ref,topic:'other'}));
  await assert.rejects(check({...ref,part:3}));
  for(const value of [{messages:[]},{messages:[{...message,topic_id:'other'}]},{messages:[{...message,seq:11}]},
    {messages:[{...message,album:[message.album[0],{part:2,name:'c.png'}]}]},{messages:[message],moderation:{self:true}}])
    await assert.rejects(check(selected,async()=>({value})));
  await assert.rejects(check(selected,async()=>{throw Error('offline');}));
});
