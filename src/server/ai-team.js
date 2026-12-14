import {ApiError,check,json} from './common.js';

const unavailable=()=>new ApiError(502,'Сервис команды временно недоступен.');

function configuration(env){
  // The REG.RU bootstrap is pinned by earlier migration receipts. Resolve the
  // systemd settings only for that Node host, never for a local preview.
  const runtime=globalThis.process;
  if(!env.OKTA_TEAM_URL&&!env.OKTA_TEAM_TOKEN&&env.OKTA_PUBLIC_ORIGIN&&
     runtime?.release?.name==='node'&&runtime.env.OKTA_PUBLIC_ORIGIN===env.OKTA_PUBLIC_ORIGIN){
    env=runtime.env;
  }
  if(!env.OKTA_TEAM_URL&&!env.OKTA_TEAM_TOKEN)return null;
  let url;
  try{url=new URL(env.OKTA_TEAM_URL);}catch{throw unavailable();}
  check(typeof env.OKTA_TEAM_TOKEN==='string'&&env.OKTA_TEAM_TOKEN.trim().length>0&&!/[\r\n]/.test(env.OKTA_TEAM_TOKEN),'Сервис команды временно недоступен.',502);
  check((url.protocol==='https:'||url.protocol==='http:'&&url.hostname==='127.0.0.1')&&
    url.pathname==='/control'&&!url.search&&!url.hash&&!url.username&&!url.password,
  'Сервис команды временно недоступен.',502);
  return {url:url.href,token:env.OKTA_TEAM_TOKEN};
}

async function readJson(body,maxBytes){
  if(!body)throw unavailable();
  const reader=body.getReader(),chunks=[];
  let size=0;
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>maxBytes)throw new ApiError(413,'Слишком большой объём данных.');
      chunks.push(value);
    }
  }catch(error){await reader.cancel().catch(()=>{});throw error;}
  const bytes=new Uint8Array(size);
  let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  try{return JSON.parse(new TextDecoder().decode(bytes));}catch{throw new ApiError(400,'Ожидается корректный JSON.');}
}

function command(body){
  check(body&&typeof body==='object'&&!Array.isArray(body),'Проверьте команду.');
  if(body.action==='task'){
    check(Object.keys(body).every(key=>['action','goal'].includes(key))&&typeof body.goal==='string'&&body.goal.trim().length>0&&body.goal.length<=4000,'Проверьте текст задачи.');
    return {action:'task',goal:body.goal};
  }
  check(['pause','resume','stopall','stop'].includes(body.action)&&Object.keys(body).every(key=>['action','id'].includes(key)),'Проверьте команду.');
  check(body.id===undefined||Number.isSafeInteger(body.id)&&body.id>0,'Проверьте номер задачи.');
  return {action:body.action,...(body.id!==undefined&&{id:body.id})};
}

function snapshot(body){
  const number=value=>typeof value==='number'&&Number.isFinite(value);
  if(!body||body.enabled!==true||typeof body.paused!=='boolean'||!Array.isArray(body.tasks)||!body.limits)throw unavailable();
  const {reserve_percent,remaining_percent}=body.limits;
  if(!number(reserve_percent)||reserve_percent<0||reserve_percent>100||!(remaining_percent===null||number(remaining_percent)&&remaining_percent>=0&&remaining_percent<=100))throw unavailable();
  const tasks=body.tasks.map(task=>{
    if(!task||!Number.isSafeInteger(task.id)||task.id<=0||!['goal','status','stage','summary'].every(key=>typeof task[key]==='string')||
      !Number.isSafeInteger(task.round)||task.round<0||!number(task.tokens)||task.tokens<0||!(task.pr_url===null||typeof task.pr_url==='string'))throw unavailable();
    if(task.pr_url!==null){
      let url;
      try{url=new URL(task.pr_url);}catch{throw unavailable();}
      if(url.protocol!=='https:'||url.username||url.password)throw unavailable();
    }
    const {id,goal,status,stage,summary,round,tokens,pr_url}=task;
    return {id,goal,status,stage,summary,round,tokens,pr_url};
  });
  return {enabled:true,paused:body.paused,tasks,limits:{reserve_percent,remaining_percent}};
}

export async function aiTeam(request,env,viewer){
  check(viewer.is_owner,'Управление командой доступно только владельцу.',403);
  check(['GET','POST'].includes(request.method),'Метод недоступен.',405);
  const config=configuration(env);
  if(!config){
    check(request.method==='GET','Сервис команды выключен.',503);
    return json({enabled:false});
  }
  const payload=request.method==='POST'?command(await readJson(request.body,24000)):null;
  const requestKey=request.headers.get('Idempotency-Key');
  const idempotencyKey=payload?.action==='task'&&/^[a-zA-Z0-9_-]{16,80}$/.test(requestKey||'')?requestKey:null;
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),10000);
  try{
    const response=await fetch(config.url,{
      method:request.method,redirect:'error',signal:controller.signal,
      headers:{Authorization:'Bearer '+config.token,Accept:'application/json',...(idempotencyKey&&{'Idempotency-Key':idempotencyKey}),...(payload&&{'Content-Type':'application/json'})},
      ...(payload&&{body:JSON.stringify(payload)})
    });
    if(response.status===400)return json({error:'Команда отклонена. Обновите список и проверьте состояние очереди.'},400);
    if(!response.ok||response.headers.get('Content-Type')?.split(';')[0].trim()!=='application/json')throw unavailable();
    return json(snapshot(await readJson(response.body,1024*1024)));
  }catch{throw unavailable();}
  finally{clearTimeout(timer);}
}
