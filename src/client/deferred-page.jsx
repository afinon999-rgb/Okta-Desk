import React, { Component, Suspense, lazy, useState } from 'react';
import {deferredResource} from './deferred-resource.js';

export function deferredPage(load, css, name='default') {
  const preload=deferredResource(load,css,name);
  function DeferredPage(props){
    const [Page,setPage]=useState(()=>lazy(preload));
    return <PageContent onRetry={()=>setPage(()=>lazy(preload.retry))}><Page {...props}/></PageContent>;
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
