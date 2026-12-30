import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const source=readFileSync(new URL('../public/sw.js',import.meta.url),'utf8');
const flush=()=>new Promise(done=>setImmediate(done));
for(const condition of ['current','visible','gone','server-muted','read','denied','logout','replaced','other','server-read','preview','fast'])test('slow generic display '+condition,async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:0});
  const data={kind:'message',seq:7,path:'/#topics/test?region=kmv&message=7'};
  const handlers={},gate=Promise.withResolvers(),tray=[],calls=[],permission={permission:'granted'};
  let attempts=0,posted=0,visible=['visible','gone','server-muted'].includes(condition);
  const self={location:{origin:'https://synthetic.invalid'},addEventListener:(name,fn)=>handlers[name]=fn,
    registration:{
      getNotifications:async query=>tray.filter(c=>!c.closed&&(!query?.tag||query.tag===c.tag)),
      showNotification:async(title,opts)=>{
        if(++attempts===1&&condition!=='fast')await gate.promise;
        tray.push({...opts,title,closed:false,close(){this.closed=true;}});
      }
    },clients:{matchAll:async()=>visible?[{visibilityState:'visible',postMessage(){posted++;}}]:[]}};
  const fetch=async(url,request)=>{
    assert.equal(url,'/api/activity/notices');const body=JSON.parse(request.body);calls.push(body);
    if(!body.preview&&['server-read','server-muted'].includes(condition))return Response.json({keep:[],notices:[]});
    return Response.json({keep:[0],notices:[{index:0,title:'test',body:'synthetic',previewVerified:condition==='preview'}]});
  };
  runInNewContext(source,{self,URL,Date,Notification:permission,crypto,AbortController,clearTimeout,setTimeout,fetch});
  function dispatch(type,event){let job;handlers[type]({...event,waitUntil:p=>job=p});return job;}
  const push=()=>dispatch('push',{data:{json:()=>data}});
  const job=push();await flush();
  t.mock.timers.tick(4500);await job;
  if(condition==='read')await dispatch('message',{data:{kind:'okta-chat-read',room:'test',region:'kmv',seq:7}});
  if(condition==='logout')await dispatch('message',{data:{kind:'okta-push-reset'}});
  if(condition==='denied')permission.permission='denied';
  if(condition==='replaced')await push();
  if(condition==='other')await dispatch('push',{data:{json:()=>({...data,seq:8,path:'/#topics/test?region=kmv&message=8'})}});
  if(condition==='gone')visible=false;
  gate.resolve();await flush();await flush();
  assert.equal(attempts,['replaced','other'].includes(condition)?2:1);
  assert.equal(tray.at(-1).closed,!['current','visible','gone','fast'].includes(condition));
  if(attempts===2)assert.equal(tray[0].closed,false);
  assert.equal(posted,condition==='visible'?1:0);
  if(condition==='current')assert.equal(calls.at(-1).preview,false);
});
