import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {groupRoster} from '../src/client/group-members.js';
const people=[{id:'owner',name:'Синтетический создатель',role:'barista'},{id:'member',name:'Синтетический участник',role:'manager'},{id:'outsider',name:'Синтетический посторонний',role:'cook'}];
const topic={id:'synthetic-group',kind:'private_group',group_creator:'owner',group_members:['owner','member','archived','member']};
test('private groups and nested topics show only their members, preserving company roles',()=>{
 const before=JSON.stringify(people);
 for(const kind of ['private_group','group_topic']){
  const rows=groupRoster({...topic,kind},{id:'member'},people);
  assert.deepEqual(rows.map(row=>row.id),['owner','member','archived']);
  assert.deepEqual(rows.map(row=>row.creator),[true,false,false]);
  assert.equal(rows[0].person.role,'barista');assert.equal(rows[1].person.role,'manager');
  assert.equal(rows[2].person,null);assert.equal(JSON.stringify(people),before);
 }
});
test('outsiders, unrelated topics and missing membership never reveal a private roster',()=>{
 for(const viewer of [{id:'outsider'},{id:'company-owner'},null])assert.deepEqual(groupRoster(topic,viewer,people),[]);
 assert.deepEqual(groupRoster({...topic,kind:'direct'},{id:'member'},people),[]);
 assert.deepEqual(groupRoster({...topic,group_members:null},{id:'member'},people),[]);
});
test('row menus, header menus, parameters and existing invite form share the roster',()=>{
 const read=name=>readFileSync(new URL('../src/client/'+name,import.meta.url),'utf8');
 for(const name of ['chat.jsx','direct-chats.jsx','chat-topic-menu.jsx'])assert.match(read(name),/<GroupMembers topic=\{topic\}/);
 assert.match(read('chat-list-row.jsx'),/<ChatTopicMenu data=\{data\}/);
 for(const name of ['chat.jsx','direct-chats.jsx','group-topics.jsx'])assert.match(read(name),/<ChatListRow data=\{data\}/);
 assert.match(read('chat-topic-menu.jsx'),/parent\.group_creator===viewer.id/);
});
