// Historical latest can already be read. Only an unread row can produce an alert.
export function activityNotice(feed,highest,initial,started){
  const newest=feed.latest||feed.items[0];
  const through=Math.max(highest,Number(newest?.seq)||0);
  const item=feed.items.find(item=>item.seq>highest&&(!initial||item.created_at>=started));
  return {through,item:item||null};
}
