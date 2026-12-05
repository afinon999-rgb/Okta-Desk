import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {cafeDay,dayDelta,taskUnix} from '../src/shared.js';
import {scheduleRefresh,refreshConfiguredSchedule,domodedovoSource} from '../src/server/schedule-refresh.js';
import {projectionStatus,projectionWindow,publishProjection} from '../src/server/schedule-projection.js';

const origin='https://desk.test',route='/api/schedule/refresh';
const upstream='https://docs.google.com/spreadsheets/d/SYNTHETIC_DOCUMENT_FOR_TESTS/edit?usp=sharing';
const req=(options={},suffix='')=>new Request(origin+route+suffix,{method:'POST',...options});
function fixture(t){
  const env={DB:database(),OKTA_OWNER_SCHEDULE_URL:upstream};
  t.after(()=>env.DB.close());return env;
}
async function empty(response,status){
  assert.equal(response.status,status);
  assert.equal(await response.text(),'');
  assert.equal(response.headers.get('Cache-Control'),'no-store');
}
test('a plain wake-up accepts no parameters, input, method override, or cross-site form',async t=>{
  const env=fixture(t);
  const network=t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected outbound access');});
  await empty(await scheduleRefresh(req({method:'GET'}),env),405);
  await empty(await scheduleRefresh(req({method:'PUT'}),env),405);
  await empty(await scheduleRefresh(req({body:'{"rows":[],"source":"private"}'}),env),400);
  const brokenBody=new ReadableStream({start(controller){controller.error(Error('discard the underlying transport detail'));}});
  await empty(await scheduleRefresh(req({body:brokenBody,duplex:'half'}),env),400);
  await empty(await scheduleRefresh(req({},'?source=wrong'),env),400);
  await empty(await scheduleRefresh(req({headers:{Origin:'https://elsewhere.test'}}),env),403);
  await empty(await scheduleRefresh(req({headers:{'Sec-Fetch-Site':'cross-site'}}),env),403);
  assert.equal(await env.DB.prepare('SELECT id FROM schedule_refresh_job').first(),null);
  await empty(await scheduleRefresh(req(),env),204);
  await empty(await scheduleRefresh(req(),env),204);
  assert.equal(await env.DB.prepare('SELECT id FROM schedule_refresh_job').first(),null);
  for(const bad of [undefined,'https://googleusercontent.com/a','http://docs.google.com/spreadsheets/d/SYNTHETIC_DOCUMENT_FOR_TESTS/edit','https://viewer:password@docs.google.com/spreadsheets/d/SYNTHETIC_DOCUMENT_FOR_TESTS/edit']){
    await env.DB.prepare('UPDATE schedule_refresh_job SET retry_after=0').run();
    await empty(await refreshConfiguredSchedule({...env,OKTA_OWNER_SCHEDULE_URL:bad}),503);
  }
  assert.equal(network.mock.callCount(),0);
  assert.equal(await env.DB.prepare('SELECT id FROM schedule_staff_export_meta').first(),null);
});
test('overlapping triggers fetch once, only follow Google Sheets export redirects, and retain latest good rows on failures and cooldowns',async t=>{
  const env=fixture(t),db=env.DB;
  const rows=[{day:projectionWindow().from,branch:'kirova',area:'bar',code:'У',name:'Тестовый Сотрудник'}];
  const before=await publishProjection(db,{expectedRevision:0,rows});
  let notifyStarted,releaseNetwork;
  const started=new Promise(resolve=>{notifyStarted=resolve;}),release=new Promise(resolve=>{releaseNetwork=resolve;});
  const googleHost='https://doc-01-2c-sheets.googleusercontent.com/export/local-handoff',calls=[];
  const network=t.mock.method(globalThis,'fetch',async(url,options)=>{
    calls.push(url);assert.equal(options.method,'GET');assert.equal(options.redirect,'manual');
    assert.equal(options.credentials,'omit');assert.equal(options.headers,undefined);
    if(calls.length===1){
      notifyStarted();await release;
      return new Response(null,{status:307,headers:{Location:googleHost}});
    }
    return new Response(null,{status:302,headers:{Location:'https://accounts.google.com/signin'}});
  });
  const pending=refreshConfiguredSchedule(env);
  await started;await empty(await refreshConfiguredSchedule(env),202);assert.equal(calls.length,1);
  releaseNetwork();await empty(await pending,503);assert.deepEqual(calls,[
    'https://docs.google.com/spreadsheets/d/SYNTHETIC_DOCUMENT_FOR_TESTS/export?format=xlsx',googleHost]);
  await empty(await refreshConfiguredSchedule(env),503);assert.equal(calls.length,2);
  assert.deepEqual(await projectionStatus(db),before);
  const row=await db.prepare('SELECT status,token FROM schedule_refresh_job WHERE id=1').first();
  assert.equal(row.token,'');assert.equal(row.status,'failed');

  const failures=[
    ()=>new Response('sign in',{status:200}),
    ()=>new Response(null,{status:403}),
    ()=>new Response(new Uint8Array(4),{headers:{'Content-Length':'5242881'}}),
    ()=>new Response(new Uint8Array(5242881)),
    ()=>new Response(new Uint8Array([80,75,3,4,0,0])),
    ()=>new Response(null,{status:302,headers:{Location:'https://doc-01-2c-sheets.googleusercontent.com.bad.test/export/x'}}),
    ()=>new Response(null,{status:302,headers:{Location:'https://docs.google.com/spreadsheets/d/OTHER_DOCUMENT/export?format=xlsx'}})
  ];
  for(const fake of failures){
    await db.prepare('UPDATE schedule_refresh_job SET retry_after=0').run();network.mock.mockImplementation(fake);
    const count=network.mock.callCount();
    await empty(await refreshConfiguredSchedule(env),503);assert.equal(network.mock.callCount(),count+1);
    assert.deepEqual(await projectionStatus(db),before);
  }
  assert.equal(await db.prepare('SELECT id FROM members LIMIT 1').first(),null);
  assert.equal(await db.prepare('SELECT member_id FROM schedule_assignments LIMIT 1').first(),null);
});
test('a worker pull publishes only reviewed columns and verifies the staff export, unchanged pulls are idempotent',async t=>{
  const {makeRosterWorkbook}=await import('./fixtures/roster-xlsx.mjs');
  const env=fixture(t),db=env.DB;
  const day=projectionWindow().from,bytes=makeRosterWorkbook(day);
  let calls=0;
  t.mock.method(globalThis,'fetch',async(url)=>{
    calls++;
    assert.equal(new URL(url).origin,'https://docs.google.com');
    return new Response(bytes,{headers:{'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}});
  });
  await empty(await refreshConfiguredSchedule(env),204);
  const source=await projectionStatus(db);
  assert.equal(source.count,3);
  assert.equal(source.revision,1);
  const meta=()=>db.prepare('SELECT revision,digest,row_count FROM schedule_staff_export_meta WHERE id=1').first();
  const clean=await meta();assert.equal(clean.row_count,3);
  const exported=await db.prepare('SELECT day,area,branch,code,name,source FROM schedule_staff_export').all();
  for(const row of exported.results){
    assert.equal(row.name,'Участник А');assert.equal(row.source,'google');assert.equal(row.day,day);
  }
  await empty(await refreshConfiguredSchedule(env),204);assert.equal(calls,1);
  await db.prepare('UPDATE schedule_refresh_job SET retry_after=0').run();
  await empty(await refreshConfiguredSchedule(env),204);assert.equal(calls,2);
  assert.deepEqual(await projectionStatus(db),source);assert.deepEqual(await meta(),clean);
  assert.equal(await db.prepare('SELECT member_id FROM schedule_assignments LIMIT 1').first(),null);
});
test('an outage after Moscow midnight ages the verified staff copy, preserves valid shifts and never rewrites the source',async t=>{
  const {refreshStaffScheduleExport}=await import('../src/server/schedule-staff-export.js');
  const env=fixture(t),db=env.DB;
  const yesterday=dayDelta(cafeDay(),1),today=dayDelta(yesterday,1);
  let clock=taskUnix(today,'00:00')-1000;
  t.mock.method(Date,'now',()=>clock);
  t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:503}));
  const base={branch:'kirova',area:'bar',code:'У'};
  const source=await publishProjection(db,{expectedRevision:0,rows:[
    {...base,day:yesterday,name:'Вчерашняя Смена'},
    {...base,day:today,name:'Сегодняшняя Смена'}]});
  await refreshStaffScheduleExport(db,clock);
  const names=async()=>(await db.prepare('SELECT name FROM schedule_staff_export ORDER BY day').all()).results.map(x=>x.name);
  await empty(await refreshConfiguredSchedule(env),503);
  assert.deepEqual(await names(),['Вчерашняя Смена','Сегодняшняя Смена']);
  clock+=2000;
  await empty(await refreshConfiguredSchedule(env),503);
  assert.deepEqual(await names(),['Сегодняшняя Смена']);
  assert.equal(await db.prepare('SELECT first_day FROM schedule_staff_export_meta WHERE id=1').first('first_day'),today);
  assert.deepEqual(await projectionStatus(db),source);
  clock+=24*3600000;
  await empty(await refreshConfiguredSchedule(env),503);
  assert.deepEqual(await names(),[]);
  assert.equal(await db.prepare('SELECT row_count FROM schedule_staff_export_meta WHERE id=1').first('row_count'),0);
  assert.deepEqual(await projectionStatus(db),source);
});

test('all three sheets refresh together and retain standalone kitchen rows without assigning them to a venue export',async t=>{
  const {makeRosterWorkbook}=await import('./fixtures/roster-xlsx.mjs');
  const {publishedSchedule}=await import('../src/server/schedule-projection.js');
  const env=fixture(t),db=env.DB,day=projectionWindow().from,viewer={staff_access:true,active_format:'brew',role:'manager'};
  const build=(a,b,c)=>makeRosterWorkbook(day,{bar:{staff:[['Бариста А',[a],1]]},ess:{staff:[['Бариста Б',[b],2]]},
    kitchen:{staff:[['Повар А',[c],2],['Повар А',[1],2],['Повар Б',[1],1],['Повар В',[1],3],['Повар Г',[1],4],['Повар Д',[1],5]]}});
  let bytes=build('У','В','0,5');
  t.mock.method(globalThis,'fetch',async()=>new Response(bytes));
  const read=async sheet=>(await publishedSchedule(db,viewer,{sheet,day})).rows;
  await empty(await refreshConfiguredSchedule(env),204);
  assert.deepEqual((await read('kitchen')).filter(x=>x.branch==='essentuki').map(x=>x.line),[4,5]);
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM schedule_staff_export').first('n'),7);
  assert.deepEqual((await db.prepare("SELECT name FROM schedule_staff_export WHERE branch='essentuki' AND area='kitchen' ORDER BY name").all()).results.map(row=>row.name),['Повар А (строка 4)','Повар А (строка 5)']);
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM schedule_staff_export WHERE branch='internal:prep-kitchen' AND source='google'").first('n'),1);
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM venues WHERE id='internal:prep-kitchen' AND tasks_only=0").first('n'),0);
  assert.equal(await db.prepare("SELECT count(*) AS n FROM schedule_staff_export WHERE branch='kitchen_unassigned'").first('n'),0);
  bytes=build('В','У','1');
  await db.prepare('UPDATE schedule_refresh_job SET retry_after=0').run();
  await empty(await refreshConfiguredSchedule(env),204);
  assert.equal((await read('pyatigorsk'))[0].code,'В');
  assert.equal((await read('essentuki'))[0].code,'У');
  assert.equal((await read('kitchen')).find(x=>x.line===4).code,'1');
  assert.equal((await projectionStatus(db)).revision,2);
});


test('historical workbook cells enter both private schedules only after an explicit refresh',async t=>{
  const {makeRosterWorkbook}=await import('./fixtures/roster-xlsx.mjs');
  const {publishedSchedule}=await import('../src/server/schedule-projection.js');
  const env=fixture(t),day=cafeDay(),first=dayDelta(day,-14);
  const viewer={staff_access:true,active_format:'brew',role:'manager'};
  let reads=0;
  t.mock.method(globalThis,'fetch',async()=>{reads++;return new Response(makeRosterWorkbook(first));});
  const read=sheet=>publishedSchedule(env.DB,viewer,{sheet,day,period:'around'});
  assert.deepEqual((await read('kitchen')).rows,[]);
  assert.deepEqual((await read('bar')).rows,[]);
  assert.equal(reads,0);
  await empty(await refreshConfiguredSchedule(env),204);
  for(const sheet of ['kitchen','bar']){
    const schedule=await read(sheet);
    assert.equal(schedule.week.dates[0],first);
    assert.ok(schedule.rows.length>0&&schedule.rows.every(row=>row.day===first&&row.area===sheet));
  }
  assert.equal(reads,1);
  assert.equal(await env.DB.prepare('SELECT COUNT(*) AS n FROM schedule_staff_export').first('n'),0);
});

test('both regional sources commit together and an outage preserves both schedules',async t=>{
  const env=fixture(t),db=env.DB;
  const {makeRosterWorkbook}=await import('./fixtures/roster-xlsx.mjs');
  const sunday='2026-12-06';t.mock.method(Date,'now',()=>Date.parse(sunday+'T09:00:00Z'));
  const regional='https://docs.google.com/spreadsheets/d/SYNTHETIC_DOMODEDOVO_TEST/edit';
  const owner={id:'owner',staff_access:true,active_format:'brew',is_owner:true};
  await db.batch([db.prepare("INSERT INTO members(id,name,role,joined_at) VALUES('owner','Учебный владелец','manager',1)"),
    db.prepare("INSERT INTO settings(id) VALUES('owner/owner')")]);
  assert.deepEqual(await domodedovoSource(db,owner),{url:'',version:0});
  assert.equal((await domodedovoSource(db,owner,{url:regional,version:0})).version,1);
  assert.equal((await domodedovoSource(db,owner,{url:regional,version:0})).version,1);
  await assert.rejects(domodedovoSource(db,owner,{url:regional.replace('TEST','OTHER'),version:0}),{status:409});
  await assert.rejects(domodedovoSource(db,{...owner,is_owner:false}),{status:403});
  const book=makeRosterWorkbook(sunday);
  let regionOnline=true;
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.includes('SYNTHETIC_DOMODEDOVO_TEST')&&!regionOnline)return new Response(null,{status:503});
    return new Response(book);
  });
  await empty(await refreshConfiguredSchedule(env),204);
  const stored=()=>db.prepare('SELECT revision,digest,rosters FROM schedule_publication WHERE id=1').first();
  const first=await stored(),entries=JSON.parse(first.rosters);
  assert.deepEqual(entries.yam[sunday].map(x=>x.area).sort(),['bar','kitchen']);
  assert(Object.hasOwn(entries,'oktyabrya'));assert(Object.hasOwn(entries,'essentuki'));
  regionOnline=false;await db.prepare('UPDATE schedule_refresh_job SET retry_after=0').run();
  await empty(await refreshConfiguredSchedule(env),503);assert.deepEqual(await stored(),first);
});
