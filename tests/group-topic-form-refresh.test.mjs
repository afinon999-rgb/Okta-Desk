import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {transform} from 'esbuild';

const next=()=>new Promise(resolve=>setImmediate(resolve));
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const element=(type,props,...children)=>({type,props:{...props,children:children.flat(Infinity)}});
const nodes=node=>!node||typeof node!=='object'?[]:[node,...(node.props?.children||[]).flatMap(nodes)];

async function fixture(){
  const source=(await readFile(new URL('../src/client/group-topics.jsx',import.meta.url),'utf8'))
    .replace(/^import .*\n/gm,'').replace('function GroupTopicForm(','export function GroupTopicForm(');
  const built=await transform(source,{loader:'jsx',format:'cjs',target:'es2022'});
  const writes=[],reads=[],navigation=[],closed=[];
  let hooks=[],index=0,effects=[];
  const useState=initial=>{const key=index++;if(!(key in hooks))hooks[key]=typeof initial==='function'?initial():initial;return [hooks[key],value=>{hooks[key]=typeof value==='function'?value(hooks[key]):value;}];};
  const useRef=current=>{const key=index++;return hooks[key]??={current};};
  const useEffect=(run,deps)=>{const key=index++,previous=hooks[key];if(!previous||deps.some((dep,i)=>dep!==previous.deps[i]))effects.push(()=>{previous?.cleanup?.();hooks[key]={deps,cleanup:run()};});};
  const bindings={React:{createElement:element},useState,useRef,useEffect,crypto,
    api:(path,body)=>{const pending=deferred();writes.push({path,body,...pending});return pending.promise;},
    goto:(...args)=>navigation.push(args),validTopicEmoji:()=>true,canParticipate:viewer=>viewer.participates!==false,
    Dialog:()=>{},EmojiChoices:()=>{},Empty:()=>{},FormError:()=>{},IconButton:()=>{},TopicIcon:()=>{},ChatListRow:()=>{},
    ArrowDown:()=>{},ArrowUp:()=>{},ChevronLeft:()=>{},ListOrdered:()=>{},MessagesSquare:()=>{},Plus:()=>{}};
  const module={exports:{}};
  new Function(...Object.keys(bindings),'module','exports',built.code)(...Object.values(bindings),module,module.exports);
  const refresh=()=>{const pending=deferred();reads.push(pending);return pending.promise;};
  const props={parent:{id:'group-a',title:'Тестовая группа'},topics:[],allowed:true,refresh,onClose:()=>closed.push(true)};
  let tree;
  const render=(component=module.exports.GroupTopicForm,input=props)=>{index=0;tree=component(input);for(const run of effects.splice(0))run();return tree;};
  const submit=()=>nodes(tree).find(node=>node.type==='form').props.onSubmit({preventDefault(){}});
  const title=value=>nodes(tree).find(node=>node.type==='input'&&node.props.placeholder).props.onChange({target:{value}});
  const result=()=>({id:'gtopic:'+writes[0].body.id,parent_id:'group-a',kind:'group_topic'});
  const unmount=()=>{for(const hook of hooks)hook?.cleanup?.();hooks=[];effects=[];};
  const error=()=>nodes(tree).find(node=>node.props.message)?.props.message;
  render();title('Синтетическая тема');render();
  return {props,writes,reads,navigation,closed,render,submit,result,unmount,error,nodes:()=>nodes(tree),...module.exports};
}

test('a newer visible group list confirms a saved topic once when the write refresh is superseded',async()=>{
  const f=await fixture();const sending=f.submit();assert.equal(f.writes.length,1);
  assert.equal(f.writes[0].path,'group-topic');f.writes[0].resolve(f.result());await next();f.render();
  assert.equal(f.reads.length,1);assert.equal(f.navigation.length,0);
  // The pending write refresh has lost its ticket to the delayed read receipt.
  // The winning state has already updated the parent's accessible topics.
  f.props.topics=[f.result()];f.render();
  assert.deepEqual(f.navigation,[['topics',f.result().id]]);assert.equal(f.closed.length,1);
  f.reads[0].resolve(null);await sending;f.render();f.props.topics=[{...f.result()}];f.render();
  assert.equal(f.navigation.length,1);assert.equal(f.closed.length,1);assert.equal(f.writes.length,1);f.unmount();
});

test('after a saved write, retry refreshes only the list and ignores unconfirmed fresh return values',async()=>{
  const f=await fixture();const sending=f.submit();f.writes[0].resolve(f.result());await next();
  f.reads[0].reject(Error('Read failed'));await sending;f.render();assert.match(f.error(),/сохранена/);
  assert(f.nodes().some(node=>node.type==='button'&&node.props.children.includes('Повторить')));
  const retry=f.submit();assert.equal(f.writes.length,1);assert.equal(f.reads.length,2);
  f.reads[1].resolve({rooms:[f.result()]});await retry;f.render();
  assert.equal(f.navigation.length,0);assert.equal(f.closed.length,0);
  f.props.topics=[{...f.result(),parent_id:'other-group'},{...f.result(),id:'other-topic'},{...f.result(),kind:'private_group'}];f.render();
  assert.equal(f.navigation.length,0);
  f.props.topics=[f.result()];f.props.allowed=false;f.render();assert.equal(f.navigation.length,0);
  f.props.allowed=true;f.render();assert.equal(f.navigation.length,1);assert.equal(f.writes.length,1);f.unmount();
});

test('a denied creation never navigates even if a list happens to contain the requested id',async()=>{
  for(const status of [401,403]){
    const f=await fixture();const sending=f.submit();f.props.topics=[f.result()];f.render();
    f.writes[0].reject(Object.assign(Error('Доступ закрыт'),{status}));await sending;f.render();
    assert.equal(f.reads.length,0);assert.equal(f.navigation.length,0);assert.equal(f.closed.length,0);assert.equal(f.error(),'Доступ закрыт');f.unmount();
  }
});

test('leaving during the write or its read prevents a late close or redirect',async()=>{
  for(const duringWrite of [true,false]){
    const f=await fixture();const sending=f.submit();
    if(duringWrite){f.unmount();f.writes[0].resolve(f.result());}
    else{f.writes[0].resolve(f.result());await next();f.render();f.unmount();f.reads[0].resolve({rooms:[f.result()]});}
    await sending;assert.equal(f.navigation.length,0);assert.equal(f.closed.length,0);assert.equal(f.reads.length,duringWrite?0:1);
  }
});

test('group, selected topic, account and format scope changes close the old creation context',async()=>{
  const changes=[input=>{input.parent={...input.parent,id:'group-b'};},input=>{input.selected='another-topic';},input=>{input.data.viewer={...input.data.viewer,id:'other-user'};},input=>{input.data.viewer={...input.data.viewer,active_format:'fest'};}];
  for(const change of changes){
    const f=await fixture();f.unmount();
    const parent={id:'group-a',title:'Тестовая группа'},matching={id:'gtopic:visible',kind:'group_topic',parent_id:parent.id};
    const input={parent,selected:parent.id,data:{viewer:{id:'test-user',active_format:'brew',staff_access:true},rooms:[matching,{...matching,id:'other',parent_id:'group-b'}]},refresh:()=>{},onClose:()=>{}};
    let tree=f.render(f.GroupTopics,input);
    nodes(tree).find(node=>node.props.label==='Добавить тему в группу').props.onClick();tree=f.render(f.GroupTopics,input);
    const form=nodes(tree).find(node=>node.type===f.GroupTopicForm);assert(form);assert.deepEqual(form.props.topics,[matching]);assert.equal(form.props.allowed,true);
    change(input);tree=f.render(f.GroupTopics,input);assert(!nodes(tree).some(node=>node.type===f.GroupTopicForm));f.unmount();
  }
});
