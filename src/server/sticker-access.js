import {customStickerId} from '../stickers.js';
import {check} from './common.js';

export async function requireCustomSticker(db,v,body,forward=false,token=null,topicId=null){
  const stickerId=customStickerId(body);if(!stickerId)return;
  const row=await db.prepare(`SELECT e.author,e.status,u.object_key FROM board_entries e
    JOIN board_uploads u ON u.entry_id=e.id AND u.position=0
    WHERE e.id=? AND e.kind='custom-sticker'`).bind('sticker:'+stickerId).first();
  const usable=row&&['ready','archived'].includes(row.status)&&row.object_key&&(forward||row.author===v.id&&row.status==='ready');
  if(!usable&&!forward&&token&&topicId){
    const previous=await db.prepare('SELECT 1 FROM messages WHERE token=? AND topic_id=? AND author=? AND body=?').bind(token,topicId,v.id,body).first();
    if(previous)return;
  }
  check(usable,forward?'Исходный стикер больше недоступен.':'Этот стикер удалён из палитры. Обновите список.',409);
}
