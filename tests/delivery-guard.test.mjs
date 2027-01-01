import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {renderToStaticMarkup} from 'react-dom/server';
const require=createRequire(import.meta.url);

test('canonical REG.RU HTML alone gets frame, base and object restrictions',async()=>{
 const data={'virtual:coffee-assets':Object.fromEntries(['/index.html','/assets/test.js','/sw.js'].map(path=>[path,{body:Buffer.from('synthetic').toString('base64'),tag:'"fixture"'}])),
 'virtual:android-installer':{installers:{},channels:{}}};
 const result=await build({entryPoints:['src/server/worker.js'],write:false,bundle:true,format:'esm',platform:'node',plugins:[{name:'fixtures',setup(p){
 p.onResolve({filter:/^virtual:/},a=>({path:a.path,namespace:'fixture'}));p.onLoad({filter:/.*/,namespace:'fixture'},a=>({contents:JSON.stringify(data[a.path]),loader:'json'}));}}]});
 const worker=(await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'))).default;
 const origin='https://desk.oktabrew.ru',policy="frame-ancestors 'self'; base-uri 'self'; object-src 'none'; script-src 'self' 'wasm-unsafe-eval'; script-src-attr 'none'; worker-src 'self'; form-action 'self'; manifest-src 'self'; connect-src 'self' blob: data:";
 const permissions='geolocation=(), payment=(), usb=(), serial=(), hid=(), camera=(self), microphone=(self), display-capture=(self)';
 for(const method of ['GET','HEAD'])for(const path of ['/','/index.html','/register','/recover','/android-mobile/install','/register/','/recover/']){
  const response=await worker.fetch(new Request(origin+path,{method}),{OKTA_PUBLIC_ORIGIN:origin},{});
  assert.equal(response.status,200);assert.equal(response.headers.get('X-Frame-Options'),'SAMEORIGIN');assert.equal(response.headers.get('Content-Security-Policy'),policy);
  assert.equal(response.headers.get('Permissions-Policy'),permissions);
 }
 const cached=await worker.fetch(new Request(origin+'/',{headers:{'If-None-Match':'"fixture"'}}),{OKTA_PUBLIC_ORIGIN:origin},{});
 assert.equal(cached.status,304);assert.equal(cached.headers.get('Content-Security-Policy'),policy);
 assert.equal(cached.headers.get('Permissions-Policy'),permissions);
 for(const [url,env] of [[origin+'/assets/test.js',{OKTA_PUBLIC_ORIGIN:origin}],[origin+'/sw.js',{OKTA_PUBLIC_ORIGIN:origin}],[origin+'/missing',{OKTA_PUBLIC_ORIGIN:origin}],
 [origin+'/',{}],['https://preview.test/',{}],['https://sites.test/',{OKTA_PUBLIC_ORIGIN:'https://sites.test'}],['https://preview.test/',{OKTA_PUBLIC_ORIGIN:origin}]]){
  const response=await worker.fetch(new Request(url),env,{});
  assert.equal(response.headers.get('X-Frame-Options'),null,url);assert.equal(response.headers.get('Content-Security-Policy'),null,url);
  assert.equal(response.headers.get('Permissions-Policy'),null,url);
 }
});

async function components(seed="default"){
 const react=require.resolve('react');
 const result=await build({stdin:{contents:`export {MentionPushSetting} from './src/client/mention-push.jsx';export {AndroidNoticePage} from './src/client/android-notice-page.jsx';export {ChatPushOffer} from './src/client/chat-push-offer.jsx';`,resolveDir:process.cwd(),loader:'jsx'},bundle:true,write:false,platform:'node',format:'esm',plugins:[{name:'state-fixtures',setup(p){
 p.onResolve({filter:/node_modules\/react\/index\.js$/},a=>({path:pathToFileURL(a.path).href,external:true}));
 p.onResolve({filter:/^react$/},()=>({path:'react-fixture',namespace:'fixture'}));
 p.onResolve({filter:/android-push\.jsx$/},()=>({path:'android-fixture',namespace:'fixture'}));
 p.onLoad({filter:/.*/,namespace:'fixture'},a=>({contents:a.path==='react-fixture'?`import React from ${JSON.stringify(react)};export * from ${JSON.stringify(react)};export default React;export const useState=()=>[true,()=>{}];export const useEffect=()=>{};export const useRef=()=>({current:null});export const useCallback=x=>x;export const useId=()=>'fixture';export const useLayoutEffect=()=>{};`:`export const useAndroidPush=()=>globalThis.__android;export const AndroidPushSetting=()=>null;`}));
 }}]});
 return import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64')+'#'+seed);
}
test('notification actions isolate APK native setup from browser Web Push',async t=>{
 const original=Object.getOwnPropertyDescriptor(globalThis,'navigator');
 globalThis.window={location:{origin:'https://desk.oktabrew.ru',search:''},matchMedia:()=>({matches:false})};
 Object.defineProperty(globalThis,'navigator',{configurable:true,value:{userAgent:'Android OktaDesk/14 OktaDeskMobile'}});
 globalThis.sessionStorage={getItem:()=>null,setItem:()=>{}};
 t.after(()=>{delete globalThis.window;delete globalThis.__android;delete globalThis.sessionStorage;if(original)Object.defineProperty(globalThis,'navigator',original);else delete globalThis.navigator;});
 const push={account:'synthetic',enabled:false,supported:true,permission:'granted',available:true,togglePreview:()=>{}};
 for(const [index,agent,query] of [[0,'Android OktaDesk/14 OktaDeskMobile',''],[1,'Android OktaDesk/7',''],[2,'Android OktaDesk/13 OktaDeskMobile',''],[3,'Android','?desk_android=14&desk_package=mobile']]){
  navigator.userAgent=agent;window.location.search=query;
  const c=await components(String(index));
  for(const available of [null,false,true])for(const enabled of [false,true]){
   globalThis.__android={available,enabled};
   const html=renderToStaticMarkup(c.MentionPushSetting({push:{...push,permission:'denied'}}));
   assert.doesNotMatch(html,/Web Push|Запасной способ|Доставка через браузер|Через браузер|Уведомления в браузере запрещены/);
   if(index===1||index===2)assert.match(html,/обновите приложение/);
   let settings=0,webEnabled=0;
   const offer=c.ChatPushOffer({id:'synthetic',push:{...push,android:{available,enabled},enablePriority:()=>webEnabled++},settings:()=>settings++});
   assert.equal(offer,null);assert.equal(settings,0);assert.equal(webEnabled,0);
  }
 }
 navigator.userAgent='Desktop';window.location.search='';globalThis.__android={available:false,enabled:false};
 const browser=await components('browser');
 let settings=0,enabled=0;
 const offer=browser.ChatPushOffer({id:'web',push:{...push,enablePriority:()=>enabled++},settings:()=>settings++});
 const action=offer.props.children.find(child=>child?.props?.className==='chat-push-allow');assert.equal(action.type,'button');
 action.props.onClick();assert.equal(settings,1);assert.equal(enabled,1);
 for(const available of [null,false])assert.equal(browser.ChatPushOffer({id:'web',push:{...push,available},settings:()=>{}}),null);
 assert.equal(browser.ChatPushOffer({id:'web',push:{...push,permission:'denied'},settings:()=>{}}),null);
 const html=renderToStaticMarkup(browser.AndroidNoticePage({viewer:{name:'Synthetic'},push:{...push,error:'Ошибка'},accountMenu:null}));
 assert.match(html,/Если включить уведомления здесь, этот браузер сможет получать их/);assert.doesNotMatch(html,/Уведомления приходят через этот браузер, даже/);
});
