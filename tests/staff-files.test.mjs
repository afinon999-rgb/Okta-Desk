import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {deflateSync,inflateSync} from 'node:zlib';
import worker from '../dist/server/index.js';
import {database} from '../scripts/local-db.mjs';
import {localBucket} from '../scripts/local-bucket.mjs';
import {registrationDetails,approveFixture} from './registration-fixture.mjs';
import {cafeDay} from '../src/shared.js';
const uuid=()=>crypto.randomUUID();
import {mp4,pdfFile,pdfObjects,pdfObjectStreams} from './media-samples.mjs';
function scannedPdf(){
  const w=1600,h=1200,raw=Buffer.alloc(w*h*3);
  // Two wide bands ensure this is a real scan and reveal incorrect pixel order/rotation.
  for(let i=0;i<raw.length;i+=3){raw[i]=i<raw.length/2?180:45;raw[i+1]=80;raw[i+2]=25;}
  const image=deflateSync(raw).toString('hex')+'>',draw='q 400 0 0 300 0 0 cm /Scan Do Q';
  return pdfObjects(['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Resources << /XObject << /Scan 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /XObject /Subtype /Image /Width '+w+' /Height '+h+' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter [/ASCIIHexDecode /FlateDecode] /Length '+image.length+' >>\nstream\n'+image+'\nendstream',
    '<< /Length '+draw.length+' >>\nstream\n'+draw+'\nendstream']);
}
test('ordinary staff read documents and play lessons in-app, without original-file exports or non-invoice collection uploads',async t=>{
  const folder=await mkdtemp(path.join(tmpdir(),'desk-access-')),DB=database();
  t.after(async()=>{DB.close();await rm(folder,{recursive:true,force:true});});
  const env={DB,BUCKET:localBucket(folder),TEAM_OWNER_EMAIL:'owner@example.test'},origin='https://test.local';
  async function request(user,route,options={}){
    const headers={'oai-authenticated-user-id':user,'oai-authenticated-user-email':user+'@example.test',...options.headers};
    return worker.fetch(new Request(origin+'/api/'+route,{method:options.method||'GET',headers,body:options.body}),env);
  }
  const post=(user,route,fields)=>request(user,route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(fields)});
  for(const user of ['owner','staff']){
    assert.equal((await post(user,'format/choose',{...registrationDetails(user+'@example.test'),format:'brew',role:'barista'})).status,200);
    await approveFixture(DB,user);
  }
  const pdf=pdfFile(),id=uuid(),document={id,area:'bar',kind:'guide',title:'Coffee',steps:'',file:{type:'application/pdf',name:'coffee.pdf',data:pdf.toString('base64')}};
  assert.equal((await post('owner','material',document)).status,200);
  for(const route of ['file?id='+id,'file?id='+id+'&download=1','material-preview?id='+id])assert.equal((await request('staff',route)).status,403);
  const read=await request('staff','document-page?source=material&id='+id);assert.equal(read.status,200,await read.clone().text());
  assert.deepEqual(await read.json(),{page:1,pages:1,text:'Coffee recipe'});
  assert.equal((await request('staff','document-page?source=material&id='+id+'&page=2')).status,404);
  assert.deepEqual(Buffer.from(await (await request('owner','file?id='+id)).arrayBuffer()),pdf);
  // A legacy attachment with valid metadata and invalid contents cannot be exported, previewed or republished.
  await DB.prepare('UPDATE files SET contents=? WHERE material_id=?').bind(new Uint8Array(pdf.length).fill(32),id).run();
  assert.equal((await request('owner','file?id='+id,{method:'HEAD'})).status,415);
  assert.equal((await request('staff','document-page?source=material&id='+id)).status,415);
  assert.equal((await post('owner','material',{...document,edit:true,version:1,file:null,steps:'Исправление'})).status,415);
  const scanDoc={...document,id:uuid(),file:{...document.file,data:scannedPdf().toString('base64')}};
  assert.equal((await post('owner','material',scanDoc)).status,200);
  const scanned=await(await request('staff','document-page?source=material&id='+scanDoc.id)).json();
  assert.equal(scanned.text,'');assert.match(scanned.scan,/^data:image\/png;base64,/);
  const preview=Buffer.from(scanned.scan.split(',')[1],'base64');
  assert.deepEqual([preview.readUInt32BE(16),preview.readUInt32BE(20)],[1440,1080]);
  // Our single IDAT starts at byte 41, after the signature and IHDR.
  const raster=inflateSync(preview.subarray(41,41+preview.readUInt32BE(33)));
  assert.deepEqual([...raster.subarray(0,4)],[0,180,80,25]);
  assert.deepEqual([...raster.subarray(-3)],[45,80,25]);
  assert.equal((await request('staff','file?id='+scanDoc.id)).status,403);
  const video=mp4;
  const entry=kind=>({id:uuid(),kind,area:'bar',branch:'kirova',day:cafeDay(),title:'Урок',body:'Описание',
    files:[{id:uuid(),name:'lesson.mp4',mime:'video/mp4',size:video.length}]});
  const add=async(user,value,bytes)=>{
    assert.equal((await post(user,'entry/begin',value)).status,200);
    assert.equal((await request(user,'entry/upload?id='+value.files[0].id,{method:'PUT',body:bytes})).status,200);
    assert.equal((await post(user,'entry/publish',{id:value.id})).status,200);
  };
  assert.equal((await post('staff','entry/begin',entry('content'))).status,400);
  assert.equal((await post('staff','entry/begin',entry('training'))).status,403);
  const lesson=entry('training');await add('owner',lesson,video);
  const key=lesson.files[0].id;
  for(const requestOptions of [{},{method:'HEAD'},{headers:{Range:'bytes=2-4'}}]){
    assert.equal((await request('staff','attachment?id='+key,requestOptions)).status,403);
  }
  assert.equal((await request('staff','media-preview?id='+key+'&download=1')).status,403);
  assert.equal((await request('staff','media-preview?id='+key,{headers:{'Sec-Fetch-Mode':'navigate','Sec-Fetch-Dest':'document'}})).status,403);
  const chunk=await request('staff','media-preview?id='+key,{headers:{'Sec-Fetch-Dest':'video',Range:'bytes=4-7'}});
  assert.equal(chunk.status,206);assert.equal(await chunk.text(),'ftyp');assert.equal(chunk.headers.get('Content-Disposition'),'inline');
  assert.match(chunk.headers.get('Cache-Control'),/no-store/);
  const uploaded=entry('training');uploaded.files=[{id:uuid(),name:'manual.pdf',mime:'application/pdf',size:pdf.length}];
  await add('owner',uploaded,pdf);
  assert.equal((await request('staff','media-preview?id='+uploaded.files[0].id)).status,403);
  const manual=await request('staff','document-page?source=training&id='+uploaded.files[0].id);
  assert.deepEqual(await manual.json(),{page:1,pages:1,text:'Coffee recipe'});
  const modernBytes=pdfObjectStreams({predictor:true}),modern=entry('training');
  modern.files=[{id:uuid(),name:'modern.pdf',mime:'application/pdf',size:modernBytes.length}];
  await add('owner',modern,modernBytes);
  const resumed=await(await post('owner','entry/begin',modern)).json();
  assert.equal(resumed.ready,true);assert.deepEqual(resumed.uploaded,[modern.files[0].id]);
  assert.equal((await post('owner','entry/publish',{id:modern.id})).status,200);
  const modernRead=await request('staff','document-page?source=training&id='+modern.files[0].id);
  assert.equal(modernRead.status,200,await modernRead.clone().text());
  assert.deepEqual(await modernRead.json(),{page:1,pages:1,text:'Modern lesson'});
  const invoice=entry('invoices');invoice.payment='paid';invoice.files=[{id:uuid(),name:'invoice.pdf',mime:'application/pdf',size:pdf.length}];
  await add('staff',invoice,pdf);
  assert.deepEqual(Buffer.from(await(await request('staff','attachment?id='+invoice.files[0].id+'&download=1')).arrayBuffer()),pdf);
  assert.equal((await request('staff','document-page?source=training&id='+invoice.files[0].id)).status,404);
});
