import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {transform} from 'esbuild';
const source=readFileSync(new URL('../src/client/payroll.jsx',import.meta.url),'utf8');
const code=(await transform(source.slice(source.indexOf('export function RoleRates'),source.indexOf('export default function Payroll')),{loader:'jsx',format:'cjs'})).code;
function harness(){
 const states=[],effects=[],layouts=[];let cursor=0,pending=false,rateBusy=false,calls=[],rates=[],saveGate,failedGets=0;
 const equal=(a,b)=>a&&b&&a.length===b.length&&a.every((v,i)=>v===b[i]);
 const hook=(fn,deps,queue)=>{const index=cursor++;if(!equal(states[index]?.deps,deps)){queue.push(()=>{states[index]?.cleanup?.();states[index]={deps,cleanup:fn()};});}};
 const React={useRef:initial=>{const index=cursor++;return states[index]??(states[index]={current:initial});},createElement:(type,props,...children)=>({type,props:{...props,children:children.flat(Infinity)}}),useLayoutEffect:(fn,deps)=>hook(fn,deps,layouts)};
 const useState=initial=>{const index=cursor++;if(!(index in states))states[index]=typeof initial==='function'?initial():initial;return [states[index],value=>{states[index]=typeof value==='function'?value(states[index]):value;}];};
 const api=async(path,data)=>{calls.push({path,data});if(data){if(saveGate)await saveGate;rates=[{city:data.city,day:data.day,body:'saved',values:{base:Number(data.base)*100,morning:null,evening:null}}];return {};}if(failedGets>0){failedGets--;throw Error('synthetic read failure');}return {rates};};
 const module={exports:{}};new Function('useRequestSignal','React','useState','useEffect','api','defaultStart','fields','cities','Field','Select','Banknote','Save','date','money','module','exports',code)(()=>new AbortController().signal,React,useState,(fn,deps)=>hook(fn,deps,effects),api,()=> '2026-12-19',{base:'За смену',morning:'Утро',evening:'Вечер'},{pyatigorsk:'Пятигорск'},'field','select','icon','icon',v=>v,v=>String(v),module,module.exports);
 const notify=value=>{pending=value;},notifyBusy=value=>{rateBusy=value;};let tree;
 const render=()=>{cursor=0;tree=module.exports.RoleRates({role:{id:'custom:synthetic'},onPendingChange:notify,onBusyChange:notifyBusy});while(layouts.length)layouts.shift()();while(effects.length)effects.shift()();return tree;};
 const nodes=(n,p)=>!n||typeof n!=='object'?[]:[...(p(n)?[n]:[]),...(n.props.children||[]).flatMap(c=>nodes(c,p))];
 const settle=async()=>{for(let i=0;i<8;i++){await Promise.resolve();render();}};
 const button=label=>nodes(tree,n=>n.type==='button'&&n.props.children.includes(label))[0];
 const input=()=>nodes(tree,n=>n.type==='input'&&n.props.inputMode==='decimal')[0];
 render();return {render,settle,button,input,get pending(){return pending;},get busy(){return rateBusy;},get calls(){return calls;},set gate(value){saveGate=value;},set failGets(value){failedGets=value;},status:()=>nodes(tree,n=>n.props.role==='status')[0].props.children.join('')};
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
