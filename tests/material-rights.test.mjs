import test from 'node:test';
import assert from 'node:assert/strict';
import {canEditDuties,canEditMaterials,defaultRoles} from '../src/roles.js';

const person=(role,permissions)=>({role,profile:{...defaultRoles[role],...permissions&&{permissions}}});

test('material and duty writers are limited to the owner and three built-in leadership roles',()=>{
  const owner={role:'manager',is_owner:true,profile:defaultRoles.manager};
  assert(canEditMaterials(owner,'bar'));assert(canEditDuties(owner));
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
  assert(!canEditMaterials(withoutPermission,'bar'));assert(canEditDuties(withoutPermission));
  assert(!canEditMaterials(null,'bar'));assert(!canEditDuties(null));
});
