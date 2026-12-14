import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {database} from '../scripts/local-db.mjs';
import {handleApi} from '../src/server/api.js';
import {aiTeam} from '../src/server/ai-team.js';
import {approveFixture,registrationDetails} from './registration-fixture.mjs';

const state={enabled:true,paused:false,tasks:[{id:1,goal:'Проверить задачу',status:'running',stage:'review',summary:'Проверка',round:1,tokens:50,pr_url:null}],limits:{reserve_percent:10,remaining_percent:null}};
const req=(body)=>new Request('https://desk.test/api/ai-team',{method:body?'POST':'GET',headers:{'Content-Type':'application/json'},...(body&&{body:JSON.stringify(body)})});

test('AI team uses existing authentication, owner access and local-session CSRF boundaries',async t=>{
  const DB=database(),env={DB,TEAM_OWNER_EMAIL:'owner@desk.test'};
  t.after(()=>DB.close());
  const call=(id,path='ai-team',body,extra={})=>handleApi(new Request('https://desk.test/api/'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(id&&{'oai-authenticated-user-id':id,'oai-authenticated-user-email':id+'@desk.test'}),...extra},...(body&&{body:JSON.stringify(body)})}),env);
  for(const id of ['owner','worker']){
    const result=await call(id,'format/choose',{...registrationDetails(id+'@desk.test'),format:'brew',role:'barista'});
    assert.equal(result.status,200,await result.clone().text());
    await approveFixture(DB,id);
  }
  assert.equal((await call(null)).status,401);
  assert.equal((await call('worker')).status,403);
  await DB.prepare("INSERT INTO settings(id) VALUES('owner/worker')").run();
  assert.equal((await call('worker')).status,403);
  assert.deepEqual(await (await call('owner')).json(),{enabled:false});
  assert.equal((await call('owner','ai-team',{action:'pause'})).status,503);
  assert.equal((await call('owner','ai-team',{action:'pause'},{Origin:'https://evil.test'})).status,403);
  assert.equal((await call('owner','ai-team',undefined,{'X-Okta-Token':'fake'})).status,401);
  assert.equal((await call('owner','ai-team',undefined,{Cookie:'__Host-okta-desk=expired'})).status,401);
});

test('AI team connects to fixed loopback configuration and forwards only bounded commands and safe fields',async t=>{
  const received=[];
  const server=createServer(async (request,response)=>{
    let body='';for await(const chunk of request)body+=chunk;
    received.push({url:request.url,method:request.method,headers:request.headers,body});
    response.writeHead(200,{'Content-Type':'application/json'});
    response.end(JSON.stringify({...state,private_token:'hidden'}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const env={OKTA_TEAM_URL:`http://127.0.0.1:${server.address().port}/control`,OKTA_TEAM_TOKEN:'server-secret'};
  const request=new Request(req().url,{headers:{Cookie:'secret-cookie',Authorization:'user-token','X-Okta-Region':'private'}});
  assert.deepEqual(await (await aiTeam(request,env,{is_owner:true})).json(),state);
  for(const body of [{action:'task',goal:'a'.repeat(4000)},{action:'pause'},{action:'resume',id:1},{action:'stopall'},{action:'stop',id:1}]){
    assert.deepEqual(await (await aiTeam(req(body),env,{is_owner:true})).json(),state);
    assert.deepEqual(JSON.parse(received.at(-1).body),body);
  }
  assert(received.every(item=>item.url==='/control'&&item.headers.authorization==='Bearer server-secret'&&!item.headers.cookie&&!item.headers['x-okta-region']));
  const count=received.length;
  for(const body of [{action:'task',goal:'a'.repeat(4001)},{action:'task',goal:' '},{action:'task',goal:'ok',url:'https://evil.test'},{action:'stop',id:0},{action:'resume',id:1.5},{action:'unknown'}]){
    await assert.rejects(aiTeam(req(body),env,{is_owner:true}),{status:400});
  }
  assert.equal(received.length,count);
  await assert.rejects(aiTeam(req(),env,{is_owner:false}),{status:403});
  for(const url of ['http://example.test/control','https://example.test/control?token=secret','https://user:secret@example.test/control','https://example.test/other']){
    await assert.rejects(aiTeam(req(),{...env,OKTA_TEAM_URL:url},{is_owner:true}),{status:502});
  }
});

test('AI team rejects redirect, upstream errors and malformed snapshots without exposing secrets',async t=>{
  const original=globalThis.fetch;
  t.after(()=>{globalThis.fetch=original;});
  const env={OKTA_TEAM_URL:'https://team.test/control',OKTA_TEAM_TOKEN:'private-secret'};
  for(const response of [new Response('private-secret',{status:500}),Response.json({error:'private-secret'}),Response.json({...state,tasks:[{...state.tasks[0],pr_url:'javascript:alert(1)'}]}),new Response('private-secret',{headers:{'Content-Type':'application/json'}})]){
    globalThis.fetch=async (url,options)=>{
      assert.equal(url,env.OKTA_TEAM_URL);assert.equal(options.redirect,'error');assert(options.signal instanceof AbortSignal);
      return response;
    };
    await assert.rejects(aiTeam(req(),env,{is_owner:true}),error=>error.status===502&&!error.message.includes('private-secret'));
  }
  globalThis.fetch=async ()=>{throw Error('private-secret');};
  await assert.rejects(aiTeam(req(),env,{is_owner:true}),{status:502});
});

test('AI team deadline aborts an unresponsive dispatcher',async t=>{
  const original=globalThis.fetch;
  t.after(()=>{globalThis.fetch=original;});
  t.mock.timers.enable({apis:['setTimeout']});
  let aborted=false;
  globalThis.fetch=async (_,options)=>new Promise((resolve,reject)=>{
    options.signal.addEventListener('abort',()=>{aborted=true;reject(Error('private timeout details'));},{once:true});
  });
  const pending=aiTeam(req(),{OKTA_TEAM_URL:'https://team.test/control',OKTA_TEAM_TOKEN:'secret'},{is_owner:true});
  const rejected=assert.rejects(pending,{status:502});
  t.mock.timers.tick(10000);
  await rejected;
  assert.equal(aborted,true);
});

test('AI task forwards only a validated idempotency key',async t=>{
  const original=globalThis.fetch,keys=[];
  t.after(()=>{globalThis.fetch=original;});
  globalThis.fetch=async (_,options)=>{keys.push(options.headers['Idempotency-Key']);return Response.json(state);};
  const env={OKTA_TEAM_URL:'https://team.test/control',OKTA_TEAM_TOKEN:'secret'};
  for(const [body,key] of [[{action:'task',goal:'ok'},'task_request_123456'],[{action:'task',goal:'ok'},'invalid'],[{action:'pause'},'task_request_123456']]){
    const request=new Request(req(body),{headers:{'Content-Type':'application/json','Idempotency-Key':key}});
    await aiTeam(request,env,{is_owner:true});
  }
  assert.deepEqual(keys,['task_request_123456',undefined,undefined]);
});

test('REG.RU uses the systemd settings only on its configured host',async t=>{
  const env={OKTA_PUBLIC_ORIGIN:'https://desk.test',OKTA_TEAM_URL:'http://127.0.0.1:8765/control',OKTA_TEAM_TOKEN:'local-test-token'};
  const original=globalThis.fetch;
  for(const [name,value] of Object.entries(env)){
    const previous=process.env[name];
    t.after(()=>{if(previous===undefined)delete process.env[name];else process.env[name]=previous;});
    process.env[name]=value;
  }
  t.after(()=>{globalThis.fetch=original;});
  globalThis.fetch=async (url,options)=>{
    assert.equal(url,env.OKTA_TEAM_URL);
    assert.equal(options.headers.Authorization,'Bearer '+env.OKTA_TEAM_TOKEN);
    return Response.json(state);
  };
  const call=async settings=>(await aiTeam(req(),settings,{is_owner:true})).json();
  assert.deepEqual(await call({OKTA_PUBLIC_ORIGIN:env.OKTA_PUBLIC_ORIGIN}),state);
  assert.deepEqual(await call({OKTA_PUBLIC_ORIGIN:'https://other.test'}),{enabled:false});
  assert.deepEqual(await call({}),{enabled:false});
});
