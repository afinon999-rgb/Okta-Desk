import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {localBucket} from '../scripts/local-bucket.mjs';
import {pdfFile} from './media-samples.mjs';
import {database} from '../scripts/local-db.mjs';
import {approveFixture,registrationDetails} from './registration-fixture.mjs';
import {handleApi} from '../src/server/api.js';
import {mutate} from '../src/server/team-data.js';
import {markUnread} from '../src/server/chat-unread.js';

const other=city=>city==='kmv'?'domodedovo':'kmv';
const uuid=()=>crypto.randomUUID();
async function fixture(t,workspace='brew',from='kmv'){
  const DB=database(),env={DB,TEAM_OWNER_EMAIL:'owner@offline.test'};
  t.after(()=>DB.close());
  async function request(user,path,body){
    const headers={'content-type':'application/json','oai-authenticated-user-id':user,'oai-authenticated-user-email':user+'@offline.test'};
    if(body instanceof FormData)delete headers['content-type'];
    else body=JSON.stringify(body);
    return handleApi(new Request('https://offline.test/api/'+path,{method:body===undefined?'GET':'POST',headers,body}),env);
  }
  async function ok(...args){
    const r=await request(...args);assert.equal(r.status,200,args[1]+' '+await r.clone().text());return r.json();
  }
  async function add(user,format='brew'){
    await ok(user,'format/choose',{...registrationDetails(user+'@offline.test',format),format,role:'barista'});
    await approveFixture(DB,user);
  }
  for(const user of ['owner','author','reader','notify'])await add(user);
  await add('festival','fest');
  const select=format=>ok('owner','format/switch',{format});
  await select(workspace);
  const topic=uuid(),to=other(from);
  await ok('owner','topic',{id:topic,title:'Пример',area:'all',region:from});
  const read=(user,city,seq,marker)=>ok(user,'read?region='+city,{topic_id:topic,seq,marker});
  const mark=async(user,city,seq,enabled=true)=>(await ok(user,'message/unread?region='+city,{topic_id:topic,seq,enabled})).marker;
  const move=city=>ok('owner','topic/move?region='+city,{id:topic,region:other(city)});
  const send=(city,token=uuid())=>ok('author','message?region='+city,{topic_id:topic,token,body:'Обсудим'});
  const opening=(user,city)=>ok(user,'thread?open=unread&id='+topic+'&region='+city);
  async function state(user,city){
    const {read_through,first_unread,marker}=await opening(user,city);
    const row=(await ok(user,'state?chat=1&region='+city)).topics.find(r=>r.id===topic);
    return [read_through,marker?.seq??null,first_unread,row.unread];
  }
  const rows=async(sql,...args)=>(await DB.prepare(sql).bind(...args).all()).results.map(r=>({...r}));
  const marks=()=>rows("SELECT id,day,branch,author,signature FROM board_entries WHERE kind='chat-unread' AND area=? ORDER BY author,day",topic);
  const cursors=()=>rows("SELECT member_id,region,through_seq FROM regional_reads WHERE topic_id=? ORDER BY member_id,region",topic);
  const ledger=async()=>Promise.all(['messages','message_mentions','android_push_receipts','chat_pins','chat_mutes','chat_topic_orders','chat_files','settings']
    .map(name=>rows('SELECT * FROM '+name+' ORDER BY rowid')));
  const seqs=[(await send(from)).seq,(await send(from)).seq,(await send(from)).seq];
  return {DB,env,request,ok,add,select,from,to,topic,read,mark,move,send,opening,state,rows,marks,cursors,ledger,seqs};
}

for(const workspace of ['brew','fest'])for(const format of ['brew','fest'])for(const city of ['kmv','domodedovo']){
  test('round trip from '+city+' moves '+workspace+' receipts and the live marker when acting in '+format,async t=>{
    const f=await fixture(t,workspace,city);
    const {ok,request,topic,select,from,to,read,mark,move,state,opening,marks,cursors,ledger,send,seqs:[a,b,c]}=f;
    await read('festival',from,c);await read('reader',from,c);
    const initial=await mark('festival',from,b);
    const before=await marks();
    await select(format);
    await ok('owner','topic/pin?region='+from,{topic_id:topic,enabled:true});
    await ok('owner','topic/move?region='+from,{id:topic,region:from});
    assert.deepEqual(await marks(),before);
    const badge=async user=>(await ok(user,'activity?chat=all')).launcher_unread;
    const receipt=async(city,seq)=>ok('author','chat/message-info?topic='+topic+'&region='+city+'&seq='+seq);
    const check=async(city,seq)=>{
      assert.deepEqual(await state('festival',city),[c,seq,seq,seq?1:0]);
      assert.deepEqual(await state('reader',city),[c,null,null,0]);
      assert.deepEqual(await state('author',city),[0,null,null,0]);
      assert.deepEqual(await state('notify',city),[0,null,a,3]);
      assert.equal((await opening('reader',city)).messages.at(-1).seq,c);
      const markers=await marks();
      assert.equal(markers.length,seq?1:0);
      if(seq){
        assert.equal(markers[0].branch,String(seq));assert.equal(markers[0].day,city);
        assert.equal(markers[0].id,'chat-unread:'+Buffer.from('festival').toString('hex').toUpperCase()+':'+city+':'+topic);
        assert.deepEqual((await opening('festival',city)).marker,{seq,signature:markers[0].signature});
      }
      assert.deepEqual(await cursors(),['festival','reader'].map(member_id=>({member_id,region:city,through_seq:c})));
      assert.deepEqual((await receipt(city,c)).readers.map(r=>r.id).sort(),['festival','reader']);
      assert((await opening('author',city)).messages.every(r=>r.read_by_other));
      assert.deepEqual(await Promise.all(['festival','reader','notify'].map(badge)),[0,0,3]);
    };
    await check(from,b);
    const unchanged=await ledger();
    await move(from);await check(to,b);
    assert.deepEqual(await ledger(),unchanged);
    assert.notEqual((await marks())[0].signature,initial.signature);
    for(const [path,body] of [['read?region='+from,{topic_id:topic,seq:c}],['message/unread?region='+from,{topic_id:topic,seq:b,enabled:true}],['thread?id='+topic+'&region='+from]])
      assert.equal((await request('festival',path,body)).status,404);
    const replacement=await mark('festival',to,c);
    await move(to);await read('festival',from,c,initial.signature);await read('festival',from,c,replacement.signature);
    await check(from,c);
    await mark('festival',from,c,false);
    await move(from);await check(to,null);await move(to);await check(from,null);
    assert.deepEqual(await ledger(),unchanged);
    const token=uuid(),{seq}=await send(from,token);
    assert.equal((await send(from,token)).seq,seq);
    assert.equal(await badge('reader'),1);
    assert.deepEqual(await state('reader',from),[c,null,seq,1]);
    await read('reader',from,seq);assert.deepEqual(await state('reader',from),[seq,null,null,0]);
  });
}

test('legacy, competing and invalid boundaries cannot restore an obsolete marker or another room’s reads',async t=>{
  const {DB,ok,add,topic,from,to,seqs:[a,b,c],read,mark,move,state,marks,cursors,rows}=await fixture(t);
  for(const name of ['partial','legacy','earlier','later','foreign','missing'])await add(name);
  const external=(await ok('author','message',{topic_id:'bar',token:uuid(),body:'Другая ветка'})).seq;
  await read('festival',from,c);await read('reader',from,c);await mark('festival',from,b);
  await read('partial',from,a);await mark('partial',from,c);await mark('author',from,a);
  await read('earlier',from,a);await read('later',from,b);await read('foreign',from,b);
  const regional=(who,city,seq)=>DB.prepare('INSERT INTO regional_reads VALUES(?,?,?,?)').bind(topic,who,city,seq);
  const old=(who,seq)=>DB.prepare('INSERT INTO reads VALUES(?,?,?)').bind(topic,who,seq);
  const obsolete=(user,city,seq)=>DB.prepare(`INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace)
    VALUES('chat-unread:'||hex(?)||':'||?||':'||?,'chat-unread',?,?,?,'','',?,1,'ready','old','brew')`)
    .bind(user,city,topic,topic,String(seq),city,user);
  await DB.batch([
    old('legacy',b),old('earlier',c),old('later',a),
    regional('earlier',to,b),regional('later',to,c),regional('foreign',to,external),
    regional('missing',to,c+500),regional('notify','global',c),
    obsolete('festival',to,c),obsolete('reader',to,a),obsolete('missing',from,external)
  ]);
  const legacy=await rows('SELECT * FROM reads');
  await move(from);
  assert.deepEqual(await rows('SELECT * FROM reads'),legacy);
  assert.deepEqual(await state('festival',to),[c,b,b,1]);
  assert.deepEqual(await state('reader',to),[c,null,null,0]);
  assert.deepEqual(await state('partial',to),[a,c,b,2]);
  assert.deepEqual(await state('author',to),[0,a,a,1]);
  for(const user of ['earlier','later'])assert.deepEqual(await state(user,to),[c,null,null,0]);
  for(const user of ['legacy','foreign'])assert.deepEqual(await state(user,to),[b,null,c,1]);
  for(const user of ['notify','missing'])assert.deepEqual(await state(user,to),[0,null,a,3]);
  assert.deepEqual((await cursors()).filter(r=>r.region!==to),[{member_id:'notify',region:'global',through_seq:c}]);
  assert.deepEqual((await marks()).map(r=>r.author),['author','festival','partial']);
  await read('partial',to,b);await mark('partial',to,a);
  await move(to);
  assert.deepEqual(await state('partial',from),[b,a,a,2]);
  assert.deepEqual(await state('reader',from),[c,null,null,0]);
  assert.deepEqual(await state('legacy',from),[b,null,c,1]);
});

test('a later deletion does not invalidate the receipt for the history through that message',async t=>{
  const {ok,topic,read,mark,move,state,from,to,seqs:[,,c]}=await fixture(t);
  await read('reader',from,c);await mark('reader',from,c);
  await ok('author','message/delete?region='+from,{topic_id:topic,seq:c});
  await move(from);assert.deepEqual(await state('reader',to),[c,null,null,0]);
});

test('a moved long history opens at the same first unread and pages to the last message without skipping',async t=>{
  const {DB,ok,topic,read,mark,move,state,opening,from,to}=await fixture(t,'fest','domodedovo');
  await DB.batch(Array.from({length:142},(_,i)=>DB.prepare(
    "INSERT INTO messages(token,topic_id,author,body,region,created_at) VALUES(?,?,'author','Запись',?,?)").bind(uuid(),topic,from,i)));
  await read('festival',from,19);await mark('festival',from,90);
  await move(from);assert.deepEqual(await state('festival',to),[19,90,20,126]);
  let page=await opening('festival',to);
  const received=page.messages.map(m=>m.seq);
  while(page.more_after){
    const after=received.at(-1);
    page=await ok('festival','thread?id='+topic+'&region='+to+'&after='+after);
    assert.equal(page.messages[0].seq,after);
    received.push(...page.messages.slice(1).map(m=>m.seq));assert(received.length<=145);
  }
  assert.deepEqual(received,Array.from({length:145},(_,i)=>i+1));
  await read('festival',to,145);
  await move(to);assert.deepEqual(await state('festival',from),[145,90,90,1]);
  await read('festival',from,145,(await opening('festival',from)).marker.signature);
  assert.deepEqual(await state('festival',from),[145,null,null,0]);
});

test('only the winning move can transfer state, and failed or stale writes leave no partial effects',async t=>{
  const {DB,ok,request,topic,from,to,seqs:[a,b,c],read,mark,move,state,marks,cursors,ledger}=await fixture(t);
  await read('festival',from,a);await mark('festival',from,b);
  const viewer=async user=>({...((await ok(user,'state?chat=1')).viewer),region:from});
  const owner=await viewer('owner'),user=await viewer('festival');
  const snapshot=async()=>Promise.all([ledger(),marks(),cursors(),DB.prepare('SELECT * FROM topics WHERE id=?').bind(topic).first()]);
  const before=await snapshot(),body={id:topic,region:to};
  const failed={...DB,batch:stmts=>DB.batch([...stmts,DB.prepare("INSERT INTO settings(id) VALUES('owner/owner')")])};
  await assert.rejects(mutate('topic/move',body,failed,owner),/UNIQUE constraint failed/);
  assert.deepEqual(await snapshot(),before);
  const loseAccess={...DB,batch:async stmts=>{
    await DB.prepare("DELETE FROM settings WHERE id='owner/owner'").run();
    return DB.batch(stmts);
  }};
  await assert.rejects(mutate('topic/move',body,loseAccess,owner),{status:409});
  await DB.prepare("INSERT INTO settings(id) VALUES('owner/owner')").run();
  assert.deepEqual(await marks(),before[1]);assert.deepEqual(await cursors(),before[2]);
  assert.equal((await request('festival','topic/move?region='+from,body)).status,403);
  const loseRace={...DB,batch:async stmts=>{
    await move(from);return DB.batch(stmts);
  }};
  await assert.rejects(mutate('topic/move',body,loseRace,owner),{status:409});
  assert.deepEqual(await state('festival',to),[a,b,b,2]);
  const moved=await snapshot();
  assert.equal((await request('owner','topic/move?region='+from,body)).status,404);
  assert.deepEqual(await snapshot(),moved);
  for(const write of [
    db=>mutate('read',{topic_id:topic,seq:c,marker:before[1][0].signature},db,user),
    db=>markUnread(db,user,{topic_id:topic,seq:c,enabled:true}),
    db=>markUnread(db,user,{topic_id:topic,seq:b,enabled:false})
  ]){
    await move(to);
    const prior=await ledger();
    await assert.rejects(write(loseRace),{status:404});
    assert.deepEqual(await ledger(),prior);
    assert.deepEqual(await state('festival',to),[a,b,b,2]);
    assert.deepEqual(await cursors(),moved[2]);
  }
});

test('notifications, mentions, attachments, personal settings and restrictions follow the exact topic and access',async t=>{
  const {DB,env,ok,request,topic,from,to,seqs:[a,b,c],read,mark,move,opening,ledger,send,marks,cursors}=await fixture(t,'fest');
  await read('reader',from,b);await read('festival',from,c);await mark('festival',from,a);
  await ok('notify','topic/preference',{topic,flag:'muted',enabled:true});
  await ok('notify','topic/preference',{topic,flag:'pinned',enabled:true});
  await ok('owner','topic/pin',{topic_id:topic,enabled:true});
  await ok('owner','message/pin',{topic_id:topic,enabled:true,seq:b});
  await ok('owner','message/reaction',{topic_id:topic,seq:b,emoji:'👍'});
  await ok('notify','profile',{name:'Читатель'});
  const mention={topic_id:topic,token:uuid(),body:'@Читатель Обсудим',mentions:[{start:0,id:'notify',label:'Читатель'}]};
  const folder=await mkdtemp(join(tmpdir(),'desk-topic-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  env.BUCKET=localBucket(folder);
  const bytes=pdfFile(),form=new FormData();
  form.set('message',JSON.stringify(mention));form.set('file',new Blob([bytes]),'report.pdf');
  const {seq}=await ok('author','chat-file-message?topic='+topic+'&region='+from,form);
  await DB.prepare("INSERT INTO settings(id) VALUES('web-push-retry/offline-fixture')").run();
  await ok('owner','format/switch',{format:'brew'});
  await ok('owner','chat/moderation',{topic_id:topic,member_id:'reader',duration:'unlimited',version:0});
  const exclude=(member_id,excluded,city)=>ok('owner','chat/participants?region='+city,{topic_id:topic,member_id,excluded});
  await exclude('festival',true,from);
  const old=await ledger(),feed=async user=>ok(user,'activity?chat=all');
  const review=()=>ok('notify','activity/notifications',{notifications:[{seq,room:topic},{seq:b,room:topic}]});
  const oldNotice=()=>ok('notify','activity/notices',{events:[{kind:'mention',seq,path:'/#topics/'+topic+'?region='+from+'&message='+seq}]});
  const check=async city=>{
    const row=(await ok('notify','state?chat=1&region='+city)).topics.find(r=>r.id===topic);
    assert(row.personal_pinned&&row.muted&&row.pinned);
    assert.equal((await opening('notify',city)).pinned.seq,b);
    assert.deepEqual((await opening('reader',city)).moderation.self,{until:null});
    assert.equal((await request('reader','message?region='+city,{topic_id:topic,token:uuid(),body:'Проверка'})).status,403);
    const info=await ok('notify','chat/message-info?topic='+topic+'&seq='+b+'&region='+city);
    assert.deepEqual(info.readers.map(r=>r.id),['reader']);assert.equal(info.reactions[0].emoji,'👍');
    const events=await feed('notify');
    assert.equal(events.launcher_unread,1);assert.equal(events.items.length,1);
    assert.equal(events.items[0].kind,'mention');assert.equal(events.items[0].region,city);assert.equal(events.items[0].seq,seq);
    for(const path of ['mentions/target?seq='+seq,'chat/target?seq='+seq,'chat/target?topic='+topic,'chat/target?topic='+topic+'&seq='+seq])
      assert.deepEqual(await ok('notify',path),{topic_id:topic,region:city});
    assert.deepEqual(await review(),{keep:[0]});
    const notice=await oldNotice();
    assert.deepEqual(notice.keep,[0]);assert.equal(notice.notices[0].previewVerified,false);
    assert.doesNotMatch(JSON.stringify(notice),/Читатель|Обсудим/);
    const file=await request('notify','chat-file?message='+seq+'&region='+city);
    assert.equal(file.status,200);assert.deepEqual(Buffer.from(await file.arrayBuffer()),Buffer.from(bytes));
    for(const path of ['thread?id='+topic,'chat/target?topic='+topic,'chat/target?seq='+seq,'chat-file?message='+seq,'chat/message-info?topic='+topic+'&seq='+seq])
      assert.equal((await request('festival',path+'&region='+city)).status,404);
    assert.equal((await ok('festival','chat/search?q=Обсудим&region='+city)).items.length,0);
    assert.equal((await ok('notify','chat/search?q=Обсудим&region='+city)).items[0].seq,seq);
    assert.equal((await feed('festival')).launcher_unread,0);
  };
  await check(from);await move(from);await check(to);
  assert.deepEqual(await ledger(),old);
  assert.equal((await request('notify','chat-file?message='+seq+'&region='+from)).status,404);
  await exclude('notify',true,to);assert.deepEqual(await review(),{keep:[]});
  assert.deepEqual(await oldNotice(),{keep:[],notices:[]});
  assert.equal((await request('notify','mentions/target?seq='+seq)).status,404);
  await exclude('festival',false,to);assert.equal((await opening('festival',to)).marker.seq,a);
  const viewer={...(await ok('festival','state?chat=1&region='+to)).viewer,region:to};
  const late={...DB,batch:async stmts=>{await exclude('festival',true,to);return DB.batch(stmts);}};
  const pre=[await marks(),await cursors()];
  await assert.rejects(mutate('read',{topic_id:topic,seq},late,viewer),{status:404});
  assert.deepEqual([await marks(),await cursors()],pre);
  await exclude('notify',false,to);await send(to);
  assert.equal((await feed('notify')).launcher_unread,1);
  await read('notify',to,seq);assert.deepEqual(await review(),{keep:[]});
  await move(to);assert.equal((await feed('notify')).launcher_unread,0);
  assert.equal((await feed('festival')).launcher_unread,0);
});

test('both-city histories and adjacent rooms are never consolidated by a move or a pin',async t=>{
  const {DB,ok,request,from,to,topic,move,read,mark,rows,seqs:[a]}=await fixture(t);
  const scopes=[];
  for(const [city,target] of [[from,'reader'],[to,'notify']]){
    const api=(user,path,values)=>ok(user,path+'?region='+city,{topic_id:'bar',...values});
    const {seq}=await api('author','message',{token:uuid(),body:'Ветка '+city});
    await api('reader','read',{seq});await api('reader','message/unread',{seq,enabled:true});
    await api('owner','message/pin',{seq,enabled:true});
    await api('owner','chat/moderation',{member_id:target,duration:'unlimited',version:0});
    scopes.push({city,target,seq});
  }
  await read('reader',from,a);await mark('reader',from,a);
  const group=(await ok('author','direct/group',{id:uuid(),title:'Обсуждение',members:['reader']})).id;
  const {seq}=await ok('author','message',{topic_id:group,token:uuid(),body:'Обсуждение'});
  await ok('reader','read',{topic_id:group,seq});await ok('reader','message/unread',{topic_id:group,seq,enabled:true});
  const shared=async()=>Promise.all([
    rows('SELECT * FROM topics WHERE id<>? ORDER BY id',topic),rows('SELECT * FROM regional_reads WHERE topic_id<>? ORDER BY rowid',topic),
    rows('SELECT * FROM board_entries WHERE area<>? ORDER BY rowid',topic),rows('SELECT * FROM chat_mutes'),rows('SELECT * FROM chat_pins'),
    rows('SELECT * FROM chat_topic_orders'),rows('SELECT * FROM settings ORDER BY id')
  ]);
  await DB.prepare("UPDATE topics SET kind='topic',title='Общий чат двух форматов',emoji='💬' WHERE id='formats-common'").run();
  const unchanged=await shared();
  for(const id of ['bar','announcements','lead:brew','formats-common','okta-cooks',group])
    assert.equal((await request('owner','topic/move',{id,region:to})).status,id===group?404:409,id);
  await ok('owner','topic/pin',{topic_id:topic,enabled:true});
  await move(from);await move(to);
  assert.deepEqual(await shared(),unchanged);
  for(const {city,target,seq} of scopes){
    const page=await ok('reader','thread?open=unread&id=bar&region='+city);
    assert.deepEqual([page.read_through,page.first_unread,page.marker.seq,page.pinned.seq],[seq,seq,seq,seq]);
    assert.deepEqual(page.moderation.self,target==='reader'?{until:null}:null);
  }
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM settings WHERE id LIKE 'topic-move/%'").first('n'),0);
});

for(const from of ['kmv','domodedovo'])test('lost text and album receipts, including replies, follow the single-city history from '+from,async t=>{
  const {env,ok,request,topic,to,move,ledger,seqs}=await fixture(t,'brew',from);
  const folder=await mkdtemp(join(tmpdir(),'desk-draft-retry-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const bucket=localBucket(folder);let writes=0;
  env.BUCKET={...bucket,put(...args){writes++;return bucket.put(...args);}};
  const photos=await Promise.all([16,32].map(n=>readFile(new URL('../public/desk-favicon-'+n+'.png',import.meta.url))));
  const upload={token:uuid(),topic_id:topic,body:'Фотографии',reply_to:seqs[0]};
  function form(data=upload,files=photos){
    const value=new FormData();value.set('message',JSON.stringify(data));
    files.forEach((bytes,i)=>value.append('file',new Blob([bytes],{type:'image/png'}),'photo'+i+'.png'));
    return value;
  }
  const route=city=>'chat-file-message?topic='+topic+'&region='+city;
  const {seq:original}=await ok('author',route(from),form());
  const single={...upload,token:uuid()};
  const {seq:one}=await ok('author',route(from),form(single,[photos[0]]));
  assert.equal(writes,3);
  await ok('notify','profile',{name:'Читатель'});
  const plain={topic_id:topic,token:uuid(),body:'@Читатель Проверьте',mentions:[{start:0,id:'notify',label:'Читатель'}]};
  const {seq:text}=await ok('festival','message?region='+from,plain);
  await move(from);
  const before=await ledger();
  assert.equal((await ok('festival','message?region='+to,plain)).seq,text);
  assert.equal((await ok('author',route(to),form())).seq,original);
  assert.equal((await ok('author',route(to),form(single,[photos[0]]))).seq,one);
  for(const body of [{...plain,body:plain.body+'!'}, {...plain,mentions:[]}, {...plain,reply_to:original}, {...plain,topic_id:'bar'}])
    assert.equal((await request('festival','message?region='+to,body)).status,409);
  assert.equal((await request('author','message?region='+to,plain)).status,409);
  assert.equal((await request('author',route(to),form(upload,[...photos].reverse()))).status,409);
  assert.equal((await request('author',route(to),form(single,[photos[1]]))).status,409);
  assert.equal((await request('author',route(to),form({...upload,body:'Другое'}))).status,409);
  assert.equal(writes,3);
  assert.deepEqual(await ledger(),before);
  // The chosen original predates the move. A reply is accepted in the new city
  // and a lost acknowledgement is recovered after moving the topic back.
  const reply={topic_id:topic,token:uuid(),body:'Ответ на кадр',reply_to:original,reply_part:1};
  const {seq}=await ok('author','message?region='+to,reply);
  const caption={...upload,token:uuid(),reply_to:text};
  const {seq:album}=await ok('author',route(to),form(caption));
  await move(to);
  const saved=await ledger();
  assert.equal((await ok('author','message?region='+from,reply)).seq,seq);
  assert.equal((await ok('author',route(from),form(caption))).seq,album);
  assert.equal(writes,5);
  for(const body of [{...reply,reply_part:0},{...reply,reply_to:one,reply_part:0},{...reply,reply_part:undefined}])
    assert.equal((await request('author','message?region='+from,body)).status,409);
  assert.deepEqual(await ledger(),saved);
  const rows=(await ok('reader','thread?id='+topic+'&region='+from)).messages;
  const linked=rows.filter(m=>m.seq===seq);
  assert.equal(linked.length,1);assert.equal(linked[0].reply_to,original);assert.equal(linked[0].reply_part,1);
  assert.equal(rows.find(m=>m.seq===album).reply_to,text);
  await ok('owner','chat/participants?region='+from,{topic_id:topic,member_id:'author',excluded:true});
  assert.equal((await request('author','message?region='+from,reply)).status,404);
  assert.equal((await request('author',route(from),form())).status,404);
  assert.equal(writes,5);
});

test('independent city branches still reject a cross-branch retry and cross-branch reply',async t=>{
  const {ok,request}=await fixture(t);
  const body={topic_id:'bar',token:uuid(),body:'Ветка'};
  const {seq}=await ok('author','message?region=kmv',body);
  assert.equal((await request('author','message?region=domodedovo',body)).status,409);
  assert.equal((await request('author','message?region=domodedovo',{...body,token:uuid(),reply_to:seq})).status,404);
});
