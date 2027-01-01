import {purgeSections,bindPushBuild} from './section-diagnostics.js';
import {retryModule} from '../module-retry.js';
import {sweepUploads} from './uploads.js';
import {mediaEnvironment} from './segmented-bucket.js';
import {ownerAIWorker} from './owner-ai.js';
import {purgeResolvedReports} from './support-retention.js';
import {payrollTick} from './payroll.js';
import {maintainJournalData} from './journal-retention.js';
import {retireLocalRecipes} from './retire-recipes.js';
import {catchUpScheduled,scheduledTick,runMaintenance,runNativeClock} from './scheduled-direct.js';
import {mcpOAuth} from './mcp-oauth.js';
import { handleMcp } from './assistant.js';
import assets from 'virtual:coffee-assets';
import release from 'virtual:android-installer';
import {androidChannels,latestAndroidPath,mobileInstallPage} from '../mobile-install.js';
import {downloadInstaller,installerResponse,mobileRelease} from './installer.js';
import {scheduleRefresh} from './schedule-refresh.js';
import { handleApi } from './api.js';
bindPushBuild(assets['/desk-version.json']);
const channelRoutes=new Map();
for(const [name,channel] of Object.entries(androidChannels)){
  channelRoutes.set(channel.metadata,{name,metadata:true});
  channelRoutes.set(channel.download,{name,metadata:false});
}
const types={html:'text/html; charset=utf-8',js:'application/javascript; charset=utf-8',json:'application/json; charset=utf-8',css:'text/css; charset=utf-8',webmanifest:'application/manifest+json',ico:'image/vnd.microsoft.icon',svg:'image/svg+xml',webp:'image/webp',png:'image/png',woff:'font/woff',woff2:'font/woff2',txt:'text/plain; charset=utf-8'};
function assetCacheControl(path){
  if(path==='/desk-version.json')return 'no-store';
  if(path.startsWith('/assets/'))return 'private, max-age=31536000, immutable';
  if(/^\/(?:fonts\/[^/]+\.woff2?|photos\/[^/]+\.webp)$/.test(path))return 'private, max-age=3600';
  return 'private, no-cache';
}
// The host ticks once a minute, offset by its startup time. Align the
// delivery check with the minute selected by the sender, even with no clients.
const deliveryTimers=new WeakMap();
function wakeOutbox(env,origin,ctx){
  const db=env.DB;
  ctx.waitUntil(catchUpScheduled(env,origin,ctx));
  if(!env.OKTA_PUBLIC_ORIGIN||!globalThis.process?.versions?.node||deliveryTimers.has(db))return;
  const timer=setTimeout(()=>{
    deliveryTimers.delete(db);
    ctx.waitUntil(catchUpScheduled(env,origin,ctx));
  },60000-Date.now()%60000);
  timer.unref?.();
  deliveryTimers.set(db,timer);
}
let clockObserved=false;
export default {async scheduled(_,env,ctx){
  env=mediaEnvironment(env);
  const origin=env.OKTA_PUBLIC_ORIGIN||'https://desk.oktabrew.ru';
  wakeOutbox(env,origin,ctx);
  await sweepUploads(env);
  await retireLocalRecipes(env.DB);
  ctx.waitUntil(maintainJournalData(env));
  ctx.waitUntil(purgeResolvedReports(env));
  ctx.waitUntil(purgeSections(env.DB));
  ctx.waitUntil(payrollTick(env.DB));
  ctx.waitUntil(runNativeClock(env,origin,ctx).then(()=>{
    if(!clockObserved){clockObserved=true;console.info('Okta-Desk direct delivery timer is active');}
  }));
},async fetch(request,env,ctx){
  env=mediaEnvironment(env);
  const url=new URL(request.url);
  if(url.pathname==='/api/owner-ai-worker')return ownerAIWorker(request,env);
  if(url.pathname.startsWith('/oauth/')||url.pathname.startsWith('/.well-known/oauth-'))return mcpOAuth(request,env);
  if (env.DB && (url.pathname.startsWith('/api/') || url.pathname === '/mcp')) await retireLocalRecipes(env.DB);
  if(url.pathname==='/api/direct/dispatch')return scheduledTick(request,env,ctx);
  if(url.pathname==='/mcp')return handleMcp(request,env,ctx);
  if(url.pathname==='/api/schedule/refresh'){
    const result=await scheduleRefresh(request);
    // The existing hourly Sites job is a second wake-up when the minute timer is unavailable.
    if(ctx?.waitUntil&&result.status===204)ctx.waitUntil(runMaintenance(env,url.origin,ctx));
    return result;
  }
  if(url.pathname===latestAndroidPath)return installerResponse(request,release.installers[release.current]);
  const channel=channelRoutes.get(url.pathname);
  const retiredDownload=url.pathname===androidChannels.legacy.download&&Boolean(release.channels.mobile);
  if(channel&&!retiredDownload){
    const installer=release.installers[release.channels[channel.name]];
    return channel.metadata?mobileRelease(request,env,installer):installerResponse(request,installer);
  }
  const file=url.pathname==='/api/install/android'?release.channels.legacy:url.pathname.startsWith('/android/')?url.pathname.slice(9):'';
  if(Object.hasOwn(release.installers,file))return downloadInstaller(request,env,release.installers[file]);
  if(url.pathname.startsWith('/api/'))return handleApi(request,env,ctx,assets);
  if(!['GET','HEAD'].includes(request.method))return new Response(null,{status:405,headers:{Allow:'GET, HEAD'}});
  // The WebView handles this link natively. A browser opening it should reach the installer.
  if(url.pathname==='/android/check-update'||retiredDownload){
    return new Response(null,{status:302,headers:{Location:'/?install=android#','Cache-Control':'no-store','Referrer-Policy':'no-referrer'}});
  }
  // Standard Apple discovery paths reuse the approved PNG and its byte-based ETag.
  const appleIcon=/^\/apple-touch-icon(?:-\d+x\d+)?(?:-precomposed)?\.png$/.test(url.pathname);
  const path=appleIcon?'/app-180.png':['/','/register','/register/','/recover','/recover/',mobileInstallPage].includes(url.pathname)?'/index.html':url.pathname,asset=assets[path];
  if(!asset)return new Response('Страница не найдена',{status:404});
  const attempt=asset.retry&&/^\?retry=[1-3]$/.test(url.search)?Number(url.search.at(-1)):0;
  const tag=attempt?asset.retry.tags[attempt-1]:asset.tag;
  const type=path.split('.').at(-1),headers={'Content-Type':types[type]||'application/octet-stream',
    'Cache-Control':assetCacheControl(path),
    'ETag':tag,'X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin',
    'Strict-Transport-Security':'max-age=31536000'};
  if(type==='html'&&env.OKTA_PUBLIC_ORIGIN==='https://desk.oktabrew.ru'&&url.origin===env.OKTA_PUBLIC_ORIGIN){
    headers['X-Frame-Options']='SAMEORIGIN';
    headers['Permissions-Policy']='geolocation=(), payment=(), usb=(), serial=(), hid=(), camera=(self), microphone=(self), display-capture=(self)';
    headers['Content-Security-Policy']="frame-ancestors 'self'; base-uri 'self'; object-src 'none'; script-src 'self' 'wasm-unsafe-eval'; script-src-attr 'none'; worker-src 'self'; form-action 'self'; manifest-src 'self'; connect-src 'self' blob: data:";
  }
  if(path==='/sw.js')headers['Service-Worker-Allowed']='/';
  const matches=request.headers.get('If-None-Match')?.split(',').some(value=>value.trim().replace(/^W\//,'')===tag||value.trim()==='*');
  if(matches)return new Response(null,{status:304,headers});
  if(request.method==='HEAD')return new Response(null,{headers});
  if(typeof asset.text==='string'){
    return new Response(attempt?retryModule(asset.text,asset.retry.positions,attempt):asset.text,{headers});
  }
  const bytes=typeof Uint8Array.fromBase64==='function'?Uint8Array.fromBase64(asset.body):Uint8Array.from(atob(asset.body),c=>c.charCodeAt(0));
  return new Response(attempt?retryModule(new TextDecoder().decode(bytes),asset.retry.positions,attempt):bytes,{headers});
}};
