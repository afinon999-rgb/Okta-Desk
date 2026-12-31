import test from 'node:test';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {build} from 'esbuild';
test('shared real photo viewer stays above clipped messages and native profile, with all ten ordered frames and independent draft removal',async()=>{
 const bundle=await build({stdin:{contents:`import React,{useEffect,useRef,useState} from 'react';import {createRoot} from 'react-dom/client';import {ChatAlbum,ChatAlbumDraft} from './src/client/chat-album.jsx';import {PhotoPreview} from './src/client/photo-viewer.jsx';
 import {ForwardMessage} from './src/client/forward-message.jsx';
 import {setClientWorkspace,webRequestPending} from './src/client/api.js';window.pending=webRequestPending;window.setWorkspace=setClientWorkspace;setClientWorkspace('brew','fixture');
 const files=Array.from({length:Number(location.search.slice(1))||10},(_,i)=>({part:i,size:3,name:'Снимок.png'}));
 function IncomingPair(){return <div className="chat-screen"><div className="thread"><div className="message-feed">
   <article className="message reply-row media-message"><span className="message-avatar">И</span>
    <div className="bubble"><strong className="bubble-author">Инга</strong>
     <div className="bubble-line"><div className="bubble-copy"><ChatAlbum message={{seq:1,album:files}} region="kmv" canDownload/><p>Смена</p></div>
      <div className="bubble-meta"><time>09:34</time></div>
     </div>
    </div>
   </article>
 </div></div></div>;}
 function Profile({close}){const ref=useRef();useEffect(()=>{const d=ref.current;d.showModal();const key=e=>{if(document.activeElement?.closest('dialog')!==d)return;if(e.key==='Escape'){e.stopImmediatePropagation();close();}};document.addEventListener('keydown',key,true);return()=>{document.removeEventListener('keydown',key,true);d.close();};},[]);return <dialog ref={ref} id="profile"><h2>Профиль</h2><PhotoPreview src="/image" name={'Длинное имя '.repeat(30)}/><button onClick={close}>Закрыть профиль</button></dialog>;}
 function App(){const [profile,setProfile]=useState(false),[draft,setDraft]=useState(Array.from({length:10},(_,i)=>new File(['fixture'],i+'.png',{type:'image/png'})));return <><button id="profile-open" onClick={()=>setProfile(true)}>Профиль</button><div className="chat-screen"><div className="thread"><div className="message-feed"><div className="message media-message"><div className="bubble" style={{height:220,width:260,overflow:'hidden',transform:'translateZ(0)'}} onClick={()=>window.bubbleClicks++} onContextMenu={()=>window.bubbleMenus++}><ChatAlbum message={{seq:1,album:files}} region="kmv" canDownload/></div></div></div></div></div><ChatAlbumDraft files={draft} onRemove={index=>setDraft(old=>old.filter((_,i)=>i!==index))}/>{profile&&<Profile close={()=>setProfile(false)}/>}</>;}window.bubbleClicks=0;window.bubbleMenus=0;createRoot(document.getElementById('root')).render(location.search==='?forward'
   ? <ForwardMessage message={{seq:5,part:1,photoLabel:'Фото 2 из 5',file_name:'IMG_1234.HEIC'}} region="kmv" account="fixture" onClose={()=>{}}/>
   : files.length===2 ? <IncomingPair/> : <App/>);`,resolveDir:process.cwd(),loader:'jsx'},write:false,bundle:true,format:'iife',loader:{'.css':'empty'}});
 const css=['style.css','workspace.css','interactions.css','conversation.css','chat.css','photo-viewer.css'].map(n=>readFileSync(new URL('../src/client/'+n,import.meta.url),'utf8')).join('\n');
 console.log(execFileSync('python3',[new URL('./photo-viewer157-browser.py',import.meta.url).pathname],{input:JSON.stringify({js:bundle.outputFiles[0].text,css}),encoding:'utf8'}).trim());
});
