import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {join,relative,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {embeddedAssets,packagedAsset,stampWebRelease} from '../scripts/web-release.mjs';

test('public asset packaging rejects installers including a renamed APK',async()=>{
  const signed=await readFile(new URL('../android/artifacts/Okta-Desk-1.0.0.apk',import.meta.url));
  assert.throws(()=>packagedAsset(Buffer.from('placeholder'),'public/file.APK'),/verified release handler/);
  assert.throws(()=>packagedAsset(signed,'public/photos/file.webp'),/verified release handler/);
});

test('Worker text embedding preserves exact bytes, retry offsets and tags with binary fallback',()=>{
  const text='// 🐙 Привет\r\nimport("./lazy.js")',retry={positions:[text.indexOf('./lazy.js')]};
  const source={'/app.js':{...packagedAsset(text),retry},'/empty.css':packagedAsset(''),
    '/bad.txt':packagedAsset(Buffer.from([0xc3,0x28])),'/bom.js':packagedAsset('\uFEFF'+text),
    '/photo.png':packagedAsset('ascii')};
  const embedded=embeddedAssets(source);
  assert.deepEqual(embedded['/app.js'],{text,tag:source['/app.js'].tag,retry});
  assert.equal(embedded['/empty.css'].text,'');
  for(const url of ['/bad.txt','/bom.js','/photo.png'])assert.deepEqual(embedded[url],source[url]);
  for(const [url,asset] of Object.entries(embedded)){
    const bytes=typeof asset.text==='string'?Buffer.from(asset.text):Buffer.from(asset.body,'base64');
    assert.deepEqual(bytes,Buffer.from(source[url].body,'base64'));
  }
});

const template='<!doctype html><meta name="okta-desk-build" content="__DESK_BUILD__"/><title>Okta-Desk</title>';
const buildOf=release=>JSON.parse(release.descriptor).build;

test('web release IDs cover shell, service worker, lazy pages, styles and public assets independently of insertion order and previous output',()=>{
  const files=Object.fromEntries(['/sw.js','/manifest.webmanifest','/assets/lazy.js','/assets/main.css','/photos/photo.webp','/fonts/font.woff2'].map((url,i)=>[url,packagedAsset(Buffer.from([i,255-i]))]));
  const stamped=stampWebRelease(template,files),id=buildOf(stamped);
  assert.match(id,/^[a-f0-9]{64}$/);assert.ok(stamped.html.includes('content="'+id+'"'));
  assert.deepEqual(stampWebRelease(template,Object.fromEntries(Object.entries(files).reverse())),stamped);
  assert.deepEqual(stampWebRelease(stamped.html,{...files,'/index.html':packagedAsset(stamped.html),'/desk-version.json':packagedAsset(stamped.descriptor)}),stamped);
  for(const url of Object.keys(files))assert.notEqual(buildOf(stampWebRelease(template,{...files,[url]:packagedAsset('Updated')})),id,url);
  assert.notEqual(buildOf(stampWebRelease(template.replace('<title>','<title>Главная · '),files)),id);
  const renamed={...files,'/assets/another.js':files['/assets/lazy.js']};delete renamed['/assets/lazy.js'];
  assert.notEqual(buildOf(stampWebRelease(template,renamed)),id);
});

test('deployed descriptor agrees with all HTML entrances and the emitted assets without authentication or private state',async()=>{
  const {default:worker}=await import('../dist/server/index.js');
  const get=(path,init)=>worker.fetch(new Request('https://desk.test'+path,init),{});
  const url='/desk-version.json',response=await get(url);
  assert.equal(response.status,200);assert.match(response.headers.get('Content-Type'),/^application\/json/);
  assert.equal(response.headers.get('Cache-Control'),'no-store');assert.equal(response.headers.get('Set-Cookie'),null);
  assert.equal(response.headers.get('Strict-Transport-Security'),'max-age=31536000');
  const sticker=await get('/stickers/vibe-01-laugh.svg');
  assert.equal(sticker.status,200);assert.equal(sticker.headers.get('Content-Type'),'image/svg+xml');
  assert.match(await sticker.text(),/^<svg[^>]+viewBox="0 0 36 36"/);
  for(const [path,type] of [['/stickers/fluent-01-laugh.webp','image/webp'],['/stickers/fluent-01-laugh.png','image/png']]){
    const image=await get(path);assert.equal(image.status,200);assert.equal(image.headers.get('Content-Type'),type);
  }
  const descriptor=await response.text(),{build}=JSON.parse(descriptor);
  assert.deepEqual(JSON.parse(descriptor),{build});assert.match(build,/^[a-f0-9]{64}$/);
  for(const entry of ['/','/index.html','/register','/recover/']){
    const shell=await (await get(entry)).text();assert.ok(shell.includes('<meta name="okta-desk-build" content="'+build+'"/>'),entry);
  }
  const dist=fileURLToPath(new URL('../dist/client/',import.meta.url)),assets={};
  for(const item of await readdir(dist,{withFileTypes:true,recursive:true})){
    if(item.isFile()){
      const file=join(item.parentPath,item.name),url='/'+relative(dist,file).split(sep).join('/');
      assets[url]=packagedAsset(await readFile(file));
    }
  }
  assert.equal(stampWebRelease(await readFile(join(dist,'index.html'),'utf8'),assets).descriptor,descriptor);
  const head=await get(url,{method:'HEAD'});assert.equal(head.status,200);assert.equal(await head.text(),'');
  assert.equal(head.headers.get('ETag'),response.headers.get('ETag'));
  const unchanged=await get(url,{headers:{'If-None-Match':response.headers.get('ETag')}});
  assert.equal(unchanged.status,304);assert.equal(unchanged.headers.get('Cache-Control'),'no-store');
  assert.equal((await get(url,{method:'POST'})).status,405);
});
