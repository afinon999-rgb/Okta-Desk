import React,{useLayoutEffect,useRef,useState} from 'react';
import {prepareCameraPhoto} from './camera-photo.js';
import {sessionHeaders} from './api.js';
import {photoLimit} from '../collections.js';
// Keep the authorized original untouched. Only unsupported HEIC/HEIF display gets a local JPEG.
export function PhotoImage({src,name='',mime='',onError,...props}){
  const [local,setLocal]=useState(''),attempted=useRef(false),task=useRef(null),object=useRef('');
  const identity=JSON.stringify(sessionHeaders()),source=src+'|'+identity;
  useLayoutEffect(()=>{
    attempted.current=false;setLocal('');
    return ()=>{task.current?.abort();task.current=null;if(object.current)URL.revokeObjectURL(object.current);object.current='';};
  },[source]);
  async function failed(event){
    if(attempted.current||!(/image\/hei[cf]/i.test(mime)||/\.(heic|heif)$/i.test(name))){onError?.(event);return;}
    attempted.current=true;const controller=new AbortController();task.current=controller;
    try{
      const target=new URL(src,window.location.href);if(target.origin!==window.location.origin)throw Error('Фото недоступно.');
      const response=await fetch(target,{credentials:'same-origin',headers:sessionHeaders(),signal:controller.signal});if(!response.ok)throw Error('Фото недоступно.');
      const reader=response.body.getReader(),pieces=[];let size=0;
      try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>photoLimit)throw Error('Фото превышает допустимый размер.');pieces.push(value);}}finally{await reader.cancel();reader.releaseLock();}
      const input=new File(pieces,name||'photo.heic',{type:mime||response.headers.get('Content-Type')||'image/heic'});
      const prepared=await prepareCameraPhoto(input,4*1024*1024,{normalize:true,jpegOnly:true});
      if(controller.signal.aborted)return;
      object.current=URL.createObjectURL(prepared.file);setLocal(object.current);
    }catch{if(!controller.signal.aborted)onError?.(event);}
  }
  return <img {...props} src={local||src} onError={failed}/>;
}
