import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {preparePhotoCollection} from '../src/client/photo-collection.js';
import {prepareCompatiblePhoto,safePhotoRejection} from '../src/client/compatible-photo.js';
import {chatFileLimit} from '../src/chat-files.js';
import {draftKey,editDraft,prepareSend,replaceRejectedDraftPhotos,readDraft,forgetDrafts} from '../src/client/drafts.js';
const jpeg=Buffer.from(/const jpeg=Buffer.from\('([^']+)'/.exec(readFileSync('tests/file-safety.test.mjs','utf8'))[1],'base64');
function padded(size){const segments=[];let left=size-jpeg.length;while(left>4){const length=Math.min(65535,left-2),part=Buffer.alloc(length+2);part[0]=255;part[1]=225;part.writeUInt16BE(length,2);segments.push(part);left-=part.length;}return Buffer.concat([jpeg.subarray(0,2),...segments,jpeg.subarray(2)]);}
const file=(size=jpeg.length,name='photo.jpg')=>new File([size===jpeg.length?jpeg:padded(size)],name,{type:'image/jpeg'});
function canvas(t){const oldImage=globalThis.Image,oldDocument=globalThis.document;let decodes=0;
 globalThis.Image=class{naturalWidth=2;naturalHeight=2;async decode(){decodes++;}};
 globalThis.document={createElement:()=>({getContext:()=>({drawImage(){},fillRect(){}}),toBlob:callback=>callback(new Blob([jpeg],{type:'image/jpeg'}))})};
 t.after(()=>{if(oldImage===undefined)delete globalThis.Image;else globalThis.Image=oldImage;if(oldDocument===undefined)delete globalThis.document;else globalThis.document=oldDocument;});return ()=>decodes;
}
test('seven and ten healthy photos remain original bytes, eleven is rejected before conversion',async t=>{
 const calls=canvas(t);for(const count of [7,10]){const source=Array.from({length:count},(_,i)=>file(jpeg.length,'photo-'+i+'.jpg')),result=await preparePhotoCollection(source);assert.deepEqual(result.files,source);assert.equal(result.reduced,false);assert.equal(calls(),0);}
 await assert.rejects(preparePhotoCollection(Array.from({length:11},()=>file())),/10 фото/);assert.equal(calls(),0);
});
test('one heavy JPEG and aggregate above 15MiB produce bounded local copies without changing originals',async t=>{
 const calls=canvas(t),heavy=file(17*1024*1024,'Длинное имя '.repeat(30)+'.jpg'),size=heavy.size,bytes=await heavy.arrayBuffer();
 const result=await preparePhotoCollection([heavy]);assert.ok(result.size<=chatFileLimit);assert.equal(result.reduced,true);assert.equal(heavy.size,size);assert.deepEqual(await heavy.arrayBuffer(),bytes);assert.ok(result.files[0].name.length<=180);assert.equal(calls(),1);
 const source=Array.from({length:10},(_,i)=>file(Math.ceil(1.6*1024*1024),'set-'+i+'.jpg')),set=await preparePhotoCollection(source);assert.ok(set.size<=chatFileLimit);assert.ok(set.files.some((photo,i)=>photo===source[i]));assert.ok(set.files.some((photo,i)=>photo!==source[i]));
 const repeated=await preparePhotoCollection(source);assert.deepEqual(repeated.files,set.files);assert.equal(repeated.size,set.size);
});
test('smaller budget cannot reuse an oversized cached copy; explicit structural fallback coalesces only once',async t=>{
 const calls=canvas(t),source=file(2*1024*1024);assert.equal(await prepareCompatiblePhoto(source,20*1024*1024),source);
 const copy=await prepareCompatiblePhoto(source,1024*1024);assert.equal(calls(),1);await assert.rejects(prepareCompatiblePhoto(copy,Math.floor(jpeg.length/2)));assert.ok(calls()>1);
 const other=file();const before=calls(),copies=await Promise.all([prepareCompatiblePhoto(other,chatFileLimit,{force:true}),prepareCompatiblePhoto(other,chatFileLimit,{force:true})]);assert.equal(copies[0],copies[1]);assert.equal(calls(),before+1);assert.equal(safePhotoRejection({status:415,code:'unsupported_file_structure'},copies[0]),false);
});
test('animated GIF over the wire budget is retained and refused instead of flattened',async t=>{
 const calls=canvas(t),animated=new File([Buffer.from('GIF89a'),new Uint8Array(16*1024*1024)],'animated.gif',{type:'image/gif'}),size=animated.size;
 await assert.rejects(preparePhotoCollection([animated]),/анимацию не уменьшаем/);assert.equal(animated.size,size);assert.equal(calls(),0);
 await assert.rejects(preparePhotoCollection([file(21*1024*1024)]),/20 МБ/);assert.equal(calls(),0);
});
test('known rejected photo replacement retains operation token; a changed caption blocks stale replacement',()=>{
 const oldWindow=globalThis.window;globalThis.window={sessionStorage:{getItem:()=>null,setItem(){},removeItem(){}}};
 try{const key=draftKey('fixture157','room'),source=file();editDraft(key,{text:'Подпись',files:[source,source]});const first=prepareSend(key),copy=file(jpeg.length,'copy.jpg');assert.equal(replaceRejectedDraftPhotos(key,first.token,[copy,source]),true);assert.equal(prepareSend(key).token,first.token);assert.equal(readDraft(key).text,'Подпись');editDraft(key,{text:'Изменено'});assert.equal(replaceRejectedDraftPhotos(key,first.token,[source]),false);assert.equal(readDraft(key).text,'Изменено');forgetDrafts('fixture157');}finally{if(oldWindow===undefined)delete globalThis.window;else globalThis.window=oldWindow;}
});
test('single independent photo form replaces bytes only once after certain 415, preserves identity, and stops on account/screen change',async t=>{
 canvas(t);const {sendCompatiblePhotoForm}=await import('../src/client/compatible-photo.js'),{setClientWorkspace}=await import('../src/client/api.js');
 for(const mode of ['structural','repeated','unknown','bundle','account','screen']){
  setClientWorkspace('brew','fixture157-a');const form=new FormData();form.set('id','same-id');form.set('operation','same-token');form.set('version','4');form.set('file',file());if(mode==='bundle')form.append('attachment',file());let calls=0,copies=0,current=true;
  const send=async body=>{calls++;assert.equal(body.get('id'),'same-id');assert.equal(body.get('operation'),'same-token');assert.equal(body.get('version'),'4');if(calls===1){if(mode==='account')setClientWorkspace('brew','fixture157-b');if(mode==='screen')current=false;throw Object.assign(Error('rejected'),mode==='unknown'?{status:503}:{status:415,code:'unsupported_file_structure'});}if(mode==='repeated')throw Object.assign(Error('rejected'),{status:415,code:'unsupported_file_structure'});return {accepted:true};};
  const task=sendCompatiblePhotoForm(form,send,chatFileLimit,{current:()=>current,onCopy:()=>copies++});if(mode==='structural')assert.deepEqual(await task,{accepted:true});else await assert.rejects(task);
  assert.equal(calls,['structural','repeated'].includes(mode)?2:1,mode);assert.equal(copies,['structural','repeated'].includes(mode)?1:0,mode);
 }
});

test('Apple HEIC and HEIF retain original bytes; certain structural refusal converts only static stills',async t=>{
 const calls=canvas(t),{readFile}=await import('node:fs/promises'),heic=await readFile(new URL('./fixtures/media134/scene.heic',import.meta.url));
 for(const mime of ['image/heic','image/heif']){
  const bytes=Buffer.from(heic);if(mime==='image/heif'){for(let p=8;p<bytes.readUInt32BE(0);p+=4)if(p!==12)bytes.write('mif1',p,4,'ascii');}
  const original=new File([bytes],mime==='image/heic'?'Apple.HEIC':'Apple.heif',{type:mime});
  const result=await preparePhotoCollection([original]);assert.equal(result.files[0],original);assert.equal(safePhotoRejection({status:415,code:'unsupported_file_structure'},original),true);
  const copy=await prepareCompatiblePhoto(original,chatFileLimit,{force:true});assert.equal(copy.type,'image/jpeg');assert.equal(copy.name,'Apple.jpg');assert.deepEqual(await original.arrayBuffer(),bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
 }
 assert.equal(calls(),2);
 const animated=Buffer.from(heic);animated.write('msf1',8,4,'ascii');const motion=new File([animated],'Motion.heif',{type:'image/heif'});
 await assert.rejects(prepareCompatiblePhoto(motion,chatFileLimit,{force:true}),/движением/);assert.equal(calls(),2);
});

test('Live Photo selection keeps its paired MOV, canonical photo order and original draft on rejection',async()=>{
 const {readFile}=await import('node:fs/promises'),movie=await readFile(new URL('./fixtures/ios-camera-note.mov',import.meta.url)),photo=file(jpeg.length,'Apple.JPG'),mov=new File([movie],'Apple.MOV',{type:'video/quicktime'});
 for(const selected of [[photo,mov],[mov,photo]]){const result=await preparePhotoCollection(selected);assert.deepEqual(result.files,[photo,mov]);}
 const wrong=new File([movie],'Other.MOV',{type:'video/quicktime'});await assert.rejects(preparePhotoCollection([photo,wrong]),/одинаковым именем до точки/);
 const huge=new File([new Uint8Array(chatFileLimit)],'Apple.MOV',{type:'video/quicktime'});await assert.rejects(preparePhotoCollection([photo,huge]),/целиком.*15 МБ/);assert.equal(huge.size,chatFileLimit);
});

test('ordinary JPEG copies retain their suffix; only paired preparation restores the still stem and source map',async t=>{
 canvas(t);const {originalPhoto,isPreparedPhoto,nameLivePhotoCopy}=await import('../src/client/compatible-photo.js'),{readFile}=await import('node:fs/promises'),movie=await readFile(new URL('./fixtures/ios-camera-note.mov',import.meta.url));
 const source=new File([jpeg,'extra'],'Live.jpg',{type:'image/jpeg'}),mov=new File([movie],'Live.MOV',{type:'video/quicktime'});
 const ordinary=await prepareCompatiblePhoto(source,chatFileLimit);assert.equal(ordinary.name,'Live (копия).jpg');assert.equal(originalPhoto(ordinary),source);
 const prepared=await preparePhotoCollection([mov,source]);assert.equal(prepared.files[0].name,'Live.jpg');assert.equal(prepared.files[1],mov);assert.equal(originalPhoto(prepared.files[0]),source);assert(isPreparedPhoto(prepared.files[0]));assert.equal(safePhotoRejection({status:415,code:'unsupported_file_structure'},prepared.files[0]),false);
 const forced=await prepareCompatiblePhoto(source,chatFileLimit,{force:true});assert.equal(forced.name,'Live (копия).jpg');const pair=nameLivePhotoCopy([forced,mov]);assert.equal(pair[0].name,'Live.jpg');assert.equal(pair[1],mov);assert.equal(originalPhoto(pair[0]),source);assert(isPreparedPhoto(pair[0]));
 const wrong=new File([movie],'Other.MOV',{type:'video/quicktime'});assert.equal(nameLivePhotoCopy([forced,wrong])[0],forced);assert.equal(forced.name,'Live (копия).jpg');
});
