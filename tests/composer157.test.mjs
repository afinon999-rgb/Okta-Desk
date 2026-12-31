import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {draftKey,editDraft,readDraft,prepareSend,finishSend,replaceRejectedDraftPhotos} from '../src/client/drafts.js';
import {chatAlbumCount,chatFileLimit,chatMediaType,chatFileType} from '../src/chat-files.js';
import {prepareUploadFile} from '../src/client/upload-file.js';import {safePhotoRejection,nameLivePhotoCopy} from '../src/client/compatible-photo.js';
const source=readFileSync(new URL('../src/client/chat.jsx',import.meta.url),'utf8'),png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGOU8GhiYGBgYmBgYGBgAAAKWADmTDgpwAAAAABJRU5ErkJggg==','base64');
const photo=(name='one.png')=>new File([png],name,{type:'image/png'});
function fixture(){const key=draftKey('composer157',crypto.randomUUID()),state={error:'',sends:[],progress:''};editDraft(key,{text:'Подпись'});
 const noop=()=>{},bindings={key,readDraft,editDraft,prepareSend,finishSend,replaceRejectedDraftPhotos,photoAttempt:{current:0},currentDraftKey:{current:key},filePreparationRef:{current:null},alive:{current:true},lock:{current:false},sendRequest:{current:null},
 directTool:null,saving:false,preparingJpeg:false,photoPending:false,readOnly:false,moderation:{},selfMute:null,personal:false,topic:{id:'fixture'},data:{region:'kmv'},reply:null,anchor:0,moreAfter:{current:false},sticking:{current:false},
 setFilePreparation:noop,setPreparingJpeg:noop,setJpegRecovery:noop,setJpegReady:noop,setSaving:noop,setReply:noop,setAttaching:noop,setPanel:noop,setAway:noop,setPhotoProgress:value=>state.progress=value,setSaveError:value=>state.error=value,
 chatAlbumCount,chatFileLimit,chatMediaType,chatFileType,prepareUploadFile,preparePhotoCollection:async files=>({files}),isPreparedPhoto:()=>false,canPrepareChatJpeg:()=>false,safePhotoRejection,nameLivePhotoCopy,
 normalizedMessage:d=>({body:d.text,mentions:[]}),load:async()=>{},refresh:async()=>{},writeChatMessage:async(_path,form)=>{state.sends.push(form);},mention:{props:{onPaste:noop}}};
 const choose=source.slice(source.indexOf('  async function chooseComposerFile('),source.indexOf('  return <section className="thread"'));
 const send=source.slice(source.indexOf('  async function send(e)'),source.indexOf('  async function sendSticker'));
 function handlers(){const current=readDraft(key),b={...bindings,fileHint:current.fileHint,file:current.file,draft:current.text,material:current.material,photoPending:current.photoPending};return new Function(...Object.keys(b),choose+send+';return {one:chooseComposerFile,many:chooseComposerFiles,paste:pasteComposerFile,send};')(...Object.values(b));}
 return {key,state,bindings,handlers};
}
test('sequential selection and paste accumulate ten photos, refusal of eleven preserves a sendable ten-photo draft',async()=>{
 const f=fixture();await f.handlers().one(photo());await f.handlers().paste({clipboardData:{files:[photo('two.png')]},preventDefault(){}});
 // paste schedules the async selection; wait for its current preparation to finish.
 for(let i=0;i<20;i++)await Promise.resolve();assert.equal(readDraft(f.key).files.length,2);
 for(let i=2;i<10;i++)await f.handlers().many([photo(i+'.png')],true);
 assert.equal(readDraft(f.key).files.length,10);await f.handlers().many([photo('eleven.png')],true);assert.match(f.state.error,/до 10/);assert.equal(readDraft(f.key).files.length,10);assert.equal(readDraft(f.key).photoPending,false);
 await f.handlers().send({preventDefault(){}});assert.equal(f.state.sends.length,1);assert.equal(f.state.sends[0].getAll('file').length,10);assert.equal(JSON.parse(f.state.sends[0].get('message')).body,'Подпись');
 assert.match(source,/<input type="file" hidden multiple ref=\{filePicker\}/);
});
test('opening the schedule window blocks a second submit of the underlying draft',async()=>{
 const f=fixture();f.bindings.directTool='scheduled';
 await f.handlers().send({preventDefault(){}});assert.equal(f.state.sends.length,0);
 assert.equal(readDraft(f.key).text,'Подпись');
 f.bindings.directTool=null;
 await f.handlers().send({preventDefault(){}});assert.equal(f.state.sends.length,1);
});
test('failed preparation retains the offending frame and text, blocks send, and removal restores a usable draft',async()=>{
 const f=fixture(),good=photo(),bad=photo('bad.png');await f.handlers().one(good);
 f.bindings.preparePhotoCollection=async files=>{if(files.includes(bad))throw Error('Не удалось подготовить bad.png');return {files};};await f.handlers().many([bad],true);
 assert.equal(readDraft(f.key).photoPending,true);assert.equal(readDraft(f.key).files[1],bad);assert.equal(readDraft(f.key).text,'Подпись');await f.handlers().send({preventDefault(){}});assert.equal(f.state.sends.length,0);
 await f.handlers().many(readDraft(f.key).files.filter(file=>file!==bad),false);assert.equal(readDraft(f.key).photoPending,false);assert.equal(readDraft(f.key).file,good);await f.handlers().send({preventDefault(){}});assert.equal(f.state.sends.length,1);
});
for(const mode of ['structural','unknown','repeated'])test('album '+mode+' response preserves stable operation and limits explicit JPEG fallback',async()=>{
 const f=fixture(),original=new File(['JPEG fixture'],'photo.jpg',{type:'image/jpeg'}),copy=new File(['prepared'],'copy.jpg',{type:'image/jpeg'});editDraft(f.key,{files:[photo(),original]});let calls=0,copies=0;const tokens=[];
 f.bindings.prepareCompatiblePhoto=async(file,limit,options)=>{copies++;assert.equal(file,original);assert.equal(options.force,true);assert.equal(limit,chatFileLimit-photo().size);return copy;};
 f.bindings.writeChatMessage=async(_path,form)=>{calls++;tokens.push(JSON.parse(form.get('message')).token);if(calls===1||mode==='repeated')throw Object.assign(Error('rejected'),mode==='unknown'?{status:503}:{status:415,code:'unsupported_file_structure',fileIndex:1});};
 await f.handlers().send({preventDefault(){}});
 assert.equal(calls,mode==='unknown'?1:2);assert.equal(copies,mode==='unknown'?0:1);assert.equal(new Set(tokens).size,1);if(mode!=='structural'){assert.equal(readDraft(f.key).text,'Подпись');assert.equal(readDraft(f.key).token,tokens[0]);}
});

test('API keeps only the canonical structural album index and never trusts an index on another error',async t=>{
 const {api}=await import('../src/client/api.js');for(const [status,code,index,expected] of [[415,'unsupported_file_structure',9,9],[415,'unsupported_file_structure',10,undefined],[415,'unsupported_file_structure','1',undefined],[503,'other',1,undefined]]){t.mock.method(globalThis,'fetch',async()=>Response.json({error:'fixture',code,fileIndex:index},{status}));await assert.rejects(api('fixture'),error=>error.status===status&&error.fileIndex===expected);}
});

test('paired 415 recovery renames only the prepared still and retains its token, MOV and weak source identity',async()=>{
 const {rememberPhotoCopy,originalPhoto,isPreparedPhoto}=await import('../src/client/compatible-photo.js'),f=fixture(),original=new File(['JPEG fixture'],'Live.jpg',{type:'image/jpeg'}),movie=new File(['MOV fixture'],'Live.MOV',{type:'video/quicktime'});editDraft(f.key,{files:[original,movie]});let calls=0;const tokens=[];
 f.bindings.prepareCompatiblePhoto=async source=>{assert.equal(source,original);const copy=new File(['JPEG copy'],'Live (копия).jpg',{type:'image/jpeg'});rememberPhotoCopy(copy,source);return copy;};
 f.bindings.writeChatMessage=async(_path,form)=>{calls++;tokens.push(JSON.parse(form.get('message')).token);if(calls===1)throw Object.assign(Error('rejected'),{status:415,code:'unsupported_file_structure',fileIndex:0});assert.deepEqual(form.getAll('file').map(file=>file.name),['Live.jpg','Live.MOV']);assert.equal(await form.getAll('file')[1].text(),'MOV fixture');const draft=readDraft(f.key);assert.equal(draft.files[1],movie);assert.equal(originalPhoto(draft.files[0]),original);assert(isPreparedPhoto(draft.files[0]));};
 await f.handlers().send({preventDefault(){}});assert.equal(calls,2);assert.equal(new Set(tokens).size,1);assert.equal(f.state.error,'');
});

test('a queued attachment menu focus respects a later choice to type a caption',()=>{
 const code=source.slice(source.indexOf('  function togglePanel('),source.indexOf('  function keepCaret('));
 const trigger={},input={},document={activeElement:trigger,body:{}},focused=[];
 let frame;
 const composer={current:{querySelector:selector=>({focus:()=>focused.push(selector)})}};
 const open=new Function('document','requestAnimationFrame','composer','mention','setPanel','panel',code+';return togglePanel;')
   (document,fn=>{frame=fn;},composer,{dismiss(){}},()=>{},null);
 open('tools',{detail:0});document.activeElement=input;frame();
 assert.deepEqual(focused,[]);
 document.activeElement=trigger;open('tools',{detail:0});frame();
 assert.deepEqual(focused,['#message-tools button']);
 frame=null;open('tools',{detail:1});assert.equal(frame,null);
});
