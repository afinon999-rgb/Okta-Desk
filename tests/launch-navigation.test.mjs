import test from 'node:test';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {initializeLaunchNavigation,updateLaunchNavigation,confirmLaunchNavigation,forgetLaunchNavigation,waitForLaunchNavigation,clearLaunchChoice,launchHintKey} from '../src/client/launch-navigation.js';
function fixture({hint=true,apple=true,path='/',hash='',search='',standalone=true}={}){
 const events=new Map(),windowEvents=new Map(),timers=new Map(),storage=new Map(hint?[[launchHintKey,'brew']]:[]);let seq=0;
 const buttons=['overview','topics','materials','tasks','more'].map(route=>({dataset:{launchRoute:route},disabled:false,attributes:{},setAttribute(k,v){this.attributes[k]=v;},closest(s){return s==='[data-launch-route]'?this:null;}}));
 const nav={hidden:true,querySelectorAll:()=>buttons},status={textContent:'Проверяем вход…'},retry={hidden:true},root={hidden:false};
 const gate={hidden:true,dataset:{},classList:{add(){}},addEventListener:(name,fn)=>events.set(name,fn),querySelector:s=>s==='[role=status]'?status:s==='[data-launch-retry]'?retry:nav};
 const win={navigator:{userAgent:apple?'iPhone':'Android',standalone},matchMedia:()=>({matches:false}),
  location:{pathname:path,hash,search,reload(){win.reloads++;}},reloads:0,
  localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
  visualViewport:{scale:1,addEventListener(){}},addEventListener:(name,fn)=>windowEvents.set(name,fn),setTimeout:(fn,delay)=>{timers.set(++seq,{fn,delay});return seq;},clearTimeout:id=>timers.delete(id)};
 const doc={addEventListener(){},defaultView:win,getElementById:id=>id==='root'?root:gate};
 const event=(name,target)=>events.get(name)?.({target});
 const fire=(name,route='topics')=>event(name,buttons.find(b=>b.dataset.launchRoute===route));
 const advance=delay=>{for(const [id,t] of [...timers])if(t.delay<=delay){timers.delete(id);t.fn();}};
 return {doc,win,gate,nav,status,retry,root,buttons,storage,fire,event,advance};
}
const brew={staff_access:true,active_format:'brew'};
test('previous Brew launch has immediate anonymous last-choice feedback; only verified permitted context consumes it',()=>{
 const f=fixture();initializeLaunchNavigation(f.doc);
 assert(f.root.hidden);assert(!f.gate.hidden);assert(!f.nav.hidden);
 f.fire('click','materials');f.fire('click','topics');updateLaunchNavigation(true,false,f.doc);assert.equal(f.status.textContent,'Открываем чат…');
 assert.equal(f.buttons[1].attributes['aria-pressed'],'true');assert.equal(f.buttons[2].attributes['aria-pressed'],'false');
 assert.equal(confirmLaunchNavigation(brew,f.doc),'topics');assert.equal(confirmLaunchNavigation(brew,f.doc),'');
 f.fire('click');assert.equal(confirmLaunchNavigation({...brew,active_format:'fest'},f.doc),'');assert(f.nav.hidden);assert(!f.storage.has(launchHintKey));
});
test('first launch, Android, browser, external targets and public entry never expose anonymous buttons',()=>{
 for(const hash of ['#materials/schedule','#notebook','#settings']){const f=fixture({hash});initializeLaunchNavigation(f.doc);assert(!f.nav.hidden,hash);f.fire('click');assert.equal(confirmLaunchNavigation(brew,f.doc),'topics',hash);}
 for(const options of [{hint:false},{apple:false},{standalone:false},{path:'/register'},{hash:'#topics/dm%3Afixture'},{search:'?notifications=android'},{hash:'#reset/token'}]){
  const f=fixture(options);initializeLaunchNavigation(f.doc);assert(f.nav.hidden,JSON.stringify(options));
 }
 const f=fixture({hint:false});initializeLaunchNavigation(f.doc);confirmLaunchNavigation(brew,f.doc);updateLaunchNavigation(true,false,f.doc);assert(!f.nav.hidden);
});
test('initial public entry does not disable later app handling; storage notice clears hint and choice',()=>{
 const f=fixture({path:'/register'});initializeLaunchNavigation(f.doc);f.win.location.pathname='/';
 confirmLaunchNavigation(brew,f.doc);f.gate.hidden=false;updateLaunchNavigation(true,false,f.doc);f.fire('click');assert.equal(f.gate.dataset.launchChoice,'topics');
 forgetLaunchNavigation(f.doc);assert(f.nav.hidden);assert(!f.gate.dataset.launchChoice);
});
test('new URL, unauthorized/registration context or an error discards pending selection',()=>{
 for(const context of [{...brew,staff_access:false},{...brew,needs_registration:true}]){
  const f=fixture();initializeLaunchNavigation(f.doc);f.fire('click');assert.equal(confirmLaunchNavigation(context,f.doc),'');assert(!f.storage.has(launchHintKey));
 }
 const f=fixture();initializeLaunchNavigation(f.doc);f.fire('click');f.win.location.hash='#topics/dm:fixture';assert.equal(confirmLaunchNavigation(brew,f.doc),'');
 f.win.location.hash='';f.fire('click');updateLaunchNavigation(true,true,f.doc);assert(f.nav.hidden);assert.equal(confirmLaunchNavigation(brew,f.doc),'');
});
test('verification waits for an active first tap through native or missing-click completion, and remains bounded',async()=>{
 for(const completion of ['native','fallback','cancel','held']){
  const f=fixture();initializeLaunchNavigation(f.doc);f.fire('touchstart');let done=false;
  const waiting=Promise.resolve(waitForLaunchNavigation(f.doc)).then(()=>{done=true;});await Promise.resolve();assert(!done);
  if(completion==='held')f.advance(1000);
  else{f.fire('touchend');if(completion==='cancel')f.fire('touchcancel');else if(completion==='native')f.fire('click');else{f.fire('click');f.advance(430);}}
  await waiting;assert(done);assert.equal(confirmLaunchNavigation(brew,f.doc),['native','fallback'].includes(completion)?'topics':'');
 }
});
test('slow main script offers a bounded retry; loaded app owns retry without a duplicate reload',()=>{
 const f=fixture();initializeLaunchNavigation(f.doc);f.fire('click');f.advance(12000);assert(!f.retry.hidden);assert(f.nav.hidden);assert(!f.gate.dataset.launchChoice);
 f.fire('click');assert(!f.gate.dataset.launchChoice);assert(f.nav.hidden);
 const target={closest:s=>s==='[data-launch-retry]'?{}:null};
 // The early listener and main listener share the DOM flag, not a second click handler.
 f.event('click',target);assert.equal(f.win.reloads,1);
 f.gate.dataset.launchAppReady='true';f.event('click',target);
 assert.equal(f.win.reloads,1);
});

test('duplicate pointer/touch start holds verification until actual completion; privacy cover clears the choice',async()=>{
 const f=fixture();initializeLaunchNavigation(f.doc);f.fire('pointerdown');let done=false;
 const waiting=waitForLaunchNavigation(f.doc).then(()=>{done=true;});
 f.fire('touchstart');await Promise.resolve();assert(!done);
 f.fire('touchend');f.fire('click');await waiting;assert.equal(confirmLaunchNavigation(brew,f.doc),'topics');
 f.fire('click');f.fire('touchstart');const covered=waitForLaunchNavigation(f.doc);clearLaunchChoice(f.doc);await covered;assert.equal(confirmLaunchNavigation(brew,f.doc),'');
});

test('early independent script defers after gate markup and before the main module, with its preload first',()=>{
 const html=readFileSync(new URL('../src/index.html',import.meta.url),'utf8');
 const early=html.indexOf('<script defer data-launch-entry src="__LAUNCH_JS__"></script>');
 assert(early>html.indexOf('data-launch-route="more"'));
 assert(early<html.indexOf('<script type="module" src="__CLIENT_JS__">'));
 assert(!/<script[^>]*async[^>]*__LAUNCH_JS__/.test(html));
 const builder=readFileSync(new URL('../scripts/build-client.mjs',import.meta.url),'utf8');
 assert(builder.indexOf('as="script"')<builder.indexOf('rel="modulepreload"'));
});

test('launch classifies the external top band before revealing the anonymous navigation',()=>{
 for(const [name,available,top,bottom,width,screenWidth,screenHeight,scale,editing,visible,expected] of [
  ['external reserve',793,59,34,393,393,852,1,false,793,true],
  ['internal safe area',852,59,34,393,393,852,1,false,852,false],
  ['real zero',852,0,0,393,393,852,1,false,852,false],
  ['zero top external change',793,0,0,393,393,852,1,false,793,false],
  ['partial window',750,59,34,393,393,852,1,false,750,false],
  ['not full width',793,59,34,380,393,852,1,false,793,false],
  ['landscape',334,59,34,852,852,393,1,false,334,false],
  ['zoom',793,59,34,393,393,852,1.25,false,793/1.25,false],
  ['keyboard',793,59,34,393,393,852,1,true,390,false],
 ]){
  const f=fixture(),attrs=new Set();let removed=false,reveals=0;
  f.doc.documentElement={clientWidth:width,append(){},setAttribute:k=>attrs.add(k),toggleAttribute:(k,v)=>v?attrs.add(k):attrs.delete(k)};
  f.doc.createElement=()=>({className:'',setAttribute(){},getBoundingClientRect:()=>({height:available}),remove(){removed=true;}});
  f.doc.activeElement={matches:()=>editing};f.win.CSS={supports:()=>true};
  f.win.screen={width:screenWidth,height:screenHeight};f.win.getComputedStyle=()=>({paddingTop:top+'px',paddingBottom:bottom+'px'});
  Object.assign(f.win.visualViewport,{height:visible,offsetTop:0,scale});
  let hidden=true;Object.defineProperty(f.gate,'hidden',{get:()=>hidden,set:value=>{
   hidden=value;if(!value){reveals++;assert.equal(attrs.has('data-system-inset-reserved'),expected,name);assert(removed,name);}
  }});
  initializeLaunchNavigation(f.doc);
  assert.equal(reveals,1,name);assert(attrs.has('data-installed-iphone'),name);assert(!f.nav.hidden,name);
 }
});
