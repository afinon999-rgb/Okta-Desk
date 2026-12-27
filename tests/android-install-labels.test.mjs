import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {readFileSync} from 'node:fs';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {build} from 'esbuild';
import {androidAppName,androidInstallHint,legacyAndroidId,mobileAndroidId} from '../src/mobile-install.js';
const require=createRequire(import.meta.url);
const registered=JSON.parse(readFileSync(new URL('../android/release.json',import.meta.url)));
async function components(code,installed=15,overrides={}){
 const metadata={...registered,versionCode:code,versionName:code===16?'2.0.4':code===17?'2.0.5':'3.0.0',packageName:mobileAndroidId,...overrides};
 metadata.file='Okta-Desk-'+metadata.versionName+'.apk';
 const result=await build({stdin:{contents:`export {InstallOptions,AndroidDownloadPage,AndroidPackageUpdate,PublicInstallOptions} from './src/client/install-options.jsx';`,loader:'jsx',resolveDir:process.cwd()},bundle:true,write:false,platform:'node',format:'esm',plugins:[{name:'synthetic-android-labels',setup(p){
  p.onResolve({filter:/^react$/},()=>({path:'react',namespace:'fixture'}));
  p.onResolve({filter:/^react-dom$/},()=>({path:'portal',namespace:'fixture'}));
  p.onResolve({filter:/node_modules\/react\/index\.js$/},a=>({path:pathToFileURL(a.path).href,external:true}));
  p.onResolve({filter:/\/ui\.jsx$/},()=>({path:'ui',namespace:'fixture'}));
  p.onLoad({filter:/.*/,namespace:'fixture'},a=>({loader:'jsx',contents:a.path==='react'?`import React from ${JSON.stringify(require.resolve('react'))};export * from ${JSON.stringify(require.resolve('react'))};export default React;export const useState=()=>[true,()=>{}];export const useEffect=()=>{};export const useRef=()=>({current:null});`:a.path==='portal'?`export const createPortal=node=>node;`:`import React from 'react';export function Dialog({title,children}){return <section role="dialog"><h2>{title}</h2>{children}</section>;}`}));
  p.onLoad({filter:/android\/release\.json$/},()=>({contents:JSON.stringify(metadata),loader:'json'}));
 }}]});
 return {...await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64')+'#'+code+'-'+installed),metadata};
}

test('display names retain old packages and versions while future APK names omit Mobile',()=>{
 for(const code of [12,15,16])assert.equal(androidAppName({versionCode:code}), 'Okta-Desk Mobile');
 assert.equal(androidAppName({versionCode:11,packageName:legacyAndroidId}),'Okta-Desk');
 for(const code of [17,18,30]){
  assert.equal(androidAppName({versionCode:code}),'Okta-Desk');
  assert.doesNotMatch(androidInstallHint({versionCode:code}),/Mobile|1\.8\.0|рядом/i);
  assert.match(androidInstallHint({versionCode:code}),/2\.0 и новее/);
 }
});

test('settings, offered metadata, update dialog and download page preserve links and version-specific labels',async t=>{
 const navigator=Object.getOwnPropertyDescriptor(globalThis,'navigator');
 const oldWindow=globalThis.window,oldDocument=globalThis.document;
 globalThis.document={body:{}};
 globalThis.window={location:{search:'?desk_android=15&desk_package=mobile',pathname:'/android-mobile/install'},matchMedia:()=>({matches:false})};
 Object.defineProperty(globalThis,'navigator',{configurable:true,value:{userAgent:'Android'}});
 t.after(()=>{globalThis.document=oldDocument;globalThis.window=oldWindow;if(navigator)Object.defineProperty(globalThis,'navigator',navigator);else delete globalThis.navigator;});
 for(const code of [16,17,18]){
  const view=await components(code),latest=view.metadata,android={latest,offered:true,defer(){}};
  const settings=renderToStaticMarkup(React.createElement(view.InstallOptions,{android}));
  const dialog=renderToStaticMarkup(React.createElement(view.AndroidPackageUpdate,{android}));
  const page=renderToStaticMarkup(React.createElement(view.AndroidDownloadPage));
  // Native entry contains metadata only. The package and URI must remain unchanged.
  const expected='intent://update/mobile#Intent;scheme=oktadeskmobile;package=ru.oktabrew.desk.mobile;i.versionCode='+code;
  assert.ok(settings.includes(expected));assert.ok(dialog.includes(expected));
  assert.ok(page.includes(expected));
  assert.ok(page.includes('Обновить · '+latest.versionName));
  assert.doesNotMatch(page,/download=|Откройте скачанный файл|2\.0 и новее/);
  assert.match(dialog,/После загрузки Android попросит подтвердить обновление/);
  if(code<=16){
   assert.match(settings,/Обновить ·/);assert.match(dialog,/Okta-Desk Mobile/);
  }else{
   for(const html of [settings,dialog,page])assert.doesNotMatch(html,/Okta-Desk Mobile|Обновить Mobile|Установить Mobile|1\.8\.0|рядом/i);
   assert.match(page,/<h1>Приложение для Android/);
  }
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{userAgent:'Android OktaDesk/11'}});
  const migration={...android,migration:true};
  const choice=renderToStaticMarkup(React.createElement(view.InstallOptions,{android:migration}));
  const banner=renderToStaticMarkup(React.createElement(view.AndroidPackageUpdate,{android:migration}));
  for(const html of [choice,banner]){
   assert.match(html,/href="\/\?install=android"/);
   assert.equal(html.includes('Mobile'),code<=16);
  }
  if(code===16){
   const future={...migration,latest:{...latest,versionCode:17,versionName:'2.0.5'}};
   const next=renderToStaticMarkup(React.createElement(view.InstallOptions,{android:future}));
   assert.match(next,/Установить Okta-Desk/);assert.doesNotMatch(next,/Mobile/);
  }
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{userAgent:'Android'}});
 }
 globalThis.window.location.search='?desk_android=14&desk_package=mobile';
 const fallback=await components(17,14);
 const fallbackHtml=renderToStaticMarkup(React.createElement(fallback.AndroidPackageUpdate,{android:{latest:fallback.metadata,offered:true,defer(){}}}));
 assert.match(fallbackHtml,/Удалять приложение не нужно/);
 assert.match(fallbackHtml,/href="\/download\/android\/mobile\.apk"/);
 assert.doesNotMatch(fallbackHtml,/Mobile/);
 Object.defineProperty(globalThis,'navigator',{configurable:true,value:{userAgent:'iPhone Safari'}});
 const apple=[];
 for(const code of [16,17]){
  const view=await components(code);
  apple.push(renderToStaticMarkup(React.createElement(view.InstallOptions,{android:{latest:view.metadata}})));
 }
 assert.equal(apple[0],apple[1],'Android naming must not change iOS installation controls');
 Object.defineProperty(globalThis,'navigator',{configurable:true,value:{userAgent:'iPhone Safari',standalone:true}});
 const guide=renderToStaticMarkup(React.createElement(fallback.InstallOptions,{}));
 assert.match(guide,/Устанавливать веб-приложение заново не нужно/);
 assert.match(guide,/автоматически проверяет обновления/);
 assert.match(guide,/пока вы закончите ввод или отправку файла/);
 assert.match(guide,/прежний значок/);
 assert.doesNotMatch(guide,/«Обновить»|«Позже»|При новом запуске загружается/);
});


test('recognized Mobile update entries never download APK or emit an intent in WebView',async t=>{
 const navigator=Object.getOwnPropertyDescriptor(globalThis,'navigator');
 const oldWindow=globalThis.window,oldDocument=globalThis.document;
 globalThis.document={body:{}};
 t.after(()=>{globalThis.window=oldWindow;globalThis.document=oldDocument;if(navigator)Object.defineProperty(globalThis,'navigator',navigator);else delete globalThis.navigator;});
 const surface=(ua,installed)=>{
  globalThis.window={location:{search:installed?'?desk_android='+installed+'&desk_package=mobile':'',pathname:'/android-mobile/install'},matchMedia:()=>({matches:false})};
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{userAgent:ua}});
 };
 for(const installed of [15,19,20,21]){
  surface('Android',installed);
  const view=await components(20,installed);
  for(const Component of [view.PublicInstallOptions,view.AndroidDownloadPage]){
   const html=renderToStaticMarkup(React.createElement(Component));
   assert.doesNotMatch(html,/download=|href="\/download\/android/);
   if(installed<20){assert.match(html,/intent:\/\/update\/mobile/);assert.match(html,/Обновить · 3\.0\.0/);if(Component===view.AndroidDownloadPage){assert.match(html,/После загрузки Android попросит подтвердить обновление\./);assert.match(html,/Проверка установочного файла/);}}
   else{assert.match(html,/Уже установлено/);assert.match(html,/Android/);assert.doesNotMatch(html,/intent:/);}
  }
 }
 surface('Android OktaDeskMobile OktaDesk/19',0);
 const embedded=await components(20,0);
 for(const Component of [embedded.PublicInstallOptions,embedded.AndroidDownloadPage]){
  const html=renderToStaticMarkup(React.createElement(Component));
  assert.match(html,/Войдите, чтобы обновить/);assert.equal((html.match(/href="\/"/g)||[]).length,Component===embedded.AndroidDownloadPage?1:0);assert.doesNotMatch(html,/intent:|download=|href="\/download\/android/);
 }
 const profile=renderToStaticMarkup(React.createElement(embedded.InstallOptions,{android:{latest:embedded.metadata}}));
 assert.match(profile,/href="\/android\/check-update"/);assert.doesNotMatch(profile,/intent:|download=/);
 for(const [ua,installed] of [['Android',0],['Android',14],['Android OktaDesk/11',0]]){
  surface(ua,installed);
  const view=await components(20,installed);
  const html=renderToStaticMarkup(React.createElement(view.AndroidDownloadPage));
  assert.match(html,/href="\/download\/android\/latest\.apk" download/);assert.match(html,/Скачать APK/);
 }
 surface('Android',19);
 const view=await components(20,19),valid=view.metadata;
 for(const invalid of [{...valid,size:0},{...valid,size:'100'},{...valid,size:25*1024*1024},{...valid,versionName:{bad:true}},{...valid,versionName:'x;S.url=evil'},{...valid,packageName:'ru.oktabrew.desk'},{...valid,file:'other.apk'}]){
  const android={latest:invalid,offered:true,check(){},defer(){}};
  for(const Component of [view.InstallOptions,view.AndroidPackageUpdate]){
   const html=renderToStaticMarkup(React.createElement(Component,{android}));
   assert.match(html,/Не удалось проверить обновление/);assert.match(html,/Повторить проверку/);
   assert.doesNotMatch(html,/intent:|href="\/download\/android/);
  }
 }
});
