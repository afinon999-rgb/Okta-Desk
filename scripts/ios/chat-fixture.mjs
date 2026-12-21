// Serve the built Safari test client with two synthetic employees and one real private thread.
import http from 'node:http';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {database} from '../local-db.mjs';
import {localBucket} from '../local-bucket.mjs';
import {registrationDetails,approveFixture} from '../../tests/registration-fixture.mjs';
import {handleApi} from '../../src/server/api.js';
import {nativeHosts} from './native-hosts.mjs';

const origin='http://127.0.0.1:4866', assets='http://127.0.0.1:4865';
const directory=mkdtempSync(path.join(os.tmpdir(),'okta-ios-chat-')),db=database();
const env={DB:db,BUCKET:localBucket(directory)};
process.on('exit',()=>{db.close();rmSync(directory,{recursive:true,force:true});});
for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>process.exit(0));

function identity(id){
  return new Headers({'oai-authenticated-user-id':id,'oai-authenticated-user-email':id+'@desk.test'});
}
async function seed(id,route,body){
  const headers=identity(id);
  headers.set('Content-Type','application/json');
  const res=await handleApi(new Request(origin+'/api/'+route,{method:'POST',headers,body:JSON.stringify(body)}),env);
  if(!res.ok)throw Error('Safari chat fixture: '+route+' '+res.status+' '+await res.text());
  return res.json();
}
const reader='ios-reader',peer='ios-peer',diaryLead='ios-diary-lead';
for(const [id,name] of [[reader,'Иван Тестовый'],[peer,'Мария Тестовая'],[diaryLead,'Руководитель Смены']]){
  await seed(id,'format/choose',{...registrationDetails(id+'@desk.test'),format:'brew',role:'barista'});
  await approveFixture(db,id);
  await db.prepare('UPDATE members SET name=? WHERE id=?').bind(name,id).run();
}
await db.prepare("UPDATE members SET role='barChef' WHERE id=?").bind(diaryLead).run();
const room=await seed(peer,'direct',{person_id:reader});
const message=await seed(peer,'message',{topic_id:room.id,body:'Проверка возврата из уведомления',token:crypto.randomUUID()});
const notification='/#topics/'+encodeURIComponent(room.id)+'?view=direct&message='+message.seq;

const videoRoom=await seed(diaryLead,'direct',{person_id:peer});
const fields=new FormData();
fields.set('token',randomUUID());fields.set('duration_ms','120');
fields.set('file',new Blob([readFileSync(new URL('../../tests/fixtures/blue-frame.mp4',import.meta.url))],{type:'video/mp4'}),'video-note.mp4');
const clip=await handleApi(new Request(origin+'/api/video-message?topic='+encodeURIComponent(videoRoom.id),{method:'POST',headers:identity(diaryLead),body:fields}),env);
if(!clip.ok)throw Error('Safari video fixture: '+clip.status+' '+await clip.text());
const videoLink='/?qa=video#topics/'+encodeURIComponent(videoRoom.id)+'?view=direct&message='+(await clip.json()).seq;

// Keep Safari's simultaneously open tabs on independent sessions and origins.
const homeReports=new Map();
function serveMember(port,member,destinations){
  const origin='http://127.0.0.1:'+port;
  const server=http.createServer(async(req,res)=>{
    try{
      const url=new URL(req.url,origin);
      if(req.headers.host!==new URL(origin).host||url.origin!==origin){res.writeHead(400).end();return;}
      if([4866,4868].includes(port)&&url.pathname==='/__qa_home/report'&&req.method==='POST'){
        let body='';
        for await(const chunk of req){body+=chunk;if(body.length>16000){res.writeHead(413).end();return;}}
        const data=JSON.parse(body);
        if(typeof data.documentId!=='string'||data.documentId.length>80||!Number.isInteger(data.sequence)){
          res.writeHead(400).end();return;
        }
        const previous=homeReports.get(data.documentId);
        if(!previous||data.sequence>previous.sequence)homeReports.set(data.documentId,{...data,received:Date.now()});
        if(homeReports.size>30)homeReports.delete(homeReports.keys().next().value);
        res.writeHead(204,{'Cache-Control':'no-store'}).end();return;
      }
      if([4866,4868].includes(port)&&url.pathname==='/__qa_home/native-hosts'&&req.method==='GET'){
        const hosts=await nativeHosts(process.env.OKTA_IOS_SIMULATOR_UDID);
        res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
        res.end(JSON.stringify(hosts));return;
      }
      if([4866,4868].includes(port)&&url.pathname==='/__qa_home/latest'&&req.method==='GET'){
        res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
        res.end(JSON.stringify([...homeReports.values()]));return;
      }
      if(port===4869&&req.method==='GET'&&url.pathname==='/__qa_camera_movie.mp4'){
        res.writeHead(200,{'Content-Type':'video/mp4','Cache-Control':'no-store'});
        res.end(readFileSync(new URL('../../tests/fixtures/ios-camera-note.mp4',import.meta.url)));return;
      }
      if(Object.hasOwn(destinations,url.pathname)){
        const target=new URL(destinations[url.pathname],origin);
        target.searchParams.set('fixture',randomUUID());
        res.writeHead(302,{Location:target.pathname+target.search+target.hash,'Cache-Control':'no-store'}).end();return;
      }
      let result;
      if(url.pathname.startsWith('/api/')){
        const headers=identity(member);
        for(const key of ['content-type','origin','x-okta-account','range','if-none-match'])if(req.headers[key])headers.set(key,req.headers[key]);
        const input=['GET','HEAD'].includes(req.method)?{}:{body:Readable.toWeb(req),duplex:'half'};
        result=await handleApi(new Request(url,{headers,method:req.method,...input}),env);
      }else{
        if(!['GET','HEAD'].includes(req.method)){res.writeHead(405).end();return;}
        result=await fetch(assets+url.pathname+url.search,{method:req.method,redirect:'manual'});
      }
      const responseHeaders={'Content-Type':result.headers.get('content-type')||'application/octet-stream','Cache-Control':'no-store'};
      if(url.pathname.startsWith('/api/'))for(const key of ['accept-ranges','content-range','content-length']){
        if(result.headers.has(key))responseHeaders[key]=result.headers.get(key);
      }
      res.writeHead(result.status,responseHeaders);
      if(result.body)await pipeline(Readable.fromWeb(result.body),res);else res.end();
    }catch(error){
      if(!res.headersSent)res.writeHead(500);
      if(!res.destroyed)res.end();
      if(error.code!=='ERR_STREAM_PREMATURE_CLOSE')console.error(error);
    }
  });
  server.listen(port,'127.0.0.1');
}
serveMember(4866,reader,{'/open-chat':notification,'/chat-list-control':'/?qa=normal-chat#topics?view=direct'});
serveMember(4867,diaryLead,{'/diary-control':'/?qa=diary#tasks'});
serveMember(4868,reader,{'/chat-list-control':'/?qa=normal-chat#topics?view=direct'});

serveMember(4869,peer,{'/video-control':videoLink});
