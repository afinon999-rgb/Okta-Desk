// Email-login host for a single Linux instance behind the site's HTTPS reverse proxy.
import http from 'node:http';
import path from 'node:path';
import {readFile, writeFile} from 'node:fs/promises';
import {s3Bucket} from '../../dist/reg-ru/s3.mjs';
import {expireInvoices} from './retention.mjs';
import {isIP} from 'node:net';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {database} from '../../scripts/local-db.mjs';
import {localBucket} from '../../scripts/local-bucket.mjs';
import worker from '../../dist/server/index.js';

process.umask(0o077);
const source=process.env, origin=new URL(source.OKTA_PUBLIC_ORIGIN);
if(origin.protocol!=='https:' || origin.origin!==source.OKTA_PUBLIC_ORIGIN)throw Error('OKTA_PUBLIC_ORIGIN requires a plain HTTPS origin');
const state=source.OKTA_DATA_DIR, owner=source.TEAM_OWNER_EMAIL?.trim().toLowerCase();
if(!state || !path.isAbsolute(state) || !owner)throw Error('Set OKTA_DATA_DIR and TEAM_OWNER_EMAIL');
const port=Number(source.PORT||4186);
if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid loopback port');
const fresh=(await readFile(path.join(state,'restore-complete'),'utf8')).trim()==='fresh';
const db=database(path.join(state,'desk.sqlite'));
const activeOwner=await db.prepare(`SELECT 1 AS active FROM local_accounts a JOIN staff_registration r ON r.member_id=a.member_id
  JOIN settings s ON s.id='owner/'||a.member_id WHERE lower(a.email)=? AND r.approval_status='approved'`).bind(owner).first();
if(!activeOwner){db.close();throw Error('The restored database needs an approved owner with email login');}
const backendRecord=path.join(state,'storage-backend.json');
const previous=await readFile(backendRecord,'utf8').catch(error=>{
  if(error.code==='ENOENT')return '';
  throw error;
});
const usingS3=fresh || Boolean(previous) || Object.keys(source).some(key=>key.startsWith('OKTA_S3_'));
const bucket=usingS3?s3Bucket(source):localBucket(path.join(state,'objects'));
if(usingS3){
  const identity=JSON.stringify([source.OKTA_S3_ENDPOINT,source.OKTA_S3_REGION,source.OKTA_S3_BUCKET]);
  if(previous && previous!==identity)throw Error('The configured S3 bucket differs from the one recorded for this database');
  if(!previous && !fresh && await db.prepare(`SELECT EXISTS(SELECT 1 FROM board_uploads WHERE object_key IS NOT NULL)
    OR EXISTS(SELECT 1 FROM chat_files) OR EXISTS(SELECT 1 FROM direct_voice_notes)
    OR EXISTS(SELECT 1 FROM support_reports WHERE object_key IS NOT NULL) AS local_objects`).first('local_objects')){
    throw Error('Migrate restored local attachments before switching an existing database to S3');
  }
  await bucket.verify();
  if(!previous)await writeFile(backendRecord,identity,{flag:'wx',mode:0o600});
}
const env={OKTA_PUBLIC_ORIGIN:origin.origin,DB:db,BUCKET:bucket,TEAM_OWNER_EMAIL:owner};
for(const name of ['TEAM_VERIFICATION_INBOX','OKTA_PUSH_PUBLIC_KEY','OKTA_PUSH_PRIVATE_KEY','OKTA_OWNER_SCHEDULE_URL','OKTA_STAFF_SCHEDULE_URL','OKTA_SCHEDULE_IMPORT_KEY']){
  if(source[name])env[name]=source[name];
}
const background=new Set();
const context={waitUntil(promise){
  const pending=Promise.resolve(promise).catch(()=>console.error('Background request failed')).finally(()=>background.delete(pending));
  background.add(pending);
}};
const htmlRoutes=new Set(['/','/index.html','/register','/register/','/recover','/recover/']);
const server=http.createServer(async(incoming,outgoing)=>{
  try{
    const rawPath=incoming.url||'/';
    if(incoming.headers.host!==origin.host || !rawPath.startsWith('/') || rawPath.startsWith('//')){
      outgoing.writeHead(400).end();return;
    }
    const url=new URL(rawPath,origin);
    if(url.origin!==origin.origin){outgoing.writeHead(400).end();return;}
    if(url.pathname==='/signin-with-chatgpt' || url.pathname==='/signout-with-chatgpt'){
      outgoing.writeHead(303,{location:'/', 'cache-control':'no-store'}).end();return;
    }
    const headers=new Headers(incoming.headers);
    for(const key of [...headers.keys()]){
      if(key.startsWith('oai-')||key.startsWith('x-forwarded-')||key.startsWith('cf-')||key==='forwarded'||key==='x-okta-proxy-ip')headers.delete(key);
    }
    const peer=incoming.headers['x-okta-proxy-ip'];
    headers.set('CF-Connecting-IP',typeof peer==='string'&&isIP(peer)?peer:incoming.socket.remoteAddress);
    const html=htmlRoutes.has(url.pathname);
    if(html)headers.delete('If-None-Match');
    const method=incoming.method||'GET';
    const body=method==='GET'||method==='HEAD'?undefined:Readable.toWeb(incoming);
    const result=await worker.fetch(new Request(url,{method,headers,...(body?{body,duplex:'half'}:{})}),env,context);
    const responseHeaders=Object.fromEntries(result.headers);
    const cookies=result.headers.getSetCookie();
    if(cookies.length)responseHeaders['set-cookie']=cookies;
    if(html&&result.status===200){
      delete responseHeaders.etag;delete responseHeaders['content-length'];responseHeaders['cache-control']='no-store';
      outgoing.writeHead(result.status,responseHeaders);
      outgoing.end(method==='HEAD'?undefined:(await result.text()).replace('<html ','<html data-desk-email-only '));
      return;
    }
    outgoing.writeHead(result.status,responseHeaders);
    if(result.body)await pipeline(Readable.fromWeb(result.body),outgoing);else outgoing.end();
  }catch(error){
    if(!outgoing.headersSent)outgoing.writeHead(500,{'cache-control':'no-store'});
    if(!outgoing.destroyed)outgoing.end();
    if(error.code!=='ERR_STREAM_PREMATURE_CLOSE')console.error('Request could not be completed');
  }
});
server.listen(port,'127.0.0.1',()=>{console.log('Okta-Desk listening on loopback port '+port);maintain();});
let invoiceJob, nextScheduleCheck=0;
function maintain() {
  context.waitUntil(worker.scheduled(null,env,context));
  if (usingS3 && !invoiceJob) {
    invoiceJob = expireInvoices(env).finally(()=>{ invoiceJob=undefined; });
    context.waitUntil(invoiceJob);
  }
  if (env.OKTA_OWNER_SCHEDULE_URL && Date.now()>=nextScheduleCheck) {
    nextScheduleCheck=Date.now()+60*60000;
    const req=new Request(new URL('/api/schedule/refresh',origin),{method:'POST'});
    context.waitUntil(worker.fetch(req,env,context).then(async result=>{
      await result.body?.cancel();
      if(result.status>=500){nextScheduleCheck=Date.now()+5*60000;throw Error('Schedule refresh failed');}
    }));
  }
}
const tick=setInterval(maintain,60000);tick.unref();
const stop=()=>{clearInterval(tick);server.close(async()=>{await Promise.allSettled([...background]);db.close();});};
process.once('SIGTERM',stop);process.once('SIGINT',stop);
