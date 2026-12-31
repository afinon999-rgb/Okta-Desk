import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as flush} from 'node:timers/promises';
import {bindDiagnostics} from '../src/client/section-diagnostics.js';
import {observeWebUpdates} from '../src/client/web-update.js';
const A='a'.repeat(64),B='b'.repeat(64);
for(const reason of ['blocked','stale','http']){
 test('cross-login web lookup '+reason,async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1800000000000});
  const window=globalThis.window=new EventTarget();
  const document=globalThis.document=Object.assign(new EventTarget(),{visibilityState:'visible',hidden:false,querySelector:()=>({content:A})});
  const pending=Promise.withResolvers(),events=[];
  const device=Object.assign(window,{document,navigator:{onLine:true},localStorage:{getItem(){return A}},sessionStorage:{getItem(){if(reason==='blocked')throw Error('Storage disabled');return A+'/'+B+'/1';}},setTimeout,clearTimeout,fetch:()=>pending.promise});
  t.mock.method(globalThis,'fetch',async(_path,options)=>{
   events.push({owner:options.headers['X-Okta-Account'],rows:JSON.parse(options.body).events});
   return Response.json({ok:true});
  });
  bindDiagnostics('brew','fixture-A');
  const tracker=observeWebUpdates(device,()=>{},{once:true});
  t.after(()=>{tracker.stop();bindDiagnostics('');delete globalThis.window;delete globalThis.document;});
  await flush();
  bindDiagnostics('brew','fixture-B');
  pending.resolve(reason==='http'?new Response(null,{status:503}):Response.json({build:B}));
  await flush();t.mock.timers.tick(1000);await flush();
  assert.deepEqual(events,[]);
 });
}
