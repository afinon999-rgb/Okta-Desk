import {announcementRoom,isNewsDesk} from '../broadcast.js';

// The leadership news desk mirrors a subset of the shared announcements.
// Include only non-overlapping markers when both are visible. Archive, muted
// conversations and personal markers still belong to the selected region.
export function chatUnread(data){
  return chatUnreadDetails(data).total;
}

export function chatUnreadDetails(data){
  const counts={total:0,topics:0,lead:0,direct:0,muted:0};
  if(!data)return counts;
  const {topics=[],rooms=[],chat_archive}=data;
  const hasAnnouncements=topics.some(topic=>topic.id===announcementRoom);
  for(const room of [...topics,...rooms,...(chat_archive?[chat_archive]:[])]){
    const count=hasAnnouncements&&isNewsDesk(room)?room.unread_outside_announcements:room.unread;
    const bucket=room.kind==='lead'?'lead':['direct','private_group','group_topic'].includes(room.kind)?'direct':'topics';
    counts[bucket]+=Number(count||0);
    if(room.muted)counts.muted+=Number(count||0);
  }
  counts.total=counts.topics+counts.lead+counts.direct;
  return counts;
}
