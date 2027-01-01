class ApiError extends Error { constructor(status,message,code){super(message);this.status=status;if(code)this.code=code;} }
function check(ok, message, status=400){ if(!ok) throw new ApiError(status,message); }
export const jsonHeaders=Object.freeze({
  'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
  'Cross-Origin-Resource-Policy':'same-origin','Referrer-Policy':'no-referrer',
  'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"
});
const json=(obj,status=200)=>Response.json(obj,{status,headers:jsonHeaders});
const list=async stmt=>(await stmt.all()).results;
const changes=result=>result?.meta?.changes??0;
function str(value,max,required=true) {
  check(typeof value==='string'||(!required&&value==null),'Проверьте текстовые поля.');
  const text=(value??'').trim();
  check((!required||text.length>0)&&text.length<=max,'Проверьте заполнение и длину полей.');
  return text;
}
function pick(value, obj){check(typeof value==='string'&&Object.hasOwn(obj,value),'Неизвестный вариант.');return value;}
function token(value){check(typeof value==='string'&&/^[a-z0-9-]{8,80}$/i.test(value),'Неверный идентификатор.');return value;}

export async function sha256(text) {
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}
export { ApiError,check,json,list,changes,str,pick,token };

// Avatar metadata lives in the existing private board storage, so adding photos
// does not require a production schema migration. Targets and kinds are internal SQL.
export function avatarField(target,kind='profile',revision=false){
  if(!['profile','group'].includes(kind))throw Error('Unknown avatar kind');
  return `(SELECT ${revision?'e.created_at':'CASE WHEN u.object_key IS NOT NULL THEN e.created_at END'}
    FROM board_entries e LEFT JOIN board_uploads u ON u.entry_id=e.id AND u.position=0
    WHERE e.id='avatar:${kind}:'||(${target}) AND e.kind='${kind}-avatar' AND e.status='ready')`;
}

export async function requestBodyIsEmpty(request){
  if(Number(request.headers.get('Content-Length'))>0)return false;
  if(!request.body)return true;
  const reader=request.body.getReader();
  let timedOut=false;
  const timer=setTimeout(()=>{timedOut=true;reader.cancel().catch(()=>{});},2000);
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)return !timedOut;
      if(value.byteLength){reader.cancel().catch(()=>{});return false;}
    }
  }catch{return false;}finally{clearTimeout(timer);reader.releaseLock();}
}
