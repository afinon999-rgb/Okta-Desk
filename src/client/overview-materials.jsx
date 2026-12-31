import React,{useEffect,useRef,useState} from 'react';
import {BookOpen,FileText,ListChecks,SlidersHorizontal} from 'lucide-react';
import {kinds} from '../shared.js';
import {canReadStaffSchedule,canEditMaterials} from '../roles.js';
import {api,Dialog,SectionTitle} from './ui.jsx';
import {PageContent,deferredPage} from './deferred-page.jsx';
import {goto,gotoMaterialLibrary} from './navigation.js';
import './overview-materials.css';

const Editor=deferredPage(()=>import('./overview-material-editor.jsx'),null,'default',undefined,{area:'MaterialEditor'});
export function OverviewMaterials({data}){
  const {viewer}=data;
  const [result,setResult]=useState(null),[error,setError]=useState(''),[editing,setEditing]=useState(false);
  const request=useRef(0),controller=useRef(null);
  async function load(){
    const generation=++request.current;
    try{
      controller.current?.abort();controller.current=new AbortController();
      const value=await api('home-materials',undefined,controller.current.signal);
      if(generation===request.current){setResult(value);setError('');}
    }catch(e){
      if(generation===request.current){
        if([401,403,409].includes(e.status)){setResult(null);setEditing(false);}
        setError(e.message);
      }
    }
  }
  useEffect(()=>{
    load();
    const visible=()=>{if(!document.hidden)load();};
    document.addEventListener('visibilitychange',visible);
    return ()=>{request.current++;controller.current?.abort();document.removeEventListener('visibilitychange',visible);};
  },[viewer.id,viewer.active_format]);
  const cards=result?.cards||[];
  const editable=cards.some(card=>((viewer.is_owner||!viewer.role?.startsWith('custom:'))&&canEditMaterials(viewer,card.area)));
  return <section className="panel shifts-library">
    <SectionTitle icon={BookOpen} title="Материалы смены" actionText="Все материалы" action={()=>goto(canReadStaffSchedule(viewer)?'schedule':'materials')}/>
    {error&&<div className="connection-error" role="alert"><span>{error}</span><button type="button" className="text-button" onClick={load}>Повторить</button></div>}
    {!result&&!error&&<p className="home-material-status" role="status">Загружаем подборку…</p>}
    <div className="home-material-cards">{cards.map(card=>{
      const Icon=card.kind==='checklist'?ListChecks:FileText;
      return <button key={card.slot} type="button" className="home-material-card" onClick={()=>goto('materials',card.id)}>
        <span className={'home-material-icon '+card.area}><Icon size={21} aria-hidden="true"/></span>
        <span><strong>{card.title}</strong><small>{kinds[card.kind]}</small></span>
      </button>;
    })}</div>
    <div className="home-library-tools">
      <button type="button" onClick={()=>gotoMaterialLibrary('guide')}><FileText size={16}/>Инструкции</button>
      <button type="button" onClick={()=>gotoMaterialLibrary('checklist')}><ListChecks size={17}/>Чек-листы</button>
      {editable&&<button type="button" className="home-curate" onClick={()=>setEditing(true)}><SlidersHorizontal size={16}/>Настроить подборку</button>}
    </div>
    {editing&&editable&&<Dialog title="Настроить подборку" onClose={()=>setEditing(false)}><PageContent>
      <Editor viewer={viewer} cards={cards} team={data.materials} onConflict={load} onSaved={next=>{
        request.current++;controller.current?.abort();setResult(next);setError('');setEditing(false);
      }}/>
    </PageContent></Dialog>}
  </section>;
}
