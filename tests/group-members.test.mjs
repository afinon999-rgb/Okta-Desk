import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {groupRoster,groupActions,canInviteGroup} from '../src/client/group-members.js';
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
 for(const name of ['chat-list-row.jsx','chat.jsx']){
  const menu=read(name).match(/<ChatTopicMenu\b[\s\S]*?\/>/)?.[0];
  assert.match(menu,/\sdata=\{data\}/,name);
  assert.match(menu,/\srefreshActivity=\{refreshActivity\}/,name);
 }
 for(const name of ['chat.jsx','direct-chats.jsx','group-topics.jsx']){
  const rows=read(name).match(/<ChatListRow\b[\s\S]*?\/>/g)||[];
  assert.ok(rows.length,name);
  for(const row of rows)assert.match(row,/\sdata=\{data\}/,name);
 }
 assert.match(read('chat-topic-menu.jsx'),/canInviteGroup\(parent,viewer\)/);
});

test('group permissions stay separate from company roles and require membership',()=>{
 const group={...topic,group_admins:['member']};
 assert.equal(canInviteGroup(group,{id:'member'}),true);
 assert.equal(canInviteGroup(group,{id:'owner'}),true);
 assert.equal(canInviteGroup(group,{id:'outsider',is_owner:true}),false);
 assert.equal(canInviteGroup({...group,group_admins:[]},{id:'member',is_owner:true}),false);
 const target={id:'archived'};
 assert.deepEqual(groupActions(group,{id:'member',role:'barista'},target),['remove']);
 for(const role of ['manager','barChef','kitchenChef'])assert.deepEqual(groupActions(group,{id:'member',role},target),['remove']);
 for(const role of ['owner','lead','barista','cook'])assert.deepEqual(groupActions(group,{id:'member',role},target),['remove']);
 assert.deepEqual(groupActions(group,{id:'owner',role:'barista'},target),['admin','remove']);
 assert.deepEqual(groupActions({...group,group_admins:['member','archived']},{id:'member',role:'barista'},target),[]);
 assert.deepEqual(groupActions(group,{id:'member',is_owner:true},target),['admin','remove']);
 for(const protectedTarget of [{id:'owner'},{id:'member'},{id:'archived',is_owner:true},{id:'outsider'}])assert.deepEqual(groupActions(group,{id:'member',is_owner:true},protectedTarget),[]);
 assert.deepEqual(groupActions(group,{id:'outsider',is_owner:true},target),[]);
});
