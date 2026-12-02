import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {database} from '../scripts/local-db.mjs';
import {matchesPassword} from '../src/server/local-auth.js';
import {initializeFresh} from '../deploy/reg-ru/fresh.mjs';
import {expireInvoices} from '../deploy/reg-ru/retention.mjs';
import {s3Bucket} from '../deploy/reg-ru/s3.mjs';
import {trainingVideoLimit} from '../src/collections.js';

test('clean setup is exclusive and preserves work settings without importing staff or chats',async t=>{
  const work=await mkdtemp(path.join(tmpdir(),'desk-clean-'));
  t.after(()=>rm(work,{recursive:true,force:true}));
  const dir=path.join(work,'instance'), email='owner@example.test', password=randomUUID();
  const initialized=spawnSync(process.execPath,['dist/reg-ru/fresh.mjs',dir],{input:password,encoding:'utf8',
    env:{...process.env,TEAM_OWNER_EMAIL:email}});
  assert.equal(initialized.status,0,initialized.stderr);
  const before=await readFile(path.join(dir,'desk.sqlite'));
  await assert.rejects(initializeFresh(dir,'other@example.test',randomUUID()),{code:'EEXIST'});
  assert.deepEqual(await readFile(path.join(dir,'desk.sqlite')),before);
  assert.equal(await readFile(path.join(dir,'restore-complete'),'utf8'),'fresh\n');
  const db=database(path.join(dir,'desk.sqlite')); t.after(()=>db.close());
  const row=await db.prepare(`SELECT a.email,a.password_hash,r.approval_status FROM local_accounts a JOIN settings s ON s.id='owner/'||a.member_id
    JOIN staff_registration r ON r.member_id=a.member_id`).first();
  assert.equal(row.email,email); assert.equal(row.approval_status,'approved');
  assert.ok(await matchesPassword(password,row.password_hash));
  for(const table of ['messages','local_sessions','assistant_grants','materials','tasks']) {
    assert.equal(await db.prepare('SELECT count(*) n FROM '+table).first('n'),0);
  }
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM members').first('n'),1);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM venues WHERE tasks_only=0').first('n'),4);
  assert.deepEqual((await db.prepare('SELECT id FROM venues WHERE tasks_only=1').all()).results.map(v=>v.id),['internal:prep-kitchen']);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM recipe_edits').first('n'),0);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM role_profiles').first('n'),1);
  assert.equal(await db.prepare("SELECT COUNT(*) n FROM topics WHERE kind='lead' AND id='lead:brew:news'").first('n'),1);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM chat_topic_orders').first('n'),2);
});

test('only invoices expire, at their Moscow three-month anniversary; interrupted object removal is retried',async t=>{
  const db=database(); t.after(()=>db.close());
  const now=Date.parse('2027-02-28T07:05:30.555+03:00');
  await db.prepare("INSERT INTO members(id,name,role,joined_at) VALUES('qa','QA','manager',1)").run();
  const entries=[
    ['nov30','invoices','2026-11-30T07:05:30.555+03:00'], ['nov29','invoices','2026-11-29T12:00:00+03:00'],
    ['ms','invoices','2026-11-30T07:05:30.556+03:00'], ['recent','invoices','2027-01-01T00:00:00+03:00'],
    ['training','training','2024-02-01T00:00:00+03:00'], ['content','content','2024-02-01T00:00:00+03:00']
  ];
  const keys={};
  for(const [id,kind,stamp] of entries){
    const file=randomUUID(),key='files/'+file+'/'+randomUUID(); keys[id]=key;
    await db.prepare("INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature) VALUES(?,?,'all','kirova','2020-01-01','QA','','qa',?,'ready','qa')")
      .bind(id,kind,Date.parse(stamp)).run();
    await db.prepare("INSERT INTO board_uploads(id,entry_id,position,name,mime,size,object_key) VALUES(?,?,0,'test.png','image/png',3,?)").bind(file,id,key).run();
  }
  const deleted=[];
  await assert.rejects(expireInvoices({DB:db,BUCKET:{delete(){throw Error('temporarily offline');}}},now),/offline/);
  assert.equal(await db.prepare("SELECT status FROM board_entries WHERE id='nov30'").first('status'),'expired');
  const env={DB:db,BUCKET:{async delete(batch){deleted.push(...batch);}}};
  assert.equal(await expireInvoices(env,now),1); assert.deepEqual(deleted,[keys.nov30]);
  assert.equal(await expireInvoices(env,now),0);
  assert.equal(await expireInvoices(env,now+1),1);
  assert.equal(await expireInvoices(env,Date.parse('2027-02-28T13:00:00+03:00')),1);
  assert.deepEqual((await db.prepare('SELECT id FROM board_entries ORDER BY id').all()).results.map(r=>r.id),['content','recent','training']);
});

test('private S3 signs requests, keeps object revision and full size on ranged downloads, rejects public reads', async()=>{
  const config={OKTA_S3_ENDPOINT:'https://s3.example.test',OKTA_S3_BUCKET:'desk-test',OKTA_S3_REGION:'unit',
    OKTA_S3_ACCESS_KEY_ID:'unit-key',OKTA_S3_SECRET_ACCESS_KEY:'unit-secret'};
  const key='chat/'+randomUUID(); let bytes, rev, publicRead=false;
  const send=async req=>{
    const url=new URL(req.url);
    const response=(body,status,headers={})=>new Response(body,{status,headers});
    if(!req.headers.has('authorization'))return response(null,publicRead?200:403);
    assert.match(req.headers.get('authorization'),/^AWS4-HMAC-SHA256 Credential=unit-key\//);
    assert.equal(url.origin,config.OKTA_S3_ENDPOINT); assert.equal(req.redirect,'error');
    if(url.search==='?versioning')return response('<VersioningConfiguration/>',200);
    if(url.search==='?lifecycle')return response('<Error><Code>NoSuchLifecycleConfiguration</Code></Error>',404);
    const etag='"object-hash"';
    if(req.method==='DELETE'){bytes=undefined;return response(null,204);}
    if(req.method==='PUT'){bytes=new Uint8Array(await req.arrayBuffer());rev=req.headers.get('x-amz-meta-okta-revision');assert.equal(Number(req.headers.get('content-length')),bytes.length);return response(null,200,{etag});}
    if(!bytes)return response(null,404);
    let headers={etag,'content-length':String(bytes.length),'x-amz-meta-okta-revision':rev};
    if(req.method==='HEAD')return response(null,200,headers);
    if(req.headers.has('if-match')&&req.headers.get('if-match')!==etag)return response(null,412);
    if(req.headers.has('range')){
      const [start,end]=req.headers.get('range').slice(6).split('-').map(Number);
      headers={...headers,'content-range':'bytes '+start+'-'+end+'/'+bytes.length,'content-length':String(end-start+1)};
      return response(bytes.slice(start,end+1),206,headers);
    }
    return response(bytes,200,headers);
  };
  const bucket=s3Bucket(config,send);
  await bucket.verify();
  const payload=Uint8Array.of(3,4,5);
  const written=await bucket.put(key,new Response(payload).body,{declaredSize:3});
  assert.deepEqual(await bucket.head(key),written);
  const range=await bucket.get(key,{onlyIf:{etagMatches:written.etag},range:{offset:1,length:2}});
  assert.equal(range.size,3); assert.equal(range.version,written.version);
  assert.deepEqual(new Uint8Array(await range.arrayBuffer()),payload.slice(1));
  assert.equal(await bucket.get(key,{onlyIf:{etagMatches:'"wrong"'}}),null);
  await assert.rejects(bucket.head('../other'));
  await assert.rejects(bucket.put(key,new Response(payload).body,{declaredSize:1e10}));
  const fullVideo=s3Bucket(config,async req=>{
    assert.equal(req.method,'PUT');
    assert.equal(req.headers.get('content-length'),String(trainingVideoLimit));
    let received=0;
    for await(const chunk of req.body)received+=chunk.byteLength;
    assert.equal(received,trainingVideoLimit);
    return new Response(null,{status:200,headers:{etag:'"training-test"'}});
  });
  let remaining=trainingVideoLimit;
  const chunk=new Uint8Array(64*1024);
  const body=new ReadableStream({pull(controller){
    if(!remaining){controller.close();return;}
    const length=Math.min(remaining,chunk.length);remaining-=length;
    controller.enqueue(chunk.subarray(0,length));
  }});
  const mediaKey='files/'+randomUUID()+'/'+randomUUID();
  assert.equal((await fullVideo.put(mediaKey,body,{declaredSize:trainingVideoLimit})).size,trainingVideoLimit);
  await assert.rejects(fullVideo.put(mediaKey,new ReadableStream(),{declaredSize:trainingVideoLimit+1}),/Invalid S3 upload size/);
  publicRead=true; await assert.rejects(bucket.verify(),/HTTP 200/); assert.equal(bytes,undefined);
});
