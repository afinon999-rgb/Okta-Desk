import React, { Component, Suspense, useEffect, useState } from 'react';
import {deferredResource,moduleNetworkError} from './deferred-resource.js';

export function deferredPage(load, css, name='default',fallback) {
  const preload=deferredResource(load,css,name);
  // A fresh React.lazy on every mount suspended even a resolved module and
  // kept the fallback visible during React's reveal delay. Keep only the code
  // warm. Each mount still gets a fresh component and the current viewer.
  function Section({read,props}){
    const [result,setResult]=useState(preload.current);
    useEffect(()=>{
      if(result)return;
      let active=true;
      read().then(value=>{if(active)setResult(value);},error=>{
        if(!active)return;
        // Only a mounted page knows this failure blocks navigation. Preloads
        // and component render errors must not initiate a version check.
        if(moduleNetworkError(error)||error?.code==='request_timeout'||error?.code==='stylesheet_failed'){
          window.dispatchEvent(new Event('desk-section-load-error'));
        }
        setResult({error});
      });
      return ()=>{active=false;};
    },[read,result]);
    if(!result)return fallback??<p className="muted" role="status">Открываем раздел…</p>;
    if('error' in result)throw result.error;
    const Page=result.default;
    return <Page {...props}/>;
  }
  function DeferredPage(props){
    const [read,setRead]=useState(()=>preload);
    return <PageContent fallback={fallback} onRetry={()=>setRead(()=>preload.retry)}><Section read={read} props={props}/></PageContent>;
  }
  return Object.assign(DeferredPage,{preload});
}

export class PageContent extends Component {
  state={failed:false,attempts:0};
  static getDerivedStateFromError(){return {failed:true};}
  retry=()=>{this.props.onRetry?.();this.setState(state=>({failed:false,attempts:state.attempts+1}));};
  restart=()=>{
    if(window.confirm('Перезапуск закроет открытые формы. Скопируйте несохранённый текст и проверьте результат отправок. Перезапустить приложение?'))window.location.reload();
  };
  render(){
    if(this.state.failed)return <div className={'connection-error section-load-error'+(this.state.attempts>0?' has-retry-error':'')} role="alert"><span>Не удалось открыть раздел.</span><button className="text-button" onClick={this.retry}>Повторить</button>{this.state.attempts>0&&<><span>Если повтор не помог, сохраните текст открытых форм перед перезапуском.</span><button className="text-button" onClick={this.restart}>Перезапустить приложение</button></>}</div>;
    return <Suspense fallback={this.props.fallback??<p className="muted" role="status">Открываем раздел…</p>}>{this.props.children}</Suspense>;
  }
}
