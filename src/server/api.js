import {collectSections,ownerSummary,diagnosticProfiles,serverFailure} from './section-diagnostics.js';
import {stateResponse,activityResponse,compressRead} from './state-response.js';
import {boundPreviewDevice,validPreviewBinding,validDeliveryBinding,deliveryBindingProofs} from './push-preview-binding.js';
import {withChatAlbums} from './chat-album.js';
import {searchChat,messageInfo,topicLinkTarget} from './chat-inspection.js';
import {expenseSuggestion} from './expenses.js';
import {staffGrants,profileExtras,saveProfileExtras} from './staff-delegation.js';
import {beginLessonFiles,publishLessonFiles} from './lesson-files.js';
import {beginUpload,uploadPart,uploadStatus,finishUpload,cancelUpload} from './uploads.js';
import {mediaEnvironment} from './segmented-bucket.js';
import {staffContactDirectory,staffContact,normalizeStaffPhone,phoneWrite} from './staff-phone.js';
import {roomParticipants,setRoomParticipant,roomParticipantCount} from './chat-participants.js';
import {ownerAI,personalOwner} from './owner-ai.js';
import {withReactions,setReaction} from './chat-reactions.js';
import {announcementRoom} from '../broadcast.js';
import {archiveOrigin,commonArchive} from './common-archive.js';
import {commonChatId} from '../topics.js';
import {guideMedia,saveAvatar,serveAvatar} from './media.js';
import {listCustomStickers,saveCustomSticker,removeCustomSticker,serveCustomSticker,projectCustomStickers} from './custom-stickers.js';
import {deviceTransfer,deliveryRequests} from './device-files.js';
import {forwardJoin,forwardMessage,forwardTargets} from './chat-forward.js';
import {roomBots,replyColumns,replyJoin} from './bot-chat.js';
import {storageUsage} from './storage-usage.js';
import {driveCatalog,driveSearch,connectionInfo,archivedSource,connectDrive,refreshDrive} from './drive-catalog.js';
import {hideDirect,removalInfo,removeTopic,archiveNewsTopic} from './conversations.js';
import {saveReportBundle} from './support-attachments.js';
import {reportAttachment,reportFeedback,listReports,createReport,editReport,updateReport,reportImage,reportMessages} from './support.js';
import {expenseIndex,expenseLedger,expensePeople,writeExpense} from './expenses.js';
import {listNotes,writeNote,dueNoteCount} from './personal-notes.js';
import {scheduledList,scheduleDirect,cancelDirect,catchUpScheduled} from './scheduled-direct.js';
import {ownerDirectory,ownerProfile,saveOwnerProfile} from './owner-profiles.js';
import {homeMaterials,saveHomeMaterial} from './home-materials.js';
import {readRecipeCatalog,editRecipe} from './recipe-catalog.js';
import {countSecurityAlerts,deniedChange,readSecurityAlerts,recordDenied,securityPage} from './security-alerts.js';
import {issuePersonalRecoveryCode,recoverWithCode} from './recovery-code.js';
import {firstUnread,markUnread} from './chat-unread.js';
import {removeAccount,removalDirectory,archivedStaff} from './accounts.js';
import {mobileHome} from './mobile-home.js';
import {emailPublicApi,emailStaffApi} from './email-applications.js';
import {readAuthBody,changePassword,hasLocalSessionCookie,localAuthEndpoint} from './local-auth.js';
import {requireStaff,staffApplications,editApplication,decideApplication,contactOwner} from './staff-approval.js';
import { inScope,validDay,onDay,cafeDay,dayDelta } from '../shared.js';
import { seed } from './seed.js';
import { calendarFile } from './calendar.js';
import { ApiError,avatarField,check,json,jsonHeaders,str,pick,sha256 } from './common.js';
import { memberFor,removeMaterial,state,requireRow,requireTopic,mutate } from './team-data.js';
import {taskComments} from './task-comments.js';
import {staffAttachment,materialFile,documentPage} from './staff-files.js';
import { collectionQuery,collectionChange,uploadFile } from './media.js';
import { listGrants,changeGrant,externalAssistant,rejectStaffBotAccess,chatBotReaderStatement } from './assistant.js';
import {payrollMatrix} from './payroll-matrix.js';
import {payrollReport,salaryRates} from './payroll.js';
import {setTopicPreference} from './chat-preferences.js';
import {workMaterials} from './work-materials.js';
import {warehouseLinks} from './warehouses.js';
import {changeJournal} from './journal-change.js';
import {uuid as journalId} from './media.js';
import {listWriteoffs,saveWriteoff,editWriteoff,removeWriteoff,writeoffFolders} from './writeoffs.js';
import { invoiceFolders,invoiceArchive,downloadInvoices } from './invoices.js';
import {newsPage,threadPinStatement} from './bulletin.js';
import {cityMessage,roomMessageView} from './news-access.js';
import {chatFileMessage,downloadChatFile} from './chat-files.js';
import {sendVideoNote} from './video-notes.js';
import {playVoiceNote,sendVoiceNote} from './voice-notes.js';
import {canModerateTopic,activeMuteStatement,moderationRoster,setChatMute} from './chat-moderation.js';
import {pokerService} from '../poker-service.js';
import {readSchedule,saveSchedule} from './schedule.js';
import {scheduleExtraHours} from './schedule-extra-hours.js';
import {publishedSchedule,publishedSummary,projectionStatus,requireScheduleReader,scheduleImport} from './schedule-projection.js';
import {domodedovoSource,refreshConfiguredSchedule} from './schedule-refresh.js';
import {achievementPage,changeAchievement} from '../achievements.js';
import { chatRegions } from '../collections.js';
import {canDirectText,canParticipate,canDownloadWorkFiles,isLeader,scheduleRecipeArea} from '../roles.js';
import { internalWorkplaces } from '../internal-workplaces.js';
import { requireFormat,chooseFormat,locationsFor,invoiceLocationsFor,updateVenue,workplaceOptions,saveWorkplace } from './workspaces.js';
import { letters,ownerInbox,countUnreadLetters } from './letters.js';
import {mentionFeed,launcherBadge,readMention,notificationTarget,deleteChatMessage,reconcileChatNotifications} from './mentions.js';
import {pushConfig,pushDevice,testPushDevice,queueChatPush,queueTaskCommentPush,queueApplicationPush} from './push.js';
import {androidPushApp,androidPushSettings,queueAndroidReadState,renderAndroidNotice} from './android-push.js';
const expenseRoutes=['expenses','expenses/ledger','expenses/people','expenses/suggestion'];
const supportRoutes=['support','support/edit','support/image','support/attachment','support/update','support/feedback','support/messages'];
const sharedChatRoutes=new Set(['topic/common-archive','topic','topic/pin','topic/move','chat/search','chat/message-info','chat/participants','thread','read','message/unread','direct','direct/hide','direct/group','direct/group-invite','direct/group-member',
  'direct/scheduled','direct/scheduled/cancel','group-topic','group-topic/order','group-topic/pin',
  'topic/preference','topic/removal','topic/remove','message','message/edit','message/delete','message/reaction','message/pin',
  'chat/forward','chat/forward-targets','chat/target','mentions/target','mentions/read','activity/notifications','activity/notices',
  'chat-file','chat-file-message','voice-note','voice-message','video-note','video-message']);
const withoutSeed=new Set(['support/diagnostics','support/diagnostics/profile','topic/common-archive','chat/search','chat/message-info',...expenseRoutes,...supportRoutes,'warehouses','schedule/source','notebook','direct/scheduled','direct/scheduled/cancel','recipes','recipes/edit','recipes/drive','recipes/connect','recipes/refresh','security/alerts','security/read','activity','activity/notifications','activity/notices','mentions/read','push/config','push/device','push/test','schedule/published','schedule/check','schedule/extra-hours','achievements','achievements/award','achievements/start','staff/applications','staff/application-edit','staff/decision','mobile/home','poker','chat-file','chat-file-message','voice-note','voice-message','video-note','video-message','avatar','avatar/profile','avatar/group','stickers','sticker','sticker/remove']);
const staffActions=new Set(['direct','message','message/edit','message/delete','message/reaction','chat/forward','chat-file-message','voice-message','video-message','done','task/comments']);

async function snapshotResponse(request,pageScope,data){
  // The exact page includes current names, pins, mute state and receipts. Recheck
  // membership and load those fields before honouring a validator.
  const body=JSON.stringify(data);
  const tag='"'+await sha256(JSON.stringify(pageScope)+'\n'+body)+'"';
  const headers={...jsonHeaders,'ETag':tag,'Content-Type':'application/json'};
  const cached=request.headers.get('If-None-Match')?.split(',').some(value=>value.trim()==='*'||value.trim().replace(/^W\//,'')===tag);
  if(cached)return new Response(null,{status:304,headers:{...headers,Vary:'Accept-Encoding'}});
  return compressRead(request,new Response(body,{headers}));
}

export async function handleApi(req,env,ctx,assets){
  env=mediaEnvironment(env);
  const url=new URL(req.url),action=url.pathname.slice(5);
  let actingStaff;
  try{
    if(action==='schedule/import')return await scheduleImport(req,env);
    if(action==='push/android/app')return await androidPushApp(req,env);
    if(action==='auth/workplaces'){
      check(req.method==='GET','Метод недоступен.',405);
      return json({workplaces:await workplaceOptions(env.DB,url.searchParams.get('format')),internalWorkplaces});
    }
    if(action==='auth/recover-code')return await recoverWithCode(req,env);
    if(['auth/login','auth/logout','auth/use-sites'].includes(action))return await localAuthEndpoint(req,env,action);
    if(['auth/apply','auth/recovery','auth/reset','auth/activate'].includes(action))return await emailPublicApi(req,env,ctx,action);
    if(action==='assistant/run'||action==='assistant/file'||action==='assistant/material-file')return await externalAssistant(req,env,ctx);
    if(req.headers.has('X-Okta-Token'))return await rejectStaffBotAccess(req,env,action);
    check(['GET','POST','PUT','HEAD'].includes(req.method),'Метод недоступен.',405);
    if(['POST','PUT'].includes(req.method)&&hasLocalSessionCookie(req)){
      const origin=req.headers.get('Origin');
      check(origin?origin===url.origin:req.headers.get('Sec-Fetch-Site')==='same-origin','Откройте приложение в своём браузере.',403);
    }
    if(req.method==='PUT'){
      check(['entry/upload','uploads/part'].includes(action),'Маршрут не найден.',404);
      const origin=req.headers.get('Origin');check(!origin||origin===url.origin,'Откройте приложение заново.',403);
      const viewer=await memberFor(req,env);requireStaff(viewer);actingStaff=viewer;requireFormat(viewer,req);if(action==='uploads/part')return json(await uploadPart(req,env,viewer,url.searchParams.get('session'),url.searchParams.get('index')));check(viewer.active_format==='brew','Раздел недоступен в выбранном формате.',403);return json(await uploadFile(req,env,viewer,url.searchParams.get('id')));
    }
    if(req.method==='POST'){
      const origin=req.headers.get('Origin');
      check(!origin||origin===url.origin,'Откройте приложение заново.',403);
      check(req.headers.get('Content-Type')?.split(';')[0]===(action==='direct-file/provide'?'application/octet-stream':['chat-file-message','voice-message','video-message','support','support/edit','avatar','sticker'].includes(action)||action==='support/feedback'&&url.searchParams.get('media')==='1'?'multipart/form-data':'application/json'),'Ожидаются данные формы.',415);
    }
    const needsSeed=action!=='owner-ai'&&action!=='push/android'&&!withoutSeed.has(action)&&!action.startsWith('account/')&&!action.startsWith('uploads/');
    const archiveAction=action==='topic/common-archive';
    if(archiveAction)check(archiveOrigin(req,env)&&hasLocalSessionCookie(req),'Доступно только владельцу.',403);
    const {workspace_seeded:seeded,...v}=await memberFor(req,env,needsSeed,{verifiedOwnerOnly:archiveAction}),db=env.DB;
    v.personal_owner=personalOwner(v,env);
    if(action==='state'&&v.personal_owner&&v.auth_method==='email'&&archiveOrigin(req,env))v.can_remove_common_archive=true;
    if(['manager','kitchenChef','barChef','sousChef'].includes(v.role)&&['state','account/owner-directory','account/staff-profile','account/profile-extras','payroll'].includes(action))Object.assign(v,await staffGrants(db,v));
    if(action==='owner-ai')return await ownerAI(req,env,v);
    if(v.staff_access)actingStaff=v;
    if(action==='account/recovery-code')return await issuePersonalRecoveryCode(req,env,v);
    if(action==='account/password')return await changePassword(req,env,v);
    if(action==='account/delete'||action==='account/restore')return await removeAccount(req,env,ctx,v,action==='account/restore');
    if(action==='account/contact-directory'){
      check(req.method==='GET','Метод недоступен.',405);requireStaff(v);requireFormat(v,req);return json(await staffContactDirectory(db,v));
    }
    if(action==='account/contact'){
      v.region=pick(url.searchParams.get('region')||req.headers.get('X-Okta-Region')||'kmv',chatRegions);
      check(req.method==='GET','Метод недоступен.',405);requireStaff(v);requireFormat(v,req);
      return json(await staffContact(db,v,str(url.searchParams.get('id'),200),url.searchParams.get('topic_id')));
    }
    if(action==='account/phone'){
      requireStaff(v);requireFormat(v,req);
      if(req.method==='GET')return json(await staffContact(db,v,v.id));
      check(req.method==='POST','Метод недоступен.',405);
      const b=await req.json();check(typeof b.phone==='string'&&Object.keys(b).length===1,'Укажите телефон.');await phoneWrite(db,v.id,normalizeStaffPhone(b.phone)).run();return json({ok:true});
    }
    if(action==='account/profile-extras'){
      requireStaff(v);requireFormat(v,req);
      return json(req.method==='GET'?await profileExtras(db,v,url.searchParams.get('id')):await saveProfileExtras(db,v,await req.json()));
    }
    if(action==='account/archived-staff'){
      check(req.method==='GET','Метод недоступен.',405);requireStaff(v);requireFormat(v,req);
      return json(await archivedStaff(db,v));
    }
    if(action==='account/team'){
      check(req.method==='GET','Метод недоступен.',405);requireStaff(v);requireFormat(v,req);
      return json(await removalDirectory(env,v));
    }
    if(action==='mobile/home'){check(req.method==='GET','Метод недоступен.',405);return json(await mobileHome(db,v));}
    v.region=pick(url.searchParams.get('region')||req.headers.get('X-Okta-Region')||'kmv',chatRegions);
    if(!(req.method==='POST'&&['format/choose','staff/contact'].includes(action))&&action!=='state'){requireStaff(v);requireFormat(v,req);}
    if(action==='support/diagnostics/profile'){
      check(!url.search&&v.active_format==='brew'&&v.personal_owner&&v.auth_method==='email','Доступно только владельцу.',403);
      check(req.headers.get('X-Okta-Format')==='brew'&&req.headers.get('X-Okta-Account')===v.id,'Проверьте аккаунт.',409);
      return json(await diagnosticProfiles(db,await readAuthBody(req,128)));
    }
    if(action==='support/diagnostics'){
      check(!url.search&&v.active_format==='brew','Раздел недоступен.',403);
      if(req.method==='GET'){
        check(v.personal_owner,'Доступно только владельцу.',403);
        const descriptor=assets?.['/desk-version.json'];
        return json({...await ownerSummary(db),canIdentify:v.auth_method==='email',
          currentBuild:descriptor&&JSON.parse(descriptor.text).build});
      }
      check(req.headers.get('X-Okta-Format')==='brew'&&req.headers.get('X-Okta-Account')===v.id,'Рабочий формат изменился.',409);
      return json(await collectSections(db,await readAuthBody(req,1600),v.id,assets));
    }
    if(action.startsWith('uploads/')){
      if(req.method==='GET'&&action==='uploads/status')return json(await uploadStatus(env,v,url.searchParams.get('id')));
      check(req.method==='POST','Метод недоступен.',405);const input=await req.json();
      if(action==='uploads/begin')return json(await beginUpload(env,v,input));
      if(action==='uploads/finish')return json(await finishUpload(env,v,input.id,ctx));
      if(action==='uploads/cancel')return json(await cancelUpload(env,v,input.id));
      check(false,'Маршрут не найден.',404);
    }
    if(action.startsWith('direct-file/'))return await deviceTransfer(req,db,v,url);
    if(action==='storage/usage'){check(req.method==='GET','Метод недоступен.',405);return json(await storageUsage(db,v,{manual:true}));}
    if(action==='chat-file'||action==='invoice-download')check(canDownloadWorkFiles(v),'Скачивание файлов закрыто для вашей должности.',403);
    if(action==='calendar'||req.method==='POST'&&(staffActions.has(action)||action==='direct/scheduled')){
      check(canParticipate(v)||['direct','message'].includes(action)&&canDirectText(v),'Для вашей должности доступен только просмотр.',403);
    }
    if(v.active_format==='fest')check(sharedChatRoutes.has(action)||[...expenseRoutes,...supportRoutes,'recipes/drive','recipes/connect','recipes/refresh','notebook','poker','push/config','push/test','grants','state','activity','security/alerts','security/read','push/device','push/android','avatar','avatar/profile','avatar/group','stickers','sticker','sticker/remove','format/choose','format/switch','account/workplace','account/staff-profile','account/owner-directory','role/profile','role/archive','staff/applications','staff/application-edit','staff/decision','staff/contact'].includes(action)||action.startsWith('letters/')||action.startsWith('grants/')||action.startsWith('staff/email-'),'Раздел недоступен в выбранном формате.',403);
    if(archiveAction)return json(await commonArchive(req,env,v));
    if(action==='support'){
      if(req.method==='GET')return json(await listReports(db,v,Object.fromEntries(url.searchParams)));
      check(req.method==='POST','Метод недоступен.',405);
      return json(await createReport(req,env,v));
    }
    if(action==='support/feedback'&&url.searchParams.get('media')==='1'){
      check(req.method==='POST','Метод недоступен.',405);
      return json(await saveReportBundle(req,env,v,true,true));
    }
    if(action==='support/edit'){
      check(req.method==='POST','Метод недоступен.',405);
      return json(await editReport(req,env,v));
    }
    if(action==='avatar'){
      check(req.method==='POST','Метод недоступен.',405);
      return json(await saveAvatar(req,env,v));
    }
    if(action==='stickers'){
      check(req.method==='GET','Метод недоступен.',405);
      return json(await listCustomStickers(db,v));
    }
    if(action==='sticker'){
      if(req.method==='POST')return json(await saveCustomSticker(req,env,v));
      check(['GET','HEAD'].includes(req.method),'Метод недоступен.',405);
      return await serveCustomSticker(env,v,url.searchParams,req.method==='HEAD');
    }
    if(action==='avatar/profile'||action==='avatar/group'){
      check(['GET','HEAD'].includes(req.method),'Метод недоступен.',405);
      return await serveAvatar(env,v,action.slice(7),url.searchParams.get('id'),req.method==='HEAD',url.searchParams.get('chat')==='1');
    }
    if(action==='support/attachment'){
      check(['GET','HEAD'].includes(req.method),'Метод недоступен.',405);
      return await reportAttachment(req,env,v,url.searchParams.get('id'),url.searchParams.get('file'));
    }
    if(action==='support/image'){
      check(['GET','HEAD'].includes(req.method),'Метод недоступен.',405);
      return await reportImage(env,v,url.searchParams.get('id'),req.method==='HEAD');
    }
    if(action==='expenses/suggestion'&&req.method==='POST')return json(await expenseSuggestion(db,v,await req.json()));
    if(expenseRoutes.includes(action) && !(action==='expenses' && req.method==='POST')){
      check(req.method==='GET','Метод недоступен.',405);
      if(action==='expenses/ledger')return json(await expenseLedger(db,v,url.searchParams));
      if(action==='expenses/people')return json(await expensePeople(db,v,url.searchParams.get('q')));
      return json(await expenseIndex(db,v));
    }
    if(action==='notebook'&&req.method!=='POST'){
      check(req.method==='GET','Метод недоступен.',405);return json(await listNotes(db,v,url.searchParams));
    }
    if(action==='chat-file'){
      check(['GET','HEAD'].includes(req.method),'Метод недоступен.',405);
      return await downloadChatFile(req,env,v,url.searchParams.get('message'),url.searchParams.get('view')==='1');
    }
    if(action==='voice-note'||action==='video-note'){
      check(['GET','HEAD'].includes(req.method),'Метод недоступен.',405);
      return await playVoiceNote(req,env,v,url.searchParams.get('message'),action==='video-note');
    }
    if(['chat-file-message','voice-message','video-message'].includes(action)){
      check(req.method==='POST','Метод недоступен.',405);
      const send=action==='voice-message'?sendVoiceNote:action==='video-message'?sendVideoNote:chatFileMessage;
      const {deliver,...result}=await send(req,env,v,url.searchParams.get('topic'));
      if(deliver)await queueChatPush(env,url.origin,result.seq,ctx);
      return json(result);
    }
    if(action==='poker')return await pokerService(req,env,v);
    const sharedChatState=action==='state'&&url.searchParams.get('chat')==='1';
    if(v.staff_access&&needsSeed&&!seeded&&(v.active_format==='brew'||sharedChatState||sharedChatRoutes.has(action)))await seed(db);
    if(v.active_format==='brew'&&v.staff_access){
      if(action.startsWith('invoice-')||action==='entries'||['entry/begin','entry/remove','entry/restore','entry/publish'].includes(action))v.locations=await invoiceLocationsFor(db,v.active_format);
      if(['writeoffs','writeoffs/edit','writeoffs/remove'].includes(action)||action==='work-materials')v.locations=await locationsFor(db,v.active_format,['writeoffs','writeoffs/edit','writeoffs/remove'].includes(action));
    }
    if(req.method==='POST'){
      check(Number(req.headers.get('Content-Length')??0)<1950000,'Файл слишком большой.',413);
      const raw=await req.text();check(raw.length<1950000,'Файл слишком большой.',413);
      let b;try{b=JSON.parse(raw);}catch{throw new ApiError(400,'Не удалось прочитать форму.');}
      check(b&&typeof b==='object'&&!Array.isArray(b),'Проверьте форму.');
      if(action==='chat/forward'){
        const {deliver,...result}=await forwardMessage(env,v,b);
        if(deliver)await queueChatPush(env,url.origin,result.seq,ctx);
        return json(result);
      }
      if(action==='payroll')return json(await payrollReport(db,v,b.week,b));
      if(action==='payroll/rates')return json(await salaryRates(db,v,b.role,b));
      if(action==='payroll/matrix')return json(await payrollMatrix(db,v,b));
      if(action==='work-materials')return json(await workMaterials(db,v,url.searchParams,b));
      if(action==='warehouses')return json(await warehouseLinks(db,v,b));
      if(action==='schedule/extra-hours')return json(await scheduleExtraHours(db,v,b,true));
      if(action==='material/media')return json(await guideMedia(env,v,b.material,b,ctx));
      if(action==='material/remove')return json(await removeMaterial(db,v,b));
      if(action==='invoice-edit')return json(await changeJournal(db,v,journalId(b.id),'invoices','edit',b));
      if(action==='writeoffs')return json(await saveWriteoff(env,v,b,undefined,ctx));
      if(action==='writeoffs/edit')return json(await editWriteoff(env,v,b));
      if(action==='writeoffs/remove')return json(await removeWriteoff(env,v,b));
      if(action==='expenses')return json(await writeExpense(db,v,b));
      if(action==='direct/hide')return json(await hideDirect(db,v,b));
      if(action==='topic/preference')return json(await setTopicPreference(db,v,b));
      if(action==='topic/archive-news')return json(await archiveNewsTopic(db,v,b));
      if(action==='topic/remove')return json(await removeTopic(env,v,b,ctx));
      if(action==='sticker/remove')return json(await removeCustomSticker(db,v,b));
      if(action==='support/feedback')return json(await reportFeedback(db,v,b));
      if(action==='support/update')return json(await updateReport(db,v,b));
      if(action==='support/messages')return json(await reportMessages(db,v,b,true));
      if(action==='notebook')return json(await writeNote(db,v,b));
      if(action==='direct/scheduled')return json(await scheduleDirect(db,v,b));
      if(action==='direct/scheduled/cancel')return json(await cancelDirect(db,v,b));
      if(action==='home-materials')return json(await saveHomeMaterial(db,v,b));
      if(action==='security/read')return json(await readSecurityAlerts(db,v,b));
      if(action==='account/staff-profile')return json(await saveOwnerProfile(env,v,b));
      if(action==='account/workplace')return json(await saveWorkplace(db,v,b));
      if(action==='format/choose'||action==='format/switch'){
        const {createdApplication,...result}=await chooseFormat(db,v,b,action==='format/choose');
        if(createdApplication)await queueApplicationPush(env,url.origin,ctx);
        return json(result);
      }
      if(action==='staff/contact'){requireFormat(v,req);return json(await contactOwner(db,v,b));}
      if(action==='staff/application-edit')return json(await editApplication(db,v,b));
      if(action==='staff/decision'||action==='staff/email-decision')return json(await decideApplication(db,v,b,action==='staff/email-decision'));
      if(['staff/email-self','staff/email-link','staff/email-dismiss'].includes(action))return json(await emailStaffApi(req,env,ctx,v,action,b));
      if(action==='chat/search')return json(await searchChat(db,v,url.searchParams));
    if(action==='chat/message-info')return json(await messageInfo(db,v,url.searchParams));
    if(action==='chat/participants')return json(await setRoomParticipant(db,v,b));
      if(action==='chat/moderation')return json(await setChatMute(db,v,b));
      if(action==='recipes/connect')return json(await connectDrive(env.BUCKET,v,b));
      if(action==='recipes/refresh')return json(await refreshDrive(env.BUCKET,v,b.slot));
      if(action==='recipes/edit')return json(await editRecipe(db,v,b));
      if(action==='message/unread')return json(await markUnread(db,v,b));
      if(action==='message/reaction')return json(await setReaction(db,v,b));
      if(action==='message/delete'){
        const thread=await requireTopic(db,b.topic_id,v);
        return json(await deleteChatMessage(env,v,thread,b,ctx));
      }
      if(action==='message/edit'){
        const {recipients,...result}=await mutate(action,b,db,v);
        if(recipients.length)await queueChatPush(env,url.origin,result.seq,ctx,recipients);
        return json(result);
      }
      if(action==='message'){
        const {deliver,...result}=await mutate(action,b,db,v);
        if(deliver)await queueChatPush(env,url.origin,result.seq,ctx);
        return json(result);
      }
      if(action==='schedule/source')return json(await domodedovoSource(db,v,b));
      if(action==='schedule/check'){
        requireScheduleReader(v);
        const manual=b.manual===true&&Object.keys(b).length===1;
        check(!url.search&&(manual||Object.keys(b).length===0),'Проверьте запрос обновления.');
        // Old tabs still check on mount and on visibility changes. Return only the saved revision.
        if(manual)check(scheduleRecipeArea(v)!=='none','Для вашей роли доступен просмотр опубликованных смен.',403);
        const result=manual?await refreshConfiguredSchedule(env):null;
        const {revision}=await projectionStatus(db);
        return json({day:cafeDay(),status:!manual?'saved':result.status===204?'ready':result.status===202?'checking':'unavailable',revision});
      }
      if(action==='schedule/save')return json(await saveSchedule(db,v,b));
      if(action==='achievements/award'||action==='achievements/start')return json(await changeAchievement(db,v,action,b));
      if(action==='activity/notices'){
        check(Array.isArray(b.events)&&b.events.length<=100,'Проверьте уведомления.');
        let badge;
        const keep=[],notices=[],allowPreview=b.preview!==false,deliveryMode=b.bindingMode==='delivery'&&!Object.hasOwn(b,'subscriptionProof'),proof=allowPreview?await boundPreviewDevice(db,v.id,b.subscriptionProof):null,deliveryProofs=allowPreview&&deliveryMode?await deliveryBindingProofs(db,v.id):[];
        for(const [index,event] of b.events.entries()){
          check(event&&typeof event==='object'&&typeof event.path==='string'&&event.path.length<=500,'Проверьте уведомление.');
          const previewVerified=allowPreview&&(await validPreviewBinding(env,v.id,proof,event)||(deliveryMode&&await validDeliveryBinding(env,v.id,deliveryProofs,event)));
          const notice=await renderAndroidNotice(db,{member_id:v.id,role:v.role,active_format:v.active_format,allowPreview:previewVerified},event,Date.now());
          if(previewVerified&&b.badge===true&&b.events.length===1)badge=await launcherBadge(db,v);
          if(notice){keep.push(index);notices.push({index,title:notice.title,body:notice.body,previewVerified});}
        }
        return json({keep,notices,...badge!==undefined&&{badge}});
      }
      if(action==='activity/notifications')return json(await reconcileChatNotifications(db,v,b));
      if(action==='push/device')return json(await pushDevice(db,v,b,env));
      if(action==='push/android')return json(await androidPushSettings(req,env,v,b));
      if(action==='push/test')return json(await testPushDevice(req,env,v,b));
      if(action==='read'||action==='mentions/read'){
        const result=action==='read'?await mutate(action,b,db,v):await readMention(db,v,b);
        await queueAndroidReadState(env,v.id,ctx);
        return json(result);
      }
      if(action==='venue')return json(await updateVenue(db,v,b));
      if(action.startsWith('letters/'))return json(await letters(action.slice(8),b,db,v));
      if(action==='task/comments'){
        const {seq,deliver}=await taskComments(db,v,b,true);
        if(deliver)await queueTaskCommentPush(env,url.origin,seq,ctx);
        return json({seq});
      }
      if(action==='entry/files-begin')return json(await beginLessonFiles(env,v,b));
      if(action==='entry/files-publish')return json(await publishLessonFiles(env,v,b));
      if(action.startsWith('entry/'))return json(await collectionChange(action.slice(6),b,env,v,ctx));
      if(action.startsWith('grants/'))return json(await changeGrant(action.slice(7),b,db,v,env.BUCKET));
      return json(await mutate(action,b,db,v));
    }
    if(action==='attachment'||action==='media-preview')return await staffAttachment(req,env,url.searchParams.get('id'),v,action==='media-preview');
    if(action==='file'||action==='material-preview')return await materialFile(req,env,url.searchParams.get('id'),v,action==='material-preview');
    check(req.method==='GET','Метод недоступен.',405);
    if(v.staff_access&&['thread','activity','direct/scheduled'].includes(action))await catchUpScheduled(env,url.origin,ctx);
    if(action==='direct/scheduled')return json(await scheduledList(db,v,url.searchParams.get('topic')));
    if(action==='topic/removal')return json(await removalInfo(db,v,url.searchParams.get('id')));
    if(action==='chat/target'&&url.searchParams.has('topic'))return json(await topicLinkTarget(db,v,url.searchParams));
    if(action==='mentions/target'||action==='chat/target')return json(await notificationTarget(db,v,Number(url.searchParams.get('seq')),action==='chat/target'));
    if(action==='home-materials')return json(await homeMaterials(db,v));
    if(action==='recipes/drive'&&url.searchParams.has('search'))return await compressRead(req,json(await driveSearch(env.BUCKET,v,url.searchParams,true)));
    if(action==='recipes/drive')return await compressRead(req,json(await driveCatalog(env.BUCKET,v,url.searchParams.get('zone'),url.searchParams.get('section'))));
    if(action==='recipes/connect'&&url.searchParams.has('version'))return await archivedSource(env.BUCKET,v,url.searchParams.get('version'));
    if(action==='recipes/connect')return json(await connectionInfo(env.BUCKET,v));
    if(action==='recipes'&&url.searchParams.has('search'))return json(await driveSearch(env.BUCKET,v,url.searchParams));
    if(action==='recipes')return json(await readRecipeCatalog(db,v,url.searchParams));
    if(action==='material')return json(await requireRow(db,'materials',url.searchParams.get('id'),v.active_format,'Материал не найден.'));
    if(action==='schedule/check'){
      requireScheduleReader(v);
      const job=await db.prepare('SELECT status,lease_until FROM schedule_refresh_job WHERE id=1').first();
      const status=job?.status==='running'&&job.lease_until>Date.now()?'checking':job?.status==='ready'?'ready':'unavailable';
      return json({status});
    }
    if(action==='material/media')return json(await guideMedia(env,v,url.searchParams.get('id')));
    if(action==='schedule/source')return json(await domodedovoSource(db,v));
    if(action==='schedule/published')return await compressRead(req,json(await publishedSchedule(db,v,Object.fromEntries(url.searchParams))));
    if(action==='schedule/extra-hours')return json(await scheduleExtraHours(db,v,Object.fromEntries(url.searchParams)));
    if(action==='schedule'){
      const options=Object.fromEntries(url.searchParams);
      const [schedule,publication]=await Promise.all([readSchedule(db,v,options),
        options.view==='week'&&options.model==='duration'?publishedSummary(db):undefined]);
      return json(publication===undefined?schedule:{...schedule,publication});
    }
    if(action==='account/staff-profile')return json(await ownerProfile(env,v,url.searchParams.get('id')));
    if(action==='account/owner-directory')return json(await ownerDirectory(env,v));
    if(action==='achievements')return json(await achievementPage(db,v,url.searchParams.get('member')));
    if(action==='staff/applications')return json(await staffApplications(db,v));
    if(action==='push/config')return json(pushConfig(env));
    if(action==='security/alerts')return json(await securityPage(db,v,url.searchParams.get('before')));
    if(action==='activity'){
      const allChat=url.searchParams.get('chat')==='all';
      const [mentions,launcherUnread,unreadLetters,unreadSecurity,dueNotes,storage]=await Promise.all([
        mentionFeed(db,v,url.searchParams.get('before'),allChat),
        allChat?null:launcherBadge(db,v),v.is_owner?countUnreadLetters(db).first('unread'):null,
        v.is_owner?countSecurityAlerts(db).first('unread'):null,
        isLeader(v)?dueNoteCount(db,v):null,v.is_owner?storageUsage(db,v):null
      ]);
      const feed={...mentions,launcher_unread:allChat?mentions.total:launcherUnread,device_requests:deliveryRequests(db,v.id),...(isLeader(v)?{due_notes:dueNotes}:{}),...(v.is_owner?{unread_letters:unreadLetters,unread_security:unreadSecurity,...(storage?.warning&&{storage_warning:true})}:{})};
      // Delivery offers must never enter the reusable feed. Recompute the entire
      // authorized response on each poll, including counters and preferences.
      if(req.method==='GET'&&url.search==='?chat=all'&&!feed.device_requests.length)
        return await snapshotResponse(req,['activity',v.id,v.active_format,v.region,url.search],feed);
      return await activityResponse(req,feed);
    }
    if(action==='letters/inbox')return json(await ownerInbox(db,v,url.searchParams.get('before')));
    if(action==='payroll')return json(await payrollReport(db,v,url.searchParams.get('week')));
    if(action==='payroll/rates')return json(await salaryRates(db,v,url.searchParams.get('role')));
    if(action==='payroll/matrix')return json(await payrollMatrix(db,v));
    if(action==='work-materials')return await compressRead(req,json(await workMaterials(db,v,url.searchParams)));
    if(action==='warehouses')return json(await warehouseLinks(db,v));
    if(action==='support/messages')return json(await reportMessages(db,v,Object.fromEntries(url.searchParams)));
    if(action==='writeoffs')return json(url.searchParams.get('view')==='folders'?await writeoffFolders(db,v):await listWriteoffs(db,v,url.searchParams));
    if(action==='invoice-folders')return json(await invoiceFolders(db,v));
    if(action==='invoice-archive')return json(await invoiceArchive(db,Object.fromEntries(url.searchParams),v));
    if(action==='invoice-download')return await downloadInvoices(env,Object.fromEntries(url.searchParams),v);
    if(action==='entries')return await compressRead(req,json(await collectionQuery(db,Object.fromEntries(url.searchParams),v)));
    if(action==='grants')return json(await listGrants(db,v));
    if(action==='state'){
      const day=url.searchParams.get('day')||cafeDay();check(validDay(day),'Неизвестная дата.');
      const alarmDay=url.searchParams.get('alarm_day');check(alarmDay===null||validDay(alarmDay),'Неизвестная дата напоминаний.');
      return await stateResponse(req,await state(env,v,day,v.region,url.searchParams.get('branch'),url.searchParams.get('tasks')==='venue',
        url.searchParams.get('task_id'),url.searchParams.get('home_pins')!=='0',alarmDay,url.searchParams.get('materials')==='cards',url.searchParams.get('home')==='1',sharedChatState,url.searchParams.get('compact')==='1'));
    }
    if(action==='news')return json(await newsPage(db,v.active_format,url.searchParams.get('before')));
    if(action==='chat/forward-targets')return json(await forwardTargets(db,v,Number(url.searchParams.get('source'))));
    if(action==='chat/search')return await compressRead(req,json(await searchChat(db,v,url.searchParams)));
    if(action==='chat/message-info')return json(await messageInfo(db,v,url.searchParams));
    if(action==='chat/participants')return json(await roomParticipants(db,v,url.searchParams.get('topic_id')));
    if(action==='chat/moderation')return json(await moderationRoster(db,v,url.searchParams.get('topic_id')));
    if(action==='thread'){
      const id=str(url.searchParams.get('id'),100);const topic=await requireTopic(db,id,v,true);
      const before=Number(url.searchParams.get('before')||Number.MAX_SAFE_INTEGER);check(Number.isSafeInteger(before)&&before>0,'Неверная страница.');
      const opening=url.searchParams.get('open')==='unread'&&!['before','around','history'].some(key=>url.searchParams.has(key))
        ?await firstUnread(db,v,topic):null;
      const around=opening?.first_unread??url.searchParams.get('around');
      const view=roomMessageView(topic);
      const archive=url.searchParams.get('history')==='shared';
      if(archive)check(topic.kind==='topic'&&topic.region==='both'&&topic.id!==announcementRoom,'Общий архив недоступен.',404);
      const direct=topic.kind==='direct';
      const voiceColumns=direct?",CASE WHEN video.id IS NOT NULL THEN json_object('mime',json_extract(video.body,'$.mime'),'duration_ms',json_extract(video.body,'$.duration_ms'),'size',COALESCE(f.size,clip_file.size)) END video_json,device.title device_name,device.body device_json,CASE WHEN n.message_seq IS NOT NULL THEN json_object('mime',n.mime,'size',n.size,'duration_ms',n.duration_ms) END AS voice_json":'';
      const scope=" FROM messages m JOIN members p ON p.id=m.author LEFT JOIN chat_files f ON f.message_seq=m.seq "+replyJoin+(direct?'':forwardJoin)
        +(direct?"LEFT JOIN direct_voice_notes n ON n.message_seq=m.seq LEFT JOIN board_entries video ON video.id='direct-video:'||m.token AND video.kind='direct-video' LEFT JOIN board_uploads clip_file ON clip_file.entry_id=video.id AND clip_file.position=0 LEFT JOIN board_entries device ON device.id='device-file:'||m.token AND device.kind='device-file' ":'')+"WHERE m.topic_id=? AND "+(archive?"m.region='both'":cityMessage())+view.filter;
      const select="SELECT m.*,p.name,p.role,"+avatarField('p.id')+" avatar_version,f.name AS file_name,f.size AS file_size,COALESCE((SELECT MAX(CAST(substr(s.id,15+length(m.seq)) AS INTEGER)) FROM settings s WHERE s.id>='message-edit/'||m.seq||'/' AND s.id<'message-edit/'||m.seq||'0'),0) edited_at"+voiceColumns+replyColumns+(direct?'':",fw.id IS NOT NULL AS forwarded,NULLIF(fw.title,'') AS forwarded_photo")+scope;
      const args=archive?[view.id]:[view.id,topic.region,v.region];
      const after=Number(url.searchParams.get('after')||0);
      check(Number.isSafeInteger(after)&&after>=0&&(!after||around===null&&!archive&&!opening&&!url.searchParams.has('before')),'Неверная страница.');
      const pages=[];
      if(after)pages.push(db.prepare(select+' AND m.seq>=? ORDER BY m.seq LIMIT 52').bind(...args,after));
      else if(around!==null){
        const seq=Number(around);check(Number.isSafeInteger(seq)&&seq>0,'Неизвестное сообщение.');
        pages.push(db.prepare(select+' AND m.seq<=? ORDER BY m.seq DESC LIMIT 26').bind(...args,seq),
          db.prepare(select+' AND m.seq>? ORDER BY m.seq LIMIT 26').bind(...args,seq));
      }else pages.push(db.prepare(select+' AND m.seq<? ORDER BY m.seq DESC LIMIT 51').bind(...args,before));
      const botScope=topic.id!==commonChatId&&(topic.kind==='lead'||topic.kind==='topic'&&!topic.department_access);
      const extras=direct?[]:[
        activeMuteStatement(db,v.id,topic,v.region),
        ...(botScope?[roomBots(db,v.active_format,topic.id)]:[]),
        db.prepare('SELECT region,MAX(through_seq) AS seq FROM regional_reads WHERE topic_id=? AND member_id<>? GROUP BY region').bind(view.id,v.id)
      ];
      const [pin,...results]=await db.batch([threadPinStatement(db,topic,v.region),...pages,...extras]);
      const pinned=pin.results[0]||null;
      if(pinned&&v.active_format==='fest'){pinned.material_id=null;pinned.material_title=null;}
      // The unmarked latest page and a fully read opening are identical.
      // Real unread boundaries and anchors still have their own validator.
      const tail=!after&&around===null&&!archive&&before===Number.MAX_SAFE_INTEGER;
      const header={...(opening||(tail?{first_unread:null,marker:null}:null)),pinned,read_through:topic.read_through,...(direct&&{peer_read_through:topic.peer_read_through}),
        ...(['topic','department','lead'].includes(topic.kind)&&{participant_count:await roomParticipantCount(db,v,topic.id)}),
        moderation:{...(botScope&&results[pages.length+1].results.length>0&&{bot_reader:true,bots:results[pages.length+1].results}),can_manage:v.active_format==='brew'&&canModerateTopic(v,topic),self:direct?null:results[pages.length].results[0]||null}};
      const others=direct?{}:Object.fromEntries(results.at(-1).results.map(row=>[row.region,row.seq]));
      const shared=Math.max(others.kmv||0,others.domodedovo||0);
      function pageRows(result){
        if(direct)return result.results.map(({voice_json,video_json,device_json,device_name,...row})=>({...row,...video_json&&{video_note:JSON.parse(video_json)},...voice_json&&{voice_note:JSON.parse(voice_json)},...device_json&&{device_file:{name:device_name,...JSON.parse(device_json)}}}));
        return result.results.map(({forwarded,...row})=>{
          if(forwarded)row.forwarded=true;
          if(!row.forwarded_photo)delete row.forwarded_photo;
          if(row.author!==v.id)return row;
          const regional=topic.region==='both'?row.region:topic.region;
          const scope=topic.kind==='lead'?'global':regional;
          let through=scope==='both'?shared:others[scope]||0;
          // The broadcast composer and the announcement room show the same message.
          if(row.lead_broadcast)through=Math.max(through,others.global||0,row.region==='both'?shared:others[row.region]||0);
          return {...row,read_by_other:row.seq<=through};
        });
      }
      const pageScope=[v.id,v.active_format,v.region,topic.id,before,around,archive,Boolean(opening&&!tail),after];
      const hydrate=async rows=>{
        const messages=pageRows(rows);
        if(v.active_format==='fest')messages.forEach(message=>{message.material_id=null;});
        return withReactions(db,v,await projectCustomStickers(db,await withChatAlbums(db,messages)),topic.workspace);
      };
      const rows=await hydrate(results[0]);
      if(after)return await snapshotResponse(req,pageScope,{...header,messages:rows.slice(0,51),more:true,more_after:rows.length>51});
      if(around!==null){
        if(opening&&rows[0]?.seq!==around){
          // The message disappeared between finding the boundary and loading it.
          const fallback=await hydrate(await db.prepare(select+' AND m.seq<? ORDER BY m.seq DESC LIMIT 51').bind(...args,before).all());
          return await snapshotResponse(req,pageScope,{...header,first_unread:null,marker:null,messages:fallback.slice(0,50).reverse(),more:fallback.length>50});
        }
        if(rows[0]?.seq!==Number(around)&&!archive&&topic.kind==='topic'&&topic.region==='both'&&id!==announcementRoom){
          const historic=await db.prepare("SELECT seq FROM messages WHERE seq=? AND topic_id=? AND region='both'").bind(Number(around),view.id).first();
          if(historic)return await snapshotResponse(req,pageScope,{...header,messages:[],more:false,archive_anchor:historic.seq});
        }
        check(rows[0]?.seq===Number(around),'Сообщение не найдено в этой теме.',404);
        return await snapshotResponse(req,pageScope,{...header,messages:[...rows.slice(0,25).reverse(),...(await hydrate(results[1])).slice(0,25)],more:rows.length>25,...opening&&{more_after:results[1].results.length>25}});
      }
      return await snapshotResponse(req,pageScope,{...header,messages:rows.slice(0,50).reverse(),more:rows.length>50});
    }
    if(action==='document-page')return await documentPage(env,v,url.searchParams);
    if(action==='task/comments')return json(await taskComments(db,v,Object.fromEntries(url.searchParams)));
    if(action==='calendar'){
      const t=await requireRow(db,'tasks',url.searchParams.get('id'),v.active_format);check(inScope(t,v),'Задача недоступна.',403);
      let day=url.searchParams.get('day')||cafeDay();check(validDay(day),'Проверьте дату.');
      if(t.repeat_mode==='once')day=t.start_date;
      else {if(day<t.start_date)day=t.start_date;for(let i=0;i<7&&!onDay(t,day);i++)day=dayDelta(day,1);}
      return new Response(calendarFile(t,day,url.origin),{headers:{'Content-Type':'text/calendar; charset=utf-8','Content-Disposition':'attachment; filename="okta-desk.ics"','Cache-Control':'no-store'}});
    }
    throw new ApiError(404,'Раздел не найден.');
  } catch(e){
    const kind=actingStaff&&deniedChange(req.method,action,e);
    if(kind)await recordDenied(env.DB,'staff',actingStaff.id,actingStaff.active_format,kind);
    if(!(e instanceof ApiError)||e.status>=500){
      if(!(e instanceof ApiError))console.error('Team API failed',e instanceof TypeError?'TypeError':'internal');
      const record=serverFailure(env.DB,actingStaff,action,req.method,e,assets).catch(()=>{});
      if(ctx?.waitUntil)ctx.waitUntil(record);else await record;
    }
    return json({error:e instanceof ApiError?e.message:'Не удалось загрузить данные кофейни. Попробуйте ещё раз.',
      ...(e instanceof ApiError&&e.code==='schedule_cancelled'&&{code:e.code}),...(e instanceof ApiError&&e.code==='unsupported_file_structure'&&{code:e.code,...Number.isInteger(e.fileIndex)&&e.fileIndex>=0&&e.fileIndex<10&&{fileIndex:e.fileIndex}})},e instanceof ApiError?e.status:500);
  }
}
