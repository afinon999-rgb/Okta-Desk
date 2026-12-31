import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {transform} from 'esbuild';
import {deferredResource} from '../src/client/deferred-resource.js';
import {videoNames,videoByteLimit,videoDurationLimit} from '../src/video-notes.js';

const source=file=>readFile(new URL('../src/client/'+file,import.meta.url),'utf8');
async function isolated(file,bindings){
  const code=(await source(file)).replace(/^import .*\n/gm,'');
  const built=await transform(code,{loader:'jsx',format:'cjs',target:'es2022'});
  const module={exports:{}};
  new Function(...Object.keys(bindings),'module','exports',built.code)(...Object.values(bindings),module,module.exports);
  return module.exports;
}
const element=(type,props,...children)=>({type,props:{...props,children:children.flat(Infinity)}});
function nodes(node){return !node||typeof node!=='object'?[]:[node,...(node.props?.children||[]).flatMap(nodes)];}
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('chat assets start together, share a pending load and retry a failed stylesheet',async t=>{
  const original=globalThis.document,links=[];
  globalThis.document={createElement:()=>({remove(){this.removed=true;}}),head:{append:link=>links.push(link)}};
  t.after(()=>{globalThis.document=original;});
  const React={Component:class {},createElement:element};
  const {deferredPage}=await isolated('deferred-page.jsx',{React,Component:React.Component,Suspense:()=>{},useEffect:()=>{},useState:fn=>[fn(),()=>{}],deferredResource});
  let loads=0,resolveModule;
  const page=deferredPage(()=>{loads++;return new Promise(resolve=>{resolveModule=resolve;});},'/chat.css','Chats');
  assert.equal(loads,0);assert.equal(links.length,0);
  const warm=page.preload();await tick();assert.equal(loads,1);assert.equal(links.length,1);
  assert.equal(page({}).props.children[0].props.read(),warm);assert.equal(page.preload(),warm);
  links[0].onload();const Chats=()=>{};resolveModule({Chats});
  assert.deepEqual(await warm,{default:Chats});
  const section=page({}).props.children[0];assert.equal(section.type(section.props).type,Chats);assert.equal(links.length,1);
  const failed=deferredPage(async()=>({default:Chats}),'/retry.css');
  const first=failed.preload();await tick();links[1].onerror();await assert.rejects(first,/оформление/);
  assert.equal(links[1].removed,true);
  const retry=failed.preload();assert.notEqual(first,retry);await tick();links[2].onload();
  assert.deepEqual(await retry,{default:Chats});
  const app=await source('app.jsx');
  // Start the high-priority state read, then warm the chat bundle without
  // waiting for its response. No script or style should delay the API call.
  assert.match(app,/const stateRequest=apiWithTimeout\('state\?[^\n]*\n\s*if\(chatPage\)Chats\.preload\(\)\.catch\(\(\)=>\{\}\);\s*(?:else if[^\n]*)?\s*const r=await stateRequest\.result;/);
  assert.doesNotMatch(app,/e\.key\.toLowerCase\(\)==='k'/);
});

test('iPhone inline recording waits for choice and playable bytes, preserves system fallback and releases camera',async t=>{
  const originals=new Map(['window','document','navigator','MediaRecorder'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  t.after(()=>{for(const [key,descriptor] of originals){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}});
  const listeners=new Map(),videos=[];let streams=[],cameraRequests=0,sends=0,metadata='ready',recording='valid',lastRecorder,embedded=0,failPermission=false,pendingCamera;
  const stream=()=>{const track={stopped:false,stop(){this.stopped=true;}};const value={getTracks:()=>[track],track};streams.push(value);return value;};
  const document={hidden:false,addEventListener:(name,fn)=>listeners.set(name,fn),removeEventListener:name=>listeners.delete(name),createElement:()=>{
    const video={duration:1.2,removeAttribute(){this.src='';},load(){if(this.src)queueMicrotask(()=>metadata==='ready'?this.onloadedmetadata?.():this.onerror?.());}};
    videos.push(video);return video;
  }};
  class Recorder{
    static isTypeSupported(type){return type.startsWith('video/mp4');}
    constructor(){if(recording==='encoder-error')throw Object.assign(Error(),{name:'NotSupportedError'});this.state='inactive';this.mimeType='video/mp4';lastRecorder=this;}
    start(){this.state='recording';}
    stop(){this.state='inactive';if(recording!=='empty')this.ondataavailable?.({data:new Blob(['complete-container'],{type:'video/mp4'})});this.done=this.onstop?.();}
  }
  Object.defineProperties(globalThis,{window:{configurable:true,value:{MediaRecorder:Recorder}},MediaRecorder:{configurable:true,value:Recorder},document:{configurable:true,value:document},navigator:{configurable:true,value:{mediaDevices:{getUserMedia:async()=>{
    cameraRequests++;if(failPermission)throw Object.assign(Error(),{name:'NotAllowedError'});if(pendingCamera)return pendingCamera;return stream();
  }}}}});
  let hooks=[],index=0,effects=[];
  const useState=initial=>{const position=index++;if(!(position in hooks))hooks[position]=typeof initial==='function'?initial():initial;return [hooks[position],next=>{hooks[position]=typeof next==='function'?next(hooks[position]):next;}];};
  const useRef=initial=>{const position=index++;return hooks[position]??=( {current:initial});};
  const useEffect=(effect,deps)=>{const position=index++,old=hooks[position];if(!old||deps.some((dep,i)=>dep!==old.deps[i]))effects.push(()=>{old?.cleanup?.();hooks[position]={deps,cleanup:effect()};});};
  const {default:VideoRecorder}=await isolated('direct-video.jsx',{watchMedia:()=>()=>{},React:{createElement:element},useEffect,useRef,useState,videoNames,videoByteLimit,videoDurationLimit,
    webViewCode:()=>embedded,onAppleMobile:()=>true,fileType:(_name,type)=>type,prepareUploadFile:async file=>({file}),api:async()=>{sends++;},Dialog:()=>{},FormError:()=>{}});
  let tree,closed=0;
  const render=()=>{index=0;tree=VideoRecorder({topic:{id:'synthetic'},press:{held:true},onClose:()=>closed++,onSent:()=>{}});for(const run of effects.splice(0))run();return tree;};
  const buttons=()=>nodes(tree).filter(node=>node.type==='button');
  const button=text=>{const result=buttons().find(node=>node.props.children.includes(text));assert(result,text);return result;};
  const error=()=>nodes(tree).find(node=>node.props.message)?.props.message;
  const cleanup=()=>{for(const hook of hooks)hook?.cleanup?.();hooks=[];effects=[];};t.after(cleanup);
  render();assert.equal(cameraRequests,0);assert(button('Записать видеокружок'));assert.equal(button('Открыть камеру').props['aria-label'],'Открыть камеру');assert(!buttons().some(node=>node.props.children.includes('Выбрать видео')));
  await button('Записать видеокружок').props.onClick();render();assert.equal(cameraRequests,1);
  assert(nodes(tree).some(node=>node.type==='video'&&node.props.className==='round-video live-video'));
  button('Остановить запись').props.onClick();await lastRecorder.done;render();
  assert(streams.at(-1).track.stopped);assert(button('Отправить видеокружок'));assert.equal(sends,0);
  button('Записать заново').props.onClick();render();
  for(const mode of ['empty','invalid','encoder-error','permission']){
    recording=mode==='invalid'?'valid':mode;metadata=mode==='invalid'?'invalid':'ready';failPermission=mode==='permission';
    await button('Записать видеокружок').props.onClick();render();
    if(mode==='empty'||mode==='invalid'){button('Остановить запись').props.onClick();await lastRecorder.done;render();}
    assert(error(),mode);assert(button('Открыть камеру'));assert(!buttons().some(node=>node.props.children.includes('Отправить видеокружок')));assert.equal(sends,0);
    assert(streams.every(value=>value.track.stopped));
  }
  recording='valid';metadata='ready';failPermission=false;
  document.hidden=true;await button('Записать видеокружок').props.onClick();assert.equal(cameraRequests,5);document.hidden=false;
  await button('Записать видеокружок').props.onClick();render();document.hidden=true;listeners.get('visibilitychange')();
  assert(streams.at(-1).track.stopped);await lastRecorder.done;render();assert.equal(sends,0);document.hidden=false;
  cleanup();embedded=19;render();assert.equal(cameraRequests,6);assert(!buttons().some(node=>node.props.children.includes('Записать видеокружок')));assert(button('Открыть камеру'));
  cleanup();embedded=0;let resolveCamera;pendingCamera=new Promise(resolve=>{resolveCamera=resolve;});render();const opening=button('Записать видеокружок').props.onClick();cleanup();const late=stream();resolveCamera(late);await opening;assert(late.track.stopped);assert.equal(sends,0);
});

test('refresh caption sits above its own circle in a single labelled button and member menu uses ellipsis',async()=>{
  const React={createElement:element},RefreshCw=()=>{},Ellipsis=()=>{},UserMinus=()=>{},ShieldCheck=()=>{},ShieldOff=()=>{},IconButton=()=>{};
  const {DriveRefresh}=await isolated('drive-refresh.jsx',{React,RefreshCw});
  const clicked=()=>{},refresh=DriveRefresh({label:'Обновить график смен',onClick:clicked,disabled:true,'aria-busy':true});
  assert.equal(refresh.type,'button');assert.equal(refresh.props.onClick,clicked);assert.equal(refresh.props.disabled,true);
  assert.equal(refresh.props['aria-label'],'Обновить график смен');assert.equal(refresh.props.children[0].props.className,'drive-refresh-caption');
  assert.equal(refresh.props.children[1].props.className,'drive-refresh-circle');assert.equal(refresh.props.children[1].props.children[0].type,RefreshCw);
  const {GroupMembers}=await isolated('group-members.jsx',{React,useState:()=>[null,()=>{}],useRef:()=>({current:false}),StaffContact:()=>{},Ellipsis,UserMinus,ShieldCheck,ShieldOff,IconButton,
    Avatar:()=>{},api:()=>{},FormError:()=>{},roleName:()=>'',groupRoster:()=>[{id:'test',person:{name:'Тестовый участник'}}],groupActions:()=>['admin','remove']});
  const members=GroupMembers({topic:{},viewer:{},people:[],refresh:()=>{}}),trigger=nodes(members).find(node=>node.type===IconButton);
  assert.equal(trigger.props.icon,Ellipsis);assert.equal(trigger.props['aria-expanded'],false);
});

test('section retry replaces the rejected loader locally; restart requires a second failure and confirmation',async t=>{
 const React={Component:class {},createElement:element};let current,sets=0,reloads=0,confirm=false;
 const {deferredPage,PageContent}=await isolated('deferred-page.jsx',{React,Component:React.Component,Suspense:()=>{},useEffect:()=>{},useState:fn=>[current??=(fn()),update=>{current=update();sets++;}],deferredResource});
 const page=deferredPage(async()=>({default:()=>{}}));assert.equal(page({}).props.children[0].props.read,page.preload);page({}).props.onRetry();assert.equal(sets,1);assert.equal(page({}).props.children[0].props.read,page.preload.retry);
 const before=globalThis.window;globalThis.window={confirm:()=>confirm,location:{reload:()=>reloads++}};t.after(()=>{if(before===undefined)delete globalThis.window;else globalThis.window=before;});
 const boundary=new PageContent();boundary.props={onRetry:()=>{}};boundary.setState=fn=>{boundary.state={...boundary.state,...fn(boundary.state)};};boundary.state={failed:true,attempts:0};
 assert(!nodes(boundary.render()).some(n=>n.props.children.includes('Перезапустить приложение')));boundary.retry();assert.equal(boundary.state.failed,false);assert.equal(boundary.state.attempts,1);assert.equal(reloads,0);
 boundary.state.failed=true;assert(nodes(boundary.render()).some(n=>n.props.children.includes('Перезапустить приложение')));boundary.restart();assert.equal(reloads,0);confirm=true;boundary.restart();assert.equal(reloads,1);
});
