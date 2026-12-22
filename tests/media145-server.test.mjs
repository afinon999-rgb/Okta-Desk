import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {database} from '../scripts/local-db.mjs';
import {localBucket} from '../scripts/local-bucket.mjs';
import {handleApi} from '../src/server/api.js';
import {registrationDetails,approveFixture} from './registration-fixture.mjs';
import {prepareUploadFile} from '../src/client/upload-file.js';

test('client prepares 181..200-unit chat names for the unchanged 180-unit endpoint and stored bytes remain exact',async t=>{
 const folder=await mkdtemp(path.join(tmpdir(),'okta-media145-')),db=database(),env={DB:db,BUCKET:localBucket(folder),TEAM_OWNER_EMAIL:'owner@media.test'};
 t.after(async()=>{db.close();await rm(folder,{recursive:true,force:true});});
 async function request(route,body){
  const headers={'oai-authenticated-user-id':'owner','oai-authenticated-user-email':'owner@media.test'};
  if(body&&!(body instanceof FormData)){headers['Content-Type']='application/json';body=JSON.stringify(body);}
  return handleApi(new Request('https://media.test/api/'+route,{headers,method:body?'POST':'GET',body}),env);
 }
 async function ok(route,body){const response=await request(route,body);assert.equal(response.status,200,await response.clone().text());return response.json();}
 await ok('format/choose',{...registrationDetails('owner@media.test'),format:'brew',role:'barista'});await approveFixture(db,'owner');await ok('state');
 const bytes=await readFile(new URL('../public/desk-favicon-32.png',import.meta.url));
 const send=file=>{const form=new FormData();form.set('file',file);form.set('message',JSON.stringify({token:crypto.randomUUID(),body:'Тест'}));return request('chat-file-message?topic=bar&region=kmv',form);};
 for(const length of [180,181,200]){
  const original=new File([bytes],'я'.repeat(length-4)+'.png',{type:'image/png'});
  if(length>180)assert.equal((await send(original)).status,400);
  const {file}=await prepareUploadFile(original),sent=await send(file);assert.equal(sent.status,200,await sent.clone().text());
  const {seq}=await sent.json(),download=await request('chat-file?message='+seq);assert.equal(download.status,200);assert.deepEqual(Buffer.from(await download.arrayBuffer()),bytes);
  const stored=await db.prepare('SELECT name,size FROM chat_files WHERE message_seq=?').bind(seq).first();
  assert.equal(stored.name,file.name);assert(stored.name.length<=180);assert.equal(stored.size,bytes.length);
 }
 // Bad MIME from a picker is normalized by the client, not accepted blindly by the server.
 for(const type of ['', 'application/octet-stream', 'text/plain']){
  const {file}=await prepareUploadFile(new File([bytes],'clipboard',{type})),form=new FormData();
  form.set('id',crypto.randomUUID());form.set('label','Тест');form.set('file',file);
  await ok('sticker',form);
 }
 const bad=new FormData();bad.set('id',crypto.randomUUID());bad.set('file',new File(['not png'],'bad.png',{type:'image/png'}));
 assert.equal((await request('sticker',bad)).status,415);
});
