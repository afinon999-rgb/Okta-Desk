import {presentSessionDialog} from './session-dialog.js';
import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {ChevronDown,Ellipsis,Reply,Forward,Download} from 'lucide-react';
import {watchSafeNavigationTaps} from './safe-navigation-tap.js';
import {ViewedPhoto,frameKey,rememberFrame} from './viewed-photo.jsx';
import {PhotoImage} from './photo-image.jsx';
import {MediaCover} from './media-cover.jsx';
import {writeoffPhotoHistory} from './writeoff-photo-history.js';
import './photo-viewer.css';
let explicitOpen=0;
const stop=event=>event.stopPropagation();
const reducedMotion=()=>window.matchMedia('(prefers-reduced-motion: reduce)').matches;
export function PhotoZoom({src,revision,name,mime,original=false,actions,chat=false,onStep,index,onDismiss}){
 const key=React.useMemo(()=>frameKey(src,revision),[src,revision]);
 function remember(image){
  if(key&&key===frameKey(src,revision))rememberFrame(key,image);
 }
 const scale=useRef(1),[zoomed,setZoomed]=useState(false),[loaded,setLoaded]=useState(false),[failed,setFailed]=useState(false),[retry,setRetry]=useState(0);
 // A browser can reuse decoded pixels in the same document even for
 // no-store responses. Only an explicit open, step or retry gets a fresh read.
 const requestSrc=React.useMemo(()=>src.startsWith('/api/')?
   src+(src.includes('?')?'&':'?')+'open='+(++explicitOpen):src,[src,revision,retry]);
 const lastFrame=useRef(null),motion=useRef(null);
 const swipe=useRef(null),tap=useRef(null),lastTouch=useRef(-Infinity);
 const stage=useRef(null),pointers=useRef(new Map()),drag=useRef(null),pinch=useRef(null);
 // The chat image fills its box with object-fit:contain. Measure the painted
 // rectangle, excluding the bands around portrait or landscape photos.
 function anchor(x,y){
  motion.current?.cancel();
  const img=stage.current.querySelector('img'),box=img.getBoundingClientRect();
  const fit=Math.min(box.width/img.naturalWidth,box.height/img.naturalHeight);
  const width=img.naturalWidth*fit,height=img.naturalHeight*fit;
  if(!width||!height)return null;
  const u=(x-box.left-(box.width-width)/2)/width,v=(y-box.top-(box.height-height)/2)/height;
  return {u:Math.max(0,Math.min(1,u)),v:Math.max(0,Math.min(1,v)),base:width/scale.current};
 }
 function zoomTo(next,point,x,y){
  const el=stage.current;
  if(!el||next<=1){
   scale.current=1;setZoomed(false);
   el?.removeAttribute('data-zoomed');el?.style.removeProperty('--photo-width');
   if(el)el.scrollLeft=el.scrollTop=0;
   return;
  }
  if(!point)return;
  // Apply sizing and scroll together so even the next pointer event in this
  // frame starts at the actual (possibly clamped) scroll position.
  scale.current=Math.min(4,next);setZoomed(true);
  el.setAttribute('data-zoomed','');
  el.style.setProperty('--photo-width',point.base*scale.current+'px');
  const box=el.getBoundingClientRect(),img=el.querySelector('img');
  el.scrollLeft=point.u*img.offsetWidth-(x-box.left);
  el.scrollTop=point.v*img.offsetHeight-(y-box.top);
 }
 function toggleZoom(x,y){
  if(scale.current>1){zoomTo(1);return;}
  const box=stage.current.getBoundingClientRect();
  x??=box.left+box.width/2;y??=box.top+box.height/2;
  zoomTo(2,anchor(x,y),x,y);
 }
 function beginGesture(){
  const el=stage.current,[a,b]=pointers.current.values();
  drag.current=null;pinch.current=null;
  if(pointers.current.size===1&&scale.current>1)drag.current={...a,left:el.scrollLeft,top:el.scrollTop};
  if(loaded&&pointers.current.size===2)pinch.current={
   distance:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y)),scale:scale.current,
   point:anchor((a.x+b.x)/2,(a.y+b.y)/2)
  };
 }
 function resetPull(){
  const el=stage.current;
  if(!el?.hasAttribute('data-pulling'))return;
  el.removeAttribute('data-pulling');el.style.removeProperty('transform');
 }
 useLayoutEffect(()=>{resetPull();swipe.current=null;tap.current=null;zoomTo(1);setLoaded(false);setFailed(false);pointers.current.clear();drag.current=null;pinch.current=null;
  return ()=>{motion.current?.cancel();motion.current=null;};
 },[requestSrc]);
 function ready(event){
  const image=event.currentTarget;
  if(!stage.current?.contains(image))return;
  setLoaded(true);
  if(!image.closest('dialog[data-closing]'))remember(image);
  if(index==null)return;
  const previous=lastFrame.current;
  lastFrame.current=index;
  if(previous===null||previous===index||reducedMotion())return;
  motion.current=image.animate?.([
   {transform:'translateX('+(index>previous?24:-24)+'px)',opacity:.78},
   {transform:'none',opacity:1}
  ],{duration:185,easing:'ease-out'});
 }
 function down(event){
  if(event.button>0||(!loaded&&event.pointerType!=='touch'))return;
  motion.current?.cancel();
  const el=stage.current;pointers.current.set(event.pointerId,{x:event.clientX,y:event.clientY});
  if(event.pointerType==='touch')lastTouch.current=event.timeStamp;
  swipe.current=pointers.current.size===1&&event.pointerType==='touch'?{x:event.clientX,y:event.clientY,zoom:scale.current}:null;
  if(!swipe.current){tap.current=null;resetPull();}
  if(scale.current>1||event.pointerType==='touch'){try{el.setPointerCapture?.(event.pointerId);}catch{}}
  beginGesture();
 }
 function move(event){
  if(!pointers.current.has(event.pointerId))return;
  pointers.current.set(event.pointerId,{x:event.clientX,y:event.clientY});
  if(pinch.current){
   const [a,b]=pointers.current.values(),start=pinch.current;
   zoomTo(start.scale*Math.hypot(a.x-b.x,a.y-b.y)/start.distance,start.point,(a.x+b.x)/2,(a.y+b.y)/2);
  }
  else if(drag.current){stage.current.scrollLeft=drag.current.left+drag.current.x-event.clientX;stage.current.scrollTop=drag.current.top+drag.current.y-event.clientY;}
  else if(swipe.current?.zoom===1&&onDismiss){
   const start=swipe.current,dx=event.clientX-start.x,dy=event.clientY-start.y;
   // Lock the gesture once. Turning down while paging an album must not close it.
   if(!start.axis&&Math.hypot(dx,dy)>10)start.axis=dy>Math.abs(dx)*1.5?'down':'other';
   if(start.axis==='down'){
    stage.current.setAttribute('data-pulling','');
    stage.current.style.transform='translateY('+Math.max(0,dy)+'px)';
   }
  }
 }
 function up(event){
  if(!pointers.current.delete(event.pointerId))return;
  const start=swipe.current;swipe.current=null;beginGesture();
  if(!start||event.type!=='pointerup'){resetPull();tap.current=null;return;}
  const dx=event.clientX-start.x,dy=event.clientY-start.y;
  if(start.zoom===1&&start.axis!=='other'&&dy>Math.abs(dx)*1.5&&dy>=Math.min(96,Math.max(52,stage.current.clientHeight*.14))&&onDismiss){
   tap.current=null;onDismiss();return;
  }
  resetPull();
  if(!loaded||start.axis==='down'){tap.current=null;return;}
  if(chat&&start.zoom===1&&Math.abs(dx)>=44&&Math.abs(dx)>Math.abs(dy)*1.5){tap.current=null;onStep?.(dx>0?-1:1);return;}
  if(Math.hypot(dx,dy)>10){tap.current=null;return;}
  if(tap.current&&event.timeStamp-tap.current.at<350&&Math.hypot(start.x-tap.current.x,start.y-tap.current.y)<32){
   toggleZoom(event.clientX,event.clientY);tap.current=null;
  }else tap.current={...start,at:event.timeStamp};
 }
 return <>{!chat&&<div className="photo-zoom-actions"><button type="button" className="button secondary" aria-pressed={zoomed} disabled={!loaded||failed} onClick={()=>toggleZoom()}>{zoomed?'Уместить фото':'Увеличить'}</button>{actions}</div>}
  {!loaded&&!failed&&<p role="status">Загружаем фото…</p>}
  {failed?<div role="alert"><p>Не удалось открыть фото.</p><button type="button" className="button secondary" onClick={()=>{setFailed(false);setLoaded(false);setRetry(n=>n+1);}}>Повторить загрузку фото</button></div>:
  <div ref={stage} {...chat&&{role:'button',tabIndex:0,'aria-label':'Масштаб фото','aria-pressed':zoomed,
    onClick:e=>{if(loaded&&e.detail===0)toggleZoom();},
    onKeyDown:e=>{
    if(loaded&&['Enter',' '].includes(e.key)){e.preventDefault();if(!e.repeat)toggleZoom();}
  }}} className="photo-zoom-stage" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up} onDoubleClick={e=>{if(loaded&&e.timeStamp-lastTouch.current>500)toggleZoom(e.clientX,e.clientY);}}>
   <PhotoImage key={src+'/'+retry} src={requestSrc} name={name} mime={mime} alt={name||'Фото'} draggable={original?undefined:false} onDragStart={zoomed?event=>event.preventDefault():undefined} onContextMenu={original?undefined:event=>event.preventDefault()} onLoad={ready} onError={()=>{remember(null);setFailed(true);}}/>
  </div>}</>;
}
export function PhotoViewer({src,revision,name='Фото',mime,original=false,download,downloadName=name,onClose,children,chat,onStep}){
 const host=useRef(null),close=useRef(onClose);close.current=onClose;
 const [menu,setMenu]=useState(false),toggle=useRef(null),choices=useRef(null),step=useRef(onStep),menuOpen=useRef(false);
 step.current=onStep;menuOpen.current=menu;
 const dismiss=()=>{setMenu(false);toggle.current?.focus({preventScroll:true});};
 function back(swipe=false){
  if(menuOpen.current){dismiss();return;}
  const dialog=host.current;
  if(!dialog?.open||dialog.hasAttribute('data-closing'))return;
  // A modal leaves its editor inert until it closes. Release focus immediately
  // for buttons and Back, and animate only the continuation of an actual pull.
  if(!swipe||reducedMotion()||!dialog.animate){close.current();return;}
  dialog.setAttribute('data-closing','');
  const exit=dialog.animate([{opacity:1,transform:'none'},{opacity:0,transform:'translateY(24px)'}],{duration:160,easing:'ease-out',fill:'forwards'});
  exit.onfinish=()=>{if(dialog.isConnected)close.current();};
 }
 useLayoutEffect(()=>{
   if(!menu)return;
   const panel=choices.current,header=toggle.current.closest('header');
   const position=()=>panel.style.setProperty('--commands-top',header.offsetTop+header.offsetHeight+4+'px');
   position();panel.scrollTop=0;panel.querySelector('button,a')?.focus({preventScroll:true});
   if(!window.ResizeObserver)return;
   const observer=new ResizeObserver(position);observer.observe(header);
   return ()=>observer.disconnect();
 },[menu]);
 const [theme]=useState(()=>{const colors=getComputedStyle(document.activeElement||document.body);return Object.fromEntries(['--ink','--brand','--muted','--paper','--surface','--line','--soft','--canvas','--on-brand'].map(name=>[name,colors.getPropertyValue(name)]));});
 useEffect(()=>{
  const previous=document.activeElement,overflow=document.body.style.overflow,dialog=host.current;
  document.body.style.overflow='hidden';
  const release=presentSessionDialog(dialog,()=>setMenu(false));
  if(dialog.open)dialog.querySelector('button').focus({preventScroll:true});
  // Some touch browsers omit click immediately after a swipe. Only reversible
  // controls opt in, never the action menu, image, send or download commands.
  const unwatch=chat&&watchSafeNavigationTaps(document,
    '.chat-viewer[open] .photo-viewer-panel>header>button,.chat-viewer[open] .photo-viewer-footer>button.icon-button');
  const key=event=>{if(!dialog.open)return;
    if(dialog.hasAttribute('data-closing')){event.preventDefault();event.stopImmediatePropagation();return;}
    if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();back();}
    else if(!menuOpen.current&&step.current&&['ArrowLeft','ArrowRight'].includes(event.key)){
      event.preventDefault();step.current(event.key==='ArrowLeft'?-1:1);
    }else if(event.key==='Tab'){event.preventDefault();event.stopPropagation();const items=[...(menuOpen.current?choices.current:dialog).querySelectorAll('button:not([disabled]),a[href],[tabindex="0"]')].filter(e=>e.getClientRects().length),index=items.indexOf(document.activeElement);items[(index+(event.shiftKey?-1:1)+items.length)%items.length]?.focus();}};
  document.addEventListener('keydown',key,true);let history;
  const pop=()=>{if(menuOpen.current){dismiss();history();history=writeoffPhotoHistory(pop);}else back();};
  history=writeoffPhotoHistory(pop);
  return ()=>{if(unwatch)unwatch();document.removeEventListener('keydown',key,true);history();release();document.body.style.overflow=overflow;if(previous?.isConnected)previous.focus({preventScroll:true});};
 },[]);
 return createPortal(<dialog className={'photo-viewer-host'+(chat?' chat-viewer':'')} style={theme} ref={host} aria-label={name} onCancel={event=>{event.preventDefault();back();}} onPointerDown={stop} onPointerUp={stop} onPointerMove={stop} onClick={stop} onContextMenu={stop}>
  <div className="photo-viewer-panel">
   {chat?<header><button type="button" className="icon-button photo-close" aria-label="Закрыть" onClick={()=>back()}><ChevronDown size={20}/></button>
    <h2 aria-live="polite">{name}</h2>
    <button ref={toggle} type="button" className="icon-button" aria-label="Действия с фото" aria-expanded={!!menu} onClick={()=>setMenu(!menu)}><Ellipsis size={24}/></button>
   </header>:<header><h2>{name}</h2><button type="button" className="icon-button photo-close" aria-label="Закрыть" onClick={()=>back()}><ChevronDown size={20}/></button></header>}
   {menu&&<><div className="photo-shield" onClick={dismiss}/>
    <div className="photo-commands" role="group" aria-label="Действия с фото" ref={choices}>
      {menu==='album'?chat.album:<>
      {chat.onReply&&<button type="button" onClick={()=>{close.current();chat.onReply();}}><Reply size={20}/>Ответить на фото</button>}
      {chat.onForward&&<button type="button" onClick={()=>{close.current();chat.onForward();}}><Forward size={20}/>Переслать фото</button>}
      <a href={download} download={downloadName} onClick={dismiss}><Download size={20}/>Скачать фото</a>
      {chat.album&&<button type="button" onClick={()=>setMenu('album')}><Download size={20}/>Скачать все фото ({chat.count})</button>}
      </>}
    </div></>}
   <PhotoZoom revision={revision} onDismiss={()=>back(true)} chat={Boolean(chat)} index={chat?.index} onStep={onStep} src={src} name={name} mime={mime} original={original} actions={download&&<a className="button secondary" href={download} download={downloadName}>Скачать фото</a>}/>
   {children&&<div className="photo-viewer-footer">{children}</div>}
  </div></dialog>,document.body);
}
export function PhotoPreview({src,revision,name='Фото',mime,original=false,download,className='',children,compact=false,label}){
 const [opened,setOpened]=useState(null);
 const local=/^(blob:|data:)/i.test(src);
 const identity=frameKey(src,revision)||src;
 return <>
  <button type="button" className={'photo-preview '+className} aria-haspopup="dialog"
    aria-label={label||'Посмотреть фото «'+name+'»'} onClick={()=>setOpened(identity)}>
    {children||(local?<PhotoImage src={src} name={name} mime={mime} alt={name} draggable={false} onContextMenu={original?undefined:event=>event.preventDefault()}/>:<ViewedPhoto src={src} revision={revision}><MediaCover compact={compact}/></ViewedPhoto>)}
  </button>
  {opened&&opened===identity&&<PhotoViewer src={src} revision={revision} name={name} mime={mime} original={original} download={download} onClose={()=>setOpened(null)}/>}
 </>;
}
