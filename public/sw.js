self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('pushsubscriptionchange',event=>{
  if(!event.oldSubscription)return;
  event.waitUntil((async()=>{
    if(typeof Notification!=='undefined'&&Notification.permission!=='granted')return;
    const manager=self.registration.pushManager;
    let subscription=event.newSubscription||await manager?.getSubscription(),created=false;
    const key=event.oldSubscription.options?.applicationServerKey;
    if(!subscription&&key&&manager&&typeof Notification!=='undefined'&&Notification.permission==='granted'){
      subscription=await manager.subscribe({userVisibleOnly:true,applicationServerKey:key});created=true;
    }
    if(!subscription)return;
    // Only renew an existing opt-in. The normal settings flow handles fresh consent.
    const response=await fetch('/api/push/device',{method:'POST',mode:'same-origin',credentials:'same-origin',redirect:'error',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({mode:'renew',
        previous:event.oldSubscription.toJSON(),subscription:subscription.toJSON()})});
    if(created&&[401,403,409,410].includes(response?.status))await subscription.unsubscribe();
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
self.addEventListener('message',event=>{
  const message=event.data;
  event.waitUntil((async()=>{
    const notifications=await self.registration.getNotifications();
    if(message?.kind==='okta-chat-read'&&typeof message.room==='string'&&Number.isSafeInteger(message.seq)){
      for(const notification of notifications){
        const data=notification.data;
        if(data?.kind==='okta-chat'&&data.room===message.room&&Number(data.seq)<=message.seq)notification.close();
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
  event.notification.close();
  const path=event.notification.data?.path||'/#tasks';
  const dest=new URL(path,self.location.origin);if(dest.origin!==self.location.origin)return;
  event.waitUntil((async()=>{
    for(const client of await self.clients.matchAll({type:'window',includeUncontrolled:true})){
      const page=new URL(client.url);
      if(page.origin!==dest.origin)continue;
      try{
        if (dest.hash.startsWith('#topics/')&&page.pathname==='/'&&!page.searchParams.has('install')&&!page.searchParams.has('notifications')){
          await client.focus();
          if(await openChatInClient(client,dest))return;
        }
        await client.navigate(dest.href);await client.focus();return;
      }catch{}
    }
    await self.clients.openWindow(dest.href);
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
  if(message?.kind==='support'&&message.path==='/#support')
    return {title:'Новое обращение в Okta-Desk',body:'Откройте очередь обращений сотрудников.',tag:'okta-support',event:{kind:'okta-support'}};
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
  const snippet=message.preview;
  if(snippet&&typeof snippet.sender==='string'&&typeof snippet.text==='string'){
    const sender=Array.from(snippet.sender).slice(0,60).join(''),location=typeof snippet.room==='string'?Array.from(snippet.room).slice(0,60).join(''):'';
    return {title:location?sender+' · '+location:sender,body:Array.from(snippet.text).slice(0,120).join(''),tag:'okta-chat-'+message.seq,
      event:{kind:'okta-chat',category,room,seq:message.seq}};
  }
  return {title,body:category==='news'?'Нажмите, чтобы открыть новость.':'Нажмите, чтобы открыть сообщение в чате.',
    tag:'okta-chat-'+message.seq,event:{kind:'okta-chat',category,room,seq:message.seq}};
}
async function notificationSnapshot(options){
  try{return self.registration.getNotifications?await self.registration.getNotifications(options):[];}catch{return [];}
}
function storedEvent(notice){
  const data=notice.data||{};
  if(data.event)return data.event;
  if(data.kind==='okta-chat'&&Number.isSafeInteger(data.seq)&&typeof data.room==='string')
    return {kind:'message',seq:data.seq,path:'/#topics/'+encodeURIComponent(data.room)+'?message='+data.seq};
  const kind={'okta-support':'support','okta-application':'application','okta-personal-note':'personal-note','okta-task-assigned':'task-assigned','okta-task-comment':'task-comment','okta-poker-invite':'poker-invite','okta-push-test':'test'}[data.kind];
  if(!kind)return null;
  return {kind,path:data.path,table:data.table,id:kind==='personal-note'?notice.tag?.slice('okta-note-'.length):data.id};
}
function messageRecord(message){
  return {kind:message.kind,path:message.path,seq:message.seq,id:message.id,table:message.table,category:message.category};
}
function eventIdentity(event){
  if(['message','mention'].includes(event?.kind)&&Number.isSafeInteger(event.seq))return 'chat/'+event.seq;
  if(['personal-note','test'].includes(event?.kind)&&typeof event.id==='string')return event.kind+'/'+event.id;
  return null;
}
async function verifyNotices(message,snapshot){
  // Current delivery is first and shares one deadline with at most 99 old cards.
  const old=snapshot.map(notice=>({notice,event:storedEvent(notice)})).filter(item=>item.event).slice(0,99);
  const entries=[{event:message},...old];
  try{
    const signal=typeof AbortSignal==='undefined'?undefined:AbortSignal.timeout?.(2500);
    let response=await fetch('/api/activity/notices',{method:'POST',credentials:'same-origin',mode:'same-origin',redirect:'error',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({events:entries.map(item=>item.event)}),signal});
    // Old servers retain their strict chat-only contract. Never trust an old payload preview.
    if([400,404].includes(response.status)&&['message','mention'].includes(message.kind)){
      const chat=entries.filter(item=>['message','mention'].includes(item.event.kind)).map(item=>{
        const notice=notificationFor(item.event);return {...item,room:notice?.event.room};
      }).filter(item=>item.room);
      response=await fetch('/api/activity/notifications',{method:'POST',credentials:'same-origin',mode:'same-origin',redirect:'error',
        headers:{'Content-Type':'application/json'},body:JSON.stringify({notifications:chat.map(item=>({seq:item.event.seq,room:item.room}))}),signal});
      if(response.ok){
        const result=await response.json();
        if(!Array.isArray(result.keep)||result.keep.some(i=>!Number.isInteger(i)||i<0||i>=chat.length))return {};
        chat.forEach((item,i)=>{if(item.notice&&!result.keep.includes(i))item.notice.close();});
        return {deliver:result.keep.includes(0)};
      }
    }
    if(response.status===401||response.status===403){for(const notice of snapshot)notice.close();return {deliver:false};}
    if(!response.ok)return {};
    const result=await response.json();
    if(!Array.isArray(result.keep)||!Array.isArray(result.notices)||result.keep.some(i=>!Number.isInteger(i)||i<0||i>=entries.length))return {};
    old.forEach((item,i)=>{if(!result.keep.includes(i+1))item.notice.close();});
    return {deliver:result.keep.includes(0),notice:result.notices.find(n=>n.index===0)};
  }catch{return {};}
}

async function dismissLatePush(tag){
  // Browsers require a visible notification for Web Push. Acknowledge it silently
  // without the message preview, then clear only this delivery from the tray.
  await self.registration.showNotification('Okta-Desk',{tag,silent:true,data:{path:'/#topics'}});
  // The OS tray can lag showNotification resolution. Let it register before closing.
  if(typeof setTimeout==='function'&&self.registration.getNotifications)await new Promise(resolve=>setTimeout(resolve,175));
  for(const item of await notificationSnapshot({tag})){
    if(item.tag===tag)item.close();
  }
}
self.addEventListener('push',event=>{
  let message;try{message=event.data?.json();}catch{return;}
  let notice=notificationFor(message);if(!notice)return;
  event.waitUntil((async()=>{
    const chat=notice.event.kind==='okta-chat';
    const snapshot=await notificationSnapshot();
    const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    const validation=await verifyNotices(message,snapshot);
    if(validation.deliver===false){await dismissLatePush(notice.tag+'-dismiss-'+crypto.randomUUID());return;}
    if(chat){
      notice=notificationFor({...message,preview:null});
      if(validation.notice&&typeof Notification!=='undefined'&&Notification.permission==='granted')notice={...notice,title:validation.notice.title,body:validation.notice.body};
    }
    const isTest=message.kind==='test' ,silent=!isTest&&windows.some(w=>w.visibilityState==='visible');
    function tellWindows(){
      for(const win of windows){try{win.postMessage(notice.event);}catch{}}
    }
    const identity=eventIdentity(message);
    const duplicate=!isTest&&identity&&snapshot.some(n=>eventIdentity(storedEvent(n))===identity);
    if(duplicate){
      await self.registration.showNotification(notice.title,{body:notice.body,tag:notice.tag,silent:true,data:{path:message.path,...notice.event,event:messageRecord(message)}});
      return;
    }
    if(!isTest)tellWindows();
    // Hidden/closed apps use the system notification sound; visible apps play their own short chime.
    await self.registration.showNotification(notice.title,{body:notice.body,tag:notice.tag,silent,
      icon:'/app-192.png?v=octopus-a-white-18',badge:'/desk-badge-96.png?v=octopus-a-white-18',renotify:message.kind==='application'||message.kind==='poker-invite'||isTest,
      data:{path:message.path,kind:notice.event.kind,table:notice.event.table,room:notice.event.room,seq:notice.event.seq,event:messageRecord(message)}});
    if(isTest)tellWindows();

  })());
});
