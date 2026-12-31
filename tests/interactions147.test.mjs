import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {activityNotice} from '../src/client/activity-notice.js';
import {refreshRequests,shareSnapshot} from '../src/client/refresh.js';

const item=(seq,created_at=100)=>({seq,created_at});
test('read latest never rings; first launch baselines history and later unread survives wake',()=>{
  assert.deepEqual(activityNotice({latest:item(10),items:[]},0,true,200),{through:10,item:null});
  assert.equal(activityNotice({latest:item(10),items:[item(9)]},0,true,200).item,null);
  assert.equal(activityNotice({latest:item(11),items:[item(11,201)]},10,true,200).item.seq,11);
  assert.equal(activityNotice({latest:item(12),items:[item(12,150)]},11,false,200).item.seq,12);
  assert.equal(activityNotice({latest:item(12),items:[item(12)]},12,false,200).item,null);
  assert.equal(activityNotice({latest:item(12),items:[item(12)]},0,false,200).item.seq,12);
});

test('report submission shares a synchronous lock, retains errors, and ignores success after unmount',async()=>{
  const source=readFileSync(new URL('../src/client/staff-desk.jsx',import.meta.url),'utf8');
  const hook=source.slice(source.indexOf('function useReportSubmit('),source.indexOf('async function appendReportMedia('));
  const cleanups=[],states=[];
  const ctx=vm.createContext({useRef:value=>({current:value}),useState:value=>{const state={value};states.push(state);return [value,next=>{state.value=next;}];},useEffect:fn=>{cleanups.push(fn());}});
  vm.runInContext(hook,ctx);
  let resolve,saves=0,success=0;const shared={current:false};
  const a=ctx.useReportSubmit(()=>{saves++;return new Promise(done=>{resolve=done;});},()=>success++,shared);
  const b=ctx.useReportSubmit(()=>{saves++;},()=>success++,shared);
  const pending=a.submit();assert.equal(a.pending(),true);await b.submit();assert.equal(saves,1);
  cleanups[0]();resolve();await pending;assert.equal(success,0);assert.equal(shared.current,false);
  const failed=ctx.useReportSubmit(()=>Promise.reject(Error('offline')),()=>success++,shared);
  await failed.submit();assert.equal(states.at(-1).value,'offline');assert.equal(shared.current,false);
});

test('dialog and feedback retain accessible busy controls and focus boundaries',()=>{
  const ui=readFileSync(new URL('../src/client/ui.jsx',import.meta.url),'utf8');
  assert.match(ui,/summary,\[tabindex\]/);assert.match(ui,/x.tabIndex>=0/);assert.match(ui,/aria-busy=\{Boolean\(busy\)\}/);
  const staff=readFileSync(new URL('../src/client/staff-desk.jsx',import.meta.url),'utf8');
  assert.match(staff,/if\(!lock.current\)close\(\)/);assert.match(staff,/<ReportDetail key=\{modal.id\}/);
  const app=readFileSync(new URL('../src/client/app.jsx',import.meta.url),'utf8');assert.doesNotMatch(app,/localTabTransition/);
});

test('activity hook persists an account watermark, suppresses historical restart, and retains unread after background',async()=>{
  const source=readFileSync(new URL('../src/client/activity.jsx',import.meta.url),'utf8');
  const hook=source.slice(source.indexOf('export function useActivity('),source.indexOf('function contextFor(')).replace('export function','function');
  const storage=new Map(),rings=[];
  let feed={latest:item(10),items:[item(10)]};
  async function launch(id,format='brew',broken=false){
    const polls=[],states=[],cleanups=[],doc={hidden:false,addEventListener(){},removeEventListener(){}};
    const ctx=vm.createContext({activityNotice,Date,Map,Number,Boolean,String,Promise,empty:{items:[],total:0},
      useState:value=>{const state={value:typeof value==='function'?value():value};states.push(state);return [state.value,next=>{state.value=typeof next==='function'?next(state.value):next;}];},
      useRef:value=>({current:value}),useCallback:fn=>fn,useMemo:fn=>fn(),useEffect:fn=>{cleanups.push(fn());},
      refreshRequests,shareSnapshot,
      createChatNotificationSync:()=>({sync:async()=>{},cancel(){}}),apiWithTimeout:(path,_,timeout,options)=>{
        assert.equal(path,'activity?chat=all');assert.ok(Object.hasOwn(options,'previous'));
        return {result:Promise.resolve({value:feed,etag:''})};
      },
      document:doc,window:{addEventListener(){},removeEventListener(){}},navigator:{},
      pollWhileVisible:(_,wake,hide)=>{polls.push({wake,hide});return ()=>{};},localStorage:{getItem:key=>{if(broken)throw Error('denied');return storage.get(key);},setItem:(key,value)=>{if(broken)throw Error('denied');storage.set(key,value);}}
    });
    vm.runInContext(hook,ctx);const result=ctx.useActivity({id,home_format:format,active_format:format,staff_access:true},seq=>rings.push([id,format,seq]));
    await result.refresh();return {result,states,cleanups,doc,polls};
  }
  let run=await launch('first');assert.equal(rings.length,0);assert.equal(run.states[1].value,null);
  feed={latest:item(11),items:[item(11)]};await run.result.refresh();assert.equal(rings.length,1);
  run.result.hide();await run.result.refresh();assert.equal(run.states[1].value,null);
  for(const cleanup of run.cleanups)cleanup?.();
  run=await launch('first');assert.equal(rings.length,1);
  run.doc.hidden=true;run.polls[0].hide();
  feed={latest:item(12),items:[item(12)],total:1};
  run.doc.hidden=false;await run.result.refresh();assert.equal(run.states[0].value.total,1);assert.equal(rings.length,2);
  feed={latest:item(13),items:[]};await run.result.refresh();assert.equal(rings.length,2);assert.equal(run.states[1].value,null);
  await launch('first','fest');await launch('second');await launch('denied','brew',true);assert.equal(rings.length,2);
  assert.equal(storage.get('okta-chat-alert/first/brew'),'13');assert.equal(storage.get('okta-chat-alert/first/fest'),'13');
});

test('modal-hidden notices retain errors and task reminders while ordinary confirmations expire',()=>{
  const app=readFileSync(new URL('../src/client/app.jsx',import.meta.url),'utf8');
  const expression=app.match(/const notify=useCallback\((\(message,task=null,kind=task\?'task':'status'\)=>\{[^\n]*?\}),\[\]\);/)[1];
  const timers=new Map();let value,counter=0;const toastTimer={current:null};
  const ctx=vm.createContext({toastTimer,setToast:next=>{value=next;},clearTimeout:id=>timers.delete(id),setTimeout:(fn,delay)=>{const id=++counter;timers.set(id,{fn,delay});return id;}});
  const notify=vm.runInContext(expression,ctx);
  notify('Материал сохранён');assert.equal(timers.size,1);assert.equal([...timers.values()][0].delay,4200);
  notify('Пора выполнить', {id:'task'});assert.equal(value.kind,'task');assert.equal(timers.size,0);
  notify('Нет связи',null,'error');assert.equal(value.kind,'error');assert.equal(timers.size,0);
  const css=readFileSync(new URL('../src/client/interactions.css',import.meta.url),'utf8');
  assert.match(css,/body:has\(\.scrim,\[role=dialog\]:not\(\[hidden\]\),dialog\[open\]\) \.toast \{display:none\}/);
  assert.doesNotMatch(css,/pointer-events:none/);
});

test('a failed task toggle remains inline through modal lifetime and a successful retry clears its contextual error',async()=>{
  const app=readFileSync(new URL('../src/client/app.jsx',import.meta.url),'utf8');
  const action=app.slice(app.indexOf(' async function toggle('),app.indexOf(' const show='));
  const errors={},notices=[];let fail=true;
  const ctx=vm.createContext({day:'2026-12-22',Set,togglePending:{current:new Set()},setPending:()=>{},setToggleErrors:update=>Object.assign(errors,update(errors)),
    api:async()=>{if(fail)throw Error('offline');},currentRefresh:{current:()=>assert.fail('stale home query')},notify:(...args)=>notices.push(args)});
  vm.runInContext(action,ctx);await ctx.toggle({id:'local-task',branch:'fixture'},true);
  assert.equal(errors['local-task@2026-12-22'],'offline');assert.equal(notices.at(-1)[2],'error');
  fail=false;let diaryReads=0;
  const completion=ctx.toggle({id:'local-task',branch:'fixture'},true);
  ctx.currentRefresh.current=async()=>{diaryReads++;};
  await completion;assert.equal(diaryReads,1);assert.equal(errors['local-task@2026-12-22'],'');
  assert.match(app,/error=\{toggleErrors\[task.id\+'@'\+day\]\}/);
  const views=readFileSync(new URL('../src/client/views.jsx',import.meta.url),'utf8');
  const detail=views.slice(views.indexOf('export function TaskDetail('),views.indexOf('export function Team('));assert.match(detail,/<FormError message=\{error\}\/>/);
  const material=views.slice(views.indexOf('export function MaterialDetail('),views.indexOf('function WeekPicker('));
  assert(material.indexOf('</article>')<material.indexOf('{confirm&&<Dialog'));
});

test('material save confirms only the matching card revision and preserves existing errors and reminders',async()=>{
  const app=readFileSync(new URL('../src/client/app.jsx',import.meta.url),'utf8');
  const action=app.slice(app.indexOf(' async function saved('),app.indexOf(' const unread='));
  for(const previous of [{kind:'task',message:'Напоминание',task:{id:'local-task'}},{kind:'error',message:'offline'}]){
    let notice=previous,confirmation=null,closed=false;const routes=[];
    const ctx=vm.createContext({refresh:async()=>({}),setDialog:value=>{closed=value===null;},setMaterialConfirmation:value=>{confirmation=value;},goto:(...args)=>routes.push(args),notify:message=>{notice={message};}});
    vm.runInContext(action,ctx);await ctx.saved('material',{id:'card-fixture',version:2});
    assert.equal(notice,previous);assert.equal(closed,true);assert.equal(confirmation.id,'card-fixture');assert.equal(confirmation.version,2);
    assert.deepEqual(routes,[['materials','card-fixture']]);
    const expression=app.match(/<MaterialDetail card=\{card\} saved=\{([^}]+)\}/)[1];
    for(const [card,expected] of [[{id:'card-fixture',version:2},true],[{id:'other-card',version:2},false],[{id:'card-fixture',version:3},false]]){
      assert.equal(vm.runInNewContext(expression,{materialConfirmation:confirmation,card}),expected);
    }
  }
  const views=readFileSync(new URL('../src/client/views.jsx',import.meta.url),'utf8');
  assert.match(views,/<span aria-hidden="true" style=\{\{gridArea:'1 \/ 1',visibility:'hidden'\}\}>Материал сохранён<\/span>/);
  assert.match(views,/<span role="status" style=\{\{gridArea:'1 \/ 1'\}\}>\{saved\?'Материал сохранён':null\}<\/span>/);
  assert.match(app,/setMaterialConfirmation\(null\)/);
});

test('successful saves that navigate keep feedback on the destination while same-page saves stay visible',async()=>{
  const app=readFileSync(new URL('../src/client/app.jsx',import.meta.url),'utf8');
  const action=app.slice(app.indexOf(' async function saved('),app.indexOf(' const unread='));
  const log=[];
  const ctx=vm.createContext({refresh:async()=>({tasks:[]}),setDialog:()=>{},setChatFilters:()=>{},allTopics:{},day:'2026-12-27',
    goto:(...args)=>log.push(args),gotoTasks:(...args)=>log.push(args),notify:text=>log.push(text)});
  vm.runInContext(action,ctx);
  await ctx.saved('topic',{id:'topic',region:'kmv'});
  await ctx.saved('task',{id:'task',branch:'fixture'});
  await ctx.saved('profile',{});
  assert.deepEqual(log,[['topics','topic','','kmv'],'Тема создана',['fixture','task','2026-12-27'],'Задача сохранена','Профиль сохранён']);
});
