import { createInterface } from "node:readline";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { ownerAI, personalOwner } from "../src/server/owner-ai.js";
import { roles, preflight } from "../deploy/reg-ru/owner-ai/protocol.mjs";

const v = { staff_access: true, is_owner: true, role: "manager", account_email: " OWNER@example.test " }, env = { TEAM_OWNER_EMAIL: "owner@example.test" };
test("personal owner, origin and input fail closed", async () => {
  assert.equal(personalOwner(v, env), true);
  for (const x of [{ ...v, staff_access: false }, { ...v, is_owner: false }, { ...v, account_email: "delegate@example.test" }, { ...v, role: "assistant" }]) assert.equal(personalOwner(x, env), false);
  assert.equal(personalOwner(v, { TEAM_OWNER_EMAIL: "" }), false);
  await assert.rejects(ownerAI(new Request("https://desk.test/api/owner-ai", { headers: { Origin: "https://evil.test" } }), env, v));
  const r = await ownerAI(new Request("https://desk.test/api/owner-ai", { headers: { "Sec-Fetch-Site": "same-origin" } }), { ...env, OWNER_AI: async () => ({ jobs: [] }) }, v);
  assert.equal(r.status, 200);
});
test("subscription, supported models and strict quota threshold", () => {
  const a = { account: { type: "chatgpt", planType: "pro" } }, l = { ordinaryUsageAllowed: true, rateLimits: { primary: { usedPercent: 79 } } }, m = { data: [...new Set(roles.map((x) => x[1]))].map((model) => ({ model, supportedReasoningEfforts: roles.filter((x) => x[1] === model).map((x) => ({ reasoningEffort: x[2] })) })) };
  preflight(a, l, m);
  for (const planType of ["prolite", "promax"]) preflight({ account: { type: "chatgpt", planType } }, l, m);
  for (const bad of [
    {...l, rateLimitsByLimitId:{other:{primary:{usedPercent:1}}}, rateLimits:{primary:{usedPercent:80}}},
    {...l, rateLimits:{primary:{usedPercent:1,resetsAt:1}}},
    {...l, ordinaryUsageAllowed:null},{ rateLimits: { primary: { usedPercent: 80 } } }, { rateLimits: {} }, { ...l, ordinaryUsageAllowed: false }, { rateLimits: { primary: { usedPercent: 1 }, spendControlReached: true } }]) assert.throws(() => preflight(a, bad, m));
  assert.throws(() => preflight({ account: { type: "apiKey" } }, l, m));
  assert.throws(() => preflight(a, l, { data: [] }));
});
test("durable queue via stdio harness (socket forbidden in environment), one-use pairing, cancellation generation, revoke", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "owner-ai-")), socket = path.join(dir, "team.sock");
  let child, request;
  const start = async () => {
    child = spawn(process.execPath, ["deploy/reg-ru/owner-ai/service.mjs"], { env: { ...process.env, OWNER_AI_STATE: dir, OWNER_AI_SOCKET: socket, OWNER_AI_TEST_STDIO: "1" }, stdio: ["pipe", "pipe", "inherit"] });
    const pending = [];
    createInterface({ input: child.stdout }).on("line", (l) => {
      const p = pending.shift(), r = JSON.parse(l);
      r.ok ? p.resolve(r.value) : p.reject(Error(r.error));
    });
    request = (b) => new Promise((resolve, reject) => {
      pending.push({ resolve, reject });
      child.stdin.write(JSON.stringify(b) + "\n");
    });
  };
  const stop = async () => {
    child.kill();
    await once(child, "exit");
  };
  try {
    await start();
    const call = (b) => request(b);
    const id = "synthetic-0001";
    await call({ action: "create", id, prompt: "Synthetic test" });
    await call({ action: "create", id, prompt: "Synthetic test" });
    assert.equal((await request({ action: "test-list" })).jobs.length, 1);
    await stop();
    await start();
    assert.equal((await request({ action: "test-list" })).jobs[0].prompt, "Synthetic test");
    const { code } = await call({ action: "pair" }), { token } = await call({ action: "worker-pair", code });
    await assert.rejects(call({ action: "worker-pair", code }));
    const { job } = await call({ action: "worker-claim", token });
    assert.equal(job.id, id);
    const running = (await request({action:'test-list'}));
    assert.equal(running.paired, true); assert.equal(running.online, true); assert.equal(running.code_pending, false);
    await assert.rejects(call({action:'pair'}), /замену/);
    await call({action:'resume', id});
    assert.equal((await request({action:'test-list'})).jobs[0].generation, job.generation);
    await assert.rejects(call({action:'worker-progress',token,id,generation:job.generation,stage:1,events:[{}],result:''}));
    assert.equal((await request({action:'test-age-device'})).online, false);
    await call({ action: "pause", id });
    assert.equal((await call({ action: "worker-progress", token, id, generation: job.generation, stage: 1, events: [], result: "late" })).cancelled, true);
    await call({ action: "resume", id });
    const next = (await call({ action: "worker-claim", token })).job;
    assert.ok(next.generation > job.generation);
    const expired = await request({action:'test-expire'});
    assert.equal(expired.jobs[0].status, 'paused');
    assert.ok(expired.jobs[0].generation > next.generation);
    await call({ action: "stop-all" });
    assert.equal((await call({ action: "worker-heartbeat", token, id, generation: next.generation })).cancelled, true);
    await call({action:'queue-resume'});
    const second = 'synthetic-0002';
    await call({action:'create',id:second,prompt:'[Проверка] Синтетическая проверка'});
    const claimed = (await call({action:'worker-claim',token})).job;
    const events = [], sha = 'a'.repeat(40);
    for (let stage=0; stage<5; stage++) {
      const [role,model,effort] = roles[stage];
      events.push({role,model,effort,sha,skipped:stage===1||stage===2,answer:stage>=3?'ACCEPTED SHA '+sha+'\nСинтетический итог.':'DESIGN_REQUIRED: no'});
      if(stage===4){
        const bad = structuredClone(events);bad[4].sha='b'.repeat(40);
        await assert.rejects(call({action:'worker-progress',token,id:second,generation:claimed.generation,stage:5,events:bad,result:'Итог'}));
      }
      await call({action:'worker-progress',token,id:second,generation:claimed.generation,stage:stage+1,events,result:stage===4?'Итог приёмки':''});
    }
    await call({action:'worker-finish',token,id:second,generation:claimed.generation});
    const accepted=(await request({action:'test-list',selected:second})).selected;
    assert.equal(accepted.status,'completed');assert.equal(accepted.result,'Синтетический итог.');assert.equal(accepted.events[2].skipped,true);
    await call({ action: "revoke" });
    await assert.rejects(call({ action: "worker-claim", token }));
  } finally {
    if (child?.exitCode === null) await stop();
    await rm(dir, { recursive: true, force: true });
  }
});
test("app-server stdio initialization, calls and turn completion with fake process", async () => {
  const { writeFile } = await import("node:fs/promises");
  const { Codex } = await import("../deploy/reg-ru/owner-ai/protocol.mjs");
  const dir = await mkdtemp(path.join(tmpdir(), "owner-proto-")), fake = path.join(dir, "codex");
  await writeFile(fake, `#!${process.execPath}
 let turns=0;const readline=require('node:readline');readline.createInterface({input:process.stdin}).on('line',l=>{const m=JSON.parse(l);if(m.id===undefined)return;if(m.method==='turn/start')turns++;const result=m.method==='thread/start'?{thread:{id:'t'},activePermissionProfile:{id:'okta-read'}}:m.method==='test/count'?{turns}:{};process.stdout.write(JSON.stringify({id:m.id,result})+'\\n');if(m.method==='turn/start'){for(const n of [{method:'item/completed',params:{threadId:'t',item:{type:'agentMessage',phase:'final_answer',text:'Synthetic answer'}}},{method:'turn/completed',params:{threadId:'t',turn:{status:'completed'}}}])process.stdout.write(JSON.stringify(n)+'\\n');}});
 `, { mode: 0o700 });
  const client = new Codex({ cwd: dir, home: dir, command: fake });
  try {
    await client.initialize();
    assert.equal((await client.call("thread/start")).thread.id,"t");
    assert.equal(await client.turn("t", "synthetic", "test", "low", dir), "Synthetic answer");
    const {reservedTurn}=await import('../deploy/reg-ru/owner-ai/protocol.mjs');let reserved=false;
    const reserve=async()=>{if(reserved)return {cancelled:true};reserved=true;return {cancelled:false};};
    const params={permissions:'okta-read',model:'test',effort:'low',cwd:dir};
    await reservedTurn(client,reserve,params,'synthetic',false);
    assert.equal((await reservedTurn(client,reserve,params,'repeat',false)).cancelled,true);
    assert.equal((await client.call('test/count')).turns,2);
  } finally {
    client.close();
    await rm(dir, { recursive: true, force: true });
  }
});
test("interrupt rejects a pending turn immediately rather than waiting 15 minutes", async () => {
  const { writeFile } = await import("node:fs/promises");
  const { Codex } = await import("../deploy/reg-ru/owner-ai/protocol.mjs");
  const dir = await mkdtemp(path.join(tmpdir(), "owner-cancel-")), fake = path.join(dir, "codex");
  await writeFile(fake, `#!${process.execPath}
 require('node:readline').createInterface({input:process.stdin}).on('line',l=>{const m=JSON.parse(l);if(m.id!==undefined)process.stdout.write(JSON.stringify({id:m.id,result:{}})+'\\n');});
 `, { mode: 0o700 });
  const client = new Codex({ cwd: dir, home: dir, command: fake });
  try {
    await client.initialize();
    const pending = client.turn("t", "synthetic", "test", "low", dir);
    const started = Date.now();
    client.close();
    await assert.rejects(pending, /прерван|остановлен/);
    assert.ok(Date.now() - started < 1e3);
  } finally {
    client.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('scoped worker route bounds JSON and never forwards owner commands', async () => {
  const {ownerAIWorker} = await import('../src/server/owner-ai.js');
  const previous = process.env.OWNER_AI_SOCKET;
  const runtime = process.getBuiltinModule;
  const saved = {...process.env};
  Object.assign(process.env,{OWNER_AI_SOCKET:'/run/okta-owner-ai/team.sock',OKTA_DATA_DIR:'/synthetic',OKTA_PUBLIC_ORIGIN:'https://desk.test',TEAM_OWNER_EMAIL:'owner@example.test'});
  const env = {OKTA_PUBLIC_ORIGIN:'https://desk.test',TEAM_OWNER_EMAIL:'owner@example.test'};
  const received = [];
  const {EventEmitter}=await import('node:events');
  process.getBuiltinModule=()=>({request(options, callback){const req=new EventEmitter();req.setTimeout=()=>{};req.end=body=>{received.push(JSON.parse(body));const res=new EventEmitter();res.setEncoding=()=>{};res.statusCode=200;callback(res);queueMicrotask(()=>{res.emit('data','{"job":null}');res.emit('end');});};return req;}});
  const request = body => new Request('https://desk.test/api/owner-ai-worker', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)});
  try {
    assert.equal((await ownerAIWorker(request({action:'worker-claim',token:'synthetic'}),env)).status,200);
    assert.equal(received.length,1);
    assert.equal((await ownerAIWorker(request({action:'pair'}),env)).status,400);
    assert.equal((await ownerAIWorker(request({action:'worker-progress',result:'я'.repeat(90000)}),env)).status,403);
    assert.equal(received.length,1);
    assert.equal((await ownerAIWorker(new Request('https://desk.test/api/owner-ai-worker',{method:'POST',headers:{Origin:'https://evil.test','Content-Type':'application/json'},body:'{}'}),env)).status,403);
  } finally { process.getBuiltinModule=runtime;process.env=saved; }
});

test('review skips editor and designer only starts on explicit leader signal', async () => {
  const {skipStage, acceptedSHA} = await import('../deploy/reg-ru/owner-ai/protocol.mjs');
  assert.equal(skipStage(1, 'Разработка', [{answer:'UI упомянут, но решения нет.'}]), true);
  assert.equal(skipStage(1, 'Разработка', [{answer:'DESIGN_REQUIRED: yes\nНужен UI.'}]), false);
  assert.equal(skipStage(2, '[Проверка] Код', []), true);
  assert.equal(skipStage(2, 'Разработка', []), false);
  assert.equal(skipStage(3, '[Проверка] Код', []), false);
  const sha='a'.repeat(40);
  assert.equal(acceptedSHA('ACCEPTED SHA '+sha+'\nИтог',sha), true);
  assert.equal(acceptedSHA('Пример:\nACCEPTED SHA '+sha,sha), false);
  assert.equal(acceptedSHA(' ACCEPTED SHA '+sha,sha), false);
  assert.equal(acceptedSHA('ACCEPTED SHA '+sha+'\nREJECTED',sha), false);
});

test('website assets remain available while optional AI queue is offline', async () => {
  const {build}=await import('esbuild');
  const bundle=await build({entryPoints:['src/server/worker.js'],bundle:true,write:false,platform:'node',format:'esm',plugins:[{name:'synthetic-assets',setup(b){b.onResolve({filter:/^virtual:/},args=>({path:args.path,namespace:'synthetic'}));b.onLoad({filter:/.*/,namespace:'synthetic'},args=>({contents:args.path==='virtual:coffee-assets'?'export default {"/index.html":{body:"c3ludGhldGlj",tag:"test"}}':'export default {installers:{},channels:{}}'}));}}]});
  const runtime=process.getBuiltinModule, saved={...process.env};
  let calls=0;
  process.getBuiltinModule=()=>{calls++;return {request(){throw Error('offline');}};};
  Object.assign(process.env,{OWNER_AI_SOCKET:'/run/okta-owner-ai/team.sock',OKTA_DATA_DIR:'/synthetic',OKTA_PUBLIC_ORIGIN:'https://desk.test',TEAM_OWNER_EMAIL:'owner@example.test'});
  const env={OKTA_PUBLIC_ORIGIN:'https://desk.test',TEAM_OWNER_EMAIL:'owner@example.test'};
  try {
    const worker=(await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'))).default;
    assert.equal(calls,0);
    const page=await worker.fetch(new Request('https://desk.test/'),env,{});
    assert.equal(await page.text(),'synthetic');assert.equal(calls,0);
    const result=await worker.fetch(new Request('https://desk.test/api/owner-ai-worker',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"action":"worker-claim","token":"synthetic"}'}),env,{});
    assert.equal(result.status,503);
    assert.equal((await worker.fetch(new Request('https://desk.test/'),env,{})).status,200);
  } finally {process.getBuiltinModule=runtime;process.env=saved;}
});

test('accepted result requires useful body and retains long summaries', async () => {
  const {acceptedSHA}=await import('../deploy/reg-ru/owner-ai/protocol.mjs');
  const sha='a'.repeat(40);
  assert.equal(acceptedSHA('ACCEPTED SHA '+sha,sha),false);
  assert.equal(acceptedSHA('ACCEPTED SHA '+sha+'\n  ',sha),false);
  assert.equal(acceptedSHA('ACCEPTED SHA '+sha+'\n'+ 'Итог '.repeat(1000),sha),true);
});

test('installer verifies accepted independent copies without touching site or services', async () => {
  const {execFileSync}=await import('node:child_process');
  const {readFile}=await import('node:fs/promises');
  const {createHash}=await import('node:crypto');
  const source=path.resolve('deploy/reg-ru/owner-ai');
  const digest=async file=>createHash('sha256').update(await readFile(file)).digest('hex');
  const args=[source+'/install-queue.py','--verify-only','--source',source,'--manifest-sha256',await digest(source+'/queue.sha256'),'--node',process.execPath,'--node-sha256',await digest(process.execPath)];
  assert.match(execFileSync('python3',args,{encoding:'utf8'}),/verified/);
  const bad=[...args];bad[bad.length-1]='0'.repeat(64);
  assert.throws(()=>execFileSync('python3',bad,{stdio:'ignore'}));
  const unit=await readFile(source+'/okta-owner-ai.service','utf8');
  assert.match(unit,/ExecStart=\/opt\/okta-owner-ai\/node \/opt\/okta-owner-ai\/service.mjs/);
  assert.match(unit,/InaccessiblePaths=.*\/srv\/okta-desk/);
  const instructions=await readFile(source+'/README.md','utf8');
  const dropin=instructions.split("<<'CONF'")[1].split('CONF')[0];
  assert.doesNotMatch(dropin,/SupplementaryGroups|ExecStart|Requires|BindsTo/);
  assert.match(instructions,/usermod -aG okta-ai okta-desk/);
});

test('125 tasks use bounded stable pages, global counts, reservations and quota breaker', async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),'owner-pages-'));
  const child=spawn(process.execPath,['deploy/reg-ru/owner-ai/service.mjs'],{env:{...process.env,OWNER_AI_STATE:dir,OWNER_AI_SOCKET:path.join(dir,'queue.sock'),OWNER_AI_TEST_STDIO:'1'},stdio:['pipe','pipe','inherit']});
  const pending=[];
  createInterface({input:child.stdout}).on('line',line=>{const p=pending.shift(),r=JSON.parse(line);r.ok?p.resolve(r.value):p.reject(Error(r.error));});
  const call=body=>new Promise((resolve,reject)=>{pending.push({resolve,reject});child.stdin.write(JSON.stringify(body)+'\n');});
  try {
    await call({action:'create',id:'synthetic-0000',prompt:'Старое полное поручение '.repeat(100)});
    const {code}=await call({action:'pair'}),{token}=await call({action:'worker-pair',code});
    const {job}=await call({action:'worker-claim',token});
    for(let i=1;i<125;i++){const id='synthetic-'+String(i).padStart(4,'0');await call({action:'create',id,prompt:'Синтетика '+i});await call({action:'stop',id});}
    const {DatabaseSync}=await import('node:sqlite');const fixtureDB=new DatabaseSync(path.join(dir,'team.sqlite'));fixtureDB.exec('UPDATE jobs SET created=1');fixtureDB.close();
    let page=await call({action:'list'});assert.equal(page.jobs.length,20);assert.equal(page.counts.all,125);assert.equal(page.counts.active,1);
    assert.equal(page.jobs.some(j=>j.id===job.id),false);
    const first=page.jobs.map(j=>j.id), anchor=page.page.anchor, seen=[...first];
    await call({action:'create',id:'synthetic-newest',prompt:'Новое'});
    let cursor=page.page.older;
    while(cursor){page=await call({action:'list',pageQuery:{anchor,cursor,direction:'older',selected:job.id}});assert.equal(page.selected.id,job.id);assert.ok(page.selected.prompt.length>160);seen.push(...page.jobs.map(j=>j.id));cursor=page.page.older;}
    assert.equal(seen.length,125);assert.equal(new Set(seen).size,125);
    const back=await call({action:'list',pageQuery:{anchor,cursor:page.page.newer,direction:'newer'}});
    assert.equal(back.jobs.length,20);assert.deepEqual(back.jobs.map(j=>j.id),seen.slice(100,120));
    assert.equal((await call({action:'list'})).jobs[0].id,'synthetic-newest');
    const {reservedTurn}=await import('../deploy/reg-ru/owner-ai/protocol.mjs');let turns=0;
    const client={call:async()=>({thread:{id:'t'},activePermissionProfile:{id:'okta-read'}}),turn:async()=>{turns++;return 'Синтетический ответ';}};
    const reserve=()=>call({action:'worker-reserve',token,id:job.id,generation:job.generation,stage:0});
    await reservedTurn(client,reserve,{permissions:'okta-read'},'Синтетика',false);
    assert.equal((await reservedTurn(client,reserve,{permissions:'okta-read'},'Повтор',false)).cancelled,true);assert.equal(turns,1);
    await call({action:'worker-quota-pause',token,id:job.id,generation:job.generation});
    for(let i=0;i<5;i++)assert.equal((await call({action:'worker-claim',token})).job,null);
    assert.equal(turns,1);assert.equal((await call({action:'list'})).queue.paused,1);
    await call({action:'queue-resume'});
    const again=(await call({action:'worker-claim',token})).job;assert.equal(again.id,job.id);
    await call({action:'stop-all'});
    const empty=await call({action:'list',pageQuery:{filter:'active'}});assert.equal(empty.jobs.length,0);assert.equal(empty.counts.active,0);assert.equal(empty.counts.all,126);
    assert.equal((await call({action:'worker-heartbeat',token,id:job.id,generation:again.generation})).cancelled,true);
  } finally {child.kill();await once(child,'exit');await rm(dir,{recursive:true,force:true});}
});

test('GET query cannot mutate queue and unknown quota blocks without turn calls',async()=>{
  let received;
  const viewer={staff_access:true,is_owner:true,role:'manager',account_email:'owner@example.test'};
  const env={TEAM_OWNER_EMAIL:'owner@example.test',OWNER_AI:async(method,body)=>{received=body;return {jobs:[]};}};
  await ownerAI(new Request('https://desk.test/api/owner-ai?action=stop-all&filter=active&cursor=10',{headers:{'Sec-Fetch-Site':'same-origin'}}),env,viewer);
  assert.deepEqual(received,{action:'list',pageQuery:{cursor:'10',filter:'active'}});
  const {Codex}=await import('../deploy/reg-ru/owner-ai/protocol.mjs');
  let turns=0;
  await assert.rejects(Codex.prototype.check.call({call:async(method)=>{
    if(method==='turn/start')turns++;
    if(method==='permissionProfile/list')return {data:[{id:'okta-read',allowed:true},{id:'okta-write',allowed:true}]};
    if(method==='account/read')return {account:{type:'chatgpt',planType:'pro'}};
    throw Error('Synthetic RPC failure');
  }}),error=>error.quota===true);
  assert.equal(turns,0);
});

test('context compression preserves repeated code lines and references identical full answers',async()=>{
 const {compactContext}=await import('../deploy/reg-ru/owner-ai/protocol.mjs');
 const answer='if (x) {\n  log(x);\n}\nif (y) {\n  log(x);\n}';
 const context=compactContext([{role:'A',sha:'a',answer},{role:'B',sha:'b',answer},{role:'C',sha:'c',answer:'skipped',skipped:true}]);
 assert.ok(context.includes(answer));assert.ok(context.includes('«A»'));assert.ok(!context.includes('skipped'));
});
