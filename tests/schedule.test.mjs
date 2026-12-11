import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {seed} from '../src/server/seed.js';
import {defaultRoles} from '../src/roles.js';
import {findRole,saveRoleProfile} from '../src/server/role-profiles.js';
import {readSchedule,saveSchedule} from '../src/server/schedule.js';
import {parseRoute} from '../src/client/navigation.js';
const day='2026-04-03',next='2026-04-04';
async function fixture(t){
  const db=database();t.after(()=>db.close());await seed(db);
  async function staff(id,role,status='approved',format='brew'){
    await db.prepare('INSERT INTO members(id,name,role,home_format,active_format,role_confirmed,joined_at) VALUES(?,?,?,?,?,1,1)').bind(id,id,role,format,format).run();
    await db.prepare('INSERT INTO staff_registration(member_id,email,full_name,birth_date,gender,approval_status) VALUES(?,?,?,?,?,?)').bind(id,id+'@test.cafe',id,'1998-01-01','male',status).run();
    return {id,name:id,role,active_format:format,home_format:format,profile:defaultRoles[role],staff_access:status==='approved'};
  }
  const owner=await staff('owner','manager');owner.is_owner=true;
  await db.prepare("INSERT INTO settings(id) VALUES('owner/owner')").run();
  const chef=await staff('chef','kitchenChef'),cook=await staff('cook','cook'),bar=await staff('bar','barista'),utility=await staff('utility','utility'),pending=await staff('pending','cook','pending'),fest=await staff('fest','barista','approved','fest');
  function save(viewer,values){return saveSchedule(db,viewer,{branch:'kirova',day,shift:'full',area:'kitchen',version:0,members:[cook.id],...values});}
  const read=(viewer,values)=>readSchedule(db,viewer,{branch:'kirova',day,model:'duration',...values});
  return {db,owner,chef,cook,bar,utility,pending,fest,staff,save,read};
}

test('schedule runs through a nested materials route; rights and approved membership apply to reads, writes and assignments',async t=>{
  const {db,owner,chef,cook,bar,utility,pending,fest,save,read}=await fixture(t);
  assert.deepEqual(parseRoute('#materials/schedule/kirova?day='+day),{name:'schedule',id:'kirova',day});
  await assert.rejects(read(pending),{status:403});await assert.rejects(save(pending),{status:403});await assert.rejects(read(fest),{status:403});
  await assert.rejects(read(owner,{day:'2026-02-31'}),{status:400});await assert.rejects(read(owner,{branch:'fest-other'}),{status:400});
  const staffPage=await read(cook);assert.deepEqual(staffPage.editable,[]);assert.deepEqual(staffPage.candidates,[]);
  assert.deepEqual(staffPage.shifts.map(s=>s.area),['kitchen','kitchen','bar','bar']);
  await assert.rejects(save(cook),{status:403});await save(chef,{area:'bar',shift:'first',members:[bar.id]});
  const kitchen=await read(chef);assert.deepEqual(kitchen.editable,['kitchen','bar']);assert(!kitchen.candidates.some(p=>[pending.id,fest.id].includes(p.id)));
  assert(kitchen.candidates.some(p=>p.id===bar.id));
  for(const rejected of [pending.id,bar.id,fest.id])await assert.rejects(save(chef,{members:[rejected]}),{status:409});
  await save(chef,{members:[cook.id,utility.id]});const result=await read(chef);
  assert.deepEqual(result.shifts[0].members.map(m=>m.id),[cook.id,utility.id]);
  assert.equal(result.shifts[0].version,1);
  await save(owner,{version:1,members:[]});assert.deepEqual((await read(cook)).shifts[0].members,[]);
  await db.prepare("INSERT INTO role_profiles(id,title,title_key,area,lead,permissions,version) VALUES('kitchenChef','Шеф кухни','шеф кухни','kitchen',1,'[\"tasks.manage\"]',1)").run();
  const legacy=await findRole(db,'kitchenChef');assert(legacy.permissions.includes('schedule.manage'));
  await saveRoleProfile(db,owner,{...legacy,permissions:['tasks.manage']});
  const updated=await findRole(db,'kitchenChef');assert(!updated.permissions.includes('schedule.manage'));
  await assert.rejects(save({...chef,profile:updated},{version:2}),{status:403});
});
test('concurrent cross-venue/department bookings are rejected atomically, retries are idempotent and stale changes cannot erase a roster',async t=>{
  const {owner,chef,cook,utility,save,read}=await fixture(t);
  const results=await Promise.allSettled([save(chef,{}),save(chef,{branch:'yam'})]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.find(r=>r.status==='rejected').reason.status,409);
  const branch=(await read(owner)).shifts[0].members.length?'kirova':'yam',other=branch==='yam'?'kirova':'yam';
  await save(chef,{branch});assert.equal((await read(owner,{branch})).shifts[0].version,1);
  await assert.rejects(save(chef,{branch:other,members:[cook.id,utility.id]}),{status:409});
  assert.deepEqual((await read(owner,{branch:other})).shifts[0].members,[]);
  await save(chef,{branch,version:1,members:[utility.id]});
  await assert.rejects(save(chef,{branch,version:1,members:[]}),{status:409});
  await save(chef,{branch,version:1,members:[utility.id]});assert.equal((await read(owner,{branch})).shifts[0].version,2);
  await assert.rejects(save(chef,{branch:other,shift:'half',members:[utility.id]}),{status:409});
  await save(chef,{branch:other,day:next,shift:'half',members:[utility.id]});
  assert.deepEqual((await read(owner,{branch:other})).candidates.find(p=>p.id===utility.id).busy.map(b=>b.shift),['full']);
  await save(owner,{branch,version:2,members:[owner.id]});await assert.rejects(save(owner,{branch,area:'bar',shift:'first',members:[owner.id]}),{status:409});
});

test('copying a roster reads only the requested shift and department for an approved leader',async t=>{
  const {owner,chef,cook,bar,utility,pending,fest,read,save}=await fixture(t);
  await save(chef,{members:[cook.id,utility.id]});
  await save(owner,{area:'bar',shift:'first',members:[bar.id]});
  await save(owner,{shift:'half',members:[chef.id]});
  const source={view:'roster',shift:'full',area:'kitchen'};
  assert.deepEqual(await read(chef,source),{members:[{id:cook.id,name:cook.id},{id:utility.id,name:utility.id}]});
  for(const change of [{branch:'yam'},{day:next}])assert.deepEqual(await read(owner,{...source,...change}),{members:[]});
  for(const person of [cook,pending,fest])await assert.rejects(read(person,source),{status:403});
  assert.deepEqual(await read(chef,{...source,area:'bar',shift:'first'}),{members:[{id:bar.id,name:bar.id}]});
  await assert.rejects(read(cook,{...source,area:'bar',shift:'first'}),{status:403});
  await assert.rejects(read(chef,{...source,shift:'unknown'}),{status:400});
});

test('the week table displays the whole roster for each department, venue and shift; a fifth entry cannot overwrite a full shift',async t=>{
  const {db,owner,chef,cook,bar,utility,pending,fest,staff,save,read}=await fixture(t);
  const fourth=await staff('sous-chef','cook'),fifth=await staff('trainee','cook');
  const four=[chef.id,cook.id,utility.id,fourth.id].sort();
  await save(owner,{members:four});
  await save(owner,{area:'bar',shift:'first',members:[bar.id]});
  await assert.rejects(save(owner,{shift:'half',members:[cook.id]}),{status:409});
  await assert.rejects(save(owner,{shift:'half',members:[fifth.id]}),{status:409});
  await save(owner,{branch:'yam',day:'2026-04-02',members:[cook.id]});
  await db.prepare("UPDATE staff_registration SET workplace='kirova' WHERE member_id IN (?,?,?)").bind(cook.id,bar.id,pending.id).run();
  await db.prepare("UPDATE staff_registration SET workplace='yam' WHERE member_id=?").bind(utility.id).run();
  const week=await read(cook,{view:'week'});
  assert.deepEqual(week.editable,[]);assert.equal(week.candidates,undefined);
  assert.deepEqual(week.days.map(d=>d.day),['2026-03-28','2026-03-29','2026-03-30','2026-03-31','2026-04-01','2026-04-02',day]);
  assert.deepEqual(week.staff.kitchen.map(p=>p.id),[cook.id]);
  assert.deepEqual(week.staff.bar.map(p=>p.id),[bar.id]);
  const cell=week.days.find(row=>row.day===day);
  assert.deepEqual(cell.full.kitchen.map(p=>p.id),four);
  assert.deepEqual(cell.first.bar.map(p=>p.id),[bar.id]);
  const leadersWeek=await read(chef,{view:'week'});
  assert.deepEqual(leadersWeek.days.find(row=>row.day===day).first.bar.map(p=>p.id),[bar.id]);
  assert.deepEqual(cell.half.kitchen.map(p=>p.id),[]);
  assert.deepEqual(week.days.find(row=>row.day==='2026-04-02').full.kitchen,[]);
  for(const denied of [pending,fest])await assert.rejects(read(denied,{view:'week'}),{status:403});
  await assert.rejects(save(owner,{members:[...four,fifth.id],version:1}),{status:400});
  assert.deepEqual((await read(owner)).shifts[0].members.map(p=>p.id),four);
  await db.prepare("INSERT INTO schedule_assignments (branch,day,shift,area,member_id) VALUES('kirova',?,'full','kitchen',?)").bind(day,fifth.id).run();
  assert.equal((await read(cook,{view:'week'})).days.find(d=>d.day===day).full.kitchen.length,5);
  await save(owner,{members:four,version:1});
  assert.deepEqual((await read(owner)).shifts[0].members.map(p=>p.id),four);
  assert.equal((await read(owner,{view:'week',day:'2000-01-01'})).days[0].day,'2000-01-01');
  assert.equal((await read(owner,{view:'week',day:'2099-12-31'})).days.at(-1).day,'2099-12-31');
});

test('a demotion or lost access in flight cannot change a roster, even with a previously valid session',async t=>{
  const {db,chef,owner,cook,utility,save,read}=await fixture(t);
  await save(chef,{members:[cook.id]});
  await db.prepare("UPDATE members SET role='cook' WHERE id=?").bind(chef.id).run();
  await assert.rejects(save(chef,{version:1,members:[utility.id]}),{status:403});
  assert.deepEqual((await read(owner)).shifts[0].members.map(p=>p.id),[cook.id]);
  await db.prepare("DELETE FROM settings WHERE id='owner/owner'").run();
  await assert.rejects(save(owner,{members:[],version:1}),{status:403});
});

async function historic(db,shift,ids,branch='kirova'){
  await db.prepare("INSERT INTO schedule_shifts(branch,day,shift,area,version,write_id) VALUES(?,?,?,'kitchen',7,'existing')").bind(branch,day,shift).run();
  for(const id of ids)await db.prepare("INSERT INTO schedule_assignments(branch,day,shift,area,member_id) VALUES(?,?,?,'kitchen',?)").bind(branch,day,shift,id).run();
}

test('historical records remain unclassified on new and old clients; explicit conversion is versioned and atomic across both historic slots',async t=>{
  const {db,owner,chef,cook,utility,read,save}=await fixture(t);
  await historic(db,'first',[cook.id,utility.id]);await historic(db,'second',[cook.id]);
  const old=await read(chef,{model:undefined});assert.deepEqual(old.editable,['bar']);
  assert.equal(old.shifts.length,4);assert(old.shifts.some(e=>e.shift==='second'&&e.members[0]?.id===cook.id));
  let current=await read(chef);assert.deepEqual(current.legacyVersions,{first:7,second:7});
  assert.equal(current.shifts.filter(e=>e.legacy).length,2);
  await assert.rejects(save(chef,{shift:'first',version:7,members:[]}),{status:409});
  await assert.rejects(save(chef,{shift:'second',version:7,legacyRemove:true,members:[utility.id]}),{status:409});
  await assert.rejects(save(chef,{members:[cook.id]}),{status:409});
  await assert.rejects(save(chef,{members:[cook.id],legacyVersions:{first:6,second:7}}),{status:409});
  const before=await read(chef);assert.deepEqual(before,current);
  await assert.rejects(save(chef,{legacyVersions:{first:7}}),{status:400});
  const transfer={members:[cook.id],legacyVersions:current.legacyVersions};
  await save(chef,transfer);await save(chef,transfer);
  current=await read(chef);
  assert.deepEqual(current.legacyVersions,{first:8,second:8});
  assert.deepEqual(current.shifts.filter(e=>e.legacy).map(e=>[e.shift,e.members.map(m=>m.id)]),[['first',[utility.id]]]);
  assert.equal(current.shifts.find(e=>e.shift==='full').version,1);
  await assert.rejects(save(chef,{shift:'first',version:7,legacyRemove:true,members:[]}),{status:409});
  await save(chef,{shift:'first',version:8,legacyRemove:true,members:[]});
  assert.deepEqual((await read(owner)).shifts.filter(e=>e.legacy),[]);
  assert.deepEqual((await read(owner,{view:'week',model:undefined})).days.at(-1).first.kitchen,[]);
  assert.deepEqual((await read(owner,{view:'week'})).days.at(-1).full.kitchen,[{id:cook.id,name:cook.id}]);
});

test('changing full to half reserves a kitchen member across sites, and bar periods retain their original independent semantics',async t=>{
  const {owner,bar,cook,save,read}=await fixture(t);
  await save(owner,{members:[owner.id,cook.id]});
  await assert.rejects(save(owner,{shift:'half',members:[cook.id]}),{status:409});
  await assert.rejects(save(owner,{shift:'half',members:[cook.id],fromDurationVersion:0}),{status:409});
  const transfer={shift:'half',members:[cook.id],fromDurationVersion:1};
  await save(owner,transfer);await save(owner,transfer);
  const cells=(await read(owner)).shifts;
  assert.deepEqual(cells.filter(c=>c.area==='kitchen').map(c=>[c.shift,c.version,c.members.map(p=>p.id)]),[['full',2,[owner.id]],['half',1,[cook.id]]]);
  for(const shift of ['first','second'])await assert.rejects(save(owner,{branch:'yam',area:'bar',shift,members:[owner.id]}),{status:409});
  await save(owner,{branch:'yam',area:'bar',shift:'first',members:[bar.id]});
  await save(owner,{area:'bar',shift:'second',members:[bar.id]});
  await save(owner,{members:[],version:2});
  await save(owner,{area:'bar',shift:'second',members:[owner.id,bar.id],version:1});
  await assert.rejects(save(owner,{branch:'yam',shift:'half',members:[owner.id],legacyVersions:{first:0,second:0},fromDurationVersion:0}),{status:409});
});

test('the four-person kitchen limit holds across both durations under simultaneous writes; over-cap historic days can be reduced or converted in place',async t=>{
  const {db,owner,chef,cook,utility,staff,save,read}=await fixture(t);
  const extra=await staff('extra','cook'),fifth=await staff('fifth','cook'),sixth=await staff('sixth','cook');
  const outcomes=await Promise.allSettled([save(owner,{members:[chef.id,cook.id,utility.id]}),save(owner,{shift:'half',members:[extra.id,fifth.id]})]);
  assert.equal(outcomes.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(outcomes.find(r=>r.status==='rejected').reason.status,409);
  const branch='yam';await historic(db,'first',[chef.id,cook.id,utility.id,extra.id,fifth.id],branch);
  // Resolve bookings at the other site first.
  for(const e of (await read(owner)).shifts.filter(e=>e.area==='kitchen'&&e.members.length))
    await save(owner,{shift:e.shift,version:e.version,members:[]});
  await assert.rejects(save(owner,{branch,shift:'full',members:[sixth.id]}),{status:409});
  await save(owner,{branch,shift:'full',members:[cook.id],legacyVersions:{first:7,second:0}});
  const historicCell=(await read(owner,{branch})).shifts.find(e=>e.legacy);
  assert.equal(historicCell.members.length,4);
  assert.deepEqual((await read(owner,{branch})).shifts.find(e=>e.shift==='full').members,[{id:cook.id,name:cook.id}]);
});

test('a reduction of a historical roster preserves hidden assignments and a repeat observes the same visible result',async t=>{
  const {db,chef,cook,pending,save,read}=await fixture(t);
  await historic(db,'first',[cook.id,pending.id]);
  assert.deepEqual((await read(chef)).shifts.find(e=>e.legacy).members,[{id:cook.id,name:cook.id}]);
  const remove={shift:'first',legacyRemove:true,version:7,members:[]};
  await save(chef,remove);await save(chef,remove);
  const row=await db.prepare("SELECT member_id FROM schedule_assignments WHERE shift='first'").first();
  assert.equal(row.member_id,pending.id);
});
