class ApiError extends Error { constructor(status,message){super(message);this.status=status;} }
function check(ok, message, status=400){ if(!ok) throw new ApiError(status,message); }
const json=(obj,status=200)=>Response.json(obj,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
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
