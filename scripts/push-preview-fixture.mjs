// Local isolated browser fixture only. Never imported by the public Worker.
import {readFileSync} from 'node:fs';
import {previewBinding} from '../src/server/push-preview-binding.js';
const fixtureKey='synthetic-local-only-preview-fixture157';
export const fixtureSubscription={endpoint:'https://web.push.apple.com/synthetic-local-fixture157',keys:{p256dh:'B'+'a'.repeat(86),auth:'a'.repeat(22)}};
export const fixtureDevice={member_id:'preview-manager',endpoint:fixtureSubscription.endpoint,...fixtureSubscription.keys};
export const bindFixtureEvent=event=>previewBinding({OKTA_PUSH_PRIVATE_KEY:fixtureKey},fixtureDevice,event);
export function installFixtureWorker(worker){
 const nativeFetch=globalThis.fetch;
 globalThis.fetch=(input,...args)=>{
  const url=new URL(typeof input==='string'||input instanceof URL?input:input.url);
  if(!['127.0.0.1','localhost','[::1]'].includes(url.hostname))throw TypeError('Local fixture blocks external requests');
  return nativeFetch(input,...args);
 };
 const fetch=worker.fetch.bind(worker),sw=readFileSync(new URL('../public/sw.js',import.meta.url),'utf8');
 worker.fetch=(request,env,ctx)=>{
  if(!env.DB)throw Error('Local preview fixture requires its isolated database');
  if(new URL(request.url).pathname==='/sw.js')return new Response(sw,{headers:{'Content-Type':'application/javascript','Cache-Control':'no-store','Service-Worker-Allowed':'/'}});
  return fetch(request,{...env,OKTA_PUSH_PRIVATE_KEY:fixtureKey},ctx);
 };
}
