import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {transform} from 'esbuild';
const source=readFileSync(new URL('../src/client/payroll.jsx',import.meta.url),'utf8');
const code=(await transform(source.slice(source.indexOf('export function RoleRates'),source.indexOf('export default function Payroll')),{loader:'jsx',format:'cjs'})).code;
function harness(){
 const states=[],effects=[],layouts=[];let cursor=0,pending=false,rateBusy=false,phase='clean',calls=[],rates=[],saveGate,readGate,failedGets=0;
 const equal=(a,b)=>a&&b&&a.length===b.length&&a.every((v,i)=>v===b[i]);
 const hook=(fn,deps,queue)=>{const index=cursor++;if(!equal(states[index]?.deps,deps)){queue.push(()=>{states[index]?.cleanup?.();states[index]={deps,cleanup:fn()};});}};
 const React={useRef:initial=>{const index=cursor++;return states[index]??(states[index]={current:initial});},createElement:(type,props,...children)=>({type,props:{...props,children:children.flat(Infinity)}}),useLayoutEffect:(fn,deps)=>hook(fn,deps,layouts)};
 const useState=initial=>{const index=cursor++;if(!(index in states))states[index]=typeof initial==='function'?initial():initial;return [states[index],value=>{states[index]=typeof value==='function'?value(states[index]):value;}];};
 const api=async(path,data)=>{calls.push({path,data});if(data){if(saveGate)await saveGate;rates=[{city:data.city,day:data.day,body:'saved',values:{base:Number(data.base)*100,morning:null,evening:null}}];return {};}if(readGate)await readGate;if(failedGets>0){failedGets--;throw Error('synthetic read failure');}return {rates};};
 const module={exports:{}};new Function('useRequestSignal','React','useState','useEffect','api','defaultStart','fields','cities','Field','Select','Banknote','Save','RefreshCw','date','money','module','exports',code)(()=>new AbortController().signal,React,useState,(fn,deps)=>hook(fn,deps,effects),api,()=> '2026-12-19',{base:'За смену',morning:'Утро',evening:'Вечер'},{pyatigorsk:'Пятигорск'},'field','select','icon','icon','refresh',v=>v,v=>String(v),module,module.exports);
 const notify=value=>{pending=value;},notifyBusy=value=>{rateBusy=value;},notifyState=value=>{phase=value;};let tree;
 const render=()=>{cursor=0;tree=module.exports.RoleRates({role:{id:'custom:synthetic'},onPendingChange:notify,onBusyChange:notifyBusy,onStateChange:notifyState});while(layouts.length)layouts.shift()();while(effects.length)effects.shift()();return tree;};
 const nodes=(n,p)=>!n||typeof n!=='object'?[]:[...(p(n)?[n]:[]),...(n.props.children||[]).flatMap(c=>nodes(c,p))];
 const settle=async()=>{for(let i=0;i<8;i++){await Promise.resolve();render();}};
 const button=label=>nodes(tree,n=>n.type==='button'&&n.props.children.includes(label))[0];
 const input=()=>nodes(tree,n=>n.type==='input'&&n.props.inputMode==='decimal')[0];
 render();return {render,settle,button,input,get pending(){return pending;},get busy(){return rateBusy;},get phase(){return phase;},get tree(){return tree;},get calls(){return calls;},set gate(value){saveGate=value;},set readGate(value){readGate=value;},set failGets(value){failedGets=value;},status:()=>nodes(tree,n=>n.props.role==='status')[0].props.children.join('')};
}
test('rate draft blocks archive through collapse, restores on baseline, and stays blocked until save plus revalidation finishes',async()=>{
 const h=harness();h.button('Ставки по городам').props.onClick();await h.settle();assert.equal(h.calls.length,1);
 h.input().props.onChange({target:{value:'1741'}});h.render();assert.equal(h.pending,true);
 h.button('Свернуть').props.onClick();await h.settle();assert.equal(h.pending,true);h.button('Ставки по городам').props.onClick();await h.settle();assert.equal(h.input().props.value,'1741');assert.equal(h.calls.length,1);
 h.input().props.onChange({target:{value:''}});h.render();assert.equal(h.pending,false);
 h.input().props.onChange({target:{value:'1741'}});h.render();let release;h.gate=new Promise(resolve=>release=resolve);
 const saving=h.button('Сохранить ставку').props.onClick(),duplicate=h.button('Сохранить ставку').props.onClick();await duplicate;h.render();assert.equal(h.pending,true);assert.equal(h.busy,true);assert.equal(h.input().props.disabled,true);release();await saving;await h.settle();assert.equal(h.pending,false);assert.equal(h.input().props.value,'1741');assert.equal(h.calls.filter(c=>c.data).length,1);assert.equal(h.busy,false);
 h.input().props.onChange({target:{value:'1742'}});h.render();assert.equal(h.pending,true);h.input().props.onChange({target:{value:'1741'}});h.render();assert.equal(h.pending,false);
});
test('a failed rate save keeps the draft and archive blocked until its values are restored',async()=>{
 const h=harness();h.button('Ставки по городам').props.onClick();await h.settle();h.input().props.onChange({target:{value:'1741'}});h.render();let reject;h.gate=new Promise((_resolve,no)=>reject=no);const saving=h.button('Сохранить ставку').props.onClick();h.render();reject(Error('synthetic'));await saving;await h.settle();assert.equal(h.pending,true);assert.equal(h.input().props.value,'1741');h.input().props.onChange({target:{value:''}});h.render();assert.equal(h.pending,false);
});
test('failed initial rate load retries on reopen, and post-save read failure reports the committed save honestly',async()=>{
 const h=harness();h.failGets=1;h.button('Ставки по городам').props.onClick();await h.settle();assert(h.status().includes('synthetic read failure'));assert(h.input().props.disabled);h.button('Свернуть').props.onClick();h.render();h.button('Ставки по городам').props.onClick();await h.settle();assert.equal(h.calls.length,2);assert.equal(h.input().props.disabled,false);
 h.input().props.onChange({target:{value:'1741'}});h.render();h.failGets=1;await h.button('Сохранить ставку').props.onClick();await h.settle();assert(h.status().includes('Ставка сохранена, но список не обновился'));assert.equal(h.pending,true);assert.equal(h.input().props.value,'1741');await h.button('Обновить список').props.onClick();await h.settle();assert.equal(h.pending,false);assert.equal(h.input().props.value,'1741');assert.equal(h.calls.filter(call=>call.data).length,1);
});
test('role editor includes pending rates in its archive guard and preserves its other dirty guard',()=>{
 const editor=readFileSync(new URL('../src/client/role-settings.jsx',import.meta.url),'utf8');assert.match(editor,/archiveBlocked=dirty\|\|busy\|\|ratesPending\|\|/);assert.match(editor,/<RoleRates role=\{role\} onPendingChange=\{setRatesPending\}/);
});

test('confirmed rate shows refresh status above its refresh action, including a collapsed retry, without another write',async()=>{
 const h=harness();h.button('Ставки по городам').props.onClick();await h.settle();h.input().props.onChange({target:{value:'1741'}});h.render();assert.equal(h.phase,'dirty');
 let release;h.readGate=new Promise(resolve=>release=resolve);h.failGets=1;const saving=h.button('Сохранить ставку').props.onClick();await h.settle();assert.equal(h.phase,'refreshing');assert.equal(h.status(),'Обновляем список…');assert.equal(h.input().props.disabled,true);
 release();await saving;await h.settle();assert.equal(h.phase,'confirmed');assert.match(h.status(),/Ставка сохранена, но список не обновился/);
 const action=h.button('Обновить список');assert.equal(action.props.children.find(child=>child?.type==='refresh').type,'refresh');
 const form=h.tree.props.children.find(child=>child?.props?.className==='ops-pay-form'),children=form.props.children;assert(children.findIndex(child=>child?.props?.role==='status')<children.indexOf(action));
 h.button('Свернуть').props.onClick();h.render();assert.equal(h.phase,'confirmed');assert.match(h.status(),/Откройте «Ставки по городам»/);assert.doesNotMatch(h.status(),/Сохраните ставку/);
 h.button('Ставки по городам').props.onClick();h.render();await h.button('Обновить список').props.onClick();await h.settle();assert.equal(h.phase,'clean');assert.equal(h.calls.filter(call=>call.data).length,1);
});

test('confirmed status and refresh action stay together at 280px and 165 percent text',async()=>{
 const h=harness();h.button('Ставки по городам').props.onClick();await h.settle();h.input().props.onChange({target:{value:'1741'}});h.render();h.failGets=1;await h.button('Сохранить ставку').props.onClick();await h.settle();
 const escape=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
 const html=node=>{
  if(node==null||node===false)return '';if(Array.isArray(node))return node.map(html).join('');if(typeof node!=='object')return escape(node);
  const p=node.props,children=html(p.children);if(node.type==='field')return '<label class="field"><span>'+escape(p.label)+'</span>'+children+'</label>';
  if(node.type==='select')return '<span class="selectbox"><select>'+children+'</select></span>';
  if(node.type==='icon'||node.type==='refresh')return '<svg width="16" height="16" aria-hidden="true"></svg>';
  const attrs=Object.entries(p).filter(([key,value])=>['className','value','type','role','disabled'].includes(key)&&value!==false&&value!=null).map(([key,value])=>' '+(key==='className'?'class':key)+'="'+escape(value)+'"').join('');return '<'+node.type+attrs+'>'+children+'</'+node.type+'>';
 };
 const css=['style.css','workspace.css'].map(name=>readFileSync(new URL('../src/client/'+name,import.meta.url),'utf8')).join('\n');
 const {execFileSync}=await import('node:child_process');
 const script=`import json,sys,os,shutil
from playwright.sync_api import sync_playwright
payload=json.load(sys.stdin)
with sync_playwright() as pw:
 for engine,path in [(pw.chromium,os.getenv('CHROMIUM_PATH') or shutil.which('chromium')),(pw.webkit,os.getenv('WEBKIT_PATH') or None)]:
  browser=engine.launch(executable_path=path)
  page=browser.new_page(viewport={'width':280,'height':852})
  page.route('**/*',lambda route:route.abort())
  page.set_content('<style>'+payload['css']+'</style><div class="scrim"><section class="dialog"><form class="form role-editor">'+payload['html']+'</form></section></div>')
  page.evaluate('document.documentElement.style.fontSize="165%"')
  page.get_by_role('button',name='Обновить список',exact=True).scroll_into_view_if_needed()
  result=page.evaluate('''()=>{const s=document.querySelector('[role=status]'),b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='Обновить список'),sr=s.getBoundingClientRect(),br=b.getBoundingClientRect();return {overflow:document.documentElement.scrollWidth>innerWidth+1,statusTop:sr.top,statusBottom:sr.bottom,buttonTop:br.top,buttonBottom:br.bottom,height:br.height,viewport:innerHeight}}''')
  assert not result['overflow'] and result['statusTop']>=0 and result['statusBottom']<=result['buttonTop']+1 and result['buttonBottom']<=result['viewport']+1 and result['height']>=44,(engine.name,result)
  browser.close()
  print(engine.name+' rate status and refresh visible at 280px/165%')`;
 const output=execFileSync('python3',['-c',script],{input:JSON.stringify({html:html(h.tree),css}),encoding:'utf8'});console.log(output.trim());
});
