import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {approveFixture} from './registration-fixture.mjs';
import {defaultRoles,canDo,canEditMaterials,canRemoveMaterial,roleArchiveMarker,roleFunctions} from '../src/roles.js';
import {setRoleArchived} from '../src/server/role-lifecycle.js';
import {findRole,roleCatalog,saveRoleProfile,assignRole,archivedRoles} from '../src/server/role-profiles.js';
import {payrollMatrix,matrixForWeek} from '../src/server/payroll-matrix.js';
import {emptyMatrix} from '../src/payroll-matrix.js';
import {saveMaterial,removeMaterial} from '../src/server/team-data.js';
const now=Date.parse('2026-12-05T16:00:00+03:00'),week='2026-12-05';
async function fixture(t){
 const db=database();t.after(()=>db.close());const owner={id:'owner',role:'manager',is_owner:true,staff_access:true,active_format:'brew'};
 for(const [id,role,format] of [['owner','manager','brew'],['peer','barista','fest']]){
  await db.prepare('INSERT INTO members(id,name,role,role_confirmed,home_format,active_format,joined_at) VALUES(?,?,?,1,?,?,1)').bind(id,id,role,format,format).run();await approveFixture(db,id);
 }
 await db.prepare("INSERT INTO settings(id) VALUES('owner/owner')").run();
 const id='custom:'+crypto.randomUUID();await saveRoleProfile(db,owner,{id,title:'Учебный руководитель',area:'kitchen',lead:true,permissions:['kitchen-documents.manage','kitchen-documents.delete'],material_reads:['training.kitchen'],permission_matrix:2,version:0});
 const command=async(roleId=id,archived=true)=>{const row=await db.prepare('SELECT title,version FROM role_profiles WHERE id=?').bind(roleId).first(),role=row||defaultRoles[roleId];return {id:roleId,version:row?.version||0,archived,confirm_title:role?.title,confirm_type:roleId==='sousChef'?'Штатная роль':'Пользовательская роль'};};
 return {db,owner,id,command,archive:async(role=id,on=true)=>setRoleArchived(db,owner,await command(role,on),now)};
}
test('owner-only reversible archive preserves raw permissions, rates and history and excludes all active catalogs',async t=>{
 const {db,owner,id,command,archive}=await fixture(t);const original=await db.prepare('SELECT * FROM role_profiles WHERE id=?').bind(id).first();
 for(const actor of [{...owner,is_owner:false},{id:'peer',role:'barista',staff_access:true}])await assert.rejects(setRoleArchived(db,actor,await command()),{status:403});
 for(const role of ['manager','barChef','cook','owner','member'])await assert.rejects(setRoleArchived(db,owner,{...(await command()),id:role}),{status:403});
 await assert.rejects(setRoleArchived(db,owner,{...(await command()),confirm_type:'Штатная роль'}),/тип/);
 await assert.rejects(setRoleArchived(db,owner,{...(await command()),confirm_title:'ошибка'}),/название/);
 await db.prepare("INSERT INTO board_entries(id,kind,title,body,workspace,area,branch,day,author,created_at,status,signature) VALUES('rate','payroll-rate',?,'{}','brew','','','2026-01-01','owner',1,'ready','')").bind(id).run();
 await archive();assert.equal(await findRole(db,id),null);assert.equal((await roleCatalog(db))[id],undefined);const archived=(await archivedRoles(db))[0];assert.equal(archived.id,id);assert.equal(archived.archived,true);assert.equal(canDo({role:id,profile:archived},'tasks.manage'),false);assert.equal(Object.hasOwn(roleFunctions,roleArchiveMarker),false);
 await assert.rejects(assignRole(db,owner,{id:'peer',role:id}),/существующую/);await assert.rejects(saveRoleProfile(db,owner,{...original,permissions:[],lead:true,permission_matrix:2}),/восстановите/);
 await archive(id,false);const restored=await db.prepare('SELECT * FROM role_profiles WHERE id=?').bind(id).first();assert.equal(restored.permissions,original.permissions);assert.equal(restored.title,original.title);assert.equal(restored.version,original.version+2);assert(await db.prepare("SELECT id FROM board_entries WHERE id='rate'").first());
});
test('same normalized built-in and custom sous-chef names can archive, restore and save without renaming or new grants',async t=>{
 const {db,owner,id,archive}=await fixture(t);await db.prepare('UPDATE role_profiles SET title=?,title_key=? WHERE id=?').bind('Су-Шеф','су-шеф',id).run();
 const original=await findRole(db,'sousChef');await archive('sousChef');assert.equal(await findRole(db,'sousChef'),null);assert(await findRole(db,id));await archive('sousChef',false);const restored=await findRole(db,'sousChef');assert.deepEqual(restored.permissions,original.permissions);assert.equal(restored.lead,false);
 await saveRoleProfile(db,owner,{...restored,permission_matrix:2});const custom=await findRole(db,id);await saveRoleProfile(db,owner,{...custom,permission_matrix:2});
 await assert.rejects(saveRoleProfile(db,owner,{...custom,id:'custom:'+crypto.randomUUID(),title:'су-шеф',version:0,permission_matrix:2}),/название роли/);
});
for(const source of ['brew member','fest member','application','task','active matrix','future matrix'])test(`archive blocks ${source} without exposing names`,async t=>{
 const {db,id,archive}=await fixture(t);
 if(source.endsWith('member'))await db.prepare('UPDATE members SET role=?,home_format=?,active_format=? WHERE id=?').bind(id,source.startsWith('brew')?'brew':'fest',source.startsWith('brew')?'brew':'fest','peer').run();
 if(source==='application')await db.prepare("UPDATE staff_registration SET approval_status='pending',approved_role=? WHERE member_id='peer'").bind(id).run();
 if(source==='task')await db.prepare("INSERT INTO tasks(id,title,audience,area,start_date,time,repeat_mode,details,updated_at,version,sample) VALUES('synthetic','Synthetic',?,'kitchen',?,'12:00','once','',1,1,0)").bind(id,week).run();
 if(source.includes('matrix'))await db.prepare("INSERT INTO board_entries(id,kind,day,body,workspace,area,branch,title,author,created_at,status,signature) VALUES('matrix','payroll-matrix',?,?,'brew','','','','owner',1,'ready','')").bind(source==='future matrix'?'2026-12-12':'2026-11-28',JSON.stringify({version:1,active:true,rules:{roles:{senior:id}}})).run();
 await assert.rejects(archive(),error=>error.status===409&&!error.message.includes('peer'));assert(await findRole(db,id));
});
test('old approved form and superseded salary matrix do not block archive, but undo cannot restore an archived role',async t=>{
 const {db,owner,id,archive}=await fixture(t);await db.prepare("UPDATE staff_registration SET approved_role=? WHERE member_id='peer'").bind(id).run();
 const rules=emptyMatrix();rules.roles.senior=id;rules.amounts['kmv.barista.bar']='100';const first=await payrollMatrix(db,owner,{id:crypto.randomUUID(),day:week,rules},now);
 const next=structuredClone(rules);next.roles.senior='';const second=await payrollMatrix(db,owner,{id:crypto.randomUUID(),day:week,previous:first.id,rules:next},now);
 await archive();await assert.rejects(payrollMatrix(db,owner,{id:crypto.randomUUID(),day:week,previous:second.id,action:'undo'},now),/архива/);assert.equal((await db.prepare("SELECT count(*) n FROM board_entries WHERE kind='payroll-matrix'").first()).n,2);
});
test('archive and assignment recheck their guards at the write in both race directions',async t=>{
 const f=await fixture(t),{db,owner,id,command,archive}=f;let injected=false;
 const raced={...db,prepare:sql=>{const wrap=stmt=>({...stmt,bind:(...args)=>wrap(stmt.bind(...args)),run:async()=>{if(!injected&&sql.startsWith('UPDATE role_profiles SET permissions')){injected=true;await db.prepare("UPDATE members SET role=? WHERE id='peer'").bind(id).run();}return stmt.run();}});return wrap(db.prepare(sql));}};
 await assert.rejects(setRoleArchived(raced,owner,await command(),now),{status:409});assert(await findRole(db,id));await db.prepare("UPDATE members SET role='barista' WHERE id='peer'").run();
 const reverse={...db,batch:async statements=>{await archive();return db.batch(statements);}};await assert.rejects(assignRole(reverse,owner,{id:'peer',role:id}));assert.equal((await db.prepare("SELECT role FROM members WHERE id='peer'").first()).role,'barista');
});
test('explicit document kind restriction is owner-only and limits edit, conversion and removal using the stored kind',async t=>{
 const {db,owner,id}=await fixture(t);let role=await findRole(db,id);const manager={...owner,is_owner:false};
 await assert.rejects(saveRoleProfile(db,manager,{...role,document_kinds:['guide'],permission_matrix:2}),{status:403});await saveRoleProfile(db,owner,{...role,document_kinds:['guide'],permission_matrix:2});role=await findRole(db,id);
 await db.prepare("UPDATE members SET role=?,home_format='brew',active_format='brew' WHERE id='peer'").bind(id).run();const viewer={id:'peer',role:id,profile:role,staff_access:true,active_format:'brew'};
 assert(canEditMaterials(viewer,'kitchen','guide'));assert(!canEditMaterials(viewer,'kitchen','checklist'));assert(!canRemoveMaterial(viewer,'kitchen','checklist'));
 const material={id:crypto.randomUUID(),title:'Учебная инструкция',area:'kitchen',kind:'guide',steps:'Синтетический текст',summary:'',ingredients:'',yield_text:''};await saveMaterial(db,viewer,material);
 await assert.rejects(saveMaterial(db,viewer,{...material,edit:true,version:1,kind:'checklist'}),{status:403});
 await db.prepare("INSERT INTO materials(id,title,area,kind,steps,workspace,version,summary,ingredients,yield_text,updated_at,sample) VALUES('checklist','Synthetic','kitchen','checklist','synthetic','brew',1,'','','',1,0)").run();await assert.rejects(saveMaterial(db,viewer,{...material,id:'checklist',edit:true,version:1}),{status:403});await assert.rejects(removeMaterial(db,viewer,{id:'checklist',version:1,kind:'guide'}),{status:403});
 await removeMaterial(db,viewer,{id:material.id,version:1});
 await saveRoleProfile(db,owner,{...role,document_kinds:null,permission_matrix:2});assert.equal((await findRole(db,id)).document_kinds,undefined);
});

for(const operation of ['owner profile','application edit','application approve'])test(`${operation} cannot assign a role archived after validation`,async t=>{
 const {ownerProfile,saveOwnerProfile}=await import('../src/server/owner-profiles.js');const {staffApplications,editApplication,decideApplication}=await import('../src/server/staff-approval.js');
 const {db,owner,id,archive}=await fixture(t);if(operation.startsWith('application'))await db.prepare("UPDATE staff_registration SET approval_status='pending' WHERE member_id='peer'").run();
 const raced={...db,batch:async statements=>{await archive();return db.batch(statements);}};
 if(operation==='owner profile'){
  const {person}=await ownerProfile({DB:db},owner,'peer');await assert.rejects(saveOwnerProfile({DB:raced},owner,{id:person.id,revision:person.revision,name:person.name,full_name:person.full_name,birth_date:person.birth_date,gender:person.gender,role:id}),{status:409});
 }else if(operation==='application edit'){
  const {applications}=await staffApplications(db,owner);await assert.rejects(editApplication(raced,owner,{id:'peer',revision:applications[0].revision,format:'fest',role:id}),{status:409});
 }else await assert.rejects(decideApplication(raced,owner,{id:'peer',status:'approved',format:'fest',role:id}),{status:409});
 assert.equal((await db.prepare("SELECT role FROM members WHERE id='peer'").first()).role,'barista');
});
test('archiving a configured built-in sous-chef preserves explicit revocations on return',async t=>{
 const {db,owner,archive}=await fixture(t);await saveRoleProfile(db,owner,{...defaultRoles.sousChef,permissions:[],permission_matrix:2});const before=await findRole(db,'sousChef');await archive('sousChef');await archive('sousChef',false);assert.deepEqual((await findRole(db,'sousChef')).permissions,before.permissions);assert.equal(before.permissions.length,0);
});
test('matrix write cannot race an archive after catalog validation',async t=>{
 const {db,owner,id,archive}=await fixture(t);let injected=false;
 const raced={...db,prepare:sql=>{const wrap=stmt=>({...stmt,bind:(...args)=>wrap(stmt.bind(...args)),run:async()=>{if(!injected&&sql.includes("SELECT ?,'payroll-matrix'")){injected=true;await archive();}return stmt.run();}});return wrap(db.prepare(sql));}};
 const rules=emptyMatrix();rules.roles.senior=id;rules.amounts['kmv.barista.bar']='100';await assert.rejects(payrollMatrix(raced,owner,{id:crypto.randomUUID(),day:week,rules},now),{status:409});assert.equal((await db.prepare("SELECT count(*) n FROM board_entries WHERE kind='payroll-matrix'").first()).n,0);
});

test('new role task assignment rechecks the role at INSERT after validation',async t=>{
 const {mutate}=await import('../src/server/team-data.js');const {db,owner,id,archive}=await fixture(t);let injected=false;
 const raced={...db,prepare:sql=>{const wrap=stmt=>({...stmt,bind:(...args)=>wrap(stmt.bind(...args)),run:async()=>{if(!injected&&sql.startsWith('INSERT OR IGNORE INTO tasks')){injected=true;await archive();}return stmt.run();}});return wrap(db.prepare(sql));}};
 await db.prepare("INSERT INTO venues(id,place,address,city,workspace) VALUES('fixture','Synthetic','','pyatigorsk','brew')").run();
 await assert.rejects(mutate('task',{branch:'fixture',id:crypto.randomUUID(),title:'Synthetic',details:'',area:'kitchen',audience:id,start_date:week,time:'12:00',repeat_mode:'once'},raced,owner),{status:409});assert.equal((await db.prepare('SELECT count(*) n FROM tasks').first()).n,0);
});
test('owner can explicitly enable document edit and deletion without granting either automatically',async t=>{
 const {db,owner,id}=await fixture(t);let profile=await findRole(db,id);await saveRoleProfile(db,owner,{...profile,permissions:[],document_kinds:['checklist'],permission_matrix:2});profile=await findRole(db,id);const viewer={id:'peer',role:id,profile,staff_access:true,active_format:'brew'};assert(!canEditMaterials(viewer,'kitchen','checklist'));assert(!canRemoveMaterial(viewer,'kitchen','checklist'));
 await saveRoleProfile(db,owner,{...profile,permissions:['kitchen-documents.manage','kitchen-documents.delete'],permission_matrix:2});viewer.profile=await findRole(db,id);assert(canEditMaterials(viewer,'kitchen','checklist'));assert(canRemoveMaterial(viewer,'kitchen','checklist'));assert(!canEditMaterials(viewer,'kitchen','guide'));assert(!canRemoveMaterial(viewer,'kitchen','guide'));
});


test('real owner API can archive and restore from Fest while staff cannot',async t=>{
 const {handleApi}=await import('../src/server/api.js');const {db,command}=await fixture(t);await db.prepare("UPDATE members SET active_format='fest',dual_access=1 WHERE id='owner'").run();
 const request=async(actor,body)=>handleApi(new Request('https://desk.test/api/role/archive',{method:'POST',headers:{'oai-authenticated-user-id':actor,'oai-authenticated-user-email':actor+'@desk.test','Content-Type':'application/json'},body:JSON.stringify(body)}),{DB:db,TEAM_OWNER_EMAIL:'owner@desk.test'});
 assert.equal((await request('peer',await command())).status,403);const archived=await request('owner',await command());assert.equal(archived.status,200,await archived.clone().text());assert.equal((await request('owner',await command(undefined,false))).status,200);
});

test('owner receives only aggregate assignment counts across formats, while manager does not',async t=>{
 const {ownerDirectory}=await import('../src/server/owner-profiles.js');const {db,owner}=await fixture(t);const result=await ownerDirectory({DB:db},owner);assert.deepEqual(result.role_counts,{barista:1,manager:1});
 const manager={...owner,is_owner:false};assert.equal((await ownerDirectory({DB:db},manager)).role_counts,undefined);
});


for(const inactiveBefore of [false,true])for(const mode of ['archived','race','allowed'])test(`undo exposes the previous week safely: before inactive=${inactiveBefore}, ${mode}`,async t=>{
 const {db,owner,id,archive}=await fixture(t);const oldDay='2026-11-28',oldNow=now-7*86400000;
 const oldRules=emptyMatrix();oldRules.roles.senior=id;oldRules.amounts['kmv.barista.bar']='100';
 const first=await payrollMatrix(db,owner,{id:crypto.randomUUID(),day:oldDay,rules:oldRules},oldNow);
 const newRules=structuredClone(oldRules);newRules.roles.senior='';
 let head=await payrollMatrix(db,owner,{id:crypto.randomUUID(),day:week,previous:first.id,rules:newRules},now);
 if(inactiveBefore){
  const undone=await payrollMatrix(db,owner,{id:crypto.randomUUID(),day:week,previous:head.id,action:'undo'},now);
  head=await payrollMatrix(db,owner,{id:crypto.randomUUID(),day:week,previous:undone.id,rules:newRules},now);
 }
 const target=JSON.parse((await db.prepare('SELECT body FROM board_entries WHERE id=?').bind(head.id).first()).body);
 if(inactiveBefore)assert.equal(target.before.active,false);else assert.equal(target.before,null);
 const count=async()=>Number((await db.prepare("SELECT count(*) n FROM board_entries WHERE kind='payroll-matrix'").first()).n);
 const beforeCount=await count(),before=await matrixForWeek(db,week);
 let working=db,injected=false;
 if(mode==='archived'){await archive();assert.equal(await findRole(db,id),null);}
 if(mode==='race')working={...db,prepare:sql=>{const wrap=stmt=>({...stmt,bind:(...args)=>wrap(stmt.bind(...args)),run:async()=>{if(!injected&&sql.includes("SELECT ?,'payroll-matrix'")){injected=true;await archive();}return stmt.run();}});return wrap(db.prepare(sql));}};
 const input={id:crypto.randomUUID(),day:week,previous:head.id,action:'undo'};
 if(mode==='allowed'){
  const saved=await payrollMatrix(working,owner,input,now);assert.equal(await count(),beforeCount+1);assert.deepEqual(await matrixForWeek(db,week),await matrixForWeek(db,oldDay));assert.equal((await matrixForWeek(db,week)).rules.roles.senior,id);assert(await findRole(db,id));assert.deepEqual(await payrollMatrix(db,owner,input,now),saved);
 }else{
  await assert.rejects(payrollMatrix(working,owner,input,now),{status:409});assert.equal(await count(),beforeCount);assert.deepEqual(await matrixForWeek(db,week),before);assert.equal(await findRole(db,id),null);if(mode==='race')assert.equal(injected,true);
 }
});
