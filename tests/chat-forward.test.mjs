import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {database} from '../scripts/local-db.mjs';
import {localBucket} from '../scripts/local-bucket.mjs';
import {handleApi} from '../src/server/api.js';
import {expireJournalData} from '../src/server/journal-retention.js';
import {quickReactions,reactionNames,roomCaption} from '../src/topics.js';
import {pdfFile} from './media-samples.mjs';
import {registrationDetails,approveFixture} from './registration-fixture.mjs';

const kitchen='dept:brew:kitchen',bar='dept:brew:bar';
async function board(t){
  const folder=await mkdtemp(path.join(tmpdir(),'desk-forward-')),db=database();
  const env={DB:db,BUCKET:localBucket(folder),TEAM_OWNER_EMAIL:'owner@desk.test'};
  t.after(async()=>{db.close();await rm(folder,{recursive:true,force:true});});
  function request(id,route,body,extraHeaders={}){
    const headers={'oai-authenticated-user-id':id,'oai-authenticated-user-email':id+'@desk.test',...extraHeaders};
    if(body)headers.Origin='https://desk.test';
    if(body&&!(body instanceof FormData)){headers['Content-Type']='application/json';body=JSON.stringify(body);}
    return handleApi(new Request('https://desk.test/api/'+route,{headers,method:body?'POST':'GET',body}),env);
  }
  async function ok(...args){
    const res=await request(...args);assert.equal(res.status,200,await res.clone().text());return res.json();
  }
  for(const [id,role] of [['owner','barista'],['pastry','cook'],['barista','barista'],['waiting','cook']]){
    await ok(id,'format/choose',{...registrationDetails(id+'@desk.test'),format:'brew',role});
    if(id!=='waiting')await approveFixture(db,id);
  }
  await ok('owner','state');
  const message=(who,topic_id,body='Тест',more={})=>ok(who,'message',{token:crypto.randomUUID(),topic_id,body,...more});
  const payload=(seq,topic_id)=>({source:seq,topic_id,token:crypto.randomUUID()});
  const route='chat/forward?region=domodedovo';
  const targets=(who,seq)=>ok(who,'chat/forward-targets?source='+seq);
  const thread=(who,id,region='domodedovo')=>ok(who,'thread?'+new URLSearchParams({id,region}));
  const contents=pdfFile('Test shift');
  async function file(){
    const form=new FormData();
    form.set('message',JSON.stringify({token:crypto.randomUUID(),body:'Смена',material_id:'open-bar'}));
    form.set('file',new Blob([contents],{type:'application/pdf'}),'Смена.pdf');
    return ok('pastry','chat-file-message?topic='+encodeURIComponent(kitchen),form);
  }
  return {db,env,folder,request,ok,message,payload,route,targets,thread,file,contents};
}

test('direct photos and videos remain available to both participants without the sender and keep original bytes',async t=>{
  const {db,request,ok,thread,folder}=await board(t);
  const dm=await ok('pastry','direct',{person_id:'barista'});
  const photo=await readFile(new URL('../public/desk-favicon-32.png',import.meta.url));
  const video=await readFile(new URL('./fixtures/ios-camera-note.mp4',import.meta.url));
  for(const [name,type,bytes] of [['photo.png','image/png',photo],['video.mp4','video/mp4',video]]){
    const form=new FormData();
    form.set('message',JSON.stringify({token:crypto.randomUUID(),body:'Подпись',delivery:'media'}));
    form.set('file',new Blob([bytes],{type}),name);
    const route='chat-file-message?topic='+encodeURIComponent(dm.id);
    const sent=await ok('pastry',route,form);
    assert.deepEqual(await ok('pastry',route,form),sent);
    assert((await thread('barista',dm.id)).messages.some(m=>m.seq===sent.seq&&m.file_name===name&&!m.device_file));
    const file='chat-file?message='+sent.seq;
    for(const person of ['pastry','barista']){
      const original=await request(person,file);
      assert.equal(original.status,200);
      assert.deepEqual(Buffer.from(await original.arrayBuffer()),bytes);
      const preview=await request(person,file+'&view=1');
      assert.equal(preview.headers.get('content-type'),type);
      await preview.body.cancel();
    }
    assert.equal((await request('owner',file+'&view=1')).status,404);
    assert.equal((await request('waiting',file+'&view=1')).status,403);
    const range=await request('barista',file+'&view=1',null,{Range:'bytes=0-31'});
    assert.equal(range.status,206);
    assert.equal(range.headers.get('content-range'),'bytes 0-31/'+bytes.length);
    assert.deepEqual(Buffer.from(await range.arrayBuffer()),bytes.subarray(0,32));
    assert.equal((await request('barista',file+'&view=1',null,{Range:'bytes=99999999-'})).status,416);
    await ok('pastry','message/delete',{topic_id:dm.id,seq:sent.seq});
    assert.equal((await request('barista',file+'&view=1')).status,404);
    assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM chat_files WHERE message_seq=?').bind(sent.seq).first('n'),0);
    assert.equal((await readdir(path.join(folder,'chat'))).length,0);
  }
});

test('a writable group receives a standalone copy from a restricted group, including its material and file',async t=>{
  const {db,folder,request,ok,payload,route,targets,thread,file,contents}=await board(t);
  const original=await file();
  const choices=await targets('pastry',original.seq);
  assert(choices.some(g=>g.id==='handover'&&g.region==='domodedovo'));
  assert(!choices.some(g=>[kitchen,bar,'announcements','lead:brew:news'].includes(g.id)));
  const body=payload(original.seq,'handover');
  const [a,b]=await Promise.all([ok('pastry',route,body),ok('pastry',route,body)]);
  assert.deepEqual(a,b);assert.notEqual(a.seq,original.seq);
  const message=(await thread('barista','handover')).messages.find(m=>m.seq===a.seq);
  assert.equal(message.body,'Смена');assert.equal(message.file_name,'Смена.pdf');assert.equal(message.material_id,'open-bar');
  assert.equal(message.forwarded,true);assert.equal(message.author,'pastry');assert.equal(message.mentions,'[]');
  assert(!(await thread('barista','handover','kmv')).messages.some(m=>m.seq===a.seq));
  assert.equal((await request('barista','chat-file?message='+original.seq)).status,404);
  const url='chat-file?region=domodedovo&message='+a.seq;
  let download=await request('barista',url);assert.equal(download.status,200);assert.deepEqual(Buffer.from(await download.arrayBuffer()),contents);
  assert.equal((await readdir(path.join(folder,'chat'))).length,2);
  assert.equal(await db.prepare('SELECT count(*) n FROM voice_object_cleanup').first('n'),0);
  assert.equal((await request('pastry',route,{...body,topic_id:'service'})).status,409);
  const second=await ok('barista',route,payload(a.seq,bar));
  assert.equal((await thread('barista',bar)).messages.find(m=>m.seq===second.seq).body,'Смена');
  // Removing the original (including its stored bytes) cannot break the new group's attachment or its receipt.
  const key=await db.prepare('SELECT object_key FROM chat_files WHERE message_seq=?').bind(original.seq).first('object_key');
  await db.prepare('DELETE FROM messages WHERE seq=?').bind(original.seq).run();
  await rm(path.join(folder,key));
  assert.deepEqual(await ok('pastry',route,body),a);
  download=await request('barista',url);assert.deepEqual(Buffer.from(await download.arrayBuffer()),contents);
});

test('employee, source, destination, broadcast and moderation rules also apply to forwarded messages',async t=>{
  const {db,request,ok,message,payload,route,targets,thread}=await board(t);
  const out=await message('pastry',kitchen);
  assert.equal((await request('barista','chat/forward-targets?source='+out.seq)).status,404);
  assert.equal((await request('barista',route,payload(out.seq,'service'))).status,404);
  assert.equal((await request('pastry',route,payload(out.seq,bar))).status,404);
  assert.equal((await request('pastry',route,payload(out.seq,kitchen))).status,400);
  assert.equal((await request('waiting',route,payload(out.seq,'handover'))).status,403);
  const dm=await ok('pastry','direct',{person_id:'barista'});
  const dmMessage=await message('pastry',dm.id);
  assert.equal((await request('pastry',route,payload(dmMessage.seq,'handover'))).status,404);
  assert.equal((await request('pastry',route,payload(out.seq,dm.id))).status,400);
  assert.equal((await request('pastry',route,payload(out.seq,'announcements'))).status,403);
  assert.equal((await request('pastry',route,payload(out.seq,'lead:brew:news'))).status,404);
  assert((await targets('owner',out.seq)).some(g=>g.id==='lead:brew:news'));
  const published=await ok('owner',route,payload(out.seq,'lead:brew:news'));
  assert((await thread('barista','announcements')).messages.some(m=>m.seq===published.seq&&m.forwarded));
  await ok('owner','chat/moderation?region=domodedovo',{topic_id:'handover',member_id:'pastry',duration:'unlimited',version:0});
  assert(!(await targets('pastry',out.seq)).some(g=>g.id==='handover'&&g.region==='domodedovo'));
  assert.equal((await request('pastry',route,payload(out.seq,'handover'))).status,403);
  assert.equal(await db.prepare('SELECT count(*) n FROM messages WHERE topic_id=?').bind('handover').first('n'),0);
});

test('a membership change during file copying prevents delivery and cleans the unused copy',async t=>{
  const {db,env,folder,request,payload,route,file}=await board(t);
  const original=await file(),bucket=env.BUCKET;
  env.BUCKET={...bucket,async put(...args){
    const stored=await bucket.put(...args);
    await db.prepare("UPDATE members SET role='barista' WHERE id='pastry'").run();
    return stored;
  }};
  assert.equal((await request('pastry',route,payload(original.seq,'handover'))).status,403);
  assert.equal((await readdir(path.join(folder,'chat'))).length,1);
  assert.equal(await db.prepare("SELECT count(*) n FROM board_entries WHERE kind='chat-forward'").first('n'),0);
});

test('deleting an attachment revokes downloads and removes only its stored object',async t=>{
  const {db,folder,request,ok,file,thread}=await board(t);
  const original=await file();
  assert.equal((await request('pastry','chat-file?region=domodedovo&message='+original.seq)).status,404);
  assert.equal((await request('owner','chat-file?region=domodedovo&message='+original.seq)).status,404);
  for(const person of ['pastry','owner'])assert.equal((await request(person,'chat-file?region=kmv&message='+original.seq)).status,200);
  assert.equal((await request('barista','message/delete',{topic_id:kitchen,seq:original.seq})).status,404);
  const payload={topic_id:kitchen,seq:original.seq};
  assert.deepEqual(await ok('pastry','message/delete',payload),{seq:original.seq});
  assert.deepEqual(await ok('pastry','message/delete',payload),{seq:original.seq});
  assert.equal((await request('owner','chat-file?region=domodedovo&message='+original.seq)).status,404);
  assert(!(await thread('pastry',kitchen)).messages.some(message=>message.seq===original.seq));
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM chat_files WHERE message_seq=?').bind(original.seq).first('n'),0);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM voice_object_cleanup').first('n'),0);
  assert.equal((await readdir(path.join(folder,'chat'))).length,0);
});

test('reactions are idempotent per employee, aggregate across clients and follow message access and retention',async t=>{
  const {db,env,request,ok,message,thread,file}=await board(t);
  assert(quickReactions.every(emoji=>reactionNames.has(emoji)));
  const {seq}=await message('pastry','handover');
  const body=(emoji,topic_id='handover')=>({topic_id,seq,emoji});
  const route='message/reaction?region=kmv';
  const reaction=(person,emoji)=>ok(person,route,body(emoji));
  const page=async(person,path='thread?id=handover&region=kmv')=>(await ok(person,path)).messages.find(m=>m.seq===seq);
  const oldTag=(await request('barista','thread?id=handover&region=kmv')).headers.get('ETag');assert(oldTag);
  await Promise.all([reaction('barista','👍'),reaction('barista','👍'),reaction('pastry','👍')]);
  const combined=[{emoji:'👍',count:2,mine:true}];
  assert.deepEqual((await page('barista')).reactions,combined);
  assert.deepEqual((await page('owner','thread?id=handover&region=kmv&around='+seq)).reactions,[{...combined[0],mine:false}]);
  assert.deepEqual((await page('pastry','thread?id=handover&region=kmv&before='+(seq+1))).reactions,combined);
  assert.notEqual((await request('barista','thread?id=handover&region=kmv')).headers.get('ETag'),oldTag);
  await reaction('barista','❤️');
  assert.deepEqual((await page('barista')).reactions.filter(r=>r.mine),[{emoji:'❤️',count:1,mine:true}]);
  assert.deepEqual((await page('pastry')).reactions.filter(r=>r.mine),[{emoji:'👍',count:1,mine:true}]);
  for(let n=0;n<2;n++)assert.deepEqual((await reaction('barista',null)).reactions,[{emoji:'👍',count:1,mine:false}]);
  assert.equal((await reaction('pastry','🧑🏽‍🚀')).reactions.find(item=>item.mine).emoji,'🧑🏽‍🚀');
  for(const emoji of ['👎','🙅‍♂️','❌','✅']){
    await reaction('pastry',emoji);await reaction('pastry',emoji);
    assert.deepEqual((await page('pastry')).reactions.filter(r=>r.mine),[{emoji,count:1,mine:true}]);
  }
  await reaction('pastry','👍');
  for(const emoji of ['text','😀😀',42,undefined])assert.equal((await request('pastry',route,body(emoji))).status,400);
  assert.equal((await request('waiting',route,body('👍'))).status,403);
  assert.equal((await request('barista','message/reaction?region=domodedovo',body('👍'))).status,404);
  assert.equal((await request('barista',route,body('👍','service'))).status,404);
  await ok('owner','chat/moderation?region=kmv',{topic_id:'handover',member_id:'barista',duration:'unlimited',version:0});
  assert.equal((await request('barista',route,body('😂'))).status,403);
  const attachment=await file();
  const attached={topic_id:kitchen,seq:attachment.seq,emoji:'🔥'};
  assert.equal((await request('barista',route,attached)).status,404);
  assert.equal((await ok('pastry',route,attached)).reactions[0].mine,true);
  await ok('pastry','message/delete',{topic_id:kitchen,seq:attachment.seq});
  assert(!await db.prepare("SELECT id FROM board_entries WHERE kind='chat-reaction' AND branch=?").bind(String(attachment.seq)).first());
  await db.prepare('UPDATE messages SET created_at=1 WHERE seq=?').bind(seq).run();
  await expireJournalData(env);
  assert(!await db.prepare("SELECT id FROM board_entries WHERE kind='chat-reaction'").first());
  assert.equal((await request('pastry',route,body('👍'))).status,404);
  assert(!(await thread('pastry','handover','kmv')).messages.some(m=>m.seq===seq));
});

test('direct chats, private groups and nested topics share reaction behavior only among participants; mirrored news shares one count',async t=>{
  const {db,request,ok,message,thread}=await board(t);
  const dm=await ok('pastry','direct',{person_id:'barista'});
  const group=await ok('pastry','direct/group',{id:crypto.randomUUID(),title:'Тестовая группа',members:['barista']});
  const child=await ok('barista','group-topic',{id:crypto.randomUUID(),parent_id:group.id,title:'Тестовая тема',emoji:'📋'});
  const route='message/reaction?region=kmv',markers=[];
  for(const room of [dm,group,child]){
    const {seq}=await message('pastry',room.id);
    const input={seq,topic_id:room.id,emoji:'👏'};
    assert.deepEqual((await ok('barista',route,input)).reactions,[{emoji:'👏',count:1,mine:true}]);
    assert.equal((await request('owner',route,input)).status,404);
    assert.deepEqual((await thread('pastry',room.id)).messages.find(m=>m.seq===seq).reactions,[{emoji:'👏',count:1,mine:false}]);
    markers.push(seq);
  }
  const removal=await ok('pastry','topic/removal?id='+group.id);
  await ok('pastry','topic/remove?region=kmv',{id:group.id,confirm:group.id,through_seq:removal.through_seq});
  const remaining=await db.prepare("SELECT branch FROM board_entries WHERE kind='chat-reaction'").all();
  assert.deepEqual(remaining.results.map(r=>Number(r.branch)),[markers[0]]);
  const news=await message('owner','lead:brew:news');
  const item={seq:news.seq,topic_id:'announcements',emoji:'🎉'};
  await ok('barista',route,item);
  await ok('owner',route,{...item,topic_id:'lead:brew:news'});
  for(const id of ['announcements','lead:brew:news']){
    assert.deepEqual((await thread('owner',id)).messages.find(m=>m.seq===news.seq).reactions,[{emoji:'🎉',count:2,mine:true}]);
  }
  assert.equal((await request('barista',route,{...item,topic_id:'lead:brew:news'})).status,404);
  assert.equal((await request('barista','message',{token:crypto.randomUUID(),topic_id:'announcements',body:'Тест'})).status,403);
});

test('removing an account or cleaning a retired message preserves other employees’ reactions',async t=>{
  const {db,env,ok,message,thread}=await board(t);
  const a=await message('owner','handover'),b=await message('owner','handover');
  const body=(seq,emoji)=>({topic_id:'handover',seq,emoji});
  await ok('barista','message/reaction',body(a.seq,'👍'));
  await ok('pastry','message/reaction',body(a.seq,'❤️'));
  await ok('barista','message/reaction',body(b.seq,'👏'));
  // An older server taking a message offline does not know about newer metadata.
  await db.prepare('DELETE FROM messages WHERE seq=?').bind(b.seq).run();
  await expireJournalData(env);
  assert(!await db.prepare("SELECT id FROM board_entries WHERE kind='chat-reaction' AND branch=?").bind(String(b.seq)).first());
  await ok('owner','account/delete',{id:'barista',confirm:true});
  assert.deepEqual((await thread('owner','handover','kmv')).messages.find(m=>m.seq===a.seq).reactions,[{emoji:'❤️',count:1,mine:false},{emoji:'👍',count:1,mine:false}]);
});

test('selected album frame survives reply, single forwarding, ZIP and retry without widening access',async t=>{
  const {request,ok,thread,payload,message}=await board(t);
  const bytes=await readFile(new URL('../public/desk-favicon-32.png',import.meta.url));
  const form=new FormData();
  form.set('message',JSON.stringify({token:crypto.randomUUID(),body:'Подпись'}));
  for(let i=0;i<3;i++)form.append('file',new Blob([bytes],{type:'image/png'}),i+'.png');
  const {seq}=await ok('pastry','chat-file-message?topic='+encodeURIComponent(kitchen),form);
  const download='chat-file?message='+seq+'&album=1';
  const zip=await request('pastry',download);assert.equal(zip.status,200);
  const {unzipSync}=await import('fflate');
  const files=unzipSync(new Uint8Array(await zip.arrayBuffer()));
  assert.deepEqual(Object.keys(files),['01-photo.png','02-photo.png','03-photo.png']);
  assert(Object.values(files).every(data=>bytes.equals(data)));
  assert.equal((await request('barista',download)).status,404);
  assert.equal((await request('owner',download+'&part=1')).status,400);
  for(const part of [0,2]){
    const reply=await message('owner',kitchen,'Ответ',{reply_to:seq,reply_part:part});
    const quote=(await thread('owner',kitchen,'kmv')).messages.find(m=>m.seq===reply.seq);
    assert.equal(quote.reply_part,part);assert.equal(quote.reply_quote,'Фото '+(part+1)+' из 3');
    const body={...payload(seq,bar),part},saved=await ok('owner','chat/forward',body);
    assert.deepEqual(await ok('owner','chat/forward',body),saved);
    assert.equal((await request('owner','chat/forward',{...body,part:1})).status,409);
    const copy=(await thread('owner',bar,'kmv')).messages.find(m=>m.seq===saved.seq);
    assert.equal(copy.body,'');assert.equal(copy.file_name,part+'.png');assert.equal(copy.album,undefined);
    assert.equal(copy.forwarded_photo,quote.reply_quote);
  }
  assert.equal((await request('owner','chat/forward',{...payload(seq,bar),part:3})).status,400);
});

test('open room text, files, replies and receipts cross formats once, with city, department and membership guards intact',async t=>{
  const {db,request,ok,contents}=await board(t);
  await db.prepare("UPDATE members SET home_format='fest',active_format='fest' WHERE id='barista'").run();
  const post=async(who,topic)=>{
    const form=new FormData();
    form.set('message',JSON.stringify({token:crypto.randomUUID(),body:'Смена'}));
    form.set('file',new Blob([contents],{type:'application/pdf'}),'Смена.pdf');
    return ok(who,'chat-file-message?region=kmv&topic='+encodeURIComponent(topic),form);
  };
  const shared='handover',thread=(who,region='kmv')=>ok(who,'thread?region='+region+'&id='+shared);
  const a=await post('pastry',shared),b=await post('barista',shared);
  for(const who of ['pastry','barista']){
    assert.deepEqual((await thread(who)).messages.map(m=>m.seq),[a.seq,b.seq]);
    assert.deepEqual((await thread(who,'domodedovo')).messages,[]);
    const file=await request(who,'chat-file?message='+(who==='pastry'?b.seq:a.seq));
    assert.equal(file.status,200);assert.deepEqual(Buffer.from(await file.arrayBuffer()),Buffer.from(contents));
    await ok(who,'read?region=kmv',{topic_id:shared,seq:b.seq});
    assert.equal((await ok(who,'state?chat=1&region=kmv')).topics.find(x=>x.id===shared).unread,0);
  }
  for(const format of ['fest','brew']){
    await ok('owner','format/switch',{format});
    assert.deepEqual((await thread('owner')).messages.map(m=>m.seq),[a.seq,b.seq]);
  }
  const closed=await post('pastry',kitchen);
  assert.equal((await request('barista','chat-file?message='+closed.seq)).status,404);
  assert.equal((await request('barista','thread?id='+bar)).status,200);
  await ok('owner','chat/participants',{topic_id:shared,member_id:'barista',excluded:true});
  assert.equal((await request('barista','chat-file?message='+a.seq)).status,404);
});

test('both kitchen rooms retain distinct searchable histories and forwarding choices in each city',async t=>{
  const {request,ok,thread,payload,targets}=await board(t);
  const own='okta-cooks',rooms=[own,kitchen],regions=['kmv','domodedovo'];
  const labels=['Окта повара · Отдельный чат кухни','Окта повара · Рабочая группа кухни'];
  const form=new FormData(),pictures=[];
  form.set('message',JSON.stringify({token:crypto.randomUUID(),body:'Альбом'}));
  for(const filename of ['desk-favicon-32.png','app-180.png']){
    const bytes=await readFile(new URL('../public/'+filename,import.meta.url));
    pictures.push(bytes);
    form.append('file',new Blob([bytes],{type:'image/png'}),'file.png');
  }
  const {seq}=await ok('pastry','chat-file-message?topic=handover&region=kmv',form);
  const choices=async who=>(await targets(who,seq)).filter(r=>rooms.includes(r.id));
  const options=await choices('pastry');
  assert.equal(options.length,4);
  for(const r of options.reverse()){
    assert.equal(r.title,'Окта повара');
    assert.equal(roomCaption(r),labels[rooms.indexOf(r.id)]);
  }
  assert.equal(new Set(options.map(r=>roomCaption(r)+r.region)).size,4);
  assert.deepEqual(await choices('barista'),[]);
  assert.equal(roomCaption({id:'another',title:'Окта повара'}),'Окта повара');
  const search=async(who,q,region)=>ok(who,'chat/search?'+new URLSearchParams({q,region}));
  for(const region of regions){
    for(const topic_id of rooms){
      await ok('pastry','message?region='+region,{token:crypto.randomUUID(),topic_id,body:'Образец '+region+' '+rooms.indexOf(topic_id)});
    }
    const names=(await search('pastry','Окта повара',region)).topics;
    const items=(await search('pastry','Образец',region)).items;
    for(const matches of [names,items]){
      assert.deepEqual(matches.map(roomCaption).sort(),labels.slice().sort());
      assert.deepEqual(matches.map(r=>r.topic_id).sort(),rooms.slice().sort());
    }
    assert.deepEqual((await search('barista','Окта повара',region)).topics,[]);
    assert.deepEqual((await search('barista','Образец',region)).items,[]);
  }
  const forward=(topic,part)=>ok('pastry','chat/forward?region=kmv',{...payload(seq,topic),part});
  const single=await forward(kitchen,1),both=await forward(own);
  for(const region of regions){
    for(const id of rooms){
      const [first,...more]=(await thread('pastry',id,region)).messages;
      assert.equal(first.body,'Образец '+region+' '+rooms.indexOf(id));
      if(region==='domodedovo'){assert.deepEqual(more,[]);continue;}
      assert.deepEqual(more.map(r=>r.seq),[id===kitchen?single.seq:both.seq]);
      assert.equal(more[0].album?.length,id===kitchen?undefined:2);
      const saved=await request('pastry','chat-file?region=kmv&message='+more[0].seq);
      assert.equal(saved.status,200);
      assert.deepEqual(Buffer.from(await saved.arrayBuffer()),pictures[id===kitchen?1:0]);
    }
  }
  const old=payload(seq,own);
  await ok('owner','chat/participants',{topic_id:own,member_id:'pastry',excluded:true});
  assert.equal((await request('pastry','chat/forward?region=kmv',old)).status,404);
  assert.deepEqual((await choices('pastry')).map(r=>r.id),[kitchen,kitchen]);
  assert.deepEqual((await search('pastry','Окта повара','kmv')).topics.map(roomCaption),[labels[1]]);
  assert.deepEqual((await search('pastry','Образец','kmv')).items.map(roomCaption),[labels[1]]);
});

test('private group self-leave drops a pending forward, revokes original bytes and preserves already forwarded copy',async t=>{
  const {request,ok,contents,env,route,db,payload}=await board(t);
  const {id}=await ok('owner','direct/group',{id:crypto.randomUUID(),title:'Пример',members:['pastry']});
  const child=(await ok('pastry','group-topic',{id:crypto.randomUUID(),parent_id:id,title:'Вопросы',emoji:'📋'})).id;
  const form=new FormData();
  form.set('message',JSON.stringify({token:crypto.randomUUID(),body:'Пример'}));
  form.set('file',new Blob([contents],{type:'application/pdf'}),'Пример.pdf');
  const source=await ok('owner','chat-file-message?topic='+encodeURIComponent(child),form);
  const fetchBytes=async (actor,seq)=>request(actor,'chat-file?region=domodedovo&message='+seq);
  assert.equal((await fetchBytes('pastry',source.seq)).status,200);
  const copy=await ok('pastry',route,payload(source.seq,'handover'));
  const bucket=env.BUCKET;
  env.BUCKET={...bucket,async put(...args){
    const stored=await bucket.put(...args);
    await ok('pastry','direct/group-member',{id,target:'pastry',operation:'leave',version:''});
    return stored;
  }};
  const delayed=await request('pastry',route,payload(source.seq,'handover'));
  assert.equal(delayed.status,403);
  assert.equal((await fetchBytes('pastry',source.seq)).status,404);
  assert.deepEqual(Buffer.from(await (await fetchBytes('owner',source.seq)).arrayBuffer()),Buffer.from(contents));
  assert.deepEqual(Buffer.from(await (await fetchBytes('pastry',copy.seq)).arrayBuffer()),Buffer.from(contents));
  assert.equal(await db.prepare("SELECT COUNT(*) n FROM board_entries WHERE kind='chat-forward'").first('n'),1);
});
