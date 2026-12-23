import test from 'node:test';
import assert from 'node:assert/strict';
import {requireMaterialWriter} from '../src/server/material-access.js';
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

test('custom kitchen document access requires its explicit switch, approved Brew access and kitchen training view',()=>{
  const base={role:'custom:synthetic',staff_access:true,active_format:'brew',profile:{id:'custom:synthetic',title:'Произвольное название',lead:true,area:'kitchen',permissions:['kitchen-documents.manage','kitchen-documents.delete'],material_reads:['training.kitchen']}};
  assert(canEditMaterials(base,'kitchen','guide'));assert(canRemoveMaterial(base,'kitchen'));
  for(const kind of ['note','recipe'])assert(!canEditMaterials(base,'kitchen',kind));
  for(const patch of [{staff_access:false},{active_format:'fest'},{role:'cook'},{role:'sousChef'}])assert(!canEditMaterials({...base,...patch},'kitchen','guide'));
  for(const patch of [{lead:false},{area:'all'},{area:'bar'},{material_reads:[]},{material_reads:['training.bar']},{permissions:['materials.manage','materials.delete']}])assert(!canEditMaterials({...base,profile:{...base.profile,...patch}},'kitchen','guide'));
  assert(!canEditMaterials(base,'bar','guide'));assert(!canRemoveMaterial(base,'bar'));
});


test('owner priority survives a custom role identity in every material writer entry',()=>{
  const owner={role:'custom:synthetic',is_owner:true,staff_access:true,active_format:'brew',profile:{area:'bar',lead:false,permissions:[]}};
  assert(canEditMaterials(owner,'kitchen','note'));assert(canRemoveMaterial(owner,'bar'));
  assert.doesNotThrow(()=>requireMaterialWriter(owner,'bar','note'));
});
