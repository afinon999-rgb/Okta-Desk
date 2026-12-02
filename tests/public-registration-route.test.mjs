import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../dist/server/index.js';

test('an unauthenticated GET or HEAD can open the exact registration page while staff APIs remain private',async()=>{
  const fetchPage=(path,method='GET',headers={})=>worker.fetch(new Request('https://desk.example'+path,{method,headers}),{});
  const html=await (await fetchPage('/')).text();
  assert.match(html,/<div id="root"><\/div>/);
  for(const path of ['/register','/register/','/recover','/recover/']){
    const page=await fetchPage(path);
    assert.equal(page.status,200);
    assert.match(page.headers.get('Content-Type'),/^text\/html/);
    assert.equal(await page.text(),html);
    assert.equal(await (await fetchPage(path,'HEAD')).text(),'');
    assert.equal((await fetchPage(path,'GET',{'If-None-Match':page.headers.get('ETag')})).status,304);
    assert.equal((await fetchPage(path,'POST')).status,405);
  }
  assert.equal((await fetchPage('/register/invite')).status,404);
  assert.equal((await fetchPage('/register-elsewhere')).status,404);
  assert.equal((await fetchPage('/api/state')).status,401);
});
