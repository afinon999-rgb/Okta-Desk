const memory=new Map();
export const offerKey=id=>'okta-chat-push-offer/'+id;
export const pushScopeKey=id=>'okta-chat-push-scope/'+id;

export function mayOfferPush(id,device=window){
  if(!id)return false;
  const key=offerKey(id);
  let saved=memory.get(key);
  try{saved=device.localStorage.getItem(key)??saved;}catch{}
  return !saved;
}
export function rememberPushChoice(id,manual=false,device=window){
  if(!id)return;
  const key=offerKey(id),value=manual?'manual':'seen';
  memory.set(key,value);
  try{device.localStorage.setItem(key,value);}catch{}
}
export function savedPushScope(id,device=window){
  const key=pushScopeKey(id);
  let scope=memory.get(key);
  try{scope=device.localStorage.getItem(key)??scope;}catch{}
  return scope==='mentions'||scope==='all'?scope:null;
}
export function rememberPushScope(id,scope,device=window){
  if(!id||!['mentions','all'].includes(scope)||savedPushScope(id,device)===scope)return;
  const key=pushScopeKey(id);memory.set(key,scope);
  try{device.localStorage.setItem(key,scope);}catch{}
}
export function forgetPushChoice(id){memory.delete(offerKey(id));memory.delete(pushScopeKey(id));}
