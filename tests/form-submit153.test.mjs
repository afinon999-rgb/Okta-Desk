import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {transform} from 'esbuild';

const source=file=>readFileSync(new URL('../src/client/'+file,import.meta.url),'utf8');
const held=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const flush=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
const ui=source('ui.jsx'),hook=ui.slice(ui.indexOf('export function useSubmit('),ui.indexOf('export function FormError(')).replace('export ','');
function hooks(){
  const states=[],effects=[],cleanups=[];let cursor=0;
  const useState=initial=>{const n=cursor++;if(!(n in states))states[n]=typeof initial==='function'?initial():initial;return [states[n],value=>{states[n]=typeof value==='function'?value(states[n]):value;}];};
  const useRef=initial=>{const n=cursor++;return states[n]??(states[n]={current:initial});};
  const useEffect=(fn,deps)=>{const n=cursor++,old=states[n];if(!old||!deps||!deps.every((value,i)=>value===old.deps[i]))effects.push(()=>{old?.cleanup?.();states[n]={deps,cleanup:fn()};cleanups[n]=states[n].cleanup;});};
  const useSubmit=new Function('useState','useRef','useLayoutEffect',hook+';return useSubmit;')(useState,useRef,useEffect);
  const useMemo=(fn,deps)=>{const n=cursor++,old=states[n];if(!old||!deps.every((value,i)=>value===old.deps[i]))states[n]={deps,value:fn()};return states[n].value;};
  return {useState,useRef,useEffect,useMemo,useSubmit,render:fn=>{cursor=0;const result=fn();while(effects.length)effects.shift()();return result;},unmount:()=>{for(const cleanup of cleanups)cleanup?.();}};
}
test('confirmed save plus failed refresh retries only its refresh, with synchronous duplicate-submit locking',async()=>{
  const h=hooks(),gate=held();let posts=0,reads=0,fail=true;const busy=[];
  const save=async()=>{posts++;await gate.promise;return {id:'synthetic'};},refresh=async result=>{assert.equal(result.id,'synthetic');reads++;if(fail)throw Error('Не удалось обновить список.');};
  const render=()=>h.render(()=>h.useSubmit(save,refresh,{confirmSave:true,onBusyChange:value=>busy.push(value)}));
  const first=render().submit();const duplicate=render().submit();await duplicate;assert.equal(posts,1);assert.equal(render().busy,true);
  gate.resolve();await first;let state=render();assert.equal(state.busy,false);assert.equal(state.confirmed,true);assert.match(state.error,/Сохранение подтверждено/);assert.match(state.error,/Обновить список/);assert.equal((state.error.match(/список/gi)||[]).length,2);
  fail=false;await state.submit();state=render();assert.equal(posts,1);assert.equal(reads,2);assert.equal(state.confirmed,false);assert.equal(state.error,'');assert.equal(busy.at(-1),false);
});
test('failed save preserves retry behavior, default hook keeps existing onSuccess side effects',async()=>{
  for(const confirmSave of [false,true]){
    const h=hooks();let posts=0,reads=0,failSave=true;
    const render=()=>h.render(()=>h.useSubmit(async()=>{posts++;if(failSave)throw Error('synthetic offline');return {};},async()=>{reads++;throw Error('synthetic refresh');},{confirmSave}));
    await render().submit();assert.equal(render().confirmed,false);assert.equal(render().error,'synthetic offline');failSave=false;
    await render().submit();await render().submit();assert.equal(reads,2);assert.equal(posts,confirmSave?2:3);
  }
});
test('unmounted submit never applies late success or refresh and releases busy notification',async()=>{
  const h=hooks(),gate=held();let refreshed=0;const busy=[];
  const render=()=>h.render(()=>h.useSubmit(()=>gate.promise,()=>refreshed++,{confirmSave:true,onBusyChange:value=>busy.push(value)}));
  const pending=render().submit();render();h.unmount();gate.resolve({id:'stale'});await pending;assert.equal(refreshed,0);assert.equal(busy.at(-1),false);
});
test('default submit retains its existing callback after unmount',async()=>{
  const h=hooks(),gate=held();let refreshed=0;
  const state=h.render(()=>h.useSubmit(()=>gate.promise,()=>refreshed++));const pending=state.submit();h.unmount();gate.resolve({});await pending;assert.equal(refreshed,1);
});

const element=(type,props,...children)=>({type,props:{...props,children:children.flat(Infinity)}});
const nodes=node=>!node||typeof node!=='object'?[]:[node,...(node.props?.children||[]).flatMap(nodes)];
async function component(code,bindings){const built=await transform(code,{loader:'jsx',format:'cjs'}),module={exports:{}};new Function(...Object.keys(bindings),'module','exports',built.code)(...Object.values(bindings),module,module.exports);return module.exports;}
test('Task, Topic and Profile fields freeze during save and while confirmed refresh is pending',async()=>{
  const forms=source('forms.jsx');
  for(const name of ['TaskForm','TopicForm','ProfileForm'])for(const state of [{busy:true},{confirmed:true},{busy:false,confirmed:false}]){
    const start=forms.indexOf('export function '+name+'('),end=forms.indexOf('\nexport function ',start+1),snippet=forms.slice(start,end<0?undefined:end);
    const bind={React:{createElement:element},useState:initial=>[typeof initial==='function'?initial():initial,()=>{}],useRef:initial=>({current:initial}),useEffect(){},
      useEditor:initial=>[initial,()=>({}),()=>{}],uid:()=> 'synthetic',useSubmit:()=>({...state,error:'',submit(){}}),api(){},areas:{all:'Все'},editAreas:()=>({all:'Все'}),
      topicEmoji:()=> '☕',validTopicEmoji:()=>true,chatRegions:{kmv:'КМВ'},options:()=>[],Field:'field',Select:'select',SaveButton:'save',FormError:'error',EmojiChoices:'emoji',WorkplaceField:'workplace',DateInput:'date',
      defaultRoles:{},canAssignTaskTo:()=>true,canDo:()=>true,shiftForTime:()=>null,shifts:[],repeats:{once:'Один раз'},areaAudience:{all:'Все'},cafeDay:()=> '2026-01-01'};
    const module=await component(snippet,bind),tree=module[name]({viewer:{name:'Synthetic',locations:[]},data:{viewer:{locations:[]},members:[],role_catalog:{},materials:[]},onSaved(){}});
    const fields=nodes(tree).find(n=>n.type==='fieldset');assert.equal(fields.props.disabled,Boolean(state.busy||state.confirmed));
    const save=nodes(tree).find(n=>n.type==='save');if(state.confirmed)assert(save.props.children.includes('Обновить список'));
  }
});
test('role Enter cannot save functions with a pending rate; role counters follow Russian plurals',async()=>{
  const text=source('role-settings.jsx'),h=hooks();let posts=0;
  const snippet=text.slice(text.indexOf('function RoleEditor('),text.indexOf('\nfunction ArchiveRole(')).replace('function RoleEditor(','export function RoleEditor(');
  const bind={React:{createElement:element},useState:h.useState,useSubmit:()=>({busy:false,error:'',submit:()=>posts++,confirmed:false}),
    materialSections:[],materialAreas:()=>[],defaultParticipation:()=>false,groups:[],managementGroup:[],signupRoles:{},roleFunctions:{},areas:{all:'Все'},
    roleCount:(n,one)=>n+' '+one,Dialog:'dialog',Field:'field',Select:'select',SaveButton:'save',FormError:'error',RoleRates:'rates'};
  const module=await component(snippet,bind),props={role:{id:'custom:synthetic',title:'Synthetic',area:'all',lead:false,permissions:[],version:1},owner:true,canSetRates:true,visibleCount:0,assignedCount:0};
  let tree=h.render(()=>module.RoleEditor(props));nodes(tree).find(n=>n.type==='rates').props.onPendingChange(true);nodes(tree).find(n=>n.type==='rates').props.onStateChange('dirty');tree=h.render(()=>module.RoleEditor(props));
  let prevented=false;nodes(tree).find(n=>n.type==='form').props.onSubmit({preventDefault(){prevented=true;}});assert.equal(prevented,true);assert.equal(posts,0);assert.equal(nodes(tree).find(n=>n.type==='save').props.disabled,true);
  const rateHints=()=>nodes(tree).filter(n=>n.props.role==='status').flatMap(n=>n.props.children).filter(value=>typeof value==='string').join(' ');
  assert.match(rateHints(),/Сохраните ставку или верните исходные значения/);assert.match(rateHints(),/и архивированием/);assert.equal((rateHints().match(/Сохраните ставку/g)||[]).length,1);
  for(const phase of ['saving','refreshing','confirmed']){
    nodes(tree).find(n=>n.type==='rates').props.onStateChange(phase);tree=h.render(()=>module.RoleEditor(props));assert.doesNotMatch(rateHints(),/Сохраните ставку/);assert.equal(nodes(tree).find(n=>n.type==='save').props.disabled,true);
  }
  const countSnippet=text.slice(text.indexOf('export function roleCount('),text.indexOf('\nconst managementGroup='));const {roleCount}=await component(countSnippet,{});
  for(const [n,word] of [[0,'аккаунтов'],[1,'аккаунт'],[2,'аккаунта'],[5,'аккаунтов'],[11,'аккаунтов'],[14,'аккаунтов'],[21,'аккаунт'],[22,'аккаунта'],[25,'аккаунтов'],[111,'аккаунтов']])assert.equal(roleCount(n,'аккаунт','аккаунта','аккаунтов'),n+' '+word);
});
test('Dialog busy blocks header, backdrop and Escape, then allows cancellation after failure',async()=>{
  const snippet=ui.slice(ui.indexOf('export function Dialog('),ui.indexOf('\nexport function SaveButton('));
  for(const busy of [true,false]){
    let closed=0,keydown;const root={hidden:false},panel={focus(){},querySelector(){return null;}};
    const bind={React:{createElement:element},useRef:initial=>({current:initial??panel}),useEffect:fn=>fn(),document:{getElementById:id=>id==='root'?root:null,activeElement:null,body:{style:{overflow:''}},querySelector:()=>null,addEventListener:(_name,fn)=>{keydown=fn;}},IconButton:'icon',X:'x'};
    const {Dialog}=await component(snippet,bind),tree=Dialog({title:'Synthetic',busy,onClose:()=>closed++});
    root.hidden=true;
    keydown({key:'Escape',preventDefault(){assert.fail('The hidden dialog must not consume Escape');}});
    assert.equal(closed,0);
    root.hidden=false;
    keydown({key:'Escape',preventDefault(){}});
    assert.equal(closed,busy?0:1);
    closed=0;
    tree.props.onMouseDown({target:tree,currentTarget:tree});nodes(tree).find(n=>n.type==='icon').props.onClick();keydown({key:'Escape',preventDefault(){}});assert.equal(closed,busy?0:3);
  }
});
test('Fest directory reload returns its successful object and rejects an explicitly failed shared refresh',async()=>{
  const text=source('role-settings.jsx'),start=text.indexOf('  async function reload(){',text.indexOf('export function FestTeamSettings(')),end=text.indexOf('\n  return <section',start),code=text.slice(start,end);
  let directory={role_catalog:{synthetic:{}}},fresh={viewer:{id:'synthetic'}},records,error='before';
  const reload=new Function('load','refresh','setError','setRecords',code+';return reload;')(()=>Promise.resolve(directory),()=>Promise.resolve(fresh),value=>error=value,value=>records=value);
  assert.equal(await reload(),directory);assert.equal(records,directory);assert.equal(error,'');fresh=null;await assert.rejects(reload(),/Не удалось обновить список/);fresh=undefined;assert.equal(await reload(),directory);
  // Both TeamSettings paths consume the returned directory object before closing.
  assert.match(text,/saved=\{async\(\)=>\{if\(await refresh\(\)===null\)throw Error\('Не удалось обновить список\.'\);setArchiving/);
  assert.match(text,/saved=\{async\(\)=>\{if\(await refresh\(\)===null\)throw Error\('Не удалось обновить список\.'\);setEditing/);
});
test('group creation and chat invitations retry only the successful write callback and preserve the selected member',async()=>{
  const text=source('direct-chats.jsx'),snippet=text.slice(text.indexOf('export function GroupForm('));
  for(const topic of [undefined,{id:'synthetic-group',group_members:[],group_version:'1'}]){
    const h=hooks(),calls=[];let fail=true,closed=0,navigated=0;
    const bind={React:{createElement:element},useState:h.useState,useRef:h.useRef,useRequestSignal:()=>new AbortController().signal,
      api:async(path,data)=>{calls.push({path,data});return {id:'synthetic-group'};},qFilter:()=>true,roleName:()=> 'Synthetic',goto:()=>navigated++,
      Dialog:'dialog',Field:'field',SearchBox:'search',GroupMembers:'members',Avatar:'avatar',FormError:'error'};
    const module=await component(snippet,bind),props={data:{viewer:{id:'synthetic-viewer'},chat_members:[{id:'synthetic-member',name:'Synthetic'}]},topic,refresh:async()=>fail?null:{rooms:[]},close:()=>closed++};
    const render=()=>h.render(()=>module.GroupForm(props));let tree=render();nodes(tree).find(n=>n.type==='input'&&n.props.type==='checkbox').props.onChange({target:{checked:true}});tree=render();
    await nodes(tree).find(n=>n.type==='form').props.onSubmit({preventDefault(){}});tree=render();assert.equal(calls.length,1);assert.deepEqual(calls[0].data.members,['synthetic-member']);assert.equal(closed,0);assert.equal(navigated,0);
    assert.equal(nodes(tree).find(n=>n.type==='fieldset').props.disabled,true);assert.match(nodes(tree).find(n=>n.type==='error').props.message,/Сохранение подтверждено/);
    fail=false;await nodes(tree).find(n=>n.type==='form').props.onSubmit({preventDefault(){}});assert.equal(calls.length,1);assert.equal(closed,1);assert.equal(navigated,1);
  }
});
test('switching a direct-chat account cancels the old screen, clears busy and never navigates on its late response',async()=>{
  const text=source('direct-chats.jsx'),h=hooks(),gate=held();let calls=0,navigated=0;
  const scopeSource=source('request-signal.js').replace(/^import .*\n/gm,'').replace('export ','');
  const useRequestSignal=new Function('useMemo','useLayoutEffect',scopeSource+';return useRequestSignal;')(h.useMemo,h.useEffect);
  const bind={React:{createElement:element},useState:h.useState,useMemo:h.useMemo,useRef:h.useRef,useEffect:h.useEffect,useRequestSignal,
    filterDirectChats:()=>[],canDirectText:()=>true,qFilter:()=>true,roleName:()=> 'Synthetic',goto:()=>navigated++,
    api:async()=>++calls===1?gate.promise:{id:'fresh'},Dialog:'dialog',SearchBox:'search',Empty:'empty',Avatar:'avatar',FormError:'error',MessageCircle:'icon',PenSquare:'icon',GroupForm:'group'};
  const snippet=text.slice(text.indexOf('export function DirectChats('),text.indexOf('export function GroupForm(')),module=await component(snippet,bind);
  const props={data:{viewer:{id:'synthetic-one',active_format:'brew'},rooms:[],chat_members:[{id:'synthetic-member',name:'Synthetic'}]},lastQuery:{current:''},refresh:async()=>({rooms:[]})};
  const render=()=>h.render(()=>module.DirectChats(props));let tree=render();nodes(tree).find(n=>n.props['aria-label']==='Написать коллеге').props.onClick();tree=render();
  const first=nodes(tree).find(n=>n.type==='button'&&n.props.className==='topic-row').props.onClick();tree=render();assert.equal(nodes(tree).find(n=>n.type==='dialog').props.busy,true);
  props.data={...props.data,viewer:{id:'synthetic-two',active_format:'brew'}};render();tree=render();assert.equal(nodes(tree).find(n=>n.type==='dialog').props.busy,false);
  gate.resolve({id:'stale'});await first;assert.equal(navigated,0);tree=render();await nodes(tree).find(n=>n.type==='button'&&n.props.className==='topic-row').props.onClick();assert.equal(navigated,1);assert.equal(calls,2);h.unmount();
});
test('the detailed expense editor freezes fields and its Dialog while saving, then permits cancellation after an error',async()=>{
  const text=source('expenses.jsx'),snippet=text.slice(text.indexOf('function ExpenseEditor('),text.indexOf('function SpendingBreakdown(')).replace('function ExpenseEditor(','export function ExpenseEditor(');
  for(const busy of [true,false]){
    let closed=0;const bind={React:{createElement:element},useState:initial=>[typeof initial==='function'?initial():initial,()=>{}],useReducer:(_fn,initial)=>[initial,()=>{}],cafeDay:()=> '2026-01-01',
      updateExpenseCategory:()=>{},useExpenseChoice:()=>({category:'other'}),useSubmit:()=>({busy,confirmed:false,error:'synthetic',submit(){}}),walletTitle:()=> 'Synthetic',expenseCategories:{other:'Другое'},
      Dialog:'dialog',Field:'field',Select:'select',SaveButton:'save',FormError:'error',DateInput:'date',Users:'icon',LockKeyhole:'icon'};
    const {ExpenseEditor}=await component(snippet,bind),tree=ExpenseEditor({wallet:{scope:'personal'},month:'2026-01',close:()=>closed++});
    assert.equal(tree.props.busy,busy);assert.equal(nodes(tree).find(n=>n.type==='fieldset').props.disabled,busy);tree.props.onClose();assert.equal(closed,busy?0:1);
  }
  const role=source('role-settings.jsx');assert.match(role,/<Dialog busy=\{profileBusy\} title="Редактировать профиль"/);assert.match(role,/<ProfileForm onBusyChange=\{setProfileBusy\}/);
});

test('topic conflict keeps full input and same operation id while displaying the server reason',async()=>{
 const h=hooks(),forms=source('forms.jsx'),start=forms.indexOf('export function TopicForm('),snippet=forms.slice(start,forms.indexOf('\nasync function readAttachment(',start)),editor=forms.slice(forms.indexOf('function useEditor('),forms.indexOf('\nconst options=')),requests=[];
 const useEditor=new Function('useState',editor+';return useEditor;')(h.useState);
 const reason='Права изменились. Проверьте доступ и повторите попытку.';
 const module=await component(snippet,{React:{createElement:element},useState:h.useState,useRef:h.useRef,useEffect:h.useEffect,useEditor,useSubmit:h.useSubmit,uid:()=> 'same-topic-id',topicEmoji:()=> '☕',validTopicEmoji:()=>true,api:async(_path,payload)=>{requests.push(payload);throw Object.assign(Error(reason),{status:409});},chatRegions:{kmv:'КМВ'},areas:{all:'Все'},options:()=>[],Field:'field',Select:'select',SaveButton:'save',FormError:'error',EmojiChoices:'emoji'});
 const render=()=>h.render(()=>module.TopicForm({onSaved(){throw Error('must not close');}}));let tree=render();
 for(const [kind,value] of [['Название темы','Synthetic title'],['О чём эта тема','Synthetic details']]){
  const field=nodes(tree).find(n=>n.type==='field'&&n.props.label===kind),control=nodes(field).find(n=>['input','textarea'].includes(n.type));control.props.onChange({target:{value}});tree=render();
 }
 await nodes(tree).find(n=>n.type==='form').props.onSubmit();tree=render();assert.equal(nodes(tree).find(n=>n.type==='error').props.message,reason);assert.equal(nodes(tree).find(n=>n.type==='fieldset').props.disabled,false);
 assert.equal(nodes(tree).find(n=>n.type==='input'&&n.props.placeholder==='Например, сезонное меню').props.value,'Synthetic title');assert.equal(nodes(tree).find(n=>n.type==='textarea').props.value,'Synthetic details');await nodes(tree).find(n=>n.type==='form').props.onSubmit();assert.equal(requests.length,2);assert.deepEqual(requests[0],requests[1]);assert.equal(requests[0].id,'same-topic-id');
});

test('report final save keeps one visible saving message, a named progress bar and disabled controls',async()=>{
 const h=hooks(),gate=held(),staff=source('staff-desk.jsx');let save;
 const buttonCode=ui.slice(ui.indexOf('export function SaveButton('),ui.indexOf('export function Filters('));
 const {SaveButton}=await component(buttonCode,{React:{createElement:element},LoaderCircle:'spinner',Check:'check'});
 const code=staff.slice(staff.indexOf('async function appendReportMedia('),staff.indexOf('function ReportFeedback('))+'\nexport {ReportEditor};';
 const {ReportEditor}=await component(code,{React:{createElement:element},useState:h.useState,useRef:h.useRef,useEffect:h.useEffect,
  useReportSubmit:callback=>{save=callback;return {busy:true,error:'',submit(){},pending:()=>true};},
  crypto:{randomUUID:()=> 'synthetic-report'},Dialog:'dialog',ImagePlus:'image',Play:'play',X:'close',IconButton:'icon',FormError:'error',SaveButton,
  sendCompatiblePhotoForm:()=>gate.promise,api(){},reportImageLimit:1024,forgetFileUploads(){}});
 const render=()=>h.render(()=>ReportEditor({item:{id:'synthetic-report',description:'Синтетическое обращение'},close(){},saved(){}}));
 render();const pending=save();let tree=render();
 const picker=nodes(tree).find(n=>n.type?.name==='ReportPhotoPicker');
 assert.equal(nodes(picker.type(picker.props)).find(n=>n.type==='input').props.disabled,true);
 const progress=nodes(tree).find(n=>n.type==='progress');assert.equal(progress.props.value,100);assert.equal(progress.props.max,100);
 assert.equal(progress.props['aria-label'],'Сохранение обращения');
 const status=nodes(tree).find(n=>n.props.role==='status');assert(status);assert(!nodes(status).some(n=>n.type==='span'));
 const button=nodes(tree).find(n=>n.type===SaveButton),renderedButton=SaveButton(button.props);
 const text=node=>typeof node==='string'?node:!node||typeof node!=='object'?'':(node.props.children||[]).map(text).join('');
 const visibleText=text(tree).replace(text(button),'')+text(renderedButton);
 assert.equal((visibleText.match(/Сохраняем…/g)||[]).length,1);
 assert.equal(renderedButton.props.disabled,true);assert.equal(renderedButton.props['aria-busy'],true);
 assert.equal(nodes(tree).find(n=>n.type==='textarea').props.disabled,true);
 gate.resolve({id:'synthetic-report'});await pending;tree=render();assert(!nodes(tree).some(n=>n.type==='progress'));
});
