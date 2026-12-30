// Historical latest can already be read. Only an unread row can produce an alert.
export function activityNotice(feed,highest,initial,started,events={}){
  const newest=feed.latest||feed.items[0];
  const through=Math.max(highest,Number(newest?.seq)||0);
  const now=events.now??Date.now(),seen=events.seen,suppressed=events.suppressed;
  const fresh=item=>Number.isSafeInteger(item.notice_at)&&item.notice_at>=started&&item.notice_at<=now&&item.notice_at>=now-120000;
  const item=feed.items.find(item=>!suppressed?.has(item.seq)&&(
    item.seq>highest&&(!initial||item.created_at>=started||
      events.startup?.has(item.seq)&&item.created_at>=now-120000&&item.created_at<=now)||
    item.kind==='mention'&&fresh(item)&&seen&&!seen.has(item.seq+'/'+item.notice_at)));
  for(const entry of feed.items)if(entry.notice_at>0)seen?.set(entry.seq+'/'+entry.notice_at,now);
  if(seen)for(const [key,at] of seen)if(now-at>120000||seen.size>200)seen.delete(key);
  return {through,item:item||null};
}
