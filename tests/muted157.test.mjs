import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {roomPurpose} from '../src/topics.js';
import {transform} from 'esbuild';
const React={memo:f=>f,createElement:(type,props,...children)=>({type,props:props||{},children:children.flat(Infinity)})};
const all=node=>!node||typeof node!=='object'?[]:[node,...(node.children||[]).flatMap(all)];
async function compiled(source,extra={}){const module={exports:{}};vm.runInNewContext((await transform(source,{loader:'jsx',format:'cjs'})).code,{module,exports:module.exports,React,...extra});return module.exports;}
test('personal muted status appears before unread and inside the existing title target, without moderation inference or new button',async()=>{
 const rowSource=(await readFile('src/client/chat-list-row.jsx','utf8')).replace(/^import .*;\n/gm,'');
 const {ChatListRow}=await compiled(rowSource,{roomPurpose,useState:()=>[false,()=>{}],useCallback:f=>f,useSyncExternalStore:()=>({text:''}),useTopicPress:()=>({}),draftKey:()=>'',readDraft:()=>({text:''}),watchDraft:()=>{},areas:{},announcementRoom:'announcements',TopicIcon:'topic-icon',Avatar:'avatar',Pin:'pin',BellOff:'bell-off'});
 const source=await readFile('src/client/chat.jsx','utf8'),start=source.indexOf('<button type="button" className="thread-topic-title'),end=source.indexOf('</button>',start)+9;
 const {Header}=await compiled('export const Header=({topic,publishing,titlePress={}})=>'+source.slice(start,end),{BellOff:'bell-off'});
 for(const [id,purpose] of [['dept:brew:kitchen','Рабочая группа кухни'],['okta-cooks','Отдельный чат кухни']]){
  const topic={id,title:'Окта повара',kind:'topic',last_body:'Заказ готов'};
  const nodes=all(ChatListRow({topic,viewer:'fixture',region:'kmv'}));
  assert.equal(nodes.find(n=>n.props.className==='chat-list-title').children.join(''),topic.title);
  assert.equal(nodes.find(n=>n.props.className==='chat-list-preview').children.join(''),purpose+' · '+topic.last_body);
 }
 for(const muted of [false,true])for(const restricted of [false,true]){
  const topic={id:'fixture',title:'Длинное название '.repeat(30),kind:'private_group',muted,unread:4,personal_pinned:true};
  const row=ChatListRow({topic,viewer:'fixture',region:'kmv',moderation:{self:restricted}}),nodes=all(row),icons=nodes.filter(n=>n.props['aria-label']==='Без звука');
  assert.equal(icons.length,Number(muted));assert.equal(nodes.filter(n=>n.type==='button').length,1);
  if(muted){assert.equal(icons[0].props.role,'img');assert.equal(icons[0].props.size,16);assert.ok(nodes.indexOf(icons[0])>nodes.findIndex(n=>n.type==='pin'));assert.ok(nodes.indexOf(icons[0])<nodes.findIndex(n=>n.props.className==='unread'));}
  for(const publishing of [false,true]){
   const header=Header({topic,publishing});
   assert.equal(header.type,'button');
   assert.equal(header.children[0].children[0],publishing?'Новости':topic.title);
   assert.equal(all(header).filter(n=>n.props['aria-label']==='Без звука').length,Number(muted));
   assert.equal(all(header).filter(n=>n.type==='button').length,1);
  }
 }
});
