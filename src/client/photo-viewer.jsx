import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {X} from 'lucide-react';
import {PhotoImage} from './photo-image.jsx';
import {writeoffPhotoHistory} from './writeoff-photo-history.js';
import './photo-viewer.css';
const stop=event=>event.stopPropagation();
export function PhotoZoom({src,name,mime,original=false,actions}){
 const [scale,setScale]=useState(1),[loaded,setLoaded]=useState(false),[failed,setFailed]=useState(false),[retry,setRetry]=useState(0);
 const stage=useRef(null),pointers=useRef(new Map()),drag=useRef(null),pinch=useRef(null);
 useLayoutEffect(()=>{setScale(1);setLoaded(false);setFailed(false);pointers.current.clear();drag.current=null;pinch.current=null;},[src]);
 function down(event){
  if(!loaded||event.button>0)return;
  const el=stage.current;pointers.current.set(event.pointerId,{x:event.clientX,y:event.clientY});
  if(scale>1||event.pointerType==='touch'){el.setPointerCapture?.(event.pointerId);drag.current={x:event.clientX,y:event.clientY,left:el.scrollLeft,top:el.scrollTop};}
  if(pointers.current.size===2){const [a,b]=[...pointers.current.values()];pinch.current={distance:Math.hypot(a.x-b.x,a.y-b.y),scale};}
 }
 function move(event){
  if(!pointers.current.has(event.pointerId))return;
  pointers.current.set(event.pointerId,{x:event.clientX,y:event.clientY});
  if(pointers.current.size===2&&pinch.current){const [a,b]=[...pointers.current.values()];setScale(Math.max(1,Math.min(4,pinch.current.scale*Math.hypot(a.x-b.x,a.y-b.y)/Math.max(1,pinch.current.distance))));}
  else if(scale>1&&drag.current){stage.current.scrollLeft=drag.current.left+drag.current.x-event.clientX;stage.current.scrollTop=drag.current.top+drag.current.y-event.clientY;}
 }
 function up(event){pointers.current.delete(event.pointerId);drag.current=null;pinch.current=null;}
 const zoomed=scale>1;
 return <><div className="photo-zoom-actions"><button type="button" className="button secondary" aria-pressed={zoomed} disabled={!loaded||failed} onClick={()=>setScale(zoomed?1:2)}>{zoomed?'Уместить фото':'Увеличить'}</button>{actions}</div>
  {!loaded&&!failed&&<p role="status">Загружаем фото…</p>}
  {failed?<div role="alert"><p>Не удалось открыть фото.</p><button type="button" className="button secondary" onClick={()=>{setFailed(false);setLoaded(false);setRetry(n=>n+1);}}>Повторить загрузку фото</button></div>:
  <div ref={stage} className={'photo-zoom-stage'+(zoomed?' is-zoomed':'')} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up} onDoubleClick={()=>loaded&&setScale(zoomed?1:2)}>
   <PhotoImage key={src+'/'+retry} src={src} name={name} mime={mime} alt={name||'Фото'} draggable={original?undefined:false} onDragStart={zoomed?event=>event.preventDefault():undefined} onContextMenu={original?undefined:event=>event.preventDefault()} onLoad={()=>setLoaded(true)} onError={()=>setFailed(true)} style={zoomed?{width:Math.max(stage.current?.clientWidth||0,1)*scale,maxWidth:'none',maxHeight:'none',height:'auto'}:undefined}/>
  </div>}</>;
}
export function PhotoViewer({src,name='Фото',mime,original=false,download,downloadName=name,onClose,children}){
 const host=useRef(null),close=useRef(onClose);close.current=onClose;
 const [theme]=useState(()=>{const colors=getComputedStyle(document.activeElement||document.body);return Object.fromEntries(['--ink','--brand','--muted','--paper','--surface','--line','--soft','--canvas','--on-brand'].map(name=>[name,colors.getPropertyValue(name)]));});
 useEffect(()=>{
  const previous=document.activeElement,overflow=document.body.style.overflow,dialog=host.current;
  document.body.style.overflow='hidden';dialog.showModal();dialog.querySelector('button').focus({preventScroll:true});
  const key=event=>{if(!dialog.open)return;if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();close.current();}else if(event.key==='Tab'){event.preventDefault();event.stopPropagation();const items=[...dialog.querySelectorAll('button:not([disabled]),a[href]')].filter(e=>e.getClientRects().length),index=items.indexOf(document.activeElement);items[(index+(event.shiftKey?-1:1)+items.length)%items.length]?.focus();}};
  document.addEventListener('keydown',key,true);const history=writeoffPhotoHistory(()=>close.current());
  return ()=>{document.removeEventListener('keydown',key,true);history();dialog.close();document.body.style.overflow=overflow;if(previous?.isConnected)previous.focus({preventScroll:true});};
 },[]);
 return createPortal(<dialog className="photo-viewer-host" style={theme} ref={host} aria-label={name} onCancel={event=>{event.preventDefault();close.current();}} onPointerDown={stop} onPointerUp={stop} onPointerMove={stop} onClick={stop} onContextMenu={stop}>
  <div className="photo-viewer-panel"><header><h2>{name}</h2><button type="button" className="icon-button" aria-label="Закрыть" onClick={()=>close.current()}><X size={22}/></button></header>
   <PhotoZoom src={src} name={name} mime={mime} original={original} actions={download&&<a className="button secondary" href={download} download={downloadName}>Скачать фото</a>}/>
   {children&&<div className="photo-viewer-footer">{children}</div>}
  </div></dialog>,document.body);
}
export function PhotoPreview({src,name='Фото',mime,original=false,download,className='',children,...props}){
 const [open,setOpen]=useState(false);
 return <><button type="button" className={'photo-preview '+className} aria-label={'Посмотреть фото «'+name+'»'} onClick={()=>setOpen(true)}>{children||<PhotoImage {...props} src={src} name={name} mime={mime} alt={name} draggable={original?undefined:false} onContextMenu={original?undefined:event=>event.preventDefault()}/>}</button>{open&&<PhotoViewer src={src} name={name} mime={mime} original={original} download={download} onClose={()=>setOpen(false)}/>}</>;
}
