import {check,requestBodyIsEmpty} from './common.js';
import {cafeDay,dayDelta,taskUnix} from '../shared.js';
import {googleSheetUrl} from './workspaces.js';
import {parseRosterProjection} from './roster-xlsx.js';
import {projectionStatus,rosterWindow,publishProjection} from './schedule-projection.js';
import {refreshStaffScheduleExport} from './schedule-staff-export.js';

const maxBytes=5*1024*1024,timeoutMs=18000;
const leaseMs=120000,successCooldown=5000,failureCooldown=15000;
const fail=()=>{throw new Error('Schedule source unavailable');};
function retryAt(delay){
  const now=Date.now(),midnight=taskUnix(dayDelta(cafeDay(now),1),'00:00');
  return Math.min(now+delay,midnight);
}
function sourceExport(value){
  if(!value)fail();
  const url=new URL(value);
  const match=/^\/spreadsheets\/d\/([A-Za-z0-9_-]{12,180})(?:\/|$)/.exec(url.pathname);
  if(url.origin!=='https://docs.google.com'||url.username||url.password||!match)fail();
  const endpoint=new URL('/spreadsheets/d/'+match[1]+'/export','https://docs.google.com');
  endpoint.searchParams.set('format','xlsx');
  const resourceKey=url.searchParams.get('resourcekey');
  if(resourceKey){
    if(!/^[A-Za-z0-9_-]{1,180}$/.test(resourceKey))fail();
    endpoint.searchParams.set('resourcekey',resourceKey);
  }
  return endpoint;
}
const sourceFilter="id='schedule-source:brew:yam' AND kind='schedule-source' AND workspace='brew' AND status='ready'";
const regionalSource=`SELECT json_extract(body,'$.url') url,json_extract(body,'$.version') version FROM board_entries WHERE ${sourceFilter}`;
export async function domodedovoSource(db,viewer,input){
  check(viewer.staff_access&&viewer.active_format==='brew'&&viewer.is_owner,'Источник графика подключает владелец.',403);
  const read=db.prepare(regionalSource);
  if(!input)return await read.first()||{url:'',version:0};
  const url=googleSheetUrl(input.url);
  check(url&&url.length<=1500,'Укажите ссылку на исходную Google Таблицу.');
  try{sourceExport(url);}catch{check(false,'Укажите ссылку на исходную Google Таблицу.');}
  const version=input.version;
  check(Number.isSafeInteger(version)&&version>=0,'Обновите настройки источника.');
  const [write,,current]=await db.batch([
    db.prepare(`INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace)
      SELECT 'schedule-source:brew:yam','schedule-source','','yam','','',json_object('url',?,'version',1),?,?, 'ready','','brew'
      WHERE EXISTS(SELECT 1 FROM settings WHERE id='owner/'||?) AND
        (?=0 OR EXISTS(SELECT 1 FROM (${regionalSource}) current WHERE current.version=?))
      ON CONFLICT(id) DO UPDATE SET body=json_set(excluded.body,'$.version',json_extract(board_entries.body,'$.version')+1),
        author=excluded.author,created_at=excluded.created_at WHERE ${sourceFilter} AND json_extract(board_entries.body,'$.version')=?`)
      .bind(url,viewer.id,Date.now(),viewer.id,version,version,version),
    db.prepare("UPDATE schedule_refresh_job SET token='',lease_until=0,retry_after=0 WHERE id=1 AND changes()=1"),
    read
  ]);
  const saved=current.results[0];
  check(write.meta.changes||saved?.url===url&&saved.version===version+1,'Источник изменился. Откройте настройки заново.',409);
  return saved;
}
function allowedRedirect(url,source){
  if(url.protocol!=='https:'||url.username||url.password||url.port)return false;
  if(url.origin===source.origin)return url.pathname===source.pathname&&url.searchParams.get('format')==='xlsx';
  return /^doc(?:-[a-z0-9]+)+-sheets\.googleusercontent\.com$/.test(url.hostname)&&url.pathname.startsWith('/export/');
}
async function readWorkbook(source,fetcher){
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{
    let url=source;
    for(let i=0;i<4;i++){
      const response=await fetcher(url.href,{method:'GET',redirect:'manual',credentials:'omit',signal:controller.signal});
      if([301,302,303,307,308].includes(response.status)){
        await response.body?.cancel();
        const location=response.headers.get('Location');
        if(!location)fail();
        url=new URL(location,url);
        if(!allowedRedirect(url,source))fail();
        continue;
      }
      if(response.status!==200||Number(response.headers.get('Content-Length'))>maxBytes||!response.body){
        await response.body?.cancel();fail();
      }
      const reader=response.body.getReader(),bytes=new Uint8Array(maxBytes);
      let size=0;
      try{
        while(true){
          const {value,done}=await reader.read();
          if(done)break;
          if(value.byteLength>maxBytes-size){await reader.cancel();fail();}
          bytes.set(value,size);size+=value.byteLength;
        }
      }finally{reader.releaseLock();}
      if(size<4)fail();
      if(bytes[0]!==0x50||bytes[1]!==0x4b||bytes[2]!==3||bytes[3]!==4)fail();
      return bytes.subarray(0,size);
    }
    fail();
  }finally{clearTimeout(timer);}
}
function reply(status){
  const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
  if(status===405)headers.Allow='POST';
  return new Response(null,{status,headers});
}

// Earlier servers call this hourly for maintenance. Google reads require a staff click.
export async function scheduleRefresh(request){
  if(request.method!=='POST')return reply(405);
  const url=new URL(request.url),origin=request.headers.get('Origin');
  if((origin&&origin!==url.origin)||request.headers.get('Sec-Fetch-Site')==='cross-site')return reply(403);
  if(url.search||!(await requestBodyIsEmpty(request)))return reply(400);
  return reply(204);
}

export async function refreshConfiguredSchedule(env){
  let token,published=false;
  try{
    const begin=Date.now(),lease=crypto.randomUUID();
    const recent=await env.DB.prepare('SELECT status FROM schedule_refresh_job WHERE id=1 AND (lease_until>? OR retry_after>?)')
      .bind(begin,begin).first('status');
    if(recent)return reply(recent==='failed'?503:recent==='running'?202:204);
    const started=await env.DB.prepare(`INSERT INTO schedule_refresh_job(id,token,status,lease_until,retry_after)
      VALUES(1,?,'running',?,0) ON CONFLICT(id) DO UPDATE SET
      token=excluded.token,status='running',lease_until=excluded.lease_until,retry_after=0
      WHERE schedule_refresh_job.lease_until<=? AND schedule_refresh_job.retry_after<=?`)
      .bind(lease,begin+leaseMs,begin,begin).run();
    if(!started.meta.changes){
      const previous=await env.DB.prepare('SELECT status FROM schedule_refresh_job WHERE id=1').first('status');
      return reply(previous==='failed'?503:previous==='running'?202:204);
    }
    token=lease;
    const {from,toExclusive}=rosterWindow(begin);
    const previous=await projectionStatus(env.DB,begin);
    const extra=await env.DB.prepare(regionalSource).first('url');
    const sources=[[env.OKTA_OWNER_SCHEDULE_URL,null],...(extra?[[extra,'yam']]:[])];
    const rows=[],review=[];
    for(const [url,branch] of sources){
      const bytes=await readWorkbook(sourceExport(url),fetch);
      const parsed=parseRosterProjection(bytes,from,toExclusive,branch);
      if(!parsed.rows.length)fail();
      rows.push(...parsed.rows);review.push(...parsed.diagnostics.review);
    }
    const commit=Date.now();
    if(rosterWindow(commit).from!==from || commit>=begin+leaseMs)fail();
    await publishProjection(env.DB,{expectedRevision:previous.revision,rows},commit,{refreshLease:lease,review});
    published=true;
    await refreshStaffScheduleExport(env.DB,commit,{refreshLease:lease});
    const complete=await env.DB.prepare(`UPDATE schedule_refresh_job SET token='',status='ready',lease_until=0,retry_after=?
      WHERE id=1 AND token=?`).bind(retryAt(successCooldown),token).run();
    return reply(complete.meta.changes?204:202);
  }catch{
    if(token){
      // Advance the staff-facing window during an outage using only a previously
      // verified publication. Leave the source publication and assignments intact.
      if(!published){
        try{await refreshStaffScheduleExport(env.DB,Date.now(),{lastKnown:true,refreshLease:token});}catch{}
      }
      try{await env.DB.prepare(`UPDATE schedule_refresh_job SET token='',status='failed',lease_until=0,retry_after=?
        WHERE id=1 AND token=?`).bind(retryAt(failureCooldown),token).run();}catch{}
    }
    // Do not reveal Google IDs, employee data, parser diagnostics, or remote response text.
    return reply(503);
  }
}
