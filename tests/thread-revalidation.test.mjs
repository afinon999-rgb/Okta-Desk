import test from 'node:test';
import assert from 'node:assert/strict';
import {api,revalidatePage,setClientWorkspace} from '../src/client/api.js';

test('JSON and proxy errors describe the failed operation and retain the HTTP status',async t=>{
  const cases=[
    [503,'Unavailable',undefined,'Сервис временно недоступен. Попробуйте ещё раз.'],
    [401,'Sign in',undefined,'Войдите в аккаунт и попробуйте ещё раз.'],
    [403,'Forbidden',undefined,'Недостаточно прав для этого действия.'],
    [400,'{}',undefined,'Не удалось загрузить данные.'],
    [400,'{}',{value:1},'Не удалось сохранить изменения.'],
    [409,JSON.stringify({error:'Откройте запись заново.'}),{value:1},'Откройте запись заново.']
  ];
  let response;
  t.mock.method(globalThis,'fetch',async()=>response);
  for(const [status,body,data,message] of cases){
    response=new Response(body,{status});
    await assert.rejects(api('support',data),err=>err.status===status&&err.message===message);
  }
});

test('only an authorized unchanged page reuses the mounted conversation, with private requests on every poll',async t=>{
  setClientWorkspace('brew','colleague');
  const calls=[],page={messages:[{seq:1,body:'Смена'}],read_through:0};
  const replies=[
    Response.json(page,{headers:{ETag:'"first"'}}),
    new Response(null,{status:304}),
    Response.json({...page,read_through:1},{headers:{ETag:'"read"'}}),
    Response.json({error:'Переписка недоступна.'},{status:403}),
    Response.json(page),
    Response.json(page)
  ];
  t.mock.method(globalThis,'fetch',async(url,options)=>{calls.push({url,options});return replies.shift();});
  const path='thread?region=kmv&id=bar';
  const first=await revalidatePage(path);
  assert.equal(first.etag,'"first"');
  assert.deepEqual(first.value,page);
  assert.equal(await revalidatePage(path,first),first);
  const changed=await revalidatePage(path,first);
  assert.equal(changed.value.read_through,1);
  await assert.rejects(revalidatePage(path,changed),e=>e.status===403);
  // A server without validators (during a deployment or through a relay) serves normal JSON.
  const withoutTag=await revalidatePage(path);assert.equal(withoutTag.etag,'');
  assert.deepEqual(await api(path),page);
  assert.deepEqual(calls.map(({options})=>options.headers['If-None-Match']),[undefined,'"first"','"first"','"read"',undefined,undefined]);
  for(const {url,options} of calls){
    assert.equal(url,'/api/'+path);
    assert.equal(options.cache,'no-store');assert.equal(options.credentials,'same-origin');
    assert.equal(options.headers['X-Okta-Account'],'colleague');assert.equal(options.headers['X-Okta-Format'],'brew');
  }
});

test('an unchanged activity read still wakes same-login peers and rejects a different validator',async t=>{
  const {apiWithTimeout}=await import('../src/client/api.js');
  const prior=Object.getOwnPropertyDescriptor(globalThis,'window');
  globalThis.window=new EventTarget();
  t.after(()=>prior?Object.defineProperty(globalThis,'window',prior):delete globalThis.window);
  let ready=0;
  window.addEventListener('desk-read-ready',()=>ready++);
  setClientWorkspace('brew','fixture');
  const replies=[Response.json({total:3},{headers:{ETag:'W/"abc"'}}),
    new Response(null,{status:304,headers:{ETag:'"abc"'}}),new Response(null,{status:304,headers:{ETag:'"bad"'}})];
  const calls=[];
  t.mock.method(globalThis,'fetch',async(_,opts)=>{calls.push(opts.headers['If-None-Match']);return replies.shift();});
  const poll=previous=>apiWithTimeout('activity?chat=all',undefined,12000,{previous,retry:false}).result;
  const first=await poll(null);assert.equal((await poll(first)),first);
  await assert.rejects(poll(first),err=>err.invalidBody&&err.status===304);
  assert.equal(ready,2);assert.deepEqual(calls,[undefined,'W/"abc"','W/"abc"']);
});
