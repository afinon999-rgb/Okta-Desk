import {transientReadError} from './read-recovery.js';

// Passive polls may share a pending read. A committed write, a new query or a privacy lock supersedes it.
export function refreshRequests(){
  let current=null,lastReconnect=-Infinity,denied=false,transient=false,opening=true;
  const blocked=status=>status>=400&&status<500;
  function response(status){if(current)current.headers=true;if(blocked(status))denied=true;}
  function invalidate(error){
    current?.controller.abort();current=null;lastReconnect=-Infinity;denied=blocked(error?.status);opening=true;
  }
  // Coalesce noisy changes, but a second real handoff must be able to
  // dislodge a stalled replacement. Never interrupt a response with headers.
  function reconnect(wake,reset){
    if(denied)return;
    const now=Date.now();
    if(current?.chunk!=null&&now>=current.chunk&&now-current.chunk<1500){current.retry={wake,reset};return;}
    if(current?.recovering&&(current.headers||now-lastReconnect<1500||current.replaced)){current.retry={wake,reset};return;}
    const replaced=!!current?.recovering;
    if(now>=lastReconnect&&now-lastReconnect<1000)return;
    invalidate();reset?.();lastReconnect=now;
    wake();
    if(current){current.recovering=true;current.replaced=replaced;}
  }
  // A missed passive tick can fund one replacement of a silent poll.
  // Never spend a focus, push, reconnect or committed write as a tick.
  function poll(wake){
    if(!current)return wake();
    current.missed=true;
    const check=current.onPoll;
    current.onPoll=null;
    check?.();
    return current.promise;
  }
  function canReplace(onPoll){
    if(!current||current.headers||current.recovering||denied)return false;
    // Keep at most one recovery check on the operation that missed the tick.
    current.onPoll=onPoll;
    return current.missed;
  }
  function progress(){if(current)current.chunk=Date.now();}
  function failed(error){
    if(!current)return;
    denied=blocked(error.status);
    transient=current.transient=transientReadError(error);
    if(current.transient)lastReconnect=-Infinity;
  }
  const run=(load,join=false,queue=false)=>{
    // Push bursts retain one trailing refresh, so a change arriving during a
    // snapshot is checked after it without starting parallel passive reads.
    if(queue&&current){current.next=load;return current.promise;}
    if(join&&current)return current.promise;
    current?.controller.abort();
    const ticket={controller:new AbortController()};current=ticket;denied=transient=false;
    ticket.promise=Promise.resolve().then(()=>load(()=>current===ticket,ticket.controller.signal)).finally(()=>{
      if(current!==ticket)return;
      current=null;opening=false;
      if(ticket.next&&!denied)return run(ticket.next,true);
      if(ticket.retry&&ticket.transient)reconnect(ticket.retry.wake,ticket.retry.reset);
    });
    return ticket.promise;
  };
  return {invalidate,run,reconnect,response,progress,poll,canReplace,failed,opening:()=>opening,retryable:()=>transient&&!denied&&!current};
}

// Snapshots are JSON. Keep existing references for unchanged subtrees so an unrelated update
// (for example a read receipt) does not rerender every material, role or chat message.
export function shareSnapshot(previous,next){
  if(previous===next||!previous||!next||typeof previous!=='object'||typeof next!=='object'||Array.isArray(previous)!==Array.isArray(next))return next;
  const keys=Object.keys(next);let unchanged=keys.length===Object.keys(previous).length;
  for(const key of keys){
    next[key]=shareSnapshot(previous[key],next[key]);
    if(next[key]!==previous[key])unchanged=false;
  }
  return unchanged?previous:next;
}

// The bounds describe only the interval checked by the server. An exhaustive
// older page starts at zero; a partial page starts at its first returned row.
export function threadPageBounds(page,before,anchor){
  return {
    from:page.more?(page.messages[0]?.seq??0):0,
    to:before?before-1:anchor?(page.messages.at(-1)?.seq??0):Number.MAX_SAFE_INTEGER
  };
}

// The server returns unique message IDs in ascending order. Only the section
// touched by a page needs comparing, even when many older pages are open.
export function mergeMessages(previous,page,from,to){
  if(from!==undefined&&to!==undefined){
    const before=previous.filter(row=>row.seq<from),middle=previous.filter(row=>row.seq>=from&&row.seq<=to),after=previous.filter(row=>row.seq>to);
    const section=[];let index=0;
    for(const row of page){
      while(index<middle.length&&middle[index].seq<row.seq)index++;
      const old=middle[index];
      if(old?.seq===row.seq){section.push(shareSnapshot(old,row));index++;}
      else section.push(row);
    }
    const merged=before.concat(section,after);
    return merged.length===previous.length&&merged.every((row,index)=>row===previous[index])?previous:merged;
  }
  if(!page.length)return previous;
  let start=0,high=previous.length;
  while(start<high){
    const middle=Math.floor((start+high)/2);
    if(previous[middle].seq<page[0].seq)start=middle+1;
    else high=middle;
  }
  let index=start,changed=false;
  const section=[];
  for(const row of page){
    while(index<previous.length&&previous[index].seq<row.seq)section.push(previous[index++]);
    const old=previous[index];
    if(old?.seq===row.seq){
      const updated=shareSnapshot(old,row);
      section.push(updated);
      if(updated!==old)changed=true;
      index++;
    }else{
      section.push(row);
      changed=true;
    }
  }
  return changed?previous.slice(0,start).concat(section,previous.slice(index)):previous;
}

// Message IDs span all rooms. Record the intervals actually checked by the API
// so a long absence never silently joins disjoint pages of the conversation.
export function mergeThreadRanges(ranges,page,before){
  let from=page.more?page.messages[0]?.seq:0;
  let to=before?before-1:page.messages.at(-1)?.seq;
  if(from===undefined||to===undefined)return ranges;
  let start=0;
  while(start<ranges.length&&ranges[start].to<from-1)start++;
  let end=start;
  while(end<ranges.length&&ranges[end].from<=to+1){
    from=Math.min(from,ranges[end].from);
    to=Math.max(to,ranges[end].to);
    end++;
  }
  if(end===start+1&&from===ranges[start].from&&to===ranges[start].to)return ranges;
  return [...ranges.slice(0,start),{from,to},...ranges.slice(end)];
}

export function pollWhileVisible(every,wake,hide,doc=document){
  let timer;
  function visibility(){
    clearInterval(timer);
    if(doc.hidden){hide?.();return;}
    wake();timer=setInterval(wake,every);
  }
  doc.addEventListener('visibilitychange',visibility);visibility();
  return ()=>{clearInterval(timer);doc.removeEventListener('visibilitychange',visibility);};
}

// A Wi-Fi/cellular handoff may never go offline. Ignore changes to bandwidth
// or RTT alone: each request can adjust those estimates and trigger a loop.
export function watchNetworkChange(connection,reconnect){
  const kind=()=>connection.type||connection.effectiveType;
  let previous=kind();
  function change(){
    const next=kind();
    if(next===previous)return;
    previous=next;
    if(next&&next!=='none')reconnect();
  }
  connection.addEventListener?.('change',change);
  return ()=>connection.removeEventListener?.('change',change);
}
