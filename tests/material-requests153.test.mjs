import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {transform} from 'esbuild';
import {boundedJson} from '../src/client/api.js';
import {requestDeadline} from '../src/client/request-deadline.js';

const source=name=>readFileSync(new URL('../src/client/'+name,import.meta.url),'utf8');
const flush=async()=>{for(let i=0;i<35;i++)await Promise.resolve();};
const held=()=>{let resolve;const promise=new Promise(yes=>resolve=yes);return {promise,resolve};};
const element=(type,props,...children)=>({type,props:{...props,children:children.flat(Infinity)}});
const nodes=node=>!node||typeof node!=='object'?[]:[node,...(node.props?.children||[]).flatMap(nodes)];
async function material(readAttachment=async()=>({name:'synthetic.pdf',type:'application/pdf',data:'YQ=='}),kind='guide'){
  const states=[],effects=[],cleanups=[],uploads=[],busy=[];let cursor=0,tree,saved=0,lastError;
  const useState=initial=>{const n=cursor++;if(!(n in states))states[n]=typeof initial==='function'?initial():initial;return [states[n],value=>states[n]=typeof value==='function'?value(states[n]):value];};
  const useRef=initial=>{const n=cursor++;return states[n]??(states[n]={current:initial});};
  const useEffect=(fn,deps)=>{const n=cursor++,old=states[n];if(!old||!deps.every((value,i)=>value===old.deps[i]))effects.push(()=>{old?.cleanup?.();states[n]={deps,cleanup:fn()};cleanups[n]=states[n].cleanup;});};
  const useMemo=(fn,deps)=>{const n=cursor++,old=states[n];if(!old||!deps.every((value,i)=>value===old.deps[i]))states[n]={deps,value:fn()};return states[n].value;};
  const scope=source('request-signal.js').replace(/^import .*\n/gm,'').replace('export ','');
  const useRequestSignal=new Function('useMemo','useLayoutEffect',scope+';return useRequestSignal;')(useMemo,useEffect);
  const ui=source('ui.jsx'),hook=ui.slice(ui.indexOf('export function useSubmit('),ui.indexOf('export function FormError(')).replace('export ','');
  const submitHook=new Function('useState','useRef','useLayoutEffect',hook+';return useSubmit;')(useState,useRef,useEffect);
  const bindings={React:{createElement:element},useState,useRef,useEffect,useRequestSignal,requestDeadline,boundedJson,readAttachment,
    useEditor:initial=>{const [values,set]=useState(initial);return [values,key=>({value:values[key]||'',onChange:event=>set(old=>({...old,[key]:event.target.value}))}),set];},
    useSubmit:(save,success,options)=>submitHook(async()=>{try{return await save();}catch(error){lastError=error;throw error;}},success,options),
    api:()=>{throw Error('Unexpected unbounded file request');},upload:async(id,file)=>uploads.push({id,file}),cancelFileUploads(){},forgetFileUploads(){},progressText:()=> 'synthetic progress',
    prepareUploadFile:async file=>({file,mime:file.type}),collectionFileLimit:()=>1000000,allowedFile:()=>true,maxFiles:8,bytesLabel:()=> '1 B',
    canEditMaterials:()=>true,isLeader:()=>true,areas:{kitchen:'Кухня'},kinds:{guide:'Инструкция',checklist:'Чек-лист'},uid:()=>crypto.randomUUID(),options:()=>[],
    Field:'field',Select:'select',SaveButton:'save',FormError:'error',MaterialTextEditor:'text',Paperclip:'icon',IconButton:'icon',X:'icon'};
  const text=source('forms.jsx'),snippet=text.slice(text.indexOf('export function MaterialForm('),text.indexOf('export function TaskForm('));
  const built=await transform(snippet,{loader:'jsx',format:'cjs'}),module={exports:{}};new Function(...Object.keys(bindings),'module','exports',built.code)(...Object.values(bindings),module,module.exports);
  const render=()=>{cursor=0;tree=module.exports.MaterialForm({viewer:{id:'synthetic',active_format:'brew',is_owner:true},initialKind:kind,onSaved:()=>saved++,onBusyChange:value=>busy.push(value)});while(effects.length)effects.shift()();return tree;};
  const settle=async()=>{for(let i=0;i<70;i++){await Promise.resolve();render();}};
  render();return {render,settle,uploads,busy,get saved(){return saved;},get error(){return lastError;},get tree(){return tree;},unmount:()=>{for(const cleanup of cleanups)cleanup?.();},
    choose:async file=>{await nodes(tree).find(n=>n.type==='input'&&n.props.type==='file').props.onChange({target:{files:[file],value:'synthetic'}});render();},
    submit:()=>tree.props.onSubmit({preventDefault(){}})};
}
function fileServer(t,target,stage){
  const calls=[],late=held();let hold=true;
  t.mock.method(globalThis,'fetch',async(path,options)=>{
    const body=JSON.parse(options.body),key=body.action||path.slice(5);calls.push({path,body,signal:options.signal});
    const value=key.includes('begin')?{ready:false,uploaded:calls.length>2?body.files.map(file=>file.id):[]}:{id:'synthetic',version:1};
    if(key===target&&hold)return stage==='fetch'?late.promise:{ok:true,status:200,json:()=>late.promise};
    return Response.json(value);
  });
  return {calls,release:()=>{hold=false;late.resolve(stage==='fetch'?Response.json({id:'late',version:1}):{id:'late',version:1});}};
}
for(const action of ['begin-form','save-form'])for(const stage of ['fetch','body'])test(`material ${action}: hung ${stage} releases the dialog, preserves media and retries its original ids`,async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:0});const server=fileServer(t,action,stage),h=await material(),file=new File(['a'],'synthetic.mp4',{type:'video/mp4'});
  nodes(h.tree).find(n=>n.type==='input'&&n.props.maxLength===100).props.onChange({target:{value:'Synthetic draft'}});h.render();
  await h.choose(file);const pending=h.submit();await h.settle();assert.equal(h.busy.at(-1),true);t.mock.timers.tick(60000);await pending;await h.settle();
  assert.equal(h.busy.at(-1),false);assert.match(h.error.message,/подтвердить/);assert.equal(nodes(h.tree).find(n=>n.type==='fieldset').props.disabled,false);assert.equal(nodes(h.tree).find(n=>n.type==='input'&&n.props.maxLength===100).props.value,'Synthetic draft');assert(nodes(h.tree).some(n=>n.type==='li'&&n.props.children.includes(file.name)));
  const count=server.calls.length,initial=server.calls[0].body;server.release();await h.settle();assert.equal(server.calls.length,count);assert.equal(h.saved,0);
  await h.submit();await h.settle();assert.equal(h.saved,1);const begins=server.calls.filter(call=>call.body.action==='begin-form');assert.equal(begins.length,2);assert.equal(begins[1].body.id,initial.id);assert.deepEqual(begins[1].body.files,initial.files);
  if(action==='save-form')assert.equal(h.uploads.length,1);h.unmount();
});
for(const status of [401,403,429])test(`material media retains HTTP ${status} when its error body hangs`,async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:0});t.mock.method(globalThis,'fetch',async()=>({ok:false,status,json:()=>new Promise(()=>{})}));const h=await material();await h.choose(new File(['a'],'synthetic.mp4',{type:'video/mp4'}));
  const pending=h.submit();await h.settle();t.mock.timers.tick(60000);await pending;await h.settle();assert.equal(h.error.status,status);assert.equal(h.busy.at(-1),false);h.unmount();
});
test('leaving a material form aborts its pending media body and never starts a late upload or save',async t=>{
  const server=fileServer(t,'begin-form','body'),h=await material();await h.choose(new File(['a'],'synthetic.mp4',{type:'video/mp4'}));const pending=h.submit();await h.settle();h.unmount();await pending;
  assert.equal(server.calls[0].signal.aborted,true);server.release();await flush();assert.equal(server.calls.length,1);assert.equal(h.uploads.length,0);assert.equal(h.saved,0);assert.equal(h.busy.at(-1),false);
});
test('local attachment preparation times out after 120s without losing the selected file or allowing a late write',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:0});const late=held();let reads=0,calls=0;
  t.mock.method(globalThis,'fetch',async()=>{calls++;return Response.json({id:'synthetic',version:1});});
  const h=await material(()=>++reads===1?late.promise:Promise.resolve({name:'synthetic.heic',type:'image/jpeg',data:'YQ=='}),'checklist'),file=new File(['a'],'synthetic.heic',{type:'image/heic'});await h.choose(file);
  const pending=h.submit();await h.settle();t.mock.timers.tick(119999);await h.settle();assert.equal(h.busy.at(-1),true);t.mock.timers.tick(1);await pending;await h.settle();assert.equal(h.busy.at(-1),false);assert.match(h.error.message,/Файл сохранён в форме/);assert.equal(calls,0);
  late.resolve({name:'late',type:'image/jpeg',data:'YQ=='});await h.settle();assert.equal(calls,0);await h.submit();await h.settle();assert.equal(calls,1);assert.equal(reads,2);assert.equal(h.saved,1);h.unmount();
});
test('leaving during local preparation releases the form and prevents any later material write',async t=>{
  const late=held();let calls=0;t.mock.method(globalThis,'fetch',async()=>{calls++;return Response.json({});});const h=await material(()=>late.promise,'checklist');await h.choose(new File(['a'],'synthetic.heic',{type:'image/heic'}));
  const pending=h.submit();await h.settle();h.unmount();await pending;late.resolve({name:'late',data:'YQ=='});await flush();assert.equal(calls,0);assert.equal(h.saved,0);assert.equal(h.busy.at(-1),false);
});
for(const withFile of [false,true])for(const stage of ['fetch','body'])test(`the concrete material save with file=${withFile} bounds ${stage} without changing generic material requests`,async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:0});const late=held();let calls=0,signal;
  t.mock.method(globalThis,'fetch',async(_path,options)=>{calls++;signal=options.signal;return stage==='fetch'?late.promise:{ok:true,status:200,json:()=>late.promise};});
  const h=await material(undefined,'checklist');if(withFile)await h.choose(new File(['a'],'synthetic.pdf',{type:'application/pdf'}));const pending=h.submit();await h.settle();t.mock.timers.tick(withFile?240000:20000);await pending;await h.settle();assert.equal(h.busy.at(-1),false);assert.equal(signal.aborted,true);
  late.resolve(stage==='fetch'?Response.json({id:'late'}):{id:'late'});await h.settle();assert.equal(calls,1);assert.equal(h.saved,0);h.unmount();
});

function collectionEditor(name,files,options={}){
  const text=source('collections.jsx'),start=text.indexOf(name==='entry'?'export function EntryForm(':'function LessonEditor('),section=text.slice(start),begin=section.indexOf(name==='entry'?'  async function submit(event) {':'  async function submit(event){'),end=section.indexOf(name==='entry'?'  const photoAccept':'  return <Dialog',begin),code=section.slice(begin,end);
  const state={busy:false,error:'',progress:null,saved:0,uploads:[],attempt:{current:null}},controller=new AbortController();
  const bindings={files,signal:controller.signal,adding:false,training:name==='entry',invoice:false,kind:'training',department:'bar',location:'kirova',date:'2026-01-01',title:'Synthetic',body:'Synthetic text',entry:{id:'synthetic',version:1},mayEdit:true,
    lock:{current:false},attempt:state.attempt,mounted:{current:true},boundedJson,upload:async(id,file)=>state.uploads.push({id,file}),cancelFileUploads(){},forgetFileUploads(){},progressText:()=> 'synthetic progress',
    setBusy:value=>state.busy=value,setError:value=>state.error=value,setProgress:value=>state.progress=value,setFiles(){},setUnreadablePhoto(){},onSaved:()=>state.saved++,saved:()=>state.saved++,visualCopy:()=>{throw Error('Unexpected conversion');},...options};
  const submit=new Function(...Object.keys(bindings),code+';return submit;')(...Object.values(bindings));return {state,controller,submit:()=>submit({preventDefault(){}})};
}
for(const endpoint of ['entry/begin','entry/publish','entry/files-begin','entry/files-publish','entry/edit','entry/cancel-upload'])for(const stage of ['fetch','body'])test(`${endpoint}: hanging ${stage} preserves the attempt and allows only an explicit retry`,async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:0});const server=fileServer(t,endpoint,stage),file=new File(['a'],'synthetic.pdf',{type:'application/pdf'}),h=collectionEditor(endpoint==='entry/begin'||endpoint==='entry/publish'?'entry':'lesson',endpoint==='entry/edit'?[]:[{key:'synthetic',file,mime:file.type}]);
  if(endpoint==='entry/cancel-upload')h.state.attempt.current={fingerprint:'older',operation:'synthetic-cancel',manifest:[]};
  const pending=h.submit();await flush();assert.equal(h.state.busy,true);t.mock.timers.tick(endpoint==='entry/edit'||endpoint==='entry/cancel-upload'?20000:60000);await pending;assert.equal(h.state.busy,false);assert.match(h.state.error,/подтвердить/);
  const before=server.calls.length,attempt=h.state.attempt.current;server.release();await flush();assert.equal(server.calls.length,before);assert.equal(h.state.saved,0);assert.equal(h.state.attempt.current,attempt);
  await h.submit();assert.equal(h.state.saved,1);if(endpoint==='entry/publish'||endpoint==='entry/files-publish')assert.equal(h.state.uploads.length,1);
  const repeated=server.calls.filter(call=>call.path==='/api/'+endpoint);assert.equal(repeated.length,2);assert.equal(repeated[0].body.id,repeated[1].body.id);
  if(endpoint==='entry/files-publish')assert.equal(repeated[0].body.operation,repeated[1].body.operation);
});
for(const endpoint of ['entry/begin','entry/publish','entry/files-begin','entry/files-publish','entry/edit'])test(`${endpoint}: leaving the screen cancels its body and prevents a late next action`,async t=>{
  const server=fileServer(t,endpoint,'body'),file=new File(['a'],'synthetic.pdf',{type:'application/pdf'}),h=collectionEditor(endpoint==='entry/begin'||endpoint==='entry/publish'?'entry':'lesson',endpoint==='entry/edit'?[]:[{key:'synthetic',file,mime:file.type}]);
  const pending=h.submit();await flush();assert(server.calls.some(call=>call.path==='/api/'+endpoint));h.controller.abort();await pending;
  const count=server.calls.length;assert.equal(server.calls.at(-1).signal.aborted,true);server.release();await flush();assert.equal(server.calls.length,count);assert.equal(h.state.saved,0);
});
test('attachment preparation aborts the real FileReader when its local budget expires',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:0});let reader;
  class Reader{constructor(){reader=this;}readAsDataURL(){}abort(){this.aborted=true;this.onabort?.();}}
  const text=source('forms.jsx'),code=text.slice(text.indexOf('async function readAttachment('),text.indexOf('export function MaterialForm('));
  const read=new Function('prepareUploadFile','fileType','photoLimit','prepareCameraPhoto','FileReader',code+';return readAttachment;')(async file=>({file}),()=> 'application/pdf',20*1024*1024,()=>{throw Error('Unexpected image conversion');},Reader);
  const pending=requestDeadline(signal=>read(new File(['a'],'synthetic.pdf',{type:'application/pdf'}),signal),{timeoutMs:120000}),failure=assert.rejects(pending,error=>error.code==='request_timeout');
  await flush();assert(reader);t.mock.timers.tick(120000);await failure;assert.equal(reader.aborted,true);reader.result='data:application/pdf;base64,YQ==';reader.onload();await flush();
});

test('invoice structural refusal preserves accepted files, manifest and explicit retry without automatic new begin',async t=>{
 const files=Array.from({length:3},(_,i)=>({key:String(i),file:new File(['photo'],i+'.jpg',{type:'image/jpeg'}),mime:'image/jpeg'})),calls=[];
 t.mock.method(globalThis,'fetch',async(path,request)=>{const body=JSON.parse(request.body);calls.push({path,body});assert.equal(path,'/api/entry/begin');return Response.json({ready:false,uploaded:[body.files[0].id]});});
 let uploads=0;const h=collectionEditor('entry',files,{training:false,invoice:true,kind:'invoices',payment:'paid',upload:async(id,file)=>{uploads++;assert.equal(file,files[1].file);throw Object.assign(Error('rejected'),{status:415,code:'unsupported_file_structure'});}});
 await h.submit();assert.equal(calls.length,1);assert.equal(uploads,1);assert.match(h.state.error,/1.jpg.*не принят.*сохранены/);assert.equal(h.state.saved,0);const original=structuredClone(h.state.attempt.current.payload);
 await h.submit();assert.equal(calls.length,2);assert.equal(uploads,2);assert.deepEqual(h.state.attempt.current.payload,original);assert.deepEqual(calls[0].body,calls[1].body);
});
