import React, { Component, Suspense, useEffect, useState } from 'react';
import {sectionEvent} from './section-diagnostics.js';
import {deferredResource,assetFailure,reportSection} from './deferred-resource.js';
import {onReadRecovery} from './read-recovery.js';

export function deferredPage(load, css, name='default',fallback,{retryVisible=true,interactive=false,area=name}={}) {
  const preload=deferredResource(load,css,name);
  // A fresh React.lazy on every mount suspended even a resolved module and
  // kept the fallback visible during React's reveal delay. Keep only the code
  // warm. Each mount still gets a fresh component and the current viewer.
  function Section({read,props}){
    const [result,setResult]=useState(preload.current);
    useEffect(()=>{
      if(result)return;
      let active=true;
      // Never reopen a recorder in response to a network event. Only an
      // explicit user action can trigger microphone or camera permissions.
      let timer;
      function attempt(retried){
        // Joining a rejected prefetch consumes no URL. A visible mount
        // then has exactly one timed retry, regardless of prefetch timing.
        const fetchCode=retried?preload.retry:interactive&&read===preload?preload.mounted:read;
        const start=Date.now();
        fetchCode().then(value=>{
          if(!active)return;
          if(retried||read===preload.retry)sectionEvent(area,'done','recovered',start);
          setResult(value);
        },error=>{
          if(!active)return;
          reportSection(error,load,area);
          if(!retried&&retryVisible&&!interactive&&read===preload&&assetFailure(error)&&preload.canRestore()&&canRetry()){
            timer=setTimeout(()=>{
              if(!active)return;
              if(canRetry())attempt(true);else failed(error);
            },450);
          }else failed(error);
        });
      }
      function canRetry(){
        return !document.hidden&&navigator.onLine!==false&&!navigator.connection?.saveData;
      }
      function failed(error){
        if(assetFailure(error)||interactive&&error?.name==='SyntaxError'){
          window.dispatchEvent(new Event('desk-section-load-error'));
          if(interactive){props.onUnavailable();return;}
        }
        setResult({error});
      }
      attempt(false);
      return ()=>{active=false;clearTimeout(timer);};
    },[read,result]);
    if(!result)return fallback??<p className="muted" role="status">Открываем раздел…</p>;
    if('error' in result)throw result.error;
    const Page=result.default;
    return <Page {...props}/>;
  }
  function DeferredPage(props){
    const [read,setRead]=useState(()=>preload);
    return <PageContent source={load} section={area} restore={retryVisible&&!interactive&&preload.canRestore} fallback={fallback} onRetry={()=>setRead(()=>preload.retry)}><Section read={read} props={props}/></PageContent>;
  }
  return Object.assign(DeferredPage,{preload});
}

export class PageContent extends Component {
  state={failed:false,attempts:0};
  static getDerivedStateFromError(){return {failed:true};}
  componentDidCatch(error){
    reportSection(error,this.props.source,this.props.section,true);
    if(!this.props.restore||this.state.restored||!assetFailure(error)||!this.props.restore())return;
    this.stopRestore=onReadRecovery(()=>{
      if(navigator.connection?.saveData)return;
      this.props.onRetry();
      this.setState({failed:false,restored:true});
    });
  }
  componentWillUnmount(){this.stopRestore?.();}
  retry=()=>{this.stopRestore?.();this.props.onRetry?.();this.setState(state=>({failed:false,attempts:state.attempts+1}));};
  restart=()=>{
    if(window.confirm('Перезапуск закроет открытые формы. Скопируйте несохранённый текст и проверьте результат отправок. Перезапустить приложение?'))window.location.reload();
  };
  render(){
    if(this.state.failed)return <div className={'connection-error section-load-error'+(this.state.attempts>0?' has-retry-error':'')} role="alert"><span>Не удалось открыть раздел.</span><button className="text-button" onClick={this.retry}>Повторить</button>{this.state.attempts>0&&<><span>Если повтор не помог, сохраните текст открытых форм перед перезапуском.</span><button className="text-button" onClick={this.restart}>Перезапустить приложение</button></>}</div>;
    return <Suspense fallback={this.props.fallback??<p className="muted" role="status">Открываем раздел…</p>}>{this.props.children}</Suspense>;
  }
}
