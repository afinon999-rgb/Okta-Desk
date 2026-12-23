import {canParticipate} from '../roles.js';

export function canContactDirect(context){
  const {id,data,topic,person}=context||{};
  const viewer=data?.viewer;
  return Boolean(viewer?.staff_access&&['brew','fest'].includes(viewer.active_format)&&canParticipate(viewer)&&person?.id===id&&Boolean(id)&&person.id!==viewer.id&&
    data.chat_members?.some(member=>member.id===person.id)&&
    [...(data.topics||[]),...(data.rooms||[])].some(room=>room.id===topic?.id&&room.kind===topic.kind)&&
    !(topic.kind==='direct'&&topic.peer_id===person.id));
}

// This action only opens the server-approved room. Drafts and message bodies never enter it.
export function contactDirectAction({read,request,refresh,close,navigate,onBusy,onError}){
  let busy=false,closed=false,generation=0,controller=null;
  return {
    async open(){
      if(busy||closed)return;
      const initial=read();
      if(!canContactDirect(initial))return;
      if(initial.blocked){onError(initial.blocked);return;}
      const scope=[initial.data.viewer.id,initial.data.viewer.active_format,initial.topic.id,initial.person.id,initial.data.region,initial.topic.kind];
      const current=()=>{
        const now=read();
        return !closed&&canContactDirect(now)&&!now.blocked&&scope.every((value,index)=>value===[now.data.viewer.id,now.data.viewer.active_format,now.topic.id,now.person.id,now.data.region,now.topic.kind][index]);
      };
      const turn=++generation;busy=true;controller=new AbortController();onBusy(true);onError('');
      try{
        const result=await request('direct',{person_id:initial.person.id},controller.signal);
        if(!current())return;
        const fresh=await refresh();
        if(!current())return;
        const viewer=fresh?.viewer;
        const room=fresh?.rooms?.find(room=>room.id===result?.id&&room.kind==='direct'&&room.peer_id===initial.person.id);
        if(!viewer||viewer.id!==scope[0]||viewer.active_format!==scope[1]||
          !canContactDirect({id:initial.person.id,data:fresh,topic:initial.topic,person:initial.person})||!room||room.id===initial.topic.id)
          throw Error('Не удалось подтвердить доступ к личной переписке. Обновите чат и попробуйте ещё раз.');
        close();navigate(room.id);
      }catch(error){if(current())onError(error.message||'Не удалось открыть переписку. Попробуйте ещё раз.');}
      finally{if(!closed&&turn===generation){busy=false;controller=null;onBusy(false);}}
    },
    cancel(){closed=true;generation++;controller?.abort();controller=null;}
  };
}
