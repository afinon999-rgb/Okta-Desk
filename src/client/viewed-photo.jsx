import React,{useLayoutEffect,useRef,useSyncExternalStore} from 'react';
import {sessionHeaders} from './api.js';

// Only small, already viewed frames live in this tab. The authenticated file
// is never cached here. Reopening the full viewer always checks access again.
const frames=new Map(),listeners=new Set();
let generation=0;
function notify(){for(const listener of listeners)listener();}
function subscribe(listener){listeners.add(listener);return ()=>listeners.delete(listener);}
function clear(){
  generation++;
  frames.clear();
  notify();
}
if(typeof window!=='undefined'&&window.addEventListener&&typeof document!=='undefined'&&document.addEventListener){
  window.addEventListener('desk-workspace-changed',clear);
  window.addEventListener('pagehide',clear);
  document.addEventListener('desk-session-check',()=>{
    if(document.getElementById('root')?.hidden)clear();
  });
}

export function frameKey(src,revision){
  if(typeof src!=='string'||!/^\/(api\/(?!avatar\/)|photos\/)/.test(src))return null;
  const headers=sessionHeaders();
  if(!headers['X-Okta-Account']||!headers['X-Okta-Format'])return null;
  // A forward and the original refer to the same part with different URLs.
  if(src.startsWith('/api/chat-file?')){
    const params=new URLSearchParams(src.slice(src.indexOf('?')+1));
    if(params.has('workspace')&&params.get('workspace')!==headers['X-Okta-Format'])return null;
    if(params.get('message')&&params.get('region')&&params.get('view')==='1')
      src=['chat',params.get('region'),params.get('message'),params.get('part')||'0'];
  }
  return JSON.stringify([generation,headers,src,revision]);
}

export function rememberFrame(key,image){
  if(!key)return;
  frames.delete(key);
  if(image?.naturalWidth&&image.naturalHeight&&!document.getElementById('root')?.hidden){
    try{
      const scale=Math.min(1,320/Math.max(image.naturalWidth,image.naturalHeight));
      const frame=document.createElement('canvas');
      frame.width=Math.max(1,Math.round(image.naturalWidth*scale));
      frame.height=Math.max(1,Math.round(image.naturalHeight*scale));
      frame.getContext('2d').drawImage(image,0,0,frame.width,frame.height);
      if(frames.size>=20)frames.delete(frames.keys().next().value);
      frames.set(key,frame);
    }catch{} // A constrained canvas must not break the full viewer.
  }
  notify();
}

export function ViewedPhoto({src,revision,children,tile=false}){
  const frame=useSyncExternalStore(subscribe,()=>frames.get(frameKey(src,revision)));
  const canvas=useRef(null);
  useLayoutEffect(()=>{
    if(!frame)return;
    try{
      const context=canvas.current.getContext('2d');
      context.clearRect(0,0,frame.width,frame.height);
      context.drawImage(frame,0,0);
    }catch{
      const key=frameKey(src,revision);
      if(frames.get(key)===frame)rememberFrame(key,null);
    }
  },[frame,src,revision]);
  if(!frame)return children;
  return <span aria-hidden="true" className={(tile?'tile-placeholder':'media-cover')+' viewed-photo'}>
    <canvas ref={canvas} width={frame.width} height={frame.height} onContextMenu={event=>event.preventDefault()}/>
  </span>;
}
