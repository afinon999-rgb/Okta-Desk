import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {database} from '../scripts/local-db.mjs';
import {localBucket} from '../scripts/local-bucket.mjs';
import {handleApi} from '../src/server/api.js';
import {pdfFile} from './media-samples.mjs';
import {registrationDetails,approveFixture} from './registration-fixture.mjs';

const kitchen='dept:brew:kitchen',bar='dept:brew:bar';
async function board(t){
  const folder=await mkdtemp(path.join(tmpdir(),'desk-forward-')),db=database();
  const env={DB:db,BUCKET:localBucket(folder),TEAM_OWNER_EMAIL:'owner@desk.test'};
  t.after(async()=>{db.close();await rm(folder,{recursive:true,force:true});});
  function request(id,route,body){
    const headers={'oai-authenticated-user-id':id,'oai-authenticated-user-email':id+'@desk.test'};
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
