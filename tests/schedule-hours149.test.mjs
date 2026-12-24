import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {transform} from 'esbuild';
const source=readFileSync(new URL('../src/client/schedule-extra-hours.jsx',import.meta.url),'utf8');
const code=(await transform(source+'\nexport {EditHours};',{loader:'jsx',format:'cjs'})).code;
function fixture(area='bar',items=[]){
  const states=[],refs=[];let cursor=0,refCursor=0,send;
  const posts=[],react={createElement:(type,props,...children)=>({type,props:props||{},children}),useEffect(){},useState(initial){const id=cursor++;if(!(id in states))states[id]=initial;return [states[id],value=>states[id]=value];},useRef(initial){const id=refCursor++;return refs[id]??=( {current:initial});}};
  const ui={Dialog:'dialog',Field:'field',Select:'select',FormError:'error',SaveButton:'save',api:async(path,body)=>{posts.push({path,body});return {version:1};},useSubmit:save=>{send=save;return {busy:false,error:'',submit(){}};}};
  const context={module:{exports:{}},exports:{},crypto,require:name=>name==='react'?react:name==='lucide-react'?{Plus:'plus'}:name.includes('shared')?{titleDay:day=>day}:ui};context.exports=context.module.exports;
  vm.runInNewContext(code,context);
  const props={area,dates:['2030-01-01','2030-01-02'],day:'2030-01-01',initial:{},result:{people:[{id:'one',name:'Первый'},{id:'two',name:'Второй'}],items},close(){},saved(){}};
  return {posts,render(){cursor=0;refCursor=0;return context.module.exports.EditHours(props);},send:()=>send()};
}
function nodes(node,type){if(!node||typeof node!=='object')return [];return [...(node.type===type?[node]:[]),...(node.children||[]).flat(Infinity).flatMap(child=>nodes(child,type))];}
test('new positive bar hours require a selected role, include it in retry identity and keep kitchen unchanged',async()=>{
  const h=fixture();let tree=h.render(),inputs=nodes(tree,'input');inputs[0].props.onChange({target:{value:'2'}});tree=h.render();assert.equal(nodes(tree,'save')[0].props.disabled,true);
  const role=nodes(tree,'select').at(-1);assert.equal(role.props.required,true);role.props.onChange({target:{value:'waiter'}});tree=h.render();assert.equal(nodes(tree,'save')[0].props.disabled,false);
  await h.send();await h.send();assert.equal(h.posts[0].path,'schedule/extra-hours');assert.equal(h.posts[0].body.shift_role,'waiter');assert.equal(h.posts[0].body.write_id,h.posts[1].body.write_id);
  nodes(tree,'select').at(-1).props.onChange({target:{value:'barista'}});h.render();await h.send();assert.notEqual(h.posts[1].body.write_id,h.posts[2].body.write_id);
  const kitchen=fixture('kitchen');assert.equal(nodes(kitchen.render(),'select').length,2);await kitchen.send();assert.equal(Object.hasOwn(kitchen.posts[0].body,'shift_role'),false);
});
test('date and employee changes hydrate their own hours and role, history stays unassigned and replacement is explicit',async()=>{
  const h=fixture('bar',[{member_id:'one',day:'2030-01-01',minutes:90,version:2,shift_role:null},{member_id:'one',day:'2030-01-02',minutes:120,version:1,shift_role:'barista'},{member_id:'two',day:'2030-01-02',minutes:45,version:1,shift_role:'waiter'}]);
  let tree=h.render();assert.equal(nodes(tree,'select').at(-1).props.value,'');assert.equal(nodes(tree,'save')[0].props.disabled,false);assert.match(JSON.stringify(tree),/заменит дополнительные часы/);assert.match(JSON.stringify(tree),/Роль не указана/);
  nodes(tree,'select')[1].props.onChange({target:{value:'2030-01-02'}});tree=h.render();assert.equal(nodes(tree,'select').at(-1).props.value,'barista');assert.equal(nodes(tree,'input')[0].props.value,'2');
  nodes(tree,'select')[0].props.onChange({target:{value:'two'}});tree=h.render();assert.equal(nodes(tree,'select').at(-1).props.value,'waiter');assert.equal(nodes(tree,'input')[1].props.value,'45');
  nodes(tree,'input')[0].props.onChange({target:{value:'0'}});nodes(tree,'input')[1].props.onChange({target:{value:'0'}});h.render();await h.send();assert.equal(h.posts[0].body.shift_role,'');
  assert.match(source,/shortDate\(entry.day\).*duration\(entry.minutes\).*roleLabels\[entry.shift_role\]/);
});

test('shared submit error keeps the same role write identity for a manual retry',async()=>{
  const uiSource=readFileSync(new URL('../src/client/ui.jsx',import.meta.url),'utf8');
  const hook=uiSource.slice(uiSource.indexOf('export function useSubmit('),uiSource.indexOf('export function FormError(')).replace('export function','function');
  const states=[],context=vm.createContext({useEffect(){},useLayoutEffect(){},useState:value=>{const state={value};states.push(state);return [value,next=>state.value=next];},useRef:value=>({current:value})});vm.runInContext(hook,context);
  const h=fixture();let tree=h.render();nodes(tree,'input')[0].props.onChange({target:{value:'1'}});nodes(tree,'select').at(-1).props.onChange({target:{value:'waiter'}});h.render();
  let fail=true;const sender=context.useSubmit(async()=>{await h.send();if(fail)throw Error('Нет связи');},()=>{});
  await sender.submit();assert.equal(states[1].value,'Нет связи');assert.equal(states[0].value,false);
  fail=false;await sender.submit();assert.equal(states[1].value,'');assert.equal(h.posts[0].body.write_id,h.posts[1].body.write_id);assert.equal(h.posts[1].body.shift_role,'waiter');
});

test('role field fills the source form at 280/320px and 175% text without overflow or undersized buttons',async()=>{
  const {execFileSync}=await import('node:child_process');
  const h=fixture('bar',[{member_id:'one',day:'2030-01-01',minutes:90,version:1,shift_role:null}]);
  const escape=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
  function html(node){
    if(node==null||node===false)return '';if(Array.isArray(node))return node.map(html).join('');if(typeof node!=='object')return escape(node);
    const children=node.children.map(html).join(''),p=node.props;
    if(node.type==='dialog')return '<div class="scrim"><section class="dialog">'+children+'</section></div>';
    if(node.type==='field')return '<label class="field"><span>'+escape(p.label)+'</span>'+children+'</label>';
    if(node.type==='error')return '';
    if(node.type==='select')return '<span class="selectbox"><select>'+children+'</select><svg aria-hidden="true"></svg></span>';
    const type=node.type==='save'?'button':node.type,attrs=Object.entries(p).filter(([k,v])=>['className','value','type','min','max','step','role','required','disabled'].includes(k)&&v!==false&&v!=null).map(([k,v])=>' '+(k==='className'?'class':k)+'="'+escape(v)+'"').join('');
    return '<'+type+attrs+(node.type==='save'?' class="button primary"':'')+'>'+children+'</'+type+'>';
  }
  const css=['style.css','workspace.css','schedule.css','interactions.css'].filter(name=>{try{readFileSync(new URL('../src/client/'+name,import.meta.url));return true;}catch{return false;}}).map(name=>readFileSync(new URL('../src/client/'+name,import.meta.url),'utf8')).join('\n');
  const output=execFileSync('python3',[new URL('./schedule-hours149-browser.py',import.meta.url).pathname],{input:JSON.stringify({html:html(h.render()),css}),encoding:'utf8'});console.log(output.trim());
});
