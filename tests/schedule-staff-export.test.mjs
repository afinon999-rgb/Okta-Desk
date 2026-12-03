import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {database} from '../scripts/local-db.mjs';
import {seed} from '../src/server/seed.js';
import {publishedSchedule,projectionWindow,publishProjection} from '../src/server/schedule-projection.js';
import {refreshStaffScheduleExport} from '../src/server/schedule-staff-export.js';

const now=Date.parse('2026-11-20T21:01:00Z');
const {from,toExclusive}=projectionWindow(now);
const sourceRow={day:from,branch:'kirova',area:'bar',code:'У',name:'Анна'};
const read=db=>db.prepare('SELECT * FROM schedule_staff_export ORDER BY row_no').all().then(v=>v.results);
const meta=db=>db.prepare('SELECT * FROM schedule_staff_export_meta WHERE id=1').first();
async function fixture(t){
  const db=database();t.after(()=>db.close());await seed(db);
  async function member(id,name,{status='approved',format='brew'}={}){
    await db.prepare("INSERT INTO members(id,name,role,home_format,active_format,role_confirmed,joined_at) VALUES(?,?,'barista',?,?,1,1)")
      .bind(id,name,format,format).run();
    await db.prepare(`INSERT INTO staff_registration(member_id,email,full_name,birth_date,gender,contact_note,approval_status)
      VALUES(?,?,'Приватная анкета','1990-01-01','male','Приватное письмо',?)`).bind(id,id+'@example.test',status).run();
  }
  async function assign(id,area,shift,day=from,branch='kirova'){
    const key=[branch,day,shift,area];
    await db.prepare("INSERT OR IGNORE INTO schedule_shifts VALUES(?,?,?,?,1,'original')").bind(...key).run();
    await db.prepare('INSERT INTO schedule_assignments VALUES(?,?,?,?,?)').bind(...key,id).run();
  }
  return {db,member,assign,refresh:()=>refreshStaffScheduleExport(db,now)};
}
function verifyDigest(rows,snapshot){
  assert.equal(snapshot.row_count,rows.length);
  const tuples=rows.map(({row_no,day,branch,source,area,code,name},i)=>{
    assert.equal(row_no,i+1);
    return [day,branch,source,area,code,name];
  });
  const digest=createHash('sha256').update(JSON.stringify([snapshot.first_day,snapshot.end_day,tuples])).digest('hex');
  assert.equal(snapshot.digest,digest);
}

test('staff export isolates both lanes, includes equal display names and only approved locations, dates and shift types',async t=>{
  const {db,member,assign,refresh}=await fixture(t);
  await assert.rejects(refresh(),{status:409});
  await publishProjection(db,{expectedRevision:0,rows:[sourceRow]},now);
  for(const [id,name,options] of [['same-1','Анна'],['same-2','Анна'],['bad','person@example.test'],
    ['pending','Лишний',{status:'pending'}],['fest','Лишний',{format:'fest'}],['other','Лишний']])await member(id,name,options);
  await assign('same-1','bar','first');await assign('same-2','bar','first');await assign('same-1','bar','second');
  await assign('bad','kitchen','half');await assign('same-2','kitchen','full',from,'essentuki');
  await assign('pending','bar','second');await assign('fest','bar','first');
  await assign('other','bar','first',from,'yam');await assign('other','kitchen','second');
  await assign('other','kitchen','full','2026-11-20');await assign('other','bar','second',toExclusive);
  const original=(await db.prepare('SELECT * FROM schedule_assignments ORDER BY member_id,branch,day,shift').all()).results;
  const result=await refresh(),rows=await read(db);verifyDigest(rows,result);
  assert.equal(result.revision,1);assert.equal(result.changed,true);assert.equal(result.row_count,6);
  assert.deepEqual(Object.keys(rows[0]).sort(),['row_no','day','branch','source','area','code','name'].sort());
  assert.equal(rows.filter(r=>r.source==='desk'&&r.name==='Анна'&&r.code==='У').length,2);
  assert.deepEqual(rows.filter(r=>r.area==='kitchen').map(r=>[r.branch,r.code,r.name]),[['essentuki','1','Анна'],['kirova','0.5','Сотрудник']]);
  assert.equal(rows.filter(r=>r.source==='google'&&r.name==='Анна').length,1);
  assert(!JSON.stringify(rows).includes('Лишний'));assert(!JSON.stringify(rows).includes('@'));
  assert.deepEqual(original,(await db.prepare('SELECT * FROM schedule_assignments ORDER BY member_id,branch,day,shift').all()).results);
  assert.equal((await refresh()).changed,false);
  await db.prepare("UPDATE members SET name='Анна Петрова' WHERE id='same-1'").run();
  await db.prepare("UPDATE staff_registration SET approval_status='declined' WHERE member_id='same-2'").run();
  const changed=await refresh(),after=await read(db);verifyDigest(after,changed);
  assert.equal(changed.revision,2);assert.equal(after.length,4);
  assert(!after.some(r=>r.source==='desk'&&r.name==='Анна'));
  await db.prepare('DELETE FROM schedule_staff_export WHERE row_no=2').run();
  const repaired=await refresh();verifyDigest(await read(db),repaired);assert.equal(repaired.revision,3);
  await assert.rejects(refreshStaffScheduleExport(db,now+86400000),{status:409});
});

test('multi-page export stays atomic if inputs change, a batch fails, or two refreshes race',async t=>{
  const {db,member,assign,refresh}=await fixture(t);
  const letters='АБВГДЕЖЗИЙКЛМНОП';
  const inputs=Array.from({length:450},(_,i)=>({...sourceRow,
    name:'Сотрудник '+letters[Math.floor(i/256)]+letters[Math.floor(i/16)%16]+letters[i%16]}));
  await publishProjection(db,{expectedRevision:0,rows:inputs},now);
  const both=await Promise.all([refresh(),refresh()]);assert.equal(both.filter(s=>s.changed).length,1);
  const before=await read(db),previous=await meta(db);verifyDigest(before,previous);assert.equal(before.length,450);
  await member('bar','Сотрудник Бара');await assign('bar','bar','first');
  let batches=0;
  const concurrent={prepare:(...args)=>db.prepare(...args),batch:async statements=>{
    if(++batches===2)await db.prepare("UPDATE members SET name='Новое Имя' WHERE id='bar'").run();
    return db.batch(statements);
  }};
  await assert.rejects(refreshStaffScheduleExport(concurrent,now),{status:409});
  assert.deepEqual(await read(db),before);assert.deepEqual(await meta(db),previous);
  await db.prepare("CREATE TRIGGER fail_chunk BEFORE INSERT ON schedule_staff_export WHEN NEW.row_no=430 BEGIN SELECT RAISE(ABORT,'failed chunk'); END").run();
  await assert.rejects(refresh(),/failed chunk/);
  assert.deepEqual(await read(db),before);assert.deepEqual(await meta(db),previous);
  await db.prepare('DROP TRIGGER fail_chunk').run();
  const result=await refresh(),rows=await read(db);verifyDigest(rows,result);
  assert.equal(rows.length,451);assert.equal(rows.find(r=>r.source==='desk').name,'Новое Имя');
  await publishProjection(db,{expectedRevision:1,rows:[sourceRow]},now);
  const reduced=await refresh();verifyDigest(await read(db),reduced);assert.equal(reduced.row_count,2);
});

test('midnight fallback verifies the whole saved source, drops expired rows and keeps current assignments until a valid empty export',async t=>{
  const {db,member,assign}=await fixture(t);
  const tomorrow=now+86400000,day=projectionWindow(tomorrow).from;
  const fallback=at=>refreshStaffScheduleExport(db,at,{lastKnown:true});
  await assert.rejects(fallback(tomorrow),{status:409});
  await publishProjection(db,{expectedRevision:0,rows:[sourceRow,{...sourceRow,day}]},now);
  await refreshStaffScheduleExport(db,now);
  await member('extra','Новый Бариста');await assign('extra','bar','second',day);
  const original=await db.prepare('SELECT * FROM schedule_publication').first();
  const firstAfterMidnight=await fallback(tomorrow);
  const todayRows=await read(db);verifyDigest(todayRows,firstAfterMidnight);
  assert.equal(firstAfterMidnight.first_day,day);assert.equal(todayRows.length,2);
  assert(todayRows.every(r=>r.day===day));assert.equal(todayRows.filter(r=>r.source==='desk').length,1);
  assert.deepEqual(await db.prepare('SELECT * FROM schedule_publication').first(),original);
  await db.prepare('UPDATE schedule_publication SET entry_count=1').run();
  await assert.rejects(fallback(tomorrow),{status:409});
  await db.prepare('UPDATE schedule_publication SET entry_count=2, rosters=replace(rosters,?,?)').bind(from,'1990-01-01').run();
  await assert.rejects(fallback(tomorrow),{status:409});assert.deepEqual(await read(db),todayRows);
  await db.prepare('UPDATE schedule_publication SET rosters=?').bind(original.rosters).run();
  const muchLater=tomorrow+100*86400000;
  const cleared=await fallback(muchLater);
  assert.equal(cleared.changed,true);verifyDigest(await read(db),cleared);assert.equal(cleared.row_count,0);
  assert.equal((await fallback(muchLater)).changed,false);
});

test('expired or replaced refresh leases cannot update or acknowledge an existing export',async t=>{
  const {db,member,assign,refresh}=await fixture(t);
  await publishProjection(db,{expectedRevision:0,rows:[sourceRow]},now);
  const prior=await refresh(),before=await read(db);
  const token=crypto.randomUUID();
  const guarded=database=>refreshStaffScheduleExport(database,now,{lastKnown:true,refreshLease:token});
  await db.prepare("INSERT INTO schedule_refresh_job VALUES(1,?,'running',?,0)").bind(token,Date.now()-1000).run();
  await assert.rejects(guarded(db),{status:409});
  await db.prepare('UPDATE schedule_refresh_job SET lease_until=?').bind(Date.now()+60000).run();
  assert.equal((await guarded(db)).changed,false);
  await member('extra','Новый Бариста');await assign('extra','bar','second');
  let batches=0;
  const takeover={prepare:(...args)=>db.prepare(...args),batch:async stmts=>{
    if(++batches===2)await db.prepare('UPDATE schedule_refresh_job SET token=?').bind(crypto.randomUUID()).run();
    return db.batch(stmts);
  }};
  await assert.rejects(guarded(takeover),{status:409});
  assert.equal((await meta(db)).revision,prior.revision);assert.deepEqual(await read(db),before);
});


test('a saved forward-only publication remains usable during upgrade and reports its true coverage',async t=>{
  const {db,refresh}=await fixture(t);
  await publishProjection(db,{expectedRevision:0,rows:[sourceRow]},now);
  const data=await db.prepare('SELECT rosters FROM schedule_publication WHERE id=1').first('rosters');
  const digest=createHash('sha256').update([from,toExclusive,data].join('\n')).digest('hex');
  await db.prepare('UPDATE schedule_publication SET first_day=?,digest=? WHERE id=1').bind(from,digest).run();
  const viewer={role:'manager',active_format:'brew',staff_access:true};
  const result=await publishedSchedule(db,viewer,{sheet:'bar',day:from,period:'around'},now);
  assert.equal(result.week.dates.length,29);
  assert.ok(result.week.dates[0]<result.publication.from);
  assert.equal(result.publication.from,from);
  assert.equal(result.rows.length,1);
  assert.equal((await refresh()).row_count,1);
  assert.equal((await read(db))[0].day,from);
});
