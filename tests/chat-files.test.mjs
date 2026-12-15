import {pdfFile} from './media-samples.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {database} from '../scripts/local-db.mjs';
import {localBucket} from '../scripts/local-bucket.mjs';
import {handleApi} from '../src/server/api.js';
import {registrationDetails,approveFixture} from './registration-fixture.mjs';

test('file sends are atomic and retryable; downloads follow current thread membership, region and approval',async t=>{
  const folder=await mkdtemp(path.join(tmpdir(),'desk-chat-'));
  const db=database(),env={DB:db,BUCKET:localBucket(folder),TEAM_OWNER_EMAIL:'owner@desk.test'};
  t.after(async()=>{db.close();await rm(folder,{recursive:true,force:true});});
  function request(user,route,body,method,extra={}){
    const headers=new Headers(extra);
    if(user){headers.set('oai-authenticated-user-id',user);headers.set('oai-authenticated-user-email',user+'@desk.test');}
    if(body&&!(body instanceof FormData)&&!(body instanceof Uint8Array)){headers.set('Content-Type','application/json');body=JSON.stringify(body);}
    return handleApi(new Request('https://desk.test/api/'+route,{headers,method:method||(body?'POST':'GET'),body}),env);
  }
  async function json(...args){
    const r=await request(...args);
    assert.equal(r.status,200,await r.clone().text());return r.json();
  }
  async function register(user){
    await json(user,'format/choose',{...registrationDetails(user+'@desk.test'),format:'brew',role:'barista'});
    if(user!=='applicant')await approveFixture(db,user);
  }
  for(const user of ['owner','alice','ben','chef','applicant'])await register(user);
  await json('owner','state');
  await json('owner','role',{id:'chef',role:'barChef'});
  const payload={token:crypto.randomUUID(),body:'',mentions:[]};
  const contents=pdfFile().toString();
  function send(who,topic,msg=payload,bytes=contents,name='Смена.pdf',region='kmv',extra={}){
    const form=new FormData();
    form.append('file',new Blob([bytes]),name);form.append('message',JSON.stringify(msg));
    return request(who,'chat-file-message?'+new URLSearchParams({topic,region}),form,'POST',extra);
  }
  const post=async(...args)=>{const r=await send(...args);assert.equal(r.status,200,await r.clone().text());return r.json();};
  const uploads=await Promise.all([post('alice','bar'),post('alice','bar')]);
  const seq=uploads[0].seq;assert.equal(uploads[1].seq,seq);
  assert.equal((await readdir(path.join(folder,'chat'))).length,1);
  const table=await db.prepare('SELECT * FROM chat_files').all();
  assert.equal(table.results.length,1);assert(table.results[0].object_key.startsWith('chat/'));
  assert.equal((await post('alice','bar')).seq,seq);
  assert.equal((await send('alice','bar',payload,pdfFile('Different').toString())).status,409);
  assert.equal((await json('ben','thread?id=bar')).messages.find(m=>m.seq===seq).file_name,'Смена.pdf');
  const url='chat-file?message='+seq;
  const download=await request('ben',url);assert.equal(download.status,200);
  assert.equal(await download.text(),contents);assert.match(download.headers.get('Content-Disposition'),/^attachment;/);
  assert.equal(download.headers.get('X-Content-Type-Options'),'nosniff');
  assert.equal((await request('ben',url+'&region=domodedovo')).status,404);
  assert.equal((await request('applicant',url)).status,403);assert.equal((await send('applicant','bar')).status,403);
  assert.equal((await request(null,url)).status,401);assert.equal((await request('ben',url,null,'HEAD')).status,200);
  assert.equal((await send('alice','announcements')).status,403);
  assert.equal((await send('owner','announcements',payload)).status,403);
  assert.equal((await send('alice','lead:brew:news',payload)).status,404);
  const broadcastMessage={token:crypto.randomUUID(),body:'Новая карта'};
  const published=await post('chef','lead:brew:news',broadcastMessage);
  assert.equal((await post('chef','lead:brew:news',broadcastMessage)).seq,published.seq);
  assert.equal((await json('ben','news')).items[0].file_name,'Смена.pdf');
  const canonical=(await json('ben','thread?id=announcements&region=domodedovo')).messages[0];
  assert.equal(canonical.seq,published.seq);assert.equal(canonical.file_name,'Смена.pdf');
  assert.equal((await request('ben','chat-file?message='+published.seq+'&region=domodedovo')).status,200);
  assert.equal((await request('applicant','chat-file?message='+published.seq)).status,403);
  // Same-length replacement is a valid static PDF, but no longer belongs to the original message.
  await env.BUCKET.put(table.results[0].object_key,pdfFile('Coffee recipo'));
  assert.equal((await request('ben',url)).status,415);
  assert.equal((await request('ben',url,null,'HEAD')).status,415);
  await env.BUCKET.put(table.results[0].object_key,Buffer.from(contents));

  assert.equal((await send('alice','bar',payload,'MZ','Смена.pdf')).status,415);
  assert.equal((await send('alice','bar',payload,contents,'Смена.exe')).status,415);
  assert.equal((await send('alice','bar',payload,contents,'Смена.pdf','kmv',{'Content-Length':'30'})).status,413);
  assert.equal((await send('alice','bar',payload,contents,'Смена.pdf','kmv',{Origin:'https://other.test'})).status,403);
  const direct=await json('alice','direct',{person_id:'ben'});
  const message={...payload,token:crypto.randomUUID(),delivery:'device'};
  assert.equal((await send('alice',direct.id,payload)).status,409);
  const dm=await post('alice',direct.id,message);
  assert.equal((await post('alice',direct.id,message)).seq,dm.seq);
  const manifest=(await json('ben','thread?id='+direct.id)).messages[0].device_file;
  assert.equal(manifest.name,'Смена.pdf');assert.equal(manifest.size,Buffer.byteLength(contents));
  assert.match(manifest.digest,/^[a-f0-9]{64}$/);
  assert.equal((await readdir(path.join(folder,'chat'))).length,2);
  assert.equal((await request('ben','chat-file?message='+dm.seq)).status,404);
  assert.equal((await request('owner','direct-file/request?seq='+dm.seq,{})).status,404);
  assert.equal((await send('chef',direct.id)).status,404);
  const {id:offer}=await json('ben','direct-file/request?seq='+dm.seq,{});
  const receiving=request('ben','direct-file/receive?id='+offer);
  let offered=false;
  for(let n=0;n<8&&!offered;n++){
    offered=(await json('alice','activity?chat=all')).device_requests.some(x=>x.id===offer&&x.token===message.token);
    if(!offered)await new Promise(done=>setTimeout(done,5));
  }
  assert(offered);
  assert.deepEqual((await json('owner','activity')).device_requests,[]);
  const binary={'Content-Type':'application/octet-stream'};
  assert.equal((await request('chef','direct-file/provide?id='+offer,Buffer.from(contents),'POST',binary)).status,403);
  assert.equal((await request('alice','direct-file/provide?id='+offer,Buffer.from(contents),'POST',binary)).status,200);
  const received=await receiving;assert.equal(received.status,200,await received.clone().text());
  assert.match(received.headers.get('Cache-Control'),/no-store/);assert.equal(await received.text(),contents);
  assert.equal((await request('ben','direct-file/receive?id='+offer)).status,404);
  // Earlier private attachments remain readable only to the participants.
  const legacy=await json('alice','message',{token:crypto.randomUUID(),topic_id:direct.id,body:'Документ из предыдущей версии'});
  const old=table.results[0],legacyKey='chat/'+crypto.randomUUID();
  await env.BUCKET.put(legacyKey,Buffer.from(contents));
  await db.prepare('INSERT INTO chat_files(message_seq,object_key,name,size,digest) VALUES(?,?,?,?,?)').bind(legacy.seq,legacyKey,old.name,old.size,old.digest).run();
  assert.equal((await request('ben','chat-file?message='+legacy.seq)).status,200);
  assert.equal((await request('owner','chat-file?message='+legacy.seq)).status,404);
  const leadership=await json('chef','topic',{id:crypto.randomUUID(),kind:'lead',title:'Сверка поставок',area:'bar'});
  assert.equal((await send('alice',leadership.id)).status,404);
  const lead=await post('chef',leadership.id,{...payload,token:crypto.randomUUID()});
  assert.equal((await request('owner','chat-file?message='+lead.seq)).status,200);
  assert.equal((await request('ben','chat-file?message='+lead.seq)).status,404);
  await json('owner','role',{id:'chef',role:'barista'});
  assert.equal((await request('chef','chat-file?message='+lead.seq)).status,404);
  const plain={...payload,token:crypto.randomUUID(),body:'Документ'};
  await json('alice','message',{...plain,topic_id:'bar'});
  assert.equal((await send('alice','bar',plain)).status,409);
  assert.equal((await readdir(path.join(folder,'chat'))).length,4); // public, broadcast, direct and leadership
  await json('alice','message/delete',{topic_id:direct.id,seq:dm.seq});
  assert.equal((await request('ben','direct-file/request?seq='+dm.seq,{})).status,404);
  assert.equal(await db.prepare("SELECT COUNT(*) n FROM board_entries WHERE id='device-file:'||?").bind(message.token).first('n'),0);
});

test('ordinary upload leases survive PUT/delete/commit failures and retries preserve the original',async t=>{
  const {sweepVoiceObjects}=await import('../src/server/voice-cleanup.js');
  const folder=await mkdtemp(path.join(tmpdir(),'desk-chat-cleanup-')),db=database(),bucket=localBucket(folder);
  const env={DB:db,BUCKET:bucket,TEAM_OWNER_EMAIL:'owner@desk.test'};
  t.after(async()=>{db.close();await rm(folder,{recursive:true,force:true});});
  const headers={'oai-authenticated-user-id':'alice','oai-authenticated-user-email':'alice@desk.test'};
  async function json(route,body){return handleApi(new Request('https://desk.test/api/'+route,{headers:{...headers,'Content-Type':'application/json'},method:'POST',body:JSON.stringify(body)}),env);}
  assert.equal((await json('format/choose',{...registrationDetails('alice@desk.test'),format:'brew',role:'barista'})).status,200);await approveFixture(db,'alice');
  await handleApi(new Request('https://desk.test/api/state',{headers}),env);
  async function send(token){const form=new FormData();form.append('file',new Blob([pdfFile()]),'sample.pdf');form.append('message',JSON.stringify({token,body:''}));return handleApi(new Request('https://desk.test/api/chat-file-message?topic=bar',{headers,method:'POST',body:form}),env);}
  const token=crypto.randomUUID();assert.equal((await send(token)).status,200);
  const original=await db.prepare('SELECT object_key FROM chat_files').first('object_key');
  let failDelete=true;env.BUCKET={...bucket,delete:async keys=>{if(failDelete)throw Error('synthetic delete failure');return bucket.delete(keys);}};
  assert.equal((await send(token)).status,200);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM voice_object_cleanup WHERE collect_after=0').first('n'),1);
  assert(await bucket.head(original));
  failDelete=false;await sweepVoiceObjects(env);await sweepVoiceObjects(env);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM voice_object_cleanup').first('n'),0);assert(await bucket.head(original));
  env.BUCKET={...bucket,put:async(key,bytes)=>{await bucket.put(key,bytes);throw Error('synthetic PUT failure after storing');},delete:async()=>{throw Error('synthetic deletion failure');}};
  assert.equal((await send(crypto.randomUUID())).status,500);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM voice_object_cleanup WHERE collect_after=0').first('n'),1);
  env.BUCKET=bucket;await sweepVoiceObjects(env);assert.equal((await readdir(path.join(folder,'chat'))).length,1);
  // Expired lease cannot be linked by a transaction after the collector becomes eligible.
  env.BUCKET={...bucket,put:async(key,bytes)=>{const saved=await bucket.put(key,bytes);await db.prepare('UPDATE voice_object_cleanup SET collect_after=0 WHERE object_key=?').bind(key).run();return saved;}};
  assert.equal((await send(crypto.randomUUID())).status,403);assert.equal((await readdir(path.join(folder,'chat'))).length,1);
  env.BUCKET=bucket;
  const batch=db.batch.bind(db);let failCommit=true;
  db.batch=async statements=>{const result=await batch(statements);if(failCommit&&await db.prepare('SELECT COUNT(*) n FROM chat_files').first('n')===2){failCommit=false;throw Error('synthetic error after commit');}return result;};
  const committedToken=crypto.randomUUID();assert.equal((await send(committedToken)).status,500);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM chat_files').first('n'),2);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM voice_object_cleanup').first('n'),0);
  assert.equal((await send(committedToken)).status,200);await sweepVoiceObjects(env);
  assert.equal((await readdir(path.join(folder,'chat'))).length,2);assert(await bucket.head(original));
});
