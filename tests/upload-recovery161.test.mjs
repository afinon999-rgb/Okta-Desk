import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {database} from '../scripts/local-db.mjs';
import {localBucket} from '../scripts/local-bucket.mjs';
import {handleApi} from '../src/server/api.js';
import {sweepVoiceObjects} from '../src/server/voice-cleanup.js';
import {registrationDetails,approveFixture} from './registration-fixture.mjs';
const jpeg=Buffer.from(/const jpeg=Buffer.from\('([^']+)'/.exec(await readFile(new URL('./file-safety.test.mjs',import.meta.url),'utf8'))[1],'base64');
const broken=Buffer.concat([jpeg,Buffer.from('synthetic-unsupported-trailer')]);
const id=()=>crypto.randomUUID(),digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const gate=()=>{let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve};};
async function fixture(t){
 const folder=await mkdtemp(path.join(tmpdir(),'upload161-')),DB=database(),base=localBucket(folder),env={DB,BUCKET:base,TEAM_OWNER_EMAIL:'owner@upload.test'};
 t.after(async()=>{DB.close();await rm(folder,{recursive:true,force:true});});
 async function response(route,body,{method,user='owner',headers={}}={}){
  const h=new Headers({'oai-authenticated-user-id':user,'oai-authenticated-user-email':user+'@upload.test',...headers});
  if(body&&!(body instanceof FormData)&&!(body instanceof Uint8Array)&&!(body instanceof ReadableStream)){h.set('Content-Type','application/json');body=JSON.stringify(body);}
  return handleApi(new Request('https://upload.test/api/'+route,{method:method||(body?'POST':'GET'),headers:h,...body&&{body},...body instanceof ReadableStream&&{duplex:'half'}}),env);
 }
 const ok=async(...args)=>{const r=await response(...args);assert.equal(r.status,200,await r.clone().text());return r.json();};
 for(const user of ['owner','peer']){await ok('format/choose',{...registrationDetails(user+'@upload.test'),format:'brew',role:'barista'},{user});await approveFixture(DB,user);}
 await ok('state');const normal=env.BUCKET;
 async function begin(bytes=jpeg,extra={}){const data={id:id(),kind:'invoices',payment:'paid',branch:'kirova',day:'2026-01-01',title:'Синтетическая накладная',body:'',files:[{id:id(),name:'synthetic.jpg',mime:'image/jpeg',size:bytes.length}],...extra};await ok('entry/begin',data);return data;}
 const upload=(entry,bytes=jpeg,options={})=>response('entry/upload?id='+entry.files[0].id,bytes,{method:'PUT',headers:{'Content-Length':String(entry.files[0].size),'Content-Type':'application/octet-stream'},...options});
 const files=async()=>(await readdir(folder,{recursive:true,withFileTypes:true})).filter(f=>f.isFile());
 const counts=async()=>({objects:(await files()).length,parts:(await files()).filter(f=>f.name.endsWith('.part')).length,queue:await DB.prepare('SELECT COUNT(*) n FROM voice_object_cleanup').first('n'),inspections:await DB.prepare('SELECT COUNT(*) n FROM file_inspections').first('n'),linked:await DB.prepare('SELECT COUNT(*) n FROM board_uploads WHERE object_key IS NOT NULL').first('n')});
 const stored=async entry=>DB.prepare('SELECT object_key FROM board_uploads WHERE id=?').bind(entry.files[0].id).first('object_key');
 const storedBytes=async entry=>Buffer.from(await (await normal.get(await stored(entry))).arrayBuffer());
 return {DB,env,normal,folder,response,ok,begin,upload,counts,stored,storedBytes};
}

test('direct upload registers before PUT and attaches once with atomic queue removal under parallel retries',async t=>{
 const f=await fixture(t),entry=await f.begin();let puts=0;f.env.BUCKET={...f.normal,put:async(key,...args)=>{puts++;assert(await f.DB.prepare('SELECT 1 FROM voice_object_cleanup WHERE object_key=? AND collect_after>?').bind(key,Date.now()).first());return f.normal.put(key,...args);}};
 const responses=await Promise.all([f.upload(entry),f.upload(entry)]);for(const r of responses)assert.equal(r.status,200,await r.clone().text());assert.equal((await f.upload(entry)).status,200);assert.equal(puts,2);
 assert.deepEqual(await f.counts(),{objects:1,parts:0,queue:0,inspections:1,linked:1});assert.deepEqual(await f.storedBytes(entry),jpeg);
 await f.ok('entry/cancel-upload',{id:entry.id});await sweepVoiceObjects(f.env);assert.deepEqual(await f.counts(),{objects:0,parts:0,queue:0,inspections:0,linked:0});
});

test('failed lease registration performs no PUT',async t=>{
 const f=await fixture(t),entry=await f.begin(),prepare=f.DB.prepare;let puts=0;f.env.BUCKET={...f.normal,put:async()=>{puts++;throw Error('must not PUT');}};
 f.DB.prepare=sql=>{const s=prepare(sql);if(!sql.startsWith('INSERT INTO voice_object_cleanup(object_key,collect_after)'))return s;return {...s,bind:(...args)=>{const b=s.bind(...args);return {...b,execute:()=>{throw Error('synthetic lease registration failure');},run:async()=>{throw Error('synthetic lease registration failure');}};}};};
 assert.equal((await f.upload(entry)).status,500);assert.equal(puts,0);assert.equal((await f.counts()).objects,0);
});

test('stored PUT followed by transport and DELETE failure stays queued; retry and cancel leave no orphan',async t=>{
 const f=await fixture(t),entry=await f.begin();f.env.BUCKET={...f.normal,put:async(...args)=>{await f.normal.put(...args);throw Error('synthetic interrupted PUT response');},delete:async()=>{throw Error('synthetic DELETE outage');}};
 assert.equal((await f.upload(entry)).status,500);assert.deepEqual(await f.counts(),{objects:1,parts:0,queue:1,inspections:0,linked:0});
 f.env.BUCKET=f.normal;assert.equal((await f.upload(entry)).status,200);await sweepVoiceObjects(f.env);assert.deepEqual(await f.counts(),{objects:1,parts:0,queue:0,inspections:1,linked:1});assert.deepEqual(await f.storedBytes(entry),jpeg);
 await f.ok('entry/cancel-upload',{id:entry.id});await sweepVoiceObjects(f.env);assert.deepEqual(await f.counts(),{objects:0,parts:0,queue:0,inspections:0,linked:0});
});

test('structural 415 survives DELETE failure; only the separately prepared JPEG copy remains after recovery',async t=>{
 const f=await fixture(t),original=await f.begin(broken);f.env.BUCKET={...f.normal,delete:async()=>{throw Error('synthetic DELETE outage');}};
 const rejected=await f.upload(original,broken);assert.equal(rejected.status,415);assert.equal((await rejected.json()).code,'unsupported_file_structure');assert.deepEqual(await f.counts(),{objects:1,parts:0,queue:1,inspections:1,linked:0});
 f.env.BUCKET=f.normal;const copy=await f.begin(jpeg,{title:'JPEG-копия'});assert.equal((await f.upload(copy)).status,200);await sweepVoiceObjects(f.env);assert.deepEqual(await f.counts(),{objects:1,parts:0,queue:0,inspections:1,linked:1});assert.equal(digest(await f.storedBytes(copy)),digest(jpeg));assert.notEqual(digest(jpeg),digest(broken));
 await f.ok('entry/cancel-upload',{id:original.id});await f.ok('entry/cancel-upload',{id:copy.id});await sweepVoiceObjects(f.env);assert.deepEqual(await f.counts(),{objects:0,parts:0,queue:0,inspections:0,linked:0});
});

test('a lost atomic commit response preserves the live object and a retry does not upload again',async t=>{
 const f=await fixture(t),entry=await f.begin(),batch=f.DB.batch.bind(f.DB);let once=true,puts=0;
 f.env.BUCKET={...f.normal,put:(...args)=>{puts++;return f.normal.put(...args);}};
 f.DB.batch=async stmts=>{const result=await batch(stmts);if(once&&await f.stored(entry)){once=false;await sweepVoiceObjects(f.env);throw Error('synthetic lost commit response');}return result;};
 assert.equal((await f.upload(entry)).status,500);assert.deepEqual(await f.counts(),{objects:1,parts:0,queue:0,inspections:1,linked:1});assert.equal((await f.upload(entry)).status,200);assert.equal(puts,1);assert.deepEqual(await f.storedBytes(entry),jpeg);
});

test('expired lease cannot attach even without a collector or a changed lease value',async t=>{
 const f=await fixture(t),entry=await f.begin(),now=Date.now;
 t.mock.method(Date,'now',()=>now()-3600100);
 assert.equal((await f.upload(entry)).status,409);assert.equal(await f.stored(entry),null);assert.deepEqual(await f.counts(),{objects:0,parts:0,queue:0,inspections:0,linked:0});
});

test('collector deleting an expired object before attachment prevents every reference and inspection residue',async t=>{
 const f=await fixture(t),entry=await f.begin(),batch=f.DB.batch.bind(f.DB);let once=true;
 f.DB.batch=async stmts=>{if(stmts.length===3)return batch(stmts);if(once){once=false;await f.DB.prepare('UPDATE voice_object_cleanup SET collect_after=0').run();await sweepVoiceObjects(f.env);}return batch(stmts);};
 assert.equal((await f.upload(entry)).status,409);assert.equal(await f.stored(entry),null);assert.deepEqual(await f.counts(),{objects:0,parts:0,queue:0,inspections:0,linked:0});
});

test('cancel and recreation of the exact same manifest cannot revive the previous PUT lease',async t=>{
 const f=await fixture(t),entry=await f.begin();let once=true;
 f.env.BUCKET={...f.normal,put:async(...args)=>{const result=await f.normal.put(...args);if(once){once=false;await f.ok('entry/cancel-upload',{id:entry.id});await f.ok('entry/begin',entry);}return result;}};
 assert.equal((await f.upload(entry)).status,409);assert.equal(await f.stored(entry),null);assert.deepEqual(await f.counts(),{objects:0,parts:0,queue:0,inspections:0,linked:0});f.env.BUCKET=f.normal;assert.equal((await f.upload(entry)).status,200);
});

for(const fixed of [false,true])test(`stream failure waits for late PUT before cleanup, FixedLengthStream=${fixed}`,{timeout:10000},async t=>{
 const f=await fixture(t),entry=await f.begin(),old=globalThis.FixedLengthStream,entered=gate(),release=gate();
 if(fixed)globalThis.FixedLengthStream=class extends TransformStream{constructor(){super();}};else delete globalThis.FixedLengthStream;
 t.after(()=>{if(old===undefined)delete globalThis.FixedLengthStream;else globalThis.FixedLengthStream=old;});
 f.env.BUCKET={...f.normal,put:async(key,stream,...args)=>{try{await new Response(stream).arrayBuffer();}catch{}entered.resolve();await release.promise;return f.normal.put(key,jpeg,...args);}};
 const brokenStream=new ReadableStream({start(controller){controller.error(Error('synthetic request stream failure'));}});let finished=false;
 const pending=f.upload(entry,brokenStream).then(r=>{finished=true;return r;});await entered.promise;await new Promise(resolve=>setImmediate(resolve));assert.equal(finished,false);assert.equal((await f.counts()).queue,1);
 release.resolve();assert.equal((await pending).status,500);assert.deepEqual(await f.counts(),{objects:0,parts:0,queue:0,inspections:0,linked:0});
});

for(const fixed of [false,true])test(`PUT refusal before reading cannot deadlock the request stream, FixedLengthStream=${fixed}`,{timeout:10000},async t=>{
 const f=await fixture(t),entry=await f.begin(),old=globalThis.FixedLengthStream;
 if(fixed)globalThis.FixedLengthStream=class extends TransformStream{constructor(){super();}};else delete globalThis.FixedLengthStream;
 t.after(()=>{if(old===undefined)delete globalThis.FixedLengthStream;else globalThis.FixedLengthStream=old;});
 f.env.BUCKET={...f.normal,put:async()=>{throw Error('synthetic PUT unavailable before reading');}};
 assert.equal((await f.upload(entry)).status,500);assert.deepEqual(await f.counts(),{objects:0,parts:0,queue:0,inspections:0,linked:0});
});

test('attachment and queue deletion roll back together when the transaction fails',async t=>{
 const f=await fixture(t),entry=await f.begin(),batch=f.DB.batch.bind(f.DB);let once=true;
 f.DB.batch=stmts=>{if(stmts.length===3)return batch(stmts);if(once){once=false;return batch([stmts[0],{execute(){throw Error('synthetic failure between attach and lease removal');}}]);}return batch(stmts);};
 assert.equal((await f.upload(entry)).status,500);assert.equal(await f.stored(entry),null);assert.deepEqual(await f.counts(),{objects:0,parts:0,queue:0,inspections:0,linked:0});
 assert.equal((await f.upload(entry)).status,200);assert.deepEqual(await f.counts(),{objects:1,parts:0,queue:0,inspections:1,linked:1});
});

test('an earlier cancellation collector cannot erase the fresh cleanup request after a late PUT',{timeout:10000},async t=>{
 const f=await fixture(t),entry=await f.begin(),entered=gate(),releasePut=gate(),oldDelete=gate(),releaseDelete=gate(),prepare=f.DB.prepare;
 let collector,paused=false,freshSurvived=false;
 f.env.BUCKET={...f.normal,put:async(key,stream,...args)=>{const bytes=await new Response(stream).arrayBuffer();entered.resolve();await releasePut.promise;return f.normal.put(key,bytes,...args);}};
 f.DB.prepare=sql=>{const s=prepare(sql);return {...s,bind:(...args)=>{const b=s.bind(...args);
  if(sql.startsWith('DELETE FROM voice_object_cleanup WHERE (object_key,collect_after)'))return {...b,run:async()=>{if(!paused){paused=true;oldDelete.resolve();await releaseDelete.promise;}return b.run();}};
  if(sql.startsWith('INSERT OR REPLACE INTO voice_object_cleanup(object_key,collect_after) SELECT ?,?'))return {...b,run:async()=>{const result=await b.run();if(collector){assert.notEqual(args[1],0);releaseDelete.resolve();await collector;freshSurvived=Boolean(await prepare('SELECT 1 FROM voice_object_cleanup WHERE object_key=? AND collect_after=?').bind(args[0],args[1]).first());}return result;}};
  return b;}};};
 const pending=f.upload(entry);await entered.promise;await f.ok('entry/cancel-upload',{id:entry.id});
 collector=sweepVoiceObjects(f.env);await oldDelete.promise;releasePut.resolve();assert.equal((await pending).status,409);assert.equal(freshSurvived,true);await collector;
 assert.deepEqual(await f.counts(),{objects:0,parts:0,queue:0,inspections:0,linked:0});
});

test('attachment stays correlated to its own manifest when a file row moves between existing drafts',async t=>{
 const f=await fixture(t),entry=await f.begin(),other=await f.begin();let once=true;
 f.env.BUCKET={...f.normal,put:async(...args)=>{const saved=await f.normal.put(...args);if(once){once=false;await f.DB.prepare('UPDATE board_uploads SET entry_id=? WHERE id=?').bind(other.id,entry.files[0].id).run();}return saved;}};
 assert.equal((await f.upload(entry)).status,409);assert.equal(await f.stored(entry),null);assert.deepEqual(await f.counts(),{objects:0,parts:0,queue:0,inspections:0,linked:0});
 assert.equal(await f.DB.prepare('SELECT entry_id FROM board_uploads WHERE id=?').bind(entry.files[0].id).first('entry_id'),other.id);
});

test('acknowledged atomic attachment does not issue another cleanup INSERT or a collector SELECT',async t=>{
 const f=await fixture(t),entry=await f.begin(),prepare=f.DB.prepare;let replacements=0,sweeps=0;
 f.DB.prepare=sql=>{if(sql.startsWith('INSERT OR REPLACE INTO voice_object_cleanup'))replacements++;if(sql.startsWith('SELECT q.object_key,q.collect_after'))sweeps++;return prepare(sql);};
 assert.equal((await f.upload(entry)).status,200);assert.equal(replacements,0);assert.equal(sweeps,0);assert.deepEqual(await f.counts(),{objects:1,parts:0,queue:0,inspections:1,linked:1});
});

for(const removal of ['cancel','expiry'])test(`atomic initial snapshot lease cannot revive after early ${removal} and same-millisecond recreation`,async t=>{
 const f=await fixture(t),entry=await f.begin(),batch=f.DB.batch.bind(f.DB),taken=gate(),resume=gate(),stamp=Date.now();let once=true;
 t.mock.method(Date,'now',()=>stamp);
 f.DB.batch=async stmts=>{const result=await batch(stmts);if(once&&stmts.length===3){once=false;taken.resolve();await resume.promise;}return result;};
 const pending=f.upload(entry);await taken.promise;
 if(removal==='cancel')await f.ok('entry/cancel-upload',{id:entry.id});
 else {await f.DB.prepare('UPDATE board_entries SET created_at=0 WHERE id=?').bind(entry.id).run();await f.begin();}
 assert.equal(await f.DB.prepare('SELECT 1 FROM board_entries WHERE id=?').bind(entry.id).first(),null);
 await f.ok('entry/begin',entry);resume.resolve();assert.equal((await pending).status,409);assert.equal(await f.stored(entry),null);
 assert.deepEqual(await f.counts(),{objects:0,parts:0,queue:0,inspections:0,linked:0});
 assert.equal((await f.upload(entry)).status,200);assert.deepEqual(await f.counts(),{objects:1,parts:0,queue:0,inspections:1,linked:1});
});
