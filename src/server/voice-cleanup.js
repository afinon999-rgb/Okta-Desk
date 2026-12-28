import {list} from './common.js';

// Negative due time scopes this one retired room. Ordinary maintenance can drain it
// after storage downtime, without keeping any new history or permanent file index.
export const archiveDue=-177;
export const manifestReference=key=>`EXISTS(SELECT 1 FROM board_entries e WHERE e.kind='segmented-file' AND
      (e.branch=${key} OR e.id='segmented:'||${key} OR NOT json_valid(e.body)
       OR EXISTS(SELECT 1 FROM json_each(e.body,'$.parts') WHERE json_extract(value,'$.key')=${key})))`;

const due=` FROM voice_object_cleanup q WHERE q.collect_after<=?
  AND NOT EXISTS(SELECT 1 FROM board_uploads b WHERE b.id=substr(q.object_key,7,36) AND b.object_key=q.object_key)
  AND NOT EXISTS(SELECT 1 FROM board_uploads b JOIN board_entries e ON e.id=b.entry_id AND e.kind='chat-album' WHERE b.object_key=q.object_key)
  AND NOT EXISTS(SELECT 1 FROM chat_files f WHERE f.object_key=q.object_key)
  AND NOT EXISTS(SELECT 1 FROM direct_voice_notes n WHERE n.object_key=q.object_key)
  AND NOT EXISTS(SELECT 1 FROM support_reports r WHERE r.object_key=q.object_key)
  AND (q.collect_after<>${archiveDue} OR (NOT EXISTS(SELECT 1 FROM board_uploads b WHERE b.object_key=q.object_key)
    AND NOT ${manifestReference('q.object_key')}))`;

// Failed deletions stay in D1. An upload lease is accepted only until collect_after,
// so a key eligible for collection cannot acquire a new message reference.
export async function sweepVoiceObjects(env,{drain=false,onlyDueAt}={}){
  if(!env.BUCKET)return;
  do{
    const scoped=onlyDueAt!==undefined;
    const rows=await list(env.DB.prepare('SELECT q.object_key,q.collect_after'+due+(scoped?' AND q.collect_after=?':'')+
      ' ORDER BY q.collect_after LIMIT 64').bind(Date.now(),...(scoped?[onlyDueAt]:[])));
    if(!rows.length)return;
    const keys=rows.map(row=>row.object_key);
    await env.BUCKET.delete(keys);
    // A late upload can replace an expired lease with a fresh deletion request.
    await env.DB.prepare(`DELETE FROM voice_object_cleanup WHERE (object_key,collect_after) IN
      (SELECT json_extract(value,'$.object_key'),json_extract(value,'$.collect_after') FROM json_each(?))`).bind(JSON.stringify(rows)).run();
    if(rows.length<64)return;
  }while(drain);
}
