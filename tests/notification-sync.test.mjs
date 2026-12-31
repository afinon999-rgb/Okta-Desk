import test from 'node:test';
import assert from 'node:assert/strict';
import {createChatNotificationSync,reconcileShownChatNotifications,shownChatRoom} from '../src/client/notification-sync.js';

function notice(data){return {data,closed:0,close(){this.closed++;}};}
function registration(notices){return {getNotifications:async()=>notices.slice()};}
const path=(room,seq)=>'/#topics/'+encodeURIComponent(room)+'?region=kmv&message='+seq;

test('shown notification reconciliation keeps only server-confirmed audible IDs and preserves other notices',async()=>{
  const direct=notice({kind:'okta-chat',seq:1,room:'dm:abc',path:path('dm:abc',1),body:'not sent'});
  const mention=notice({kind:'okta-chat',seq:2,room:'handover',path:path('handover',2)});
  const ordinary=notice({kind:'okta-chat',seq:3,room:'private',path:path('private',3)});
  const wrongRoom=notice({kind:'mention',seq:4,path:path('wrong',4)});
  const legacy=notice({kind:'message',seq:5,room:path('dm:old',5)});
  const malformed=notice({kind:'message',seq:'unknown',path:'broken'});
  const other=notice({kind:'test',seq:6,path:'/#topics'});
  const calls=[];
  const result=await reconcileShownChatNotifications(registration([direct,mention,ordinary,wrongRoom,legacy,malformed,other]),{
    request:async(route,body)=>{calls.push({route,body});return {keep:[0,1,4]};}
  });
  assert.deepEqual(calls,[{route:'activity/notifications',body:{notifications:[
    {seq:1,room:'dm:abc'},{seq:2,room:'handover'},{seq:3,room:'private'},{seq:4,room:'wrong'},{seq:5,room:'dm:old'}
  ]}}]);
  assert.equal('body' in calls[0].body.notifications[0],false);
  assert.deepEqual(result,{kept:3,closed:3});
  assert.deepEqual([direct,mention,ordinary,wrongRoom,legacy,malformed,other].map(n=>n.closed),[0,0,1,1,0,1,0]);
});

test('notification reconciliation batches a large snapshot and validates every server index before closing',async()=>{
  const notices=Array.from({length:205},(_,index)=>notice({kind:'mention',seq:index+1,path:path('room',index+1)}));
  const sizes=[];
  const result=await reconcileShownChatNotifications(registration(notices),{request:async(route,body)=>{
    sizes.push(body.notifications.length);
    return {keep:body.notifications.map((_,index)=>index).slice(1)};
  }});
  assert.deepEqual(sizes,[100,100,5]);assert.deepEqual(result,{kept:202,closed:3});
  assert.deepEqual(notices.filter(n=>n.closed).map(n=>n.data.seq),[1,101,201]);

  const stale=notice({kind:'message',seq:1,path:path('dm:a',1)});
  await assert.rejects(reconcileShownChatNotifications(registration([stale]),{request:async()=>({keep:[1]})}));
  assert.equal(stale.closed,0);
});

test('network failure and cancellation never close a notification, including malformed legacy records',async()=>{
  const unread=notice({kind:'message',seq:1,path:path('dm:a',1)}),malformed=notice({kind:'message',seq:2});
  await assert.rejects(reconcileShownChatNotifications(registration([unread,malformed]),{request:async()=>{throw Error('offline');}}));
  assert.equal(unread.closed,0);assert.equal(malformed.closed,0);

  let answer,startedResolve;
  const started=new Promise(resolve=>{startedResolve=resolve;});
  const current={value:true};
  const sync=createChatNotificationSync({id:'a',active_format:'brew',staff_access:true},{
    getRegistration:async()=>registration([unread]),isCurrent:()=>current.value,
    request:async()=>{startedResolve();return new Promise(resolve=>{answer=resolve;});}
  });
  const pending=sync.sync();await started;current.value=false;answer({keep:[]});await pending;
  assert.equal(unread.closed,0);
  sync.cancel();
});

test('deep-link room extraction accepts encoded old and new records and rejects unrelated routes',()=>{
  assert.equal(shownChatRoom({path:path('dm:a/b',9)}),'dm:a/b');
  assert.equal(shownChatRoom({room:path('announcements',10)}),'announcements');
  assert.equal(shownChatRoom({room:'dm:a/b',path:path('dm:a/b',9)}),'dm:a/b');
  assert.equal(shownChatRoom({room:'dm:a',path:path('dm:b',9)}),null);
  assert.equal(shownChatRoom({path:'https://elsewhere.test/#topics/room?message=1'}),null);
  assert.equal(shownChatRoom({path:'/#settings'}),null);
  assert.equal(shownChatRoom({path:'/#topics/%E0%A4%A?message=1'}),null);
});

test('passive ticks share a slow inspection and queue at most one follow-up, cancel wins',async()=>{
  const unread=notice({kind:'okta-chat',room:'dm:test',seq:7});
  const responses=[],signals=[];
  const sync=createChatNotificationSync({staff_access:true,active_format:'brew'},{
    getRegistration:async()=>registration([unread]),
    request:(_,__,signal)=>new Promise(resolve=>{signals.push(signal);responses.push(resolve);})
  });
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  const pending=sync.sync(true);await flush();
  for(let i=0;i<9;i++)assert.equal(sync.sync(true),pending);
  assert.equal(signals.length,1);assert.equal(signals[0].aborted,false);
  responses[0]({keep:[0]});assert.equal((await pending).kept,1);await flush();
  assert.equal(signals.length,2);
  const second=sync.sync(true);
  sync.cancel();assert.equal(signals[1].aborted,true);
  responses[1]({keep:[]});await second;await flush();
  assert.equal(signals.length,2);assert.equal(unread.closed,0);
});
