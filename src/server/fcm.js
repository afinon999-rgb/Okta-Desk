import {providerRetryAt} from './push-retry.js';
const tokenUrl='https://oauth2.googleapis.com/token';
const scope='https://www.googleapis.com/auth/firebase.messaging';
const text=new TextEncoder();
let lastConfig, configuration, cachedToken;

export function firebaseMessaging(env){
  // The REG.RU launcher inherits a protected systemd EnvironmentFile. The Worker uses a secret binding.
  const raw=env.OKTA_FIREBASE_MESSAGING??globalThis.process?.env?.OKTA_FIREBASE_MESSAGING;
  if(raw===lastConfig)return configuration;
  lastConfig=raw;configuration=null;cachedToken=null;
  try{
    const {android,serviceAccount}=JSON.parse(raw);
    const project=serviceAccount.project_id;
    if(serviceAccount.type!=='service_account'||typeof project!=='string'||!/^[a-z][a-z0-9-]{5,29}$/.test(project)||
      !/^[a-z0-9._-]+@[a-z0-9.-]+\.iam\.gserviceaccount\.com$/.test(serviceAccount.client_email)||
      !/^-----BEGIN PRIVATE KEY-----\n[A-Za-z0-9+/=\n]{200,6000}\n-----END PRIVATE KEY-----\n?$/.test(serviceAccount.private_key)||
      android.projectId!==project||!/^\d{6,20}$/.test(android.senderId)||
      !new RegExp(`^1:${android.senderId}:android:[0-9a-f]{12,40}$`).test(android.appId)||
      !/^AIza[A-Za-z0-9_-]{35}$/.test(android.apiKey))return null;
    configuration={project,android:{projectId:project,senderId:android.senderId,appId:android.appId,apiKey:android.apiKey},
      email:serviceAccount.client_email,key:serviceAccount.private_key};
  }catch{}
  return configuration;
}

function base64Url(bytes){
  return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
}
async function serviceAssertion(config,now){
  const privateKey=atob(config.key.replace(/-----[^-]+-----|\s/g,''));
  const key=await crypto.subtle.importKey('pkcs8',Uint8Array.from(privateKey,c=>c.charCodeAt(0)),
    {name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['sign']);
  const unsigned=[{alg:'RS256',typ:'JWT'},{iss:config.email,scope,aud:tokenUrl,iat:now,exp:now+3600}]
    .map(value=>base64Url(text.encode(JSON.stringify(value)))).join('.');
  const signature=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',key,text.encode(unsigned));
  return `${unsigned}.${base64Url(new Uint8Array(signature))}`;
}

async function accessToken(config,send){
  const now=Math.floor(Date.now()/1000);
  if(cachedToken?.config===config&&cachedToken.until>now)return cachedToken.promise;
  const entry={config,until:now+30};
  entry.promise=(async()=>{
    let assertion;try{assertion=await serviceAssertion(config,now);}catch{return {status:'configuration'};}
    const response=await send(tokenUrl,{method:'POST',redirect:'error',signal:AbortSignal.timeout(6000),
      body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion})});
    if(!response.ok){await response.body?.cancel().catch(()=>{});return response.status===429||response.status>=500?{status:'deferred',retryAt:providerRetryAt(response)}:{status:'configuration'};}
    const data=await response.json();
    if(typeof data.access_token!=='string'||!/^[A-Za-z0-9._~-]{20,8192}$/.test(data.access_token)||
      !Number.isSafeInteger(data.expires_in)||data.expires_in<=0)return null;
    entry.until=now+Math.max(1,Math.min(data.expires_in,3600)-60);
    return {token:data.access_token};
  })().catch(()=>({status:'deferred',retryAt:Date.now()+30000})).then(result=>{if(!result?.token&&cachedToken===entry)cachedToken=null;return result;});
  cachedToken=entry;
  return entry.promise;
}

// FCM receives an opaque reference. Signed-in account, preview text and access rules stay inside Okta-Desk.
export async function sendFirebase(env,token,receipt,ttl,send=fetch){
  return (await sendFirebaseResult(env,token,receipt,ttl,send,true)).status;
}
export async function sendFirebaseResult(env,token,receipt,ttl,send=fetch,immediateRetry=false,timing){
  const config=firebaseMessaging(env);
  if(!config)return {status:'configuration'};
  const access=await accessToken(config,send);
  if(!access?.token)return access||{status:'configuration'};
  const data=receipt?{receipt}:{reconcile:'1'};
  const android={priority:receipt?'high':'normal',ttl:ttl+'s',...!receipt&&{collapse_key:'okta-read-state'}};
  for(let attempt=0;attempt<2;attempt++){
  try{
    if(timing){
      const remaining=Math.floor((timing.until-Math.max(timing.now,Date.now()))/1000);
      if(remaining<1)return {status:'elapsed'};
      android.ttl=remaining+'s';
    }
    const response=await send(`https://fcm.googleapis.com/v1/projects/${config.project}/messages:send`,{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(6000),
      headers:{'Authorization':'Bearer '+access.token,'Content-Type':'application/json'},
      body:JSON.stringify({message:{token,data,android}})
    });
    if(response.ok){await response.body?.cancel().catch(()=>{});return {status:'accepted'};}
    if(response.status===401&&cachedToken?.config===config)cachedToken=null;
    if(response.status===401||response.status===403){await response.body?.cancel().catch(()=>{});return {status:'credentials'};}
    if(response.status===404){
      const error=await response.json().catch(()=>null);
      if(error?.error?.details?.some(item=>item['@type']==='type.googleapis.com/google.firebase.fcm.v1.FcmError'&&item.errorCode==='UNREGISTERED'))return {status:'expired'};
      return {status:'configuration'};
    }
    if(response.status===429){const retryAt=providerRetryAt(response);await response.body?.cancel().catch(()=>{});return {status:'deferred',retryAt};}
    if(response.status===503){
      const retryHeader=response.headers.get('Retry-After');
      const retry=/^\d+$/.test(retryHeader||'')?Number(retryHeader):Math.ceil((Date.parse(retryHeader)-Date.now())/1000);
      const error=await response.json().catch(()=>null);
      // Retry only an explicit rejection, never an ambiguous timeout/lost response.
      // Keep the same receipt so native acknowledgement suppresses duplicates.
      if(immediateRetry===true&&attempt===0&&error?.error?.status==='UNAVAILABLE'&&Number.isInteger(retry)&&retry>=1&&retry<=5&&retry<ttl){
        await new Promise(resolve=>setTimeout(resolve,retry*1000));continue;
      }
      return {status:immediateRetry==='poker'?'refused':immediateRetry&&!(Number.isFinite(retry)&&retry>5)?'unavailable':'deferred',retryAt:providerRetryAt(response)};
    }
    await response.body?.cancel().catch(()=>{});
    return response.status>=500?{status:immediateRetry==='poker'?'refused':immediateRetry?'unavailable':'deferred',retryAt:providerRetryAt(response)}:{status:'refused'};
  }catch{return {status:'unavailable'};}
  }
}
