import {approvedGrant} from './bot-chat.js';
import {ApiError,check,changes,json,sha256} from './common.js';
import {resolveLocalSession} from './local-auth.js';
import {scopeLabels} from '../collections.js';

const scope='desk.access';
const callback='https://chatgpt.com/connector_platform_oauth_redirect';
const pendingMs=5*60000,accessMs=3600000,refreshMs=30*86400000;
const b64=bytes=>btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
const random=prefix=>prefix+b64(crypto.getRandomValues(new Uint8Array(32)));
const activeGrant="g.channel='mcp' AND g.status='active' AND g.expires_at>? AND m.active_format=g.workspace AND (g.workspace='brew' OR EXISTS(SELECT 1 FROM json_each(g.scopes) WHERE value='support.read')) AND "+approvedGrant('g');
const grantSelect='SELECT g.*,m.role AS member_role FROM assistant_grants g JOIN members m ON m.id=g.requested_by ';
const escape=value=>String(value).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[char]);

// Each public client has a fixed callback under the host's control. RFC 8252 loopback ports are chosen by the local CLI.
function clientFor(redirect){
  if(redirect===callback)return 'oodesk-chatgpt';
  if(/^http:\/\/(?:127\.0\.0\.1|localhost):[1-9]\d{0,4}\/callback$/.test(redirect)&&Number(redirect.split(':')[2].split('/')[0])<=65535)return 'oodesk-codex';
  return null;
}
function redirectFor(params){
  const uri=params.get('redirect_uri'),client=clientFor(uri);
  check(client&&client===params.get('client_id'),'Неизвестный клиент или адрес возврата.');
  return uri;
}
const digest=(...fields)=>sha256(JSON.stringify(fields));
const tokenPurpose=(type,grant,client)=>'mcp/'+type+'/'+grant+'/'+client;
const upsert=" ON CONFLICT(member_id,purpose) DO UPDATE SET digest=excluded.digest,expires_at=excluded.expires_at,consumed_at=0";
const storeToken=(db,member,purpose,key,until,condition)=>db.prepare("INSERT INTO local_auth_tokens(member_id,purpose,digest,expires_at,consumed_at) SELECT ?,?,?,?,0 WHERE "+condition+upsert).bind(member,purpose,key,until);
function replyPage(title,content,status=200){
  return new Response('<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+title+' · Okta-Desk</title><style>body{background:#121c36;color:#edf0fb;font:1rem/1.55 system-ui;margin:0;padding:1.2rem}main{max-width:29rem;margin:5vh auto;padding:1.5rem;border:1px solid #536387;border-radius:1rem;background:#1a284a}h1{font-size:1.45rem}button,a{display:inline-block;font:inherit;color:#bed3ff;margin:.3rem .6rem .3rem 0}button{padding:.55rem .9rem;border:0;border-radius:.6rem;background:#bed3ff;color:#152541;cursor:pointer}form{margin-top:1rem}</style><main><strong>Okta-Desk</strong><h1>'+title+'</h1>'+content+'</main></html>',
    {status,headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'same-origin','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://chatgpt.com http://127.0.0.1:* http://localhost:*"}});
}
async function requestText(req,type){
  check(req.method==='POST','Нужен POST.',405);
  check(req.headers.get('Content-Type')?.split(';')[0].trim()===type,'Неподдерживаемый тип запроса.',415);
  const reader=req.body?.getReader();check(reader,'Запрос пуст.');
  let count=0,text='';const decoder=new TextDecoder();
  try{for(;;){const {done,value}=await reader.read();if(done)break;
    count+=value.length;if(count>8192){await reader.cancel();throw new ApiError(413,'Запрос слишком большой.');}
    text+=decoder.decode(value,{stream:true});
  }}finally{reader.releaseLock();}
  return text+decoder.decode();
}
function metadata(origin){
  return {issuer:origin,authorization_endpoint:origin+'/oauth/authorize',token_endpoint:origin+'/oauth/token',registration_endpoint:origin+'/oauth/register',
    scopes_supported:[scope],response_types_supported:['code'],grant_types_supported:['authorization_code','refresh_token'],code_challenge_methods_supported:['S256'],
    token_endpoint_auth_methods_supported:['none'],authorization_response_iss_parameter_supported:true};
}
export function mcpChallenge(origin){
  return new Response(null,{status:401,headers:{'Cache-Control':'no-store','WWW-Authenticate':'Bearer resource_metadata="'+origin+'/.well-known/oauth-protected-resource/mcp", scope="'+scope+'"'}});
}
async function register(req){
  let fields;const body=await requestText(req,'application/json');
  try{fields=JSON.parse(body);}catch{throw new ApiError(400,'Проверьте параметры клиента.');}
  const redirects=fields?.redirect_uris;
  check(Array.isArray(redirects)&&redirects.length===1&&typeof redirects[0]==='string'&&clientFor(redirects[0]),'Этот адрес возврата не поддерживается.');
  check(!fields.token_endpoint_auth_method||fields.token_endpoint_auth_method==='none','Клиент должен поддерживать PKCE S256 без секрета.');
  return json({client_id:clientFor(redirects[0]),redirect_uris:redirects,grant_types:['authorization_code','refresh_token'],response_types:['code'],token_endpoint_auth_method:'none'},201);
}
async function authorize(req,env,origin){
  const url=new URL(req.url),p=url.searchParams;
  const redirect=redirectFor(p),client=p.get('client_id'),challenge=p.get('code_challenge'),resource=origin+'/mcp';
  check(p.get('response_type')==='code'&&p.get('code_challenge_method')==='S256'&&/^[\w-]{43}$/.test(challenge||'')&&p.get('resource')===resource,'Проверьте адрес сервера и метод подтверждения PKCE.');
  check(!p.get('scope')||p.get('scope')===scope,'Неизвестный объём доступа.');
  const state=p.get('state');check(!state||state.length<=1024,'Проверьте параметры возврата.');
  check(['GET','POST'].includes(req.method),'Метод недоступен.',405);
  let form;
  if(req.method==='POST'){
    check(req.headers.get('Origin')===origin,'Откройте подтверждение в Okta-Desk.',403);
    form=new URLSearchParams(await requestText(req,'application/x-www-form-urlencoded'));
  }
  const callbackUrl=new URL(redirect);callbackUrl.searchParams.set('iss',origin);if(state)callbackUrl.searchParams.set('state',state);
  const redirectBack=()=>new Response(null,{status:303,headers:{Location:callbackUrl.href,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}});
  if(form?.get('choice')==='cancel'){callbackUrl.searchParams.set('error','access_denied');return redirectBack();}
  const account=await resolveLocalSession(req,env);
  if(!account)return replyPage('Войдите в Okta-Desk','<p>Откройте вход в соседней вкладке. Затем вернитесь сюда и продолжите подключение.</p><a href="/" target="_blank" rel="noopener noreferrer">Войти в приложение</a><a href="'+escape(url.pathname+url.search)+'">Продолжить</a>');
  const db=env.DB,now=Date.now();
  const g=await db.prepare(grantSelect+'WHERE g.requested_by=? AND '+activeGrant).bind(account.id,now).first();
  if(!g)return replyPage('Нужно разрешение владельца','<p>Для этого аккаунта и выбранного формата владелец может выдать доступ в настройках «Боты и токены» с типом «ChatGPT или Codex через MCP».</p>',403);
  const binding=await digest(g.id,g.scopes,account.id),host=client==='oodesk-chatgpt'?'ChatGPT':'Codex';
  if(!form)return replyPage('Подключить '+host+'?', '<p>Аккаунт <strong>'+escape(account.name)+'</strong> · '+(g.workspace==='brew'?'Окта-Брю':'Окта-Фест')+'</p><p>'+escape(g.name)+'</p><ul>'+JSON.parse(g.scopes).map(key=>'<li>'+escape(scopeLabels[key]||key)+'</li>').join('')+'</ul><form method="post"><input type="hidden" name="binding" value="'+binding+'"><button name="choice" value="allow">Подключить</button><button name="choice" value="cancel">Отмена</button></form>');
  check(form.get('choice')==='allow'&&form.get('binding')===binding,'Разрешение или аккаунт изменились. Откройте подключение заново.',409);
  const code=random('odc_'),key=await digest(resource,code,client,redirect,challenge);
  await storeToken(db,account.id,tokenPurpose('code',g.id,client),key,Math.min(now+pendingMs,g.expires_at),'1').run();
  callbackUrl.searchParams.set('code',code);return redirectBack();
}
async function exchange(req,env,origin){
  const p=new URLSearchParams(await requestText(req,'application/x-www-form-urlencoded'));
  const client=p.get('client_id'),resource=origin+'/mcp',type=p.get('grant_type');
  check(p.get('resource')===resource&&['oodesk-chatgpt','oodesk-codex'].includes(client),'Неверный получатель токена.');
  check(!p.get('scope')||p.get('scope')===scope,'Неизвестный объём доступа.');
  let key,kind;
  if(type==='authorization_code'){
    const redirect=redirectFor(p),verifier=p.get('code_verifier'),code=p.get('code');
    check(/^[A-Za-z0-9._~-]{43,128}$/.test(verifier||'')&&/^odc_[\w-]{43}$/.test(code||''),'Недействительный код подключения.');
    const challenge=b64(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier))));
    key=await digest(resource,code,client,redirect,challenge);kind='code';
  }else{
    check(type==='refresh_token'&&/^odr_[\w-]{43}$/.test(p.get('refresh_token')||''),'Недействительный тип или токен обновления.');
    key=await digest(resource,p.get('refresh_token'));kind='refresh';
  }
  const db=env.DB,now=Date.now();
  const g=await db.prepare(grantSelect+"JOIN local_auth_tokens t ON t.member_id=m.id AND t.purpose=?||g.id||? WHERE t.digest=? AND t.consumed_at=0 AND t.expires_at>? AND "+activeGrant)
    .bind('mcp/'+kind+'/', '/'+client,key,now,now).first();
  const invalid=()=>json({error:'invalid_grant'},400);
  if(!g)return invalid();
  const access=random('oda_'),refresh=random('odr_'),until=Math.min(g.expires_at,now+accessMs);
  const [used,,saved]=await db.batch([
    db.prepare('UPDATE local_auth_tokens SET consumed_at=? WHERE member_id=? AND purpose=? AND digest=? AND expires_at>? AND consumed_at=0').bind(now,g.requested_by,tokenPurpose(kind,g.id,client),key,now),
    storeToken(db,g.requested_by,tokenPurpose('access',g.id,client),await digest(resource,access),until,'changes()=1'),
    storeToken(db,g.requested_by,tokenPurpose('refresh',g.id,client),await digest(resource,refresh),Math.min(g.expires_at,now+refreshMs),'changes()=1')
  ]);
  if(!changes(used)||!changes(saved))return invalid();
  return json({access_token:access,token_type:'Bearer',expires_in:Math.floor((until-now)/1000),refresh_token:refresh,scope});
}
export async function oauthGrant(req,env){
  const auth=req.headers.get('Authorization')||'';
  if(!/^Bearer oda_[\w-]{43}$/i.test(auth))return null;
  const now=Date.now(),key=await digest(env.OKTA_PUBLIC_ORIGIN+'/mcp',auth.slice(7));
  const g=await env.DB.prepare("SELECT g.*,m.role AS member_role,EXISTS(SELECT 1 FROM settings s JOIN local_accounts a ON s.id='owner/'||a.member_id WHERE a.member_id=m.id AND lower(a.email)=?) AS nativeOwner "+
    "FROM local_auth_tokens t JOIN assistant_grants g ON g.requested_by=t.member_id AND t.purpose IN ('mcp/access/'||g.id||'/oodesk-chatgpt','mcp/access/'||g.id||'/oodesk-codex') JOIN members m ON m.id=g.requested_by WHERE t.digest=? AND t.consumed_at=0 AND t.expires_at>? AND "+activeGrant)
    .bind((env.TEAM_OWNER_EMAIL||'').trim().toLowerCase(),key,now,now).first();
  return g;
}
export async function mcpOAuth(req,env){
  const {origin,pathname}=new URL(req.url);
  if(origin!==env.OKTA_PUBLIC_ORIGIN)return json({error:'not_found'},404);
  try{
    if(pathname==='/oauth/register')return await register(req);
    if(pathname==='/oauth/authorize')return await authorize(req,env,origin);
    if(pathname==='/oauth/token')return await exchange(req,env,origin);
    check(req.method==='GET','Нужен GET.',405);
    if(pathname==='/.well-known/oauth-authorization-server')return json(metadata(origin));
    if(['/.well-known/oauth-protected-resource/mcp','/.well-known/oauth-protected-resource'].includes(pathname))return json({resource:origin+'/mcp',authorization_servers:[origin],scopes_supported:[scope],bearer_methods_supported:['header']});
    return json({error:'not_found'},404);
  }catch(error){return json({error:error instanceof ApiError?'invalid_request':'server_error',error_description:error instanceof ApiError?error.message:'Не удалось завершить подключение.'},error instanceof ApiError?error.status:500);}
}
