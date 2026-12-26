import test from 'node:test';
import assert from 'node:assert/strict';
import {access,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {database} from '../scripts/local-db.mjs';
import {localBucket} from '../scripts/local-bucket.mjs';
import {handleApi} from '../src/server/api.js';
import {sweepVoiceObjects} from '../src/server/voice-cleanup.js';
import {voiceByteLimit} from '../src/voice-notes.js';
import {registrationDetails,approveFixture} from './registration-fixture.mjs';

const mp4=await readFile(new URL('./fixtures/voice-fragmented.mp4',import.meta.url));
const opus=await readFile(new URL('./fixtures/voice-chromium.webm',import.meta.url));
async function fixture(t){
  const folder=await mkdtemp(path.join(os.tmpdir(),'desk-voice-')),db=database();
  const env={DB:db,BUCKET:localBucket(folder),TEAM_OWNER_EMAIL:'owner@desk.test'};
  t.after(async()=>{db.close();await rm(folder,{recursive:true,force:true});});
  async function request(who,route,body,extra={},method){
    const headers=new Headers(extra);
    if(who){headers.set('oai-authenticated-user-id',who);headers.set('oai-authenticated-user-email',who+'@desk.test');}
    if(body!==undefined&&!(body instanceof FormData)){headers.set('Content-Type','application/json');body=JSON.stringify(body);}
    return handleApi(new Request('https://desk.test/api/'+route,{headers,body,method:method||(body===undefined?'GET':'POST')}),env);
  }
  async function ok(...args){
    const response=await request(...args);assert.equal(response.status,200,await response.clone().text());return response.json();
  }
  for(const id of ['owner','alice','ben','peer','pending']){
    await ok(id,'format/choose',{...registrationDetails(id+'@desk.test'),format:'brew',role:'barista'});
    if(id!=='pending')await approveFixture(db,id);
  }
  await ok('owner','state');
  const dm=(await ok('alice','direct',{person_id:'ben'})).id;
  function form({token=crypto.randomUUID(),file=mp4,mime='audio/mp4',duration='305'}={}){
    const body=new FormData();
    body.set('file',new Blob([file],{type:mime}),'voice');body.set('token',token);body.set('duration_ms',duration);return body;
  }
  const send=(who,room,options,headers)=>request(who,'voice-message?topic='+encodeURIComponent(room),form(options),headers);
  return {db,folder,env,dm,request,ok,send,form};
}
test('only participants send or play voice, seek byte ranges and see limited metadata; duplicate tokens deliver one message',async t=>{
  const {db,folder,env,dm,request,ok,send}=await fixture(t),token=crypto.randomUUID();
  const calls=await Promise.all([send('alice',dm,{token}),send('alice',dm,{token})]);
  const sent=await Promise.all(calls.map(async r=>{assert.equal(r.status,200,await r.clone().text());return r.json();}));
  assert.deepEqual(sent[0],sent[1]);
  const {seq}=sent[0],url='voice-note?message='+seq;
  assert.equal((await readdir(path.join(folder,'chat'))).length,1);
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM voice_object_cleanup').first('n'),0);
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM message_mentions WHERE message_seq=?').bind(seq).first('n'),1);
  assert.equal((await send('alice',dm,{token,duration:'500'})).status,409);
  assert.equal((await request('alice','message',{token,topic_id:dm,body:'Голосовое сообщение'})).status,409);
  assert.equal((await send('alice',dm,{file:opus,mime:'audio/webm;codecs=opus'})).status,200);
  for(const user of ['alice','ben']){
    const row=(await ok(user,'thread?id='+dm+'&around='+seq)).messages.find(r=>r.seq===seq);
    assert.deepEqual(row.voice_note,{mime:'audio/mp4',duration_ms:305,size:mp4.length});
    assert(!JSON.stringify(row).includes('object_key'));assert(!JSON.stringify(row).includes('etag'));
    const response=await request(user,url);assert.equal(response.status,200);assert.equal(response.headers.get('content-type'),'audio/mp4');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),mp4);
    const chunk=await request(user,url,undefined,{Range:'bytes=4-15'});assert.equal(chunk.status,206);
    assert.equal(chunk.headers.get('content-range'),'bytes 4-15/'+mp4.length);
    assert.deepEqual(Buffer.from(await chunk.arrayBuffer()),mp4.subarray(4,16));
    const head=await request(user,url,undefined,{},'HEAD');assert.equal(head.headers.get('content-length'),String(mp4.length));assert.equal(await head.text(),'');
    assert.equal((await request(user,url,undefined,{Range:'bytes=999999999-'})).status,416);
  }
  for(const user of ['owner','peer']){assert.equal((await request(user,url)).status,404);assert.equal((await send(user,dm)).status,404);}
  assert.equal((await request(null,url)).status,401);assert.equal((await request('pending',url)).status,403);
  assert.equal((await send('owner','lead:brew')).status,403);assert.equal((await send('alice','bar')).status,403);
  assert.equal((await send('alice',dm,{}, {'X-Okta-Account':'ben'})).status,409);
  assert.equal((await send('alice',dm,{}, {Origin:'https://other.test'})).status,403);
  for(const invalid of [{file:Buffer.from('test'),mime:'audio/mp4'},{file:mp4,mime:'audio/webm'},{duration:'120001'}])
    assert([400,415].includes((await send('alice',dm,invalid)).status));
  assert.equal((await send('alice',dm,{}, {'Content-Length':String(voiceByteLimit+131072)})).status,413);
  const record=await db.prepare('SELECT * FROM direct_voice_notes WHERE message_seq=?').bind(seq).first();
  await env.BUCKET.put(record.object_key,mp4);
  assert.equal((await request('ben',url)).status,409);
  await db.prepare("UPDATE staff_registration SET approval_status='declined' WHERE member_id='ben'").run();
  assert.equal((await request('ben',url)).status,403);assert.equal((await send('alice',dm)).status,403);
});
test('account archive preserves voice history; later message deletion retries failed object cleanup',async t=>{
  const {db,folder,env,dm,request,ok,send}=await fixture(t);
  const mine=await (await send('alice',dm)).json();const peer=await (await send('ben',dm)).json();
  const draft=crypto.randomUUID();
  await db.prepare('INSERT INTO scheduled_direct_messages(id,topic_id,author,body,due_at,created_at) VALUES(?,?,?,?,?,?)')
    .bind(draft,dm,'ben','Сообщение',Date.now()+60000,Date.now()).run();
  const original=env.BUCKET.delete;env.BUCKET.delete=async()=>{throw Error('Temporary outage');};
  await ok('owner','account/delete',{id:'alice',confirm:true},{Origin:'https://desk.test'});
  assert.equal((await request('ben','voice-note?message='+mine.seq)).status,200);
  await db.prepare('DELETE FROM messages WHERE seq=?').bind(mine.seq).run();
  await assert.rejects(sweepVoiceObjects(env),/Temporary outage/);
  const retained=await request('ben','voice-note?message='+peer.seq);
  assert.equal(retained.status,200);assert.deepEqual(Buffer.from(await retained.arrayBuffer()),mp4);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM scheduled_direct_messages WHERE id=?').bind(draft).first('n'),0);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM voice_object_cleanup').first('n'),1);
  env.BUCKET.delete=original;await sweepVoiceObjects(env);
  assert.equal((await readdir(path.join(folder,'chat'))).length,1);
  await db.prepare('DELETE FROM messages WHERE seq=?').bind(peer.seq).run();
  await sweepVoiceObjects(env);assert.equal((await readdir(path.join(folder,'chat'))).length,0);
});
test('REG.RU restores only complete original voice bytes and pins playback to the verified destination object',async t=>{
  const {db,folder,dm,send}=await fixture(t);
  const {seq}=await (await send('alice',dm)).json();
  const record=await db.prepare('SELECT * FROM direct_voice_notes WHERE message_seq=?').bind(seq).first();
  const base=await mkdtemp(path.join(os.tmpdir(),'desk-voice-backup-'));
  t.after(()=>rm(base,{recursive:true,force:true}));
  const source=path.join(base,'source.sqlite'),target=path.join(base,'ready');
  await db.prepare('VACUUM INTO ?').bind(source).run();
  const originalBackup=await readFile(source),objectPath=path.join(folder,record.object_key);
  const restore=()=>spawnSync('python3',['deploy/reg-ru/restore.py',source,folder,target],{encoding:'utf8'});
  await rm(objectPath);assert.notEqual(restore().status,0);await assert.rejects(access(target));
  const corrupt=Buffer.from(mp4);corrupt[100]^=1;
  await writeFile(objectPath,corrupt);assert.notEqual(restore().status,0);await assert.rejects(access(target));
  await writeFile(objectPath,mp4);const restored=restore();assert.equal(restored.status,0,restored.stderr);
  assert.deepEqual(await readFile(source),originalBackup);
  const copy=database(path.join(target,'desk.sqlite'));t.after(()=>copy.close());
  const env={DB:copy,BUCKET:localBucket(path.join(target,'objects')),TEAM_OWNER_EMAIL:'owner@desk.test'};
  const pinned=await copy.prepare('SELECT object_version,etag FROM direct_voice_notes WHERE message_seq=?').bind(seq).first();
  const head=await env.BUCKET.head(record.object_key);
  assert.equal(pinned.object_version,head.version);assert.equal(pinned.etag,head.etag);
  assert.notEqual(pinned.object_version,record.object_version);
  const play=await handleApi(new Request('https://desk.test/api/voice-note?message='+seq,
    {headers:{'oai-authenticated-user-id':'ben','oai-authenticated-user-email':'ben@desk.test',range:'bytes=8-23'}}),env);
  assert.equal(play.status,206);assert.deepEqual(Buffer.from(await play.arrayBuffer()),mp4.subarray(8,24));
  await copy.prepare('DELETE FROM messages WHERE seq=?').bind(seq).run();await sweepVoiceObjects(env);
  assert.equal(await env.BUCKET.head(record.object_key),null);
});
test('a change to recipient approval or sender restrictions during object upload prevents message creation',async t=>{
  const {db,env,dm,folder,send}=await fixture(t);
  const put=env.BUCKET.put;
  env.BUCKET.put=async(...args)=>{
    await db.prepare("UPDATE staff_registration SET approval_status='declined' WHERE member_id='ben'").run();
    return put(...args);
  };
  assert.equal((await send('alice',dm)).status,403);
  assert.equal((await readdir(path.join(folder,'chat'))).length,0);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM messages WHERE topic_id=?').bind(dm).first('n'),0);
  await db.prepare("UPDATE staff_registration SET approval_status='approved' WHERE member_id='ben'").run();
  env.BUCKET.put=async(...args)=>{
    await db.prepare("INSERT INTO chat_mutes(topic_id,region,member_id,until,moderator_id,version) VALUES(?,'global','alice',NULL,'owner',1)").bind(dm).run();
    return put(...args);
  };
  assert.equal((await send('alice',dm)).status,403);
  assert.equal((await readdir(path.join(folder,'chat'))).length,0);
});
test('a slow object write that outlives its reservation remains collectable after an overlapping sweep',async t=>{
  const {db,env,dm,send,folder}=await fixture(t);
  const put=env.BUCKET.put,remove=env.BUCKET.delete;
  const deleted=Promise.withResolvers(),release=Promise.withResolvers();
  let firstSweep;
  env.BUCKET.put=async(key,...args)=>{
    await db.prepare('UPDATE voice_object_cleanup SET collect_after=1 WHERE object_key=?').bind(key).run();
    env.BUCKET.delete=async keys=>{await remove(keys);deleted.resolve();await release.promise;};
    firstSweep=sweepVoiceObjects(env);await deleted.promise;
    env.BUCKET.delete=async()=>{throw Error('Storage temporarily offline');};
    return put(key,...args);
  };
  try{assert.equal((await send('alice',dm)).status,403);}finally{release.resolve();await firstSweep;}
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM direct_voice_notes').first('n'),0);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM voice_object_cleanup WHERE collect_after=0').first('n'),1);
  env.BUCKET.delete=remove;await sweepVoiceObjects(env);
  assert.equal((await readdir(path.join(folder,'chat'))).length,0);
});

test('deleting a voice message revokes playback for both participants and collects its bytes',async t=>{
  const {db,folder,dm,request,ok,send}=await fixture(t);
  const sent=await (await send('alice',dm)).json(),url='voice-note?message='+sent.seq;
  assert.equal((await request('ben',url)).status,200);
  assert.equal((await request('ben','message/delete',{topic_id:dm,seq:sent.seq})).status,403);
  const payload={topic_id:dm,seq:sent.seq};
  assert.deepEqual(await ok('alice','message/delete',payload),{seq:sent.seq});
  assert.deepEqual(await ok('alice','message/delete',payload),{seq:sent.seq});
  assert.equal((await request('ben',url)).status,404);
  assert(!(await ok('ben','thread?id='+dm)).messages.some(message=>message.seq===sent.seq));
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM direct_voice_notes WHERE message_seq=?').bind(sent.seq).first('n'),0);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM message_mentions WHERE message_seq=?').bind(sent.seq).first('n'),0);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM voice_object_cleanup').first('n'),0);
  assert.equal((await readdir(path.join(folder,'chat'))).length,0);
});

test('a short Chromium camera MP4 is delivered intact to the other participant',async t=>{
  const {dm,request,form}=await fixture(t);
  const bytes=await readFile(new URL('./fixtures/short-chromium-camera.mp4',import.meta.url));
  const body=form({file:bytes,mime:'video/mp4',name:'video-note.mp4',duration:'1312',token:crypto.randomUUID()});
  const sent=await request('alice','video-message?topic='+encodeURIComponent(dm),body);
  assert.equal(sent.status,200,await sent.clone().text());
  const reply=await request('ben','video-note?message='+(await sent.json()).seq);
  assert.equal(reply.status,200);
  assert.deepEqual(Buffer.from(await reply.arrayBuffer()),bytes);
});

test('private video notes keep circular metadata, permit ranged playback and release uncommitted objects',async t=>{
  const {db,dm,env,folder,request,ok,form}=await fixture(t);
  const bytes=await readFile(new URL('./fixtures/blue-frame.mp4',import.meta.url));
  const token=crypto.randomUUID();
  const post=(user,room,overrides={})=>request(user,'video-message?topic='+encodeURIComponent(room),
    form({file:bytes,mime:'video/mp4',duration:'1000',token,...overrides}));
  const [a,b]=await Promise.all([post('alice',dm),post('alice',dm)]);
  assert.equal(a.status,200,await a.clone().text());assert.equal(b.status,200,await b.clone().text());
  const sent=await a.json();assert.deepEqual(sent,await b.json());
  const {seq}=sent,url='video-note?message='+seq;
  assert.equal((await readdir(path.join(folder,'chat'))).length,1);
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM voice_object_cleanup').first('n'),0);
  assert.equal((await post('alice',dm,{duration:'222'})).status,409);
  assert.equal((await post('peer',dm)).status,404);
  for(const user of ['owner','peer','pending',null])assert.notEqual((await request(user,url)).status,200);
  for(const user of ['alice','ben']){
    const row=(await ok(user,'thread?id='+dm+'&around='+seq)).messages.find(r=>r.seq===seq);
    assert.deepEqual(row.video_note,{mime:'video/mp4',duration_ms:1000,size:bytes.length});
    assert.equal(row.body,'Видеокружок');
    assert(!JSON.stringify(row).includes('object_key'));assert(!JSON.stringify(row).includes('etag'));
    const res=await request(user,url);assert.equal(res.status,200);assert.equal(res.headers.get('Content-Type'),'video/mp4');
    assert.equal(res.headers.get('Cache-Control'),'private, no-store');assert.deepEqual(Buffer.from(await res.arrayBuffer()),bytes);
    const part=await request(user,url,undefined,{Range:'bytes=5-22'});assert.equal(part.status,206);assert.deepEqual(Buffer.from(await part.arrayBuffer()),bytes.subarray(5,23));
    assert.equal((await request(user,url,undefined,{Range:'bytes=9000000-'})).status,416);
    const head=await request(user,url,undefined,{},'HEAD');assert.equal(head.status,200);assert.equal(await head.text(),'');
  }
  assert.equal((await post('alice',dm,{duration:'120001'})).status,400);
  assert.equal((await post('alice',dm,{mime:'audio/mp4'})).status,415);
  assert.equal((await post('alice',dm,{file:mp4})).status,415);
  const webm=await readFile(new URL('./fixtures/round-stream.webm',import.meta.url));
  const other=await post('ben',dm,{token:crypto.randomUUID(),file:webm,mime:'video/webm',duration:'1400'});
  assert.equal(other.status,200,await other.clone().text());
  await ok('ben','message/delete',{topic_id:dm,seq:(await other.json()).seq});
  const long=Buffer.from(bytes);const index=long.indexOf('mvhd')+4;
  long.writeUInt32BE(125000,index+16);
  assert.equal((await post('alice',dm,{file:long})).status,413);
  const group=(await ok('alice','direct/group',{id:crypto.randomUUID(),title:'Тестовая группа',members:['ben','peer']})).id;
  assert.notEqual((await post('alice',group)).status,200);
  await ok('alice','message/delete',{topic_id:dm,seq});
  assert.equal((await request('ben',url)).status,404);
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM board_entries WHERE kind='direct-video'").first('n'),0);
  assert.equal((await readdir(path.join(folder,'chat'))).length,0);
});

test('large private video stays inside its conversation, supports retry and range playback, then releases its object',async t=>{
  const {db,dm,env,request,ok,form}=await fixture(t);
  const clip=await readFile(new URL('./fixtures/blue-frame.mp4',import.meta.url));
  const padding=Buffer.alloc(16*1024*1024);padding.writeUInt32BE(padding.length);padding.write('free',4);
  const bytes=Buffer.concat([clip,padding]),token=crypto.randomUUID();
  const post=()=>request('alice','video-message?topic='+encodeURIComponent(dm),form({token,file:bytes,mime:'video/mp4',name:'video-note.mp4',duration:'1000'}));
  const result=await post();assert.equal(result.status,200,await result.clone().text());const {seq}=await result.json();
  assert.equal((await (await post()).json()).seq,seq);
  const upload=await db.prepare("SELECT id,object_key FROM board_uploads WHERE entry_id='direct-video:'||?").bind(token).first();
  assert(upload);await sweepVoiceObjects(env);
  assert.equal((await env.BUCKET.head(upload.object_key)).size,bytes.length);
  const thread=await ok('ben','thread?id='+dm);assert.equal(thread.messages.find(m=>m.seq===seq).video_note.size,bytes.length);
  const route='video-note?message='+seq;
  assert.equal((await request('peer',route)).status,404);
  assert.equal((await request('owner','attachment?id='+upload.id)).status,404);
  const range=await request('ben',route,undefined,{Range:'bytes=0-31'});assert.equal(range.status,206);
  assert.deepEqual(Buffer.from(await range.arrayBuffer()),bytes.subarray(0,32));
  await ok('alice','message/delete',{topic_id:dm,seq});await sweepVoiceObjects(env);
  assert.equal(await env.BUCKET.head(upload.object_key),null);
  assert.equal((await request('ben',route)).status,404);
});

test('support 113 iOS camera MP4 and declared MOV preserve verified bytes and reject corrupt containers',async t=>{
  const {dm,request,form}=await fixture(t);
  const bytes=await readFile(new URL('./fixtures/ios-camera-note.mp4',import.meta.url));
  for(const mime of ['video/mp4','video/quicktime']){
    const container=mime==='video/mp4'?bytes:await readFile(new URL('./fixtures/ios-camera-note.mov',import.meta.url));
    const sent=await request('alice','video-message?topic='+encodeURIComponent(dm),form({file:container,mime,duration:'1000',token:crypto.randomUUID()}));
    assert.equal(sent.status,200,await sent.clone().text());
    const reply=await request('ben','video-note?message='+(await sent.json()).seq);
    assert.equal(reply.headers.get('Content-Type'),mime);assert.deepEqual(Buffer.from(await reply.arrayBuffer()),container);
  }
  const broken=Buffer.from(bytes);broken.writeUInt32BE(0x7fffffff,0);
  const sent=await request('alice','video-message?topic='+encodeURIComponent(dm),form({file:broken,mime:'video/quicktime',duration:'1000',token:crypto.randomUUID()}));
  assert.equal(sent.status,415);
});
