import {announcementRoom,isNewsDesk} from '../broadcast.js';

// The leadership news desk mirrors a subset of the shared announcements.
// Include only non-overlapping markers when both are visible. Archive, muted
// conversations and personal markers still belong to the selected region.
export function chatUnread(data){
  if(!data)return 0;
  const {topics=[],rooms=[],chat_archive}=data;
  const hasAnnouncements=topics.some(topic=>topic.id===announcementRoom);
  return [...topics,...rooms,...(chat_archive?[chat_archive]:[])].reduce((total,room)=>{
    const count=hasAnnouncements&&isNewsDesk(room)?room.unread_outside_announcements:room.unread;
    return total+Number(count||0);
  },0);
}
