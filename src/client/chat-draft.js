import {useCallback,useEffect,useState,useSyncExternalStore} from 'react';
import {movableTopic} from '../topics.js';
import {chatMediaType} from '../chat-files.js';
import {readChatPage} from './chat-request.js';
import {draftKey,editDraft,hasDraft,preferredDraft,readDraft,selectDraft,watchDraft} from './drafts.js';

// A move changes visibility, not ownership. Reuse an occupied legacy slot
// in place, including the actual Files kept in memory in this tab.
export function chatDraftKeys(viewer,topic,region,format){
  if(movableTopic(topic))return [draftKey(viewer,topic.id),draftKey(viewer,topic.id,'domodedovo')];
  if(topic.kind==='topic')return [draftKey(viewer,topic.id,region)];
  return [draftKey(viewer,format==='fest'?'fest/'+topic.id:topic.id,'global')];
}

function useSlot(key){
  const subscribe=useCallback(fn=>key?watchDraft(key,fn):()=>{},[key]);
  return useSyncExternalStore(subscribe,()=>key?readDraft(key):null);
}

export function useChatDraft(viewer,topic,region,format,editing=false){
  const keys=chatDraftKeys(viewer,topic,region,format);
  const first=useSlot(keys[0]),second=useSlot(keys[1]);
  const preferred=preferredDraft(first,second);
  // Thread remounts on navigation. Within one editor, clearing or sending
  // must leave an empty input rather than inserting the other draft.
  const [chosen,setChosen]=useState(preferred);
  const index=editing&&second?chosen:preferred;
  const current=index?second:first,other=index?first:second;
  const key=keys[index],otherKey=keys[1-index];
  function switchDraft(){
    if(!otherKey||!hasDraft(readDraft(otherKey)))return;
    selectDraft(otherKey,key);
    setChosen(1-index);
  }
  return {key,current,index,otherKey,switchDraft,canSwitch:hasDraft(other),occupied:hasDraft(current)};
}

const unavailable='Цитата недоступна. Выберите сообщение для ответа.';
export async function resolveReply(ref,topicId,region,signal,read=readChatPage){
  if(ref.topic!==topicId||!Number.isSafeInteger(ref.seq)||ref.seq<=0)throw Error(unavailable);
  const query=new URLSearchParams({id:topicId,region,around:ref.seq});
  const page=(await read('thread?'+query,null,signal)).value;
  const message=page.messages.find(m=>m.seq===ref.seq&&m.topic_id===topicId);
  if(!message||page.moderation?.self)throw Error(unavailable);
  const {part}=ref;
  if(part===undefined)return message;
  const frame=message.album?.[part];
  const name=message.album?frame?.name:part===0?message.file_name:null;
  if(!Number.isSafeInteger(part)||part<0||frame&&frame.part!==part||!chatMediaType(name).startsWith('image/'))throw Error(unavailable);
  return {...message,part,photoLabel:frame?'Фото '+(part+1)+' из '+message.album.length:'Фото'};
}

// Only the identity of the original travels with a movable draft. Obtain the
// quote from the authorized thread on restoration and check again on submit.
export function useChatReply(key,movable,topicId,region,ref,localReply){
  const [local,setLocal]=localReply,[check,setCheck]=useState(null);
  const verify=useCallback(async signal=>{
    try{
      const message=await resolveReply(ref,topicId,region,signal);
      if(signal.aborted||readDraft(key).replyRef!==ref)return false;
      setCheck({ref,message});
      return true;
    }catch{
      if(!signal.aborted&&readDraft(key).replyRef===ref)setCheck({ref,failed:true});
      return false;
    }
  },[key,ref,topicId,region]);
  const result=check?.ref===ref?check:null;
  useEffect(()=>{
    if(!movable||!ref){setCheck(null);return;}
    // An explicit choice already came from the visible thread. A restored
    // slot has no such proof, so resolve it before enabling submission.
    if(result)return;
    setCheck(null);
    const controller=new AbortController();
    void verify(controller.signal);
    return ()=>controller.abort();
  },[movable,ref,verify,result]);
  const setReply=useCallback(value=>{
    if(!movable)return setLocal(value);
    const previous=readDraft(key).replyRef;
    if(typeof value==='function'){
      if(!previous||previous!==ref||value(previous))return;
      value=null;
    }
    const next=value?{topic:topicId,seq:value.seq,...value.part!=null&&{part:value.part}}:null;
    if(next&&previous?.topic===topicId&&next.seq===previous.seq&&next.part===previous.part){
      setCheck({ref:previous,message:value});return;
    }
    setCheck(next?{ref:next,message:value}:null);
    editDraft(key,{replyRef:next});
  },[key,movable,topicId,ref]);
  if(!movable)return [local,setReply];
  if(!ref)return [null,setReply];
  if(result?.message)return [{...result.message,ref,verify},setReply];
  const message=result?.failed?unavailable:'Проверяем цитату…';
  return [{blocked:true,message,retry:result?.failed?()=>setCheck(null):null},setReply];
}
