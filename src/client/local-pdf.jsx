import React,{useEffect,useRef,useState} from 'react';

export default function LocalPdf({file}){
  const canvas=useRef(null);
  const [pdf,setPdf]=useState(null),[page,setPage]=useState(1),[error,setError]=useState('');
  useEffect(()=>{
    let active=true,document;
    (async()=>{
      const {getDocumentProxy}=await import('unpdf');
      document=await getDocumentProxy(new Uint8Array(await file.arrayBuffer()),{isEvalSupported:false,useWorkerFetch:false,useWasm:false,maxImageSize:6000000,verbosity:0});
      if(active)setPdf(document);else await document.loadingTask.destroy();
    })().catch(()=>{if(active)setError('Не удалось прочитать этот PDF на устройстве.');});
    return ()=>{active=false;document?.loadingTask.destroy().catch(()=>{});};
  },[file]);
  useEffect(()=>{
    if(!pdf)return;
    let current=true,render;
    pdf.getPage(page).then(p=>{
      if(!current)return;
      const size=p.getViewport({scale:1}),viewport=p.getViewport({scale:Math.min(2,1400/Math.max(size.width,size.height))});
      const element=canvas.current;element.width=Math.ceil(viewport.width);element.height=Math.ceil(viewport.height);
      render=p.render({canvas:element,canvasContext:element.getContext('2d'),viewport});
      return render.promise;
    }).catch(()=>{if(current)setError('Не удалось показать страницу PDF.');});
    return ()=>{current=false;render?.cancel();};
  },[pdf,page]);
  return <div>{error&&<small role="alert">{error}</small>}
    {pdf?<><canvas ref={canvas} aria-label={'Страница '+page+' из '+pdf.numPages}/>
      {pdf.numPages>1&&<div className="button-row"><button type="button" disabled={page===1} onClick={()=>setPage(page-1)}>Назад</button><span>{page} / {pdf.numPages}</span>
      <button type="button" disabled={page===pdf.numPages} onClick={()=>setPage(page+1)}>Дальше</button></div>}</>:!error&&<small role="status">Открываем PDF…</small>}</div>;
}
