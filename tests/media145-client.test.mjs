import {watchWrite} from '../src/client/section-diagnostics.js';
import {beginWebRequest} from '../src/client/api.js';
import {requestDeadline} from '../src/client/request-deadline.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {transform} from 'esbuild';
import {prepareUploadFile,clipboardMediaFiles,uploadFileName} from '../src/client/upload-file.js';
import {chatFileType,chatMediaType,chatAlbumCount,chatFileLimit,chatFileAccept,chatMediaAccept} from '../src/chat-files.js';
import {avatarImageLimit,photoLimit} from '../src/collections.js';
const source=file=>readFile(new URL('../src/client/'+file,import.meta.url),'utf8');
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
async function isolated(code,bindings){
 bindings={beginWebRequest,requestDeadline,watchWrite,...bindings};
 const built=await transform(code,{loader:'jsx',format:'cjs',target:'es2022'}),module={exports:{}};
 new Function(...Object.keys(bindings),'module','exports',built.code)(...Object.values(bindings),module,module.exports);return module.exports;
}
const element=(type,props,...children)=>({type,props:{...props,children:children.flat(Infinity)}});
function nodes(node){return !node||typeof node!=='object'?[]:[node,...(node.props?.children||[]).flatMap(nodes)];}
async function composer(){
 const text=await source('chat.jsx'),state={error:'',pending:null,reply:{seq:3},sends:[],draft:{text:'Текст',file:new File(['old'],'previous.jpg'),token:'token',mentions:[]}};
 const bindings={directTool:null,schedulePress:{},sendRequest:{current:null},photoAttempt:{current:0},currentDraftKey:{current:'room'},filePreparationRef:{current:null},key:'room',alive:{current:true},lock:{current:false},
  saving:false,preparingJpeg:false,photoPending:false,photoReduction:null,photoProgress:'',readOnly:false,moderation:{},selfMute:null,fileHint:state.draft.file,file:state.draft.file,draft:'Текст',material:'',reply:state.reply,
  topic:{id:'room'},data:{region:'kmv'},personal:false,chatFileLimit,chatFileType,chatMediaType,chatAlbumCount,preparePhotoCollection:async files=>({files}),isPreparedPhoto:()=>false,safePhotoRejection:()=>false,setPhotoProgress:()=>{},
  readDraft:()=>state.draft,editDraft:(_key,values)=>{Object.assign(state.draft,values);},prepareSend:()=>state.draft,
  normalizedMessage:row=>({body:row.text}),finishSend:()=>{},setReply:value=>{state.reply=value;},setSaving:()=>{},setPreparingJpeg:()=>{},setJpegRecovery:()=>{},setJpegReady:()=>{},
  setSaveError:value=>{state.error=value;},setFilePreparation:value=>{state.pending=value;},prepareUploadFile,
  api:async(_path,form)=>{state.sends.push(form.get('file'));bindings.alive.current=false;},FormData};
 bindings.writeChatMessage=(...args)=>bindings.api(...args);
 const choose=text.slice(text.indexOf('  async function chooseComposerFile('),text.indexOf('  function pasteComposerFile'));
 const send=text.slice(text.indexOf('  async function send(e)'),text.indexOf('  async function sendSticker'));
 const build=()=>new Function(...Object.keys(bindings),choose+send+';return {choose:chooseComposerFile,send};')(...Object.values(bindings));
 const cancelCode=/onClick=\{\(\)=>\{(photoAttempt\.current\+\+;filePreparationRef\.current=null;setFilePreparation\(null\);[^}]+editDraft\(key,\{file:null,photoPending:false,photoReduction:null\}\);)\}\}/.exec(text)?.[1];assert(cancelCode);
 const cancel=()=>new Function(...Object.keys(bindings),cancelCode)(...Object.values(bindings));
 const contextCode=text.slice(text.indexOf('  if(currentDraftKey.current!==key)'),text.indexOf('  const preparingFile='));
 const context=key=>new Function(...Object.keys(bindings),contextCode)(...Object.values({...bindings,key}));
 return {state,bindings,build,cancel,context,text};
}
const submit=()=>({preventDefault(){},nativeEvent:{isComposing:false},key:'Enter',ctrlKey:true});
test('new selection synchronously blocks submit and keyboard before React renders, then sends only the prepared file',async()=>{
 const f=await composer(),waiting=deferred();f.bindings.prepareUploadFile=()=>waiting.promise;
 const handlers=f.build(),fresh=new File(['fresh'],'fresh.jpg');const choosing=handlers.choose(fresh);
 assert.equal(f.state.pending.file,fresh);
 await handlers.send(submit());assert.equal(f.state.sends.length,0);
 const keyboardCode=/onKeyDown=\{(e=>\{if\(mention\.onKeyDown[\s\S]+?)\}\}\/\>/.exec(f.text)[1]+'}';
 new Function('mention','send','return '+keyboardCode)({onKeyDown:()=>false},handlers.send)(submit());assert.equal(f.state.sends.length,0);
 waiting.resolve({file:fresh});await choosing;assert.equal(f.state.pending,null);assert.equal(f.state.draft.file,fresh);
 await handlers.send(submit());assert.equal(f.state.sends.length,1);assert.equal(f.state.sends[0].name,'fresh.jpg');assert.equal(await f.state.sends[0].text(),'fresh');
});
test('last choice wins and cancellation, room ABA changes, unmount and late read errors cannot revive a previous file',async()=>{
 for(const mode of ['newer','cancel','room','unmount']){
  const f=await composer(),old=deferred(),fresh=new File(['fresh'],'fresh.jpg');let count=0;
  f.bindings.prepareUploadFile=()=>++count===1?old.promise:Promise.resolve({file:fresh});const handlers=f.build();const first=handlers.choose(new File(['late'],'late.jpg'));
  if(mode==='newer')await handlers.choose(fresh);
  if(mode==='cancel')f.cancel();
  if(mode==='room'){f.context('other');f.context('room');}
  if(mode==='unmount')f.bindings.alive.current=false;
  old.reject(Error('late read'));await first;
  assert.equal(f.state.error,'',mode);
  assert.equal(f.state.draft.file?.name,mode==='newer'?'fresh.jpg':mode==='cancel'?undefined:'late.jpg',mode);
  assert.equal(f.state.reply.seq,3);assert.equal(f.state.draft.text,'Текст');
 }
});
test('invalid selections and read failures retain the exact visible original with caption and allow removing it',async()=>{
 for(const [file,message] of [[new File([],'empty.jpg'),'непустой файл'],[new File(['bad'],'wrong.exe'),'Выберите фото']]){
  const f=await composer();await f.build().choose(file);assert.match(f.state.error,new RegExp(message));assert.equal(f.state.draft.file.name,file.name);assert.equal(f.state.pending,null);
 }
 const f=await composer();f.bindings.prepareUploadFile=async()=>{throw Error('read');};await f.build().choose(new File(['bytes'],'fresh.jpg'));
 assert.match(f.state.error,/read/);assert.equal(f.state.draft.file.name,'fresh.jpg');f.cancel();assert.equal(f.state.draft.file,null);assert.equal(f.state.draft.text,'Текст');assert.equal(f.state.reply.seq,3);
});
test('the existing attachment row shows the new filename, live status and cancel, and submit is disabled',async()=>{
 const f=await composer(),text=f.text;
 const row=text.slice(text.indexOf('      {(!files?.length||Boolean(preparingFile))'),text.indexOf('      {jpegReady===file'));
 const button=/<button type="submit" disabled=[\s\S]*?<\/button>/.exec(text)[0];
 const sendLabel=/const sendLabel=[^;]+;/.exec(text)[0];
 const {render}=await isolated('export function render(publishing,saving){'+sendLabel+'return (<>'+row+'{'+button+'}</>);}',{React:{createElement:element,Fragment:'fragment'},preparingFile:new File(['fresh'],'fresh.jpg'),
  files:null,fileHint:{name:'previous.jpg'},file:new File(['old'],'previous.jpg'),saving:false,preparingJpeg:false,draft:'Text',material:'',Paperclip:'Paperclip',X:'X',IconButton:'IconButton',ChatPlane:'ChatPlane',LoaderCircle:'Loader',bytesLabel:()=>'',...f.bindings});
 const rendered=nodes(render(false,false));assert(rendered.some(node=>node.props.children?.includes('fresh.jpg')));
 assert(!rendered.some(node=>node.props.children?.includes('previous.jpg')));assert(rendered.some(node=>node.props.role==='status'&&node.props.children.includes('Готовим файл…')));
 assert(rendered.find(node=>node.props.label==='Убрать файл'));
 for(const [publishing,idle,busy] of [[false,'Отправить сообщение','Отправляем сообщение'],[true,'Опубликовать объявление','Публикуем объявление']]){
  for(const saving of [false,true]){
   const submit=nodes(render(publishing,saving)).find(node=>node.type==='button'&&node.props.type==='submit');
   assert.equal(submit.props.disabled,true);
   assert.equal(submit.props['aria-busy'],saving);
   assert.equal(submit.props['aria-label'],saving?busy:idle);
  }
 }
});
test('180-unit names preserve bytes, MIME, extensions and Unicode graphemes',async()=>{
 // Signature-only inputs exercise client metadata only. Server full-container tests are separate.
 for(const [bytes,ext,type] of [[Buffer.from([137,80,78,71,13,10,26,10]),'.png','image/png'],[Buffer.from('plain text'),'.txt','text/plain']]){
  for(const length of [180,181,200]){
   const name='я'.repeat(length-ext.length)+ext,input=new File([bytes],name,{type}),prepared=await prepareUploadFile(input);
   assert(prepared.file.name.length<=180);assert(prepared.file.name.endsWith(ext));assert.equal(prepared.file.type,type);assert.deepEqual(Buffer.from(await prepared.file.arrayBuffer()),bytes);
   if(length===180)assert.equal(prepared.file.name,name);
  }
 }
 const unicode=uploadFileName('e\u0301👨‍👩‍👧‍👦'.repeat(30)+'.JPEG');assert(unicode.length<=180);assert(unicode.endsWith('.JPEG'));assert.equal(unicode.isWellFormed(),true);
 assert(!unicode.endsWith('\u200d.JPEG'));
});
test('mixed clipboard preserves native text and discovers JPEG/MP4 with absent names and octet-stream MIME',async()=>{
 const jpeg=await readFile(new URL('./fixtures/media134/scene.jpeg',import.meta.url)),mp4=await readFile(new URL('./fixtures/blue-frame.mp4',import.meta.url));
 const files=[new File(['plain'],'note.txt',{type:'text/plain'}),new File([jpeg],'image',{type:'application/octet-stream'}),new File([mp4],'movie',{type:'application/octet-stream'})];
 const prepared=await clipboardMediaFiles(files);assert.deepEqual(prepared.map(file=>file.type),['image/jpeg','video/mp4']);assert.equal(await prepared[0].arrayBuffer().then(Buffer.from).then(bytes=>bytes.equals(jpeg)),true);
 const text=await source('staff-desk.jsx'),paste=text.slice(text.indexOf('  async function pasteImage'),text.indexOf('  const existingImage='));
 const chosen=[],extras=[];let prevented=false;
 const bindings={pending:()=>false,busy:false,adding:false,preparing:false,pasteLock:{current:false},selection:{current:0},editorAlive:{current:true},setAdding:()=>{},setExtraError:()=>{},clipboardMediaFiles,
  file:null,item:null,removeImage:false,choose:async file=>chosen.push(file),addAttachments:async files=>extras.push(...files)};
 const pasteImage=new Function(...Object.keys(bindings),paste+';return pasteImage;')(...Object.values(bindings));
 await pasteImage({clipboardData:{files,getData:()=> 'Preserve text'},preventDefault(){prevented=true;}});
 assert.equal(prevented,false);assert.equal(chosen.length,0);assert.deepEqual(extras.map(file=>file.type),['image/jpeg','video/mp4']);
});
test('sticker selection normalizes wrong/empty MIME, preserving animated GIF/WebP bytes and size limits',async()=>{
 const text=await source('custom-stickers.jsx'),choose=text.slice(text.indexOf('  async function choose(file)'),text.indexOf('  async function add()'));
 const png=Buffer.from([137,80,78,71,13,10,26,10]),jpeg=await readFile(new URL('./fixtures/media134/scene.jpeg',import.meta.url)),gif=await readFile(new URL('./fixtures/animated-sticker.gif',import.meta.url));
 const webp=Buffer.from('RIFF0000WEBPbytes');
 for(const [bytes,expected] of [[png,'image/png'],[jpeg,'image/jpeg'],[gif,'image/gif'],[webp,'image/webp']])for(const type of ['', 'application/octet-stream','text/plain']){
  let draft,error='';const bindings={lock:{current:false},setBusy:()=>{},setError:value=>error=value,setDraft:value=>draft=value,bytesLabel:()=>'',photoLimit,avatarImageLimit,prepareUploadFile,
   prepareCameraPhoto:async file=>({file}),Image:class {naturalWidth=20;naturalHeight=20;async decode(){}},URL};
  const handler=new Function(...Object.keys(bindings),choose+';return choose;')(...Object.values(bindings));await handler(new File([bytes],'camera',{type}));
  assert.equal(error,'');assert.equal(draft.file.type,expected);assert.deepEqual(Buffer.from(await draft.file.arrayBuffer()),bytes);
  if(expected==='image/gif'||expected==='image/webp'){await handler(new File([bytes,new Uint8Array(avatarImageLimit)],'camera',{type}));assert.match(error,/Анимированный стикер/);}
 }
});
test('chunk upload handles non-JSON part errors without resetting its session and skips status only after confirmed completion',async()=>{
 const text=(await source('chunk-upload.js')).replace(/^import .*\n/gm,'');let errorStatus=502,mode='html',beginIds=[],statusReads=0,partCalls=0,finishCalls=0;
 const {uploadChunks}=await isolated(text,{sessionHeaders:()=>({'X-Okta-Account':'test'}),api:async(path,body)=>{
  if(path==='uploads/begin'){beginIds.push(body.id);return {received:mode==='retry'?1:0,parts:mode==='retry'?[0]:[],complete:false};}
  if(path==='uploads/finish'){finishCalls++;return mode==='checking'?{checking:true}:{complete:true};}
  if(path.startsWith('uploads/status')){statusReads++;return {complete:true};}
  throw Error(path);
 },fetch:async()=>{partCalls++;if(mode==='network')throw TypeError('Failed to fetch');return mode==='html'?new Response('<html>bad gateway</html>',{status:errorStatus}):Response.json({});}});
 const file=new File(['a'],'file.mp4');
 for(const status of [200,401,502]){errorStatus=status;await assert.rejects(uploadChunks({target:'support'},file),error=>error.status===status&&/Повторите загрузку/.test(error.message)&&!(error instanceof SyntaxError));}
 mode='network';await assert.rejects(uploadChunks({target:'support'},file),/Пропала связь.*повторите загрузку/);
 mode='retry';await uploadChunks({target:'support'},file);assert(beginIds.every(id=>id===beginIds[0]));assert.equal(partCalls,4);assert.equal(statusReads,0);assert.equal(finishCalls,1);
 mode='checking';await uploadChunks({target:'support'},new File(['b'],'other.mp4'));assert.equal(statusReads,1);
});

test('cancellation remains authoritative even when finish returns complete immediately',async()=>{
 const text=(await source('chunk-upload.js')).replace(/^import .*\n/gm,'');let upload;
 const file=new File(['a'],'file.mp4');
 upload=await isolated(text,{sessionHeaders:()=>({}),api:async(path)=>{
  if(path==='uploads/begin')return {received:1,parts:[0],complete:false};
  if(path==='uploads/finish'){upload.cancelFileUploads(file);return {complete:true};}
  if(path==='uploads/cancel')return {};
  throw Error(path);
 },fetch:async()=>{throw Error('part must not repeat');}});
 await assert.rejects(upload.uploadChunks({target:'support'},file),/отменена/);
});

test('recognized source and its canonical File alias share header work across paste and camera preparation',async()=>{
 const jpeg=await readFile(new URL('./fixtures/media134/scene.jpeg',import.meta.url));let reads=0;
 class CountedFile extends File {slice(...args){reads++;return super.slice(...args);}}
 const original=new CountedFile([jpeg],'clipboard',{type:'application/octet-stream'});
 const [first,second]=await Promise.all([prepareUploadFile(original),prepareUploadFile(original)]);
 assert.equal(first,second);assert.equal(reads,1);assert.notEqual(first.file,original);
 let aliasReads=0;const slice=first.file.slice.bind(first.file);first.file.slice=(...args)=>{aliasReads++;return slice(...args);};
 const pasted=await clipboardMediaFiles([original]);assert.equal(pasted[0],first.file);
 const {prepareCameraPhoto}=await import('../src/client/camera-photo.js');
 const photo=await prepareCameraPhoto(pasted[0]);assert.equal(photo.file,first.file);
 assert.equal(await prepareUploadFile(first.file),first);assert.equal(reads,1);assert.equal(aliasReads,0);
 const other=new CountedFile([jpeg],'clipboard',{type:'application/octet-stream'});await prepareUploadFile(other);assert.equal(reads,2,'identity, not metadata, scopes reuse');
});
test('transient file read failures are not retained, and unknown declarations do not certify bytes',async()=>{
 let reads=0;const file=new File(['text'],'note.txt',{type:'text/plain'}),slice=file.slice.bind(file);
 file.slice=(...args)=>{reads++;if(reads===1)return {arrayBuffer:async()=>{throw Error('transient');}};return slice(...args);};
 await assert.rejects(prepareUploadFile(file),/transient/);const next=await prepareUploadFile(file);assert.equal(next.file,file);assert.equal(reads,2);
 await prepareUploadFile(file);assert.equal(reads,2);
 const unknown=await prepareUploadFile(new File(['not an image'],'wrong.exe',{type:'application/octet-stream'}));assert.equal(unknown.mime,'');
});
test('camera capture never leaks into the combined gallery or file picker, and JFIF stays available in both',async()=>{
 const jpeg=await readFile(new URL('./fixtures/media134/scene.jpeg',import.meta.url));
 const {file}=await prepareUploadFile(new File([jpeg],'sample.jfif',{type:'image/jpeg'}));
 assert(chatFileAccept.split(',').includes('.jfif'));assert.equal(chatMediaType(file.name),'image/jpeg');
 assert.equal(chatMediaAccept,'image/*,video/*');
 const chat=await source('chat.jsx'),code=chat.slice(chat.indexOf('  function pickAttachment('),chat.indexOf('\n  }',chat.indexOf('  function pickAttachment('))+4);
 const picks=[],input={setAttribute(k,v){this[k]=v;},removeAttribute(k){delete this[k];},click(){picks.push([this.accept,this.multiple,this.capture]);}};
 const choose=new Function('filePicker','lock','setPanel',code+';return pickAttachment;')({current:input},{current:false},()=>{});
 choose('image/*',true);choose(chatMediaAccept);choose('image/*',true);choose(chatFileAccept);
 const camera=['image/*',false,'environment'];
 assert.deepEqual(picks,[camera,[chatMediaAccept,true,undefined],camera,[chatFileAccept,true,undefined]]);
});

test('all failed clipboard media reads show a retry error without consuming text or old attachments',async()=>{
 const bad=new File(['bytes'],'camera',{type:'application/octet-stream'});bad.slice=()=>({arrayBuffer:async()=>{throw Error('read');}});
 await assert.rejects(clipboardMediaFiles([new File(['text'],'note.txt'),bad]),/прочитать вложение из буфера/);
 const text=await source('staff-desk.jsx'),paste=text.slice(text.indexOf('  async function pasteImage'),text.indexOf('  const existingImage='));
 let error='',prevented=false,calls=0;
 const bindings={pending:()=>false,busy:false,adding:false,preparing:false,pasteLock:{current:false},selection:{current:0},editorAlive:{current:true},setAdding:()=>{},setExtraError:value=>error=value,clipboardMediaFiles,
  file:null,item:null,removeImage:false,choose:async()=>{calls++;},addAttachments:async()=>{calls++;}};
 const pasteImage=new Function(...Object.keys(bindings),paste+';return pasteImage;')(...Object.values(bindings));
 await pasteImage({clipboardData:{files:[bad],getData:()=> 'Text'},preventDefault(){prevented=true;}});
 assert.match(error,/Вставьте.*ещё раз/);assert.equal(calls,0);assert.equal(prevented,false);assert.equal(bindings.pasteLock.current,false);
});
test('aborting a rejected part fetch reports cancellation rather than a network error',async()=>{
 const text=(await source('chunk-upload.js')).replace(/^import .*\n/gm,'');let upload;
 const file=new File(['a'],'file.mp4');
 upload=await isolated(text,{sessionHeaders:()=>({}),api:async(path)=>{
  if(path==='uploads/begin')return {received:0,parts:[],complete:false};
  if(path==='uploads/cancel')return {};
  throw Error(path);
 },fetch:async()=>{upload.cancelFileUploads(file);throw TypeError('Failed to fetch');}});
 await assert.rejects(upload.uploadChunks({target:'support'},file),error=>/Загрузка отменена/.test(error.message)&&!/Пропала связь/.test(error.message));
});
for(const reverse of [false,true])test(`mixed clipboard is atomic when expected MP4 is unreadable, order ${reverse?'MP4/JPEG':'JPEG/MP4'}`,async()=>{
 const jpeg=await readFile(new URL('./fixtures/media134/scene.jpeg',import.meta.url)),mp4=await readFile(new URL('./fixtures/blue-frame.mp4',import.meta.url));
 const photo=new File([jpeg],'fresh.jpg',{type:'image/jpeg'}),movie=new File([mp4],'fresh.mp4',{type:'application/octet-stream'});
 let unreadable=true;const slice=movie.slice.bind(movie);movie.slice=(...args)=>unreadable?{arrayBuffer:async()=>{throw Error('unreadable MP4');}}:slice(...args);
 const foreign=new File(['text'],'note.txt',{type:'text/plain'});
 const files=reverse?[movie,photo,foreign]:[photo,movie,foreign];
 const text=await source('staff-desk.jsx'),paste=text.slice(text.indexOf('  async function pasteImage'),text.indexOf('  const existingImage='));
 const {reportMultipartLimit}=await import('../src/support.js');
 const appendReportMedia=new Function('reportMultipartLimit',text.slice(text.indexOf('async function appendReportMedia'),text.indexOf('function ReportPhotoPicker'))+';return appendReportMedia;')(reportMultipartLimit);
 const submitBody=/useReportSubmit\(async\(\)=>\{([\s\S]*?)\},saved\);/.exec(text.slice(text.indexOf('function ReportEditor')))[1];
 const previous={id:'previous',file:new File(['old'],'previous.png',{type:'image/png'})};
 const state={extraError:'',adding:false,extras:[previous],description:'Сохраняемый текст',sends:[],prevented:false};
 const bindings={pending:()=>false,busy:false,adding:false,preparing:false,pasteLock:{current:false},selection:{current:0},editorAlive:{current:true},
  setAdding:value=>state.adding=value,setExtraError:value=>state.extraError=value,clipboardMediaFiles,file:null,item:null,removeImage:false,
  choose:async file=>{state.partial=file;},
  addAttachments:async incoming=>{state.extras.push(...incoming.map(file=>({id:crypto.randomUUID(),file})));}};
 const pasteImage=new Function(...Object.keys(bindings),paste+';return pasteImage;')(...Object.values(bindings));
 const submit=()=>{
  const values={...bindings,appendReportMedia,extraError:state.extraError,fileError:'',adding:state.adding,extras:state.extras,description:state.description,
   id:'report',operation:'operation',removed:[],existing:[],setProgress:()=>{},forgetFileUploads:()=>{},reportImageLimit:20*1024*1024,editorAlive:{current:true},setFile:()=>{},sendCompatiblePhotoForm:(form,send)=>send(form),
   api:async(_path,form)=>{state.sends.push(form.getAll('attachment'));return {id:'report'};}};
  return new Function(...Object.keys(values),'return (async()=>{'+submitBody+'})();')(...Object.values(values));
 };
 const event={clipboardData:{files,getData:()=>state.description},preventDefault(){state.prevented=true;}};
 const first=pasteImage(event);await assert.rejects(submit(),/Дождитесь подготовки/);await first;
 await assert.rejects(submit(),/Вставьте.*ещё раз/);assert.match(state.extraError,/прочитать вложение из буфера/);assert.equal(state.sends.length,0);assert.equal(state.partial,undefined);
 assert.deepEqual(state.extras,[previous]);assert.equal(state.description,'Сохраняемый текст');assert.equal(state.prevented,false);
 unreadable=false;await pasteImage(event);assert.equal(state.extraError,'');
 assert.equal(state.extras.length,3);assert.equal(state.extras[0],previous);
 assert.deepEqual(state.extras.slice(1).map(item=>item.file.name),reverse?['fresh.mp4','fresh.jpg']:['fresh.jpg','fresh.mp4']);
 await submit();assert.equal(state.sends.length,1);assert.equal(state.sends[0].length,3);
 assert.equal(new Set(state.sends[0].map(file=>file.name)).size,3);assert.equal(state.description,'Сохраняемый текст');assert.equal(state.prevented,false);
});
