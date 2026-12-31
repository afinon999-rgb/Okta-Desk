import {boundPreviewDevice,validPreviewBinding} from '../src/server/push-preview-binding.js';
import {sha256} from '../src/server/common.js';
import {renderAndroidNotice} from '../src/server/android-push.js';
import {dispatchNoteReminders} from '../src/server/personal-notes.js';
import {approveFixture,registrationDetails} from './registration-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createECDH,randomBytes,hkdfSync,createDecipheriv,createPublicKey,verify} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {database} from '../scripts/local-db.mjs';
import {handleApi} from '../src/server/api.js';
import {commonChatId} from '../src/topics.js';
import {seed} from '../src/server/seed.js';
import {pushDevice,deliverMentions,deliverApplicationNotice,deliverPokerInvite,dispatchTaskAssignments,retryChatPush} from '../src/server/push.js';

function signingKeys(){
  const curve=createECDH('prime256v1');curve.generateKeys();
  // Node may omit a leading zero from its scalar; ES256 JWK uses 32 octets.
  const scalar=Buffer.from(curve.getPrivateKey().toString('hex').padStart(64,'0'),'hex');
  return {OKTA_PUSH_PUBLIC_KEY:curve.getPublicKey().toString('base64url'),OKTA_PUSH_PRIVATE_KEY:scalar.toString('base64url')};
}

function decodedNotice(client,auth,p256dh,options){
  const record=Buffer.from(options.body),salt=record.subarray(0,16),sender=record.subarray(21,21+record[20]),cipher=record.subarray(21+record[20]);
  const info=Buffer.concat([Buffer.from('WebPush: info\0'),p256dh,sender]);
  const ikm=hkdfSync('sha256',client.computeSecret(sender),auth,info,32);
  const key=hkdfSync('sha256',ikm,salt,'Content-Encoding: aes128gcm\0',16),nonce=hkdfSync('sha256',ikm,salt,'Content-Encoding: nonce\0',12);
  const aes=createDecipheriv('aes-128-gcm',Buffer.from(key),Buffer.from(nonce));aes.setAuthTag(cipher.subarray(-16));
  const bytes=Buffer.concat([aes.update(cipher.subarray(0,-16)),aes.final()]);let end=bytes.length-1;while(bytes[end]===0)end--;assert.equal(bytes[end],2);
  return JSON.parse(bytes.subarray(0,end));
}

function pushFixture(t){
  const DB=database();t.after(()=>DB.close());
  const env={DB,TEAM_OWNER_EMAIL:'chief@test.cafe',...signingKeys()};
  const key=Buffer.from(env.OKTA_PUSH_PUBLIC_KEY,'base64url'),origin='https://desk.test';
  const verifier=createPublicKey({key:{kty:'EC',crv:'P-256',x:key.subarray(1,33).toString('base64url'),y:key.subarray(33).toString('base64url')},format:'jwk'});
  const devices=new Map(),deliveries=[],received=[];
  let status=201;
  const transport=t.mock.method(globalThis,'fetch',async(endpoint,options)=>{
    const {id,client,auth}=devices.get(endpoint);
    const {headers}=options;
    assert.equal(options.method.toLowerCase(),'post');assert.equal(options.redirect,'manual');assert.equal(headers.urgency,'high');
    assert.match(headers.topic,/^[A-Za-z0-9_-]{1,32}$/);assert.equal(headers['content-encoding'],'aes128gcm');assert.equal(options.body.byteLength,4096);
    const parts=/^vapid t=([^ ,]+), k=(\S+)$/.exec(headers.authorization);assert.equal(parts[2],env.OKTA_PUSH_PUBLIC_KEY);
    const [header,body,sig]=parts[1].split('.');
    assert(verify('sha256',Buffer.from(header+'.'+body),{key:verifier,dsaEncoding:'ieee-p1363'},Buffer.from(sig,'base64url')));
    assert.equal(JSON.parse(Buffer.from(header,'base64url')).alg,'ES256');
    const claims=JSON.parse(Buffer.from(body,'base64url'));assert.equal(claims.aud,new URL(endpoint).origin);assert.equal(claims.sub,origin+'/');assert(claims.exp>Date.now()/1000&&claims.exp<=Date.now()/1000+86400);
    const notice=decodedNotice(client,auth,client.getPublicKey(),options);assert.equal(headers.ttl,['test','poker-invite'].includes(notice.kind)?'60':'86400');
    received.push({id,...notice});return new Response(null,{status});
  });
  async function staff(id,scope='mentions',host='web.push.apple.com'){
    await DB.prepare("INSERT INTO members(id,name,role,role_confirmed,home_format,active_format,joined_at) VALUES(?,?,'barista',1,'brew','brew',1)").bind(id,id).run();
    await approveFixture(DB,id);
    const client=createECDH('prime256v1');client.generateKeys();const auth=randomBytes(16);
    const subscription={endpoint:'https://'+host+'/subscription-'+id,keys:{p256dh:client.getPublicKey().toString('base64url'),auth:auth.toString('base64url')}};
    devices.set(subscription.endpoint,{id,client,auth});
    await pushDevice(DB,{id,active_format:'brew'},{mode:'enable',scope,subscription},env);
    return subscription;
  }
  function post(id,action,b){
    const headers={'Content-Type':'application/json',Origin:origin};
    if(id){headers['oai-authenticated-user-id']=id;headers['oai-authenticated-user-email']=id+'@test.cafe';}
    return handleApi(new Request(origin+'/api/'+action,{method:'POST',headers,body:JSON.stringify(b)}),env,{waitUntil:p=>deliveries.push(p)});
  }
  return {DB,env,origin,received,deliveries,staff,post,transport,setStatus:value=>{status=value;}};
}

test('a personal assignment notifies the current assignee once and keeps details off the lock screen',async t=>{
  const {DB,env,origin,received,staff,post}=pushFixture(t);
  for(const id of ['chief','employee','colleague'])await staff(id);
  const id=crypto.randomUUID(),branch='internal:prep-kitchen',date='2031-02-20';
  const task={id,branch,area:'bar',title:'Тестовая задача',person_id:'employee',repeat_mode:'once',start_date:date,time:'09:00'};
  const save=async input=>{const r=await post('chief','task',input);assert.equal(r.status,200,await r.text());};
  await save(task);await save(task);
  await Promise.all([dispatchTaskAssignments(env,origin),dispatchTaskAssignments(env,origin)]);
  assert.deepEqual(received,[{id:'employee',kind:'task-assigned',path:'/#tasks/'+id+'?day='+date+'&branch=internal%3Aprep-kitchen'}]);
  await save({...task,edit:true,version:1,title:'Проверка правки'});await dispatchTaskAssignments(env,origin);
  assert.equal(received.length,1);
  await save({...task,edit:true,version:2,person_id:'colleague'});await dispatchTaskAssignments(env,origin);
  assert.deepEqual(received.map(d=>d.id),['employee','colleague']);
  await save({...task,edit:true,version:3});
  await DB.prepare("UPDATE staff_registration SET approval_status='pending' WHERE member_id='employee'").run();
  await dispatchTaskAssignments(env,origin);
  assert.equal(received.length,2);
});

test('a task comment reaches the assignee and active discussion participants without exposing the text',async t=>{
  const {DB,received,deliveries,staff,post}=pushFixture(t);
  for(const id of ['chief','employee','former','unrelated'])await staff(id);
  assert.equal((await post('chief','role',{id:'former',role:'manager'})).status,200);
  const id=crypto.randomUUID(),date='2031-02-20';
  const task={id,branch:'kirova',area:'bar',title:'Закрытая синтетическая задача',person_id:'employee',repeat_mode:'once',start_date:date,time:'09:00'};
  assert.equal((await post('chief','task',task)).status,200);
  const comment=()=>({id,token:crypto.randomUUID(),body:'Синтетический закрытый текст'});
  const fromChief=comment();
  const [first,retry]=await Promise.all(['chief','chief'].map(user=>post(user,'task/comments',fromChief)));
  assert.equal(first.status,200);assert.equal(retry.status,200);
  assert.deepEqual(await first.json(),await retry.json());
  await Promise.all(deliveries);
  const notice=(id,seq=1)=>({id,kind:'task-comment',seq,path:'/#tasks/'+task.id+'?day='+date+'&branch=kirova'});
  assert.deepEqual(received,[notice('employee')]);
  assert.equal((await post('unrelated','task/comments',comment())).status,404);
  assert.equal((await post('former','task/comments',comment())).status,200);
  await Promise.all(deliveries);
  assert.deepEqual(received.slice(1).sort((a,b)=>a.id.localeCompare(b.id)),[notice('chief',3),notice('employee',3)]);
  await DB.prepare("UPDATE members SET role='barista' WHERE id='former'").run();
  assert.equal((await post('employee','task/comments',comment())).status,200);
  await Promise.all(deliveries);
  assert.deepEqual(received.slice(3),[notice('chief',4)]);
});

test('a shared room sends one push across formats and honours reads, approval and room boundaries',async t=>{
  const {DB,deliveries,received,staff,post}=pushFixture(t);
  for(const person of ['chief','festival','pending'])await staff(person);
  await DB.prepare("UPDATE members SET home_format='fest',active_format='fest' WHERE id IN ('festival','pending')").run();
  await DB.prepare("UPDATE staff_registration SET approval_status='pending' WHERE member_id='pending'").run();
  const send=async(topic_id)=>{
    const response=await post('chief','message?region=kmv',{topic_id,token:crypto.randomUUID(),body:'Синтетическое уведомление'});
    assert.equal(response.status,200,await response.clone().text());
    return (await response.json()).seq;
  };
  await seed(DB);
  await DB.prepare("UPDATE topics SET kind='topic',title='Общий чат двух форматов',emoji='💬' WHERE id='formats-common'").run();
  assert.equal((await post('chief','message?region=kmv',{topic_id:commonChatId,token:crypto.randomUUID(),body:'Архив'})).status,403);
  await Promise.all(deliveries);
  assert.deepEqual(received,[]);
  const seq=await send('handover');await Promise.all(deliveries);
  assert.deepEqual(received,[{id:'festival',kind:'message',seq,path:'/#topics/'+'handover'+'?region=kmv&message='+seq}]);
  const entries={notifications:[{seq,room:'handover'}]};
  assert.deepEqual(await (await post('festival','activity/notifications',entries)).json(),{keep:[0]});
  assert.equal((await post('festival','read?region=kmv',{topic_id:'handover',seq})).status,200);
  assert.deepEqual(await (await post('festival','activity/notifications',entries)).json(),{keep:[]});
});

test('committed direct messages and mirrored leadership news reach subscribed peers and staff offline once per new message',async t=>{
  const {DB,env,origin,received,deliveries,staff,post}=pushFixture(t);
  for(const id of ['chief','peer','colleague','pending','fest'])await staff(id,id==='chief'?'all':'mentions');
  await DB.prepare("UPDATE staff_registration SET approval_status='pending' WHERE member_id='pending'").run();
  await DB.prepare("UPDATE members SET home_format='fest',active_format='fest' WHERE id='fest'").run();

  const room=await post('chief','direct',{person_id:'peer'});assert.equal(room.status,200);const {id}=await room.json();
  const dm={topic_id:id,body:'Личная информация',token:crypto.randomUUID()};
  const sent=await post('chief','message',dm);assert.equal(sent.status,200);const {seq}=await sent.json();
  assert.equal((await post('chief','message',dm)).status,200);assert.equal(deliveries.length,1);
  await Promise.all(deliveries);
  assert.deepEqual(received,[{id:'peer',kind:'message',category:'direct',seq,path:'/#topics/'+encodeURIComponent(id)+'?view=direct&message='+seq}]);

  // Even a stale recipient row must never expose a direct thread to another employee.
  await DB.prepare("INSERT INTO message_mentions(message_seq,member_id,kind) VALUES(?,'colleague','mention')").bind(seq).run();
  await DB.prepare("UPDATE message_mentions SET read_at=2 WHERE member_id='peer' AND message_seq=?").bind(seq).run();
  await deliverMentions(env,origin,seq);assert.equal(received.length,1);

  const body='Закрытый текст от @peer';
  const news={topic_id:'lead:brew:news',body,mentions:[{id:'peer',label:'peer',start:body.indexOf('@')}],token:crypto.randomUUID()};
  const publish=await post('chief','message',news);assert.equal(publish.status,200,await publish.clone().text());const {seq:published}=await publish.json();
  assert.equal((await post('chief','message',news)).status,200);
  assert.equal(deliveries.length,2);await Promise.all(deliveries);
  const delivered=received.slice(1).sort((a,b)=>a.id.localeCompare(b.id));
  const bulletin={category:'news',seq:published,path:'/#topics/announcements?region=both&message='+published};
  assert.deepEqual(delivered,[{id:'colleague',kind:'message',...bulletin},{id:'fest',kind:'message',...bulletin},{id:'peer',kind:'mention',...bulletin}]);

  // Changing access after insertion invalidates the old recipient list.
  await DB.prepare("UPDATE members SET home_format='fest',dual_access=0 WHERE id='colleague'").run();
  await DB.prepare("UPDATE staff_registration SET approval_status='declined' WHERE member_id='peer'").run();
  await DB.prepare("UPDATE staff_registration SET approval_status='declined' WHERE member_id='fest'").run();
  await deliverMentions(env,origin,published);assert.equal(received.length,4);
});

test('ordinary leadership messages notify subscribed staff; indefinite mute silences them but preserves a named mention',async t=>{
  const {DB,env,origin,received,deliveries,staff,post}=pushFixture(t);
  for(const id of ['chief','manager','employee'])await staff(id,'all');
  assert.equal((await post('chief','role',{id:'manager',role:'manager'})).status,200);
  const room=await post('manager','topic',{id:crypto.randomUUID(),kind:'lead',area:'all',title:'Внутренние вопросы'});
  assert.equal(room.status,200);const {id}=await room.json();
  const ordinary=await post('chief','message',{topic_id:id,body:'Работа смен',token:crypto.randomUUID()});
  assert.equal(ordinary.status,200);const {seq:ordinarySeq}=await ordinary.json();
  await Promise.all(deliveries);
  assert.deepEqual(received,[{id:'manager',kind:'message',seq:ordinarySeq,path:'/#topics/'+encodeURIComponent(id)+'?view=lead&message='+ordinarySeq}]);
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM message_mentions WHERE message_seq=? AND member_id='manager' AND kind='message' AND read_at IS NULL").bind(ordinarySeq).first('n'),1);

  assert.equal((await post('manager','topic/preference',{topic:id,flag:'muted',enabled:true})).status,200);
  const quiet=await post('chief','message',{topic_id:id,body:'Обычное сообщение без звука',token:crypto.randomUUID()});
  assert.equal(quiet.status,200);const {seq:quietSeq}=await quiet.json();
  await Promise.all(deliveries);assert.equal(received.length,1);
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM message_mentions WHERE message_seq=? AND member_id='manager'").bind(quietSeq).first('n'),0);

  const body='Работа смен для @manager';
  const message=await post('chief','message',{topic_id:id,body,mentions:[{id:'manager',label:'manager',start:body.indexOf('@')}],token:crypto.randomUUID()});
  assert.equal(message.status,200);const {seq}=await message.json();
  await Promise.all(deliveries);
  assert.deepEqual(received.slice(1),[{id:'manager',kind:'mention',seq,path:'/#topics/'+encodeURIComponent(id)+'?view=lead&message='+seq}]);
  assert.equal((await post('chief','role',{id:'manager',role:'barista'})).status,200);
  await deliverMentions(env,origin,seq);
  assert.equal(received.length,2);
});

test('private groups, nested topics and direct chats keep ordinary mute and named-mention override independent',async t=>{
  const {DB,received,deliveries,staff,post}=pushFixture(t);
  for(const id of ['chief','peer','colleague','outsider'])await staff(id,'mentions');
  async function send(topic_id,body,mentions){
    const response=await post('chief','message',{topic_id,body,mentions,token:crypto.randomUUID()});
    assert.equal(response.status,200,await response.clone().text());const {seq}=await response.json();
    await Promise.all(deliveries);return seq;
  }
  const groupResponse=await post('chief','direct/group',{id:crypto.randomUUID(),title:'Смена',members:['peer','colleague']});
  assert.equal(groupResponse.status,200);const group=await groupResponse.json();
  const ordinary=await send(group.id,'Обычное сообщение группы');
  assert.deepEqual(received.map(item=>item.id).sort(),['colleague','peer']);
  assert(received.every(item=>item.kind==='message'&&item.seq===ordinary));received.length=0;

  assert.equal((await post('peer','topic/preference',{topic:group.id,flag:'muted',enabled:true})).status,200);
  const quiet=await send(group.id,'Без обычного уведомления');
  assert.deepEqual(received.map(item=>item.id),['colleague']);
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM message_mentions WHERE message_seq=? AND member_id='peer'").bind(quiet).first('n'),0);received.length=0;
  const groupMention=await send(group.id,'Для @peer',[{id:'peer',label:'peer',start:4}]);
  assert.deepEqual(received.map(item=>[item.id,item.kind]).sort(),[['colleague','message'],['peer','mention']]);
  assert(received.every(item=>item.seq===groupMention));received.length=0;

  const nestedResponse=await post('chief','group-topic',{id:crypto.randomUUID(),parent_id:group.id,title:'Вложенная тема',emoji:'📋'});
  assert.equal(nestedResponse.status,200);const nested=await nestedResponse.json();
  assert.equal((await post('peer','topic/preference',{topic:nested.id,flag:'muted',enabled:true})).status,200);
  await send(nested.id,'Обычное сообщение вложенной темы');
  assert.deepEqual(received.map(item=>item.id),['colleague']);received.length=0;
  await send(nested.id,'@peer во вложенной теме',[{id:'peer',label:'peer',start:0}]);
  assert.deepEqual(received.map(item=>[item.id,item.kind]).sort(),[['colleague','message'],['peer','mention']]);received.length=0;

  const directResponse=await post('chief','direct',{person_id:'peer'});assert.equal(directResponse.status,200);
  const direct=await directResponse.json();
  assert.equal((await post('peer','topic/preference',{topic:direct.id,flag:'muted',enabled:true})).status,200);
  const silentDirect=await send(direct.id,'Личное сообщение без звука');
  assert.equal(received.length,0);
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM message_mentions WHERE message_seq=? AND member_id='peer'").bind(silentDirect).first('n'),0);
  const mentionedDirect=await send(direct.id,'Лично для @peer',[{id:'peer',label:'peer',start:10}]);
  assert.deepEqual(received,[{id:'peer',kind:'mention',category:'direct',seq:mentionedDirect,path:'/#topics/'+encodeURIComponent(direct.id)+'?view=direct&message='+mentionedDirect}]);
});

test('delivery check accepts only the authenticated bound device and reports accepted, expired and unavailable outcomes',async t=>{
  const {DB,received,transport,staff,post,setStatus}=pushFixture(t);
  const mine=await staff('employee','mentions','fcm.googleapis.com'),other=await staff('colleague');
  const check=(id,subscription)=>post(id,'push/test',{subscription});
  assert.equal((await check(null,mine)).status,401);
  assert.equal((await check('employee',other)).status,409);
  assert.equal((await check('employee',{...mine,keys:{...mine.keys,auth:other.keys.auth}})).status,409);
  assert.equal(transport.mock.callCount(),0);
  const results=await Promise.all([check('employee',mine),check('employee',mine)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,429]);assert.deepEqual(await results.find(r=>r.status===200).json(),{accepted:true});
  assert.deepEqual(received,[{id:'employee',kind:'test',path:'/#topics'}]);
  setStatus(410);assert.equal((await check('colleague',other)).status,410);
  assert.equal((await check('colleague',other)).status,409);assert.equal(transport.mock.callCount(),2);
  const fresh=await staff('second','all','updates.push.services.mozilla.com');setStatus(403);
  assert.equal((await check('second',fresh)).status,503);
  await DB.prepare("UPDATE staff_registration SET approval_status='declined' WHERE member_id='employee'").run();
  assert.equal((await check('employee',mine)).status,403);assert.equal(transport.mock.callCount(),3);
});

test('an opted-in device receives an encrypted deep link. Account binding, inactive formats and expired subscriptions are respected',async t=>{
  const DB=database();t.after(()=>DB.close());
  const client=createECDH('prime256v1');client.generateKeys();
  const auth=randomBytes(16),p256dh=client.getPublicKey();
  const env={DB,...signingKeys()};
  const a={id:'a',active_format:'brew'},b={id:'b',active_format:'brew'};
  for(const p of [a,b])await DB.prepare("INSERT INTO members(id,name,role,role_confirmed,joined_at,home_format,active_format) VALUES(?,?,'member',1,1,'brew','brew')").bind(p.id,p.id).run();
  for(const p of [a,b])await approveFixture(DB,p.id);
  const sub={endpoint:'https://web.push.apple.com/test-device',keys:{p256dh:p256dh.toString('base64url'),auth:auth.toString('base64url')}};
  const act=(v,mode,subscription=sub)=>pushDevice(DB,v,{mode,subscription},env);
  assert.deepEqual(await act(a,'enable'),{enabled:true});
  await assert.rejects(act(b,'enable',{...sub,keys:{...sub.keys,auth:randomBytes(16).toString('base64url')}}));
  assert.deepEqual(await act(b,'status'),{enabled:false});assert.deepEqual(await act(a,'status'),{enabled:false});
  await act(a,'enable');assert.deepEqual(await act(b,'remove'),{enabled:false});
  await DB.prepare("INSERT INTO topics(id,title,description,area,created_at) VALUES('bar','Бар','','bar',1)").run();
  await DB.prepare("INSERT INTO messages(seq,token,topic_id,author,body,region,created_at) VALUES(1,'m','bar','b','@a','domodedovo',1)").run();
  await DB.prepare("INSERT INTO message_mentions(message_seq,member_id) VALUES(1,'a')").run();
  let received=0,notice;
  const send=async(url,options)=>{
    received++;assert.equal(url,sub.endpoint);assert.equal(options.redirect,'manual');assert.match(options.headers.authorization,/^vapid t=/);
    notice=decodedNotice(client,auth,p256dh,options);return new Response('',{status:201});
  };
  await deliverMentions(env,'https://board.test',1,send);
  assert.equal(received,1);assert.deepEqual(notice,{kind:'mention',seq:1,path:'/#topics/bar?region=domodedovo&message=1'});
  let listener,shown;const self={location:{origin:'https://board.test'},addEventListener:(name,fn)=>{if(name==='push')listener=fn;},
    clients:{matchAll:async()=>[]},registration:{pushManager:{getSubscription:async()=>({toJSON:()=>sub})},getNotifications:async()=>[],showNotification:async(title,options)=>{shown={title,...options};}}};
  runInNewContext(readFileSync(new URL('../public/sw.js',import.meta.url),'utf8'),{self,URL,AbortSignal,crypto,TextEncoder,setTimeout,clearTimeout,Notification:{permission:'granted'},fetch:async(url,options)=>{if(url==='/api/activity/notices'){const body=JSON.parse(options.body),event=body.events[0],proof=await boundPreviewDevice(DB,'a',body.subscriptionProof),verified=await validPreviewBinding(env,'a',proof,event),n=await renderAndroidNotice(DB,{member_id:'a',role:'member',active_format:'brew',allowPreview:verified},event,Date.now());return Response.json({keep:n?[0]:[],notices:n?[{index:0,title:n.title,body:n.body,previewVerified:verified}]:[]});}return Response.json({keep:[0]});}});
  let pending;listener({data:{json:()=>notice},waitUntil:p=>pending=p});await pending;
  assert.equal(shown.data.path,notice.path);assert.match(shown.title,/упомянули/);
  await assert.rejects(pushDevice(DB,b,{mode:'preview',enabled:true,detail:true,subscription:sub},env));
  const preview=enabled=>pushDevice(DB,a,{mode:'preview',enabled,detail:true,subscription:sub},env);
  assert.equal((await preview(true)).preview,true);
  await DB.prepare("UPDATE message_mentions SET kind='message' WHERE message_seq=1").run();
  await deliverMentions(env,'https://board.test',1,send);assert.equal(received,2);
  assert.equal(notice.preview,undefined);assert.match(notice.previewBinding,/^[a-f0-9-]{36}\.[a-f0-9]{64}$/);
  listener({data:{json:()=>notice},waitUntil:p=>pending=p});await pending;
  assert.equal(shown.title,'b · Бар');assert.equal(shown.body,'@a');
  await preview(false);
  listener({data:{json:()=>notice},waitUntil:p=>pending=p});await pending;
  assert.notEqual(shown.title,'b · Бар');assert.notEqual(shown.body,'@a');
  assert.deepEqual(await pushDevice(DB,a,{mode:'enable',scope:'all',detail:true,subscription:sub},env),{enabled:true,scope:'all'});
  await deliverMentions(env,'https://board.test',1,send);assert.equal(received,3);
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM message_mentions WHERE message_seq=1 AND member_id='a' AND kind='message' AND read_at IS NULL").first('n'),1);

  // Both legacy subscription scopes receive ordinary and direct messages.
  await DB.prepare("UPDATE topics SET kind='direct',region='global',peer_a='a',peer_b='b' WHERE id='bar'").run();
  await deliverMentions(env,'https://board.test',1,send);assert.equal(received,4);
  assert.equal(notice.kind,'message');assert.equal(notice.category,'direct');listener({data:{json:()=>notice},waitUntil:p=>pending=p});await pending;
  assert.equal(shown.title,'Личное сообщение в Okta-Desk');assert.equal(shown.silent,false);

  // Ordinary leadership messages now create a launcher badge for current leaders.
  await DB.prepare("UPDATE topics SET kind='lead',region='global' WHERE id='bar'").run();
  await deliverMentions(env,'https://board.test',1,send);assert.equal(received,4);
  await DB.prepare("UPDATE members SET role='manager' WHERE id='a'").run();
  await deliverMentions(env,'https://board.test',1,send);assert.equal(received,5);
  await DB.prepare("UPDATE message_mentions SET kind='mention' WHERE message_seq=1 AND member_id='a'").run();
  await deliverMentions(env,'https://board.test',1,send);assert.equal(received,6);
  assert.match(notice.path,/view=lead&message=1/);
  await DB.prepare("UPDATE members SET active_format='fest' WHERE id='a'").run();await deliverMentions(env,'https://board.test',1,send);assert.equal(received,6);
  await DB.prepare("UPDATE members SET active_format='brew' WHERE id='a'").run();
  await deliverMentions(env,'https://board.test',1,async()=>new Response('',{status:410}));
  assert.deepEqual(await act(a,'status'),{enabled:false});
});

test('first registration queues a private notice for opted-in current owner devices once; retries, chat scope, other accounts and expired devices stay isolated',async t=>{
  const DB=database();t.after(()=>DB.close());
  const device=createECDH('prime256v1');device.generateKeys();
  const auth=randomBytes(16),key=device.getPublicKey();
  const env={DB,TEAM_OWNER_EMAIL:' Owner@test.cafe ',...signingKeys()};
  const calls=[],deliveries=[],origin='https://desk.test';
  const ctx={waitUntil:promise=>deliveries.push(promise)};
  const transport=t.mock.method(globalThis,'fetch',async(endpoint,opts)=>{
    calls.push({endpoint,data:decodedNotice(device,auth,key,opts)});
    return new Response('',{status:201});
  });
  async function register(id,format='brew'){
    const email=id+'@test.cafe',b={...registrationDetails(email,format),role:'barista',format};
    const resp=await handleApi(new Request(origin+'/api/format/choose',{method:'POST',headers:{'Content-Type':'application/json',
      'oai-authenticated-user-id':id,'oai-authenticated-user-email':email},body:JSON.stringify(b)}),env,ctx);
    assert.equal(resp.status,200);assert.deepEqual(await resp.json(),{format});
  }
  await register('owner');assert.equal(deliveries.length,0);
  async function enable(id){
    const sub={endpoint:'https://web.push.apple.com/virtual-'+id,keys:{auth:auth.toString('base64url'),p256dh:key.toString('base64url')}};
    await pushDevice(DB,{id,active_format:'brew'},{mode:'enable',scope:'mentions',subscription:sub},env);
    return sub;
  }
  const ownerSub=await enable('owner');
  for(const id of ['staff','oldowner','notowner']){
    await DB.prepare("INSERT INTO members(id,name,role,joined_at,home_format,active_format) VALUES(?,?,'manager',1,'brew','brew')").bind(id,id).run();
    await approveFixture(DB,id);await enable(id);
  }
  await DB.prepare("INSERT INTO settings(id) VALUES('owner/oldowner')").run();
  await DB.prepare("UPDATE staff_registration SET email='owner@test.cafe' WHERE member_id='notowner'").run();
  await DB.prepare("UPDATE members SET active_format='fest' WHERE id='owner'").run();
  await Promise.all([register('new-person','fest'),register('new-person','fest')]);
  assert.equal(deliveries.length,1);await Promise.all(deliveries);
  const expected={kind:'application',path:'/#settings/team/applications'};
  assert.deepEqual(calls,[{endpoint:ownerSub.endpoint,data:expected}]);
  await register('new-person','fest');assert.equal(deliveries.length,1);

  const handlers={};let shown,post,opened;
  const self={location:{origin},addEventListener:(k,fn)=>handlers[k]=fn,
    clients:{matchAll:async()=>[{url:origin,visibilityState:'visible',postMessage:msg=>post=msg.kind,navigate:url=>{opened=url;},focus(){}}]},
    registration:{showNotification:async(title,o)=>shown={title,...o}}};
  runInNewContext(readFileSync(new URL('../public/sw.js',import.meta.url),'utf8'),{self,URL});
  let job;handlers.push({data:{json:()=>expected},waitUntil:p=>job=p});await job;
  assert.equal(post,'okta-application');assert(shown.title.includes('заявка'));assert.equal(shown.silent,false);assert.equal(shown.data.path,expected.path);
  handlers.notificationclick({notification:{data:shown.data,close(){}},waitUntil:p=>job=p});await job;assert.equal(opened,origin+expected.path);
  handlers.push({data:{json:()=>({...expected,path:'/#other'})},waitUntil:()=>assert.fail('Unexpected route accepted')});

  for(const change of [{TEAM_OWNER_EMAIL:'missing@test.cafe'},{OKTA_PUSH_PRIVATE_KEY:''}]){
    await deliverApplicationNotice({...env,...change},origin);assert.equal(calls.length,1);
  }
  await deliverApplicationNotice(env,origin,async()=>new Response(null,{status:410}));
  assert.deepEqual(await pushDevice(DB,{id:'owner'},{mode:'status',subscription:ownerSub},env),{enabled:false});
  await register('another');await Promise.all(deliveries);assert.equal(transport.mock.callCount(),1);
});

test('ordinary messages and named mentions are encrypted for intended, currently authorized recipients in general and leadership rooms',async t=>{
  const {DB,env,origin,received,deliveries,staff,post}=pushFixture(t);
  for(const id of ['chief','manager','peer','observer'])await staff(id,'mentions');
  assert.equal((await post('chief','role',{id:'manager',role:'manager'})).status,200);
  const {id:lead}=await (await post('chief','topic',{id:crypto.randomUUID(),kind:'lead',area:'all',title:'Совещание'})).json();
  const write=(topic,person)=>post('chief','message',{topic_id:topic,body:'Вопрос к @'+person,token:crypto.randomUUID(),
    mentions:[{id:person,label:person,start:'Вопрос к '.length}]});
  const general=await write('bar','peer');assert.equal(general.status,200);const {seq:publicSeq}=await general.json();
  const leadership=await write(lead,'manager');assert.equal(leadership.status,200);const {seq:leadSeq}=await leadership.json();
  const denied=await write(lead,'peer');assert.equal(denied.status,400);
  await Promise.all(deliveries);
  const publicPath='/#topics/bar?region=kmv&message='+publicSeq;
  assert.deepEqual(received.sort((a,b)=>a.seq-b.seq||a.id.localeCompare(b.id)),[
    {id:'manager',kind:'message',seq:publicSeq,path:publicPath},
    {id:'observer',kind:'message',seq:publicSeq,path:publicPath},
    {id:'peer',kind:'mention',seq:publicSeq,path:publicPath},
    {id:'manager',kind:'mention',seq:leadSeq,path:'/#topics/'+encodeURIComponent(lead)+'?view=lead&message='+leadSeq}
  ]);
  await DB.prepare("INSERT INTO message_mentions(message_seq,member_id,kind) VALUES(?,'peer','mention')").bind(leadSeq).run();
  await DB.prepare("UPDATE members SET role='barista' WHERE id='manager'").run();
  await deliverMentions(env,origin,leadSeq);assert.equal(received.length,4);
});

test('browser subscription changes preserve an opt-in and its scope without recreating a removed account or taking another device',async t=>{
  const {DB,staff,post}=pushFixture(t);
  const old=await staff('employee','mentions','fcm.googleapis.com'),other=await staff('colleague','all');
  const pair=createECDH('prime256v1');pair.generateKeys();
  const fresh={endpoint:'https://fcm.googleapis.com/fcm/send/new',keys:{auth:randomBytes(16).toString('base64url'),p256dh:pair.getPublicKey().toString('base64url')}};
  const renew=(id,previous,subscription)=>post(id,'push/device',{mode:'renew',previous,subscription,scope:'all'});
  const stored=endpoint=>DB.prepare('SELECT member_id,p256dh,auth,all_messages FROM mention_push_devices WHERE endpoint=?').bind(endpoint).first();
  const original=await stored(old.endpoint),otherState=await stored(other.endpoint);
  for(const [id,member,endpoint] of [['own','employee',old.endpoint],['browser','employee',other.endpoint],['foreign','colleague',old.endpoint]]){
    await DB.prepare('INSERT OR IGNORE INTO local_accounts(member_id,email,password_hash,version) VALUES(?,?,?,1)').bind(member,member+'@example.test','synthetic').run();
    await DB.prepare('INSERT INTO local_sessions(digest,member_id,version,created_at,expires_at) VALUES(?,?,1,1,?)').bind(id,member,Date.now()+60000).run();
    await DB.prepare('INSERT INTO android_push_devices(id,session_digest,pairing_expires_at,web_endpoint) VALUES(?,?,?,?)').bind(id,id,Date.now()+60000,endpoint).run();
  }
  const bindings=()=>DB.prepare('SELECT id,web_endpoint FROM android_push_devices ORDER BY id').all();
  const beforeBindings=await bindings();
  const existing={...other,endpoint:'https://fcm.googleapis.com/fcm/send/another-browser'};
  await DB.prepare('INSERT INTO mention_push_devices(endpoint,member_id,p256dh,auth) VALUES(?,?,?,?)').bind(existing.endpoint,'employee',existing.keys.p256dh,existing.keys.auth).run();
  assert.equal((await renew('employee',old,existing)).status,200);
  assert.deepEqual(await stored(old.endpoint),original);
  assert.deepEqual(await bindings(),beforeBindings);


  for(const id of [null,'colleague'])assert.equal((await renew(id,old,fresh)).status,id?409:401);
  assert.equal((await renew('employee',{...old,keys:{...old.keys,auth:other.keys.auth}},fresh)).status,409);
  assert.equal((await renew('employee',old,other)).status,409);
  assert.deepEqual(await stored(old.endpoint),original);assert.deepEqual(await stored(other.endpoint),otherState);
  assert.deepEqual(await bindings(),beforeBindings);

  let listener,job,allowed='granted';const calls=[];
  const sub=json=>({toJSON:()=>json});
  const self={registration:{pushManager:{getSubscription:async()=>sub(fresh)}},addEventListener:(name,handler)=>{if(name==='pushsubscriptionchange')listener=handler;}};
  const toServer=async(path,options)=>{
    assert.equal(path,'/api/push/device');assert.equal(options.credentials,'same-origin');assert.equal(options.mode,'same-origin');assert.equal(options.redirect,'error');
    const b=JSON.parse(options.body);calls.push(b.mode);return post('employee','push/device',b);
  };
  runInNewContext(readFileSync(new URL('../public/sw.js',import.meta.url),'utf8'),{self,fetch:toServer,Notification:{get permission(){return allowed;}}});
  const change=(oldSubscription,newSubscription)=>{job=undefined;listener({oldSubscription,newSubscription,waitUntil:p=>{job=p;}});return job;};
  await change(null,sub(fresh));allowed='denied';await change(sub(old),sub(fresh));assert.equal(calls.length,0);
  allowed='granted';await change(sub(old),null);assert.deepEqual(calls,['renew']);
  assert.equal(await stored(old.endpoint),null);const updated=await stored(fresh.endpoint);
  assert.deepEqual((await bindings()).results.map(r=>({...r})),[{id:'browser',web_endpoint:other.endpoint},{id:'foreign',web_endpoint:old.endpoint},{id:'own',web_endpoint:fresh.endpoint}]);
  assert.equal(updated.member_id,'employee');assert.equal(updated.all_messages,0);assert.equal(updated.auth,fresh.keys.auth);
  assert.equal((await renew('employee',old,fresh)).status,200);
  const newAuth={...fresh,keys:{...fresh.keys,auth:randomBytes(16).toString('base64url')}};
  assert.equal((await renew('employee',fresh,newAuth)).status,200);
  assert.equal((await stored(fresh.endpoint)).auth,newAuth.keys.auth);
  await post('employee','push/device',{mode:'remove',subscription:newAuth});
  assert.equal((await renew('employee',old,fresh)).status,409);
  assert.equal(await stored(fresh.endpoint),null);
  assert.deepEqual(await stored(other.endpoint),otherState);
});

test('the Worker sends to a fixed provider endpoint with its supported manual mode and rejects redirects',async t=>{
  const {post,staff,transport}=pushFixture(t);
  const sub=await staff('employee','mentions','fcm.googleapis.com');
  const seen=[];
  transport.mock.mockImplementation(async(url,options)=>{
    // workerd rejects the Fetch standard's "error" redirect mode before any network I/O.
    if(!['manual','follow'].includes(options.redirect))throw TypeError('Unsupported redirect mode');
    assert.equal(options.redirect,'manual');seen.push(url);
    return Response.redirect('https://example.invalid/redirected',307);
  });
  const refused=await post('employee','push/test',{subscription:sub});
  assert.equal(refused.status,503);
  assert.deepEqual(seen,[sub.endpoint]);
});


test('private note deadlines reach only the intended opted-in devices, reports never notify',async t=>{
  const {DB,env,origin,staff,received,deliveries,transport}=pushFixture(t);
  await staff('chief');const festDevice=await staff('shiftlead');await staff('employee');
  await DB.prepare("UPDATE members SET role='utility' WHERE id='employee'").run();
  await DB.prepare("UPDATE staff_registration SET email='chief@test.cafe' WHERE member_id='chief'").run();
  await DB.prepare("INSERT INTO settings(id) VALUES('owner/chief')").run();
  await DB.prepare("UPDATE members SET role='manager',home_format='fest',active_format='fest' WHERE id='shiftlead'").run();
  await pushDevice(DB,{id:'shiftlead',active_format:'fest'},{mode:'enable',scope:'mentions',subscription:festDevice},env);
  const headers={'oai-authenticated-user-id':'employee','oai-authenticated-user-email':'employee@test.cafe',Origin:origin};
  const body=new FormData();body.set('id',crypto.randomUUID());body.set('description','Экран регистрации');
  const report=await handleApi(new Request(origin+'/api/support',{method:'POST',headers,body}),env,{waitUntil:p=>deliveries.push(p)});
  assert.equal(report.status,200);await Promise.all(deliveries);
  assert.deepEqual(received,[]);assert.equal(transport.mock.calls.length,0);
  const id=crypto.randomUUID(),now=Date.now();
  await DB.prepare('INSERT INTO personal_notes(id,author,body,due_at,next_push,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
    .bind(id,'shiftlead','Личная запись',now,now,now,now).run();
  await dispatchNoteReminders(env,origin,now);
  await dispatchNoteReminders(env,origin,now+1000);
  assert.equal(transport.mock.calls.length,1);assert.equal(transport.mock.calls[0].arguments[0],festDevice.endpoint);
  assert.deepEqual(received[0],{id,kind:'personal-note',path:'/#notebook',dueAt:now});
  await DB.prepare("UPDATE personal_notes SET next_push=? WHERE id=?").bind(now,id).run();
  await DB.prepare("UPDATE members SET role='barista' WHERE id='shiftlead'").run();
  await dispatchNoteReminders(env,origin,now+2000);assert.equal(received.length,1);
});


test('poker invitations reach approved Brew and Fest devices, excluding the sender and ineligible staff',async t=>{
  const {DB,env,origin,received,staff}=pushFixture(t);
  for(const id of ['sender','brew','fest','pending','assistant','removed'])await staff(id);
  await DB.prepare("UPDATE members SET home_format='fest',active_format='fest' WHERE id='fest'").run();
  await DB.prepare("UPDATE staff_registration SET approval_status='pending' WHERE member_id='pending'").run();
  await DB.prepare("UPDATE members SET role='assistant' WHERE id='assistant'").run();
  await DB.prepare("UPDATE members SET role='removed' WHERE id='removed'").run();
  await DB.prepare("INSERT INTO members(id,name,role,role_confirmed,home_format,active_format,joined_at) VALUES('offline','offline','barista',1,'brew','brew',1)").run();
  await approveFixture(DB,'offline');

  assert.equal(await deliverPokerInvite(env,origin,{id:'sender'},2),true);
  assert.deepEqual(received.map(({id,...notice})=>({id,...notice})).sort((a,b)=>a.id.localeCompare(b.id)),[
    {id:'brew',kind:'poker-invite',path:'/#poker?table=2',table:2},
    {id:'fest',kind:'poker-invite',path:'/#poker?table=2',table:2}
  ]);
  assert.equal(await deliverPokerInvite({...env,OKTA_PUSH_PRIVATE_KEY:''},origin,{id:'sender'},2),false);
  assert.equal(received.length,2);
});

test('Android provider renewal recreates a missing endpoint only for a granted previous subscription',async()=>{
  const key=new Uint8Array([1,2]),previous={options:{applicationServerKey:key},toJSON:()=>({endpoint:'previous'})};
  let handler,allowed='granted',status=200,subscribed=0,released=0,sent=0,live=null;
  const fresh={toJSON:()=>({endpoint:'replacement'}),unsubscribe:async()=>{released++;}};
  const manager={getSubscription:async()=>live,subscribe:async options=>{
    assert.equal(options.userVisibleOnly,true);assert.equal(options.applicationServerKey,key);subscribed++;live=fresh;return fresh;
  }};
  const self={registration:{pushManager:manager},addEventListener:(name,fn)=>{if(name==='pushsubscriptionchange')handler=fn;}};
  const fetch=async(path,req)=>{assert.equal(path,'/api/push/device');assert.equal(JSON.parse(req.body).mode,'renew');sent++;return new Response(null,{status});};
  runInNewContext(readFileSync(new URL('../public/sw.js',import.meta.url),'utf8'),{self,fetch,Notification:{get permission(){return allowed;}}});
  async function change(old){live=null;let pending;handler({oldSubscription:old,waitUntil:p=>pending=p});await pending;}
  await change(null);allowed='denied';await change(previous);assert.equal(subscribed,0);
  allowed='granted';await change(previous);assert.equal(sent,1);assert.equal(released,0);
  status=409;await change(previous);assert.equal(sent,2);assert.equal(released,1);
});

test('partial task delivery persists accepted-device markers across dispatcher retries',async t=>{
  const {DB,env,origin,staff,post}=pushFixture(t);
  await staff('chief');await staff('employee');
  await DB.prepare("INSERT INTO mention_push_devices(endpoint,member_id,p256dh,auth) SELECT endpoint||'-second',member_id,p256dh,auth FROM mention_push_devices WHERE member_id='employee'").run();
  const id=crypto.randomUUID();
  const response=await post('chief','task',{id,branch:'internal:prep-kitchen',area:'bar',title:'Synthetic',person_id:'employee',repeat_mode:'once',start_date:'2031-02-20',time:'09:00'});
  assert.equal(response.status,200,await response.text());
  const attempts=[];let fail=true;
  const send=async endpoint=>{attempts.push(endpoint);return new Response(null,{status:endpoint.endsWith('-second')&&fail?503:201});};
  const now=Date.now();await dispatchTaskAssignments(env,origin,now,send);
  assert.equal(attempts.filter(e=>!e.endsWith('-second')).length,1);
  fail=false;await retryChatPush(env,origin,now+300001,send);await dispatchTaskAssignments(env,origin,now+300001,send);
  assert.equal(attempts.filter(e=>!e.endsWith('-second')).length,1);
  assert.equal(attempts.filter(e=>e.endsWith('-second')).length,2);
  assert.equal(await DB.prepare('SELECT assignment_notice_at FROM tasks WHERE id=?').bind(id).first('assignment_notice_at'),null);
});


for(const status of [408,429])test('Web chat retries explicit '+status+' for each unchanged subscription, with stable Topic and provider deadlines',async t=>{
  const {DB,env,origin,staff}=pushFixture(t);await staff('sender');const first=await staff('reader');
  const second={...first,endpoint:first.endpoint+'-independent'};
  await pushDevice(DB,{id:'reader',active_format:'brew'},{mode:'enable',subscription:second},env);
  await DB.prepare("INSERT INTO topics(id,title,description,area,created_at) VALUES('retry-web','Тест','','chat',1)").run();
  await DB.prepare("INSERT INTO messages(seq,token,topic_id,author,body,region,created_at) VALUES(901,'retry-web-msg','retry-web','sender','Тест','domodedovo',1)").run();
  await DB.prepare("INSERT INTO message_mentions(message_seq,member_id,kind) VALUES(901,'reader','message')").run();
  let now=Math.floor(Date.now()/1000)*1000;t.mock.method(Date,'now',()=>now);t.mock.method(Math,'random',()=>0);
  const calls=[];let fail=true;
  const send=async(endpoint,options)=>{
    calls.push({endpoint,topic:options.headers.topic});
    if(endpoint===second.endpoint)return new Response(null,{status:201});
    return new Response(null,fail?{status,headers:{'Retry-After':'120'}}:{status:201});
  };
  await Promise.all([deliverMentions(env,origin,901,send),deliverMentions(env,origin,901,send)]);
  assert.equal(calls.filter(c=>c.endpoint===first.endpoint).length,1);assert.equal(calls.filter(c=>c.endpoint===second.endpoint).length,1);
  now+=119999;await retryChatPush(env,origin,now,send);assert.equal(calls.length,2);
  now++;let rejects=0;
  const again=async(endpoint,options)=>{rejects++;calls.push({endpoint,topic:options.headers.topic});return new Response(null,{status:503,headers:{'Retry-After':new Date(now+120000).toUTCString()}});};
  await Promise.all([retryChatPush(env,origin,now,again),retryChatPush(env,origin,now,again)]);assert.equal(rejects,1);
  now+=119999;await retryChatPush(env,origin,now,send);assert.equal(calls.length,3);
  now++;fail=false;await retryChatPush(env,origin,now,send);assert.equal(calls.length,4);
  assert.equal(new Set(calls.filter(c=>c.endpoint===first.endpoint).map(c=>c.topic)).size,1);
  await retryChatPush(env,origin,now+900000,send);assert.equal(calls.length,4);
});

for(const reason of ['read','mute','mention-in-muted','approval','scope','removed','renewed','account','expired','uncertain'])test('Web deferred delivery rechecks '+reason,async t=>{
  const {DB,env,origin,staff}=pushFixture(t);await staff('sender');const subscription=await staff('reader');
  await DB.prepare("INSERT INTO topics(id,title,description,area,created_at) VALUES('retry-guard','Тест','','chat',1)").run();
  await DB.prepare("INSERT INTO messages(seq,token,topic_id,author,body,region,created_at) VALUES(902,'retry-guard-msg','retry-guard','sender','Тест','domodedovo',1)").run();
  await DB.prepare("INSERT INTO message_mentions(message_seq,member_id,kind) VALUES(902,'reader',?)").bind(reason==='mention-in-muted'?'mention':'message').run();
  let now=Math.floor(Date.now()/1000)*1000;t.mock.method(Date,'now',()=>now);t.mock.method(Math,'random',()=>0);let calls=0;
  const send=async()=>{calls++;return new Response(null,{status:503,headers:{'Retry-After':'30'}});};
  await deliverMentions(env,origin,902,send);assert.equal(calls,1);
  if(reason==='read')await DB.prepare('UPDATE message_mentions SET read_at=1').run();
  if(['mute','mention-in-muted'].includes(reason))await DB.prepare("INSERT INTO settings(id) VALUES('chat-muted/'||hex('reader')||'/retry-guard')").run();
  if(reason==='approval')await DB.prepare("UPDATE staff_registration SET approval_status='pending' WHERE member_id='reader'").run();
  if(reason==='scope')await DB.prepare("UPDATE members SET active_format='fest' WHERE id='reader'").run();
  if(reason==='removed')await pushDevice(DB,{id:'reader'},{mode:'remove',subscription},env);
  if(reason==='renewed')await DB.prepare("UPDATE mention_push_devices SET auth=? WHERE member_id='reader'").bind(randomBytes(16).toString('base64url')).run();
  if(reason==='account')await DB.prepare("UPDATE mention_push_devices SET member_id='sender' WHERE member_id='reader'").run();
  now+=reason==='expired'?3600001:30000;
  await retryChatPush(env,origin,now,reason==='uncertain'?async()=>{calls++;throw Error('lost response');}:send);
  assert.equal(calls,['mention-in-muted','uncertain'].includes(reason)?2:1);
  if(reason==='uncertain'){now+=900000;await retryChatPush(env,origin,now,send);assert.equal(calls,2);}
});


test('Web queue rechecks read state after waiting for another device in the same retry batch',async t=>{
  const {DB,env,origin,staff}=pushFixture(t);await staff('sender');const first=await staff('reader');
  await pushDevice(DB,{id:'reader',active_format:'brew'},{mode:'enable',subscription:{...first,endpoint:first.endpoint+'-other'}},env);
  await DB.prepare("INSERT INTO topics(id,title,description,area,created_at) VALUES('batch-room','Тест','','chat',1)").run();
  await DB.prepare("INSERT INTO messages(seq,token,topic_id,author,body,region,created_at) VALUES(903,'batch-msg','batch-room','sender','Тест','domodedovo',1)").run();
  await DB.prepare("INSERT INTO message_mentions(message_seq,member_id,kind) VALUES(903,'reader','message')").run();
  let now=Date.now();t.mock.method(Date,'now',()=>now);t.mock.method(Math,'random',()=>0);let calls=0;
  await deliverMentions(env,origin,903,async()=>new Response(null,{status:503}));
  now+=30000;await retryChatPush(env,origin,now,async()=>{calls++;await DB.prepare('UPDATE message_mentions SET read_at=1').run();return new Response(null,{status:201});});
  assert.equal(calls,1);
});

test('Web retry drops a later device when the first provider response crosses the recovery deadline',async t=>{
  const {DB,env,origin,staff}=pushFixture(t);await staff('sender');const first=await staff('deadline-reader');
  await pushDevice(DB,{id:'deadline-reader',active_format:'brew'},{mode:'enable',subscription:{...first,endpoint:first.endpoint+'-other'}},env);
  await DB.prepare("INSERT INTO topics(id,title,description,area,created_at) VALUES('deadline-room','Тест','','chat',1)").run();
  await DB.prepare("INSERT INTO messages(seq,token,topic_id,author,body,region,created_at) VALUES(904,'deadline-msg','deadline-room','sender','Тест','domodedovo',1)").run();
  await DB.prepare("INSERT INTO message_mentions(message_seq,member_id,kind) VALUES(904,'deadline-reader','message')").run();
  const started=Math.floor(Date.now()/1000)*1000;let now=started,firstCalls=0,retries=0;
  t.mock.method(Date,'now',()=>now);t.mock.method(Math,'random',()=>0);
  await deliverMentions(env,origin,904,async(_url,options)=>{firstCalls++;assert.equal(options.headers.ttl,'86400');return new Response(null,{status:503});});
  assert.equal(firstCalls,2);now=started+3599000;const batchTime=now;
  await retryChatPush(env,origin,batchTime,async(_url,options)=>{retries++;assert.equal(options.headers.ttl,'1');now+=4000;return new Response(null,{status:201});});
  assert.equal(retries,1);await retryChatPush(env,origin,now,async()=>assert.fail('expired Web queue entry survived'));
  assert.equal((await DB.prepare("SELECT COUNT(*) n FROM mention_push_devices WHERE member_id='deadline-reader'").first('n')),2);
  t.diagnostic('Web deadline status: initial=2, retry=1, expired second retry removed, subscriptions=2');
});

for(const [remaining,preparation,expected] of [[1100,200,null],[2500,400,'2']])test('Web retry checks the deadline after payload preparation: remaining '+remaining+'ms',async t=>{
  const {DB,env,origin,staff}=pushFixture(t);await staff('sender');await staff('payload-reader');
  await DB.prepare("INSERT INTO topics(id,title,description,area,created_at) VALUES('payload-room','Тест','','chat',1)").run();
  await DB.prepare("INSERT INTO messages(seq,token,topic_id,author,body,region,created_at) VALUES(905,'payload-msg','payload-room','sender','Тест','domodedovo',1)").run();
  await DB.prepare("INSERT INTO message_mentions(message_seq,member_id,kind) VALUES(905,'payload-reader','message')").run();
  const started=Math.floor(Date.now()/1000)*1000;let now=started,retries=0;
  t.mock.method(Date,'now',()=>now);t.mock.method(Math,'random',()=>0);
  await deliverMentions(env,origin,905,async()=>new Response(null,{status:503}));
  now=started+3600000-remaining;let preparations=0;const sign=crypto.subtle.sign.bind(crypto.subtle);
  t.mock.method(crypto.subtle,'sign',async(...args)=>{const signature=await sign(...args);if(args[0]?.name==='ECDSA'){preparations++;now+=preparation;}return signature;});
  await retryChatPush(env,origin,now,async(_url,options)=>{retries++;assert.equal(options.headers.ttl,expected);return new Response(null,{status:201});});
  t.diagnostic('payload preparation calls='+preparations+', elapsed='+(now-started));
  assert.equal(preparations,1);
  assert.equal(retries,expected===null?0:1);now=started+3601000;
  await retryChatPush(env,origin,now,async()=>assert.fail('finished Web queue entry survived'));
  t.diagnostic('Web payload deadline status: retry='+retries+', queue cleared, TTL='+(expected??'not sent'));
});

test('editing a muted message addresses only its new human mention without leaking recipients or re-alerting ordinary/read rows',async t=>{
  const {DB,received,deliveries,staff,post}=pushFixture(t);
  for(const id of ['edit-author','edit-peer','edit-ordinary'])await staff(id);
  await DB.prepare("INSERT INTO topics(id,title,description,area,created_at) VALUES('edit-room','Synthetic room','','chat',1)").run();
  await DB.prepare("INSERT INTO settings(id) VALUES('chat-muted/'||hex('edit-peer')||'/edit-room')").run();
  const sent=await post('edit-author','message',{topic_id:'edit-room',token:crypto.randomUUID(),body:'original'});
  assert.equal(sent.status,200);const {seq}=await sent.json();await Promise.all(deliveries);assert.deepEqual(received.map(d=>d.id),['edit-ordinary']);
  received.length=0;
  const edit=async(mentions=true)=>{
    const body=mentions?'@edit-peer @edit-ordinary':'plain';
    const response=await post('edit-author','message/edit',{topic_id:'edit-room',seq,body,mentions:mentions?[{id:'edit-peer',label:'edit-peer',start:0},{id:'edit-ordinary',label:'edit-ordinary',start:11}]:[]});
    assert.equal(response.status,200,await response.clone().text());const result=await response.json();
    assert.deepEqual(Object.keys(result).sort(),['edited_at','seq']);await Promise.all(deliveries);
  };
  await edit();assert.deepEqual(received.map(d=>d.id),['edit-peer']);
  await edit();assert.equal(received.length,1);
  await edit(false);await DB.prepare("UPDATE message_mentions SET read_at=1 WHERE message_seq=? AND member_id='edit-peer'").bind(seq).run();
  await edit();assert.equal(received.length,1);
});

import {bindPushBuild,collectSections,diagnosticProfiles,ownerSummary,sectionSummary,pushFailure} from '../src/server/section-diagnostics.js';
import {renderSummary} from '../scripts/section-summary.mjs';
import {validSectionEvent} from '../src/section-codes.js';

for(const [status,cause] of [[408,'pushQueued'],[429,'pushQueued'],[410,'pushGone'],[401,'pushRefused'],[0,'pushUncertain'],[201,null]]){
  test('Web Push chat failure report without identifiers or profile, outcome '+status,async t=>{
    const {DB,env,origin,staff}=pushFixture(t);
    const build='b'.repeat(64);
    bindPushBuild({text:JSON.stringify({build})});
    await staff('sender');const reader=await staff('private-person');
    await DB.prepare("INSERT INTO topics(id,title,description,area,created_at) VALUES('private-room','Тест','','chat',1)").run();
    await DB.prepare("INSERT INTO messages(seq,token,topic_id,author,body,region,created_at) VALUES(903,'private-token','private-room','sender','private-message','domodedovo',1)").run();
    await DB.prepare("INSERT INTO message_mentions(message_seq,member_id,kind) VALUES(903,'private-person','message')").run();
    await diagnosticProfiles(DB,{mode:'enable-after-notice'},Date.now()-4000000);
    let deliveries=0;
    await deliverMentions(env,origin,903,async()=>{
      deliveries++;
      if(!status)throw Error('private-error');
      return new Response(null,{status});
    });
    assert.equal(deliveries,1);
    const report=await ownerSummary(DB),summary=await sectionSummary(DB);
    assert(report.enabled);
    assert.equal(report.items.length,cause?1:0);
    assert.equal(summary.items.length,report.items.length);
    assert.equal((await DB.prepare("SELECT COUNT(*) AS n FROM settings WHERE id LIKE 'web-push-retry/%'").first()).n,cause==='pushQueued'?1:0);
    if(!cause)return;
    const one=report.items[0];
    assert.equal(one.linked,false);
    assert.equal(one.area,'pushApple');assert.equal(one.stage,'server');
    assert.equal(one.cause,cause);assert.equal(one.status,status);assert.equal(one.build,build);
    assert.notEqual(summary.items[0].incident,one.incident);
    const result=renderSummary(summary);
    assert.match(result,/pushApple/);
    const raw=JSON.stringify({report,summary,result});
    assert(!raw.includes('private-')&&!raw.includes(reader.endpoint)&&!raw.includes(reader.keys.auth)&&!raw.includes(reader.keys.p256dh));
    await assert.rejects(diagnosticProfiles(DB,{incident:one.incident}));
  });
}

test('Chat delivery reports cannot be forged by a client or displace all other diagnoses',async t=>{
  const DB=database();t.after(()=>DB.close());
  const now=1800000000000;
  const event=['pushWeb','server','pushQueued',408,0,'unknown','server',0,-1];
  assert(validSectionEvent(event));
  for(const [index,value] of [[1,'headers'],[2,'network'],[3,200],[3,401],[4,9],[5,'wifi'],[6,'web'],[7,1],[8,1]]){
    assert(!validSectionEvent(event.with(index,value)));
  }
  await assert.rejects(collectSections(DB,{age:0,nonce:'f'.repeat(32),build:'a'.repeat(64),events:[event]},'viewer',null,now));
  const emit=(key,time=now)=>pushFailure(DB,key,'pushQueued',408,time);
  await Promise.all(Array.from({length:50},()=>emit('pushWeb')));
  await emit('pushApple');
  await pushFailure(DB,'pushWeb','pushGone',410,now);
  assert.deepEqual((await ownerSummary(DB,now)).items.map(item=>item.area).sort(),['pushApple','pushWeb']);
  await emit('pushWeb',now+300000);
  assert.equal((await ownerSummary(DB,now+300000)).items.length,3);
  assert.equal((await ownerSummary(DB,now+300000+7*86400000)).items.length,0);
});

test('FCM retry and web fallback keep separate admission slots without flooding the report',async t=>{
  const DB=database();t.after(()=>DB.close());
  const now=1800000000000;
  const native=cause=>pushFailure(DB,'pushAndroid',cause,0,now);
  await native('pushDeferred');
  await pushFailure(DB,'pushApple','pushQueued',503,now);
  await Promise.all(Array.from({length:50},()=>native('pushCredentials')));
  await native('pushConfig');
  await pushFailure(DB,'pushWeb','pushGone',410,now);
  await pushFailure(DB,'pushWeb','pushGone',404,now);
  const items=(await ownerSummary(DB,now)).items;
  assert.deepEqual(items.map(row=>row.cause).sort(),['pushCredentials','pushDeferred','pushGone','pushQueued']);
  assert(items.every(row=>!row.linked&&row.hits===1));
});
