import {readDeviceSetting,writeDeviceSetting} from './mobile-settings.js';
const memory=new Map();
export const offerKey=id=>'okta-chat-push-offer/'+id;
export const pushScopeKey=id=>'okta-chat-push-scope/'+id;

export function mayOfferPush(id,device=window){
  if(!id)return false;
  const key=offerKey(id);
  let saved=memory.get(key);
  saved=readDeviceSetting(key,device)??saved;
  return !saved;
}
export function rememberPushChoice(id,manual=false,device=window){
  if(!id)return;
  const key=offerKey(id),value=manual?'manual':'seen';
  memory.set(key,value);
  return writeDeviceSetting(key,value,device);
}
export function savedPushScope(id,device=window){
  const key=pushScopeKey(id);
  let scope=memory.get(key);
  scope=readDeviceSetting(key,device)??scope;
  return scope==='mentions'||scope==='all'?scope:null;
}
export function rememberPushScope(id,scope,device=window){
  if(!id||!['mentions','all'].includes(scope)||savedPushScope(id,device)===scope)return;
  const key=pushScopeKey(id);memory.set(key,scope);
  return writeDeviceSetting(key,scope,device);
}
export function forgetPushChoice(id){memory.delete(offerKey(id));memory.delete(pushScopeKey(id));}
