import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {build} from 'esbuild';
import {writeoffPhotoHistory} from '../src/client/writeoff-photo-history.js';
test('photo history closes only its own entry and leaves later navigation intact',()=>{
 let closed=0,backs=0;const win=new EventTarget();win.location={href:'https://fixture/#writeoffs/one'};win.history={state:{boardRoute:'#writeoffs/one'},pushState(state){this.state=state;},back(){backs++;this.state={boardRoute:'#writeoffs/one'};win.dispatchEvent(new Event('popstate'));}};
 const stop=writeoffPhotoHistory(()=>closed++,win);assert.equal(win.history.state.boardRoute,'#writeoffs/one');win.history.back();assert.equal(closed,1);stop();assert.equal(backs,1);
 const second=writeoffPhotoHistory(()=>closed++,win);win.location.href='https://fixture/#writeoffs/two';win.history.state={boardRoute:'#writeoffs/two'};second();assert.equal(backs,1);
});
test('one actual PhotoImage in the real Dialog preserves aspect, focus, scroll and route on taps and every close',async()=>{
 const ui=readFileSync(new URL('../src/client/ui.jsx',import.meta.url),'utf8');
 const icon=ui.slice(ui.indexOf('export function IconButton('),ui.indexOf('export function Empty('));
 const dialog=ui.slice(ui.indexOf('export function Dialog('),ui.indexOf('export function SaveButton('));
 const bundle=await build({stdin:{contents:`import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import Photo from './src/client/writeoff-photo.jsx';function App(){const [photo,setPhoto]=useState(false),[kind,setKind]=useState('portrait');return <><div style={{height:500}}>Journal</div><button id="open" onClick={()=>setPhoto(true)}>Посмотреть фото</button><button id="kind" onClick={()=>setKind(kind==='portrait'?'landscape':'portrait')}>Switch</button><button id="loading" onClick={()=>setKind('loading')}>Loading</button><button id="error" onClick={()=>setKind('error')}>Error</button><button id="failure" onClick={()=>setKind('failure')}>Failure</button><div style={{height:1000}}>Tail</div>{photo&&<Photo key={kind} file={{id:kind,name:'fixture.png',mime:'image/png'}} viewer={location.search.includes('owner')?{is_owner:true}:{role:'techSpecialist',profile:{participates:false,permissions:[],area:'all'},staff_access:true,active_format:'brew'}} close={()=>setPhoto(false)}/>}</>};createRoot(document.getElementById('root')).render(<App/>);`,resolveDir:process.cwd(),loader:'jsx'},write:false,bundle:true,format:'iife',loader:{'.css':'empty'},plugins:[{name:'fixture-ui',setup(p){p.onLoad({filter:/\/ui\.jsx$/},()=>({contents:"import React,{useEffect,useRef} from 'react';import {X} from 'lucide-react';"+icon+dialog,loader:'jsx'}));p.onLoad({filter:/\/camera-photo\.js$/},()=>({contents:"export async function prepareCameraPhoto(){throw Error('JPEG fixture does not convert');}"}));}}]});
 const css=['style.css','workspace.css','interactions.css','photo-viewer.css'].map(name=>readFileSync(new URL('../src/client/'+name,import.meta.url),'utf8')).join('\n');
 console.log(execFileSync('python3',[new URL('./writeoff-photo151-browser.py',import.meta.url).pathname],{input:JSON.stringify({js:bundle.outputFiles[0].text,css}),encoding:'utf8'}).trim());
});

test('changing point or account hides the selected photo before effects even if a stale journal remains in memory',async()=>{
 const {transform}=await import('esbuild'),vm=await import('node:vm');
 const source=readFileSync(new URL('../src/client/writeoffs.jsx',import.meta.url),'utf8'),code=(await transform(source,{loader:'jsx',format:'cjs'})).code;
 const states=[];let cursor=0;const module={exports:{}},file={id:'synthetic-photo',mime:'image/png',name:'photo.png'},entry={id:'entry',files:[file],quantity:'1',unit:'kg'};
 const react={createElement:(type,props,...children)=>({type,props:props||{},children}),useState(value){const i=cursor++;if(!(i in states))states[i]=value;return [states[i],next=>states[i]=next];},useEffect(){},useRef:value=>({current:value})};
 const listing={current:{entries:[entry]},reload(){}};
 const context={module,URLSearchParams,exports:module.exports,require:name=>name==='react'?react:name.includes('writeoff-photo.jsx')?'photo':name.includes('collections.jsx')?{useCollectionListing:()=>listing}:name.includes('collections.js')?{branchLabel:id=>id,invoiceLocationDetail:()=>'',inventoryUnits:{kg:'кг'}}:name.includes('roles')?{canParticipate:()=>false}:{}};
 vm.runInNewContext(code,context);
 function render(point,account='a'){cursor=0;const page=module.exports.default({viewer:{id:account,locations:[{id:'one'},{id:'two'}]},route:{id:point}});return page.type(page.props);}
 function find(node,predicate){if(!node||typeof node!=='object')return [];return [...(predicate(node)?[node]:[]),...(node.children||[]).flat(Infinity).flatMap(n=>find(n,predicate))];}
 let tree=render('one');assert.equal(find(tree,n=>n.type==='photo').length,0);find(tree,n=>n.props.entry===entry)[0].props.viewPhoto(file);
 assert.equal(find(render('one'),n=>n.type==='photo').length,1);assert.equal(find(render('two'),n=>n.type==='photo').length,0);assert.equal(find(render('one','b'),n=>n.type==='photo').length,0);
});
