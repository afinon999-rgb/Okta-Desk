import './webview-compat.js';
import {stagedAppleList} from './apple-chat-back.js';
import {resetPushContext} from './account-device.js';
import {finishStartupRecovery,loadShellStyle,watchStartupRecovery} from './startup-recovery.js';
import {clearLaunchChoice,confirmLaunchNavigation,forgetLaunchNavigation,initializeLaunchNavigation,installedApple,launchLocation,waitForLaunchNavigation,updateLaunchNavigation} from './launch-navigation.js';
import {onReadRecovery,transientReadError} from './read-recovery.js';
import {apiWithTimeout} from './api.js';
import {StaffPhoneEditor} from './staff-phone-editor.jsx';
import {useNavigationViewport} from './navigation-viewport.js';
import {useAndroidPush,AndroidPushOffer} from './android-push.jsx';
import {isMobileWebView,initializeMobileSettings,mobileSaveState} from './mobile-settings.js';
import {hasUnsentMobileDraft} from './drafts.js';
import {updateGuard} from './web-update.js';
import {watchSectionSwipes} from './section-swipes.js';
import {watchZoomPrevention} from './zoom-prevention.js';
import {trustedTabCode} from './android-client.js';
import {chatUnread} from './chat-unread.js';
import {InstallOptions,AndroidPackageUpdate,useAndroidPackage} from './install-options.jsx';
import React,{useCallback,useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import { LayoutDashboard, MessagesSquare, BookOpen, Bell, Users, Plus, CalendarDays, Settings2, Clock3, X, FilePlus2, BellPlus, NotebookPen, Check, TriangleAlert, BellRing, LoaderCircle, ListChecks, CheckCheck, CircleHelp, Grid2x2, GraduationCap, ClipboardMinus, ReceiptText, Bot, MapPin, UserRoundPlus, Mail, MailPlus, Layers, Award, Club, ChevronLeft, Wallet, HardDrive, BriefcaseBusiness, WineOff, Banknote, Warehouse, BotMessageSquare } from 'lucide-react';
import { cafeDay,titleDay,onDay,plural } from '../shared.js';
import { api,setClientWorkspace,Area,Avatar,Dialog,Empty,FormError,IconButton,MenuChoice } from './ui.jsx';
// Keep the shared stylesheet order while loading staff views on demand.
import './news.css';
import './overview-materials.css';
import {canCreateReport} from '../support.js';
import {canDo,canEditMaterials,canManageTeam,canManageProfiles,isLeader,canReadStaffSchedule,materialAreas,recipeDepartment} from '../roles.js';
import {canRemoveMember} from '../account-rights.js';
import {deferredPage,PageContent} from './deferred-page.jsx';
import pokerStyle from './poker.css?stylesheet';
import awardsStyle from './achievements.css?stylesheet';
import recipeStyle from './recipe-catalog.css?stylesheet';
import scheduleStyle from './schedule.css?stylesheet';
import { allTopics, topicEmoji, filterTopics } from '../topics.js';
import { useAlarms,AlarmSettings } from './alarms.jsx';
import { goto,subscribeRoute,gotoTasks,gotoRecipes,gotoMaterialLibrary, installChatNoticeNavigation, openChatNotice, parseRoute, previousRoute, replaceRoute, currentChatRegion, returnFromDetail, materialReturnLabel } from './navigation.js';
import {MailButton,useMyLetters} from './letter-access.jsx';
import {useMentionPush,MentionPushSetting} from './mention-push.jsx';
import {ChatPushOffer} from './chat-push-offer.jsx';
import {useTaskVenue,atVenue,VenuePicker} from './task-venues.jsx';
import {watchNetworkChange,pollWhileVisible,refreshRequests,shareSnapshot} from './refresh.js';
import {useChatSound} from './chat-sound.js';
import {activityBreakdown,useActivity,MentionBanner,MentionInbox} from './activity.jsx';
import { FormatChoice,FormatLabel,FestHome,ApprovalStatus } from './workspaces.jsx';
import { formats,branchLabel } from '../collections.js';
import {EmailEntry} from './email-entry.jsx';
import {androidNoticeEntry} from './email-session.js';
import {AndroidNoticePage} from './android-notice-page.jsx';
import {UpdateNotice} from './update-notice.jsx';
import {AccountActions,AccountIdentity,FestDirectory,ProfileButton,ProfilePhoto,RemoveAccount} from './account-controls.jsx';
import './style.css';
import './choice-field.css';
import './controls.css';
import './board.css';
import './workspace.css';
import './dual-screen.css';
import './interactions.css';
import chatStyle from './conversation.css?stylesheet';
const launchGuard=installedApple(window)?updateGuard(document):null;
const hasLaunchDraft=()=>launchGuard?.editing();
const navigationPage=(key,viewer)=>key==='tasks'&&isLeader(viewer)?'notebook':key==='materials'&&canReadStaffSchedule(viewer)?'schedule':key;
const allMaterials={area:'*',query:''};
const loadViews=()=>import('./views.jsx');
const Overview=deferredPage(loadViews,null,'Overview',undefined,{retryVisible:true});
const Materials=deferredPage(loadViews,null,'Materials');
const MaterialDetail=deferredPage(loadViews,null,'MaterialDetail');
const Tasks=deferredPage(loadViews,null,'Tasks');
const TaskDetail=deferredPage(loadViews,null,'TaskDetail');
const Chats=deferredPage(()=>import('./chat.jsx'),chatStyle,'Chats',undefined,{retryVisible:true});
const SecurityAlerts=deferredPage(()=>import('./security-alerts.jsx'),null,'SecurityAlerts');
const Letters=deferredPage(()=>import('./letters.jsx'),null,'Letters');
const Coffeehouses=deferredPage(()=>import('./coffeehouses.jsx'),null,'Coffeehouses');
const loadForms=()=>import('./forms.jsx');
const TopicForm=deferredPage(loadForms,null,'TopicForm');
const MaterialForm=deferredPage(loadForms,null,'MaterialForm');
const TaskForm=deferredPage(loadForms,null,'TaskForm');
const ProfileForm=deferredPage(loadForms,null,'ProfileForm');
const OwnerProfile=deferredPage(()=>import('./owner-profile.jsx'),null,'OwnerProfile');
import staffDeskStyle from './staff-desk.css?stylesheet';
import expensesStyle from './expenses.css?stylesheet';
const Expenses=deferredPage(()=>import('./expenses.jsx'),expensesStyle,'default',undefined,{area:'expenses'});
const OwnerAI=deferredPage(()=>import('./owner-ai.jsx'),staffDeskStyle,'default',undefined,{area:'OwnerAI'});
const StaffDesk=deferredPage(()=>import('./staff-desk.jsx'),staffDeskStyle,'default',undefined,{area:'StaffDesk'});
const Poker=deferredPage(()=>import('./poker.jsx'),pokerStyle,'default',undefined,{area:'Poker'});
const RecipeCatalog=deferredPage(()=>import('./recipe-catalog.jsx'),recipeStyle,'default',undefined,{area:'recipes'});
const StaffSchedule=deferredPage(()=>import('./schedule.jsx'),scheduleStyle,'default',undefined,{area:'schedule'});
const Achievements=deferredPage(()=>import('./achievements.jsx'),awardsStyle,'default',undefined,{area:'achievements'});
const EmailLoginSettings=deferredPage(()=>import('./mail-delivery.jsx'),null,'EmailLoginSettings');
const StorageUsage=deferredPage(()=>import('./storage-usage.jsx'),null,'default',undefined,{area:'storage/usage'});
const FestTeamSettings=deferredPage(()=>import('./role-settings.jsx'),null,'FestTeamSettings');
const TeamSettings=deferredPage(()=>import('./role-settings.jsx'),null,'TeamSettings');
const CollectionsPage=deferredPage(()=>import('./collections.jsx'),null,'CollectionsPage');
const Payroll=deferredPage(()=>import('./payroll.jsx'),null,'default',undefined,{area:'payroll'});
const WorkMaterials=deferredPage(()=>import('./work-materials.jsx'),null,'default',undefined,{area:'work-materials'});
const Warehouses=deferredPage(()=>import('./warehouses.jsx'),null,'default',undefined,{area:'warehouses'});
const Writeoffs=deferredPage(()=>import('./writeoffs.jsx'),null,'default',undefined,{area:'writeoffs'});
const InvoiceArchive=deferredPage(()=>import('./invoices.jsx'),null,'InvoiceArchive');
const Assistants=deferredPage(()=>import('./assistants.jsx'),null,'Assistants');
const pages={
 'owner-ai':{name:'Команда ИИ',icon:BotMessageSquare,detail:'Личные поручения команде'},
 achievements:{name:'Достижения',icon:Award,detail:'Награды за вклад в команду и стаж'},
 support:{name:'Сообщить о проблеме',icon:CircleHelp,detail:'Обращения и ответы специалиста'},
 notebook:{name:'Мои записи',icon:NotebookPen},
 expenses:{name:'Мои расходы',icon:Wallet,detail:'Личный и совместный бюджет'},
 poker:{name:'Покер',icon:Club,detail:'Техасский холдем с коллегами'},
 overview:{name:'Главная',mobile:'Главная',icon:LayoutDashboard},
 topics:{name:'Чат',mobile:'Чат',icon:MessagesSquare},
 recipes:{name:'Техкарты',icon:BookOpen},
 materials:{name:'Материалы',mobile:'Материалы',icon:BookOpen},
 tasks:{name:'Дневник',mobile:'Дневник',icon:ListChecks},
 team:{name:'Сотрудники',mobile:'Команда',icon:Users},
 addresses:{name:'Адреса и телефоны',icon:MapPin,detail:'Контакты кофеен и карты'},
 more:{name:'Разделы',mobile:'Разделы',icon:Grid2x2},
 schedule:{name:'График смен',mobile:'График',icon:CalendarDays},
 training:{name:'Обучение',mobile:'Обучение',icon:GraduationCap,detail:'Уроки кухни и бара'},
 duties:{name:'Должностные',icon:BriefcaseBusiness},breakage:{name:'Бой посуды',icon:WineOff},payroll:{name:'ЗП',icon:Banknote,detail:'Смены и начисления за неделю'},
 warehouses:{name:'Склад',icon:Warehouse,detail:'Таблицы учёта по складам'},
 writeoffs:{name:'Списания',icon:ClipboardMinus,detail:'Продукты и количество по точкам'},
 invoices:{name:'Накладные',mobile:'Накладные',icon:ReceiptText,detail:'Документы по точкам и складам'},
 settings:{name:'Настройки',mobile:'Настройки',icon:Settings2,detail:'Профиль и напоминания'},
 assistants:{name:'Боты и токены',icon:Bot}
};
const primaryPages=['overview','topics','materials','tasks','more'];
const shortcuts=['invoices','writeoffs'];
const extraPages=[...shortcuts,'warehouses','payroll','addresses','achievements','poker','support','owner-ai','team','settings'];
function MaterialTabs({viewer,active='materials'}){
 const hasLibrary=materialAreas(viewer,'recipes').length||materialAreas(viewer,'training').length;
 const tabs=[...(hasLibrary?[['materials','ТК и Обучение',BookOpen]]:[]),['documents','Инструкции и чек-листы',ListChecks],
   ...(canReadStaffSchedule(viewer)?[['schedule','График смен',CalendarDays]]:[]),['duties','Должностные',BriefcaseBusiness],['breakage','Бой посуды',WineOff]];
 return <nav className="material-tabs ops-material-tabs" data-swipe-tabs aria-label="Разделы материалов">
   {tabs.map(([id,label,Icon])=><button key={id} aria-current={id===active?'page':undefined} onClick={()=>id==='documents'?gotoMaterialLibrary('guide'):goto(id)}><Icon size={17} aria-hidden="true"/>{label}</button>)}
 </nav>;
}
function LearningTabs({viewer,active}){
 const choices=[['materials','recipes','Техкарты',BookOpen],['training','training','Обучение',GraduationCap]].filter(([,kind])=>materialAreas(viewer,kind).length);
 if(choices.length<2)return choices[0]?.[0]==='training'?<h2>Обучение</h2>:null;
 return <div className="filters learning-tabs" data-swipe-tabs role="group" aria-label="ТК и Обучение">{choices.map(([id,,name,Icon])=>
   <button type="button" key={id} aria-pressed={active===id} className={active===id?'selected':''} onClick={()=>goto(id)}><Icon size={16} aria-hidden="true"/>{name}</button>)}</div>;
}
function TaskTabs({active,viewer,hasExpenses}){
 const tabs=[...(isLeader(viewer)?[['notebook','Мои записи',NotebookPen]]:[]),
   ...(viewer.active_format==='brew'?[['tasks','Задачи смены',CheckCheck]]:[]),...(hasExpenses?[['expenses','Мои расходы',Wallet]]:[])];
 return <nav className="material-tabs desk-task-tabs" data-swipe-tabs aria-label="Разделы дневника">
   {tabs.map(([id,label,Icon])=><button type="button" key={id} aria-current={active===id?'page':undefined} onClick={()=>goto(id)}><Icon size={17} aria-hidden="true"/>{label}</button>)}
 </nav>;
}
function WorkspaceLinks({compact=false,viewer}){
 const keys=compact?shortcuts:extraPages.filter(key=>(key!=='support'||canCreateReport(viewer))&&(key!=='owner-ai'||viewer.personal_owner)&&(key!=='payroll'||isLeader(viewer)||viewer.payroll_grant)&&(key!=='warehouses'||viewer.active_format==='brew'));
 return <nav className={compact?'workspace-shortcuts':'workspace-links'} aria-label={compact?'Разделы смены':'Рабочие разделы'}>
   {keys.map(key=>{const page=pages[key];return <button key={key} onClick={()=>goto(key)}><span className="work-link-icon"><page.icon size={compact?19:22}/></span>
     <span><strong>{page.name}</strong>{!compact&&<small>{page.detail}</small>}</span></button>;})}
 </nav>;
}
function Brand() {
  return <button className="board-wordmark" onClick={()=>goto('overview')} aria-label="Okta-Desk · Главная">Okta-Desk</button>;
}
function showSessionCheck(visible,error=false){
 const gate=document.getElementById('session-check');
 if(!gate)return;
 document.getElementById('root').hidden=visible;gate.hidden=!visible;gate.inert=!visible;
 document.dispatchEvent(new Event('desk-session-check'));
 gate.classList.toggle('has-error',error);
 gate.querySelector('[role=status]').textContent=error?'Не удалось проверить вход. Проверьте подключение к интернету.':'Проверяем вход…';
 gate.querySelector('[data-launch-retry]').hidden=!error;
 updateLaunchNavigation(visible&&(!gate.dataset.launchAllowed||!hasLaunchDraft()),error);
}
document.documentElement.dataset.entryStarted='true';
// Keep the launch context across email sign-in redirects in the same task.
trustedTabCode();
installChatNoticeNavigation();
const initialChatReturn=stagedAppleList();
function App({onUnauthorized,onSignedOut,openAccountForm,expectedMember}){
 const navigationRef=useNavigationViewport();
 React.useLayoutEffect(()=>{
   initializeLaunchNavigation();
   if(launchLocation())showSessionCheck(true);
 },[]);
 const [requestedRoute,setRoute]=useState(parseRoute),[today,setToday]=useState(cafeDay()),[board,setData]=useState(null),[fault,setFault]=useState(null),[dialog,setDialog]=useState(null),[toast,setToast]=useState(null),[busyDelete,setBusyDelete]=useState(false),[dialogBusy,setDialogBusy]=useState(false),[deleteError,setDeleteError]=useState(''),[toggleErrors,setToggleErrors]=useState({}),[materialConfirmation,setMaterialConfirmation]=useState(null);
 const [chatFilters,setChatFilters]=useState(allTopics);
 const [leadFilters,setLeadFilters]=useState(allTopics);
 const [materialFilters,setMaterialFilters]=useState(allMaterials);
 const [taskFilters,setTaskFilters]=useState({mode:'day',area:'*'});
 const [pending,setPending]=useState(new Set());
 const [requests]=useState(refreshRequests),[verified,setVerified]=useState(null),privacyEpoch=useRef(0);
 React.useLayoutEffect(()=>{
   if(verified&&verified.epoch===privacyEpoch.current&&!document.hidden)showSessionCheck(false);
 },[verified]);
 const cover=useCallback(()=>{clearLaunchChoice();privacyEpoch.current++;requests.invalidate();showSessionCheck(true);},[requests]);
 const reveal=useCallback(()=>{
   if(document.hidden)showSessionCheck(true);
   else if(document.getElementById('root')?.hidden)setVerified({epoch:privacyEpoch.current});
 },[]);
 const boundAccount=useRef(null),boundFormat=useRef(null),toastTimer=useRef(),togglePending=useRef(new Set());
 const viewer=board?.viewer;
 useEffect(watchSectionSwipes,[]);
 useEffect(watchZoomPrevention,[]);
 const personalLetters=useMyLetters(viewer?.staff_access?viewer.id:null);
 const sound=useChatSound(viewer?.staff_access?viewer:null);
 const activity=useActivity(viewer?.staff_access?viewer:null,sound.play);
 const androidPush=useAndroidPush(viewer?.staff_access?viewer.id:null);
 const webPush=useMentionPush(viewer?.staff_access?viewer:null);
 const push={...webPush,android:androidPush};
 const participantId=viewer?.staff_access?viewer.id:'';
 const isFest=viewer?.active_format==='fest';
 const hasExpenses=Boolean(viewer?.expense_access);
 const route=requestedRoute.name==='owner-ai'&&!viewer?.personal_owner?{name:'overview',id:'',day:''}:requestedRoute.name==='expenses'&&viewer&&!hasExpenses?{name:'more',id:'',day:''}:(requestedRoute.name==='letters'||requestedRoute.name==='notebook'&&viewer&&!isLeader(viewer))?{name:'overview',id:'',day:''}:requestedRoute.name==='assistants'&&!viewer?.is_owner ? {name:'settings',id:'',day:''} : requestedRoute;
 // The document switch reuses its container. Leave the tabs and search field in place.
 React.useLayoutEffect(()=>{
   if(route.name!=='materials'||!route.libraryKind||window.matchMedia('(prefers-reduced-motion: reduce)').matches)return;
   const content=document.querySelector('.staff-documents :is(.material-files,.staff-documents-empty)');
   const transition=content?.animate?.([{opacity:.74},{opacity:1}],{duration:125,easing:'ease-out'});
   return ()=>transition?.cancel();
 },[route.name,route.libraryKind]);

 const canReadRecipes=materialAreas(viewer,'recipes').length>0,canReadTraining=materialAreas(viewer,'training').length>0;
 const documents=route.name==='materials'&&!route.id&&(route.libraryKind||!canReadRecipes&&!canReadTraining);
 const trainingPage=!documents&&(route.name==='training'||route.name==='materials'&&!route.id&&!canReadRecipes&&canReadTraining);
 const branch=useTaskVenue(viewer,route,board?.tasks),data=React.useMemo(()=>atVenue(board,branch),[board,branch]);
 const waitingForTaskVenue=useRef(false);
 useEffect(()=>{
   const current=parseRoute();
   if(current.name!==requestedRoute.name||current.id!==requestedRoute.id)return;
   if(requestedRoute.name==='team'&&viewer)replaceRoute('team',viewer.is_owner&&requestedRoute.id==='applications'?'applications':'');
   if(requestedRoute.name==='training')replaceRoute('training',requestedRoute.id);
   if(requestedRoute.name==='assistants'&&viewer)replaceRoute(viewer.is_owner?'assistants':'settings');
 },[requestedRoute,viewer?.is_owner]);
 const region=route.name==='topics'&&route.view==='topic'?route.region:currentChatRegion();
 useEffect(()=>{if(route.name==='topics'&&route.view==='topic'){try{sessionStorage.setItem('okta-region',region);}catch{}}},[region,route.name,route.view]);
 const day=route.name==='tasks'&&route.day?route.day:today;
 const focusedTask=route.name==='tasks'?route.id:'';
 const overview=route.name==='overview';
 const iphoneBackdrop=/iPhone/.test(navigator.userAgent)&&window.CSS?.supports('-webkit-touch-callout','none');
 const overviewBackdrop=overview?<div className="overview-backdrop" aria-hidden="true"><span className="overview-latte"><img src="/photos/cappuccino.webp" alt="" decoding="async"/></span></div>:null;
 const chatPage=route.name==='topics';
 const festBell=isFest&&dialog?.type==='bell';
 const compactState=route.name!=='materials'&&route.name!=='tasks';
 const materialCardsOnly=route.name!=='materials'||(!route.id&&!materialFilters.query.trim());
 const notify=useCallback((message,task=null,kind=task?'task':'status')=>{clearTimeout(toastTimer.current);setToast({message,task,kind});if(kind==='status')toastTimer.current=setTimeout(()=>setToast(null),4200);},[]);
 const due=useCallback(t=>notify(branchLabel(t.branch)+' · Пора выполнить задачу «'+t.title+'»',t),[notify]);
 const alarm=useAlarms(React.useMemo(()=>atVenue(board?.alarm_day?{...board,day:board.alarm_day,completions:board.alarm_completions}:board,branch),[board,branch]),due);
 const clearWorkspaceView=useCallback(()=>{
   clearTimeout(toastTimer.current);setToast(null);setDialog(null);setDeleteError('');setBusyDelete(false);setToggleErrors({});setMaterialConfirmation(null);
   waitingForTaskVenue.current=false;togglePending.current.clear();setPending(new Set());
   setChatFilters(allTopics);setLeadFilters(allTopics);setMaterialFilters(allMaterials);setTaskFilters({mode:'day',area:'*'});
   replaceRoute('overview');
 },[]);
 const alarmDay=alarm.enabled&&day!==today?today:'';
 const currentRefresh=useRef(null);
 const refresh=useCallback(({join=false,queue=false}={})=>requests.run(async (current,signal)=>{
   try{
     const params=new URLSearchParams({region,tasks:'venue',home_pins:'0',day});
     if(overview)params.set('home','1');
     if(chatPage||festBell)params.set('chat','1');
     if(materialCardsOnly)params.set('materials','cards');
     if(compactState)params.set('compact','1');
     if(branch)params.set('branch',branch);
     if(focusedTask)params.set('task_id',focusedTask);
     if(alarmDay)params.set('alarm_day',alarmDay);
     const guarded=installedApple(window)&&(!boundAccount.current||document.getElementById('root')?.hidden);
     // Only executable assets are warmed here. Chat data still waits for approved state.
     const stateRequest=apiWithTimeout('state?'+params,undefined,12000,{signal,current,onResponse:requests.response,onProgress:requests.progress,opening:requests.opening()});
     if(chatPage)Chats.preload().catch(()=>{});
     else if(overview&&!window.navigator?.connection?.saveData)Overview.preload().catch(()=>{});
     const r=await stateRequest.result;
     if(!current())return null;
     if(expectedMember&&(r.viewer.auth_method!=='email'||r.viewer.id!==expectedMember)){
       onUnauthorized('Не удалось открыть выбранный аккаунт. Проверьте, что браузер сохраняет файлы cookie, и войдите ещё раз.');return null;
     }
     if(boundAccount.current&&boundAccount.current!==r.viewer.id){
       resetPushContext();forgetLaunchNavigation();cover();
       window.history.replaceState(null,'',window.location.pathname+window.location.search);
       window.location.reload();return null;
     }
     if(boundFormat.current&&boundFormat.current!==r.viewer.active_format)clearWorkspaceView();
     boundFormat.current=r.viewer.active_format;boundAccount.current=r.viewer.id;setClientWorkspace(r.viewer.active_format,r.viewer.id);
     if(alarmDay&&Array.isArray(r.alarm_completions))r.alarm_day=alarmDay;
     if(guarded)await waitForLaunchNavigation();
     if(!current())return null;
     const launchChoice=confirmLaunchNavigation(r.viewer);
     const preserveTarget=launchChoice&&hasLaunchDraft();
     setData(previous=>shareSnapshot(previous,r));setFault(null);
     if(launchChoice&&!preserveTarget)goto(navigationPage(launchChoice,r.viewer));
     reveal();return r;
   }catch(e){if(current()){
     requests.failed(e);setFault(e);
     if(e.status===401||e.status===403)forgetLaunchNavigation();
     if(e.status===401){onUnauthorized(expectedMember&&!boundAccount.current?'Не удалось подтвердить вход. Разрешите файлы cookie для Okta-Desk и попробуйте ещё раз.':'');return null;}
     if(e.status===403){setData(null);setDialog(null);setToast(null);setClientWorkspace('');reveal();}
     else if(!document.getElementById('session-check')?.hidden)showSessionCheck(true,true);
   }return null;}
 },join,queue),[requests,day,region,branch,focusedTask,alarmDay,materialCardsOnly,compactState,overview,chatPage,festBell,clearWorkspaceView,expectedMember,onUnauthorized,reveal,cover]);
 // Shared state belongs to the query/session context, not the visible chat tab.
 // A write may refresh immediately before navigation commits the same query.
 React.useLayoutEffect(()=>{return ()=>requests.invalidate();},[refresh,requests]);
 // A late completion of a home task must re-read the currently open route.
 React.useLayoutEffect(()=>{
   currentRefresh.current=refresh;
   return ()=>{currentRefresh.current=null;};
 },[refresh]);
 React.useLayoutEffect(()=>{
   const nav=event=>{
     const next=parseRoute();
     if(next.libraryKind&&previousRoute()?.name==='overview')setMaterialFilters(allMaterials);
     if(next.name!=='tasks')waitingForTaskVenue.current=false;
     setRoute(previous=>JSON.stringify(previous)===JSON.stringify(next)?previous:next);setDialog(null);setDeleteError('');
     if(event.detail?.preserveScroll)return;
     document.getElementById('main-workspace')?.scrollTo?.(0,0);window.scrollTo(0,0);
   };
   return subscribeRoute(nav);
 },[]);
 // If both state reads failed there may be no feed or activity to wake
 // us. Allow one further foreground refresh per outage, then normal polling.
 const pendingRestore=useRef(false);
 useEffect(()=>{
   if(!fault){pendingRestore.current=false;return;}
   if(pendingRestore.current||!transientReadError(fault))return;
   const wake=()=>{
     if(document.hidden||pendingRestore.current)return;
     pendingRestore.current=true;
     refresh({join:true});
   };
   const timer=setTimeout(()=>{if(navigator.onLine!==false)wake();},1800);
   window.addEventListener('desk-read-ready',wake);
   return ()=>{clearTimeout(timer);window.removeEventListener('desk-read-ready',wake);};
 },[fault,refresh]);
 useEffect(()=>{
   const lock=()=>{clearLaunchChoice();if(boundAccount.current)cover();else requests.invalidate();};
   const wake=()=>{if(!document.hidden){if(document.getElementById('session-check')?.classList.contains('has-error'))showSessionCheck(true);setToday(cafeDay());refresh({join:true});}};
   const restore=e=>{if(e.persisted){if(!document.getElementById('root')?.hidden)lock();wake();}};
   const reconnect=()=>{if(!document.hidden)requests.reconnect(wake);};
   const onPush=({data})=>{
     if(document.hidden)return;
     if(data?.kind==='okta-application'||(data?.kind==='okta-chat'&&data.category==='news'&&parseRoute().name==='overview'))refresh({queue:true});
   };
   navigator.serviceWorker?.addEventListener('message',onPush);
   const stop=pollWhileVisible(15000,wake,lock),retry=document.querySelector('[data-launch-retry]');
   retry?.addEventListener('click',wake);
   window.addEventListener('pagehide',lock);window.addEventListener('pageshow',restore);window.addEventListener('focus',wake);window.addEventListener('online',reconnect);
   const stopNetwork=navigator.connection&&watchNetworkChange(navigator.connection,reconnect);
   return ()=>{navigator.serviceWorker?.removeEventListener('message',onPush);stop();retry?.removeEventListener('click',wake);
     window.removeEventListener('pagehide',lock);window.removeEventListener('pageshow',restore);window.removeEventListener('focus',wake);window.removeEventListener('online',reconnect);stopNetwork?.();requests.invalidate();};
 },[refresh,requests,cover]);
 useEffect(()=>{document.title=(!viewer||viewer.needs_registration?'Регистрация':!viewer.staff_access?'Заявка на доступ':androidNoticeEntry(window.location)?'Уведомления на Android':viewer.active_format==='fest'?'Окта-Фест':pages[route.name]?.name||'Главная')+' · Okta-Desk';},[route.name,viewer?.active_format,viewer?.needs_registration,viewer?.staff_access]);
 useEffect(()=>{
   if(!viewer?.staff_access)return;
   navigator.serviceWorker?.getRegistration().then(reg=>reg?.active?.postMessage({kind:'okta-route-viewed',path:window.location.pathname+(new URLSearchParams(window.location.search).get('notifications')==='android'?'?notifications=android':'')+window.location.hash})).catch(()=>{});
 },[route.name,route.id,route.day,viewer?.staff_access]);
 function openTask(t,d=day){gotoTasks(t.branch||branch,t.id,d);}
 function chooseVenue(id){
   gotoTasks(id,'',day);
   if(waitingForTaskVenue.current){waitingForTaskVenue.current=false;setDialog({type:'taskForm'});}
 }
 function startTask(){
   if(branch)show('taskForm');
   else{waitingForTaskVenue.current=true;setDialog(null);gotoTasks('');}
 }
 async function toggle(t,done,selected=day){
   const key=t.id+'@'+selected;if(togglePending.current.has(key))return;togglePending.current.add(key);setPending(new Set(togglePending.current));setToggleErrors(old=>({...old,[key]:''}));
   try{await api('done',{id:t.id,branch:t.branch,day:selected,done});await currentRefresh.current?.();notify(done?'Выполнение отмечено':'Отметка снята');}
   catch(e){setToggleErrors(old=>({...old,[key]:e.message}));notify(e.message,null,'error');}finally{togglePending.current.delete(key);setPending(new Set(togglePending.current));}
 }
 const show=(type,item)=>{setDialog({type,item});setDeleteError('');};
 const inLeadFolder=chatPage&&route.view==='lead'&&isLeader(viewer);
 const folderFilters=inLeadFolder?leadFilters:chatFilters;
 const newTopic=()=>show('topicForm',{
   kind:inLeadFolder?'lead':'topic',
   region,area:route.name==='topics'&&folderFilters.area!=='*'?folderFilters.area:'all'
 });
 const info=pages[route.name];
 const pageTitle=route.name==='support'&&!canCreateReport(viewer)?'История обращений':info?.name;
 const close=()=>{if(busyDelete||dialogBusy)return;if(dialog){setDialog(null);return;}if(route.name==='tasks'&&route.id)returnFromDetail('tasks',route.day);};
 const task=!data?.compact_state&&data?.day===day&&route.name==='tasks'&&route.id?(data.tasks.find(x=>x.id===route.id)||board.tasks.find(x=>x.id===route.id&&!x.branch)):null;
 const card=route.name==='materials'&&route.id?data?.materials.find(x=>x.id===route.id):null;
 async function saved(kind,result){
   const next=await refresh();if(!next)throw Error('Не удалось обновить список.');setDialog(null);
   if(kind==='topic'){
     if(result.kind==='lead')setLeadFilters(allTopics);else setChatFilters(allTopics);
     goto('topics',result.id,'',result.region);
   }
   if(kind==='material'){setMaterialConfirmation({id:result.id,version:result.version});goto('materials',result.id);return;}
   if(kind==='task'){const row=next?.tasks.find(t=>t.id===result.id);gotoTasks(result.branch||row?.branch||branch,result.id,row?(onDay(row,day)?day:row.start_date):result.start_date||day);}
   notify(({topic:'Тема создана',task:'Задача сохранена',profile:'Профиль сохранён',role:'Профиль сохранён'})[kind]);
 }
 const unread=chatUnread(data);
 React.useLayoutEffect(()=>{
   if(viewer?.staff_access)return ()=>resetPushContext();
 },[viewer?.id,viewer?.staff_access]);
 const launcherUnread=viewer?.staff_access?Number(activity.feed.launcher_unread||0):0;
 useEffect(()=>{
   try{
     const update=launcherUnread>0?navigator.setAppBadge?.(launcherUnread):navigator.clearAppBadge?.();
     update?.catch(()=>{});
   }catch{/* Badging is optional and differs between browsers and Android launchers. */}
   return()=>{
     try{navigator.serviceWorker?.controller?.postMessage({kind:'okta-badge-reset'});}catch{}
     try{const update=navigator.clearAppBadge?.();update?.catch(()=>{});}catch{/* Optional browser API. */}
   };
 },[launcherUnread,viewer?.id,viewer?.active_format,viewer?.staff_access]);
 const dayTasks=data?.tasks.filter(t=>onDay(t,day)&&!data.completions.some(c=>c.task_id===t.id))||[];
 const canTopic=canDo(viewer,'topics.create');
 const mayOpenForm=!(dialog?.type==='topicForm'&&!canTopic||dialog?.type==='materialForm'&&!canEditMaterials(viewer,dialog?.item?.area,dialog?.item?.kind||dialog?.initialKind));
 const dialogName=mayOpenForm?(dialog?.type||(requestedRoute.name==='letters'?'letters':'')||((route.name==='tasks'&&route.id&&task)?'taskDetail':'')):'';
 const dialogTitles={storage:'Хранилище приложения',emailLogin:'Вход по электронной почте',format:'Рабочий формат',create:'Создать',topicForm:dialog?.item?.kind==='lead'?'Новая тема руководства':'Новая тема',materialForm:dialog?.item?'Редактировать материал':({guide:'Новая инструкция',checklist:'Новый чек-лист'}[dialog?.initialKind]||'Новый материал'),taskForm:dialog?.item?'Редактировать задачу':'Новая задача',taskDetail:'Задача',delete:'Удалить напоминание?',role:'Профиль сотрудника',profile:'Профиль',editProfile:'Редактировать профиль',removeAccount:'Убрать сотрудника в архив?',alarm:'Настройки сигнала',bell:'Уведомления',pushSettings:'Настройки уведомлений'};
 const waitingForChat=chatPage&&!data?.chat_members;
 const openTopic=chatPage && [...(data?.topics||[]),...(data?.rooms||[]),data?.chat_archive].some(topic=>topic?.id&&topic.id===route.id);
 const [chatMounted,setChatMounted]=useState(false);
 const threadVisible=chatMounted&&openTopic&&data?.day===day&&data?.region===region;
 const activitySeen=useRef(null),missingTarget=useRef('');
 useEffect(()=>{
   if(!viewer?.staff_access){activitySeen.current=null;missingTarget.current='';return;}
   if(document.hidden)return;
   if(route.name!=='topics'&&route.name!=='overview'){missingTarget.current='';return;}
   if(viewer.active_format==='fest'&&(overview||waitingForChat))return;
   const target=route.name==='topics'&&route.id&&!openTopic&&data?.region===region?region+'/'+route.id:'';
   const missing=!!target&&missingTarget.current!==target;missingTarget.current=target;
   const latest=activity.feed.latest;
   let changed=false;
   if(latest&&activitySeen.current!==latest.seq){
     const source=data.topics.find(t=>t.id===latest.topic_id)||data.rooms?.find(t=>t.id===latest.topic_id);
     changed=activitySeen.current!==null||!source||source.last_at<latest.created_at;
     activitySeen.current=latest.seq;
   }
   if(missing||changed)refresh({join:true});
 },[viewer?.staff_access,viewer?.active_format,route.name,route.id,openTopic,data,region,activity.feed.latest,overview,waitingForChat,refresh]);
 useEffect(()=>{
   if(!viewer?.staff_access||route.name!=='topics'||!route.id||data?.region!==region||openTopic||waitingForChat)return;
   const params=new URLSearchParams();
   if(route.view==='topic')params.set('topic',route.id);
   else if(!route.message)return;
   if(route.message)params.set('seq',route.message);
   const controller=new AbortController();
   let stop;
   const locate=()=>api('chat/target?'+params,undefined,controller.signal).then(target=>{
     if(!controller.signal.aborted&&target.topic_id===route.id&&target.region!=='global'&&target.region!==region)replaceRoute('topics',target.topic_id,'',target.region,route.message);
   }).catch(error=>{
     if(!controller.signal.aborted&&!stop&&transientReadError(error))stop=onReadRecovery(locate);
   });
   locate();
   return ()=>{controller.abort();stop?.();};
 },[viewer?.id,viewer?.active_format,viewer?.staff_access,route.name,route.view,route.message,route.id,data?.region,region,openTopic,waitingForChat]);
 const canTask=canDo(viewer,'tasks.manage'),canMaterial=canEditMaterials(viewer);
 const createForPage={topics:canTopic&&route.view!=='direct'&&['Новая тема',newTopic],
   overview:(canTopic||canTask||canMaterial)&&['Создать',()=>show('create')]}[route.name];
 const selectPage=key=>{setDialog(null);if(key==='overview'&&route.name==='overview'){document.getElementById('main-workspace')?.scrollTo?.(0,0);window.scrollTo(0,0);}goto(navigationPage(key,viewer));};
 const selectedNav=['notebook','expenses'].includes(route.name)?'tasks':['schedule','training','recipes','duties','breakage'].includes(route.name)?'materials':extraPages.includes(route.name)||['assistants','team'].includes(route.name)?'more':route.name;
 const diaryGroup=['tasks','notebook','expenses'].includes(route.name);
 const materialGroup=['materials','recipes','training','schedule','duties','breakage'].includes(route.name);
 const materialActive=['schedule','duties','breakage'].includes(route.name)?route.name:documents||card&&['guide','checklist'].includes(card.kind)?'documents':'materials';
 const customHeading=trainingPage||['recipes','training','invoices','assistants','writeoffs','duties','breakage'].includes(route.name);
 const navButton = ([key,page]) => <button key={key} className={'nav-link '+(selectedNav===key?'active':'')}
   aria-current={selectedNav===key?'page':undefined} onClick={()=>selectPage(key)}>
   <page.icon size={17}/><span>{page.mobile}</span>{key==='topics'&&unread>0&&<b aria-label={'Непрочитанных сообщений с учётом чатов без звука '+unread}>{unread>99?'99+':unread}</b>}
 </button>;
 async function formatChanged(){
   // The server has committed the selection. Unmount the previous workspace
   // before fetching the new one, including when the connection drops here.
   forgetLaunchNavigation();cover();setData(null);clearWorkspaceView();
   await refresh();
 }
 const androidPackage=useAndroidPackage(viewer?.staff_access?viewer.id:null);
 if(!viewer)return <main className={'format-welcome desk-launch'+(fault?' has-error':'')}><div className="launch-content"><img className="launch-icon" width="80" height="80" alt=""/><span className="launch-name">Okta-Desk</span><div className="launch-progress" aria-hidden="true"/>
   {fault?<><p role="alert">{fault.message}</p><button className="button secondary" onClick={refresh}>Повторить</button></>:<p role="status">Открываем Okta-Desk…</p>}</div></main>;
 const accountActions=<AccountActions viewer={viewer} onSignedOut={onSignedOut} refresh={refresh}/>;
 const profileButton=<ProfileButton viewer={viewer} onSignedOut={onSignedOut} refresh={refresh}/>;
 if(viewer.needs_registration)return <FormatChoice first viewer={viewer} accountMenu={profileButton} onSaved={formatChanged}/>;
 if(!viewer.staff_access)return <ApprovalStatus viewer={viewer} accountMenu={profileButton} reapply={()=>openAccountForm({page:'apply',member:viewer.id,email:viewer.account_email,format:viewer.home_format,workplace:viewer.workplace,workplaces:viewer.workplaces,reapply:true})} refresh={refresh} error={fault?.message}/>;
 if(androidNoticeEntry(window.location))return <AndroidNoticePage viewer={viewer} push={push} accountMenu={profileButton}/>;
 const applicationsOpen=!!viewer.is_owner&&route.name==='team'&&route.id==='applications';
 const pendingApplications=viewer.is_owner?Number(board?.pending_applications)||0:0;
 const applicationsButton=viewer.is_owner&&<button type="button"
   className={'application-notice'+(pendingApplications?' has-pending':'')}
   aria-label={'Заявки на доступ'+(pendingApplications?' · на рассмотрении '+pendingApplications:'')}
   onClick={()=>goto('team','applications')}>
   <UserRoundPlus size={18} aria-hidden="true"/><span>Заявки на доступ</span>
   {pendingApplications>0&&<b aria-hidden="true">{pendingApplications>99?'99+':pendingApplications}</b>}
 </button>;
 const canEnrollEmail=viewer.auth_method==='sites'&&viewer.staff_access&&!viewer.email_login_enabled;
 const openMail=()=>show('letters');
 const closeMail=()=>{setDialog(null);if(requestedRoute.name==='letters')replaceRoute('overview');};
 const mailButton=<MailButton owner={viewer.is_owner} account={viewer.id} count={viewer.is_owner?activity.feed.unread_letters:personalLetters.unread} onClick={openMail}/>;
 const mailDialog=['letters','writeLetter'].includes(dialogName)&&<PageContent key={viewer.id+dialogName} fallback={<Dialog title={dialogName==='writeLetter'?'Анонимное письмо':'Письма'} onClose={closeMail}><p role="status">Открываем переписку…</p></Dialog>}><Letters personal={personalLetters} compose={dialogName==='writeLetter'} viewer={viewer} onClose={closeMail} onRead={activity.refresh}/></PageContent>;
 function openMention(item){
   activity.hide();setDialog(null);openChatNotice(item.topic_id,item.region,item.seq);
 }
 const securityCount=viewer.is_owner?(activity.feed.unread_security||0):0;
 const noteCount=isLeader(viewer)?(activity.feed.due_notes||0):0;
 const replyCount=viewer.is_owner?0:personalLetters.unread;
 const storageWarning=viewer.is_owner&&activity.feed.storage_warning;
 const storageChoice=viewer.is_owner&&<MenuChoice icon={HardDrive} title="Хранилище приложения" onClick={()=>show('storage')}/>;
 const notificationCount=activity.feed.total+securityCount+noteCount+replyCount+Number(Boolean(storageWarning));
 const deskNotices=<>{storageWarning&&<MenuChoice icon={HardDrive} title="Вложения заняли 80% запланированного места" onClick={()=>show('storage')}/>}{replyCount>0&&<MenuChoice icon={MailPlus} title={'Ответы владельца · '+replyCount} onClick={openMail}/>}
   {noteCount>0&&<MenuChoice icon={NotebookPen} title={'Личные напоминания · '+noteCount} onClick={()=>selectPage('notebook')}/>}</>;
 const deskKey=viewer.id+'/'+viewer.role+'/'+viewer.active_format;
 const deskPage=route.name==='owner-ai'&&viewer.personal_owner?<OwnerAI key={deskKey} brew={viewer.active_format==='brew'}/>:route.name==='expenses'&&hasExpenses?<Expenses key={deskKey} viewer={viewer} onActivity={refresh}/>:route.name==='poker'?<Poker viewer={viewer} onChatSound={sound.play}/>:(route.name==='support'||route.name==='notebook'&&isLeader(viewer))?<StaffDesk key={deskKey} section={route.name} noteId={route.id} viewer={viewer} onActivity={activity.refresh}/>:null;
 const breakdown=activityBreakdown(activity.feed);
 const notificationSummary=[
   activity.feed.total&&'уведомлений из чатов '+activity.feed.total,
   breakdown?.categories,breakdown?.regions,securityCount&&'предупреждений безопасности '+securityCount,
   noteCount&&'личных напоминаний '+noteCount,
   replyCount&&'ответов владельца '+replyCount,storageWarning&&'заканчивается место для файлов'
 ].filter(Boolean).join(' · ');
 const openPushSettings=()=>show('pushSettings');
 const openNotifications=()=>{activity.hide();show('bell');};
 const bellButton=<IconButton className="bell-button" icon={securityCount?BellRing:Bell} label={notificationCount?'Уведомления · '+notificationCount+' · '+notificationSummary:'Уведомления'}
   onClick={openNotifications}>
   {notificationCount>0&&<span className="activity-count" aria-hidden="true">{notificationCount>99?'99+':notificationCount}</span>}</IconButton>;
 const securityInbox=viewer.is_owner&&<PageContent><SecurityAlerts key={viewer.id+'/'+viewer.active_format} unread={securityCount} refresh={activity.refresh}/></PageContent>;
 const nativeUpdate=<><AndroidPackageUpdate android={androidPackage} blocked={!!dialogName}/><AndroidPushOffer id={participantId} push={androidPush} blocked={!!dialogName||androidPackage.offered}/></>;
 if(isFest&&!chatPage){
   if(route.name==='recipes')return <>{nativeUpdate}<main className="fest-team-page"><div className="main-content"><PageContent><RecipeCatalog key={deskKey+'/'+route.region} route={route} viewer={viewer}/></PageContent></div></main></>;
   if(deskPage)return <>{nativeUpdate}<main className="fest-team-page"><div className="main-content"><button className="archive-back" onClick={()=>goto('overview')}><ChevronLeft size={18}/>Окта-Фест</button>{['expenses','notebook'].includes(route.name)?<><h1>Дневник</h1><TaskTabs active={route.name} viewer={viewer} hasExpenses={hasExpenses}/></>:<h1>{pageTitle}</h1>}<PageContent>{deskPage}</PageContent></div></main></>;
   if(viewer.is_owner&&route.name==='assistants')return <>{nativeUpdate}<main className="fest-team-page"><div className="main-content"><button className="archive-back" onClick={()=>goto('overview')}><ChevronLeft size={18}/>Окта-Фест</button><PageContent><Assistants key={viewer.id+'/'+viewer.active_format} viewer={viewer} members={board?.members||[viewer]}/></PageContent>{toast&&<div className="toast" data-kind={toast.kind} role={toast.kind==='error'?'alert':'status'}>{toast.message}</div>}</div></main></>;
   if(viewer.staff_access&&route.name==='team')return <>{nativeUpdate}<PageContent><FestTeamSettings viewer={viewer} applicationsOpen={applicationsOpen} refresh={refresh} notify={notify}/></PageContent>{toast&&<div className="toast" data-kind={toast.kind} role={toast.kind==='error'?'alert':'status'}>{toast.message}</div>}</>;
   const links=<>
     <button className="button secondary" onClick={()=>goto('topics')}><MessagesSquare size={17}/>Чат</button>
     {recipeDepartment(viewer)!=='none'&&<button className="button secondary" onClick={()=>gotoRecipes()}><BookOpen size={17}/>Техкарты</button>}
     {viewer.personal_owner&&<button className="button secondary" onClick={()=>goto('owner-ai')}><BotMessageSquare size={17}/>Команда ИИ</button>}
     {(isLeader(viewer)||hasExpenses)&&<button className="button secondary" onClick={()=>goto(isLeader(viewer)?'notebook':'expenses')}><NotebookPen size={17}/>Дневник</button>}
     <button className="button secondary" onClick={()=>goto('poker')}><Club size={17}/>Покер</button>
     <button className="button secondary" onClick={openPushSettings}><Bell size={17}/>Настройки уведомлений</button>
     {canCreateReport(viewer)&&<button className="button secondary" onClick={()=>goto('support')}><CircleHelp size={17}/>Сообщить о проблеме</button>}
   </>;
   return <><FestHome viewer={viewer} notes={isLeader(viewer)?data.home_notes:null} accountMenu={profileButton} bellButton={bellButton} workLinks={links}
     installOptions={<>{nativeUpdate}<InstallOptions android={androidPackage}/></>}
     teamButton={viewer.staff_access?<button className="button secondary" onClick={()=>selectPage('team')}><Users size={17}/>Сотрудники</button>:null}
     settings={()=>show('format')} mailButton={mailButton} applicationsButton={applicationsButton} emailSettings={canEnrollEmail?()=>show('emailLogin'):null}/>{mailDialog}
     {dialogName==='pushSettings'&&<Dialog title={dialogTitles.pushSettings} onClose={close}><MentionPushSetting push={push} sound={sound}/></Dialog>}
     {dialogName==='bell'&&<Dialog title="Уведомления" onClose={close}>{deskNotices}{securityInbox}<MentionInbox key={viewer.role} activity={activity} open={openMention} chat={data} unread={unread}/></Dialog>}
     {dialogName==='directory'&&isLeader(viewer)&&canDo(viewer,'accounts.remove')&&<Dialog title="Сотрудники" onClose={close}><FestDirectory viewer={viewer}/></Dialog>}
     {canEnrollEmail&&dialogName==='emailLogin'&&<Dialog title={dialogTitles.emailLogin} onClose={close}><PageContent><EmailLoginSettings viewer={viewer}/></PageContent></Dialog>}
     {dialogName==='storage'&&viewer.is_owner&&<Dialog title="Хранилище приложения" onClose={close}><PageContent><StorageUsage/></PageContent></Dialog>}
     {dialogName==='format'&&Boolean(canManageTeam(viewer)||viewer.dual_access)&&<Dialog title="Настройки" onClose={close}><div className="detail-stack">{viewer.is_owner&&<MenuChoice icon={Bot} title="Боты и токены" onClick={()=>selectPage('assistants')}/>}{storageChoice}<FormatChoice viewer={viewer} onSaved={formatChanged}/></div></Dialog>}
     {activity.banner&&!dialogName&&overview&&<MentionBanner item={activity.banner} open={openMention} hide={activity.hide}/>}</>;
 }
 const navPages=isFest?['overview','topics']:primaryPages;
 return <div className={'app-shell'+(overview?' home-screen':'')+(chatPage?' chat-screen':'')+(threadVisible?' thread-open':'')}>
   <a className="skip-link" href="#main-workspace" onClick={event=>{event.preventDefault();document.getElementById('main-workspace')?.focus();}}>К содержанию</a>
   <header className="board-header"><div className="board-header-inner"><div className="board-identity"><Brand/><FormatLabel viewer={viewer} open={()=>show('format')}/></div>
     <nav className="desktop-nav" aria-label="Основное меню">{navPages.map(key=>navButton([key,pages[key]]))}</nav>
     <div className="board-actions">
       {hasExpenses&&<IconButton icon={Wallet} label="Открыть мои расходы" aria-current={route.name==='expenses'?'page':undefined} onClick={()=>selectPage('expenses')}/>}
       {bellButton}
       {viewer.is_owner?mailButton:<MailButton compact account={viewer.id} count={personalLetters.unread} onClick={openMail}/>}
       {viewer&&<button className="account-button" onClick={()=>show('profile')} aria-label={'Профиль · '+viewer.name} title={viewer.name}><Avatar id={viewer.id} version={viewer.avatar_version} name={viewer.name}/></button>}
     </div></div></header>
     {iphoneBackdrop&&overview&&<div className="overview-frame" hidden aria-hidden="true">{overviewBackdrop}</div>}
     <main id="main-workspace" tabIndex={-1} className={'main-content page-'+route.name+(threadVisible?' topic-open':'')}>
       {!iphoneBackdrop&&overviewBackdrop}
       {nativeUpdate}
       {participantId&&!dialogName&&<ChatPushOffer key={participantId} id={participantId} push={push} settings={openPushSettings}/>}
       {viewer.is_owner&&!applicationsOpen&&pendingApplications>0&&<div className="application-notice-row" aria-live="polite">{applicationsButton}</div>}
       {(!customHeading||materialGroup)&&<div key={'heading/'+(diaryGroup?'diary':materialGroup?'materials':route.name)} className="page-heading"><div>
         {route.name==='overview'&&<p className="heading-date"><CalendarDays size={15}/><time dateTime={today}>{titleDay(today)}</time></p>}
         <h1>{diaryGroup?'Дневник':materialGroup?'Материалы':pageTitle}</h1></div>
         <div className="heading-actions">
           {createForPage&&route.name!=='topics'&&<button className="button primary create-button" onClick={createForPage[1]}><Plus size={18}/>{createForPage[0]}</button>}
         </div></div>}
       {diaryGroup&&<TaskTabs key="diary-tabs" active={route.name} viewer={viewer} hasExpenses={hasExpenses}/>}
       {materialGroup&&<MaterialTabs key="material-tabs" viewer={viewer} active={materialActive}/>}
       {materialGroup&&(trainingPage||route.name==='materials'&&!route.id&&!documents)&&<LearningTabs viewer={viewer} active={trainingPage?'training':'materials'}/>}
       {fault&&<div className="connection-error" role="alert"><TriangleAlert size={18}/><span>{fault.message}</span><button className="text-button" onClick={refresh}>Повторить</button></div>}
       {(data?.day!==day||data?.region!==region||waitingForChat)&&!fault&&<div className="loading-shell" role="status"><LoaderCircle className="spin" size={22}/>{waitingForChat?'Открываем чат…':'Открываем смену…'}</div>}
       {data&&data.day===day&&data.region===region&&!waitingForChat&&<PageContent key={'content/'+route.name}>
         {deskPage}
         {route.name==='achievements'&&<Achievements data={data} viewer={viewer}/>}
         {route.name==='overview'&&<><Overview data={data} day={day} onToggle={toggle} openTask={openTask} pending={pending}/><WorkspaceLinks compact viewer={viewer}/>{!viewer.is_owner&&<div className="overview-mail">{mailButton}</div>}</>}
         {route.name==='more'&&<WorkspaceLinks viewer={viewer}/>}
         {route.name==='settings'&&<section className="panel settings-list">
           <MenuChoice icon={NotebookPen} title="Профиль" sub={viewer.is_owner?'Владелец · '+viewer.account_email:viewer.name} onClick={()=>show('profile')}/>
           {canEnrollEmail&&<MenuChoice icon={MailPlus} title="Вход по электронной почте" sub="Подключить пароль к своему аккаунту" onClick={()=>show('emailLogin')}/>}
           {Boolean(viewer.dual_access||viewer.is_owner)&&<MenuChoice icon={Layers} title="Рабочий формат" sub={formats[viewer.active_format]} onClick={()=>show('format')}/>}
           <MenuChoice icon={Bell} title="Уведомления" sub="Устройство, звук и показ текста" onClick={openPushSettings}/>
           <MenuChoice icon={Clock3} title="Звук и напоминания" sub="Сообщения, @упоминания и задачи" onClick={()=>show('alarm')}/>
           <InstallOptions android={androidPackage}/>
           <AccountActions viewer={viewer} onSignedOut={onSignedOut} refresh={refresh} showEnrollment={false}/>
           {storageChoice}
           {viewer.is_owner&&<MenuChoice icon={Bot} title="Боты и токены" sub="Подключения и права доступа" onClick={()=>goto('assistants')}/>}
         </section>}
         {trainingPage&&(canReadTraining?<CollectionsPage key={[viewer.id,viewer.profile?.version].join('/')} route={route} viewer={viewer} today={today} notify={notify}/>:<Empty title="Для вашей роли обучение недоступно"/>)}
         {route.name==='payroll'&&<Payroll viewer={viewer}/>}
         {route.name==='warehouses'&&viewer.active_format==='brew'&&<Warehouses/>}
         {['duties','breakage'].includes(route.name)&&<WorkMaterials key={route.name} kind={route.name} viewer={viewer}/>}
         {route.name==='writeoffs'&&<Writeoffs key={viewer.id+'/'+viewer.active_format} viewer={viewer} route={route}/>}
         {route.name==='invoices'&&<InvoiceArchive key={viewer.id+'/'+viewer.active_format} route={route} viewer={viewer} today={today}/>}
         {route.name==='assistants'&&viewer.is_owner&&<Assistants key={viewer.id+'/'+viewer.active_format} viewer={viewer} members={data.members}/>}
         {route.name==='recipes'&&<RecipeCatalog key={viewer.id+'/'+route.region} route={route} viewer={viewer}/>}
         {route.name==='schedule'&&<StaffSchedule viewer={viewer} route={route} today={today}/>}
         {route.name==='topics'&&<Chats onDisplayed={setChatMounted} createTopic={createForPage&&route.name==='topics'?createForPage[1]:null} view={route.view} settings={openPushSettings} writeOwner={()=>show('writeLetter')} key={viewer.id+'/'+viewer.active_format+'/'+region} data={data} id={route.id} anchor={route.message} refreshActivity={activity.refresh} filters={folderFilters} setFilters={inLeadFolder?setLeadFilters:setChatFilters} refresh={refresh}
           />}
         {route.name==='materials'&&!route.id&&!trainingPage&&<Materials key={documents?'documents':'recipes'} data={data} initialKind={documents?(route.libraryKind||'guide'):undefined} createDocument={canMaterial?(initialKind,initialArea)=>setDialog({type:'materialForm',initialKind,initialArea}):null} filters={materialFilters} setFilters={setMaterialFilters} select={c=>goto('materials',c.id)}/>}
         {route.name==='materials'&&route.id&&data.material_cards_only&&!fault&&<p className="muted" role="status">Загружаем материал…</p>}
         {route.name==='materials'&&route.id&&!data.material_cards_only&&(card?<MaterialDetail card={card} saved={materialConfirmation?.id===card.id&&materialConfirmation.version===card.version} data={data} onRemoved={async()=>{await refresh();returnFromDetail('materials');}} edit={c=>show('materialForm',c)}/>:<Empty title="Материал не найден" action={<button className="text-button" onClick={()=>returnFromDetail('materials')}>{materialReturnLabel()}</button>}/>)}
         {route.name==='tasks'&&<><div className="task-venue-actions"><VenuePicker locations={viewer.task_locations||viewer.locations} workplaces={viewer.workplaces} branch={branch} choose={chooseVenue}/>{canTask&&branch&&<button className="button primary create-button" onClick={startTask}><Plus size={18}/>Добавить задачу</button>}</div>{branch&&data.task_branch!==branch&&<p role="status">Загружаем задачи точки…</p>}{branch&&data.task_branch===branch&&<Tasks addToShift={canTask?time=>setDialog({type:'taskForm',initialTime:time}):null} data={data} filters={taskFilters} setFilters={setTaskFilters} pending={pending} day={day} setDay={d=>gotoTasks(branch,'',d)} openTask={openTask} onToggle={toggle} settings={()=>show('alarm')}/>} {route.id&&!task&&data.task_branch===(branch||null)&&<p className="note">Напоминание недоступно или удалено.</p>}</>}
         {route.name==='addresses'&&<Coffeehouses viewer={viewer} refresh={refresh}/>}
         {route.name==='team'&&<FestTeamSettings embedded viewer={viewer} applicationsOpen={applicationsOpen} refresh={refresh} notify={notify}/>}
       </PageContent>}
     </main>
   <nav ref={navigationRef} className="mobile-nav" data-count={navPages.length} style={{'--nav-count':navPages.length}} aria-label="Нижнее меню">{navPages.map(k=>[k,pages[k]]).map(([k,p])=><button key={k} className={selectedNav===k?'active':''} aria-current={selectedNav===k?'page':undefined} onClick={()=>selectPage(k)}><span className="mobile-nav-icon"><p.icon size={20}/>{k==='topics'&&unread>0&&<b aria-label={'Непрочитанных сообщений с учётом чатов без звука '+unread}>{unread>99?'99+':unread}</b>}</span><span>{p.mobile}</span></button>)}</nav>
   {mailDialog}
   {data&&dialogName&&!['letters','writeLetter'].includes(dialogName)&&<Dialog key={viewer.id+'/'+viewer.active_format+'/'+dialogName+(dialog?.item?.id||dialog?.initialTime||'')} title={dialogTitles[dialogName]} onClose={close} busy={busyDelete||dialogBusy} wide={['materialForm','taskForm'].includes(dialogName)}>
     <PageContent>
     {dialogName==='create'&&<div className="menu-list">{canTopic&&<MenuChoice icon={MessagesSquare} title="Тема обсуждения" sub="Открыть разговор с коллегами" onClick={newTopic}/>} {canMaterial&&<MenuChoice icon={FilePlus2} title="Материал" sub={!viewer.is_owner&&viewer.role==='sousChef'?'Инструкция или чек-лист для кухни':'Инструкция, чек-лист или заметка'} onClick={()=>show('materialForm')}/>} {canTask&&<MenuChoice icon={BellPlus} title="Напоминание" sub="Задача со временем и исполнителем" onClick={startTask}/>}</div>}
     {canEnrollEmail&&dialogName==='emailLogin'&&<PageContent><EmailLoginSettings viewer={viewer}/></PageContent>}
     {dialogName==='format'&&Boolean(viewer.is_owner||viewer.dual_access)&&<FormatChoice viewer={viewer} onSaved={formatChanged}/>}
     {dialogName==='topicForm'&&<TopicForm onBusyChange={setDialogBusy} kind={dialog.item.kind} initialRegion={dialog.item.region} initialArea={dialog.item.area} onSaved={r=>saved('topic',r)}/>}
     {dialogName==='materialForm'&&<MaterialForm onBusyChange={setDialogBusy} initialKind={dialog.initialKind} initialArea={dialog.initialArea} viewer={viewer} card={dialog?.item} onSaved={r=>saved('material',r)}/>}
     {dialogName==='taskForm'&&<TaskForm onBusyChange={setDialogBusy} branch={branch} initialTime={dialog?.initialTime} data={data} day={day} task={dialog?.item} onSaved={r=>saved('task',r)}/>}
     {dialogName==='role'&&(canManageProfiles(viewer)||viewer.payroll_grant)&&<OwnerProfile viewer={viewer} id={dialog.item.id} onSaved={r=>saved('role',r)}/>}
     {dialogName==='removeAccount'&&dialog.item&&canRemoveMember(viewer,dialog.item)&&<RemoveAccount viewer={viewer} person={dialog.item} onCancel={close} onRemoved={async()=>{setDialog(null);await refresh();notify('Сотрудник в архиве');}}/>}
     {dialogName==='editProfile'&&<ProfileForm onBusyChange={setDialogBusy} viewer={viewer} onSaved={r=>saved('profile',r)}/>}
     {dialogName==='taskDetail'&&task&&<TaskDetail t={task} error={toggleErrors[task.id+'@'+day]} data={task.branch?data:board} pending={pending} day={day} onToggle={toggle} edit={t=>show('taskForm',t)} remove={t=>show('delete',t)}/>}
     {dialogName==='storage'&&viewer.is_owner&&<StorageUsage/>}
     {dialogName==='alarm'&&<><AlarmSettings alarm={alarm}/></>}
     {dialogName==='pushSettings'&&<MentionPushSetting push={push} sound={sound}/>}
     {dialogName==='bell'&&<div className="detail-stack">{deskNotices}{securityInbox}<MentionInbox key={viewer.role} activity={activity} open={openMention} chat={data} unread={unread}/><div className="small-heading">Задачи · {titleDay(day)}</div>{dayTasks.length?dayTasks.map(t=><button className="mini-task" onClick={()=>{setDialog(null);openTask(t);}} key={t.id}><Clock3 size={17}/><strong>{t.time}</strong><span>{t.title} · {branchLabel(t.branch)}</span></button>):<p className="muted">На этот день открытых задач нет.</p>}</div>}
     {dialogName==='profile'&&<div className="detail-stack"><AccountIdentity viewer={viewer}/><StaffPhoneEditor/><ProfilePhoto viewer={viewer} refresh={refresh}/>{!viewer.is_owner&&mailButton}<MenuChoice icon={NotebookPen} title="Редактировать профиль" onClick={()=>viewer.is_owner?show('role',viewer):show('editProfile')}/><MenuChoice icon={Settings2} title="Настройки" onClick={()=>selectPage('settings')}/>{accountActions}</div>}
     {dialogName==='delete'&&<div className="detail-stack"><p>Задание «{dialog.item.title}», его расписание и отметки выполнения будут удалены.</p><FormError message={deleteError}/><div className="button-row"><button className="button secondary" disabled={busyDelete} onClick={close}>Отмена</button><button className="button danger-bg" disabled={busyDelete} onClick={async()=>{setBusyDelete(true);try{await api('removeTask',{id:dialog.item.id,version:dialog.item.version});await refresh();setDialog(null);goto('tasks','',day);notify('Напоминание удалено');}catch(e){setDeleteError(e.message);}finally{setBusyDelete(false);}}}>Удалить</button></div></div>}
     </PageContent>
   </Dialog>}
   {activity.banner&&!dialogName&&<MentionBanner item={activity.banner} open={openMention} hide={activity.hide}/>}
   {toast&&<div className="toast" data-kind={toast.kind} role={toast.kind==='error'?'alert':'status'}>{toast.kind==='error'?<TriangleAlert size={17}/>:toast.task?<Bell size={17}/>:<Check size={17}/>}<span>{toast.message}</span>{toast.task&&<button onClick={()=>{setDialog(null);openTask(toast.task,today);setToast(null);}}>Открыть</button>}<button aria-label="Скрыть уведомление" onClick={()=>setToast(null)}><X size={15}/></button></div>}
 </div>;
}
// The early script may itself have failed.
watchStartupRecovery();
const shellReady=loadShellStyle();
function StartupComplete(){
  React.useLayoutEffect(()=>{finishStartupRecovery();},[]);
  return null;
}
async function renderApp(){
  if(!await shellReady)return;
  if(initialChatReturn)await initialChatReturn;
  const launch=document.getElementById('session-check');if(launch)launch.dataset.launchAppReady='true';
  createRoot(document.getElementById('root')).render(<><EmailEntry Board={App} shield={showSessionCheck}/><UpdateNotice/><StartupComplete/></>);
}
if(isMobileWebView(window)){
  const guard=updateGuard(document,{includeDialogs:false});
  window.oktaMobileUpdateStatus=retry=>guard.editing()||hasUnsentMobileDraft()?'draft':mobileSaveState(window,retry);
  initializeMobileSettings().catch(()=>{}).finally(renderApp);
}else renderApp();
