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
 const origin='https://desk.oktabrew.ru',policy="frame-ancestors 'self'; base-uri 'self'; object-src 'none'; script-src 'self' 'wasm-unsafe-eval'; script-src-attr 'none'; worker-src 'self'";
 for(const method of ['GET','HEAD'])for(const path of ['/','/index.html','/register','/recover','/android-mobile/install','/register/','/recover/']){
  const response=await worker.fetch(new Request(origin+path,{method}),{OKTA_PUBLIC_ORIGIN:origin},{});
  assert.equal(response.status,200);assert.equal(response.headers.get('X-Frame-Options'),'SAMEORIGIN');assert.equal(response.headers.get('Content-Security-Policy'),policy);
 }
 const cached=await worker.fetch(new Request(origin+'/',{headers:{'If-None-Match':'"fixture"'}}),{OKTA_PUBLIC_ORIGIN:origin},{});
 assert.equal(cached.status,304);assert.equal(cached.headers.get('Content-Security-Policy'),policy);
 for(const [url,env] of [[origin+'/assets/test.js',{OKTA_PUBLIC_ORIGIN:origin}],[origin+'/sw.js',{OKTA_PUBLIC_ORIGIN:origin}],[origin+'/missing',{OKTA_PUBLIC_ORIGIN:origin}],
 [origin+'/',{}],['https://preview.test/',{}],['https://sites.test/',{OKTA_PUBLIC_ORIGIN:'https://sites.test'}],['https://preview.test/',{OKTA_PUBLIC_ORIGIN:origin}]]){
  const response=await worker.fetch(new Request(url),env,{});
  assert.equal(response.headers.get('X-Frame-Options'),null,url);assert.equal(response.headers.get('Content-Security-Policy'),null,url);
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
test('notification copy and the first action preserve native setup and browser fallback',async t=>{
 const original=Object.getOwnPropertyDescriptor(globalThis,'navigator');
 globalThis.window={location:{origin:'https://desk.oktabrew.ru',search:''},matchMedia:()=>({matches:false})};
 Object.defineProperty(globalThis,'navigator',{configurable:true,value:{userAgent:'Android OktaDesk/14 OktaDeskMobile'}});
 globalThis.__android={available:true,enabled:false};
 t.after(()=>{delete globalThis.window;delete globalThis.__android;if(original)Object.defineProperty(globalThis,'navigator',original);else delete globalThis.navigator;});
 const {MentionPushSetting,AndroidNoticePage,ChatPushOffer}=await components();
 const push={account:'synthetic',enabled:false,supported:false,permission:'granted',available:true,togglePreview:()=>{}};
 let html=renderToStaticMarkup(MentionPushSetting({push}));
 assert.match(html,/Запасной способ — через браузер/);assert.match(html,/Если не удалось подключить уведомления в приложении/);
 html=renderToStaticMarkup(MentionPushSetting({push:{...push,enabled:true}}));assert.match(html,/Доставка через браузер/);assert.doesNotMatch(html,/Запасной способ/);
 globalThis.__android={available:true,enabled:true};
 html=renderToStaticMarkup(MentionPushSetting({push}));assert.doesNotMatch(html,/Запасной способ|Доставка через браузер/);
 globalThis.__android={available:false,enabled:false};navigator.userAgent='Android OktaDesk/7';
 html=renderToStaticMarkup(MentionPushSetting({push}));assert.match(html,/Через браузер/);assert.doesNotMatch(html,/Запасной способ/);
 navigator.userAgent='Android OktaDesk/14 OktaDeskMobile';
 html=renderToStaticMarkup(MentionPushSetting({push:{...push,android:{available:true,enabled:false}}}));assert.match(html,/Запасной способ — через браузер/);
 navigator.userAgent='Android OktaDesk/7';
 html=renderToStaticMarkup(AndroidNoticePage({viewer:{name:'Synthetic'},push:{...push,error:'Ошибка'},accountMenu:null}));
 assert.match(html,/Если включить уведомления здесь, этот браузер сможет получать их/);assert.doesNotMatch(html,/Уведомления приходят через этот браузер, даже/);
 for(const [agent,direct,browserLink] of [['Android OktaDesk/14 OktaDeskMobile',true,false],['Android OktaDesk/7',false,true],['Android OktaDesk/13 OktaDeskMobile',false,true],['Desktop',false,false]]){
  navigator.userAgent=agent;let enabled=0,settings=0;
  const offer=ChatPushOffer({id:'synthetic',push:{...push,supported:true,enablePriority:()=>enabled++},settings:()=>settings++});
  if(direct){
   assert.equal(offer,null);assert.equal(enabled,0);assert.equal(settings,0);
   for(const available of [null,true])assert.equal(ChatPushOffer({id:'modern',push:{...push,android:{available}},settings:()=>settings++}),null);
   const fallback=ChatPushOffer({id:'fallback',push:{...push,android:{available:false}},settings:()=>settings++});
   fallback.props.children.find(child=>child?.props?.className==='chat-push-allow').props.onClick();
   assert.equal(settings,1);assert.equal(enabled,0);continue;
  }
  const action=offer.props.children.find(child=>child?.props?.className==='chat-push-allow');
  assert.equal(action.type,browserLink?'a':'button');
  if(browserLink){assert.equal(action.props.children,'Настроить в браузере');assert(action.props.href);}
  else{action.props.onClick();assert.equal(settings,1);assert.equal(enabled,direct?0:1);}
 }
 navigator.userAgent='Android';window.location.search='?desk_android=14&desk_package=mobile';
 const twa=await components('twa');let settings=0,enabled=0;
 globalThis.__android={available:true,enabled:false};
 html=renderToStaticMarkup(twa.MentionPushSetting({push:{...push,permission:'denied'}}));
 assert.match(html,/Уведомления в браузере запрещены/);assert.doesNotMatch(html,/Запрещены в настройках устройства/);
 html=renderToStaticMarkup(twa.MentionPushSetting({push}));assert.match(html,/Запасной способ — через браузер/);
 const offer=twa.ChatPushOffer({id:'twa',push:{...push,supported:false,permission:'denied',enablePriority:()=>enabled++},settings:()=>settings++});
 assert.equal(offer,null);assert.equal(settings,0);assert.equal(enabled,0);
 assert.equal(twa.ChatPushOffer({id:'twa',push:{...push,enabled:true},settings:()=>{}}),null);
});
