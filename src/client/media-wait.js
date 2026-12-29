// Some mobile engines leave a truncated stream waiting indefinitely
// without emitting an error. Monitor only an actual play attempt.
export function watchPlayback(element,failed){
  let timer;
  function clear(){
    clearTimeout(timer);
    timer=undefined;
  }
  function wait(){
    clear();
    if(element.paused||element.ended)return;
    timer=setTimeout(()=>{
      if(!element.paused&&!element.ended&&element.readyState<3)failed(element);
    },12000);
  }
  function progress(){if(timer!==undefined)wait();}
  const events={play:wait,waiting:wait,progress,playing:clear,pause:clear,ended:clear,error:clear};
  for(const [name,handler] of Object.entries(events))element.addEventListener(name,handler);
  return ()=>{
    clear();
    for(const [name,handler] of Object.entries(events))element.removeEventListener(name,handler);
  };
}
