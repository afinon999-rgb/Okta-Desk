// TEMPORARY DIAGNOSTIC ONLY. Observe application state/input; never mutate UI,
// routing, event cancellation, authentication or standalone/browser properties.
if (['4866','4868'].includes(location.port)) {
  const documentId=crypto.randomUUID(),inputs=[];
  let sequence=0;
  function control(target){
    const button=target.closest?.('button');
    if(button?.matches('.mobile-nav button')&&button.textContent.includes('Чат'))return 'chat';
    if(button?.matches('.board-actions .account-button'))return 'profile';
    return 'other';
  }
  for(const type of ['pointerdown','touchstart','mousedown','mouseup','click']) {
    document.addEventListener(type,event=>{
      inputs.push({type,control:control(event.target),trusted:event.isTrusted});
      if(inputs.length>40)inputs.shift();
      report();
    },{capture:true,passive:true});
  }
  function report(){
    const gate=document.getElementById('session-check');
    const data={documentId,sequence:++sequence,at:Date.now(),port:location.port,
      standalone:navigator.standalone===true,displayStandalone:matchMedia('(display-mode: standalone)').matches,
      visible:!document.hidden,route:location.hash,search:location.search,
      ready:Boolean(gate?.hidden&&document.querySelector('.board-grid')&&!document.getElementById('root')?.hidden),
      gateHidden:gate?.hidden===true,dialog:Boolean(document.querySelector('[role=dialog],dialog[open]')),
      chat:Boolean(document.querySelector('.chat-screen')),inputs:[...inputs]};
    fetch('/__qa_home/report',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),keepalive:true}).catch(()=>{});
  }
  addEventListener('hashchange',report);
  document.addEventListener('visibilitychange',report);
  setInterval(report,200);report();
}
