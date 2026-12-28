import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';

// Run from a built project root. Both paths can point at an independent candidate.
const dist=path.resolve(process.env.BRIDGE_DIST||'dist');
const modulePath=path.resolve(process.env.BRIDGE_PATH||'deploy/reg-ru/continuity/bridge.mjs');
const file=absolute=>pathToFileURL(absolute).href;
const {database}=await import(file(path.resolve(dist,'../scripts/local-db.mjs')));
const {default:worker}=await import(file(path.join(dist,'server/index.js')));
const {registrationDetails,approveFixture}=await import(file(path.resolve('tests/registration-fixture.mjs')));
const s3=file(path.join(dist,'reg-ru/s3.mjs'));
const {s3Bucket}=await import(s3);

function storage(){
  const objects=new Map();
  return {objects,failure:'',exposed:'',async send(req){
    const {origin,search,pathname}=new URL(req.url);
    assert.equal(origin,'https://s3.example.test');
    assert(pathname.startsWith('/example'));
    const key=pathname.slice('/example/'.length),stored=objects.get(key);
    if(!req.headers.has('authorization'))return new Response(null,{status:this.exposed===req.method?200:403});
    if(search==='?versioning')return new Response('<VersioningConfiguration/>');
    if(search==='?lifecycle')return new Response('<LifecycleConfiguration/>');
    if(req.method==='PUT'){
      if(this.failure)return new Response('<Error><Code>'+this.failure+'</Code></Error>',{status:403});
      const data=new Uint8Array(await req.arrayBuffer());
      const headers={etag:'"'+randomUUID()+'"','content-length':String(data.byteLength),
        'x-amz-meta-okta-revision':req.headers.get('x-amz-meta-okta-revision')};
      objects.set(key,{data,headers});
      return new Response(null,{headers});
    }
    if(req.method==='DELETE'){objects.delete(key);return new Response(null,{status:204});}
    if(!stored)return new Response(null,{status:404});
    const {headers,data}=stored;
    if(req.method==='HEAD')return new Response(null,{headers});
    assert.equal(req.method,'GET');
    if(req.headers.has('if-match'))assert.equal(req.headers.get('if-match'),headers.etag);
    if(!req.headers.has('range'))return new Response(data,{headers});
    const [,a,b]=req.headers.get('range').match(/^bytes=(\d+)-(\d+)$/);
    const part=data.slice(+a,+b+1);
    return new Response(part,{status:206,headers:{...headers,'content-range':'bytes '+a+'-'+b+'/'+data.length,'content-length':String(part.length)}});
  }};
}

test('existing private S3 and buffered chat attachments keep their ACLs, receipts and bytes through restart and recovery',async t=>{
  const state=await fs.mkdtemp(path.join(tmpdir(),'desk-bridge-'));
  const DB=database();
  t.after(async()=>{DB.close();await fs.rm(state,{recursive:true,force:true});});
  const source={OKTA_DATA_DIR:state,OKTA_S3_ENDPOINT:'https://s3.example.test',OKTA_S3_REGION:'example',
    OKTA_S3_BUCKET:'example',OKTA_S3_ACCESS_KEY_ID:'fixture',OKTA_S3_SECRET_ACCESS_KEY:'fixture'};
  const store=storage(),send=store.send.bind(store);
  const local=path.join(state,'adapter.mjs');
  await fs.writeFile(local,(await fs.readFile(modulePath,'utf8')).replace(/(['"])[^'"]*\/reg-ru\/s3\.mjs\1/,JSON.stringify(s3)));
  const {bridge}=await import(file(local));
  const owner='owner@test.invalid',env={DB,BUCKET:s3Bucket(source,send),TEAM_OWNER_EMAIL:owner};
  const image=await fs.readFile('public/desk-favicon-32.png');
  async function request(route,body,headers={},signed=true){
    if(signed)Object.assign(headers,{'oai-authenticated-user-id':'owner','oai-authenticated-user-email':owner});
    if(body&&!(body instanceof FormData)){headers['Content-Type']='application/json';body=JSON.stringify(body);}
    const pending=[];
    const response=await worker.fetch(new Request('https://desk.test/api/'+route,{headers,method:body?'POST':'GET',body}),env,{waitUntil(job){pending.push(job);}});
    for(const job of pending)await job;
    return response;
  }
  async function upload(){
    const form=new FormData();
    form.set('message',JSON.stringify({token:randomUUID(),body:'Test'}));
    form.set('file',new File([image],'test.png',{type:'image/png'}));
    const reply=await request('chat-file-message?topic=bar&region=kmv',form);
    assert.equal(reply.status,200);
    const {seq}=await reply.json();
    const row=await DB.prepare('SELECT * FROM chat_files WHERE message_seq=?').bind(seq).first();
    assert.match(row.object_key,/^chat\//);
    assert.equal(row.size,image.length);
    assert.equal(await DB.prepare('SELECT COUNT(*) n FROM voice_object_cleanup WHERE object_key=?').bind(row.object_key).first('n'),0);
    return row;
  }
  async function check(row){
    const url='chat-file?message='+row.message_seq;
    assert.equal((await request(url,null,{},false)).status,401);
    assert.equal((await request(url+'&region=domodedovo')).status,404);
    const response=await request(url+'&region=kmv');
    assert.equal(response.status,200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),image);
    const range=await request(url+'&region=kmv',null,{Range:'bytes=2-5'});
    assert.equal(range.status,206);
    assert.deepEqual(Buffer.from(await range.arrayBuffer()),image.subarray(2,6));
    const saved=await DB.prepare('SELECT object_version,etag,verdict FROM file_inspections WHERE object_key=?').bind(row.object_key).first();
    const head=await env.BUCKET.head(row.object_key);
    assert.equal(saved.verdict,'passed');
    assert.equal(saved.object_version,head.version);
    assert.equal(saved.etag,head.etag);
    return head;
  }
  assert.equal((await request('format/choose',{...registrationDetails(owner),format:'brew',role:'barista'})).status,200);
  await approveFixture(DB,'owner');
  assert.equal((await request('state')).status,200);
  const old=await upload();
  assert(store.objects.has(old.object_key));
  const start=()=>bridge(source,DB,send);
  const record=path.join(state,'storage-backend.json');
  await assert.rejects(start());
  await fs.writeFile(record,'[]');
  await assert.rejects(start());
  await fs.writeFile(record,JSON.stringify([source.OKTA_S3_ENDPOINT,source.OKTA_S3_REGION,source.OKTA_S3_BUCKET]));
  store.failure='SignatureDoesNotMatch';
  await assert.rejects(start());
  store.failure='AccessDenied';
  for(store.exposed of ['HEAD','GET'])await assert.rejects(start());
  store.exposed='';
  const adapter=await start();
  env.BUCKET=adapter;
  await check(old);
  const key='chat/'+randomUUID();
  await assert.rejects(adapter.put(key,image));
  await DB.prepare('INSERT INTO voice_object_cleanup VALUES (?,?)').bind(key,Date.now()+60000).run();
  // Only free space is simulated. All writes, permissions, streams and syncs use the real temporary disk.
  let freeGiB=8;
  const disk=t.mock.method(fs,'statfs',async()=>({bsize:4096,bavail:freeGiB*1024**3/4096}));
  syncBuiltinESMExports();
  t.after(()=>{disk.mock.restore();syncBuiltinESMExports();});
  await assert.rejects(adapter.put(key,image));
  freeGiB=16;
  await assert.rejects(adapter.put(key,new Response(image).body,{declaredSize:image.length-1}));
  assert.equal(await adapter.head(key),null);
  const race=await Promise.allSettled([adapter.put(key,image),adapter.put(key,image)]);
  assert.equal(race.filter(r=>r.status==='fulfilled').length,1);
  await adapter.delete(key);
  const buffered=await upload();
  assert(!store.objects.has(buffered.object_key));
  const meta=await check(buffered);
  const storedPath=path.join(state,'pending-attachments-v1',buffered.object_key.replaceAll('/','_'));
  await fs.copyFile(storedPath,storedPath+'.copy');
  await fs.rename(storedPath+'.copy',storedPath);
  assert.deepEqual(await adapter.head(buffered.object_key),meta);
  const different=Buffer.from(image);different[0]^=1;
  await fs.writeFile(storedPath,different);
  assert.notEqual((await adapter.head(buffered.object_key)).version,meta.version);
  await fs.writeFile(storedPath,image);
  assert.deepEqual(await adapter.head(buffered.object_key),meta);
  env.BUCKET=await start();
  assert.deepEqual(await check(buffered),meta);
  const current=env.BUCKET.base;
  await assert.rejects(current.verify());
  store.failure='';
  await current.verify();
  const after=await upload();
  assert(store.objects.has(after.object_key));
  env.BUCKET=await start();
  await check(old);
  await check(after);
  assert.deepEqual(await check(buffered),meta);
  assert(!store.objects.has(buffered.object_key));
  for(const row of [buffered,after]){
    assert.equal((await request('message/delete?region=kmv',{topic_id:'bar',seq:row.message_seq})).status,200);
    assert.equal((await request('chat-file?message='+row.message_seq)).status,404);
  }
  assert.equal(await current.head(buffered.object_key),null);
  assert(!store.objects.has(after.object_key));
  await check(old);
});
