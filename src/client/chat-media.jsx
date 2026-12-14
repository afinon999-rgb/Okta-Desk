import React,{useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {Download,ImageOff} from 'lucide-react';
import {Dialog} from './ui.jsx';

export function ChatMedia({message,region,type,download}){
  const [expanded,setExpanded]=useState(false),[failed,setFailed]=useState(false),[visible,setVisible]=useState(false);
  const frame=useRef(null),video=type.startsWith('video/');
  const path='/api/chat-file?'+new URLSearchParams({message:message.seq,region});
  const preview=path+'&view=1';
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
    {failed?<span className="chat-media-fallback"><ImageOff size={17} aria-hidden="true"/>Устройство не смогло открыть {video?'видео':'фото'}</span>:
      video?<video aria-label={message.file_name} controls playsInline preload="metadata" src={visible?preview:undefined} onError={()=>setFailed(true)}/>:
        <button type="button" className="chat-media-photo" aria-label="Открыть фото" onClick={()=>setExpanded(true)}>
          <img alt={message.file_name} src={preview} loading="lazy" decoding="async" onError={()=>setFailed(true)}/>
        </button>}
    {download&&<a className="chat-media-download text-button" href={path} download={message.file_name}>
      <Download size={15} aria-hidden="true"/>Скачать {video?'видео':'фото'}
    </a>}
    {expanded&&createPortal(<Dialog title="Фото из чата" onClose={()=>setExpanded(false)}>
      <img className="chat-media-full" alt={message.file_name} src={preview}/>
    </Dialog>,document.body)}
  </div>;
}
