import {json} from './common.js';

// Require explicit gzip support. A wildcard or a malformed weight must
// never override an explicit opt-out from a legacy client or proxy.
function acceptsGzip(header){
  const entries=header?.split(',').map(part=>part.trim()).filter(part=>/^gzip(?:\s*;|$)/i.test(part));
  return entries?.length>0&&entries.every(part=>{
    const match=/^gzip(?:\s*;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/i.exec(part);
    return match&&Number(match[1]??1)>0;
  });
}

// Only the already authorized staff snapshot is eligible. In particular,
// pending registrations can contain a mailbox code. Never compress those,
// authentication responses, cookies, or links carrying access credentials.
export async function stateResponse(request,snapshot){
  const response=json(snapshot),{headers}=response;
  const viewer=snapshot.viewer;
  if(!viewer.staff_access||viewer.mailbox_code)return response;
  if(viewer.schedule_sheet_url){
    const sheet=new URL(viewer.schedule_sheet_url);
    if([...sheet.searchParams.keys()].some(key=>!['gid','single','usp','output','widget','headers'].includes(key))||
      sheet.hash&&!/^#gid=\d+$/.test(sheet.hash))return response;
  }
  return compressRead(request,response);
}

// Used only after authorization, on the finite JSON snapshots below.
// Device handoff credentials, status errors and writes never enter gzip.
export function activityResponse(request,data){
  const response=json(data);
  return data.device_requests.length?response:compressRead(request,response);
}

export async function compressRead(request,response){
  const {headers}=response;
  headers.append('Vary','Accept-Encoding');
  if(request.method!=='GET'||response.status!==200||
    headers.has('Content-Encoding')||headers.has('Set-Cookie')||
    !acceptsGzip(request.headers.get('Accept-Encoding'))||typeof CompressionStream!=='function')return response;
  const bytes=await response.arrayBuffer();
  if(bytes.byteLength>=4096){
    try{
      const compressed=await new Response(new Response(bytes).body.pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
      if(compressed.byteLength<bytes.byteLength){
        const tag=headers.get('ETag');
        if(tag&&tag.startsWith('"'))headers.set('ETag','W/'+tag);
        headers.set('Content-Encoding','gzip');
        headers.delete('Content-Length');
        return new Response(compressed,{headers});
      }
    }catch{/* Compression is optional. Keep the original JSON available. */}
  }
  return new Response(bytes,{headers});
}
