import {commonChatId} from '../topics.js';
import {check} from './common.js';
import {canDo} from '../roles.js';
import {announcementRoom,isNewsDesk} from '../broadcast.js';
import {blockedBulletinWrite} from './security-alerts.js';

// Only the leadership publishing room writes broadcasts. Both views reference the same
// message and file so a retry, a file upload or a notification cannot create a second copy.
export function roomMessageView(topic){
  return isNewsDesk(topic)?{id:announcementRoom,filter:' AND m.lead_broadcast=1'}:{id:topic.id,filter:''};
}
// A legacy message without a city belongs in the shared archive. Announcements
// are the one city-tab room whose new and historical messages remain shared.
export const cityMessage=(topicRegion='?')=>
  `(${topicRegion}<>'both' OR m.region=? OR (m.region='both' AND m.topic_id='${announcementRoom}'))`;
export function checkNewsWriter(topic,user){
  check(topic.id!==commonChatId,'Архив доступен только для чтения.',403);
  if(topic.id===announcementRoom)throw blockedBulletinWrite('Объявления доступны только для чтения. Публикуйте в теме руководства «Новости и обновления».');
  if((isNewsDesk(topic)||topic.official)&&!canDo(user,'news.publish'))
    throw blockedBulletinWrite('Публикацию объявлений разрешает владелец.');
}
