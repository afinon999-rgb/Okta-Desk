import {localSessionDigest} from './local-auth.js';
import {memberFor} from './team-data.js';
import {requireStaff} from './staff-approval.js';
import {ApiError,json,sha256 as digestText} from './common.js';

async function checkInstallerAccess(request,env){
  try{
    const viewer=await memberFor(request,env);
    if(!viewer.is_owner)requireStaff(viewer);
    return null;
  }catch(e){
    return json({error:e instanceof ApiError?e.message:'Не удалось проверить доступ к приложению.'},e instanceof ApiError?e.status:503);
  }
}

function pausedInstaller(){
  return json({error:'Установка и обновление APK для Android приостановлены на время проверки. Откройте Okta-Desk в браузере.'},503);
}

export async function mobileRelease(request,env,release){
  if(request.method!=='GET')return new Response(null,{status:405,headers:{Allow:'GET','Cache-Control':'private, no-store'}});
  const denied=await checkInstallerAccess(request,env);
  if(denied)return denied;
  if(!release)return pausedInstaller();
  const {versionCode,versionName,sha256,size}=release;
  const response=json({versionCode,versionName,sha256,size});
  if(new URL(request.url).pathname==='/api/mobile/release/mobile'&&request.headers.get('X-Okta-Mobile-Session')==='1'){
    const digest=await localSessionDigest(request);
    if(digest){
      response.headers.set('X-Okta-Mobile-Session',await digestText('okta/mobile-webview-release-session/v1\0'+digest));
    }
  }
  return response;
}

// Historical binaries and the native updater keep their original staff-only access.
export async function downloadInstaller(request,env,release){
  if(!['GET','HEAD'].includes(request.method))return new Response(null,{status:405,headers:{Allow:'GET, HEAD','Cache-Control':'private, no-store'}});
  const denied=await checkInstallerAccess(request,env);
  if(denied)return request.method==='HEAD'?new Response(null,{status:denied.status,headers:denied.headers}):denied;
  return installerResponse(request,release);
}

export function installerResponse(request,release){
  if(!['GET','HEAD'].includes(request.method))return new Response(null,{status:405,headers:{Allow:'GET, HEAD','Cache-Control':'no-store'}});
  if(!release){
    const paused=pausedInstaller();
    return request.method==='HEAD'?new Response(null,{status:paused.status,headers:paused.headers}):paused;
  }
  const etag='"'+release.digest+'"';
  const headers={
    'Content-Type':'application/vnd.android.package-archive',
    'Content-Disposition':'attachment; filename="'+release.file+'"',
    'Cache-Control':'private, no-store',
    'Content-Digest':'sha-256=:'+release.digest+':',
    'X-Content-Type-Options':'nosniff',
    'Cross-Origin-Resource-Policy':'same-origin',
    'Referrer-Policy':'no-referrer',
    'ETag':etag
  };
  const cached=request.headers.get('If-None-Match')?.split(',').some(v=>v.trim()==='*'||v.trim().replace(/^W\//,'')===etag);
  if(cached)return new Response(null,{status:304,headers});
  headers['Content-Length']=String(release.size);
  const body=request.method==='HEAD'?null:typeof Uint8Array.fromBase64==='function'?Uint8Array.fromBase64(release.body):Uint8Array.from(atob(release.body),c=>c.charCodeAt(0));
  return new Response(body,{headers});
}
