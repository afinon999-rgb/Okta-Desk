import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {expireJournalData,maintainJournalData} from '../src/server/journal-retention.js';
import {sweepVoiceObjects} from '../src/server/voice-cleanup.js';
import {storageUsage} from '../src/server/storage-usage.js';

test('calendar retention for writeoffs, withdrawn invoices and chat retries S3 and preserves live references',async t=>{
  const db=database();t.after(()=>db.close());
  const end=Date.parse('2028-02-29T00:01:07.122+03:00');
  const journalStart=Date.parse('2027-11-30T00:01:07.122+03:00'),chatStart=Date.parse('2027-06-30T00:01:07.122+03:00');
  const files=new Set(),env={DB:db,BUCKET:{async delete(keys){for(const key of keys)files.delete(key);}}};
  await db.prepare("INSERT INTO members(id,name,role,joined_at) VALUES('qa','QA','manager',1)").run();
  await db.prepare("INSERT INTO topics(id,title,description,area,created_at) VALUES('room','QA','','all',1)").run();
  async function entry(id,kind,status){
    const f=crypto.randomUUID(),key='files/'+f+'/'+crypto.randomUUID();
    await db.prepare('INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature) VALUES(?,?,\'\',\'kirova\',\'2000-01-01\',\'QA\',\'\',\'qa\',?,?,\'\')')
      .bind(id,kind,journalStart,status).run();
    await db.prepare("INSERT INTO board_uploads(id,entry_id,position,name,mime,size,object_key) VALUES(?,?,0,'qa.png','image/png',50,?)").bind(f,id,key).run();
    files.add(key);return key;
  }
  async function message(token,stamp,news=0){
    await db.prepare("INSERT INTO messages(token,topic_id,author,body,created_at,lead_broadcast) VALUES(?,'room','qa','QA',?,?)").bind(token,stamp,news).run();
    return db.prepare('SELECT seq FROM messages WHERE token=?').bind(token).first('seq');
  }
  const ordinary=await message('old',chatStart),voice=await message('voice',chatStart);
  await message('recent',chatStart+1);await message('publication',chatStart,1);
  const photo='chat/'+crypto.randomUUID(),audio='chat/'+crypto.randomUUID();files.add(photo);files.add(audio);
  await db.prepare("INSERT INTO chat_files(message_seq,object_key,name,size,digest) VALUES(?,?,'qa.png',50,'qa')").bind(ordinary,photo).run();
  await db.prepare("INSERT INTO direct_voice_notes VALUES(?,?,'v','etag','audio/mp4',50,150,'qa')").bind(voice,audio).run();
  const write=await entry('write','writeoff','ready'),withdrawn=await entry('hidden','invoices','withdrawn'),lesson=await entry('lesson','training','ready');
  const removedWriteoff=await entry('removed-writeoff','writeoff','withdrawn');
  await expireJournalData(env,end-1);assert.equal(files.size,6);
  await assert.rejects(expireJournalData({DB:db,BUCKET:{delete(){throw Error('offline');}}},end),/offline/);
  assert.deepEqual((await db.prepare('SELECT token FROM messages ORDER BY seq').all()).results.map(r=>r.token),['recent','publication']);
  assert.deepEqual((await db.prepare('SELECT id FROM board_entries').all()).results.map(r=>r.id),['lesson']);
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM voice_object_cleanup').first('n'),5);
  await sweepVoiceObjects(env);assert.equal(files.size,1);assert(files.has(lesson));
  for(const key of [write,removedWriteoff,withdrawn,photo,audio])assert(!files.has(key));
  await maintainJournalData(env,end+1);
  assert.deepEqual((await db.prepare('SELECT token FROM messages').all()).results.map(r=>r.token),['publication']);
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM topics WHERE id='room'").first('n'),1);
});

test('owner attachment warning uses decimal GB, counts all workspaces and caches idle polls',async t=>{
  const db=database();t.after(()=>db.close());
  await db.prepare("INSERT INTO members(id,name,role,joined_at) VALUES('qa','QA','manager',1)").run();
  await db.prepare("INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature) VALUES('a','invoices','','x','','QA','','qa',1,'ready','')").run();
  const change=size=>db.prepare("INSERT OR REPLACE INTO board_uploads(id,entry_id,position,name,mime,size,object_key) VALUES('f','a',0,'qa.png','image/png',?,'qa/object')").bind(size).run();
  const owner={is_owner:true,staff_access:true},now=10000000;
  await change(672_000_000_000-1);
  assert.equal((await storageUsage(db,owner,{now})).warning,false);
  await change(672_000_000_000);
  assert.equal((await storageUsage(db,owner,{now:now+1000})).warning,false);
  const current=await storageUsage(db,owner,{now:now+1000,manual:true});
  assert.equal(current.warning,true);assert.equal(current.groups.invoices,current.used);
  await assert.rejects(storageUsage(db,{is_owner:false,staff_access:true}),/владельцу/);
});


test('anonymous owner threads expire three weeks after their latest message, not their creation',async t=>{
  const db=database();t.after(()=>db.close());
  const now=Date.parse('2026-12-28T12:00:00Z'),day=86400000;
  for(const id of ['inactive','active','empty']){
    await db.prepare('INSERT INTO owner_letters(id,digest,subject,created_at) VALUES(?,?,?,?)').bind(id,id+'-digest',id,now-60*day).run();
  }
  await db.prepare("INSERT INTO owner_letter_messages(token,letter_id,side,body,created_at) VALUES('old','inactive','employee','old',?)").bind(now-22*day).run();
  await db.prepare("INSERT INTO owner_letter_messages(token,letter_id,side,body,created_at) VALUES('new','active','owner','new',?)").bind(now-20*day).run();
  assert.equal(await expireJournalData({DB:db},now),false);
  assert.deepEqual((await db.prepare('SELECT id FROM owner_letters ORDER BY id').all()).results.map(row=>row.id),['active']);
  assert.deepEqual((await db.prepare('SELECT token FROM owner_letter_messages').all()).results.map(row=>row.token),['new']);
  await expireJournalData({DB:db},now+day-1);
  assert.equal(await db.prepare("SELECT COUNT(*) n FROM owner_letters WHERE id='active'").first('n'),1);
  await expireJournalData({DB:db},now+day+1);
  assert.equal(await db.prepare("SELECT COUNT(*) n FROM owner_letters WHERE id='active'").first('n'),0);
});

test('orphaned unread markers cannot block the next batch or delete live markers and reactions',async t=>{
  const db=database();t.after(()=>db.close());
  await db.prepare("INSERT INTO members(id,name,role,joined_at) VALUES('qa','QA','manager',1)").run();
  await db.prepare("INSERT INTO topics(id,title,description,area,created_at) VALUES('room','QA','','all',1)").run();
  await db.prepare("INSERT INTO messages(token,topic_id,author,body,created_at) VALUES('live','room','qa','QA',?)").bind(Date.now()).run();
  const live=await db.prepare("SELECT seq FROM messages WHERE token='live'").first('seq');
  const mark=(id,kind,seq)=>db.prepare("INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature) VALUES(?,?,'room',?,'','','','qa',1,'ready','')").bind(id,kind,String(seq)).run();
  for(let i=1;i<=100;i++)await mark('gone'+i,'chat-unread',live+i);
  await mark('gone-reaction','chat-reaction',live+101);
  await mark('keep-mark','chat-unread',live);
  await mark('keep-reaction','chat-reaction',live);
  await mark('keep-other','staff-history',live+1);
  assert.equal(await expireJournalData({DB:db}),true);
  assert.equal(await db.prepare("SELECT count(*) n FROM board_entries WHERE id LIKE 'gone%'").first('n'),1);
  assert.equal(await expireJournalData({DB:db}),false);
  assert.deepEqual((await db.prepare('SELECT id FROM board_entries ORDER BY id').all()).results.map(r=>r.id),['keep-mark','keep-other','keep-reaction']);
});
