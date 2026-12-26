import React,{useEffect,useRef,useState} from 'react';
import {commonChatId} from '../topics.js';
import {announcementRoom,newsDesk} from '../broadcast.js';
import {api,Dialog,FormError} from './ui.jsx';

export function ChatRemoval({topic,region,through,onClose,onDone}){
  const common=topic.id===commonChatId,news=[announcementRoom,newsDesk].includes(topic.id),simple=common||news||topic.kind==='direct';
  const personal=topic.kind==='direct',group=topic.kind==='private_group',nested=topic.kind==='group_topic';
  const [info,setInfo]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[revision,reload]=useState(0);
  const lock=useRef(false);
  useEffect(()=>{
    if(simple)return;
    let active=true;
    api('topic/removal?'+new URLSearchParams({id:topic.id,region}))
      .then(result=>{if(active)setInfo(result);}).catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[topic.id,region,simple,revision]);
  async function submit(){
    if(lock.current||(!simple&&!info))return;
    lock.current=true;setBusy(true);setError('');
    try{
      if(common)await api('topic/preference?region='+region,{topic:topic.id,flag:'hidden',enabled:!topic.personal_hidden});
      else if(news)await api('topic/archive-news',{id:topic.id,archived:!topic.archived});
      else if(personal)await api('direct/hide',{id:topic.id,through_seq:through});
      else await api('topic/remove?region='+region,{id:topic.id,confirm:topic.id,through_seq:info.through_seq});
      onDone();
    }catch(e){
      setError(e.message);
      if(!simple&&e.status===409){setInfo(null);reload(n=>n+1);}
    }finally{lock.current=false;setBusy(false);}
  }
  return <Dialog title={common?(topic.personal_hidden?'Вернуть общий чат?':'Скрыть общий чат у меня?'):news?(topic.archived?'Вернуть тему в чаты?':'Убрать новостную тему?'):personal?'Скрыть личный чат?':group?'Удалить личную группу?':'Удалить тему для всех?'} onClose={()=>{if(!busy)onClose();}}>
    <div className="detail-stack">
      {common?<p>Общий чат двух форматов нельзя удалить для всех. {topic.personal_hidden?'Чат вернётся в ваш список.':'Чат исчезнет только из вашего списка; найти и вернуть его можно в разделе «Скрытые у меня». История, участие и уведомления сохранятся.'}</p>:news?<p>Новости остаются на главной. {topic.archived?'Тема вернётся в список чатов.':'Тема будет убрана из списка команды без удаления истории. Уполномоченный руководитель сможет вернуть её.'}</p>:personal?<p>Чат с «{topic.title}» исчезнет из вашего списка. У собеседника переписка сохранится. Новое сообщение или повторное открытие через список коллег вернёт чат со всей историей.</p>:
        info&&!group&&!nested?<p>Тема «{info.title}» исчезнет у всех участников обоих форматов. Сообщения ({info.count}) и вложения сохранятся в архиве. Вернуть тему из приложения нельзя.</p>:info?<p>{group?'Личная группа':nested?'Тема группы':'Тема'} «{info.title}» исчезнет у всех участников{info.region==='both'?' в обоих регионах':''}.{group&&info.nested_count>0?' Вместе с ней будут удалены вложенные темы: '+info.nested_count+'.':''} Сообщений для удаления — {info.count}. Вложения также будут удалены. Отменить удаление в приложении нельзя.</p>:
        !error&&<p role="status">Проверяем историю {group?'группы':'темы'}…</p>}
      <FormError message={error}/>
      {!simple&&!info&&error&&<button type="button" className="text-button" onClick={()=>{setError('');reload(n=>n+1);}}>Обновить</button>}
      <div className="button-row"><button type="button" className="button secondary" disabled={busy} onClick={onClose}>Отмена</button>
        <button type="button" className={'button '+(simple?'primary':'danger')} disabled={busy||(!simple&&!info)} onClick={submit}>{common?(topic.personal_hidden?'Вернуть в мои чаты':'Скрыть у меня'):news?(topic.archived?'Вернуть':'Убрать тему'):personal?'Скрыть у меня':group?'Удалить группу и историю':nested?'Удалить тему и историю':'Удалить тему для всех'}</button>
      </div>
    </div>
  </Dialog>;
}
