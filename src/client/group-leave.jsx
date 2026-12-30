import React,{useRef,useState} from 'react';
import {api,Dialog,FormError} from './ui.jsx';

export function GroupLeave({topic,viewer,onClose,onLeft}){
  const [version]=useState(topic.group_version||'');
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  const lock=useRef(false);
  function cancel(){if(!lock.current)onClose();}
  async function leave(){
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{
      await api('direct/group-member',{id:topic.kind==='group_topic'?topic.parent_id:topic.id,target:viewer.id,operation:'leave',version});
      onLeft();
    }catch(e){setError(e.message);lock.current=false;setBusy(false);}
  }
  return <Dialog title="Выйти из группы?" onClose={cancel} busy={busy}>
      <div className="detail-stack">
        <p>Вы потеряете доступ к группе «{topic.parent_title||topic.title}» и всем её темам. У других участников переписка сохранится.</p>
        <FormError message={error}/>
        <div className="button-row">
          <button type="button" className="button secondary" onClick={cancel} disabled={busy}>Отмена</button>
          <button type="button" className="button primary" onClick={leave} disabled={busy}>{busy?'Выходим…':'Выйти'}</button>
        </div>
      </div>
    </Dialog>;
}
