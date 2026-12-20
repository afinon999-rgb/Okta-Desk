import {PhotoImage} from './photo-image.jsx';
import React,{useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {ImageOff} from 'lucide-react';
import {Dialog} from './ui.jsx';

export function ChatMedia({name,url,type}){
  const [expanded,setExpanded]=useState(false),[failed,setFailed]=useState(false),[visible,setVisible]=useState(false);
  const frame=useRef(null),video=type.startsWith('video/');
  const preview=url+'&view=1';
  useEffect(()=>{
    if(!video||!frame.current)return;
    if(!window.IntersectionObserver){setVisible(true);return;}
    const observer=new IntersectionObserver(entries=>{
      if(entries.some(entry=>entry.isIntersecting)){setVisible(true);observer.disconnect();}
    },{rootMargin:'150px'});
    observer.observe(frame.current);
    return ()=>observer.disconnect();
  },[video]);
  return <div className="chat-media" ref={frame}>
    {failed?<span className="chat-media-fallback"><ImageOff size={17} aria-hidden="true"/>Не удалось открыть {video?'видео':'фото'}</span>:
      video?<video aria-label={name} controls playsInline preload="metadata" src={visible?preview:undefined} onError={()=>setFailed(true)}/>:
        <button type="button" className="chat-media-photo" aria-label="Открыть фото" onClick={()=>setExpanded(true)}>
          <PhotoImage name={name} mime={type} alt={name} src={preview} loading="lazy" decoding="async" onError={()=>setFailed(true)}/>
        </button>}
    {expanded&&createPortal(<Dialog title="Фото из чата" onClose={()=>setExpanded(false)}>
      <PhotoImage name={name} mime={type} className="chat-media-full" alt={name} src={preview}/>
    </Dialog>,document.body)}
  </div>;
}
