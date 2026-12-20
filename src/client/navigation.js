import { validDay,recipeSections } from '../shared.js';
import {finishAppleChatDocument,openAppleChatDocument,watchAppleChatSwipe} from './apple-chat-back.js';

const sections = new Set(['overview', 'topics', 'materials', 'tasks', 'team', 'more', 'training', 'writeoffs', 'invoices', 'settings', 'assistants','addresses','letters','achievements','poker','schedule','support','notebook','expenses','duties','breakage','payroll','warehouses','owner-ai']);

export function parseRoute(hash = window.location.hash) {
  const [path, query] = hash.slice(1).split('?');
  let [name, rawId, nestedId, recipeId] = path.split('/');
  if(name==='materials'&&rawId==='recipes'){
    const route={name:'recipes',region:nestedId||'',id:recipeId||'',day:''};
    const params=new URLSearchParams(query);
    for(const field of ['q','kind','area','category'])if(params.get(field))route[field]=params.get(field).slice(0,150);
    if(params.get('archive')==='1')route.archive=true;
    if(['moscow','kmv'].includes(route.region)&&(/^kitchen-\d+(?:-\d+)?$/.test(route.id)||(!route.id&&route.area==='kitchen')))route.region='kitchen';
    return route;
  }
  if (name === 'materials' && ['training','schedule','duties','breakage'].includes(rawId)) { name = rawId; rawId = nestedId; }
  if (name === 'settings' && rawId === 'team') { name = 'team'; rawId = nestedId==='applications'?'applications':''; }
  if (name === 'settings' && rawId === 'assistants') { name = 'assistants'; rawId = ''; }
  let id = '';
  try { id = decodeURIComponent(rawId || ''); } catch {}
  const params = new URLSearchParams(query), day = params.get('day');
  const route = {name: sections.has(name) ? name : 'overview', id, day: validDay(day) ? day : ''};
  if(name==='materials'&&!id&&['guide','checklist'].includes(params.get('kind')))route.libraryKind=params.get('kind');
  if(name==='tasks')route.branch=params.get('branch')||'';
  if(name==='poker'){
    const table=Number(params.get('table'));if(Number.isInteger(table)&&table>=1&&table<=3)route.table=table;
  }
  if (name === 'topics') {
    route.view=(id.startsWith('dm:')||(id.startsWith('dmgroup:')||id.startsWith('gtopic:')))?'direct':id.startsWith('lead:')||!id&&params.get('view')==='lead'?'lead':params.get('view')==='direct'?'direct':'topic';
    route.region=params.get('region')==='domodedovo'?'domodedovo':'kmv';
    const seq=Number(params.get('message'));if(Number.isSafeInteger(seq)&&seq>0&&id)route.message=seq;
  }
  if (name === 'invoices') {
    const period = params.get('period'), format = params.get('format');
    route.filters = {
      q:(params.get('q') || '').slice(0,100), format:['photo','pdf'].includes(format) ? format : '',
      period:route.day ? 'range' : ['today','week','month','range'].includes(period) ? period : '',
      from:route.day || (validDay(params.get('from')) ? params.get('from') : ''),
      to:route.day || (validDay(params.get('to')) ? params.get('to') : '')
    };
  }
  return route;
}

// Read after subscribing: a hash changed between render and effect must not
// leave the visible page behind the URL (especially on the first Home tap).
export function subscribeRoute(listener,win=window){
  win.addEventListener('hashchange',listener);
  listener({detail:{preserveScroll:true}});
  return()=>win.removeEventListener('hashchange',listener);
}

export function currentChatRegion(){
  if(window.location.hash.startsWith('#topics')&&parseRoute().view==='topic')return parseRoute().region;
  try{return window.sessionStorage.getItem('okta-region')==='domodedovo'?'domodedovo':'kmv';}catch{return 'kmv';}
}
function routeHash(page, id, day, region, message) {
  if(page==='topics'){
    const selected=region||currentChatRegion();
    const params=new URLSearchParams();
    if((id.startsWith('dm:')||(id.startsWith('dmgroup:')||id.startsWith('gtopic:'))))params.set('view','direct');
    else if(id.startsWith('lead:'))params.set('view','lead');
    else if(selected==='domodedovo')params.set('region',selected);
    if(id&&message)params.set('message',message);
    return '#topics'+(id?'/'+encodeURIComponent(id):'')+(params.toString()?'?'+params:'');
  }
  if(page==='tasks')return taskHash(id,day,window.location.hash.startsWith('#tasks')?parseRoute().branch:'');
  if (['training','schedule','duties','breakage'].includes(page)) page = 'materials/'+page;
  if (page === 'assistants') page = 'settings/assistants';
  return '#' + page + (id ? '/' + encodeURIComponent(id) : '') + (day ? '?day=' + encodeURIComponent(day) : '');
}

export function goto(page, id = '', day = '', region = '', message = 0) {
  const hash = routeHash(page, id, day, region, message);
  const state=window.history.state,current=window.location.hash;
  if(page==='topics'&&id&&state?.chatNotice&&state.boardRoute===current&&parseRoute(current).id===id&&sameChatList(state.boardFrom,chatListHash(parseRoute(hash)))){
    // Reaching the latest message or another pin in this thread is still the
    // same conversation reached from the notification.
    if(current!==hash){
      window.history.replaceState({...state,boardRoute:hash},'',hash);
      window.dispatchEvent(new Event('hashchange'));
    }
    return;
  }
  pushHash(hash);
}
function recipeHash(region,id,filters){
  const params=new URLSearchParams();
  for(const key of ['q','kind','area','category'])if(filters[key]&&filters[key]!=='*')params.set(key,String(filters[key]).slice(0,150));
  if(filters.archive)params.set('archive','1');
  return '#materials/recipes'+(region?'/'+encodeURIComponent(region):'')+(id?'/'+encodeURIComponent(id):'')+(params.toString()?'?'+params:'');
}
export const gotoRecipes=(region='',id='',filters={})=>pushHash(recipeHash(region,id,filters));
export const gotoMaterialLibrary=kind=>pushHash(['guide','checklist'].includes(kind)?'#materials?kind='+kind:'#materials');
export function setRecipeFilters(region,filters){
  const hash=recipeHash(region,'',filters);
  if(hash===window.location.hash)return;
  window.history.replaceState({boardRoute:hash,boardFrom:window.history.state?.boardFrom},'',hash);
  window.dispatchEvent(new CustomEvent('hashchange',{detail:{preserveScroll:true}}));
}
export const gotoSchedule=(branch,day)=>pushHash(routeHash('schedule',branch,day),true);
function pushHash(hash,preserveScroll=false){
  if (hash === window.location.hash) return;
  const previous = window.location.hash || '#overview';
  window.history.pushState({boardRoute:hash, boardFrom:previous}, '', hash);
  window.dispatchEvent(preserveScroll?new CustomEvent('hashchange',{detail:{preserveScroll:true}}):new Event('hashchange'));
}

function taskHash(id,day,branch){
  const params=new URLSearchParams();if(branch)params.set('branch',branch);if(day)params.set('day',day);
  return '#tasks'+(id?'/'+encodeURIComponent(id):'')+(params.toString()?'?'+params:'');
}
export const gotoTasks=(branch,id='',day='')=>pushHash(taskHash(id,day,branch));
export function gotoChatView(view){
  if(view==='direct')pushHash('#topics?view=direct');
  else if(view==='lead')pushHash('#topics?view=lead');
  else goto('topics');
}

function chatListHash(route){
  if(route.view==='direct'||route.view==='lead')return '#topics?view='+route.view;
  return route.region==='domodedovo'?'#topics?region=domodedovo':'#topics';
}

function sameChatList(hash,list){
  if(!hash)return false;
  const route=parseRoute(hash);
  return route.name==='topics'&&!route.id&&chatListHash(route)===list;
}

// Chromium on Android can consume device Back by closing a fresh TWA even
// when its web history already contains a same-document list entry.
function watchFirstDeviceBack(hash){
  if(typeof window.CloseWatcher!=='function'||navigator.userActivation?.hasBeenActive!==false)return;
  let watcher;
  try{watcher=new window.CloseWatcher();}catch{return;}
  const listeners=new AbortController();
  const stop=()=>{watcher.destroy();listeners.abort();};
  watcher.onclose=()=>{
    stop();
    if(window.location.hash===hash&&sameChatList(window.history.state?.boardFrom,chatListHash(parseRoute(hash))))window.history.back();
  };
  // A genuine interaction makes the document's history traversable by the
  // browser. Leave Escape and any subsequently opened dialogs to the page.
  const options={capture:true,signal:listeners.signal};
  window.addEventListener('click',stop,options);
  window.addEventListener('keydown',e=>{if(!(e.key==='BrowserBack'||(e.altKey&&e.key==='ArrowLeft')))stop();},options);
  window.addEventListener('hashchange',()=>{if(window.location.hash!==hash)stop();},options);
  window.addEventListener('pagehide',stop,options);
}

export function backToChatList(){
  const list=chatListHash(parseRoute());
  if(sameChatList(window.history.state?.boardFrom,list))window.history.back();
  else pushHash(list);
}

// A system notification can be the first document in a standalone window. Give
// it the same immediate parent as a chat opened by tapping its row in the list.
function openChatMessage(hash,alreadyNavigated=false){
  const route=parseRoute(hash);
  if(route.name!=='topics'||!route.id||!route.message)return false;
  const list=chatListHash(route), history=window.history, current=window.location.hash;
  const previous=history.state?.boardRoute===current?history.state.boardFrom:null;
  if(alreadyNavigated){
    if(history.state?.boardRoute===hash)return true;
    history.replaceState({boardRoute:list},'',list);
  }else if(sameChatList(previous,list)&&parseRoute(current).name==='topics'&&parseRoute(current).id){
    if(hash!==current){
      history.replaceState({boardRoute:hash,boardFrom:previous,chatNotice:true},'',hash);
      window.dispatchEvent(new Event('hashchange'));
      watchFirstDeviceBack(hash);
    }else if(!history.state?.chatNotice)history.replaceState({...history.state,chatNotice:true},'',hash);
    return true;
  }else if(!sameChatList(current,list)){
    history.pushState({boardRoute:list,boardFrom:current||'#overview'},'',list);
  }
  if(openAppleChatDocument(hash,window.location.hash))return true;
  history.pushState({boardRoute:hash,boardFrom:window.location.hash,chatNotice:true},'',hash);
  window.dispatchEvent(new Event('hashchange'));
  watchFirstDeviceBack(hash);
  return true;
}

export function openChatNotice(id,region,message){
  return openChatMessage(routeHash('topics',id,'',region,message));
}

export function installChatNoticeNavigation(){
  let watchedThread=null,stopSwipe;
  function stopWatchingThread(){
    stopSwipe?.();
    stopSwipe=undefined;
    watchedThread=null;
  }
  function watchCurrentThread(){
    const {pathname,hash}=window.location,route=parseRoute(hash),state=window.history.state;
    const thread=pathname==='/'&&route.name==='topics'&&route.id&&state?.boardRoute===hash&&
      sameChatList(state.boardFrom,chatListHash(route))?hash:null;
    if(thread===watchedThread)return;
    stopWatchingThread();
    if(thread){
      watchedThread=thread;
      stopSwipe=watchAppleChatSwipe(thread);
    }
  }
  const nav=()=>{if(window.location.pathname==='/')openChatMessage(window.location.hash,true);};
  const restore=()=>{
    if(window.location.pathname!=='/')return;
    const hash=window.location.hash,route=parseRoute(hash),state=window.history.state;
    if(route.name==='topics'&&route.id&&route.message&&finishAppleChatDocument(hash,chatListHash(route)))watchFirstDeviceBack(hash);
    else if(route.name==='topics'&&route.id&&state?.chatNotice&&state.boardRoute===hash&&sameChatList(state.boardFrom,chatListHash(route)))watchFirstDeviceBack(hash);
    else nav();
  };
  restore();
  watchCurrentThread();
  window.addEventListener('pageshow',event=>{if(event.persisted){restore();watchCurrentThread();}});
  window.addEventListener('pagehide',stopWatchingThread);
  // A worker from an earlier release can still use WindowClient.navigate().
  window.addEventListener('hashchange',nav);
  window.addEventListener('hashchange',watchCurrentThread);
  navigator.serviceWorker?.addEventListener('message',event=>{
    const path=event.data?.path,port=event.ports?.[0];
    if(event.data?.kind!=='okta-open-chat'||typeof path!=='string'||!path.startsWith('/#topics/')||!port)return;
    if(window.location.pathname==='/'&&openChatMessage(path.slice(1)))port.postMessage(true);
  });
}
export function replaceRoute(page, id = '', day = '', region = '', message = 0) {
  const hash = routeHash(page, id, day, region, message);
  if (window.location.hash === hash) return;
  const previous = window.history.state?.boardFrom;
  window.history.replaceState({boardRoute:hash, boardFrom:previous}, '', hash);
  window.dispatchEvent(new Event('hashchange'));
}

export function setInvoiceFilters(branch, filters) {
  const params = new URLSearchParams();
  for (const [key,value] of Object.entries(filters)) {
    if (value && (!['from','to'].includes(key) || filters.period === 'range')) params.set(key,value);
  }
  const base = routeHash('invoices',branch), hash = base + (params.toString() ? '?' + params : '');
  if (hash === window.location.hash) return;
  window.history.replaceState({boardRoute:hash,boardFrom:window.history.state?.boardFrom},'',hash);
  window.dispatchEvent(new CustomEvent('hashchange',{detail:{preserveScroll:true}}));
}

export function previousRoute() {
  const state = window.history.state;
  if (state?.boardRoute === window.location.hash && state.boardFrom?.startsWith('#')) {
    return parseRoute(state.boardFrom);
  }
  return null;
}

export function returnFromDetail(fallback, day = '') {
  if (previousRoute()) {
    window.history.back();
    return;
  }
  window.history.replaceState(null, '', routeHash(fallback, '', day));
  window.dispatchEvent(new Event('hashchange'));
}

export function materialReturnLabel() {
  const route = previousRoute();
  if (route?.name === 'tasks') return route.id ? 'К задаче' : 'К задачам';
  if (route?.name === 'topics') return route.id ? 'В переписку' : 'К темам';
  if (route?.name === 'overview') return 'На главную';
  if (route?.name === 'team') return 'К команде';
  if (route?.name === 'recipes') return Object.hasOwn(recipeSections,route.region)?'Техкарты · '+recipeSections[route.region]:'Все техкарты';
  if (route?.name === 'materials' && route.id) return 'К материалу';
  return 'Все материалы';
}
