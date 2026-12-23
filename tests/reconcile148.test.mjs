import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {approveFixture} from './registration-fixture.mjs';
import {reconcileChatNotifications,mentionFeed,launcherBadge} from '../src/server/mentions.js';
import {handleApi} from '../src/server/api.js';

async function fixture(t){
  const directory=mkdtempSync(join(tmpdir(),'reconcile148-')),file=join(directory,'fixture.sqlite'),DB=database(file),sql=new DatabaseSync(file);
  t.after(()=>{sql.close();DB.close();rmSync(directory,{recursive:true,force:true});});
  DB.plan=(query,...args)=>sql.prepare('EXPLAIN QUERY PLAN '+query).all(...args);
  for(const id of ['reader','sender']){
    await DB.prepare("INSERT INTO members(id,name,role,role_confirmed,joined_at,home_format,active_format) VALUES(?,?,'barista',1,1,'brew','brew')").bind(id,id).run();
    await approveFixture(DB,id);
  }
  await DB.prepare("INSERT INTO topics(id,title,description,area,created_at) VALUES('probe-room','Тест','','chat',1)").run();
  return DB;
}
test('reconciliation probes 100 requested receipts by composite key even with thirty thousand unread messages; access predicates remain intact',async t=>{
  const DB=await fixture(t);
  await DB.prepare(`INSERT INTO messages(seq,token,topic_id,author,body,region,created_at)
    WITH RECURSIVE numbers(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM numbers WHERE n<30000)
    SELECT n,'fixture-'||n,'probe-room','sender','Тест','domodedovo',1 FROM numbers`).run();
  await DB.prepare("INSERT INTO message_mentions(message_seq,member_id,kind) SELECT seq,'reader','message' FROM messages").run();
  const notifications=Array.from({length:100},(_,i)=>({seq:i+1,room:'probe-room'}));
  let captured;const prepare=DB.prepare;DB.prepare=sql=>{if(sql.startsWith('SELECT requested.key'))captured=sql;return prepare(sql);};
  assert.deepEqual((await reconcileChatNotifications(DB,{id:'reader'},{notifications})).keep,notifications.map((_,i)=>i));
  const plan={results:DB.plan(captured,JSON.stringify(notifications),'reader')};
  assert.ok(plan.results.some(row=>/SEARCH n .*\(message_seq=\? AND member_id=\?\)/.test(row.detail)),JSON.stringify(plan.results));
  assert.ok(plan.results.some(row=>/SEARCH m .*seq=\?/.test(row.detail)),JSON.stringify(plan.results));
  await DB.prepare('UPDATE message_mentions SET read_at=1 WHERE message_seq=2').run();
  const modified=[{seq:1,room:'wrong-room'},...notifications.slice(1)];
  assert.deepEqual((await reconcileChatNotifications(DB,{id:'reader'},{notifications:modified})).keep,notifications.slice(2).map((_,i)=>i+2));
  assert.deepEqual(await reconcileChatNotifications(DB,{id:'sender'},{notifications}),{keep:[]});
  await DB.prepare("INSERT INTO settings(id) VALUES('chat-muted/'||hex('reader')||'/probe-room')").run();
  assert.deepEqual(await reconcileChatNotifications(DB,{id:'reader'},{notifications}),{keep:[]});
  await DB.prepare("UPDATE message_mentions SET kind='mention' WHERE message_seq=1").run();
  assert.deepEqual(await reconcileChatNotifications(DB,{id:'reader'},{notifications}),{keep:[0]});
  await DB.prepare("UPDATE members SET active_format='fest' WHERE id='reader'").run();
  assert.deepEqual(await reconcileChatNotifications(DB,{id:'reader'},{notifications}),{keep:[]});
  await DB.prepare("UPDATE members SET active_format='brew' WHERE id='reader'").run();
  await DB.prepare("UPDATE staff_registration SET approval_status='pending' WHERE member_id='reader'").run();
  assert.deepEqual(await reconcileChatNotifications(DB,{id:'reader'},{notifications}),{keep:[]});
});
test('all-chat activity reuses its exact unread total, while mentions-only activity keeps the broader launcher count',async t=>{
  const DB=await fixture(t);
  await DB.prepare("INSERT INTO messages(seq,token,topic_id,author,body,region,created_at) VALUES(1,'first','probe-room','sender','Тест','domodedovo',1),(2,'second','probe-room','sender','Тест','domodedovo',1)").run();
  await DB.prepare("INSERT INTO message_mentions(message_seq,member_id,kind) VALUES(1,'reader','mention'),(2,'reader','message')").run();
  let badgeReads=0;const prepare=DB.prepare;DB.prepare=sql=>{if(sql.includes('COUNT(DISTINCT m.seq)'))badgeReads++;return prepare(sql);};
  const request=async query=>{
    const result=await handleApi(new Request('https://desk.test/api/activity'+query,{headers:{'oai-authenticated-user-id':'reader','oai-authenticated-user-email':'reader@test.cafe'}}),{DB},{});
    assert.equal(result.status,200);return result.json();
  };
  for(const query of ['?chat=all','?chat=all&before=2']){const result=await request(query);assert.equal(result.total,2);assert.equal(result.launcher_unread,2);}
  assert.equal(badgeReads,0);
  const mentions=await request('');assert.equal(mentions.total,1);assert.equal(mentions.launcher_unread,2);assert.equal(badgeReads,1);
  await DB.prepare("INSERT INTO settings(id) VALUES('chat-muted/'||hex('reader')||'/probe-room')").run();
  assert.equal((await mentionFeed(DB,{id:'reader'},undefined,true)).total,await launcherBadge(DB,{id:'reader'}));
  const muted=await request('?chat=all');assert.equal(muted.total,1);assert.equal(muted.launcher_unread,1);
});
