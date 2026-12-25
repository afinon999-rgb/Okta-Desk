import {PhotoPreview,PhotoViewer} from './photo-viewer.jsx';
import React,{useEffect,useRef,useState} from 'react';
import {ChevronLeft,ChevronRight,X} from 'lucide-react';
import {bytesLabel} from '../collections.js';
import {PhotoImage} from './photo-image.jsx';
import {IconButton} from './ui.jsx';
import {chatMediaType} from '../chat-files.js';
export function ChatAlbum({message,region,canDownload}){
  const [selected,setSelected]=useState(null),frame=useRef(null),files=message.album;
  const url=file=>'/api/chat-file?'+new URLSearchParams({message:message.seq,region,part:file.part});
  if(!canDownload)return <span>{files.length} фото</span>;
  const current=selected===null?null:files[selected];
  return <div className="chat-album" ref={frame}><div className="chat-album-grid">{files.slice(0,4).map((file,index)=><button type="button" className="chat-media-photo" key={file.part} aria-label={index===3&&files.length>4?'Открыть все '+files.length+' фото':'Открыть фото '+(index+1)+' из '+files.length} onClick={()=>setSelected(index)}><PhotoImage src={url(file)+'&view=1'} mime={chatMediaType(file.name)} name={file.name} alt={'Фото '+(index+1)} loading="lazy"/>{index===3&&files.length>4&&<span className="chat-album-more" aria-hidden="true">+{files.length-4}</span>}</button>)}</div>
    {current&&<PhotoViewer src={url(current)+'&view=1'} name={'Фото '+(selected+1)+' из '+files.length} mime={chatMediaType(current.name)} original download={url(current)} downloadName={current.name} onClose={()=>setSelected(null)}>
      <IconButton icon={ChevronLeft} label="Предыдущее фото" disabled={selected===0} onClick={()=>setSelected(index=>index-1)}/><IconButton icon={ChevronRight} label="Следующее фото" disabled={selected===files.length-1} onClick={()=>setSelected(index=>index+1)}/>
    </PhotoViewer>}
  </div>;
}
export function ChatAlbumDraft({files,disabled,onRemove,progress}){
  const [urls,setUrls]=useState([]);
  useEffect(()=>{const created=files.map(file=>URL.createObjectURL(file));setUrls(created);return ()=>created.forEach(url=>URL.revokeObjectURL(url));},[files]);
  return <div className="chat-album-draft" aria-label="Фотографии в сообщении"><small role={progress?'status':undefined}>{progress||files.length+' из 10 · '+bytesLabel(files.reduce((sum,file)=>sum+file.size,0))}</small><div>{files.map((file,index)=><div key={index}><PhotoPreview src={urls[index]} name={file.name} mime={file.type}/><IconButton icon={X} label={'Убрать фото '+(index+1)} disabled={disabled} onClick={()=>onRemove(index)}/><small>{index+1}</small></div>)}</div></div>;
}
