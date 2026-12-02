// Passive polls may share a pending read. A committed write, a new query or a privacy lock supersedes it.
export function refreshRequests(){
  let current=null;
  return {
    invalidate(){current=null;},
    run(load,join=false){
      if(join&&current)return current.promise;
      const ticket={};current=ticket;
      ticket.promise=Promise.resolve().then(()=>load(()=>current===ticket)).finally(()=>{if(current===ticket)current=null;});
      return ticket.promise;
    }
  };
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

// The server returns unique message IDs in ascending order. Only the section
// touched by a page needs comparing, even when many older pages are open.
export function mergeMessages(previous,page){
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
