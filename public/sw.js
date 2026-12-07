self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('pushsubscriptionchange',event=>{
  if(!event.oldSubscription)return;
  event.waitUntil((async()=>{
    if(typeof Notification!=='undefined'&&Notification.permission!=='granted')return;
    const subscription=event.newSubscription||await self.registration.pushManager?.getSubscription();
    if(!subscription)return;
    // Only renew an existing opt-in. The normal settings flow handles fresh consent.
    await fetch('/api/push/device',{method:'POST',mode:'same-origin',credentials:'same-origin',redirect:'error',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({mode:'renew',
        previous:event.oldSubscription.toJSON(),subscription:subscription.toJSON()})});
  })().catch(()=>{}));
});
function notificationMatchesRoute(notification,path){
  const stored=notification.data?.path;if(typeof stored!=='string'||typeof path!=='string')return false;
  try{
    const target=new URL(stored,self.location.origin),viewed=new URL(path,self.location.origin);
    if(target.origin!==viewed.origin)return false;
    const hash=target.hash.split('?')[0],current=viewed.hash.split('?')[0];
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
  if(message?.kind==='task-assigned'&&typeof message.path==='string'){
    const task=/^\/#tasks\/([a-z0-9_-]{1,120})\?day=\d{4}-\d{2}-\d{2}(?:&branch=[a-zA-Z0-9_%.-]+)?$/i.exec(message.path);
    if(task)return {title:'Вам назначена задача',body:'Откройте задачу в Okta-Desk.',tag:'okta-task-'+task[1],event:{kind:'okta-task-assigned'}};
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
    return {title:'Проверка уведомлений Okta-Desk',body:'Этот телефон получает уведомления от Okta-Desk.',tag:'okta-push-test',event:{kind:'okta-push-test'}};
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
self.addEventListener('push',event=>{
  let message;try{message=event.data?.json();}catch{return;}
  const notice=notificationFor(message);if(!notice)return;
  event.waitUntil((async()=>{
    const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    const isTest=message.kind==='test',silent=!isTest&&windows.some(w=>w.visibilityState==='visible');
    function tellWindows(){
      for(const win of windows){try{win.postMessage(notice.event);}catch{}}
    }
    if(!isTest)tellWindows();
    // Hidden/closed apps use the system notification sound; visible apps play their own short chime.
    await self.registration.showNotification(notice.title,{body:notice.body,tag:notice.tag,silent,
      icon:'/app-192.png?v=ink',badge:'/desk-badge-96.png?v=ink',renotify:message.kind==='application'||message.kind==='poker-invite'||isTest,
      data:{path:message.path,kind:notice.event.kind,room:notice.event.room,seq:notice.event.seq}});
    if(isTest)tellWindows();
  })());
});
