import React,{useEffect,useState} from 'react';
import {ChevronLeft,ChevronRight,Download,X} from 'lucide-react';
import {PhotoImage} from './photo-image.jsx';
import {Dialog,IconButton} from './ui.jsx';
import {chatMediaType} from '../chat-files.js';
export function ChatAlbum({message,region,canDownload}){
  const [selected,setSelected]=useState(null),files=message.album;
  const url=file=>'/api/chat-file?'+new URLSearchParams({message:message.seq,region,part:file.part});
  if(!canDownload)return <span>{files.length} фото</span>;
  const current=selected===null?null:files[selected];
  return <div className="chat-album"><div className="chat-album-grid">{files.map((file,index)=><button type="button" className="chat-media-photo" key={file.part} aria-label={'Открыть фото '+(index+1)+' из '+files.length} onClick={()=>setSelected(index)}><PhotoImage src={url(file)+'&view=1'} mime={chatMediaType(file.name)} name={file.name} alt={'Фото '+(index+1)} loading="lazy"/></button>)}</div>
    {current&&<Dialog title={'Фото '+(selected+1)+' из '+files.length} className="chat-album-viewer" onClose={()=>setSelected(null)}><PhotoImage className="chat-media-full" src={url(current)+'&view=1'} mime={chatMediaType(current.name)} name={current.name} alt={current.name}/>
      <div className="chat-album-controls"><IconButton icon={ChevronLeft} label="Предыдущее фото" disabled={selected===0} onClick={()=>setSelected(index=>index-1)}/><a className="button secondary" href={url(current)} download={current.name}><Download size={18}/>Скачать фото</a><IconButton icon={ChevronRight} label="Следующее фото" disabled={selected===files.length-1} onClick={()=>setSelected(index=>index+1)}/></div>
    </Dialog>}
  </div>;
}
export function ChatAlbumDraft({files,disabled,onRemove}){
  const [urls,setUrls]=useState([]);
  useEffect(()=>{const created=files.map(file=>URL.createObjectURL(file));setUrls(created);return ()=>created.forEach(url=>URL.revokeObjectURL(url));},[files]);
  return <div className="chat-album-draft" aria-label="Фотографии в сообщении"><small>{files.length} фото · до 6 фото, всего до 15 МБ</small><div>{files.map((file,index)=><div key={index}><img src={urls[index]} alt={file.name}/><IconButton icon={X} label={'Убрать фото '+(index+1)} disabled={disabled} onClick={()=>onRemove(index)}/><small>{index+1}</small></div>)}</div></div>;
}
