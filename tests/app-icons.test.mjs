import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

const read=(path,encoding)=>readFile(new URL('../'+path,import.meta.url),encoding);
const publicPath=url=>'public'+new URL(url,'https://desk.test').pathname;
async function png(file,size){
  const bytes=await read(file);
  assert.deepEqual(bytes.subarray(0,8),Buffer.from([137,80,78,71,13,10,26,10]),file);
  assert.deepEqual([bytes.readUInt32BE(16),bytes.readUInt32BE(20)],[size,size],file);
  return bytes;
}

test('each PWA, Apple, favicon and notification reference serves the requested dimensions and masking surface',async()=>{
  const manifest=JSON.parse(await read('public/manifest.webmanifest','utf8'));
  for(const purpose of ['any','maskable']){
    const entries=manifest.icons.filter(icon=>icon.purpose===purpose);
    assert.deepEqual(entries.map(icon=>icon.sizes).sort(),['192x192','512x512']);
    for(const entry of entries){
      const bytes=await png(publicPath(entry.src),Number(entry.sizes.split('x')[0]));
      assert.equal(bytes[25],purpose==='maskable'?2:6,'Maskable launchers use an opaque RGB tile');
    }
  }
  const html=await read('src/index.html','utf8');
  const icons=[...html.matchAll(/<link rel="(icon|apple-touch-icon)"[^>]* sizes="(\d+)x\2" href="([^"]+)"/g)];
  assert.deepEqual(icons.map(([,rel,size])=>[rel,Number(size)]),[['icon',16],['icon',32],['apple-touch-icon',180]]);
  for(const [,rel,size,src] of icons){
    const bytes=await png(publicPath(src),Number(size));
    assert.equal(bytes[25],rel==='apple-touch-icon'?2:6);
  }
  for(const file of ['public/sw.js','src/client/alarms.jsx']){
    const code=await read(file,'utf8');
    const notice=/icon:'([^']+)',badge:'([^']+)'/.exec(code);
    assert.ok(notice,file);
    await png(publicPath(notice[1]),192);
    assert.equal((await png(publicPath(notice[2]),96))[25],6,'Status bar badge has an alpha channel');
  }
});

test('Android supplies legacy, adaptive and monochrome launcher resources using the same Okta-Desk geometry',async()=>{
  for(const [density,size] of [['mdpi',48],['hdpi',72],['xhdpi',96],['xxhdpi',144],['xxxhdpi',192]])
    await png('android/res/mipmap-'+density+'/app_icon.png',size);
  const geometry=(await read('design/okta-desk.svg','utf8')).match(/\sd="([^"]+)"/)[1].trim().replace(/\s+/g,' ');
  const drawable=await read('android/res/drawable/desk_mark.xml','utf8');
  assert.equal(drawable.match(/android:pathData="([^"]+)"/)[1],geometry);
  const manifest=await read('android/AndroidManifest.xml','utf8');assert.match(manifest,/android:icon="@mipmap\/app_icon"/);
  for(const version of [26,33]){
    const adaptive=await read('android/res/mipmap-anydpi-v'+version+'/app_icon.xml','utf8');
    assert.match(adaptive,/<background android:drawable="@color\/desk_icon_background"/);
    assert.match(adaptive,/<foreground android:drawable="@drawable\/desk_mark"/);
    assert.equal(adaptive.includes('<monochrome android:drawable="@drawable/desk_mark"'),version===33);
  }
});
