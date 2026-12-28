// Safari may omit history entries created before the first user interaction
// when the user swipes back in a Home Screen app or browser tab.
export function appleTouchBrowser(){
  return /iPhone|iPad|iPod/.test(navigator.userAgent)||
    (/Mac/.test(navigator.platform)&&navigator.maxTouchPoints>1);
}

const marker='desk_chat_launch';
const launchKey='okta-chat-document';

// Safari can freeze the list while the new document is taking over and
// cache a cancelled dynamic import. Only the initial app mount waits for
// this handoff. Ordinary links and a fresh load of the list never wait.
const stagedLists=new WeakMap();
export function stagedAppleList(){return stagedLists.get(window);}

export function openAppleChatDocument(hash,parent){
  if(!appleTouchBrowser()||navigator.userActivation?.hasBeenActive)return false;
  const destination=new URL(window.location.href);
  const nonce=crypto.getRandomValues(new Uint32Array(2)).join('-');
  try{window.sessionStorage.setItem(launchKey,nonce);}catch{return false;}
  // Keep the document URLs distinct in the back list. WebKit can otherwise
  // reuse the thread's document for both entries after its nonce is removed.
  const listURL=new URL(destination);
  listURL.searchParams.set('desk_chat_list','1');
  window.history.replaceState(window.history.state,'',listURL.href);
  destination.searchParams.delete('desk_chat_list');
  destination.searchParams.set(marker,nonce);
  destination.hash=hash;
  const win=window;
  let resume;
  const waiting=new Promise(resolve=>{resume=resolve;});
  stagedLists.set(win,waiting);
  const events=new AbortController(),options={signal:events.signal};
  let leaving=false;
  function finish(){
    events.abort();
    if(stagedLists.get(win)===waiting)stagedLists.delete(win);
    resume();
  }
  win.addEventListener('hashchange',finish,options);
  win.addEventListener('popstate',finish,options);
  win.addEventListener('pagehide',()=>{leaving=true;},options);
  win.addEventListener('pageshow',event=>{if(leaving||event.persisted)finish();},options);
  const open=()=>setTimeout(()=>{
    if(events.signal.aborted||leaving)return;
    try{
      if(win.location.hash!==parent||win.sessionStorage.getItem(launchKey)!==nonce)return finish();
      // A slow destination is indistinguishable from an ignored assignment.
      // Keep the existing startup retry link. A reload of the list has no
      // staged handoff; racing it with a timer poisons its imports again.
      win.location.assign(destination.href);
    }catch{finish();}
  },0);
  // A scripted navigation during the initial load can replace the current
  // document. A later task keeps the list as an actual back destination.
  if(document.readyState==='complete')open();
  else win.addEventListener('load',open,{...options,once:true});
  return true;
}

export function finishAppleChatDocument(hash,parent){
  if(!appleTouchBrowser())return false;
  const url=new URL(window.location.href),nonce=url.searchParams.get(marker);
  if(!nonce)return false;
  url.searchParams.delete(marker);
  let ours=false;
  try{
    ours=window.sessionStorage.getItem(launchKey)===nonce;
    if(ours)window.sessionStorage.removeItem(launchKey);
  }catch{}
  const state=ours?{boardRoute:hash,boardFrom:parent,chatNotice:true}:window.history.state;
  window.history.replaceState(state,'',url.href);
  return ours;
}

// Only a completed horizontal movement from the left edge belongs to this
// fallback. Native paging, controls and zoom retain all other touches.
export function watchAppleChatSwipe(hash){
  if(!appleTouchBrowser())return;
  const listeners=new AbortController(),passive={capture:true,passive:true,signal:listeners.signal};
  let start=null,claimed=false,pending;
  const clear=()=>{clearTimeout(pending);start=null;claimed=false;};
  const stop=()=>{clear();listeners.abort();};
  function backIfStillInThread(){
    if(window.location.hash!==hash||document.hidden)return;
    stop();
    window.history.back();
  }
  window.addEventListener('touchstart',e=>{
    clear();
    const touch=e.touches[0];
    if(e.touches.length!==1||touch.clientX>18||(window.visualViewport?.scale??1)>1.01||
      e.target?.closest?.('button,input,textarea,select,a,[contenteditable="true"],.scrim,[role="dialog"],video,audio'))return;
    start={x:touch.clientX,y:touch.clientY,id:touch.identifier};
  },passive);
  window.addEventListener('touchmove',e=>{
    if(!start)return;
    const touch=e.touches[0];
    if(e.touches.length!==1||start.id!==touch.identifier){clear();return;}
    const dx=touch.clientX-start.x,dy=Math.abs(touch.clientY-start.y);
    if(dx< -5||(dy>10&&dy>=dx)){clear();return;}
    if(!e.cancelable){claimed=false;return;}
    if(dx<14||dx<dy*2)return;
    e.preventDefault();claimed=e.defaultPrevented;
  },{...passive,passive:false});
  window.addEventListener('touchend',e=>{
    const touch=e.changedTouches[0];
    const complete=start&&!e.touches.length&&touch?.identifier===start.id&&
      (window.visualViewport?.scale??1)<=1.01&&
      touch.clientX-start.x>=Math.min(100,window.innerWidth*.25)&&
      touch.clientX-start.x>2*Math.abs(touch.clientY-start.y);
    const handled=claimed;
    clear();
    if(complete&&window.location.hash===hash){
      if(handled)backIfStillInThread();
      // Safari can send only the final position, or an uncancelable move.
      // Let its own back transition finish first. Navigation cancels this timer.
      else pending=setTimeout(backIfStillInThread,600);
    }
  },passive);
  window.addEventListener('popstate',clear,passive);
  window.addEventListener('hashchange',clear,passive);
  window.addEventListener('pagehide',stop,passive);
  window.addEventListener('visibilitychange',clear,passive);
  window.addEventListener('touchcancel',clear,passive);
  window.addEventListener('resize',clear,passive);
  window.addEventListener('orientationchange',clear,passive);
  return stop;
}
