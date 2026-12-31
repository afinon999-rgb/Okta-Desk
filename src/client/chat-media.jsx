import {ViewedPhoto} from './viewed-photo.jsx';
import React,{useState} from 'react';
import {PhotoViewer} from './photo-viewer.jsx';
import {MediaCover} from './media-cover.jsx';
import {MediaVideo} from './media-video.jsx';

export function ChatMedia({name,url,type,actions}){
  const [opened,setOpened]=useState(null);
  const preview=url+'&view=1';
  return <div className="chat-media">
    {type.startsWith('video/')?<MediaVideo key={preview} src={preview} label={name} original/>:
      <button type="button" className="chat-media-photo" aria-label="Открыть фото" aria-haspopup="dialog" onClick={()=>setOpened(preview)}>
        <ViewedPhoto src={preview}><MediaCover/></ViewedPhoto>
      </button>}
    {opened===preview&&<PhotoViewer chat={actions||{}} src={preview} name={name||'Фото'} downloadName={name} mime={type} original download={url} onClose={()=>setOpened(null)}/>}
  </div>;
}
