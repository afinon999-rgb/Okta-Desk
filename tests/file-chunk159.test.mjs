import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {database} from '../scripts/local-db.mjs';
import {localBucket} from '../scripts/local-bucket.mjs';
import {handleApi} from '../src/server/api.js';
import {handleMcp} from '../src/server/assistant.js';
import {registrationDetails,approveFixture} from './registration-fixture.mjs';
import {pdfFile,officeFile,wordType} from './media-samples.mjs';
import {cafeDay} from '../src/shared.js';
const uid=()=>crypto.randomUUID();
async function fixture(t){
 const directory=await mkdtemp(path.join(tmpdir(),'file-chunk159-')),DB=database(),env={DB,BUCKET:localBucket(directory),TEAM_OWNER_EMAIL:'owner@test.invalid'};
 t.after(async()=>{DB.close();await rm(directory,{force:true,recursive:true});});
 async function request(user,route,body,method){
  const headers={'oai-authenticated-user-id':user,'oai-authenticated-user-email':user+'@test.invalid'};
  if(body!==undefined&&!(body instanceof Uint8Array)){headers['content-type']='application/json';body=JSON.stringify(body);}
  return handleApi(new Request('https://desk.test/api/'+route,{headers,method:method||(body===undefined?'GET':'POST'),body}),env);
 }
 async function ok(...args){const result=await request(...args);assert.equal(result.status,200,await result.clone().text());return result.json();}
 for(const [user,format] of [['owner','brew'],['staff','brew'],['festival','fest']]){
  await ok(user,'format/choose',{...registrationDetails(user+'@test.invalid',format),format,role:'barista'});await approveFixture(DB,user);
 }
 const grant=uid();await ok('owner','grants/request',{id:grant,name:'Synthetic chunks',channel:'mcp',account:'staff',scopes:['training.read','invoices.read'],days:7});
 async function rpc(user,method,params={}){
  const result=await handleMcp(new Request('https://desk.test/mcp',{method:'POST',headers:{'content-type':'application/json','oai-authenticated-user-id':user,'oai-authenticated-user-email':user+'@test.invalid'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}),env);assert.equal(result.status,200);return (await result.json()).result;
 }
 const call=(name,args,user='staff')=>rpc(user,'tools/call',{name,arguments:args});
 async function publish(kind,name,mime,bytes){
  const file={id:uid(),name,mime,size:bytes.length},entry={id:uid(),kind,area:'bar',branch:'kirova',day:cafeDay(),title:'Synthetic source',body:kind==='writeoff'?JSON.stringify({items:[{name:'Synthetic',quantity:1,unit:'шт',reason:'Synthetic'}]}):'Synthetic text',...(kind==='invoices'&&{payment:'paid'}),files:[file]};
  await ok('owner','entry/begin',entry);const uploaded=await request('owner','entry/upload?id='+file.id,bytes,'PUT');assert.equal(uploaded.status,200,await uploaded.clone().text());await ok('owner','entry/publish',{id:entry.id});return file;
 }
 return {DB,ok,rpc,call,publish,grant};
}

test('bounded source chunks preserve PDF and Word bytes, offset and MIME; reads recheck grant, role and workspace',async t=>{
 const {DB,ok,rpc,call,publish,grant}=await fixture(t);
 const tools=(await rpc('staff','tools/list')).tools;assert(tools.some(tool=>tool.name==='read_file_chunk'));
 const pdf=pdfFile('Synthetic '.repeat(4000)),file=await publish('invoices','source.pdf','application/pdf',pdf);
 const parts=[];let offset=0;
 do{
  const result=await call('read_file_chunk',{file_id:file.id,offset});assert(!result.isError,JSON.stringify(result));const chunk=JSON.parse(result.content[0].text),bytes=Buffer.from(chunk.data,'base64');
  assert(bytes.length>0&&bytes.length<=24576);assert.equal(chunk.offset,offset);assert.equal(chunk.size,pdf.length);assert.equal(chunk.name,'source.pdf');assert.equal(chunk.mime,'application/pdf');assert(!JSON.stringify(chunk).includes('object_key'));parts.push(bytes);offset=chunk.next_offset;
 }while(offset!==null);
 assert.deepEqual(Buffer.concat(parts),pdf);
 assert((await call('read_image',{file_id:file.id})).isError);
 for(const offset of [-1,1.5,'0',Number.MAX_SAFE_INTEGER])assert((await call('read_file_chunk',{file_id:file.id,offset})).isError);
 const doc=officeFile(),word=await publish('training','source.docx',wordType,doc);
 assert((await call('read_file_chunk',{file_id:word.id})).isError);
 await ok('owner','role',{id:'staff',role:'manager'});
 const read=await call('read_file_chunk',{file_id:word.id});assert(!read.isError,JSON.stringify(read));assert.deepEqual(Buffer.from(JSON.parse(read.content[0].text).data,'base64'),Buffer.from(doc));
 await DB.prepare("UPDATE members SET active_format='fest' WHERE id='staff'").run();assert((await call('read_file_chunk',{file_id:word.id})).isError);
 await DB.prepare("UPDATE members SET active_format='brew' WHERE id='staff'").run();await ok('owner','role',{id:'staff',role:'barista'});assert((await call('read_file_chunk',{file_id:word.id})).isError);
 await ok('owner','grants/revoke',{id:grant});assert((await call('read_file_chunk',{file_id:file.id,offset:24576})).isError);
});

test('large original photo is returned in bounded chunks while read_image retains its 4MiB ceiling',async t=>{
 const {ok,call,publish}=await fixture(t);await ok('owner','role',{id:'staff',role:'manager'});
 const source=await readFile(new URL('./file-safety.test.mjs',import.meta.url),'utf8'),jpeg=Buffer.from(/const jpeg=Buffer.from\('([^']+)'/.exec(source)[1],'base64'),segments=[];
 for(let i=0;i<70;i++){const part=Buffer.alloc(65537,65);part[0]=255;part[1]=225;part.writeUInt16BE(65535,2);segments.push(part);}
 const bytes=Buffer.concat([jpeg.subarray(0,2),...segments,jpeg.subarray(2)]),photo=await publish('training','large.jpg','image/jpeg',bytes);
 assert(bytes.length>4*1024*1024);assert((await call('read_image',{file_id:photo.id})).isError);
 const first=await call('read_file_chunk',{file_id:photo.id});assert(!first.isError,JSON.stringify(first));const chunk=JSON.parse(first.content[0].text);assert.equal(chunk.next_offset,24576);assert.equal(chunk.size,bytes.length);assert.deepEqual(Buffer.from(chunk.data,'base64'),bytes.subarray(0,24576));
 const offset=bytes.length-17,last=await call('read_file_chunk',{file_id:photo.id,offset});assert(!last.isError);const tail=JSON.parse(last.content[0].text);assert.equal(tail.next_offset,null);assert.deepEqual(Buffer.from(tail.data,'base64'),bytes.subarray(offset));
});
