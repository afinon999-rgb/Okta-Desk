import React,{useEffect,useRef,useState} from 'react';
import {api,Field,FormError,MetaTime} from './ui.jsx';

export function TaskComments({taskId,canPost}){
  const [items,setItems]=useState([]),[before,setBefore]=useState(null),[body,setBody]=useState('');
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[revision,setRevision]=useState(0);
  const lock=useRef(false),attempt=useRef(null);
  const path='task/comments?'+new URLSearchParams({id:taskId});
  useEffect(()=>{
    let active=true;
    api(path).then(page=>{if(active){setItems(page.items);setBefore(page.before);setError('');}})
      .catch(e=>{if(active){setItems([]);setBefore(null);setError(e.message);}});
    return ()=>{active=false;};
  },[path,revision]);
  async function submit(event){
    event.preventDefault();
    const text=body.trim();
    if(lock.current||!text)return;
    lock.current=true;setBusy(true);setError('');
    if(attempt.current?.body!==text)attempt.current={token:crypto.randomUUID(),body:text};
    try{
      await api('task/comments',{id:taskId,...attempt.current});
      setBody('');attempt.current=null;setRevision(n=>n+1);
    }catch(e){setError(e.message);}
    finally{lock.current=false;setBusy(false);}
  }
  async function earlier(){
    if(lock.current||!before)return;
    lock.current=true;setBusy(true);
    try{
      const page=await api(path+'&before='+before);
      setItems(current=>[...page.items,...current]);setBefore(page.before);setError('');
    }catch(e){setError(e.message);}
    finally{lock.current=false;setBusy(false);}
  }
  return <section className="task-comments"><h3>Комментарии</h3>
    {before&&<button type="button" className="text-button" disabled={busy} onClick={earlier}>Ранее</button>}
    {items.map(item=><article key={item.seq}><strong>{item.name}</strong> · <MetaTime at={item.created_at}/><p className="body-text">{item.body}</p></article>)}
    {canPost&&<form className="form" onSubmit={submit}><Field label="Добавить комментарий"><textarea rows={2} maxLength={2000}
      disabled={busy} value={body} onChange={event=>setBody(event.target.value)} required/></Field>
      <button className="button secondary" disabled={busy||!body.trim()}>Отправить</button></form>}
    <FormError message={error}/>{error&&<button type="button" className="text-button" disabled={busy} onClick={()=>setRevision(n=>n+1)}>Обновить комментарии</button>}
  </section>;
}
