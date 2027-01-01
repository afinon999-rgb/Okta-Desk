import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {withWeb180Assets} from '../scripts/web180-assets.mjs';
import {packagedAsset} from '../scripts/web-release.mjs';
import worker from '../dist/server/index.js';

const previous=await withWeb180Assets({});
const get=(url,options)=>worker.fetch(new Request('https://desk.test'+url,options),{});

test('web-v180 compatibility is confined to the previous lazy graph and preserves current files',async()=>{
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
  for(const url of ['/assets/okta-desk-YOLCFB7R.js','/assets/okta-desk-XYQMLHNG.css','/assets/okta-launch-TL6XXWO3.js',
    '/assets/views-XHV6KIGM.js','/assets/chat-4MBR7M27.js', // web-v179 must not be chained
    '/assets/views-VGKVKV5Q.js.map','/assets/views-00000000.js','/views-VGKVKV5Q.js','/assets/web180-assets.json.br','/assets/test.apk']){
    const current=(await readdir(new URL('assets/',client))).some(name=>url==='/assets/'+name);
    assert.equal((await get(url)).status,current?200:404,url);
  }
});

test('legacy assets cannot shadow new bytes or change how shared modules retry',async()=>{
  const url='/assets/views-VGKVKV5Q.js',current=Object.freeze({[url]:previous[url]});
  assert.equal((await withWeb180Assets(current))[url],current[url]);
  await assert.rejects(withWeb180Assets({[url]:packagedAsset('different')}),/collision/);
  await assert.rejects(withWeb180Assets({[url]:{...previous[url],retry:undefined}}),/collision/);
});

test('all web-v180 sections and styles retain their exact bytes and ETags for all three retries',async()=>{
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
  // Digest of all 256 [path, ETag] pairs extracted directly from web-v180.
  assert.equal(createHash('sha256').update(JSON.stringify(tags)).digest('hex'),
    '2742ae52ef4f8de8946e43c7e544417c93169bdb664028875116a5b412d7a866');
  for(const url of ['/assets/views-VGKVKV5Q.js','/assets/chat-HAGFKM3M.js','/assets/conversation-KI4J5SJZ.css']){
    assert.equal((await get(url+'?retry=4')).headers.get('ETag'),previous[url].tag);
  }
});
