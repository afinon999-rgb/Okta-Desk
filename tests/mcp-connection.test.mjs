import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {database} from '../scripts/local-db.mjs';
import {approveFixture} from './registration-fixture.mjs';
import {createSession} from '../src/server/local-auth.js';
import {changeGrant,handleMcp} from '../src/server/assistant.js';
import {mcpOAuth} from '../src/server/mcp-oauth.js';
import {areaAudience,assigned,taskRecipient} from '../src/shared.js';
import {defaultRoles} from '../src/roles.js';

test('direct MCP uses the local account and its revocable grant through authorization, renewal and a real tool read',async t=>{
  const origin='https://desk.example.test',resource=origin+'/mcp',DB=database(),env={DB,OKTA_PUBLIC_ORIGIN:origin,TEAM_OWNER_EMAIL:'owner@example.test'};
  t.after(()=>DB.close());
  for(const id of ['owner','reader','peer']){
    await DB.prepare("INSERT INTO members(id,name,role,joined_at,home_format,active_format,role_confirmed) VALUES(?,?,'barista',1,'brew','brew',1)").bind(id,id).run();
    await approveFixture(DB,id);
    await DB.prepare('INSERT INTO local_accounts(member_id,email,password_hash) VALUES(?,?,?)').bind(id,id+'@example.test','local-test-account').run();
  }
  const cookie=(await createSession(DB,'reader',1)).split(';')[0],peer=(await createSession(DB,'peer',1)).split(';')[0];
  const grant=crypto.randomUUID();
  await changeGrant('request',{id:grant,name:'Test',days:7,channel:'mcp',account:'reader',scopes:['shift.read']},DB,{id:'owner',is_owner:true,active_format:'brew'});
  const post=(path,body,headers={})=>mcpOAuth(new Request(origin+path,{method:'POST',headers,body}),env);
  const rpc=(method,params={},token)=>handleMcp(new Request(resource,{method:'POST',headers:{'Content-Type':'application/json',...(token&&{Authorization:'Bearer '+token})},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}),env);
  const anon=await rpc('tools/call',{name:'coffeehouses',arguments:{}});
  assert.equal(anon.status,401);
  assert.match(anon.headers.get('WWW-Authenticate'),/oauth-protected-resource\/mcp/);
  const discovery=await (await mcpOAuth(new Request(origin+'/.well-known/oauth-protected-resource/mcp'),env)).json();
  assert.equal(discovery.resource,resource);
  const registration={redirect_uris:['https://chatgpt.com/connector_platform_oauth_redirect'],token_endpoint_auth_method:'none'};
  const registered=await post('/oauth/register',JSON.stringify(registration),{'Content-Type':'application/json'});
  assert.equal(registered.status,201);const client=(await registered.json()).client_id;
  const verifier='v'.repeat(64),challenge=createHash('sha256').update(verifier).digest('base64url');
  const redirect=registration.redirect_uris[0],authorization='/oauth/authorize?'+new URLSearchParams({response_type:'code',client_id:client,scope:'desk.access',resource,redirect_uri:redirect,state:'test-state',code_challenge_method:'S256',code_challenge:challenge});
  const get=async account=>mcpOAuth(new Request(origin+authorization,{headers:account?{Cookie:account}:{}}),env);
  assert.match(await (await get()).text(),/Войдите в Okta-Desk/);
  assert.equal((await get(peer)).status,403);
  const consent=await (await get(cookie)).text(),binding=consent.match(/name="binding" value="([a-f0-9]{64})"/)?.[1];
  assert.ok(binding);
  const approve=async site=>post(authorization,new URLSearchParams({binding,choice:'allow'}),{Cookie:cookie,Origin:site});
  assert.equal((await approve('https://unrelated.example')).status,403);
  const consentResult=await approve(origin);assert.equal(consentResult.status,303);
  const target=new URL(consentResult.headers.get('Location'));
  assert.equal(target.origin+target.pathname,redirect);assert.equal(target.searchParams.get('iss'),origin);assert.equal(target.searchParams.get('state'),'test-state');
  const tokenParams={grant_type:'authorization_code',code:target.searchParams.get('code'),code_verifier:verifier,resource,client_id:client,redirect_uri:redirect};
  const exchange=params=>post('/oauth/token',new URLSearchParams(params));
  assert.equal((await exchange({...tokenParams,code_verifier:'x'.repeat(64)})).status,400);
  assert.equal((await exchange({...tokenParams,resource:'https://other.invalid/mcp'})).status,400);
  const results=await Promise.all([exchange(tokenParams),exchange(tokenParams)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,400]);
  const tokens=await results.find(r=>r.ok).json(),call=token=>rpc('tools/call',{name:'coffeehouses',arguments:{}},token);
  const list=await (await rpc('tools/list',{},tokens.access_token)).json();
  assert.ok(list.result.tools.some(t=>t.name==='coffeehouses'));assert.ok(!list.result.tools.some(t=>t.name==='post_message'));
  assert.ok(list.result.tools.some(t=>t.name==='shift_summary'));
  const shifts=await (await rpc('tools/call',{name:'shift_summary',arguments:{day:'2026-12-04'}},tokens.access_token)).json();
  const summary=JSON.parse(shifts.result.content[0].text);
  assert.equal(summary.day,'2026-12-04');
  assert.ok(Array.isArray(summary.tasks));
  const read=await (await call(tokens.access_token)).json();
  assert.ok(JSON.parse(read.result.content[0].text).branches.length);
  // Existing OAuth sessions follow the owner's grant. Do not issue new credentials.
  const owner={id:'reader',is_owner:true,personal_owner:true,auth_method:'email',active_format:'brew'};
  const edit={id:grant,previous:['shift.read'],confirm:true,enabled:true};
  const consentTo=(...args)=>changeGrant('diagnostics',args[0]??edit,DB,args[1]??owner);
  const tool=async(name,args={})=>(await (await rpc('tools/call',{name,arguments:args},tokens.access_token)).json()).result;
  const diagnostic=()=>tool('support_diagnostics');
  assert.equal((await diagnostic()).isError,true);
  await assert.rejects(consentTo(),e=>e.status===403);
  await DB.prepare("INSERT INTO settings(id) VALUES('owner/reader')").run();
  for(const deny of [{personal_owner:false},{auth_method:'sites'},{id:'peer'},{active_format:'fest'}])
    await assert.rejects(consentTo(edit,{...owner,...deny}),e=>e.status===403||e.status===404);
  await assert.rejects(consentTo({...edit,confirm:false}),e=>e.status===400);
  await assert.rejects(consentTo({...edit,previous:[]}),e=>e.status===409);
  await consentTo();
  const after=(await (await rpc('tools/list',{},tokens.access_token)).json()).result.tools;
  assert.deepEqual(after.filter(t=>t.name.startsWith('support_')).map(t=>t.name),['support_diagnostics']);
  assert.deepEqual(JSON.parse((await diagnostic()).content[0].text),{items:[],truncated:false});
  assert.equal(after.find(t=>t.name==='support_diagnostics').annotations.readOnlyHint,true);
  for(const args of [false,null,[],{unexpected:'extra'}]){
    assert.equal((await tool('coffeehouses',args)).isError,true);
  }
  assert.equal((await tool('support_diagnostics',{id:'unavailable'})).isError,true);
  assert.equal((await tool('support_reports')).isError,true);
  assert.equal((await tool('support_messages')).isError,true);
  assert.ok(!((await tool('coffeehouses')).isError));
  await consentTo({...edit,enabled:false,previous:['diagnostics.read','shift.read']});
  assert.equal((await diagnostic()).isError,true);
  assert.ok(!((await tool('coffeehouses')).isError));
  const refresh={grant_type:'refresh_token',client_id:client,resource,refresh_token:tokens.refresh_token};
  const renewed=await (await exchange(refresh)).json();
  assert.ok(renewed.access_token);assert.equal((await call(tokens.access_token)).status,401);
  assert.equal((await exchange(refresh)).status,400);
  await DB.prepare("UPDATE assistant_grants SET status='revoked' WHERE id=?").bind(grant).run();
  assert.equal((await call(renewed.access_token)).status,401);
  assert.equal((await exchange({...refresh,refresh_token:renewed.refresh_token})).status,400);
});

test('the task recipient label matches stored department, role and personal assignment',()=>{
  const department={area:'bar',audience:'everyone'},role={...department,audience:'barista'};
  const members=[{id:'one',role:'barista',name:'Один'},{id:'two',role:'waiter',name:'Два'}];
  assert.equal(taskRecipient(department,members,defaultRoles),areaAudience.bar);
  assert.ok(members.every(member=>assigned(department,member)));
  assert.equal(taskRecipient(role,members,defaultRoles),'Бариста');assert.equal(assigned(role,members[1]),false);
  assert.equal(taskRecipient({...role,person_id:'two'},members,defaultRoles),'Два');
});
