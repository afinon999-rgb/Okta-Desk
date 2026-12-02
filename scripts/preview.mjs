// Managed preview adapter. Production trusts the identity supplied by Sites.
import http from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { localBucket } from './local-bucket.mjs';
import { mkdirSync,existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { database } from './local-db.mjs';
const root=fileURLToPath(new URL('..',import.meta.url));process.chdir(root);
if(!existsSync('dist/server/index.js'))await import('./build.mjs');
const {default:worker}=await import('../dist/server/index.js');
function option(name,fallback){const i=process.argv.indexOf(name);return i<0?fallback:process.argv[i+1]||fallback;}
const runtime=path.resolve(option('--runtime-dir','.sites-runtime'));
mkdirSync(runtime,{recursive:true});
const db=database(path.join(runtime,'preview.sqlite'));
const bucket=localBucket(path.join(runtime,'uploads'));
const port=Number(option('--port','4173')),host=option('--host','0.0.0.0');
const server=http.createServer(async(req,res)=>{
 try{const origin=(req.headers['x-forwarded-proto']||'http')+'://'+(req.headers['x-forwarded-host']||req.headers.host);
   const headers=new Headers(req.headers);
   for(const key of Array.from(headers.keys()))if(key.startsWith('oai-authenticated-'))headers.delete(key);
   if(process.env.DESK_PREVIEW_OWNER==='1'){
     headers.set('oai-authenticated-user-id','preview-manager');headers.set('oai-authenticated-user-email','manager@coffee.test');
     headers.set('oai-authenticated-user-full-name',encodeURIComponent('Руководитель'));headers.set('oai-authenticated-user-full-name-encoding','percent-encoded-utf-8');
   }
   // The preview relay rewrites the host and may also rewrite the origin.
   if(headers.get('Origin'))headers.set('Origin',origin);
   const method=req.method||'GET',body=method==='GET'||method==='HEAD'?undefined:Readable.toWeb(req);
   const r=await worker.fetch(new Request(new URL(req.url,origin),{method,headers,body,...(body?{duplex:'half'}:{})}),{DB:db,BUCKET:bucket,TEAM_OWNER_EMAIL:'manager@coffee.test'});
   res.writeHead(r.status,Object.fromEntries(r.headers));if(r.body)await pipeline(Readable.fromWeb(r.body),res);else res.end();
 }catch(e){
   if(e.code!=='ERR_STREAM_PREMATURE_CLOSE')console.error(e.message);
   if(res.destroyed)return;
   if(res.headersSent){res.destroy();return;}
   res.writeHead(500);res.end('Preview failed');
 }
});
server.listen(port,host,()=>console.log('Preview listening on '+host+':'+server.address().port));
