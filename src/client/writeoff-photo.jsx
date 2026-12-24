import React,{useEffect,useRef,useState} from 'react';
import {Dialog} from './ui.jsx';
import {PhotoImage} from './photo-image.jsx';
import {canDownloadWorkFiles} from '../roles.js';
import {writeoffPhotoHistory} from './writeoff-photo-history.js';
export default function WriteoffPhoto({file,viewer,close}){
  const [zoom,setZoom]=useState(false),[failed,setFailed]=useState(false),[loaded,setLoaded]=useState(false),[retry,setRetry]=useState(0);
  const closing=useRef(close);closing.current=close;
  useEffect(()=>writeoffPhotoHistory(()=>closing.current()),[]);
  const original=canDownloadWorkFiles(viewer),src=(original?'/api/attachment?id=':'/api/media-preview?id=')+encodeURIComponent(file.id);
  return <Dialog title="Фото списания" className="writeoff-photo-view" onClose={close}>
    <div className="writeoff-photo-actions"><button type="button" className="button secondary" aria-pressed={zoom} disabled={failed||!loaded} onClick={()=>setZoom(value=>!value)}>{zoom?'Уместить фото':'Увеличить'}</button>
      {original&&<a className="button secondary" href={src+'&download=1'} download={file.name}>Скачать фото</a>}</div>
    {!loaded&&!failed&&<p className="writeoff-photo-status" role="status">Загружаем фото…</p>}
    {failed?<div className="writeoff-photo-error" role="alert"><p>Не удалось открыть фото.</p><button type="button" className="button secondary" onClick={()=>{setFailed(false);setLoaded(false);setRetry(n=>n+1);}}>Повторить загрузку фото</button></div>:
      <div className={'writeoff-photo-stage'+(zoom?' is-zoomed':'')}><PhotoImage key={retry} src={src} name={file.name} mime={file.mime} alt="Фото списания" draggable={original?undefined:false} onContextMenu={original?undefined:event=>event.preventDefault()} onLoad={()=>setLoaded(true)} onError={()=>setFailed(true)}/></div>}
  </Dialog>;
}
