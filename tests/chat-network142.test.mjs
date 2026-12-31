import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {readChatPage,readChatReceipt,writeChatMessage,prepareChatLocalFile,chatReadTimeout,chatTextTimeout,chatFileTimeout,chatLocalFileTimeout} from '../src/client/chat-request.js';
import {setClientWorkspace} from '../src/client/api.js';
import {watchNetworkChange,pollWhileVisible,refreshRequests,shareSnapshot,mergeMessages,mergeThreadRanges,threadPageBounds} from '../src/client/refresh.js';
import {draftKey,editDraft,readDraft,prepareSend,finishSend} from '../src/client/drafts.js';
const source=readFileSync(new URL('../src/client/chat.jsx',import.meta.url),'utf8');
const flush=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};

for(const path of ['thread?id=fixture','thread?id=fixture&before=99'])test(`thread read deadline releases ${path}, even when fetch ignores abort`,async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:0});let signal,calls=0,accepted=0;const late=deferred();
 t.mock.method(globalThis,'fetch',(_path,options)=>{calls++;signal=options.signal;return late.promise;});
 const pending=readChatPage(path,null).then(()=>accepted++);const rejected=assert.rejects(pending,error=>error.code==='chat_timeout');
 await flush();t.mock.timers.tick(chatReadTimeout);await rejected;assert.equal(signal.aborted,true);assert.equal(calls,1);
 late.resolve(Response.json({messages:[{seq:5}]}));await flush();assert.equal(accepted,0);
});
test('ETag 304 preserves the authorized snapshot, no-store, credentials and account/format headers',async t=>{
 setClientWorkspace('brew','network-fixture');const calls=[];let reply=Response.json({messages:[]},{headers:{ETag:'"current"'}});
 t.mock.method(globalThis,'fetch',async(path,options)=>{calls.push(options);return reply;});
 const first=await readChatPage('thread?id=fixture',null);reply=new Response(null,{status:304});assert.equal(await readChatPage('thread?id=fixture',first),first);
 assert.equal(calls[1].headers['If-None-Match'],'"current"');
 for(const options of calls){assert.equal(options.cache,'no-store');assert.equal(options.credentials,'same-origin');assert.equal(options.headers['X-Okta-Account'],'network-fixture');assert.equal(options.headers['X-Okta-Format'],'brew');assert(options.signal);}
});
test('a hanging 304 revalidation has the same deadline without accepting a late page',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:0});const page={etag:'"first"',value:{messages:[{seq:1}]}};let signal;const late=deferred();
 t.mock.method(globalThis,'fetch',(_path,options)=>{signal=options.signal;assert.equal(options.headers['If-None-Match'],'"first"');return late.promise;});
 const pending=readChatPage('thread?id=fixture',page);const rejected=assert.rejects(pending,error=>error.code==='chat_timeout');await flush();t.mock.timers.tick(chatReadTimeout);await rejected;
 assert.equal(signal.aborted,true);late.resolve(new Response(null,{status:304}));await flush();assert.deepEqual(page.value.messages,[{seq:1}]);
});
for(const status of [401,403,404])test(`thread and receipt retain HTTP ${status}`,async t=>{
 t.mock.method(globalThis,'fetch',async()=>Response.json({error:'Доступ закрыт'},{status}));
 await assert.rejects(readChatPage('thread?id=fixture',null),error=>error.status===status);
 await assert.rejects(readChatReceipt('read',{topic_id:'fixture',seq:1}),error=>error.status===status);
});
test('read receipt deadline includes JSON parsing and clears a held receipt',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:0});const body=deferred();let signal;
 t.mock.method(globalThis,'fetch',async(_path,options)=>{signal=options.signal;return {status:200,ok:true,json:()=>body.promise};});
 const pending=readChatReceipt('read',{topic_id:'fixture',seq:1});const rejected=assert.rejects(pending,error=>error.code==='chat_timeout');await flush();t.mock.timers.tick(chatReadTimeout);await rejected;
 assert.equal(signal.aborted,true);body.resolve({});await flush();
});
test('external cancellation aborts pending body work and removes its deadline',async t=>{
 const clock=[],clear=[];t.mock.method(globalThis,'setTimeout',(fn,ms)=>{const ticket={fn,ms};clock.push(ticket);return ticket;});t.mock.method(globalThis,'clearTimeout',ticket=>clear.push(ticket));
 let signal;t.mock.method(globalThis,'fetch',(_path,options)=>{signal=options.signal;return new Promise(()=>{});});
 const controller=new AbortController(),pending=readChatPage('thread?id=fixture',null,controller.signal);const rejected=assert.rejects(pending,error=>error.cancelled===true);
 await flush();controller.abort();await rejected;assert.equal(signal.aborted,true);assert.deepEqual(clear,clock);
});
test('successful requests clear the deadline too',async t=>{
 const tickets=[],cleared=[];t.mock.method(globalThis,'setTimeout',(fn,ms)=>{const ticket={fn,ms};tickets.push(ticket);return ticket;});t.mock.method(globalThis,'clearTimeout',ticket=>cleared.push(ticket));
 t.mock.method(globalThis,'fetch',async()=>Response.json({messages:[]}));await readChatPage('thread?id=fixture',null);assert.deepEqual(cleared,tickets);
});
test('local file preparation expires without allowing a POST after late IndexedDB completion',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:0});const local=deferred();let posts=0;
 const pipeline=prepareChatLocalFile(()=>local.promise).then(()=>posts++);const rejected=assert.rejects(pipeline,error=>error.code==='chat_timeout');
 await flush();t.mock.timers.tick(chatLocalFileTimeout);await rejected;local.resolve();await flush();assert.equal(posts,0);
});
test('a 15 MiB chat file has a long finite deadline, not the text deadline',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:0});let signal,settled=false;t.mock.method(globalThis,'fetch',(_path,options)=>{signal=options.signal;return new Promise(()=>{});});
 const form=new FormData();form.set('file',new Blob(['fixture']),'fixture.txt');
 const pending=writeChatMessage('chat-file-message',form,{file:true}).finally(()=>{settled=true;});const rejected=assert.rejects(pending,error=>error.deliveryUnknown===true);
 await flush();t.mock.timers.tick(chatTextTimeout);await flush();assert.equal(settled,false);assert.equal(signal.aborted,false);
 t.mock.timers.tick(chatFileTimeout-chatTextTimeout);await rejected;assert.equal(signal.aborted,true);
});

function sender(){
 const key=draftKey('query142-tests',crypto.randomUUID(),'global');editDraft(key,{text:'Первый черновик'});
 const state={saving:false,error:'',reply:null,panels:[],refreshes:0,confirmed:0};const lock={current:false},sendRequest={current:null};
 const form=new EventTarget();
 form.addEventListener('desk-composer-sent',()=>state.confirmed++);
 const bindings={Event,key,directTool:null,currentDraftKey:{current:key},filePreparationRef:{current:null},lock,sendRequest,preparingJpeg:false,photoPending:false,readOnly:false,moderation:{},selfMute:null,fileHint:null,file:null,draft:'Первый черновик',material:'',
 setSaving:value=>{state.saving=value;},setSaveError:value=>{state.error=value;},setJpegRecovery:()=>{},prepareSend,finishSend,readDraft,
 data:{region:'kmv',viewer:{id:'query142-tests'}},topic:{id:'fixture'},normalizedMessage:d=>({body:d.text,mentions:[]}),reply:null,writeChatMessage,prepareChatLocalFile,
 alive:{current:true},setReply:update=>{state.reply=typeof update==='function'?update(state.reply):update;},setAttaching:()=>{},setPanel:update=>state.panels.push(update),moreAfter:{current:false},sticking:{current:false},setAway:()=>{},anchor:0,
 load:()=>new Promise(()=>{}),refresh:async()=>{state.refreshes++;},canPrepareChatJpeg:()=>false,isPreparedPhoto:()=>false,chatFileLimit:15*1024*1024,AbortController,FormData,URLSearchParams};
 const code=source.slice(source.indexOf('  async function send(e)'),source.indexOf('  async function sendSticker'));
 const context=vm.createContext(bindings);vm.runInContext(code,context);return {state,key,lock,sendRequest,context,send:()=>context.send({preventDefault(){},currentTarget:form})};
}
test('a failed local operation ID releases the composer without losing the draft or sending anything',async t=>{
 const h=sender();let sends=0;
 t.mock.method(globalThis,'fetch',async()=>{sends++;return Response.json({seq:1});});
 h.context.prepareSend=()=>{throw new TypeError('No operation identifier');};
 await h.send();
 assert.equal(h.lock.current,false);assert.equal(h.state.saving,false);assert.equal(h.sendRequest.current,null);
 assert.equal(readDraft(h.key).text,'Первый черновик');assert.equal(sends,0);assert.match(h.state.error,/подготовить сообщение/);
 h.context.prepareSend=prepareSend;await h.send();assert.equal(sends,1);assert.equal(h.state.confirmed,1);
});
test('successful POST releases the composer even when history never settles, preserving a newer draft/reply',async t=>{
 const h=sender(),post=deferred();t.mock.method(globalThis,'fetch',()=>post.promise);
 const pending=h.send();await flush();editDraft(h.key,{text:'Следующий черновик'});h.state.reply={seq:10};
 post.resolve(Response.json({seq:5}));await pending;
 assert.equal(h.lock.current,false);assert.equal(h.state.saving,false);assert.equal(readDraft(h.key).text,'Следующий черновик');assert.equal(h.state.reply.seq,10);assert.equal(h.state.panels.length,0);assert.equal(h.state.confirmed,0);
});
test('text POST deadline unlocks once, keeps its token and draft, and retry never sends automatically',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:0});const h=sender(),late=deferred(),posts=[];
 t.mock.method(globalThis,'fetch',(_path,options)=>{posts.push(JSON.parse(options.body));return late.promise;});
 const pending=h.send();await flush();const token=readDraft(h.key).token;t.mock.timers.tick(chatTextTimeout);await pending;
 assert.equal(posts.length,1);assert.equal(h.lock.current,false);assert.equal(h.state.saving,false);assert.equal(readDraft(h.key).token,token);assert.equal(readDraft(h.key).text,'Первый черновик');assert.match(h.state.error,/подтвердить доставку/);
 late.resolve(Response.json({seq:5}));await flush();assert.equal(readDraft(h.key).text,'Первый черновик');assert.equal(h.state.confirmed,0);
 t.mock.method(globalThis,'fetch',async(_path,options)=>{posts.push(JSON.parse(options.body));return Response.json({seq:5});});await h.send();
 assert.equal(posts.length,2);assert.equal(posts[1].token,token);assert.equal(readDraft(h.key).text,'');assert.equal(h.state.confirmed,1);
});
test('403 cannot hold sending on its background history refresh',async t=>{
 const h=sender();let loads=0;h.context.load=()=>{loads++;return new Promise(()=>{});};t.mock.method(globalThis,'fetch',async()=>Response.json({error:'Недостаточно прав'},{status:403}));
 await h.send();assert.equal(loads,1);assert.equal(h.lock.current,false);assert.equal(h.state.saving,false);assert.equal(readDraft(h.key).text,'Первый черновик');
});
test('online recovery supersedes the pending read once; old responses cannot update it',async()=>{
 const sourceEffect=source.slice(source.indexOf('  useEffect(()=>{alive.current=true;'),source.indexOf('  useEffect(()=>{\n    const root=feed.current;'));
 let cleanup,online,loads=0,aborts=0,hidden=false;const read=refreshRequests(),held=deferred(),seen=[];
 const context=vm.createContext({useEffect:fn=>{cleanup=fn();},alive:{current:true},accessVersion:{current:0},reads:read,topic:{id:'fixture'},publishing:false,abortReads:()=>aborts++,
  historyRequest:{current:{before:91}},loadEarlier:before=>seen.push(before),pollWhileVisible:()=>()=>{},load:(_before,join)=>read.run(async current=>{loads++;const value=loads===1?await held.promise:'fresh';if(current())seen.push(value);},join),
  document:{get hidden(){return hidden;}},window:{addEventListener:(type,fn)=>{if(type==='online')online=fn;},removeEventListener:()=>{}},navigator:{}});
 vm.runInContext(sourceEffect,context);const old=context.load(0,true);await flush();online();online();online();await flush();assert.equal(loads,2);assert.equal(aborts,1);held.resolve('old');await old;assert.deepEqual(seen,[91,'fresh']);
 hidden=true;online();await flush();assert.equal(loads,2);cleanup();
 const app=readFileSync(new URL('../src/client/app.jsx',import.meta.url),'utf8');assert.match(app,/requests.reconnect\(wake\);/);
});

test('pagination without a validator returns its value wrapper and does not send an ETag',async t=>{
 let options;t.mock.method(globalThis,'fetch',async(_path,own)=>{options=own;return Response.json({messages:[{seq:7}],more:true});});
 const page=await readChatPage('thread?id=fixture&before=99',null);assert.deepEqual(page.value,{messages:[{seq:7}],more:true});assert.equal(page.etag,'');assert.equal(options.headers['If-None-Match'],undefined);
});
test('a sticker timeout never claims that a text draft was saved',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:0});let posts=0;t.mock.method(globalThis,'fetch',()=>{posts++;return new Promise(()=>{});});
 const pending=writeChatMessage('message',{body:'sticker-fixture'},{sticker:true});const rejected=assert.rejects(pending,error=>error.deliveryUnknown&&/доставку стикера/.test(error.message)&&!/Черновик/.test(error.message));
 await flush();t.mock.timers.tick(chatTextTimeout);await rejected;assert.equal(posts,1);
});
test('late local preparation cannot continue the real send pipeline after its separate deadline',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:0});const h=sender(),local=deferred();const file=new File(['fixture'],'fixture.pdf',{type:'application/pdf'});
 editDraft(h.key,{file});h.context.personal=true;h.context.chatMediaType=()=>false;h.context.saveLocalFile=()=>local.promise;
 let posts=0;t.mock.method(globalThis,'fetch',async()=>{posts++;return Response.json({seq:1});});
 const pending=h.send();await flush();const token=readDraft(h.key).token;t.mock.timers.tick(chatLocalFileTimeout);await pending;
 assert.equal(posts,0);assert.equal(h.lock.current,false);assert.equal(h.state.saving,false);assert.equal(readDraft(h.key).file,file);assert.equal(readDraft(h.key).token,token);assert.match(h.state.error,/подготовить файл/);
 local.resolve();await flush();assert.equal(posts,0);
});
test('App online bursts schedule one visible recovery per short window, without feedback loops',t=>{
 t.mock.timers.enable({apis:['Date'],now:0});
 const app=readFileSync(new URL('../src/client/app.jsx',import.meta.url),'utf8');const start=app.indexOf('   const reconnect=');
 const code=app.slice(start,app.indexOf('   const onPush=',start));let hidden=false,recoveries=0;
 const context=vm.createContext({document:{get hidden(){return hidden;}},requests:refreshRequests(),wake:()=>recoveries++});
 vm.runInContext(code+'\nglobalThis.reconnect=reconnect;',context);
 context.reconnect();context.reconnect();t.mock.timers.tick(500);context.reconnect();assert.equal(recoveries,1);
 t.mock.timers.tick(500);context.reconnect();assert.equal(recoveries,2);hidden=true;t.mock.timers.tick(1000);context.reconnect();assert.equal(recoveries,2);hidden=false;context.reconnect();assert.equal(recoveries,3);
});

test('sticker success releases its lock before history and the next identical sticker gets a new token',async t=>{
 const h=sender(),tokens=new Map(),posts=[];Object.assign(h.context,{stickerTokens:{current:tokens},crypto,stickerBody:id=>'sticker:'+id});
 const code=source.slice(source.indexOf('  async function sendSticker('),source.indexOf('  function afterDirectSend('));vm.runInContext(code,h.context);
 t.mock.method(globalThis,'fetch',async(_path,options)=>{posts.push(JSON.parse(options.body));return Response.json({seq:posts.length});});
 await h.context.sendSticker({id:'fixture'});assert.equal(h.lock.current,false);assert.equal(h.state.saving,false);assert.equal(tokens.size,0);
 await h.context.sendSticker({id:'fixture'});assert.equal(posts.length,2);assert.notEqual(posts[0].token,posts[1].token);assert.equal(readDraft(h.key).text,'Первый черновик');
});
test('sticker retry preserves its token and reports unknown sticker delivery without a draft claim',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:0});const h=sender(),tokens=new Map(),posts=[];Object.assign(h.context,{stickerTokens:{current:tokens},crypto,stickerBody:id=>'sticker:'+id});
 vm.runInContext(source.slice(source.indexOf('  async function sendSticker('),source.indexOf('  function afterDirectSend(')),h.context);
 t.mock.method(globalThis,'fetch',(_path,options)=>{posts.push(JSON.parse(options.body));return new Promise(()=>{});});
 const pending=h.context.sendSticker({id:'fixture'});await flush();t.mock.timers.tick(chatTextTimeout);await pending;
 assert.equal(h.lock.current,false);assert.equal(h.state.saving,false);assert.match(h.state.error,/доставку стикера/);assert.doesNotMatch(h.state.error,/Черновик/);assert.equal(tokens.size,1);
 t.mock.method(globalThis,'fetch',async(_path,options)=>{posts.push(JSON.parse(options.body));return Response.json({seq:1});});await h.context.sendSticker({id:'fixture'});
 assert.equal(posts[1].token,posts[0].token);assert.equal(tokens.size,0);
});
test('thread unmount cancels local preparation before it can continue a POST',async t=>{
 const h=sender(),local=deferred(),file=new File(['fixture'],'fixture.pdf');editDraft(h.key,{file});Object.assign(h.context,{personal:true,chatMediaType:()=>false,saveLocalFile:()=>local.promise});
 let posts=0;t.mock.method(globalThis,'fetch',async()=>{posts++;return Response.json({seq:1});});
 const pending=h.send();await flush();h.context.alive.current=false;h.sendRequest.current.abort();local.resolve();await pending;await flush();assert.equal(posts,0);assert.equal(readDraft(h.key).file,file);
});
test('all thread/history paths use bounded reads, and cleanup aborts reads and writes',()=>{
 assert.doesNotMatch(source,/await api\('thread\?/);assert.doesNotMatch(source,/await api\('read\?/);
 const archive=source.slice(source.indexOf('function RegionalArchive('),source.indexOf('function Thread('));
 assert.match(archive,/readChatPage\('thread\?'\+query,null,controller.signal\)/);assert.match(archive,/generation.current\+\+;request.current\?\.abort\(\)/);
 assert.match(source,/alive.current=false;accessVersion.current\+\+;reads.invalidate\(\);abortReads\(\);sendRequest.current\?\.abort\(\)/);
});


function threadReader(){
 const state={messages:[{seq:1,body:'Сохранённая история'}],ranges:[],fault:'',older:false,moderation:{can_manage:true}};
 const readRequests={current:new Set()},accessVersion={current:0},latestPage={current:null};
 const context=vm.createContext({useCallback:fn=>fn,AbortController,readRequests,accessVersion,latestPage,historyRequest:{current:null},moreAfter:{current:false},opened:{current:false},latest:{current:null},consume:{current:null},pendingBoundary:{current:0},pinRequest:{current:0},alive:{current:true},
  topic:{id:'fixture'},personal:false,data:{region:'kmv',viewer:{id:'reader'}},anchor:0,refresh:async()=>{},refreshActivity:()=>{},reads:refreshRequests(),
  readChatPage,shareSnapshot,mergeMessages,mergeThreadRanges,threadPageBounds,focused:{current:false},sticking:{current:true},lastVisibleSeq:{current:1},
  feed:{current:null},read:{current:0},acknowledged:{current:false},checkVisible:{current:null},
  abortReads:()=>{for(const controller of readRequests.current)controller.abort();readRequests.current.clear();}});
 for(const field of ['Messages','Ranges','Fault','HistoryFault','Older','Moderation','Pinned','PeerReadThrough','ActionMessage','Forwarding','Editing','Deleting','ParticipantCount','ManageMutes','Loaded','HistoryPlace','Archive','PersonalMark','Divider','Away']){
  const key=field[0].toLowerCase()+field.slice(1);context['set'+field]=value=>{state[key]=typeof value==='function'?value(state[key]):value;};
 }
 const start=source.indexOf('  const fetchPage=useCallback('),end=source.indexOf('  useEffect(()=>{alive.current=true;',start);
 vm.runInContext(source.slice(start,end)+'\nglobalThis.fetchPage=fetchPage;globalThis.loadEarlier=loadEarlier;',context);
 return {state,context,readRequests,latestPage};
}
test('real pagination releases its busy flag on deadline and recovers without discarding existing history early',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:0});const h=threadReader();
 t.mock.method(globalThis,'fetch',()=>new Promise(()=>{}));const pending=h.context.loadEarlier(99);await flush();assert.equal(h.state.older,true);
 t.mock.timers.tick(chatReadTimeout);await pending;assert.equal(h.state.older,false);assert.equal(h.state.messages[0].seq,1);assert.match(h.state.historyFault.message,/долго отвечает/);assert.equal(h.state.historyFault.before,99);assert.equal(h.readRequests.current.size,0);
 let url;
 t.mock.method(globalThis,'fetch',async path=>{url=path;return Response.json({messages:[{seq:2}],more:false});});
 await h.context.fetchPage(0,()=>true);
 assert.equal(h.state.historyFault.before,99);
 await h.context.loadEarlier(h.state.historyFault.before);
 assert.match(url,/before=99/);assert.equal(h.state.historyFault,null);
 assert.equal(h.state.fault,'');assert.equal(h.state.messages[0].seq,2);assert.equal(h.state.older,false);
});
for(const status of [401,403,404])test(`real thread HTTP ${status} clears private history and ignores a late earlier page`,async t=>{
 const h=threadReader(),old=deferred();let count=0;
 t.mock.method(globalThis,'fetch',()=>++count===1?old.promise:Promise.resolve(Response.json({error:'Недоступно'},{status})));
 const earlier=h.context.fetchPage(99,()=>true);await flush();await h.context.fetchPage(0,()=>true);await earlier;
 assert.equal(h.state.messages.length,0);assert.equal(h.state.moderation,null);assert.equal(h.latestPage.current,null);assert.equal(h.readRequests.current.size,0);
 old.resolve(Response.json({messages:[{seq:90,body:'Старое'}],more:false}));await flush();assert.equal(h.state.messages.length,0);
});

for(const sticker of [false,true])test(`network failure preserves the original cause and the manual ${sticker?'sticker':'message'} delivery hint`,async t=>{
 let posts=0;t.mock.method(globalThis,'fetch',async()=>{posts++;throw TypeError('synthetic disconnected transport');});
 await assert.rejects(writeChatMessage('message',{body:'fixture'},{sticker}),error=>{
  assert.equal(error.reason,'network');assert.equal(error.deliveryUnknown,true);assert.match(error.message,/^Нет связи с Okta-Desk/);
  assert.match(error.message,/Проверьте чат и при необходимости повторите отправку/);
  assert.doesNotMatch(error.message,/Сервер долго отвечает|Сервис временно недоступен/);
  if(sticker){assert.match(error.message,/доставку стикера/);assert.doesNotMatch(error.message,/Черновик/);}else assert.match(error.message,/Черновик сохранён/);
  return true;
 });assert.equal(posts,1);
});
for(const sticker of [false,true])test(`deadline is distinct from a disconnected ${sticker?'sticker':'message'} request`,async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:0});t.mock.method(globalThis,'fetch',()=>new Promise(()=>{}));
 const pending=writeChatMessage('message',{body:'fixture'},{sticker});
 const failed=assert.rejects(pending,error=>{
  assert.equal(error.reason,'timeout');assert.equal(error.code,'chat_timeout');assert.match(error.message,/^Сервер долго отвечает/);assert.doesNotMatch(error.message,/Нет связи с Okta-Desk/);
  assert.match(error.message,/Проверьте чат и при необходимости повторите отправку/);if(sticker)assert.doesNotMatch(error.message,/Черновик/);return true;
 });await flush();t.mock.timers.tick(chatTextTimeout);await failed;
});
for(const sticker of [false,true])test(`HTTP 503 keeps its server reason and adds the ${sticker?'sticker':'message'} delivery hint`,async t=>{
 t.mock.method(globalThis,'fetch',async()=>new Response('Unavailable',{status:503}));
 await assert.rejects(writeChatMessage('message',{body:'fixture'},{sticker}),error=>{
  assert.equal(error.reason,'server');assert.equal(error.status,503);assert.match(error.message,/^Сервис временно недоступен\. Попробуйте ещё раз\./);
  assert.match(error.message,/Проверьте чат и при необходимости повторите отправку/);assert.doesNotMatch(error.message,/Нет связи с Okta-Desk|Сервер долго отвечает/);if(sticker)assert.doesNotMatch(error.message,/Черновик/);return true;
 });
});
for(const status of [401,403,404])test(`known HTTP ${status} write failures keep their original message and status`,async t=>{
 t.mock.method(globalThis,'fetch',async()=>Response.json({error:'Известный отказ'},{status}));
 await assert.rejects(writeChatMessage('message',{body:'fixture'}),error=>error.status===status&&error.message==='Известный отказ'&&!error.deliveryUnknown);
});

test('initial unread window is requested once and its visible position survives the next adjacent page', async t=>{
 const h=threadReader(),requests=[];
 t.mock.method(globalThis,'fetch',async path=>{
   requests.push(String(path));
   return Response.json(requests.length===1?{messages:[{seq:20},{seq:21}],more:true,first_unread:20,more_after:true}:{messages:[{seq:21},{seq:22}],more:true,more_after:true});
 });
 await h.context.fetchPage(0,()=>true);assert.equal(h.state.divider,20);
 assert.equal(h.context.sticking.current,false);assert.equal(h.context.pendingBoundary.current,20);
 await h.context.fetchPage(0,()=>true);
 assert.match(requests[0],/open=unread/);assert.doesNotMatch(requests[1],/open=unread/);
 assert.match(requests[1],/after=21/);assert.equal(h.state.messages.at(-1).seq,22);assert(h.state.messages.some(m=>m.seq===20));assert.equal(h.state.divider,20);
});

test('a pending or unavailable quote cannot send an unbound reply or erase input, even by submit shortcut',async t=>{
 const h=sender(),ref={topic:'fixture',seq:7,part:1},posts=[];
 editDraft(h.key,{replyRef:ref});
 t.mock.method(globalThis,'fetch',async(_path,options)=>{posts.push(JSON.parse(options.body));return Response.json({seq:2});});
 h.context.reply={blocked:true};
 await h.send();
 assert.equal(posts.length,0);assert.equal(readDraft(h.key).token,'');
 h.context.reply=null;
 await h.send();assert.equal(posts.length,0);
 h.context.reply={seq:7,part:1,ref,verify:async()=>false};
 await h.send();assert.equal(posts.length,0);assert.equal(readDraft(h.key).text,'Первый черновик');
 const token=readDraft(h.key).token;
 h.context.reply.verify=async()=>true;
 await h.send();assert.equal(posts.length,1);
 assert.equal(posts[0].token,token);assert.equal(posts[0].reply_to,7);assert.equal(posts[0].reply_part,1);
 assert.equal(readDraft(h.key).text,'');
});

function liveThread(){
 const h=threadReader(),doc=new EventTarget(),win=new EventTarget(),connection=new EventTarget();
 connection.effectiveType='3g';doc.hidden=false;
 Object.assign(h.context,{document:doc,window:win,navigator:{connection},watchNetworkChange,publishing:false,
   pollWhileVisible:(every,wake,hide)=>pollWhileVisible(every,wake,hide,doc),useEffect:fn=>{h.stop=fn();}});
 vm.runInContext(source.slice(source.indexOf('  useEffect(()=>{alive.current=true;'),source.indexOf('  useEffect(()=>{\n    const root=feed.current;')),h.context);
 return {...h,doc,win,change(){
   connection.effectiveType=connection.effectiveType==='3g'?'4g':'3g';connection.dispatchEvent(new Event('change'));
 }};
}
for(const format of ['brew','fest'])test(format+' thread receives messages during repeated changes in network speed',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:0});
 setClientWorkspace(format,'reader');
 const calls=[];
 t.mock.method(globalThis,'fetch',async(_path,options)=>{
   calls.push(options);const seq=calls.length;
   return {ok:true,status:200,json:()=>new Promise(resolve=>setTimeout(()=>resolve({messages:[{seq}]}),1350))};
 });
 const h=liveThread();await flush();
 for(let i=0;i<5;i++){
   t.mock.timers.tick(1100);await flush();await flush();h.change();await flush();
   if(i===2)assert.equal(h.state.messages.at(-1).seq,2);
 }
 assert.equal(calls[0].signal.aborted,true);assert.equal(calls[1].signal.aborted,false);
 assert.equal(calls.length,4);h.stop();assert(calls.at(-1).signal.aborted);
});
test('online after a failed handoff retries the thread before the first poll',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:0});let calls=0;
 t.mock.method(globalThis,'fetch',async()=>{if(++calls<3)throw Error('offline');return Response.json({messages:[{seq:9}]});});
 const h=liveThread();await flush();await flush();
 t.mock.timers.tick(100);h.change();await flush();await flush();
 t.mock.timers.tick(850);h.win.dispatchEvent(new Event('online'));await flush();await flush();
 assert.equal(calls,3);assert.equal(h.state.messages.at(-1).seq,9);h.stop();
});
for(const status of [401,403,429])test('thread HTTP '+status+' headers prevent reconnect even with an unreadable body',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:0});let calls=0;
 t.mock.method(globalThis,'fetch',async()=>{calls++;return {status,ok:false,json:()=>new Promise(()=>{})};});
 const h=liveThread();await flush();h.change();await flush();
 t.mock.timers.tick(12000);await flush();await flush();h.win.dispatchEvent(new Event('online'));await flush();
 assert.equal(calls,1);if(status!==429)assert.equal(h.state.messages.length,0);h.stop();
});
