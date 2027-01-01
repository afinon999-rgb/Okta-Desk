// Closed vocabulary shared by the client queue and the server. No request URLs.
export const screenReads=new Set([
  'chat/target','chat/search','chat/message-info','chat/participants','chat/forward-targets',
  'mentions/target','direct/scheduled','chat/moderation','stickers','home-materials','news','entries','work-materials',
  'material','account/staff-profile','support','support/messages',
  'invoice-folders','invoice-archive','writeoffs','warehouses','recipes/drive','recipes','material/media',
  'schedule/published','schedule','schedule/source','schedule/extra-hours','task/comments',
  'account/contact-directory','account/contact','account/team','account/owner-directory',
  'staff/applications','achievements','payroll','payroll/matrix','payroll/rates',
  'expenses','expenses/ledger','notebook','letters/inbox','storage/usage'
]);

// Names only, never a request path, message identifier or request body.
const chatWrites=new Set(['read','mentions/read','chat/forward','direct','direct/group-member','topic/preference',
  'message/reaction','message/edit','message/delete','voice-message','video-message','chat-file-message']);
// Observability only. These names must not change retry or timeout policy.
const extraReads=new Set(['push/config','uploads/status','document-page','activity/notices','topic/common-archive']);
const extraWrites=new Set(['activity/notifications','entry/publish','security/read','group-topic/order','group-topic/pin','topic/move','topic/pin','topic/archive-news','push/device','push/android','push/test','entry/upload','uploads/part','uploads/status','uploads/begin','uploads/finish','uploads/cancel','message/pin','message/unread','topic/remove','topic','group-topic','direct/group','direct/group-invite','direct/scheduled/cancel','support/update','support/edit','support/feedback','entry/remove','entry/restore','invoice-edit','writeoffs/edit','writeoffs/remove','letters/create','letters/reply','task','done','profile']);
const areas=new Set([...screenReads,...chatWrites,...extraReads,...extraWrites,'mediaFile','mediaPlayer','cameraCapture','state','launch','activity','thread','message','save','upload','history','around','tail','shared',
  'StaffDesk','OwnerAI','Poker','VideoRecorder','VoiceRecorder','LocalPdf','MaterialEditor','TeamSettings','FestTeamSettings',
  'CollectionsPage','Assistants','AvatarEditor','AccountPassword','EmailAccess',
  'Overview','Materials','MaterialDetail','Tasks','TaskDetail','Chats','SecurityAlerts','Letters','Coffeehouses',
  'TopicForm','MaterialForm','TaskForm','ProfileForm','OwnerProfile','PhotoViewer','EmailLoginSettings','section']);
const runtime=new Set(['runtimeError','runtimePromise']);
const checks=new Set(['webUpdate','apkUpdate','workerUpdate','storageUpdate','notificationSync']);
export const knownArea=area=>areas.has(area)||checks.has(area)||runtime.has(area)?area:'section';
const stages=['js','css','render','write','server','headers','body','stream','done'];
const causes=['network','http','incomplete','deadline','json','syntax','type','reference','range','other','db_busy','disk_full','recovered','visible'];
// A server-only delivery outcome. No endpoint, subscription or chat identity.
export const pushAreas=new Set(['pushApple','pushWeb','pushAndroid']);
export function validSectionEvent(row){
  if(!Array.isArray(row))return false;
  const [area,stage,cause,status,seconds,link,surface,attempt,file]=row;
  if(row.length===12){
    const [from,offlineDuring,readDuring]=row.slice(9);
    return surface!=='server'&&file===-1&&cause!=='recovered'&&
      (['headers','body','stream','write'].includes(stage)||stage==='check'&&['webUpdate','apkUpdate','workerUpdate'].includes(area))&&
      ['offline','wifi','cellular','unknown'].includes(from)&&[0,1].includes(offlineDuring)&&[0,1].includes(readDuring)&&
      validSectionEvent(row.slice(0,9));
  }
  if(row.length!==9&&row.length!==11)return false;
  if(runtime.has(area))return row.length===11&&stage==='render'&&status===0&&seconds===0&&attempt===0&&
    ['type','syntax','reference','range','other'].includes(cause)&&
    ['offline','wifi','cellular','unknown'].includes(link)&&['web','standalone','android'].includes(surface)&&
    Number.isInteger(file)&&file>=0&&file<512&&row.slice(9).every(n=>Number.isInteger(n)&&n>=1&&n<=9999999);
  if(checks.has(area)){
    if(row.length!==9||stage!=='check'||attempt!==0||file!==-1||
      !Number.isInteger(seconds)||seconds<0||seconds>90||!Number.isInteger(status)||
      !['offline','wifi','cellular','unknown'].includes(link)||!['web','standalone','android'].includes(surface))return false;
    if(area==='storageUpdate')return status===0&&['blockedStorage','staleBuild'].includes(cause);
    if(area==='workerUpdate'||area==='notificationSync')return status===0&&['deadline','browserFailed','recovered'].includes(cause);
    return cause==='http'?status>=400&&status<=599:status===0&&['deadline','network','json','invalidVersion','recovered'].includes(cause);
  }
  if(pushAreas.has(area))return row.length===9&&stage==='server'&&surface==='server'&&link==='unknown'&&
    seconds===0&&attempt===0&&file===-1&&Number.isInteger(status)&&(
      area==='pushAndroid'?status===0&&['pushGone','pushCredentials','pushConfig','pushRefused','pushDeferred','pushUncertain'].includes(cause):
      cause==='pushQueued'&&(status===408||status===429||status>=500&&status<=599)||
      cause==='pushGone'&&(status===404||status===410)||
      cause==='pushRefused'&&status>=300&&status<=599||
      (cause==='pushUncertain'||cause==='pushConfig')&&status===0);
  if(row.length===11&&(!['render','server'].includes(stage)||row.slice(9).some(v=>!Number.isInteger(v)||v<1||v>9999999)))return false;
  const readStage=['headers','body','stream'].includes(stage);
  const extended=row.length===9&&surface!=='server'&&file===-1&&(
    stage==='render'&&status===0&&attempt===0&&(
      area==='mediaPlayer'&&['noFrames','decodeFailed'].includes(cause)||
      area==='mediaFile'&&cause==='unreadable'||
      area==='cameraCapture'&&['permissionDenied','recorderFailed'].includes(cause))||
    cause==='slow'&&readStage&&seconds>=10&&(status>=200&&status<300||status===304)||
    cause==='httpFormat'&&(readStage||stage==='write')&&status>=400||
    cause==='replaced'&&stage==='headers'&&status===0&&['activity','thread'].includes(area)||
    cause==='unconfirmed'&&stage==='write'&&status===0&&['push/android','push/test'].includes(area));
  return areas.has(area)&&stages.includes(stage)&&(causes.includes(cause)||extended)&&
    Number.isInteger(status)&&(status===0||status>=100&&status<=599)&&
    Number.isInteger(seconds)&&seconds>=0&&seconds<=90&&
    ['offline','wifi','cellular','unknown'].includes(link)&&['web','standalone','android','server'].includes(surface)&&
    Number.isInteger(attempt)&&attempt>=0&&attempt<=3&&Number.isInteger(file)&&file>=-1&&file<512;
}

export function sectionArea(route,write){
  if(route.startsWith('support/diagnostic'))return;
  if(write&&(chatWrites.has(route)||extraWrites.has(route))||!write&&extraReads.has(route))return route;
  if(screenReads.has(route)||['thread','state','activity'].includes(route))return route;
  if(write)return route.includes('message')?'message':route.startsWith('uploads/')?'upload':'save';
}

// These are overlapping observations from the visible sample, never people.
export function sampleCounts(rows){
  const summary={timeout:0,slow:0,unavailable:0,cellular:0,unknown:0};
  for(const row of rows){
    if(row.cause==='deadline')summary.timeout++;
    if(row.cause==='slow')summary.slow++;
    if(row.status>=500&&row.status<600)summary.unavailable++;
    if(row.surface==='server')continue;
    if(row.link==='cellular'||row.from==='cellular')summary.cellular++;
    if(row.link==='unknown'||row.from==='unknown')summary.unknown++;
  }
  return summary;
}
