import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {androidChannels} from '../src/mobile-install.js';
const code=readFileSync(new URL('../src/client/android-client.js',import.meta.url),'utf8').replace(/^import .*;$/m,'').replaceAll('export function','function')+'\nthis.link=mobileInstallerLink;';
function link(ua,search,item){const sandbox={navigator:{userAgent:ua},window:{location:{search}},URLSearchParams,androidChannels};runInNewContext(code,sandbox);return sandbox.link(item);}
const item={versionCode:16,versionName:'2.0.4',sha256:'a'.repeat(64),size:123456};
test('only Mobile 15+ uses bounded metadata-only native entry',()=>{
 for(const [ua,query] of [['Android','?desk_android=15&desk_package=mobile']]){
  const actual=link(ua,query,item);assert.match(actual,/^intent:\/\/update\/mobile#Intent;/);assert.match(actual,/;i.versionCode=16;S.versionName=2.0.4;S.sha256=a{64};l.size=123456;end$/);
  for(const invalid of [{...item,size:25*1024*1024},{...item,sha256:'https://invalid'},{...item,versionName:'2.0.4;S.url=evil'},{...item,versionCode:15},{...item,size:'100'},{...item,versionName:204},{...item,packageName:'ru.oktabrew.desk'},{...item,file:'other.apk'}])assert.equal(link(ua,query,invalid),'');
 }
 for(const [ua,query] of [['Android OktaDeskMobile OktaDesk/15',''],['Android','?desk_android=14&desk_package=mobile'],['Android','?desk_android=15'],['Desktop','']])assert.equal(link(ua,query,item),'');
});
