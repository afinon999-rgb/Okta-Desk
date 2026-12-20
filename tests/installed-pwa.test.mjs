import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
import {mobileInstallPage} from '../src/mobile-install.js';
import {packagedAsset} from '../scripts/web-release.mjs';
const read=path=>readFile(new URL('../'+path,import.meta.url));
const origin='https://desk.test';
const oldBytes=await read('tests/fixtures/pwa-web-v126/manifest.webmanifest');
const old=JSON.parse(oldBytes),source=JSON.parse(await read('tests/fixtures/pwa-web-v126/source.json'));
const current=JSON.parse(await read('public/manifest.webmanifest'));
const assets={};
for(const path of ['/manifest.webmanifest','/sw.js','/favicon.ico','/app-180.png','/apple-touch-icon-octopus-180.png',...current.icons.map(icon=>new URL(icon.src,origin).pathname)])
  assets[path]=packagedAsset(await read('public'+path));
assets['/index.html']=packagedAsset(await read('src/index.html'));
// Exercise the real asset handler, without requiring unrelated APK signing tools or a database.
const result=await build({entryPoints:[new URL('../src/server/worker.js',import.meta.url).pathname],bundle:true,write:false,format:'esm',platform:'browser',plugins:[{name:'pwa-assets',setup(b){
  b.onResolve({filter:/^virtual:/},a=>({path:a.path,namespace:'pwa'}));
  b.onLoad({filter:/.*/,namespace:'pwa'},a=>({loader:'json',contents:JSON.stringify(a.path==='virtual:coffee-assets'?assets:{installers:{},channels:{}})}));
}}]});
const {default:worker}=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].text).toString('base64'));
const get=(path,options)=>worker.fetch(new Request(origin+path,options),{});

test('web-v126 identity and manifest URL survive the octopus update',async()=>{
  assert.equal(createHash('sha256').update(oldBytes).digest('hex'),source.manifestSha256);
  for(const key of ['id','start_url','scope','name','short_name','display'])assert.equal(current[key],old[key],key);
  for(const path of ['/','/index.html','/register','/register/','/recover','/recover/',mobileInstallPage]){
    const response=await get(path);
    assert.equal(response.status,200,path);
    assert.equal(response.headers.get('cache-control'),'private, no-cache');
    assert.match(await response.text(),new RegExp('rel="manifest" href="'+source.manifestHref.replace('.', '\\.')+'"'));
  }
  assert.notEqual(assets[source.manifestHref].tag,packagedAsset(oldBytes).tag);
  const response=await get(source.manifestHref,{headers:{'If-None-Match':packagedAsset(oldBytes).tag}});
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),current);
});

test('old icon queries and standard discovery paths serve current bytes with revalidation',async()=>{
  const pairs=[['/apple-touch-icon.png','/app-180.png'],['/apple-touch-icon-precomposed.png','/app-180.png'],
    ...[57,72,76,114,120,144,152,167,180].flatMap(size=>[['/apple-touch-icon-'+size+'x'+size+'.png','/app-180.png'],['/apple-touch-icon-'+size+'x'+size+'-precomposed.png','/app-180.png']]),
    ['/apple-touch-icon-octopus-180.png','/app-180.png'],
    ...old.icons.map(icon=>[icon.src,new URL(icon.src,origin).pathname]),['/favicon.ico','/favicon.ico'],['/sw.js','/sw.js'],[source.manifestHref,source.manifestHref]];
  for(const [path,target] of pairs){
    const response=await get(path),etag=response.headers.get('etag');
    assert.equal(response.status,200,path);
    assert.equal(response.headers.get('cache-control'),'private, no-cache',path);
    assert.equal(etag,assets[target].tag,path);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),Buffer.from(assets[target].body,'base64'),path);
    const head=await get(path,{method:'HEAD'});
    assert.equal(head.status,200);assert.equal(await head.text(),'');assert.equal(head.headers.get('etag'),etag);
    const fresh=await get(path,{headers:{'If-None-Match':etag}});
    assert.equal(fresh.status,304);assert.equal(await fresh.text(),'');assert.equal(fresh.headers.get('cache-control'),'private, no-cache');
    assert.equal((await get(path,{headers:{'If-None-Match':'"old-icon"'}})).status,200);
  }
  for(const [path,etag] of Object.entries(source.iconETags)){
    const response=await get(path,{headers:{'If-None-Match':etag}});
    assert.equal(response.status,200,path);assert.notEqual(response.headers.get('etag'),etag);
  }
  assert.equal((await get('/apple-touch-icon.png')).headers.get('content-type'),'image/png');
  assert.equal((await get('/favicon.ico')).headers.get('content-type'),'image/vnd.microsoft.icon');
});

test('ICO contains exactly the approved 32px PNG in a valid single-image directory',async()=>{
  const ico=await read('public/favicon.ico'),png=await read('public/desk-favicon-32.png');
  assert.deepEqual([...ico.subarray(0,8)],[0,0,1,0,1,0,32,32]);
  assert.equal(ico.readUInt16LE(10),1);assert.equal(ico.readUInt16LE(12),32);
  assert.equal(ico.readUInt32LE(14),png.length);assert.equal(ico.readUInt32LE(18),22);
  assert.deepEqual(ico.subarray(22),png);
});

test('stable no-query Apple PNG is the approved octopus and manifest identity is unchanged',async()=>{
 const html=await read('src/index.html');
 assert.match(html.toString(),/rel="apple-touch-icon" sizes="180x180" href="\/apple-touch-icon-octopus-180\.png"/);
 assert.deepEqual(await read('public/apple-touch-icon-octopus-180.png'),await read('public/app-180.png'));
 assert.equal((await read('public/apple-touch-icon-octopus-180.png')).readUInt32BE(16),180);
 for(const field of ['id','start_url','scope','name','short_name','display'])assert.equal(current[field],old[field]);
});
