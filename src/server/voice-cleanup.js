import {list} from './common.js';

const due=` FROM voice_object_cleanup q WHERE q.collect_after<=?
  AND NOT EXISTS(SELECT 1 FROM board_uploads b WHERE b.id=substr(q.object_key,7,36) AND b.object_key=q.object_key)
  AND NOT EXISTS(SELECT 1 FROM board_uploads b JOIN board_entries e ON e.id=b.entry_id AND e.kind='chat-album' WHERE b.object_key=q.object_key)
  AND NOT EXISTS(SELECT 1 FROM chat_files f WHERE f.object_key=q.object_key)
  AND NOT EXISTS(SELECT 1 FROM direct_voice_notes n WHERE n.object_key=q.object_key)
  AND NOT EXISTS(SELECT 1 FROM support_reports r WHERE r.object_key=q.object_key)`;

// Failed deletions stay in D1. An upload lease is accepted only until collect_after,
// so a key eligible for collection cannot acquire a new message reference.
export async function sweepVoiceObjects(env,{drain=false}={}){
  if(!env.BUCKET)return;
  do{
    const rows=await list(env.DB.prepare('SELECT q.object_key,q.collect_after'+due+' ORDER BY q.collect_after LIMIT 64').bind(Date.now()));
    if(!rows.length)return;
    const keys=rows.map(row=>row.object_key);
    await env.BUCKET.delete(keys);
    // A late upload can replace an expired lease with a fresh deletion request.
    await env.DB.prepare(`DELETE FROM voice_object_cleanup WHERE (object_key,collect_after) IN
      (SELECT json_extract(value,'$.object_key'),json_extract(value,'$.collect_after') FROM json_each(?))`).bind(JSON.stringify(rows)).run();
    if(rows.length<64)return;
  }while(drain);
}
