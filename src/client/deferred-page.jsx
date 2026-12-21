import React, { Component, Suspense, lazy } from 'react';

function stylesheet(href) {
  return new Promise((resolve,reject)=>{
    const link=document.createElement('link');
    link.rel='stylesheet';
    link.href=href;
    link.onload=resolve;
    link.onerror=()=>{link.remove();reject(new Error('Не удалось загрузить оформление.'));};
    document.head.append(link);
  });
}

export function deferredPage(load, css, name='default') {
  let pending;
  const preload=()=>pending??=(async()=>{
    try{
      const [module]=await Promise.all([load(),css&&stylesheet(css)]);
      return {default:module[name]};
    }catch(error){pending=null;throw error;}
  })();
  return Object.assign(lazy(preload),{preload});
}

export class PageContent extends Component {
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  render(){
    if(this.state.failed)return <div className="connection-error" role="alert"><span>Не удалось открыть раздел.</span><button className="text-button" onClick={()=>window.location.reload()}>Обновить</button></div>;
    return <Suspense fallback={this.props.fallback??<p className="muted" role="status">Открываем раздел…</p>}>{this.props.children}</Suspense>;
  }
}
