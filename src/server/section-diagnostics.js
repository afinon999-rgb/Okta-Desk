import {ApiError,check,list,sha256} from './common.js';
import {validSectionEvent,sectionArea,pushAreas} from '../section-codes.js';

const interval=300000,hour=3600000,root='section/v1/brew/',seen=root+'ack/',counts=root+'count/';
const invalid='Проверьте технические коды.';
const windows=new WeakMap(),associations=new WeakMap();
const setting='section/profile/brew/';
const activated="SELECT MAX(CAST(substr(id,length('section/profile/brew/')+1) AS INTEGER)) AS since FROM settings WHERE id GLOB 'section/profile/brew/*'";
const enabled=async db=>!!await db.prepare(activated).first('since');
function liveLinks(db,now){
  let map=associations.get(db);
  if(!map){map=new Map();associations.set(db,map);}
  for(const [key,value] of map)if(value.until<=now)map.delete(key);
  return map;
}

// Owner opt-in is prospective only. Never store a link to a person in
// SQLite, diagnostic payloads, machine accounts or backups. Restart clears it.
export async function diagnosticProfiles(db,body,now=Date.now()){
  const keys=Object.keys(body);
  if(keys.length===1&&typeof body.incident==='string'&&/^[a-f0-9]{16}$/.test(body.incident)){
    const map=liveLinks(db,now),entry=map.get(body.incident);
    check(entry&&await enabled(db),'Связь с профилем недоступна.',404);
    const person=await db.prepare(`SELECT m.name FROM members m JOIN staff_registration r ON m.id=r.member_id
      WHERE m.id=? AND m.active_format='brew' AND r.approval_status='approved'
      AND m.id NOT LIKE 'removed:%'`).bind(entry.viewer).first();
    check(person&&map.get(body.incident)===entry&&associations.get(db)===map,'Профиль недоступен.',404);
    await db.prepare(`INSERT INTO local_auth_rates(bucket,hits,until_at,stamp) VALUES(?,1,?,'')
      ON CONFLICT(bucket) DO UPDATE SET hits=hits+1`).bind(root+'lookup/'+Math.floor(now/hour),(Math.floor(now/hour)+168)*hour).run();
    return {name:person.name};
  }
  check(keys.length===1&&['enable-after-notice','disable'].includes(body.mode),invalid);
  if(body.mode==='disable'){
    await db.prepare("DELETE FROM settings WHERE id GLOB 'section/profile/brew/*'").run();
    associations.delete(db);
  }else await db.prepare("INSERT OR IGNORE INTO settings(id) SELECT ? WHERE NOT EXISTS(SELECT 1 FROM settings WHERE id GLOB 'section/profile/brew/*')").bind(setting+now).run();
  return {enabled:await enabled(db)};
}
export async function ownerSummary(db,now=Date.now()){
  const summary=await readSections(db,now);
  const allow=await enabled(db),links=liveLinks(db,now);
  return {...summary,enabled:allow,items:summary.items.map(row=>({...row,linked:allow&&links.has(row.incident)}))};
}

// The receipt is random per batch, never per browser or person. A retry
// after a lost response must not increment the counters a second time.
export async function collectSections(db,body,viewer,assets,now=Date.now(),server=false){
  const {age,events,build,nonce}=body;
  check(Object.keys(body).length===4&&Number.isInteger(age)&&age>=0&&age<24&&
    typeof build==='string'&&/^[a-f0-9]{64}$/.test(build)&&
    typeof nonce==='string'&&/^[a-f0-9]{32}$/.test(nonce)&&
    Array.isArray(events)&&events.length>0&&events.length<=8&&events.every(row=>validSectionEvent(row)&&
      (server?row[1]==='server'&&row[6]==='server':row[1]!=='server'&&row[6]!=='server')),invalid);

  // Rate-limit authenticated senders in memory only. Persist no actor or IP.
  const slot=Math.floor(now/120000);
  let window=windows.get(db);
  if(window?.slot!==slot){window={slot,limits:new Map()};windows.set(db,window);}
  const used=window.limits.get(viewer)||0;
  check(used<4,'Слишком много попыток.',429);
  window.limits.set(viewer,used+1);

  const current=Math.floor(now/hour),period=Math.floor(now/interval)-age;
  const version=assets&&JSON.parse(assets['/desk-version.json'].text).build===build?build:'other';
  const hash=await sha256('desk-section:'+nonce);
  const incident=hash.slice(0,16);
  const prefix=counts+period+'|'+incident+'|',receipt=seen+current+'|',stamp=crypto.randomUUID();
  // Keep the receipt key stable across hour boundaries. Only the admission
  // counter is per-hour. All statements execute in one SQLite transaction.
  const token=seen+hash;
  const accept=db.prepare(`INSERT INTO local_auth_rates(bucket,hits,until_at,stamp)
    SELECT ?,1,?,? WHERE NOT EXISTS(SELECT 1 FROM local_auth_rates WHERE bucket=? AND hits>=256)
    ON CONFLICT(bucket) DO NOTHING`).bind(token,(current+25)*hour,stamp,receipt);
  const increment=(key,until)=>db.prepare(`INSERT INTO local_auth_rates(bucket,hits,until_at,stamp)
    SELECT ?,1,?,'' WHERE EXISTS(SELECT 1 FROM local_auth_rates WHERE bucket=? AND stamp=?)
    ON CONFLICT(bucket) DO UPDATE SET hits=hits+1`).bind(key,until,token,stamp);
  const map=liveLinks(db,now);
  const result=await db.batch([accept,increment(receipt,(current+1)*hour),
    ...events.map((row,index)=>increment(prefix+(8-index)+'|'+version+'|'+row.join('|'),period*interval+168*hour)),
    db.prepare(`SELECT hits,(${activated}) AS since FROM local_auth_rates WHERE bucket=?`).bind(token)]);
  check(result.at(-1).results.length===1,'Слишком много попыток.',429);
  // Do not link delayed observations predating consent, including the
  // partial slot containing the switch. Reserve a full extra slot for
  // a request crossing the boundary while in flight. Launch has no viewer.
  const since=result.at(-1).results[0].since;
  // A global exception can come from older work after another user signed
  // in. Never infer an employee from any event in that mixed batch.
  const eligible=since&&(server?now:(period-1)*interval)>=since&&!events.some(row=>['launch','runtimeError','runtimePromise'].includes(row[0]));
  if(eligible&&!events.some(row=>pushAreas.has(row[0]))&&result[0].meta.changes&&associations.get(db)===map){
    if(map.size>=1000)map.delete(map.keys().next().value);
    map.set(incident,{viewer,until:period*interval+24*hour});
  }
  return {ok:true};
}
export function purgeSections(db,now=Date.now()){
  liveLinks(db,now);
  if(windows.get(db)?.slot!==Math.floor(now/120000))windows.delete(db);
  return db.prepare('DELETE FROM local_auth_rates WHERE bucket>=? AND bucket<? AND until_at<=?')
    .bind(root,root.slice(0,-1)+'0',now).run();
}
export async function sectionSummary(db,now=Date.now()){
  // Group events within this response, never expose owner lookup keys.
  const summary=await readSections(db,now),groups=new Map();
  for(const item of summary.items){
    if(!groups.has(item.incident))groups.set(item.incident,crypto.randomUUID().replaceAll('-','').slice(0,16));
    item.incident=groups.get(item.incident);
  }
  return summary;
}
async function readSections(db,now){
  const rows=await list(db.prepare(`SELECT bucket,hits FROM local_auth_rates
    WHERE bucket>=? AND bucket<? AND until_at>? ORDER BY bucket DESC LIMIT 201`)
    .bind(counts,counts.slice(0,-1)+'0',now));
  const items=rows.slice(0,200).map(({bucket,hits})=>{
    const [period,incident,,build,area,stage,cause,status,seconds,link,surface,attempt,file,line,column,readDuring]=bucket.slice(counts.length).split('|');
    return {at:Number(period)*interval,incident,build,area,stage,cause,status:Number(status),seconds:Number(seconds),
      link,surface,attempt:Number(attempt),file:Number(file),hits,
      ...(readDuring!==undefined?{from:line,offlineDuring:Number(column),readDuring:Number(readDuring)}:
        line&&{line:Number(line),column:Number(column)})};
  });
  return {items,truncated:rows.length>200};
}

// The bundle registers its public version once, including scheduled delivery.
// Limit before any database access. A provider outage must not fill the report.
let pushBuild;
export function bindPushBuild(version){pushBuild=version;}
const pushWindows=new WeakMap(),pushSource=Symbol('chat-provider');
export async function pushFailure(db,area,cause,status,now=Date.now()){
  const period=Math.floor(now/interval),key=area+'|'+cause+'|'+status;
  let bucket=pushWindows.get(db);
  // A web fallback must not crowd out the reason the native retry failed.
  // Retain the existing Web Push budget and shared sender limit.
  if(bucket?.period!==period){bucket={period,native:new Set(),web:new Set()};pushWindows.set(db,bucket);}
  const keys=area==='pushAndroid'?bucket.native:bucket.web;
  if(keys.size>=2||keys.has(key))return;
  keys.add(key);
  const assets=pushBuild&&{'/desk-version.json':pushBuild};
  const build=pushBuild?JSON.parse(pushBuild.text).build:'0'.repeat(64);
  await collectSections(db,{age:0,nonce:crypto.randomUUID().replaceAll('-',''),build,
    events:[[area,'server',cause,status,0,'unknown','server',0,-1]]},pushSource,assets,now,true);
}

// A real server exception can be recorded even if the response never
// reaches the phone. Ignore error text, payload, headers and query strings.
export async function serverFailure(db,viewer,action,method,error,assets){
  if(viewer?.active_format!=='brew'||!viewer.staff_access||action.startsWith('support/diagnostic'))return;
  const area=sectionArea(action,method!=='GET');
  if(!area)return;
  const expected=error instanceof ApiError&&error.status>=500&&error.status<=599;
  const cause=expected?'http':/^SQLITE_BUSY|^database is locked/.test(error?.message)?'db_busy':
    /^SQLITE_FULL|^ENOSPC|^database or disk is full/.test(error?.message)?'disk_full':error instanceof TypeError?'type':error instanceof SyntaxError?'syntax':
    error instanceof ReferenceError?'reference':error instanceof RangeError?'range':'other';
  const build=assets?JSON.parse(assets['/desk-version.json'].text).build:'0'.repeat(64);
  const frame=!expected&&/\/dist\/server\/index\.js:(\d{1,7}):(\d{1,7})\b/.exec(error?.stack);
  const position=frame?[+frame[1],+frame[2]]:[];
  await collectSections(db,{age:0,nonce:crypto.randomUUID().replaceAll('-',''),build,
    events:[[area,'server',cause,expected?error.status:500,0,'unknown','server',0,-1,...position]]},viewer.id,assets,Date.now(),true);
}
