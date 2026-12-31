import {ViewedPhoto} from './viewed-photo.jsx';
import {AlbumDownloads} from './album-downloads.jsx';
import {sessionHeaders} from './api.js';
import {ChatMedia} from './chat-media.jsx';
import {PhotoPreview,PhotoViewer} from './photo-viewer.jsx';
import React,{useEffect,useRef,useState} from 'react';
import {ChevronLeft,ChevronRight,X} from 'lucide-react';
import {bytesLabel} from '../collections.js';
import {MediaCover} from './media-cover.jsx';
import {IconButton} from './ui.jsx';
import {chatMediaType} from '../chat-files.js';
export function ChatAlbum({message,region,canDownload,actions}){
  const [selected,setSelected]=useState(null),frame=useRef(null),files=message.album;
  const workspace=sessionHeaders()['X-Okta-Format'];
  const url=file=>'/api/chat-file?'+new URLSearchParams({message:message.seq,region,part:file.part,...workspace&&{workspace}});
  const live=files.some(file=>chatMediaType(file.name).startsWith('video/'));
  if(!canDownload)return <span>{live?'Live Photo':files.length+' фото'}</span>;
  if(live)return <div className="chat-album" aria-label="Live Photo">{files.map(file=><div key={file.part}><ChatMedia actions={actions?.(file.part)} name={file.name} url={url(file)} type={chatMediaType(file.name)}/><a className="chat-album-download" href={url(file)} download={file.name}>Скачать {chatMediaType(file.name).startsWith('video/')?'видео':'фото'}</a></div>)}</div>;
  const step=direction=>setSelected(index=>index===null?null:Math.min(files.length-1,Math.max(0,index+direction)));
  const current=selected===null?null:files[selected];
  return <div className="chat-album" ref={frame}><div className="chat-album-grid" data-count={files.length}>{files.slice(0,4).map((file,index)=><button type="button" className="chat-media-photo" key={file.part} aria-haspopup="dialog" aria-label={index===3&&files.length>4?'Открыть все '+files.length+' фото':'Открыть фото '+(index+1)+' из '+files.length} onClick={()=>setSelected(index)}><ViewedPhoto src={url(file)+'&view=1'}><MediaCover compact/></ViewedPhoto>{index===3&&files.length>4&&<span className="chat-album-more" aria-hidden="true">+{files.length-4}</span>}</button>)}</div>
    {current&&<PhotoViewer chat={{...actions?.(current.part),album:<AlbumDownloads items={files.map(file=>({...file,url:url(file)}))}/>,count:files.length,index:selected}} onStep={step} src={url(current)+'&view=1'} name={'Фото '+(selected+1)+' из '+files.length} mime={chatMediaType(current.name)} original download={url(current)} downloadName={current.name} onClose={()=>setSelected(null)}>
      <IconButton icon={ChevronLeft} label="Предыдущее фото" disabled={selected===0} onClick={()=>step(-1)}/><IconButton icon={ChevronRight} label="Следующее фото" disabled={selected===files.length-1} onClick={()=>step(1)}/>
    </PhotoViewer>}
  </div>;
}
export function ChatAlbumDraft({files,disabled,onRemove,progress}){
  const [urls,setUrls]=useState([]);
  useEffect(()=>{const created=files.map(file=>URL.createObjectURL(file));setUrls(created);return ()=>created.forEach(url=>URL.revokeObjectURL(url));},[files]);
  return <div className="chat-album-draft" aria-label="Фотографии в сообщении"><small role={progress?'status':undefined}>{progress||files.length+' из 10 · '+bytesLabel(files.reduce((sum,file)=>sum+file.size,0))}</small><div>{files.map((file,index)=><div key={index}>{file.type.startsWith('video/')?<video src={urls[index]} controls playsInline preload="metadata" aria-label={file.name}/>:<PhotoPreview src={urls[index]} name={file.name} mime={file.type}/>}<IconButton icon={X} label={'Убрать '+(file.type.startsWith('video/')?'видео':'фото')+' '+(index+1)} disabled={disabled} onClick={()=>onRemove(index)}/><small>{index+1}</small></div>)}</div></div>;
}
