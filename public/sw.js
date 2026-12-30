self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('pushsubscriptionchange',event=>{
  if(!event.oldSubscription)return;
  resetPushes();
  event.waitUntil((async()=>{
    const manager=self.registration.pushManager,owner=contextVersion,end=Date.now()+12000;
    const allowed=()=>owner===contextVersion&&Date.now()<end&&(typeof Notification==='undefined'||Notification.permission==='granted');
    // Reading a cold PushManager can take longer than a tray snapshot.
    const bounded=(fn,budget=2500)=>browserSnapshot(()=>allowed()?fn():null,Math.min(budget,end-Date.now()));
    const readLive=()=>bounded(()=>manager?.getSubscription());
    async function stillBound(current){
      const live=await readLive();
      if(!allowed()||typeof live?.toJSON!=='function')return false;
      const actual=live.toJSON();
      return Boolean(actual?.endpoint&&actual.endpoint===current.endpoint&&actual.keys?.auth===current.keys?.auth&&actual.keys?.p256dh===current.keys?.p256dh);
    }
    if(!allowed())return;
    let subscription=event.newSubscription,created=false;
    if(!subscription){
      const existing=await readLive();
      if(!allowed())return;
      if(existing&&typeof existing.toJSON!=='function')return;
      subscription=existing;
    }
    const key=event.oldSubscription.options?.applicationServerKey;
    if(!subscription&&key&&manager&&typeof Notification!=='undefined'&&Notification.permission==='granted'){
      subscription=await bounded(()=>manager.subscribe({userVisibleOnly:true,applicationServerKey:key}),end-Date.now()-3000);
      if(!allowed()||typeof subscription?.toJSON!=='function')return;
      created=true;
    }
    if(!subscription)return;
    // Only renew an existing opt-in, retaining keys in this event's memory only.
    const previous=event.oldSubscription.toJSON(),current=subscription.toJSON();
    for(let attempt=0;attempt<3;attempt++){
      if(!allowed())return;
      if(typeof manager?.getSubscription==='function'||attempt){
        if(!await stillBound(current)||!allowed())return;
      }
      let response;
      try{response=await readNoticeResponse('/api/push/device',{mode:'renew',previous,subscription:current},Math.min(2500,end-Date.now()));}
      catch{response=null;}
      if(response?.ok)return;
      if([401,403,409,410].includes(response?.status)){
        if(created&&allowed()&&await stillBound(current))await bounded(()=>subscription.unsubscribe());
        return;
      }
      if(response&&response.status!==408&&response.status!==429&&!(response.status>=500&&response.status<600))return;
      const delay=Math.max(200,response?.retryAfter||0);
      if(attempt===2||Date.now()+delay+300>=end||typeof setTimeout!=='function')return;
      await new Promise(resolve=>setTimeout(resolve,delay));
    }
  })().catch(()=>{}));
});
function notificationMatchesRoute(notification,path){
  const stored=notification.data?.path;if(typeof stored!=='string'||typeof path!=='string')return false;
  try{
    const target=new URL(stored,self.location.origin),viewed=new URL(path,self.location.origin);
    if(target.origin!==viewed.origin)return false;
    const hash=target.hash.split('?')[0],current=viewed.hash.split('?')[0];
    if(notification.data?.kind==='okta-push-test')return current==='#settings'||viewed.searchParams.get('notifications')==='android';
    if(hash.startsWith('#tasks/'))return current===hash;
    return ['#support','#notebook','#settings/team/applications','#poker'].includes(hash)&&current===hash;
  }catch{return false;}
}
function notificationReadRegion(data){
  // Legacy records without a city stay for the authenticated reconciliation.
  const path=data?.path||data?.event?.path;
  if(typeof path!=='string')return null;
  try{
    const dest=new URL(path,self.location.origin);
    if(dest.origin!==self.location.origin||dest.pathname!=='/')return null;
    const room=/^#topics\/([^/?#]+)\?/.exec(dest.hash)?.[1];
    if(!room||decodeURIComponent(room)!==data.room)return null;
    const params=new URL('/?'+(dest.hash.split('?')[1]||''),self.location.origin).searchParams;
    const region=params.get('region');
    // Both city feeds and the lead mirror read the same published bulletin.
    // Unmarked legacy cards still require authenticated reconciliation.
    if(region==='both'){
      const news=(data.category??data.event?.category)==='news'&&data.room==='announcements'&&
        path==='/#topics/announcements?region=both&message='+data.seq;
      return news?'both':null;
    }
    if(['domodedovo','kmv','global'].includes(region))return region;
    return ['direct','lead'].includes(params.get('view'))?'global':null;
  }catch{return null;}
}
const pushClaims=new Map();
let badgeVersion=0,contextVersion=0,deliveryNumber=0;
// A local delivery ID distinguishes two OS cards with the same tag. Never store
// account details or use an unread count change to invalidate a delivery.
const workerId=typeof crypto!=='undefined'&&crypto.randomUUID?crypto.randomUUID():String(Date.now());
function matchesRead(data,message){
  if(data?.kind!=='okta-chat'||typeof message.room!=='string'||data.room!==message.room||
    !Number.isSafeInteger(message.seq)||!Number.isSafeInteger(data.seq)||data.seq<=0||data.seq>message.seq||
    typeof message.region!=='string')return false;
  const region=notificationReadRegion(data);
  return region==='both'?['kmv','domodedovo','global'].includes(message.region):region===message.region;
}
function resetPushes(){
  badgeVersion++;contextVersion++;
  for(const [key,record] of pushClaims)if(record.chat)pushClaims.delete(key);
}
self.addEventListener('message',event=>{
  const message=event.data;
  if(message?.kind==='okta-badge-reset'){badgeVersion++;return;}
  const reset=message?.kind==='okta-push-reset',read=message?.kind==='okta-chat-read';
  if(reset)resetPushes();
  if(read){
    badgeVersion++;
    for(const {chat} of pushClaims.values())if(chat&&matchesRead(chat.data,message))chat.read=true;
  }
  const context=contextVersion;
  event.waitUntil((async()=>{
    const notifications=await notificationSnapshot();
    if(context!==contextVersion)return;
    if(reset||read){
      for(const notification of notifications){
        const data=notification.data;
        if(reset?data?.kind==='okta-chat'&&data.context!==workerId+'/'+context:matchesRead(data,message))closeNotice(notification);
      }
      return;
    }
    if(message?.kind==='okta-route-viewed'){
      for(const notification of notifications)if(notificationMatchesRoute(notification,message.path))notification.close();
    }
  })().catch(()=>{}));
});
function openChatInClient(client,dest){
  if(typeof MessageChannel==='undefined'||dest.pathname!=='/'||!dest.hash.startsWith('#topics/'))return false;
  const channel=new MessageChannel();
  return new Promise(resolve=>{
    const finish=accepted=>{clearTimeout(timer);channel.port1.close();resolve(accepted);};
    // An open window may still run the previous app or have been suspended.
    const timer=setTimeout(()=>finish(false),800);
    channel.port1.onmessage=event=>finish(event.data===true);
    try{client.postMessage({kind:'okta-open-chat',path:'/'+dest.hash},[channel.port2]);}
    catch{finish(false);}
  });
}
self.addEventListener('notificationclick',event=>{
  const path=event.notification.data?.path||'/#tasks';
  let dest;try{dest=new URL(path,self.location.origin);}catch{return;}
  if(dest.origin!==self.location.origin||dest.pathname!=='/'||dest.username||dest.password)return;
  event.waitUntil((async()=>{
    let windows=[];
    windows=await windowSnapshot();
    for(const client of windows){
      try{
        const page=new URL(client.url);
        if(page.origin!==dest.origin)continue;
        if (dest.hash.startsWith('#topics/')&&page.pathname==='/'&&!page.searchParams.has('install')&&!page.searchParams.has('notifications')){
          await client.focus();
          if(await openChatInClient(client,dest)){event.notification.close();return;}
        }
        await client.navigate(dest.href);await client.focus();event.notification.close();return;
      }catch{}
    }
    try{if(await self.clients.openWindow(dest.href))event.notification.close();}catch{}
  })());
});
function notificationFor(message){
  if(['task-assigned','task-comment'].includes(message?.kind)&&typeof message.path==='string'){
    const task=/^\/#tasks\/([a-z0-9_-]{1,120})\?day=\d{4}-\d{2}-\d{2}(?:&branch=[a-zA-Z0-9_%.-]+)?$/i.exec(message.path);
    if(task){
      const comment=message.kind==='task-comment';
      return {title:comment?'Комментарий к задаче':'Вам назначена задача',body:'Откройте задачу в Okta-Desk.',
        tag:(comment?'okta-task-comment-':'okta-task-')+task[1],event:{kind:comment?'okta-task-comment':'okta-task-assigned'}};
    }
  }
  if(message?.kind==='personal-note'&&message.path==='/#notebook'&&typeof message.id==='string'&&/^[a-f0-9-]{36}$/.test(message.id))
    return {title:'Личное напоминание',body:'Пришло время вашей записи в Okta-Desk.',tag:'okta-note-'+message.id,event:{kind:'okta-personal-note'}};
  if(message?.kind==='application'&&message.path==='/#settings/team/applications'){
    return {title:'Новая заявка в Okta-Desk',body:'Откройте список заявок на доступ.',tag:'okta-applications',event:{kind:'okta-application'}};
  }
  if(message?.kind==='poker-invite'&&Number.isInteger(message.table)&&message.table>=1&&message.table<=3&&message.path==='/#poker?table='+message.table)
    return {title:'Приглашение в покер',body:'Коллега приглашает вас за стол '+message.table+'.',tag:'okta-poker-invite-'+message.table,event:{kind:'okta-poker-invite',table:message.table}};
  if(message?.kind==='test'&&message.path==='/#topics'){
    const id=typeof message.id==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(message.id)?message.id:undefined;
    return {title:'Проверка уведомлений Okta-Desk',body:'Этот телефон получает уведомления от Okta-Desk.',tag:'okta-push-test',event:{kind:'okta-push-test',...(id&&{id})}};
  }
  if(!['mention','message'].includes(message?.kind)||!Number.isSafeInteger(message.seq)||message.seq<1||typeof message.path!=='string')return;
  const match=/^\/#topics\/([^/?#]+)\?/.exec(message.path);
  if(!match)return;
  let room;try{room=decodeURIComponent(match[1]);}catch{return;}
  const category=['direct','news'].includes(message.category)?message.category:message.kind;
  const title={direct:'Личное сообщение в Okta-Desk',news:'Новость в Okta-Desk',mention:'Вас упомянули в Okta-Desk',message:'Новое сообщение в Okta-Desk'}[category];
  return {title,body:category==='news'?'Нажмите, чтобы открыть новость.':'Нажмите, чтобы открыть сообщение в чате.',
    tag:'okta-chat-'+message.seq,event:{kind:'okta-chat',category,room,seq:message.seq}};
}
async function browserSnapshot(read,budget=300){
  if(budget<=0)return [];
  let timer;
  try{
    const pending=Promise.resolve().then(read);
    if(typeof setTimeout!=='function'||typeof clearTimeout!=='function')return await pending;
    return await Promise.race([pending,new Promise(resolve=>{timer=setTimeout(()=>resolve([]),Math.max(0,budget));})]);
  }catch{return [];}finally{if(timer!==undefined)clearTimeout(timer);}
}
function windowSnapshot(budget=300){return browserSnapshot(()=>self.clients.matchAll({type:'window',includeUncontrolled:true}),budget);}
function notificationSnapshot(options,budget=300){return browserSnapshot(()=>self.registration.getNotifications?self.registration.getNotifications(options):[],budget);}
function storedEvent(notice){
  try{
    const data=notice.data||{};
    if(data.event)return data.event;
    if(data.kind==='okta-chat'&&Number.isSafeInteger(data.seq)&&typeof data.room==='string')
      return {kind:'message',seq:data.seq,path:'/#topics/'+encodeURIComponent(data.room)+'?message='+data.seq};
    const kind={'okta-support':'support','okta-application':'application','okta-personal-note':'personal-note','okta-task-assigned':'task-assigned','okta-task-comment':'task-comment','okta-poker-invite':'poker-invite','okta-push-test':'test'}[data.kind];
    if(!kind)return null;
    return {kind,path:data.path,table:data.table,id:kind==='personal-note'?notice.tag?.slice('okta-note-'.length):data.id};
  }catch{return null;}
}
function messageRecord(message){
  return {kind:message.kind,path:message.path,seq:message.seq,id:message.id,table:message.table,category:message.category,dueAt:message.dueAt,previewBinding:message.previewBinding};
}
function eventIdentity(event){
  if(['message','mention'].includes(event?.kind)&&Number.isSafeInteger(event.seq))return 'chat/'+event.seq;
  if(['personal-note','test'].includes(event?.kind)&&typeof event.id==='string')return event.kind+'/'+event.id+(event.kind==='personal-note'?'/'+(event.dueAt??'legacy'):'');
  return null;
}
const closedNotices=new WeakSet();
function closeNotice(notice){try{if(closedNotices.has(notice))return;notice.close();closedNotices.add(notice);}catch{}}
function closeMatchingChat(snapshot,message,checked){
  const current=notificationFor(message)?.event;
  if(current?.kind!=='okta-chat')return;
  for(const notice of snapshot){
    if(checked.has(notice))continue;
    try{
      const stored=notificationFor(messageRecord(storedEvent(notice)))?.event;
      if(stored?.kind==='okta-chat'&&stored.room===current.room&&stored.seq===current.seq)closeNotice(notice);
    }catch{}
  }
}
function previewPermission(){
  try{return typeof Notification==='undefined'||!['denied','default'].includes(Notification.permission);}
  catch{return true;}
}
async function readNoticeResponse(url,body,budget){
  const controller=typeof AbortController==='function'?new AbortController():null;
  let timer;
  const read=(async()=>{
    let response;
    try{response=await fetch(url,{method:'POST',credentials:'same-origin',mode:'same-origin',redirect:'error',
      headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:controller?.signal});}
    catch{throw {retry:true};}
    let result=null;
    if(response.ok){
      try{result=await response.json();}
      catch(error){if(error?.name==='SyntaxError')throw error;throw {retry:true};}
    }
    const retry=response.headers?.get('Retry-After')?.trim();
    const retryAfter=/^\d+$/.test(retry||'')?Number(retry)*1000:Date.parse(retry)-Date.now();
    return {status:response.status,ok:response.ok,result,retryAfter:Number.isFinite(retryAfter)?Math.max(0,retryAfter):/^\d+$/.test(retry||'')?Infinity:0};
  })();
  // Include JSON consumption in the deadline, even when abort is unavailable.
  if(typeof setTimeout!=='function'||typeof clearTimeout!=='function')return read;
  try{return await Promise.race([read,new Promise((_,reject)=>{
    timer=setTimeout(()=>{reject({retry:true});controller?.abort();},budget);
  })]);}finally{clearTimeout(timer);}
}
async function subscriptionProof(){
  let timer,received=false;
  try{
    const manager=self.registration.pushManager;
    if(!manager?.getSubscription)return {bindingMode:'delivery'};
    const read=(async()=>{
      const sub=await manager.getSubscription();received=true;const data=sub?.toJSON();
      if(!data?.endpoint||!data.keys?.p256dh||!data.keys?.auth||!crypto.subtle)return {};
      const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([data.endpoint,data.keys.p256dh,data.keys.auth])));
      return {subscriptionProof:Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')};
    })();
    if(typeof setTimeout!=='function')return await read;
    return await Promise.race([read,new Promise(resolve=>{timer=setTimeout(()=>resolve(received?{}:{bindingMode:'delivery'}),100);})]);
  }catch{return received?{}:{bindingMode:'delivery'};}finally{if(typeof clearTimeout==='function')clearTimeout(timer);}
}
function validKeep(result,length){
  return Array.isArray(result?.keep)&&result.keep.every(i=>Number.isInteger(i)&&i>=0&&i<length)&&new Set(result.keep).size===result.keep.length;
}
function validNoticeEnvelope(result,length){
  return Array.isArray(result?.notices)&&result.notices.every(n=>n&&Number.isInteger(n.index)&&n.index>=0&&n.index<length&&result.keep.includes(n.index)&&typeof n.title==='string'&&n.title.trim()&&typeof n.body==='string'&&n.body.trim()&&(n.previewVerified===undefined||typeof n.previewVerified==='boolean'))&&new Set(result.notices.map(n=>n.index)).size===result.notices.length;
}
async function verifyNotices(message,end,currentDelivery){
  const proof=await subscriptionProof();
  if(!currentDelivery()||Date.now()>=end)return {};
  const current={event:messageRecord(message)},chat=['message','mention'].includes(message.kind);
  const badge=chat&&message.previewBinding&&typeof self.navigator?.setAppBadge==='function';
  for(let attempt=0;attempt<(chat?2:1);attempt++){
    if(!currentDelivery()||Date.now()>=end)return {};
    const started=Date.now();let legacy=false;
    try{
      let response=await readNoticeResponse('/api/activity/notices',{events:[current.event],preview:true,...proof,...badge&&{badge:true}},end-Date.now());
      if(!currentDelivery())return {};
      // A confirmed old-server response determines the cleanup protocol too.
      if([400,404].includes(response.status)&&chat){
        legacy=true;if(!currentDelivery()||Date.now()>=end)return {};
        const room=notificationFor(current.event)?.event.room;if(!room)return {};
        response=await readNoticeResponse('/api/activity/notifications',{notifications:[{seq:current.event.seq,room}]},end-Date.now());
        if(response.ok){
          if(!validKeep(response.result,1))return {};
          return {deliver:response.result.keep.includes(0),confirmed:true,legacy:true};
        }
      }
      if(response.status===401||response.status===403)return {deliver:false,denied:true};
      if(!legacy&&[408,429,500,502,503,504].includes(response.status)&&chat&&attempt===0&&Date.now()<end){
        // A bare rate limit has no safe immediate retry. A stated delay must
        // fit entirely before the common deadline, including any later work.
        if(response.status===429&&!(response.retryAfter>0)||response.retryAfter>=end-Date.now())return {};
        if(response.retryAfter>0){if(typeof setTimeout!=='function')return {};await new Promise(resolve=>setTimeout(resolve,response.retryAfter));}
        else if(Date.now()-started<950&&typeof setTimeout==='function'&&typeof clearTimeout==='function')
          await new Promise(resolve=>setTimeout(resolve,Math.min(Math.max(0,950-(Date.now()-started)),end-Date.now())));
        continue;
      }
      if(!response.ok)return {};
      const result=response.result;
      if(!validKeep(result,1)||!Array.isArray(result.notices))return {};
      const notices=result.notices.filter(n=>n?.index===0);
      const notice=validNoticeEnvelope(result,1)&&notices.length===1&&(!chat||notices[0].previewVerified===true)&&typeof notices[0].title==='string'&&notices[0].title.trim()&&typeof notices[0].body==='string'&&notices[0].body.trim()?notices[0]:undefined;
      const confirmed=validNoticeEnvelope(result,1);
      const count=badge&&confirmed&&(!result.keep.length||notice)&&Number.isSafeInteger(result.badge)&&result.badge>=0?result.badge:undefined;
      return {badge:count,deliver:result.keep.includes(0),notice:result.keep.includes(0)?notice:undefined,confirmed,legacy:false};
    }catch(error){
      if(!currentDelivery()||legacy||!chat||attempt||!error?.retry||Date.now()>=end)return {};
      if(Date.now()-started<950&&typeof setTimeout==='function'&&typeof clearTimeout==='function')
        await new Promise(resolve=>setTimeout(resolve,Math.min(Math.max(0,950-(Date.now()-started)),end-Date.now())));
    }
  }
  return {};
}
async function reconcileOldNotices(message,legacy,end,currentDelivery){
  if(Date.now()>=end)return;
  const snapshot=await notificationSnapshot(undefined,Math.min(300,end-Date.now())),old=[],identity=eventIdentity(message);
  for(const notice of snapshot){
    if(closedNotices.has(notice))continue;
    try{
      const event=messageRecord(storedEvent(notice));
      if(event.path?.length>500||!notificationFor(event)||identity&&eventIdentity(event)===identity)continue;
      if(legacy){const chat=notificationFor(event)?.event;if(chat?.kind!=='okta-chat')continue;old.push({notice,seq:event.seq,room:chat.room});}
      else old.push({notice,event});
    }catch{}
    if(old.length===100)break;
  }
  if(!currentDelivery()||!old.length||Date.now()>=end)return;
  try{
    // Cleanup has one attempt, no preview/proof lookup, no fallback or retry.
    const response=await readNoticeResponse(legacy?'/api/activity/notifications':'/api/activity/notices',legacy?{notifications:old.map(({seq,room})=>({seq,room}))}:{events:old.map(item=>item.event),preview:false},end-Date.now());
    if(!currentDelivery())return;
    if(response.status===401||response.status===403){resetPushes();snapshot.forEach(closeNotice);return;}
    if(!response.ok||!validKeep(response.result,old.length)||!legacy&&!validNoticeEnvelope(response.result,old.length))return;
    old.forEach((item,index)=>{if(!response.result.keep.includes(index))closeNotice(item.notice);});
  }catch{}
}

async function dismissLatePush(tag,chat){
  // Browsers require a visible notification for Web Push. Acknowledge it silently
  // without the message preview, then clear only this delivery from the tray.
  const options={tag,silent:true,data:{path:'/#topics'}};
  if(chat){
    options.data.delivery=chat.data.delivery;
    await showChat('Okta-Desk',options,chat,()=>!chat.expired);
  }else await self.registration.showNotification('Okta-Desk',options);
  // The OS tray can lag showNotification resolution. Let it register before closing.
  if(typeof setTimeout==='function'&&self.registration.getNotifications)await new Promise(resolve=>setTimeout(resolve,175));
  for(const item of await notificationSnapshot({tag})){
    if(item.tag===tag)item.close();
  }
}
// The foreground app owns the icon while visible. Ask for the OS update only
// after showing the notification. Unknown window state or a stale response
// must never publish an old account's count.
async function updateBadge(version,count){
  if(version!==badgeVersion||count===undefined)return;
  const snapshot=await browserSnapshot(async()=>({windows:await self.clients.matchAll({type:'window',includeUncontrolled:true})}));
  if(version!==badgeVersion||!snapshot?.windows||snapshot.windows.some(w=>w.visibilityState==='visible'))return;
  await browserSnapshot(()=>count?self.navigator.setAppBadge(count):self.navigator.clearAppBadge?.());
}
// showNotification cannot be aborted. If the read or session changes while
// the OS is working, close only this card, including a late duplicate.
async function showChat(title,options,chat,current,keepLate){
  let timer;
  const showing=Promise.resolve(self.registration.showNotification(title,options)).then(async()=>{
    if(current()||chat.expired&&keepLate&&await keepLate())return;
    const cards=await notificationSnapshot({tag:options.tag});
    for(const card of cards)if(card.tag===options.tag&&card.data?.delivery===chat.data.delivery)closeNotice(card);
  });
  if(typeof setTimeout!=='function'||typeof clearTimeout!=='function')return showing;
  try{
    await Promise.race([showing,new Promise(resolve=>{
      timer=setTimeout(()=>{chat.expired=true;resolve();},4500);
    })]);
  }finally{clearTimeout(timer);}
}
self.addEventListener('push',event=>{
  let message;try{message=event.data?.json();}catch{return;}
  // A delivery queued by an older release may outlive the sender.
  if(message?.kind==='support'){
    event.waitUntil(dismissLatePush('okta-dismiss-'+crypto.randomUUID()));return;
  }
  let notice=notificationFor(message);if(!notice)return;
  const claim=eventIdentity(message);
  if(claim&&pushClaims.has(claim)){event.waitUntil(pushClaims.get(claim).promise);return;}
  const context=contextVersion;
  const chat=notice.event.kind==='okta-chat'?{permitted:previewPermission(),data:{...notice.event,path:message.path,
    context:workerId+'/'+context,delivery:workerId+'/'+(++deliveryNumber)}}:null;
  const current=()=>!chat||context===contextVersion&&!chat.read&&!chat.expired&&(!chat.permitted||previewPermission());
  const version=chat?++badgeVersion:null,cutoff=deliveryNumber;
  const delivery=(async()=>{
    let cleanup,badge;try{
    const end=Date.now()+4500;
    // Keep a final 75ms for a fresh window snapshot even when fetch/JSON stalls.
    // Visibility must be read after validation, not captured before the wait.
    const [snapshot,validation]=await Promise.all([notificationSnapshot(),verifyNotices(message,end-75,current)]);
    const dismiss=()=>dismissLatePush(notice.tag+'-dismiss-'+crypto.randomUUID(),chat);
    if(!current())return await dismiss();
    if(validation.denied){
      if(context===contextVersion){resetPushes();snapshot.forEach(closeNotice);}
    }else if(chat)badge=validation.badge;
    if(!validation.denied&&validation.deliver===false)closeMatchingChat(snapshot,message,new Set());
    if(validation.confirmed&&snapshot.length)cleanup=()=>reconcileOldNotices(message,validation.legacy,end,
      ()=>context===contextVersion&&deliveryNumber===cutoff&&current());
    if(validation.deliver===false)return await dismiss();
    const windows=await windowSnapshot(Math.min(300,Math.max(0,end-Date.now())));
    if(!current())return await dismiss();
    if(chat?.permitted&&validation.notice&&previewPermission())notice={...notice,title:validation.notice.title,body:validation.notice.body};
    const isTest=message.kind==='test',clientSound=chat||message.kind==='poker-invite';
    const silent=!isTest&&clientSound&&windows.some(w=>w.visibilityState==='visible');
    function tellWindows(){
      for(const win of windows){try{win.postMessage(chat&&!silent?{...notice.event,systemSound:true}:notice.event);}catch{}}
    }
    const duplicate=!isTest&&claim&&snapshot.some(n=>{try{return eventIdentity(storedEvent(n))===claim;}catch{return false;}});
    if(!chat&&!duplicate&&!isTest&&silent)tellWindows();
    // Hidden/closed apps use the system notification sound; visible apps play their own short chime.
    const details=chat?.data||(duplicate?notice.event:{kind:notice.event.kind,table:notice.event.table,room:notice.event.room,seq:notice.event.seq});
    const options={body:notice.body,tag:notice.tag,silent:duplicate||silent,
      ...!duplicate&&{icon:'/app-192.png?v=octopus-a-white-18',badge:'/desk-badge-96.png?v=octopus-a-white-18',renotify:message.kind==='application'||message.kind==='poker-invite'||isTest},
      data:{path:message.path,...details,event:messageRecord(message)}};
    // A slow OS may finish after waitUntil. Keep only a current, independently
    // revalidated generic card. Never restore a preview or request a second display.
    const keepUntil=Date.now()+120000;
    async function keepLate(){
      const live=()=>Date.now()<keepUntil&&context===contextVersion&&version===badgeVersion&&!chat.read&&previewPermission();
      if(duplicate||validation.notice||!validation.confirmed||!validation.deliver||!live())return false;
      try{
        const response=await readNoticeResponse('/api/activity/notices',{events:[messageRecord(message)],preview:false},750);
        if(!live()||!response.ok||!validKeep(response.result,1)||!validNoticeEnvelope(response.result,1)||!response.result.keep.includes(0))return false;
        // A silent system card relies on the live window for its alert.
        if(silent){
          const open=await windowSnapshot();
          if(!live())return false;
          for(const win of open)if(win.visibilityState==='visible')try{win.postMessage(notice.event);}catch{}
        }
        return true;
      }catch{return false;}
    }
    if(chat)await showChat(notice.title,options,chat,current,keepLate);
    else await self.registration.showNotification(notice.title,options);
    if(current()&&!duplicate&&(chat||isTest||!silent))tellWindows();
    }finally{if(current())try{await Promise.all([cleanup?.(),updateBadge(version,badge)]);}catch{}}
  })();
  if(claim){
    pushClaims.set(claim,{promise:delivery,chat});
    const release=()=>{if(pushClaims.get(claim)?.promise===delivery)pushClaims.delete(claim);};
    delivery.then(release,release);
  }
  event.waitUntil(delivery);
});
