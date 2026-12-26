import {changes,list,sha256} from './common.js';
import {sweepVoiceObjects} from './voice-cleanup.js';

const filePrefix='support-purge-file/';
const ackPrefix='support-purge-ack/';
const retryWindow=60*60*1000;
const batchSize=50;
const selected="r.workspace='brew' AND r.status='resolved' AND EXISTS(SELECT 1 FROM json_each(?) j WHERE r.id=json_extract(j.value,'$.id') AND r.version=json_extract(j.value,'$.version'))";
const reports='SELECT r.id FROM support_reports r WHERE '+selected;
const extraEntries="SELECT e.id FROM support_reports r JOIN board_entries e ON (e.id='support-attachments:'||r.id OR e.branch=r.id AND e.id='support-feedback:'||r.id||':'||e.day) AND e.kind='support-attachments' AND e.workspace=r.workspace WHERE "+selected;
const keys='SELECT r.object_key FROM support_reports r WHERE r.object_key IS NOT NULL AND '+selected+
  ' UNION SELECT f.object_key FROM board_uploads f WHERE f.object_key IS NOT NULL AND f.entry_id IN ('+extraEntries+')';

// Keep only a short-lived, opaque receipt for a lost confirmation response.
const ackId=(id,author,version)=>sha256(JSON.stringify([id,author,version]));
export async function confirmedAfterPurge(db,id,author,version){
  const prefix=ackPrefix+await ackId(id,author,version)+'/';
  return db.prepare('SELECT 1 FROM settings WHERE id>=? AND id<? AND CAST(substr(id,?) AS INTEGER)>? LIMIT 1')
    .bind(prefix,prefix+'~',prefix.length+1,Date.now()).first();
}
export const pendingReportFiles=db=>db.prepare('SELECT COUNT(*) FROM settings WHERE id>=? AND id<?').bind(filePrefix,filePrefix+'~').first('COUNT(*)');

export async function purgeResolvedReports(env,onlyId=null){
  const db=env.DB,now=Date.now();
  const candidates=await list(db.prepare("SELECT id,version,author,verification,updated_at FROM support_reports WHERE workspace='brew' AND status='resolved'"+
    (onlyId?' AND id=?':'')+' ORDER BY seq LIMIT ?').bind(...(onlyId?[onlyId]:[]),batchSize));
  let removed=0;
  if(candidates.length){
    const snapshot=JSON.stringify(candidates.map(({id,version})=>({id,version})));
    const ops=[
      db.prepare('INSERT OR REPLACE INTO voice_object_cleanup(object_key,collect_after) SELECT object_key,0 FROM ('+keys+')').bind(snapshot,snapshot),
      db.prepare('INSERT OR IGNORE INTO settings(id) SELECT ?||object_key FROM ('+keys+')').bind(filePrefix,snapshot,snapshot),
      db.prepare('DELETE FROM file_inspections WHERE object_key IN ('+keys+')').bind(snapshot,snapshot)
    ];
    for(const row of candidates){
      if(row.verification!=='confirmed'||!row.author||row.updated_at+retryWindow<=now)continue;
      const key=ackPrefix+await ackId(row.id,row.author,row.version)+'/'+(row.updated_at+retryWindow);
      ops.push(db.prepare("INSERT OR IGNORE INTO settings(id) SELECT ? FROM support_reports WHERE id=? AND version=? AND workspace='brew' AND status='resolved' AND verification='confirmed'")
        .bind(key,row.id,row.version));
    }
    // Both cascades and every object deletion intent commit together. A reopened record fails the same guard throughout.
    ops.push(db.prepare('DELETE FROM board_entries WHERE id IN ('+extraEntries+')').bind(snapshot),
      db.prepare('DELETE FROM support_reports WHERE id IN ('+reports+')').bind(snapshot));
    removed=changes((await db.batch(ops)).at(-1));
  }
  if(await pendingReportFiles(db)){
    await sweepVoiceObjects(env,{drain:true});
    await db.prepare('DELETE FROM settings WHERE id>=? AND id<? AND NOT EXISTS(SELECT 1 FROM voice_object_cleanup q WHERE q.object_key=substr(settings.id,?))')
      .bind(filePrefix,filePrefix+'~',filePrefix.length+1).run();
  }
  if(!onlyId)await db.prepare('DELETE FROM settings WHERE id>=? AND id<? AND CAST(substr(id,?) AS INTEGER)<=?')
    .bind(ackPrefix,ackPrefix+'~',ackPrefix.length+64+2,now).run();
  return removed;
}
