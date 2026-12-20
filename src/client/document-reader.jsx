import {PhotoImage} from './photo-image.jsx';
import React,{useEffect,useState} from 'react';
import {ChevronLeft,ChevronRight,FileText} from 'lucide-react';
import {api,Dialog,IconButton} from './ui.jsx';

export function DocumentReader({id,source,name}){
  const [open,setOpen]=useState(false),[page,setPage]=useState(1),[result,setResult]=useState(null),[error,setError]=useState('');
  useEffect(()=>{
    if(!open)return;
    let current=true;
    setResult(null);setError('');
    api('document-page?'+new URLSearchParams({source,id,page})).then(v=>{if(current)setResult(v);})
      .catch(e=>{if(current)setError(e.message);});
    return ()=>{current=false;};
  },[open,page,id,source]);
  return <><button type="button" className="button secondary" onClick={()=>{setPage(1);setOpen(true);}}><FileText size={16}/>Читать PDF</button>
    {open&&<Dialog title={name} onClose={()=>setOpen(false)} wide><div className="detail-stack">
      {error?<p role="alert">{error}</p>:!result?<p role="status">Загружаем страницу…</p>:<>
        {result.pages>1&&<div className="button-row"><IconButton icon={ChevronLeft} label="Предыдущая страница" disabled={page<=1} onClick={()=>setPage(page-1)}/>
          <span>Страница {page} из {result.pages}</span><IconButton icon={ChevronRight} label="Следующая страница" disabled={page>=result.pages} onClick={()=>setPage(page+1)}/></div>}
        {result.scan?<img className="scan-page-image" alt={'Скан страницы '+page} src={result.scan} draggable={false} onContextMenu={e=>e.preventDefault()}/>:
          <p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{result.text||'У этой страницы нет доступного предпросмотра. Попросите автора добавить описание в материал.'}</p>}
      </>}
    </div></Dialog>}
  </>;
}

export function InlinePhoto({src,name,onError,buttonLabel}){
  const [open,setOpen]=useState(false);
  const originalMenu=e=>e.preventDefault();
  return <><button type="button" className={buttonLabel?'button secondary':'inline-photo-thumb'} aria-label={'Посмотреть фото «'+name+'»'} onClick={()=>setOpen(true)}>
    {buttonLabel||<PhotoImage name={name} loading="lazy" src={src} alt={name} draggable={false} onContextMenu={originalMenu} onError={onError}/>}
  </button>{open&&<Dialog title={name} onClose={()=>setOpen(false)} wide><PhotoImage name={name} className="inline-photo-large" src={src} alt={name} draggable={false} onContextMenu={originalMenu}/></Dialog>}</>;
}
