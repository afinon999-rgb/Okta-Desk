import test from 'node:test';
import assert from 'node:assert/strict';
import {canDo,canEditDuties,canEditMaterials,canRemoveMaterial,defaultRoles} from '../src/roles.js';

const person=(role,permissions)=>({role,profile:{...defaultRoles[role],...permissions&&{permissions}}});

test('material writers stay limited to explicit built-in roles; duties require their own leadership right',()=>{
  const owner={role:'manager',is_owner:true,profile:defaultRoles.manager};
  assert(canEditMaterials(owner,'bar'));assert(canEditDuties(owner));assert(canRemoveMaterial(owner,'bar'));
  assert(canEditMaterials(person('manager'),'kitchen'));assert(canEditDuties(person('manager')));
  assert(canEditMaterials(person('barChef'),'bar'));assert(canEditDuties(person('barChef')));
  assert(canEditMaterials(person('kitchenChef'),'kitchen'));assert(canEditDuties(person('kitchenChef')));
  assert(!canEditMaterials(person('barChef'),'kitchen'));
  assert(!canEditMaterials(person('kitchenChef'),'bar'));
  const custom={role:'custom:lead',profile:{...defaultRoles.manager,id:'custom:lead',permissions:['materials.manage','training.publish']}};
  assert(!canEditMaterials(custom,'bar'));assert(!canEditDuties(custom));
  for(const role of ['cook','barista','other','techSpecialist']){
    assert(!canEditMaterials(person(role,['materials.manage']),'bar'));
    assert(!canEditDuties(person(role,['materials.manage'])));
  }
  const withoutPermission=person('manager',[]);
  assert(!canEditMaterials(withoutPermission,'bar'));assert(!canEditDuties(withoutPermission));
  assert(!canEditMaterials(null,'bar'));assert(!canEditDuties(null));
  assert(canRemoveMaterial(person('manager'),'kitchen'));
  for(const role of ['barChef','kitchenChef'])assert(!canRemoveMaterial(person(role),'kitchen'));
});

test('sous chef writes and removes only kitchen materials without leadership privileges',()=>{
  const sous=person('sousChef');
  assert.equal(sous.profile.lead,false);assert.equal(sous.profile.area,'kitchen');
  assert(canEditMaterials(sous,'kitchen'));assert(canRemoveMaterial(sous,'kitchen'));
  for(const kind of ['guide','checklist'])assert(canEditMaterials(sous,'kitchen',kind),kind);
  for(const kind of ['note','recipe'])assert(!canEditMaterials(sous,'kitchen',kind),kind);
  assert(canEditMaterials(person('kitchenChef'),'kitchen','note'));
  for(const area of ['bar','all','service']){
    assert(!canEditMaterials(sous,area),area);assert(!canRemoveMaterial(sous,area),area);
  }
  assert(!canEditDuties(sous));assert(canDo(sous,'invoices.upload','kitchen'));
  for(const key of ['topics.create','chat.mute','topics.pin','messages.pin','news.publish','tasks.manage','schedule.manage','training.publish','files.download'])assert(!canDo(sous,key,'kitchen'),key);
  const withoutPermission=person('sousChef',[]);
  assert(!canEditMaterials(withoutPermission,'kitchen'));assert(!canRemoveMaterial(withoutPermission,'kitchen'));
  const changedArea=person('sousChef');changedArea.profile.area='all';
  assert(canEditMaterials(changedArea,'kitchen'));assert(!canEditMaterials(changedArea,'bar'));assert(!canRemoveMaterial(changedArea,'bar'));
  assert(!canEditMaterials(null,'kitchen'));assert(!canRemoveMaterial(null,'kitchen'));
});
