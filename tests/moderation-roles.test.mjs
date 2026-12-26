import assert from 'node:assert/strict';
import test from 'node:test';
import {database} from '../scripts/local-db.mjs';
import {canDo,defaultRoles} from '../src/roles.js';
import {approveFixture} from './registration-fixture.mjs';
import {findRole,saveRoleProfile} from '../src/server/role-profiles.js';

test('existing leadership roles receive moderation defaults, and the owner can revoke or restore each independently',async t=>{
  const db=database(),owner={id:'owner',role:'manager',active_format:'brew',is_owner:true,staff_access:true};
  t.after(()=>db.close());
  for(const id of ['manager','barChef','barista']){
    const role=defaultRoles[id];
    await db.prepare('INSERT INTO role_profiles(id,title,title_key,area,lead,permissions,version) VALUES(?,?,?,?,?,?,1)')
      .bind(id,role.title,role.title.toLowerCase(),role.area,Number(role.lead),'["tasks.manage"]').run();
    const restored=await findRole(db,id);
    for(const key of ['chat.mute','accounts.remove'])assert.equal(canDo({profile:restored},key),canDo({role:id},key));
  }
  await db.prepare("INSERT INTO members(id,name,role,role_confirmed,home_format,active_format,joined_at) VALUES('owner','Синтетический владелец','manager',1,'brew','brew',1)").run();
  await approveFixture(db,'owner');
  await db.prepare("INSERT INTO settings(id) VALUES('owner/owner')").run();
  const manager=await findRole(db,'manager');
  const save=async(role,permissions)=>{
    await saveRoleProfile(db,{...owner,profile:await findRole(db,owner.role)},{...role,permissions});
    return findRole(db,role.id);
  };
  const reduced=await save(manager,manager.permissions.filter(key=>key!=='accounts.remove'));
  assert.equal(canDo({profile:reduced},'accounts.remove'),false);
  assert.equal(canDo({profile:reduced},'chat.mute'),true);
  const restored=await save(reduced,[...reduced.permissions,'accounts.remove']);
  assert(canDo({profile:restored},'accounts.remove'));
  const staff=await findRole(db,'barista');
  await assert.rejects(save(staff,[...staff.permissions,'chat.mute']));
  assert.equal(canDo({profile:{...staff,permissions:['accounts.remove','chat.mute']}},'chat.mute'),false);
});
