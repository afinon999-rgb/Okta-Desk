import {list} from './common.js';
import {sweepVoiceObjects} from './voice-cleanup.js';

const day=86400000,batchSize=100;
// Clamp each record's own anniversary at the end of a short month, in Moscow.
// The first comparison is a cheap lower bound before applying calendar arithmetic.
function due(column,months){
  return `${column}<=? AND unixepoch(${column}/1000.0,'unixepoch','+3 hours','+${months} months','floor','-3 hours','subsec')<=?`;
}
const journalDue=due('created_at',3),chatDue=due('created_at',8);
const trackedJournal="((kind='writeoff' AND status IN ('ready','withdrawn')) OR (kind='invoices' AND status='withdrawn'))";
const chatMarkers="kind IN ('chat-unread','chat-reaction')";
const ids='SELECT value FROM json_each(?)';

export async function expireJournalData(env,now=Date.now()){
  const db=env.DB;
  const [journal,messages,letters,orphanMarkers]=await Promise.all([
    list(db.prepare(`SELECT id FROM board_entries WHERE ${trackedJournal} AND ${journalDue} ORDER BY created_at,id LIMIT ?`)
      .bind(now-88*day,now/1000,batchSize)),
    // The news feed also points at messages. A published bulletin owns its file.
    list(db.prepare(`SELECT seq FROM messages WHERE lead_broadcast=0 AND ${chatDue} ORDER BY seq LIMIT ?`)
      .bind(now-239*day,now/1000,batchSize)),
    list(db.prepare(`SELECT l.id FROM owner_letters l
      WHERE COALESCE((SELECT MAX(m.created_at) FROM owner_letter_messages m WHERE m.letter_id=l.id),l.created_at)<=?
      ORDER BY l.created_at,l.id LIMIT ?`).bind(now-21*day,batchSize)),
    // A previous web version can remove a message while the server is rolled back.
    list(db.prepare(`SELECT id FROM board_entries r WHERE r.${chatMarkers}
      AND NOT EXISTS(SELECT 1 FROM messages m WHERE m.seq=CAST(r.branch AS INTEGER)) LIMIT ?`).bind(batchSize))
  ]);
  if(!journal.length&&!messages.length&&!letters.length&&!orphanMarkers.length)return false;
  const statements=[];
  function queueFiles(subquery,args){
    statements.push(db.prepare('INSERT OR IGNORE INTO voice_object_cleanup(object_key,collect_after) SELECT object_key,0 FROM ('+subquery+')').bind(...args),
      db.prepare('DELETE FROM file_inspections WHERE object_key IN ('+subquery+')').bind(...args));
  }
  if(orphanMarkers.length){
    statements.push(db.prepare(`DELETE FROM board_entries WHERE ${chatMarkers} AND id IN (${ids})
      AND NOT EXISTS(SELECT 1 FROM messages m WHERE m.seq=CAST(board_entries.branch AS INTEGER))`)
      .bind(JSON.stringify(orphanMarkers.map(r=>r.id))));
  }
  if(journal.length){
    const args=[JSON.stringify(journal.map(r=>r.id)),now-88*day,now/1000];
    const records=`SELECT id FROM board_entries WHERE id IN (${ids}) AND ${trackedJournal} AND ${journalDue}`;
    // Age an edited writeoff out of the active journal without erasing its original photo.
    statements.push(db.prepare(`UPDATE board_entries SET status='writeoff-archive'
      WHERE kind='writeoff' AND status='ready' AND id IN (${records})
      AND EXISTS(SELECT 1 FROM board_entries h WHERE h.id='writeoff-history:'||board_entries.id||':'||board_entries.signature)`).bind(...args));
    queueFiles(`SELECT object_key FROM board_uploads WHERE entry_id IN (${records}) AND object_key IS NOT NULL`,args);
    statements.push(db.prepare('DELETE FROM board_entries WHERE id IN ('+records+')').bind(...args));
  }
  if(messages.length){
    const args=[JSON.stringify(messages.map(r=>r.seq)),now-239*day,now/1000];
    const records=`SELECT seq FROM messages WHERE seq IN (${ids}) AND lead_broadcast=0 AND ${chatDue}`;
    queueFiles('SELECT object_key FROM chat_files WHERE message_seq IN ('+records+')',args);
    queueFiles("SELECT f.object_key FROM board_uploads f JOIN board_entries e ON e.id=f.entry_id AND e.kind='chat-album' JOIN messages m ON e.id='chat-album:'||m.token WHERE m.seq IN ("+records+')',args);
    // Deleting direct_voice_notes already queues their objects via the database trigger.
    for(const prefix of ['direct-video:','device-file:','chat-reply:','chat-forward:','chat-album:'])statements.push(db.prepare('DELETE FROM board_entries WHERE id IN (SELECT ?||token FROM messages WHERE seq IN ('+records+'))').bind(prefix,...args));
    statements.push(db.prepare(`DELETE FROM board_entries WHERE ${chatMarkers} AND branch IN (SELECT CAST(seq AS TEXT) FROM messages WHERE seq IN (${records}))`).bind(...args),
      db.prepare('DELETE FROM messages WHERE seq IN ('+records+')').bind(...args));
  }
  if(letters.length){
    const args=[JSON.stringify(letters.map(r=>r.id)),now-21*day];
    statements.push(db.prepare(`DELETE FROM owner_letters WHERE id IN (${ids})
      AND COALESCE((SELECT MAX(m.created_at) FROM owner_letter_messages m WHERE m.letter_id=owner_letters.id),created_at)<=?`).bind(...args));
  }
  // The intent and relational records commit together. Failed S3 deletes stay queued.
  await db.batch(statements);
  if(journal.length||messages.length)await sweepVoiceObjects(env);
  return journal.length===batchSize||messages.length===batchSize||letters.length===batchSize||orphanMarkers.length===batchSize;
}

const nextCheck=new WeakMap();
export async function maintainJournalData(env,now=Date.now()){
  if(now<(nextCheck.get(env.DB)||0))return;
  nextCheck.set(env.DB,Infinity);
  try{
    const more=await expireJournalData(env,now);
    nextCheck.set(env.DB,now+(more?60000:6*60*60000));
  }catch(error){nextCheck.delete(env.DB);throw error;}
}
