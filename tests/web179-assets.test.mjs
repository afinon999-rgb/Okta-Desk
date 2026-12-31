import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {withWeb179Assets} from '../scripts/web179-assets.mjs';
import {packagedAsset} from '../scripts/web-release.mjs';
import worker from '../dist/server/index.js';

const previous=await withWeb179Assets({});
const get=(url,options)=>worker.fetch(new Request('https://desk.test'+url,options),{});

test('web-v179 compatibility is confined to the previous lazy graph and preserves current files',async()=>{
  assert.equal(Object.keys(previous).length,64);
  for(const [url,asset] of Object.entries(previous)){
    assert.match(url,/^\/assets\/(?!okta-)[\w-]+-[A-Z0-9]{8}\.(?:js|css)$/);
    const source=Buffer.from(asset.body,'base64').toString('utf8');
    for(const [child] of source.matchAll(/\/assets\/[\w-]+-[A-Z0-9]{8}\.(?:js|css)\b/g)){
      assert(Object.hasOwn(previous,child),url+' references '+child);
    }
    const response=await get(url);
    assert.equal(response.status,200,url);
    assert.equal(response.headers.get('ETag'),asset.tag,url);
    assert.equal(response.headers.get('Cache-Control'),'private, max-age=31536000, immutable');
    assert.equal(Buffer.from(await response.arrayBuffer()).toString('base64'),asset.body,url);
  }
  const client=new URL('../dist/client/',import.meta.url);
  for(const name of ['index.html','desk-version.json','manifest.webmanifest','sw.js',...(await readdir(new URL('assets/',client))).map(file=>'assets/'+file)]){
    const original=await readFile(new URL(name,client));
    const actual=await get('/'+name);
    assert.equal(actual.status,200,name);
    assert.equal(actual.headers.get('ETag'),packagedAsset(original).tag,name);
    assert.deepEqual(Buffer.from(await actual.arrayBuffer()),original,name);
  }
  for(const url of ['/assets/okta-desk-FV3OXT6E.js','/assets/okta-desk-HXSMDRWU.css','/assets/okta-launch-TL6XXWO3.js',
    '/assets/views-P4JRRW3M.js','/assets/chat-DLI5MF4K.js', // web-v178 must not be chained
    '/assets/views-XHV6KIGM.js.map','/assets/views-00000000.js','/views-XHV6KIGM.js','/assets/web179-assets.json.br','/assets/test.apk']){
    const current=(await readdir(new URL('assets/',client))).some(name=>url==='/assets/'+name);
    assert.equal((await get(url)).status,current?200:404,url);
  }
});

test('legacy assets cannot shadow new bytes or change how shared modules retry',async()=>{
  const url='/assets/views-XHV6KIGM.js',current=Object.freeze({[url]:previous[url]});
  assert.equal((await withWeb179Assets(current))[url],current[url]);
  await assert.rejects(withWeb179Assets({[url]:packagedAsset('different')}),/collision/);
  await assert.rejects(withWeb179Assets({[url]:{...previous[url],retry:undefined}}),/collision/);
});

test('all web-v179 sections and styles retain their exact bytes and ETags for all three retries',async()=>{
  const tags=[];
  for(const url of Object.keys(previous).sort()){
    for(const n of [0,1,2,3]){
      const path=url+(n?'?retry='+n:''),response=await get(path),tag=response.headers.get('ETag');
      assert.equal(response.status,200,path);
      assert.equal(packagedAsset(Buffer.from(await response.arrayBuffer())).tag,tag,path);
      assert.equal((await get(path,{headers:{'If-None-Match':tag}})).status,304,path);
      tags.push([path,tag]);
    }
  }
  // Digest of all 256 [path, ETag] pairs extracted directly from web-v179.
  assert.equal(createHash('sha256').update(JSON.stringify(tags)).digest('hex'),
    '387f73e944bfd4e5c9809fb7b9f3a43999abe7d08dd3113b6bc26674b07b2b0e');
  for(const url of ['/assets/views-XHV6KIGM.js','/assets/chat-4MBR7M27.js','/assets/conversation-KI4J5SJZ.css']){
    assert.equal((await get(url+'?retry=4')).headers.get('ETag'),previous[url].tag);
  }
});
