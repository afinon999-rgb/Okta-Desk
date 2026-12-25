import test from 'node:test';import assert from 'node:assert/strict';import {runInNewContext} from 'node:vm';import {readFileSync} from 'node:fs';
const source=readFileSync('public/sw.js','utf8'),alert={kind:'message',seq:7,path:'/#topics/test?region=kmv&message=7',preview:{text:'DO_NOT_TRUST'}};
async function experiment(name,{delay=0,old=0,per=0,allowed=true,status=200,second=status,failFirst=false,worker=source,permission='granted',retryAfter=null,verified=true,offline=false,subscription='unavailable'}={}){
 const shown=[],requests=[],events={},pending=new Map();let now=0,index=0;
 const setTimeout=(call,ms)=>{const id=++index;pending.set(id,{call,at:now+ms});return id;};
 const clearTimeout=id=>pending.delete(id);
 const self={location:{origin:'https://desk.test'},addEventListener:(name,fn)=>events[name]=fn,
   registration:{
     getNotifications:async()=>Array.from({length:old},(_,i)=>({data:{kind:'okta-chat',room:'test',seq:i+8},close(){}})),
     showNotification:async(title,props)=>shown.push({at:now,authorized:props?.body==='CURRENT_ONLY',stale:props?.body==='DO_NOT_TRUST'})},
   clients:{matchAll:async()=>[]}};
 if(subscription==='slow')self.registration.pushManager={getSubscription:()=>new Promise(()=>{})};
 if(subscription==='empty')self.registration.pushManager={getSubscription:async()=>null};
 const simulated=async(url,request)=>{
   const body=JSON.parse(request.body),n=body.events?.length||body.notifications?.length||1;
   const call={at:now,n,body};requests.push(call);const first=requests.length===1;
   await new Promise((ok,fail)=>{
    const task=setTimeout(()=>(offline||first&&failFirst)?fail(Error('offline')):ok(),delay+n*per);
    request.signal?.addEventListener('abort',()=>{clearTimeout(task);call.cancelled=now;fail(Error('aborted'));},{once:true});
   });
   return {ok:(first?status:second)===200,status:first?status:second,headers:{get:()=>retryAfter},json:async()=>allowed?{keep:Array.from({length:n},(_,i)=>i),notices:[{index:0,title:'Authorized now',body:'CURRENT_ONLY',previewVerified:verified}]}:{keep:[],notices:[]}};
 };
 runInNewContext(worker,{self,fetch:simulated,crypto:globalThis.crypto,URL,AbortController,Notification:{permission},setTimeout,clearTimeout,Date:class extends Date{static now(){return now;}}});
 let finished=false;events.push({data:{json:()=>alert},waitUntil:result=>result.then(()=>{finished=true;})});
 for(let k=0;k<200&&!finished;k++){
   await new Promise(resolve=>setImmediate(resolve));if(finished)break;
   const pair=[...pending].sort((a,b)=>a[1].at-b[1].at)[0];if(pair){pending.delete(pair[0]);now=pair[1].at;pair[1].call();}
 }
 if(!finished)throw Error('Unresolved worker');return {shown,requests,ms:now};
}

for(const delay of [2600,4200])test('current chat accepts a single successful '+delay+'ms check within 4500ms',async()=>{const r=await experiment('slow',{delay});assert.equal(r.shown.filter(n=>n.authorized).length,1);assert.equal(r.requests.length,1);assert.ok(r.shown[0].at<=4500);assert.equal(r.requests[0].cancelled,undefined);});
test('99 old cards cannot hold current preview; old sweep follows presentation without another show',async()=>{const r=await experiment('old',{delay:2100,old:99,per:5});assert.equal(r.requests[0].n,1);assert.equal(r.shown.length,1);assert.ok(r.shown[0].at<r.requests[1].at+1);assert.equal(r.requests[1].n,100);});
test('early transient rejection retries in remaining budget; Retry-After beyond budget does not retry',async()=>{const r=await experiment('early',{delay:600,status:503,second:200});assert.equal(r.requests.length,2);assert.equal(r.shown[0].authorized,true);const limited=await experiment('limited',{delay:100,status:503,retryAfter:'120'});assert.equal(limited.requests.length,1);assert.equal(limited.shown[0].authorized,false);});
for(const options of [{offline:true,delay:100},{permission:'denied'},{verified:false},{status:401},{allowed:false}])test('no private text for unavailable or unverified delivery '+JSON.stringify(options),async()=>{const r=await experiment('private',options);assert.equal(r.shown.some(n=>n.authorized||n.stale),false);});

test('slow subscription lookup uses delivery binding without holding the current check; explicit missing subscription cannot use it',async()=>{
 const slow=await experiment('slow-sub',{subscription:'slow',delay:4200});assert.equal(slow.requests[0].body.bindingMode,'delivery');assert.equal(slow.shown[0].authorized,true);assert.ok(slow.shown[0].at<=4500);
 const empty=await experiment('empty-sub',{subscription:'empty',verified:false});assert.equal(empty.requests[0].body.bindingMode,undefined);assert.equal(empty.requests[0].body.subscriptionProof,undefined);assert.equal(empty.shown[0].authorized,false);
});
