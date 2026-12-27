import {chatAlbumCount,chatFileLimit,chatMediaType} from '../chat-files.js';
import {check,list,sha256} from './common.js';
export const albumSignature=files=>sha256(JSON.stringify(files.map(({name,size,digest,mime})=>({name,size,digest,mime}))));
export function albumStatements(db,token,first,files,signature){
  const extras=files.slice(1).map((file,index)=>({...file,id:crypto.randomUUID(),position:index+1}));
  return [
    db.prepare(`INSERT OR IGNORE INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace)
      SELECT 'chat-album:'||m.token,'chat-album','',m.topic_id,'','',?,m.author,m.created_at,'private',?,t.workspace
      FROM messages m JOIN topics t ON t.id=m.topic_id JOIN chat_files f ON f.message_seq=m.seq
      WHERE m.token=? AND f.object_key=?`).bind(JSON.stringify(files.map(({digest})=>({digest}))),signature,token,first),
    db.prepare(`INSERT OR IGNORE INTO board_uploads(id,entry_id,position,name,mime,size,object_key)
      SELECT json_extract(a.value,'$.id'),e.id,json_extract(a.value,'$.position'),json_extract(a.value,'$.name'),json_extract(a.value,'$.mime'),json_extract(a.value,'$.size'),json_extract(a.value,'$.key')
      FROM board_entries e CROSS JOIN json_each(?) a WHERE e.id='chat-album:'||? AND e.kind='chat-album' AND e.signature=?
      AND EXISTS(SELECT 1 FROM messages m JOIN chat_files f ON f.message_seq=m.seq WHERE m.token=? AND f.object_key=?)`)
      .bind(JSON.stringify(extras),token,signature,token,first),
    db.prepare(`DELETE FROM voice_object_cleanup WHERE object_key IN (SELECT object_key FROM board_uploads WHERE entry_id='chat-album:'||?)`).bind(token)
  ];
}
export async function albumFiles(db,seq){
  return list(db.prepare(`SELECT f.name,f.size,f.mime,f.object_key,f.position,
    json_extract(e.body,'$['||f.position||'].digest') AS digest FROM messages m
    JOIN board_entries e ON e.id='chat-album:'||m.token AND e.kind='chat-album' JOIN board_uploads f ON f.entry_id=e.id
    WHERE m.seq=? ORDER BY f.position`).bind(seq));
}
export async function withChatAlbums(db,messages){
  if(!messages.length)return messages;
  const rows=await list(db.prepare(`SELECT m.seq,f.position,f.name,f.size FROM messages m JOIN board_entries e ON e.id='chat-album:'||m.token AND e.kind='chat-album'
    JOIN board_uploads f ON f.entry_id=e.id WHERE m.seq IN (SELECT value FROM json_each(?)) ORDER BY m.seq,f.position`).bind(JSON.stringify(messages.map(m=>m.seq))));
  const groups=new Map();for(const row of rows){if(!groups.has(row.seq))groups.set(row.seq,[]);groups.get(row.seq).push({name:row.name,size:row.size,part:row.position});}
  return messages.map(message=>groups.has(message.seq)?{...message,album:[{name:message.file_name,size:message.file_size,part:0},...groups.get(message.seq)]}:message);
}

// Position zero is the original chat_files record; only additional pictures
// live in board_uploads. A missing middle item must never renumber the rest.
export async function chatParts(db,seq){
  const first=await db.prepare(`SELECT f.name,f.size,f.digest,f.object_key,json_array_length(e.body) AS n
    FROM messages m JOIN chat_files f ON f.message_seq=m.seq
    LEFT JOIN board_entries e ON e.id='chat-album:'||m.token AND e.kind='chat-album' WHERE m.seq=?`).bind(seq).first();
  check(first,'Фото недоступно.',404);
  const extra=await albumFiles(db,seq);
  check((first.n===null&&!extra.length||first.n>=2&&first.n<=chatAlbumCount&&extra.length===first.n-1)
    &&extra.every((file,i)=>file.position===i+1),'Коллекция фотографий неполна. Обновите чат.',409);
  const files=[{...first,position:0,mime:chatMediaType(first.name)},...extra];
  check(files.every(f=>Number.isSafeInteger(f.size)&&f.size>0)&&files.reduce((sum,f)=>sum+f.size,0)<=chatFileLimit,'Коллекция превышает допустимый размер.',413);
  return files;
}
export function photoLabel(files,part){
  check(Number.isSafeInteger(part)&&part>=0&&part<files.length&&chatMediaType(files[part].name).startsWith('image/'),'Выберите фото в сообщении.');
  return files.length>1?'Фото '+(part+1)+' из '+files.length:'Фото';
}
