import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {handleApi} from '../src/server/api.js';
import {createSession} from '../src/server/local-auth.js';
import {approveFixture} from './registration-fixture.mjs';
import {commonChatId} from '../src/topics.js';
import {seed} from '../src/server/seed.js';
import {sweepVoiceObjects} from '../src/server/voice-cleanup.js';

const origin='https://desk.oktabrew.ru',path='topic/common-archive';
async function fixture(t,format='brew'){
  const DB=database(),deleted=[],env={DB,OKTA_PUBLIC_ORIGIN:origin,TEAM_OWNER_EMAIL:'test@test.invalid',BUCKET:{delete:async keys=>deleted.push(...keys)}};
  t.after(()=>DB.close());
  const run=(sql,...args)=>DB.prepare(sql).bind(...args).run();
  const scalar=(sql)=>DB.prepare(sql).first('n');
  await seed(DB);
  assert.equal(await scalar("SELECT kind n FROM topics WHERE id='formats-common'"),'removed');
  await run("INSERT INTO members(id,name,role,joined_at,home_format,active_format) VALUES('test','Тест','manager',1,?,?)",format,format);
  await approveFixture(DB,'test');
  await run("INSERT INTO settings VALUES('owner/test')");
  await run("INSERT INTO local_accounts(member_id,email,password_hash) VALUES('test',?,'-')",env.TEAM_OWNER_EMAIL);
  const cookie=(await createSession(DB,'test',1)).split(';')[0];
  const request=(data,route=path,headers={},host=origin)=>handleApi(new Request(host+'/api/'+route,{
    method:data?'POST':'GET',headers:{cookie,origin:host,'X-Okta-Format':format,'X-Okta-Account':'test','Content-Type':'application/json',...headers},
    body:data?JSON.stringify(data):undefined}),env);
  async function ok(...args){
    const res=await request(...args);
    assert.equal(res.status,200,await res.clone().text());
    return res.json();
  }
  assert.deepEqual(await ok(),{removed:true,pending:0});
  await run("UPDATE topics SET kind='topic',title='Общий чат двух форматов',emoji='💬' WHERE id='formats-common'");
  await run("INSERT INTO topics(id,title,description,area,workspace,region,created_at) VALUES('other','Общий чат двух форматов','','all','fest','both',0)");
  await run(`INSERT INTO messages(seq,token,topic_id,author,body,region,created_at) VALUES
    (1,'one','formats-common','test','a','kmv',1),(2,'two','formats-common','test','b','domodedovo',2),
    (3,'three','formats-common','test','c','both',3),(11,'other','other','test','d','both',4)`);
  await run("INSERT INTO chat_files VALUES(1,'chat/first','1',1,'-'),(11,'chat/other','1',1,'-')");
  await run("INSERT INTO direct_voice_notes VALUES(2,'chat/voice','-','-','audio/mp4',123,456,'-')");
  await run("INSERT INTO file_inspections VALUES('chat/first','-','-','-','fest','chat','-','-',1,'-','-'),('chat/other','-','-','-','fest','chat','-','-',1,'-','-')");
  const entry=(id,kind,branch,body='',area='')=>run(`INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace)
    VALUES(?,?,?,?,'','',?,'test',1,'ready','','fest')`,id,kind,area,branch,body);
  await entry('chat-album:one','chat-album',commonChatId,'[]');
  await entry('chat-reply:two','chat-reply',commonChatId,'1');
  await entry('chat-forward:three','chat-forward',commonChatId,'11');
  await entry('chat-forward:other','chat-forward','other','1');
  await entry('react','chat-reaction','1','-');
  await entry('others','chat-reaction','11','-');
  await entry('mark','chat-unread','1','',commonChatId);
  await entry('mark-other','chat-unread','11','','other');
  await entry('sticker','sticker','1');
  await run("INSERT INTO board_uploads VALUES('photo','chat-album:one',1,'-','image/jpeg',1,'chat/album')");
  await run("INSERT INTO voice_object_cleanup VALUES('chat/separate',0)");
  await run("INSERT INTO chat_pins VALUES('other','kmv',11),('formats-common','kmv',1)");
  await run("INSERT INTO message_mentions(message_seq,member_id) VALUES(1,'test'),(11,'test')");
  await run("INSERT INTO chat_topic_orders VALUES('fest','topic','kmv',?,4)",JSON.stringify(['a',commonChatId,'other']));
  await run("INSERT INTO android_push_devices(id,session_digest,pairing_expires_at) SELECT 'android',digest,0 FROM local_sessions");
  for(const kind of ['message','mention','task-comment'])await run("INSERT INTO android_push_receipts VALUES(?,'android',?,10,0)",kind,JSON.stringify({kind,seq:1}));
  const retry='web-push-retry/'+'f'.repeat(64)+'/';
  for(const key of ['chat-muted/AA/formats-common','chat-hidden/AA/formats-common','chat-pinned/AA/formats-common','chat-muted/AA/more/formats-common',
    'message-delete/1/test','message-edit/1/1','chat-notice/1/AB/123',retry+'{"seq":1}',retry+'{"seq":1,"event":{"kind":"task-comment"}}',
    'message-edit/11/1','chat-notice/11/AB/123','message-delete/1/different'])await run("INSERT INTO settings VALUES(?)",key);
  const confirm=async()=>({confirm:commonChatId,revision:(await ok()).revision});
  return {DB,env,request,ok,confirm,entry,run,scalar,deleted};
}

for(const format of ['brew','fest'])test('owner removes only the reviewed system archive across all histories from '+format,async t=>{
  const {DB,request,ok,scalar,deleted}=await fixture(t,format);
  const state=await ok(null,'state?chat=1');
  assert.equal(state.viewer.can_remove_common_archive,true);
  assert.equal(state.chat_archive.id,commonChatId);
  const {revision,...review}=await ok();
  assert.deepEqual(review,{messages:3,files:3,last:3,removed:false});
  const body={confirm:commonChatId,revision};
  assert.deepEqual(await ok(body),{removed:true,pending:0});
  assert.deepEqual(await ok(body),{removed:true,pending:0});
  assert.deepEqual(deleted.sort(),['chat/album','chat/first','chat/voice']);
  await seed(DB);
  assert.equal((await ok(null,'state?chat=1')).chat_archive,undefined);
  assert.equal((await request(null,'thread?id='+commonChatId,{'If-None-Match':'"old"'})).status,404);
  assert.equal((await request({topic:commonChatId,flag:'muted',enabled:true},'topic/preference')).status,404);
  assert.equal(await scalar("SELECT id n FROM topics WHERE kind='removed' AND title='' AND description='' AND emoji IS NULL"),commonChatId);
  assert.equal(await scalar("SELECT group_concat(seq) n FROM messages"),'11');
  for(const table of ['chat_pins','chat_files','message_mentions'])assert.equal(await scalar('SELECT group_concat(message_seq) n FROM '+table),'11');
  for(const table of ['board_uploads','direct_voice_notes'])assert.equal(await scalar('SELECT COUNT(*) n FROM '+table),0);
  assert.equal(await scalar("SELECT group_concat(object_key) n FROM voice_object_cleanup"),'chat/separate');
  assert.equal(await scalar("SELECT group_concat(object_key) n FROM file_inspections"),'chat/other');
  assert.equal(await scalar("SELECT group_concat(id ORDER BY id) n FROM board_entries"),'chat-forward:other,mark-other,others,sticker');
  assert.equal(await scalar("SELECT ids n FROM chat_topic_orders WHERE version=5"),'["a","other"]');
  assert.equal(await scalar("SELECT group_concat(id) n FROM android_push_receipts"),'task-comment');
  assert.equal(await scalar("SELECT count(*) n FROM settings WHERE id LIKE 'web-push-retry/%' AND id LIKE '%task-comment%'"),1);
  assert.equal(await scalar("SELECT count(*) n FROM settings WHERE id LIKE 'web-push-retry/%'"),1);
  assert.equal(await scalar("SELECT group_concat(id ORDER BY id) n FROM settings WHERE id GLOB 'chat-*' OR id GLOB 'message-*' OR id GLOB 'common-archive-*'"),
    'chat-muted/AA/more/formats-common,chat-notice/11/AB/123,message-delete/1/different,message-edit/11/1');
});

test('only the local approved personal owner on the configured instance can review and confirm the fixed target',async t=>{
  const {request,confirm,env,run,scalar}=await fixture(t);
  const body=await confirm();
  for(const headers of [{cookie:''},{cookie:'','oai-authenticated-user-id':'test','oai-authenticated-user-email':env.TEAM_OWNER_EMAIL},
    {'X-Okta-Format':'fest'},{'X-Okta-Account':'other'},{Origin:'https://example.invalid'},{'Content-Type':'text/plain'}])
    assert.ok((await request(body,path,headers)).status>=400);
  assert.equal((await request(null,path,{},'https://example.invalid')).status,403);
  env.OKTA_PUBLIC_ORIGIN='https://example.invalid';
  assert.equal((await request(null,path,{},env.OKTA_PUBLIC_ORIGIN)).status,403);
  env.OKTA_PUBLIC_ORIGIN=origin;
  for(const data of [{...body,confirm:'other'},{...body,key:'chat/other'},{}])assert.equal((await request(data)).status,400);
  assert.equal((await request(body,path+'?id=other')).status,400);
  assert.notEqual((await request({id:commonChatId,confirm:commonChatId},'topic/remove')).status,200);
  env.TEAM_OWNER_EMAIL='another@test.invalid';
  assert.equal((await request()).status,403);
  env.TEAM_OWNER_EMAIL='test@test.invalid';
  await run("UPDATE staff_registration SET approval_status='pending'");
  assert.equal((await request()).status,403);
  assert.equal(await scalar("SELECT approval_status n FROM staff_registration"),'pending');
  await run("UPDATE staff_registration SET approval_status='approved'");
  await run("DELETE FROM settings WHERE id='owner/test'");
  assert.equal((await request()).status,403);
  assert.equal(await scalar("SELECT COUNT(*) n FROM settings WHERE id='owner/test'"),0);
  assert.equal(await scalar('SELECT COUNT(*) n FROM messages'),4);
});

test('rejects shared keys, manifest parts, foreign pins, publications, changed history and ambiguous ownership before mutation',async t=>{
  const {entry,request,confirm,run,scalar,deleted}=await fixture(t);
  const body=await confirm();
  for(const [change,restore] of [
    ["INSERT INTO board_uploads VALUES('foreign','sticker',0,'-','-',1,'chat/first')","DELETE FROM board_uploads WHERE id='foreign'"],
    ["UPDATE chat_pins SET message_seq=2 WHERE topic_id='other'","UPDATE chat_pins SET message_seq=11 WHERE topic_id='other'"],
    ["UPDATE messages SET as_news=1 WHERE seq=1","UPDATE messages SET as_news=0 WHERE seq=1"],
    ["UPDATE topics SET parent_id='formats-common' WHERE id='other'","UPDATE topics SET parent_id=NULL WHERE id='other'"],
    ["UPDATE topics SET created_at=1 WHERE id='formats-common'","UPDATE topics SET created_at=0 WHERE id='formats-common'"],
    ["UPDATE board_entries SET branch='other' WHERE id='chat-album:one'","UPDATE board_entries SET branch='formats-common' WHERE id='chat-album:one'"],
    ["UPDATE messages SET body='updated' WHERE seq=1","UPDATE messages SET body='a' WHERE seq=1"],
    ["UPDATE board_uploads SET object_key='chat/new' WHERE id='photo'","UPDATE board_uploads SET object_key='chat/album' WHERE id='photo'"]
  ]){
    await run(change);assert.equal((await request(body)).status,409,change);await run(restore);
  }
  await entry('segmented:files/foreign','segmented-file','files/foreign',JSON.stringify({parts:[{key:'chat/album'}]}));
  assert.equal((await request(body)).status,409);
  assert.equal(await scalar('SELECT COUNT(*) n FROM file_inspections'),2);
  assert.equal(await scalar('SELECT COUNT(*) n FROM messages'),4);
  assert.deepEqual(deleted,[]);
});

test('rechecks authority, composition and links inside the batch, rolls back a late failure',async t=>{
  const {request,DB,confirm,run,scalar,deleted}=await fixture(t);
  const body=await confirm(),batch=DB.batch;
  for(const [change,restore] of [
    ["UPDATE local_sessions SET expires_at=1","UPDATE local_sessions SET expires_at=9999999999999"],
    ["UPDATE members SET active_format='fest'","UPDATE members SET active_format='brew'"],
    ["UPDATE messages SET token='new' WHERE seq=3","UPDATE messages SET token='three' WHERE seq=3"],
    ["INSERT INTO board_uploads VALUES('foreign','sticker',0,'-','-',1,'chat/voice')","DELETE FROM board_uploads WHERE id='foreign'"]
  ]){
    DB.batch=async statements=>{await run(change);return batch(statements);};
    assert.equal((await request(body)).status,409,change);
    DB.batch=batch;await run(restore);
  }
  await run(`CREATE TRIGGER stop_delete BEFORE UPDATE ON topics WHEN NEW.kind='removed' BEGIN SELECT RAISE(ABORT,'synthetic rollback'); END`);
  assert.equal((await request(body)).status,500);
  assert.equal(await scalar('SELECT COUNT(*) n FROM messages'),4);
  assert.equal(await scalar('SELECT COUNT(*) n FROM direct_voice_notes'),1);
  assert.equal(await scalar('SELECT COUNT(*) n FROM board_uploads'),1);
  assert.equal(await scalar('SELECT COUNT(*) n FROM file_inspections'),2);
  assert.equal(await scalar('SELECT COUNT(*) n FROM android_push_receipts'),3);
  assert.equal(await scalar('SELECT version n FROM chat_topic_orders'),4);
  assert.equal(await scalar("SELECT count(*) n FROM settings WHERE id GLOB 'common-archive-*'"),0);
  assert.equal(await scalar('SELECT COUNT(*) n FROM voice_object_cleanup'),1);
  assert.deepEqual(deleted,[]);
});

test('storage outage leaves only committed files due, GET and repeated POST do not replay deletion',async t=>{
  const {env,ok,confirm}=await fixture(t);
  const body=await confirm();
  let attempts=0;
  env.BUCKET.delete=async()=>{attempts++;throw new Error('unavailable');};
  assert.deepEqual(await ok(body),{removed:true,pending:3});
  assert.deepEqual(await ok(),{removed:true,pending:3});
  assert.deepEqual(await ok(body),{removed:true,pending:3});
  assert.equal(attempts,1);
  env.BUCKET.delete=async()=>{attempts++;};
  await sweepVoiceObjects(env);
  assert.deepEqual(await ok(),{removed:true,pending:0});
  assert.equal(attempts,2);
});

test('two confirmations cannot both claim the archive or an unrelated pending deletion',async t=>{
  const {request,confirm,entry,run,scalar,deleted}=await fixture(t);
  await entry('direct-video:three','direct-video',commonChatId,'{}');
  await run("INSERT INTO board_uploads VALUES('video','direct-video:three',0,'-','video/mp4',1,'files/video/object')");
  const body=await confirm();
  const results=await Promise.all([request(body),request(body)]);
  assert.ok(results.some(r=>r.status===200));
  assert.ok(results.every(r=>[200,409].includes(r.status)));
  assert.deepEqual(deleted.sort(),['chat/album','chat/first','chat/voice','files/video/object']);
  assert.equal(await scalar('SELECT COUNT(*) n FROM voice_object_cleanup'),1);
  assert.equal(await scalar("SELECT COUNT(*) n FROM settings WHERE id LIKE 'common-archive-operation/%'"),0);
});

test('a late reference prevents a deferred archive object from being swept',async t=>{
  const {env,ok,confirm,run,entry,deleted}=await fixture(t);
  const original=env.BUCKET;
  env.BUCKET=null;
  assert.deepEqual(await ok(await confirm()),{removed:true,pending:3});
  await entry('segmented:files/foreign','segmented-file','files/foreign',JSON.stringify({parts:[{key:'chat/voice'}]}));
  await run("INSERT INTO board_uploads VALUES('late','sticker',0,'-','-',1,'chat/album')");
  env.BUCKET=original;
  await sweepVoiceObjects(env);
  assert.deepEqual(deleted.sort(),['chat/first','chat/separate']);
  assert.deepEqual(await ok(),{removed:true,pending:2});
});
