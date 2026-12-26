import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {handleApi} from '../src/server/api.js';
import {registrationDetails} from './registration-fixture.mjs';
import {normalizeStaffPhone} from '../src/server/staff-phone.js';
import {canRemoveMember} from '../src/account-rights.js';
test('private staff phone requires approval and never enters state',async t=>{
 const DB=database();t.after(()=>DB.close());
 const req=(id,path,body)=>handleApi(new Request('https://team.test/api/'+path,{method:body===undefined?'GET':'POST',headers:{origin:'https://team.test','content-type':'application/json','oai-authenticated-user-id':id,'oai-authenticated-user-email':id+'@test.invalid'},body:body===undefined?undefined:JSON.stringify(body)}),{DB,TEAM_OWNER_EMAIL:'owner@test.invalid'});
 for(const id of ['owner','peer']){
   const r=await req(id,'format/choose',{...registrationDetails(id+'@test.invalid'),format:'brew',role:'barista',phone:'+79990000001'});assert.equal(r.status,200,await r.clone().text());
 }
 assert.equal((await req('peer','account/contact?id=owner')).status,403);
 await DB.prepare("UPDATE staff_registration SET approval_status='approved' WHERE member_id='peer'").run();
 const contact=await req('peer','account/contact?id=owner');assert.equal(contact.status,200);assert.equal((await contact.json()).person.phone,'+79990000001');
 assert.equal((await req('peer','state')).status,200);
 assert.equal((await req('peer','account/contact?id=owner&topic_id=missing')).status,404);
 for(const path of ['entries?kind=staff-phone','entries?kind=training','entries?kind=invoices']){
   const response=await req('peer',path);assert.ok(!(await response.text()).includes('+79990000001'),path);
 }
 for(const body of [{},{phone:'+'},{phone:'()'},{phone:'9990000001'}])assert.equal((await req('peer','account/phone',body)).status,400);
 assert.equal((await req('peer','entry/finalize',{id:'staff-phone:owner'})).status,400);
 assert.equal((await (await req('peer','account/contact?id=owner')).json()).person.phone,'+79990000001');

 assert.ok(!(await (await req('peer','state')).text()).includes('+79990000001'));
 await DB.prepare("UPDATE members SET home_format='fest',active_format='fest' WHERE id='owner'").run();
 assert.equal((await req('peer','account/contact?id=owner')).status,404);
 await DB.prepare("UPDATE staff_registration SET approval_status='declined' WHERE member_id='peer'").run();
 assert.equal((await req('peer','account/phone')).status,403);
});
test('phone validation and fixed leadership deletion scope',()=>{
 assert.equal(normalizeStaffPhone('8 (999) 000-00-01',true),'+79990000001');
 assert.equal(normalizeStaffPhone('+81 90 1234 567',true),'+81901234567');
 assert.equal(normalizeStaffPhone('+86 138 0013 8000',true),'+8613800138000');
 for(const value of ['', '123', '+79990000001<script>', '++79990000001', '799+90000001', '+7+9990000001'])assert.throws(()=>normalizeStaffPhone(value,true));
 const target={id:'target',role:'manager',home_format:'brew',staff_approval:'approved',dual_access:1};
 for(const role of ['manager','barChef','kitchenChef','sousChef']){
  assert.equal(canRemoveMember({id:'actor',role,staff_access:true,active_format:'brew'},target),false);
  assert.equal(canRemoveMember({id:'actor',role,staff_access:true,active_format:'brew'},{...target,dual_access:0}),true);
 }
 for(const role of ['barista','custom:role'])assert.equal(canRemoveMember({id:'actor',role,staff_access:true,active_format:'brew'},target),false);
 assert.equal(canRemoveMember({id:'target',role:'manager',staff_access:true,active_format:'brew'},target),false);
 assert.equal(canRemoveMember({id:'actor',role:'manager',staff_access:true,active_format:'fest'},target),false);
});
