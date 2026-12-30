import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const source=readFileSync(new URL('../public/sw.js',import.meta.url),'utf8');
for(const scenario of ['slow','slow-existing','reordered','replacement','denied','reset','hang','408','409','normal'])test('renewal '+scenario,async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:0});
  let pending,created=0;const handlers={},requests=[],permission={permission:'granted'};
  const sub=(suffix,order=false)=>({toJSON:()=>{const endpoint='https://web.push.apple.com/synthetic-'+suffix,keys={auth:'fake',p256dh:'fake'};return order?{keys,endpoint}:{endpoint,keys};}});
  const old=sub('old'),fresh=sub('new');
  const self={location:{origin:'https://synthetic.invalid'},addEventListener:(name,fn)=>handlers[name]=fn,
    registration:{pushManager:{getSubscription:async()=>{
      if(scenario==='hang')return new Promise(()=>{});
      if(['slow','slow-existing','denied','reset'].includes(scenario))await new Promise(resolve=>setTimeout(resolve,scenario==='denied'||scenario==='reset'?180:650));
      return sub(scenario==='replacement'?'other':'new',scenario==='reordered');
    },subscribe(){created++;throw Error('must not create');}}}};
  const fetch=async(url,request)=>{
    requests.push({url,body:JSON.parse(request.body)});
    if(scenario==='408'&&requests.length===1)return new Response(null,{status:408});
    if(scenario==='409')return new Response(null,{status:409});
    return Response.json({enabled:true});
  };
  runInNewContext(source,{self,URL,Date,Notification:permission,AbortController,clearTimeout,setTimeout,fetch});
  handlers.pushsubscriptionchange({oldSubscription:old,newSubscription:scenario==='slow-existing'?null:fresh,waitUntil:p=>pending=p});
  const advance=async ms=>{t.mock.timers.tick(ms);await new Promise(done=>setImmediate(done));};
  await advance(0);await advance(90);
  if(scenario==='denied')permission.permission='denied';
  if(scenario==='reset')handlers.message({data:{kind:'okta-push-reset'},waitUntil(){}});
  for(let i=0;i<30;i++)await advance(100);
  await pending;
  assert.equal(created,0);
  assert.equal(requests.length,['denied','reset','replacement','hang'].includes(scenario)?0:scenario==='408'?2:1);
  for(const entry of requests)assert.deepEqual(entry,{url:'/api/push/device',body:{mode:'renew',previous:old.toJSON(),subscription:fresh.toJSON()}});
});
for(const scenario of ['clean','changed','key','denied','reset','hung create','hung release','hung check','repeat'])test('renewal cleanup '+scenario,async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:0});
  let pending,created=0,released=0,sent=0,live=null,finished=false;
  const handlers={},permission={permission:'granted'};
  const sub=(suffix,auth='old')=>({
    options:{applicationServerKey:new Uint8Array([0])},
    toJSON:()=>({endpoint:'https://web.push.apple.com/synthetic-'+suffix,keys:{auth,p256dh:'fake'}}),
    unsubscribe:async()=>{released++;if(scenario==='hung release')await new Promise(()=>{});}
  });
  const self={location:{origin:'https://synthetic.invalid'},addEventListener:(name,fn)=>handlers[name]=fn,
    registration:{pushManager:{
      getSubscription:async()=>{if(sent&&scenario==='hung check')return new Promise(()=>{});return live;},
      subscribe:async()=>{created++;if(scenario==='hung create')return new Promise(()=>{});return live=sub('fresh');}
    }}};
  const fetch=async(url,request)=>{
    sent++;
    if(scenario==='changed')live=sub('another');
    if(scenario==='key')live=sub('fresh','different');
    if(scenario==='denied')permission.permission='denied';
    if(scenario==='reset')handlers.message({data:{kind:'okta-push-reset'},waitUntil(){}});
    return new Response(null,{status:scenario==='repeat'?503:409});
  };
  runInNewContext(source,{self,URL,Date,Notification:permission,AbortController,clearTimeout,setTimeout,fetch});
  handlers.pushsubscriptionchange({oldSubscription:sub('old'),waitUntil:p=>pending=p.then(()=>finished=true)});
  for(let i=0;i<50&&!finished;i++){await new Promise(done=>setImmediate(done));t.mock.timers.tick(250);}
  await new Promise(done=>setImmediate(done));
  assert.equal(finished,true);
  await pending;
  assert.equal(created,1);
  assert.equal(sent,scenario==='hung create'?0:scenario==='repeat'?3:1);
  assert.equal(released,['clean','hung release'].includes(scenario)?1:0);
});
