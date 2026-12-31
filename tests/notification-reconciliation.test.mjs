import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {approveFixture} from './registration-fixture.mjs';
import {handleApi} from '../src/server/api.js';

const origin='https://desk.test';

async function fixture(t){
  const DB=database();t.after(()=>DB.close());
  for(const id of ['reader','author','outsider']){
    await DB.prepare("INSERT INTO members(id,name,role,role_confirmed,joined_at,home_format,active_format) VALUES(?,?,'barista',1,1,'brew','brew')").bind(id,id).run();
    await approveFixture(DB,id);
  }
  const topics=[
    ['dm:test','direct','global','reader','author'],
    ['dm:other','direct','global','author','outsider'],
    ['announcements','topic','both',null,null],
    ['handover','topic','both',null,null],
    ['private','private_group','global',null,null]
  ];
  for(const [id,kind,region,a,b] of topics)await DB.prepare(`INSERT INTO topics(id,workspace,kind,region,peer_a,peer_b,title,description,area,created_at,author)
    VALUES(?,'brew',?,?,?,?,'Проверка','','all',1,?)`).bind(id,kind,region,a,b,id==='private'?'author':null).run();
  await DB.prepare("INSERT INTO settings(id) SELECT 'private-group/'||hex('reader')||'/private'").run();
  const rooms=['dm:test','dm:test','announcements','announcements','handover','handover','private','dm:other','dm:test','announcements'];
  for(let index=0;index<rooms.length;index++){
    const seq=index+1,region=['dm:test','dm:other'].includes(rooms[index])?'global':'kmv';
    await DB.prepare('INSERT INTO messages(seq,token,topic_id,author,body,region,created_at,lead_broadcast) VALUES(?,?,?,?,?,?,?,?)')
      .bind(seq,'token-'+seq,rooms[index],'author','Тестовое сообщение '+seq,region,1,seq===3||seq===4?1:0).run();
  }
  const mentions=[
    [1,'reader','message',null],[2,'reader','message',1],[3,'reader','message',null],[4,'reader','message',1],
    [5,'reader','message',null],[6,'reader','mention',null],[7,'reader','message',null],[8,'reader','mention',null],
    [9,'outsider','message',null],[10,'reader','message',null]
  ];
  for(const row of mentions)await DB.prepare('INSERT INTO message_mentions(message_seq,member_id,kind,read_at) VALUES(?,?,?,?)').bind(...row).run();
  const env={DB};
  function post(id,action,body){
    const headers={'Content-Type':'application/json',Origin:origin};
    if(id){headers['oai-authenticated-user-id']=id;headers['oai-authenticated-user-email']=id+'@test.cafe';}
    return handleApi(new Request(origin+'/api/'+action,{method:'POST',headers,body:JSON.stringify(body)}),env,{});
  }
  return {DB,post};
}

const submitted=[
  {seq:1,room:'dm:test'},       // unread direct: keep
  {seq:2,room:'dm:test'},       // read direct: close
  {seq:3,room:'announcements'}, // unread leadership news: keep
  {seq:4,room:'announcements'}, // read news: close
  {seq:5,room:'handover'},      // unread ordinary topic: keep
  {seq:6,room:'handover'},      // unread mention: keep
  {seq:7,room:'private'},       // unread private group: keep
  {seq:8,room:'dm:other'},      // stale row, inaccessible room: close
  {seq:9,room:'dm:test'},       // another account's row: close
  {seq:10,room:'announcements'},// unmuted room record: keep
  {seq:1,room:'handover'}       // valid message, wrong room: close
];

test('notification IDs are rechecked against read state, room audibility, account, format and access without changing unread records',async t=>{
  const {DB,post}=await fixture(t);
  const count=()=>DB.prepare('SELECT COUNT(*) n FROM message_mentions').first('n');
  const before=await count();
  let response=await post('reader','activity/notifications',{notifications:submitted});
  assert.equal(response.status,200,await response.clone().text());
  assert.deepEqual(await response.json(),{keep:[0,2,4,5,6,9]});assert.equal(await count(),before);

  response=await post('author','activity/notifications',{notifications:[submitted[0]]});
  assert.deepEqual(await response.json(),{keep:[]});
  response=await post(null,'activity/notifications',{notifications:[submitted[0]]});assert.equal(response.status,401);

  // A read committed elsewhere is honoured by the next reconciliation; no local
  // service-worker event from the reading device is required.
  response=await post('reader','mentions/read',{seq:1});assert.equal(response.status,200);
  response=await post('reader','activity/notifications',{notifications:submitted});
  assert.deepEqual(await response.json(),{keep:[2,4,5,6,9]});

  await DB.prepare("UPDATE members SET active_format='fest',dual_access=1 WHERE id='reader'").run();
  response=await post('reader','activity/notifications',{notifications:[submitted[2],submitted[6]]});
  assert.equal(response.status,200);assert.deepEqual(await response.json(),{keep:[0,1]});
  await DB.prepare("UPDATE members SET active_format='brew' WHERE id='reader'").run();

  // Muting an ordinary topic closes its shown notification, while its mention stays.
  await DB.prepare("INSERT INTO settings(id) VALUES('chat-muted/'||hex('reader')||'/handover')").run();
  response=await post('reader','activity/notifications',{notifications:[submitted[4],submitted[5]]});
  assert.deepEqual(await response.json(),{keep:[1]});

  // The browser badge and reconciliation deliberately share the same scope.
  response=await handleApi(new Request(origin+'/api/activity?chat=all',{headers:{
    'oai-authenticated-user-id':'reader','oai-authenticated-user-email':'reader@test.cafe'}}),{DB},{});
  assert.equal(response.status,200);const feed=await response.json();assert.equal(feed.launcher_unread,4);
  assert.equal(feed.total,4); // The muted ordinary room record leaves the audible feed; its mention remains.
});

test('notification reconciliation accepts an empty snapshot and rejects malformed or oversized batches',async t=>{
  const {post}=await fixture(t);
  let response=await post('reader','activity/notifications',{notifications:[]});
  assert.equal(response.status,200);assert.deepEqual(await response.json(),{keep:[]});
  const invalid=[
    {notifications:Array.from({length:101},()=>({seq:1,room:'dm:test'}))},
    {notifications:[{seq:0,room:'dm:test'}]},
    {notifications:[{seq:1,room:''}]},
    {notifications:[{seq:1,room:'dm:test',body:'not accepted'}]},
    {notifications:[null]},
    {notifications:{0:{seq:1,room:'dm:test'}}},
    {notifications:[],extra:true}
  ];
  for(const body of invalid){response=await post('reader','activity/notifications',body);assert.equal(response.status,400,JSON.stringify(body));}
});


test('new notice verification retains the strict legacy chat contract and protects revoked cards',async t=>{
  const {post}=await fixture(t);
  const event={kind:'message',seq:1,path:'/#topics/dm%3Atest?message=1'};
  let response=await post('reader','activity/notices',{events:[event]});
  assert.equal(response.status,200);assert.deepEqual((await response.json()).keep,[0]);
  response=await post('outsider','activity/notices',{events:[event,{kind:'support',path:'/#support'}]});
  assert.equal(response.status,200);assert.deepEqual(await response.json(),{keep:[],notices:[]});
  response=await post(null,'activity/notices',{events:[event]});assert.equal(response.status,401);
});

test('unmodified feed returns no body only after checking the exact authorized snapshot',async t=>{
  const {DB,post}=await fixture(t);
  const poll=(id,tag,query='?chat=all')=>handleApi(new Request(origin+'/api/activity'+query,{headers:{
    ...id&&{'oai-authenticated-user-id':id,'oai-authenticated-user-email':id+'@test.cafe'},
    ...tag&&{'If-None-Match':tag}}}),{DB},{});
  const first=await poll('reader'),tag=first.headers.get('etag');
  assert.equal(first.status,200);assert.ok(tag);
  const size=(await first.arrayBuffer()).byteLength;
  const again=await poll('reader','W/'+tag);
  assert.equal(again.status,304);assert.equal(again.headers.get('etag'),tag);
  assert.equal(again.headers.get('Cache-Control'),'no-store');
  assert.equal((await again.arrayBuffer()).byteLength,0);
  t.diagnostic('Unchanged synthetic activity body '+size+' -> 0 bytes');
  assert.equal((await poll(null,tag)).status,401);
  assert.equal((await poll('outsider',tag)).status,200);
  assert.equal((await poll('reader',tag,'?chat=all&before=999')).headers.get('etag'),null);
  assert.equal((await post('reader','mentions/read',{seq:1})).status,200);
  const changed=await poll('reader',tag);
  assert.equal(changed.status,200);assert.notEqual(changed.headers.get('etag'),tag);
});
