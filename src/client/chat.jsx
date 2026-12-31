import {messageEditHint,messageEditWindow} from '../message-edit.js';
import {preparePhotoCollection} from './photo-collection.js';
import {prepareCompatiblePhoto,isPreparedPhoto,safePhotoRejection,nameLivePhotoCopy} from './compatible-photo.js';
import {useRequestSignal} from './request-signal.js';
import {readChatPage,readChatReceipt,writeChatMessage,prepareChatLocalFile} from './chat-request.js';
import {prepareDeviceFile,prepareUploadFile} from './upload-file.js';
import {StaffContact} from './staff-contact.jsx';
const participantLabel=n=>`${n} ${n%10===1&&n%100!==11?'участник':n%10>=2&&n%10<=4&&(n%100<12||n%100>14)?'участника':'участников'}`;
import {ChatParticipants} from './chat-participants.jsx';
import {ChatPlane,ChatClip,ChatSticker,ChatSmile} from './chat-icons.jsx';
import React,{useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import { Check, CheckCheck, ArrowDown, LoaderCircle, Clock, Mic, Paperclip, MessagesSquare, Smile, Download, Search, Mail, MailPlus, ChevronLeft, BookOpen, X, LockKeyhole, MessageCircle, MapPin, BellRing, BellOff, Pin, PinOff, Ellipsis} from 'lucide-react';
import {announcementRoom,isNewsDesk} from '../broadcast.js';
import {commonChatId,groupTopicUnread,roomCaption,roomPurpose} from '../topics.js';
import {canDo,isLeader,roleName,canDirectText,canParticipate,canDownloadWorkFiles,staffDepartment} from '../roles.js';
import {ChatAlbum,ChatAlbumDraft} from './chat-album.jsx';
import {ChatSearch,MessageInfo} from './chat-inspection.jsx';
import {Eye,EyeOff,Info,SlidersHorizontal} from 'lucide-react';
import {chatRemovalKind,chatRemovalLabel} from './chat-removal-policy.js';
import {CommonArchive} from './common-archive.jsx';
import {ChatRemoval} from './chat-removal.jsx';
import { areas,cafeDay,dayDelta } from '../shared.js';
import { Dialog,Empty,Avatar,TopicIcon,FormError,IconButton,api,Select,EmojiChoices,useSubmit } from './ui.jsx';
import { SearchBox } from './search-box.jsx';
import {chatAlbumCount,chatFileAccept,chatFileLimit,chatFileType,chatMediaAccept,chatMediaType} from '../chat-files.js';
import {ChatMedia} from './chat-media.jsx';
import {prepareChatJpeg,canPrepareChatJpeg} from './chat-photo.js';
import { bytesLabel,chatRegions } from '../collections.js';
import { goto,gotoChatView,backToChatList } from './navigation.js';
import {ListOrdered,UserPlus,Plus} from 'lucide-react';
import {TopicOrderDialog} from './topic-order.jsx';
import {onAppleMobile} from './apple-install.jsx';
import {webViewCode} from './android-client.js';
import {LogOut} from 'lucide-react';
import {GroupLeave} from './group-leave.jsx';
import {canInviteGroup} from './group-members.js';
import {GroupMembers} from './group-members.jsx';
import {DirectChats,GroupForm} from './direct-chats.jsx';
import {GroupTopics,GroupTopicsToggle} from './group-topics.jsx';
import {ChatListRow} from './chat-list-row.jsx';
import {Copy,Forward,Reply,TextCursorInput,Pencil,Trash2} from 'lucide-react';
import {ForwardMessage} from './forward-message.jsx';
import {ChatTopicMenu,ReadAllButton} from './chat-topic-menu.jsx';
import {useTopicPress} from './topic-press.js';
import {DeviceAttachment} from './device-attachment.jsx';
import {saveLocalFile} from './device-files.js';
import {ImagePlus,Camera,Images} from 'lucide-react';
import {Video} from 'lucide-react';
import {VideoPlayback} from './video-playback.jsx';
import {VoicePlayback} from './voice-playback.jsx';
import {useVoicePress} from './voice-press.js';
import {useSchedulePress} from './schedule-press.js';
import {onReadRecovery,transientReadError} from './read-recovery.js';
import {deferredPage,PageContent} from './deferred-page.jsx';
import {ChatModeration,ReadOnlyChat} from './chat-moderation.jsx';
import {AvatarEditor} from './avatar-editor.jsx';
import {normalizedMessage,moveSpans} from './mention-text.js';
import {MentionBody,useMentionComposer} from './mention-composer.jsx';
import {useChatDraft,useChatReply} from './chat-draft.js';
import { editDraft, readDraft, prepareSend, finishSend, replaceRejectedDraftPhotos } from './drafts.js';
import { allTopics, filterTopics, emojiMessageSize, defaultReaction, quickReactions, reactionNames } from '../topics.js';
import {stickerBody,stickerMessage,isStickerBody,messageLabel} from '../stickers.js';
import {StickerArt,StickerPalette} from './custom-stickers.jsx';
import {watchNetworkChange,pollWhileVisible,refreshRequests,shareSnapshot,mergeMessages,mergeThreadRanges,threadPageBounds} from './refresh.js';
const VideoRecorder=deferredPage(()=>import('./direct-video.jsx'),null,'default',undefined,{interactive:true,area:'VideoRecorder'});
const VoiceRecorder=deferredPage(()=>import('./direct-voice.jsx'),null,'default',<p role="status">Открываем микрофон…</p>,{interactive:true,area:'VoiceRecorder'});
const ScheduledMessages=deferredPage(()=>import('./direct-scheduled.jsx'),null,'default',undefined,{area:'direct/scheduled'});
const time=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit'});
const date=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'long',year:'numeric'});
function sameGroup(first,second){
  return first&&second&&first.author===second.author&&second.created_at-first.created_at<=5*60000&&cafeDay(first.created_at)===cafeDay(second.created_at);
}
const messageControls='button,a,input,select,textarea,video,audio,[role="button"],[contenteditable="true"]';
// Allow a little recoil on release, but let a deliberate reversal disarm it.
const replySwipe=(horizontal,vertical,ready)=>vertical<=42&&(ready?horizontal>=30&&vertical<=horizontal*.8:horizontal>=44&&horizontal>vertical*1.35);
const MessageRow=React.memo(function MessageRow({m,previous,next,viewerId,materials,region,personal,peerReadThrough,anchor,today,yesterday,allowMenu,openMenu,canDownload,onReply,onReact,lastTap,shared,onContact,divider,onForwardPhoto,onQuote}){
  const hold=useRef(null),held=useRef(false),pointerType=useRef(''),bubble=useRef(null),contactSuppressed=useRef(false);
  function quickReact(){
    if(onReact&&!m.reactions?.some(r=>r.mine&&r.emoji===defaultReaction))onReact(m,defaultReaction);
  }
  function cancelHold(){
    const press=hold.current;
    if(press){document.removeEventListener('pointerdown',press.interrupt,true);clearTimeout(press.timer);press.bubble.style.removeProperty('--reply-shift');press.bubble.classList.remove('reply-ready');}
    hold.current=null;
  }
  useEffect(()=>cancelHold,[]);
  function showHeldMessage(){contactSuppressed.current=true;lastTap.current=null;cancelHold();if(openMenu){held.current=true;openMenu(m);}}
  function startHold(event){
    if(!event.currentTarget.contains(event.target))return;
    contactSuppressed.current=false;
    pointerType.current=event.pointerType;
    held.current=false;
    if(lastTap.current?.seq!==m.seq)lastTap.current=null;
    if(!openMenu||event.pointerType==='mouse'||!event.isPrimary||event.button!==0||event.target.closest(messageControls)&&!event.target.closest('[data-contact],.chat-media-photo')){
      lastTap.current=null;cancelHold();return;
    }
    const onBubble=bubble.current?.contains(event.target);
    const swipe=Boolean(onReply&&event.clientX>16&&event.clientX<window.innerWidth-16);
    if(!swipe&&!onBubble)return;
    cancelHold();
    const photo=event.target.closest('.chat-media-photo');
    const menu=onBubble&&!photo&&(m.body||allowMenu);
    const interrupt=e=>{if(e.pointerId!==event.pointerId){held.current=true;cancelPointer();}};
    document.addEventListener('pointerdown',interrupt,true);
    hold.current={x:event.clientX,y:event.clientY,id:event.pointerId,bubble:bubble.current,at:event.timeStamp,moved:false,
      swipe,onBubble:onBubble&&!photo,photo,interrupt,timer:menu?setTimeout(showHeldMessage,450):0};
  }
  function movePress(event){
    const press=hold.current;if(!press||event.pointerId!==press.id)return;
    const dx=press.x-event.clientX,dy=Math.abs(press.y-event.clientY);
    if(Math.hypot(dx,dy)<=8&&!press.moved)return;
    if(press.photo)held.current=true;
    contactSuppressed.current=true;press.moved=true;lastTap.current=null;
    clearTimeout(press.timer);
    if(!press.swipe||dx<-12||dy>42||dy>14&&dy>dx*.8){cancelHold();return;}
    press.ready=replySwipe(dx,dy,press.ready);
    if(dx<12||dx<=dy){press.bubble.style.removeProperty('--reply-shift');press.bubble.classList.remove('reply-ready');return;}
    if(event.currentTarget.hasPointerCapture?.(event.pointerId)===false){
      try{event.currentTarget.setPointerCapture(event.pointerId);}catch{/* Synthetic event. */}
    }
    press.bubble.style.setProperty('--reply-shift',-Math.min(dx*.5,36)+'px');
    press.bubble.classList.toggle('reply-ready',press.ready);
  }
  function finishPress(event){
    const press=hold.current;
    const distance=press?press.x-event.clientX:0,vertical=press?Math.abs(press.y-event.clientY):0;
    const reply=press?.swipe&&press.id===event.pointerId&&replySwipe(distance,vertical,press.ready);
    cancelHold();
    if(reply){lastTap.current=null;held.current=true;onReply?.(m);return;}
    if(!onReact||!press?.onBubble||press.id!==event.pointerId||press.moved||Math.hypot(distance,vertical)>8||event.timeStamp-press.at>350){
      lastTap.current=null;return;
    }
    const previousTap=lastTap.current;
    // Touch WebKit may wait for a compatibility click after the first tap.
    if(previousTap?.seq===m.seq&&previousTap.type===event.pointerType&&event.timeStamp-previousTap.at<=450&&
       Math.hypot(event.clientX-previousTap.x,event.clientY-previousTap.y)<=24){
      lastTap.current=null;held.current=true;quickReact();
    }else{
      lastTap.current={seq:m.seq,type:event.pointerType,at:event.timeStamp,x:event.clientX,y:event.clientY};
    }
  }
  function cancelPointer(){if(hold.current?.photo)held.current=true;lastTap.current=null;cancelHold();}
  const mine=m.author===viewerId,card=m.material_id&&materials.find(c=>c.id===m.material_id),sticker=stickerMessage(m.body)||m.sticker;
  const fileUrl=canDownload&&m.file_name&&('/api/chat-file?'+new URLSearchParams({message:m.seq,region}));
  const mediaType=fileUrl&&!m.video_note&&chatMediaType(m.file_name);
  const photoActions=part=>{
    const item=m.album?.[part];
    const chosen={...m,part,photoLabel:item?'Фото '+(part+1)+' из '+m.album.length:'Фото',body:'',file_name:item?.name||m.file_name};
    return {onReply:onReply?()=>onReply(chosen):null,onForward:onForwardPhoto?()=>onForwardPhoto(chosen):null};
  };
  const day=cafeDay(m.created_at),newDay=!previous||day!==cafeDay(previous.created_at);
  const first=!sameGroup(previous,m),last=!sameGroup(m,next);
  const seen=personal?m.seq<=peerReadThrough:m.read_by_other;
  const receipt=seen?(personal?'Прочитано собеседником':'Прочитано участником чата'):'Отправлено';
  return <>
    {newDay&&<time className="date-divider" dateTime={day} title={date.format(m.created_at)}>{day===today?'Сегодня':day===yesterday?'Вчера':date.format(m.created_at)}</time>}
    {divider===m.seq&&<div className="unread-divider">Непрочитанные</div>}
    <article data-message-seq={m.seq} id={'chat-msg-'+m.seq} aria-label={mine?'Вы':m.name}
      className={'message'+(onReply?' reply-row':'')+(m.video_note?' video-note-message':'')+(mediaType?' media-message':'')+(sticker?' sticker-message':!m.voice_note&&!m.file_name&&!m.device_file&&!m.material_id?emojiMessageSize(m.body):'')+(mine?' mine':'')+(first?' group-start':'')+(last?' group-end':'')+(m.seq===anchor?' message-target':'')}
      onPointerDown={openMenu?startHold:undefined} onPointerMove={openMenu?movePress:undefined}
      onPointerUp={openMenu?finishPress:undefined} onPointerCancel={openMenu?cancelPointer:undefined} onLostPointerCapture={e=>{if(e.target===e.currentTarget)cancelHold();}}
      onClickCapture={e=>{if(held.current&&e.detail&&e.target.closest('.chat-media-photo')){held.current=false;e.preventDefault();e.stopPropagation();}}}
      onTouchEnd={e=>{if(held.current&&e.cancelable)e.preventDefault();}}>
      {!mine&&!personal&&<span className="message-avatar">{last&&(onContact?<button type="button" className="text-button" data-contact="true" aria-label={'Профиль · '+m.name} onClick={()=>{if(!contactSuppressed.current)onContact(m.author);}}><Avatar chat={shared} small id={m.author} version={m.avatar_version} name={m.name}/></button>:<Avatar chat={shared} small id={m.author} version={m.avatar_version} name={m.name}/>)}</span>}
      <div ref={bubble} className={'bubble'+(onReply?' reply-enabled':'')+(onReact?' reaction-enabled':'')}
        onDoubleClick={onReact?e=>{if(pointerType.current==='mouse'&&e.button===0&&!e.target.closest(messageControls))quickReact();}:undefined}
        onContextMenu={e=>{if(openMenu&&window.matchMedia('(pointer:coarse)').matches&&!e.target.closest('a,button,video,audio')&&(m.body||allowMenu)){e.preventDefault();showHeldMessage();}}}>
        {!mine&&!personal&&first&&(onContact?<button type="button" className="text-button bubble-author" data-contact="true" onClick={()=>{if(!contactSuppressed.current)onContact(m.author);}}>{m.name}</button>:<strong className="bubble-author">{m.name}</strong>)}
        {onReply&&<Reply className="reply-indicator" size={20} aria-hidden="true"/>}
        {m.forwarded&&<small className="forwarded-label"><Forward size={14} aria-hidden="true"/>{m.forwarded_photo?'Переслано · '+m.forwarded_photo:'Пересланное сообщение'}</small>}
        {m.reply_to&&<button type="button" className="ops-reply quote-link" aria-label={'Перейти к сообщению · '+[m.reply_name,m.reply_quote||'Вложение'].filter(Boolean).join(' · ')}
          onClick={()=>onQuote(m.reply_to)}><strong>{m.reply_name}</strong> {m.reply_quote||'Вложение'}</button>}
        <div className="bubble-line">
          {(m.body||card||m.file_name||m.device_file||m.voice_note)&&<div className="bubble-copy">
            {personal&&m.device_file&&<DeviceAttachment message={m} account={viewerId}/>}
            {personal&&m.video_note&&<VideoPlayback message={m}/>}
            {personal&&m.voice_note&&<VoicePlayback message={m} canDownload={canDownload}/>}
            {m.album&&<ChatAlbum actions={photoActions} message={m} region={region} canDownload={canDownload}/>}
            {mediaType&&!m.album&&<ChatMedia actions={photoActions(0)} name={m.file_name} url={fileUrl} type={mediaType}/>}
            {m.body&&!m.voice_note&&!m.video_note&&(sticker?sticker.src?<StickerArt sticker={sticker} chat/>:<p>{sticker.label}</p>:<p><MentionBody message={m}/></p>)}
            {!m.video_note&&!mediaType&&m.file_name&&!canDownload&&<span className="message-card"><Paperclip size={16}/>{m.file_name}</span>}
            {!m.video_note&&!mediaType&&fileUrl&&<a className="message-card chat-file-link" download={m.file_name} href={fileUrl}>
              <Download size={18}/><span>{m.file_name}<small>Скачать · {bytesLabel(m.file_size)}</small></span></a>}
            {card&&<button className="message-card" onClick={()=>goto('materials',card.id)}><BookOpen size={16}/>{card.title}</button>}
          </div>}
          <div className="bubble-meta">
            {mediaType&&!m.album&&<a className="chat-media-download text-button" href={fileUrl} download={m.file_name}>
              <Download size={15} aria-hidden="true"/>Скачать {mediaType.startsWith('video/')?'видео':'фото'}
            </a>}
            <time dateTime={new Date(m.created_at).toISOString()}>{time.format(m.created_at)}</time>
            {m.edited_at>0&&<small className="message-edited" title={'Изменено '+date.format(m.edited_at)+' '+time.format(m.edited_at)}>изменено</small>}
            {mine&&<span className={'chat-receipt'+(seen?' is-read':'')} role="img" aria-label={receipt} title={receipt}>
              {seen?<><CheckCheck size={17} aria-hidden="true"/><small aria-hidden="true">Прочитано</small></>:<Check size={15} aria-hidden="true"/>}
            </span>}
            {m.role==='assistant'&&onReply&&<button className="text-button" onClick={()=>onReply(m)}>Ответить</button>}{openMenu&&(allowMenu||m.body)&&<IconButton className="bubble-more" icon={Ellipsis} label="Действия с сообщением" onClick={()=>openMenu(m)}/>}
          </div>
        </div>
        {!!m.reactions?.length&&<div className="message-reactions" role="group" aria-label="Реакции на сообщение">
          {m.reactions.map(({emoji,count,mine})=><button type="button" key={emoji} disabled={!onReact} aria-pressed={mine}
            aria-label={(reactionNames.get(emoji)||emoji)+' · '+count} onClick={()=>onReact(m,emoji)}>
            <span aria-hidden="true">{emoji}</span><span>{count}</span></button>)}
        </div>}
      </div>
    </article>
  </>;
});
const MessageList=React.memo(function MessageList({messages,ranges,older,loadEarlier,today,...options}){
  const lastTap=useRef(null);
  const yesterday=dayDelta(today,-1);
  const starts=useMemo(()=>new Set(ranges.map(range=>range.from)),[ranges]);
  return messages.map((m,i)=>{
    const gap=starts.has(m.seq),next=messages[i+1];
    return <React.Fragment key={m.seq}>
      {gap&&<button className="load-earlier" disabled={older} onClick={()=>loadEarlier(m.seq)}>{i?'Загрузить сообщения в этом промежутке':'Предыдущие сообщения'}</button>}
      <MessageRow m={m} previous={gap?null:messages[i-1]} next={next&&starts.has(next.seq)?null:next}
        today={today} yesterday={yesterday} lastTap={lastTap} {...options}/>
    </React.Fragment>;
  });
});
function EditMessage({message,region,close,saved}){
  const [text,setText]=useState(message.body),[spans,setSpans]=useState(()=>JSON.parse(message.mentions||'[]'));
  const signal=useRequestSignal(message.seq+'/'+region);
  const {busy,error,submit,confirmed}=useSubmit(()=>{
    const normalized=normalizedMessage({text,mentions:spans});
    if(!normalized.body)throw Error('Введите текст сообщения.');
    return api('message/edit?region='+region,{topic_id:message.topic_id,seq:message.seq,...normalized},signal);
  },saved,{confirmSave:true});
  return <Dialog busy={busy} title="Изменить сообщение" onClose={()=>{if(!busy)close();}}>
    <form className="form" onSubmit={submit}>
      <p className="muted">{messageEditHint}</p>
      <textarea aria-label="Новый текст сообщения" rows={5} maxLength={4000} value={text} disabled={busy||confirmed} data-initial-focus="true"
        onChange={e=>{const next=e.target.value;setSpans(moveSpans(text,next,spans,e.target.selectionStart));setText(next);}}/>
      <FormError message={error}/><div className="button-row"><button type="button" className="button secondary" disabled={busy} onClick={close}>Отмена</button>
        <button className="button primary" disabled={busy||!text.trim()}>{busy?'Сохраняем…':confirmed?'Обновить список':'Сохранить'}</button></div>
    </form>
  </Dialog>;
}

function RegionalArchive({topic,data,anchor:initial,close}){
  const [anchor,setAnchor]=useState(initial);
  function jump(seq){
    if(anchor===seq)document.querySelector('.region-archive #chat-msg-'+seq)?.scrollIntoView({block:'center'});
    else setAnchor(seq);
  }
  const lastTap=useRef(null);
  const [messageInfo,setMessageInfo]=useState(null);
  const [page,setPage]=useState({messages:[],more:false}),[busy,setBusy]=useState(true),[error,setError]=useState('');
  const active=useRef(true),request=useRef(null),generation=useRef(0);
  async function load(before){
    request.current?.abort();const controller=new AbortController(),turn=++generation.current;request.current=controller;
    const current=()=>active.current&&generation.current===turn;
    setBusy(true);setError('');
    try{
      const query=new URLSearchParams({id:topic.id,region:data.region,history:'shared'});
      if(before)query.set('before',before);else if(anchor)query.set('around',anchor);
      const next=(await readChatPage('thread?'+query,null,controller.signal)).value;
      if(current()){
        setPage(old=>({messages:before?[...next.messages,...old.messages]:next.messages,more:next.more}));
        if(!before&&anchor)requestAnimationFrame(()=>{if(current())document.querySelector('.region-archive #chat-msg-'+anchor)?.scrollIntoView({block:'center'});});
      }
    }catch(e){if(current()&&!e.cancelled)setError(e.message);}
    finally{if(request.current===controller)request.current=null;if(current())setBusy(false);}
  }
  useEffect(()=>{active.current=true;setPage({messages:[],more:false});load();return ()=>{active.current=false;generation.current++;request.current?.abort();request.current=null;};},[topic.id,data.region,anchor]);
  return <Dialog title="Общий архив до разделения" onClose={close}><div className="region-archive">
    <p>Эти сообщения были общими для КМВ и Домодедово. Город отправки для них не записывался.</p>
    <FormError message={error}/>{(page.more||error)&&<button type="button" className="button secondary" disabled={busy} onClick={()=>load(page.messages[0]?.seq)}>{error?'Повторить':'Предыдущие сообщения'}</button>}
    {busy&&<p role="status">Загружаем сообщения…</p>}
    {page.messages.map((m,i)=><MessageRow key={m.seq} onQuote={jump} m={m} lastTap={lastTap} openMenu={setMessageInfo} allowMenu={true} previous={page.messages[i-1]} next={page.messages[i+1]} anchor={anchor} today={cafeDay()} yesterday={dayDelta(cafeDay(),-1)} materials={data.materials} viewerId={data.viewer.id} region={data.region} canDownload={canDownloadWorkFiles(data.viewer)}/>)}
    {messageInfo&&<MessageInfo topic={topic} message={messageInfo} region={data.region} history="shared" close={()=>setMessageInfo(null)}/>}
  </div></Dialog>;
}
// Jumping to a quoted message remounts the page of messages. Keep the
// unsent reply only in this room and only until the reader leaves the room.
function RoomThread(props){
  const localReply=useState(null);
  return <Thread key={props.anchor||''} {...props} localReply={localReply}/>;
}
function Thread({topic,data,localReply,readAll,receipt,topicUnread,refresh,anchor,latest,refreshActivity,settings,writeOwner,openGroupTopics,openSearch}){
  const [messages,setMessages]=useState([]),[ranges,setRanges]=useState([]),[loaded,setLoaded]=useState(false),[fault,setFault]=useState(''),[saveError,setSaveError]=useState(''),[saving,setSaving]=useState(false),[older,setOlder]=useState(false);
  const [reactionPalette,setReactionPalette]=useState(false);
  const [selectingText,setSelectingText]=useState(false),[archive,setArchive]=useState(false);
  const [forwarding,setForwarding]=useState(null),[editing,setEditing]=useState(null),[deleting,setDeleting]=useState(null);
  const [directTool,setDirectTool]=useState(null);
  const [scheduleBusy,setScheduleBusy]=useState(false);
  const [removing,setRemoving]=useState(false),[topicMenu,setTopicMenu]=useState(false);
  const openTopicMenu=()=>setTopicMenu(true);
  const titlePress=useTopicPress(openTopicMenu,openTopicMenu);
  const regular=topic.kind==='topic',personal=topic.kind==='direct',group=topic.kind==='private_group',nested=topic.kind==='group_topic';
  const common=topic.id===commonChatId,brew=data.viewer.active_format==='brew';
  const shared=true;
  const canAttachMaterial=brew&&topic.workspace==='brew';
  const members=shared?data.chat_members||data.members:data.members;
  const [inviting,setInviting]=useState(false);
  const [peerReadThrough,setPeerReadThrough]=useState(0);
  const [pinned,setPinned]=useState(null),[actionMessage,setActionMessage]=useState(null),[markBusy,setMarkBusy]=useState(false),[markError,setMarkError]=useState('');
  const markLock=useRef(false),pinRequest=useRef(0),accessVersion=useRef(0),lastVisibleSeq=useRef(0),stickerTokens=useRef(new Map());
  const [reads]=useState(refreshRequests);
  const latestPage=useRef(null);
  const [participantCount,setParticipantCount]=useState(null);
  const [moderation,setModeration]=useState(null),[manageMutes,setManageMutes]=useState(false);
  const selfMute=moderation?.self;
  const participates=canParticipate(data.viewer);
  const textOnly=personal&&!participates&&canDirectText(data.viewer);
  const canReact=!common&&participates&&moderation&&!selfMute;
  const canForward=participates&&!personal&&!selfMute;
  const canPinMessage=!common&&(personal?participates:canDo(data.viewer,'messages.pin'));
  const publishing=isNewsDesk(topic),mirror=topic.id===announcementRoom;
  const readOnly=common||!participates&&!textOnly||mirror||(publishing||topic.official)&&!canDo(data.viewer,'news.publish');
  const {key,current,index,otherKey,switchDraft,canSwitch,occupied}=useChatDraft(data.viewer.id,topic,data.region,data.viewer.active_format,true);
  const [reply,setReply]=useChatReply(key,Boolean(otherKey),topic.id,data.region,current.replyRef,localReply);
  const people=useMemo(()=>{
    if(textOnly)return [];
    if(topic.department_access)return members.filter(p=>p.is_lead||staffDepartment({role:p.role,profile:{area:p.role_area}})===topic.department_access);
    const staff=regular||publishing?members:members.filter(p=>personal?p.id===topic.peer_id:group||nested?topic.group_members.includes(p.id):p.is_lead);
    return [...staff,...(moderation?.bots||[])];
  },[textOnly,regular,publishing,personal,topic.peer_id,group,nested,topic.group_members,topic.department_access,members,moderation?.bots]);
  const {text:draft,material,mentions,file,fileHint,files,fileHints,photoPending,photoReduction}=current;
  const [jpegReady,setJpegReady]=useState(null);
  const [jpegRecovery,setJpegRecovery]=useState(null),[preparingJpeg,setPreparingJpeg]=useState(false);
  const photoAttempt=useRef(0),currentDraftKey=useRef(key),filePreparationRef=useRef(null);
  const [filePreparation,setFilePreparation]=useState(null),[photoProgress,setPhotoProgress]=useState('');
  if(currentDraftKey.current!==key){photoAttempt.current++;filePreparationRef.current=null;}
  currentDraftKey.current=key;
  const preparingFile=filePreparationRef.current===filePreparation&&filePreparation?.key===key?filePreparation.file:null;
  useLayoutEffect(()=>{photoAttempt.current++;filePreparationRef.current=null;setFilePreparation(null);setJpegRecovery(null);setJpegReady(null);setPreparingJpeg(false);},[key]);
  useLayoutEffect(()=>()=>{photoAttempt.current++;filePreparationRef.current=null;},[]);
  const recoverable=jpegRecovery?.key===key&&jpegRecovery.file===file;
  async function prepareJpegCopy(){
    if(filePreparationRef.current||!recoverable||preparingJpeg||saving||lock.current)return;
    const attempt=++photoAttempt.current,source=file;
    setPreparingJpeg(true);setSaveError('');
    try{
      const copy=await prepareDeviceFile(()=>prepareChatJpeg(source));
      if(attempt!==photoAttempt.current||currentDraftKey.current!==key||readDraft(key).file!==source)return;
      editDraft(key,{file:copy});setJpegRecovery(null);
      setJpegReady(copy);
    }catch(error){if(attempt===photoAttempt.current&&currentDraftKey.current===key&&readDraft(key).file===source){setJpegRecovery(null);setSaveError(error.message);}}
    finally{if(attempt===photoAttempt.current)setPreparingJpeg(false);}
  }
  const setMaterial = material=>editDraft(key,{material});
  const [attaching,setAttaching]=useState(false),[moving,setMoving]=useState(false),[moveBusy,setMoveBusy]=useState(false),[moveError,setMoveError]=useState('');
  const otherRegion=data.region==='kmv'?'domodedovo':'kmv';
  async function moveTopic(){
    if(moveBusy)return;setMoveBusy(true);setMoveError('');
    try{await api('topic/move?region='+data.region,{id:topic.id,region:otherRegion});setMoving(false);goto('topics',topic.id,'',otherRegion);}
    catch(e){setMoveError(e.message);}finally{setMoveBusy(false);}
  }
  async function removeMessage(){
    if(!deleting||markBusy)return;setMarkBusy(true);setMarkError('');
    const seq=deleting.seq;
    try{
      await api('message/delete?region='+data.region,{topic_id:deleting.topic_id,seq});
      setDeleting(null);setMessages(previous=>previous.filter(message=>message.seq!==seq));
      setPinned(previous=>previous?.seq===seq?null:previous);latestPage.current=null;reads.invalidate();
      await load();refresh();refreshActivity?.();
    }catch(e){setMarkError(e.message);}finally{setMarkBusy(false);}
  }
  const [contact,setContact]=useState(null),[messageInfo,setMessageInfo]=useState(null);
  const [panel,setPanel]=useState(null),[details,setDetails]=useState(false),[away,setAway]=useState(false);
  const composer=useRef(null),composerText=useRef(null),filePicker=useRef(null);
  const [leaving,setLeaving]=useState(false);
  const voiceInput=useRef(null),videoInput=useRef(null),camera=useRef(null);
  // Keep the system picker in the trusted tap, before any async module load.
  // WebView delegates video to Android; iOS reliably finalizes a camera file.
  const systemVideo=personal&&(onAppleMobile()||webViewCode()>=13);
  function openVideo(){
    if(directTool)return;
    setPanel(null);
    if(systemVideo){camera.current?.click();return;}
    videoInput.current=videoPress.current.current||{};
    setDirectTool('video');
  }
  function recorded(event){
    const file=event.target.files?.[0];event.target.value='';
    if(!file||lock.current||!personal||readOnly||selfMute||directTool)return;
    videoInput.current={file};
    setDirectTool('video');
  }
  const videoPress=useVoicePress(openVideo);
  function videoUnavailable(){
    // A system picker has already returned the only local copy. Only a
    // deliberate retry may load the preview again. Never reopen the camera.
    if(videoInput.current?.file){setDirectTool('video-retry');return;}
    closeVideo();setSaveError('Не удалось открыть камеру. Повторите попытку.');
  }
  function closeVideo(){
    videoPress.current.current?.dispose();videoInput.current=null;setDirectTool(null);
    focusComposerControl('.compose-video');
  }
  const voicePress=useVoicePress(()=>{
    if(directTool)return;
    voiceInput.current=voicePress.current.current;
    setPanel(null);setDirectTool('voice');
  });
  function closeVoice(){
    voicePress.current.current?.dispose();voiceInput.current=null;setDirectTool(null);
    focusComposerControl('.compose-record');
  }
  const mention=useMentionComposer({text:draft,spans:mentions,people,viewer:data.viewer.id,input:composerText,edit:values=>editDraft(key,values),shared});
  const focused=useRef(false),acknowledged=useRef(false),checkVisible=useRef(null);
  const feed=useRef(), sticking=useRef(true),read=useRef(0),alive=useRef(true),lock=useRef(false),readBusy=useRef(false);
  const readRequests=useRef(new Set()),sendRequest=useRef(null);
  const abortReads=useCallback(()=>{for(const request of readRequests.current)request.abort();readRequests.current.clear();},[]);
  useLayoutEffect(()=>()=>{alive.current=false;accessVersion.current++;reads.invalidate();abortReads();sendRequest.current?.abort();sendRequest.current=null;},[abortReads,reads]);
  const moreAfter=useRef(false),opened=useRef(false),pendingBoundary=useRef(0),consume=useRef(null);
  const [divider,setDivider]=useState(null),[personalMark,setPersonalMark]=useState(null);
  const lastReceipt=useRef(receipt),readAllLock=useRef(false);
  const [readingAll,setReadingAll]=useState(false);
  useLayoutEffect(()=>{
    if(receipt===lastReceipt.current)return;
    lastReceipt.current=receipt;
    if(receipt.topic_id!==topic.id)return;
    read.current=Math.max(read.current,receipt.seq);
    if(consume.current?.signature===receipt.marker)consume.current=null;
    if(personalMark&&personalMark.signature!==receipt.marker)return;
    setPersonalMark(null);
    if(pendingBoundary.current<=receipt.seq)pendingBoundary.current=0;
    setDivider(previous=>previous<=receipt.seq?null:previous);
  },[receipt,topic.id,personalMark]);
  const visiblePlace=useRef(null);
  const rememberPlace=useCallback(()=>{
    const el=feed.current;if(!el||sticking.current)return;
    const top=el.getBoundingClientRect().top;
    const row=[...el.querySelectorAll('[data-message-seq]')].find(row=>row.getBoundingClientRect().bottom>top);
    if(row)visiblePlace.current={row,offset:row.getBoundingClientRect().top-top};
  },[]);
  const [historyPlace,setHistoryPlace]=useState(null),restoredPlace=useRef(null);
  useLayoutEffect(()=>{
    const el=feed.current;
    if(!el)return;
    if(historyPlace&&historyPlace!==restoredPlace.current){
      restoredPlace.current=historyPlace;
      if(historyPlace.feed===el){
        const row=el.querySelector('[data-message-seq="'+historyPlace.seq+'"]');
        // Correct only the residual displacement, including native scroll anchoring.
        el.scrollTop=row?el.scrollTop+row.getBoundingClientRect().top-el.getBoundingClientRect().top-historyPlace.offset:
          historyPlace.top+el.scrollHeight-historyPlace.height;
      }
    }
    if(anchor&&!focused.current){
      const target=el.querySelector('[data-message-seq="'+anchor+'"]');
      if(target){
        el.scrollTop+=target.getBoundingClientRect().top-el.getBoundingClientRect().top-(el.clientHeight-target.getBoundingClientRect().height)/2;
        focused.current=true;
      }
    }
  },[messages,historyPlace,anchor]);
  useLayoutEffect(()=>{
    const el=feed.current;
    if(!el||!pendingBoundary.current)return;
    const line=el.querySelector('.unread-divider');
    if(!line)return;
    pendingBoundary.current=0;
    el.scrollTop+=line.getBoundingClientRect().top-el.getBoundingClientRect().top-6;
    sticking.current=!moreAfter.current&&el.scrollHeight-el.scrollTop-el.clientHeight<2;
    setAway(!sticking.current);rememberPlace();
  },[messages,divider,rememberPlace]);
  const committedTail=useRef(0),tailSeq=messages.at(-1)?.seq||0;
  useLayoutEffect(()=>{
    const newTail=tailSeq>committedTail.current;
    committedTail.current=tailSeq;
    // Follow a new tail only after React commits its rows.
    if(newTail&&sticking.current&&!anchor&&feed.current)feed.current.scrollTop=feed.current.scrollHeight;
  },[tailSeq,anchor]);
  useEffect(()=>{
    const el=feed.current;
    if(!el||!window.ResizeObserver)return;
    const observer=new ResizeObserver(()=>{
      if(sticking.current&&!anchor)el.scrollTop=el.scrollHeight;
      else{
        const place=visiblePlace.current;
        if(place?.row.isConnected){
          const drift=place.row.getBoundingClientRect().top-el.getBoundingClientRect().top-place.offset;
          if(Math.abs(drift)>1)el.scrollTop+=drift;
        }
      }
    });
    observer.observe(el);el.querySelectorAll('[data-message-seq]').forEach(row=>observer.observe(row));rememberPlace();
    return ()=>observer.disconnect();
  },[anchor,messages,rememberPlace]);
  useEffect(()=>{
    if(!panel)return;
    const outside=e=>{if(!composer.current?.contains(e.target))setPanel(null);};
    const escape=e=>{
      if(e.key!=='Escape')return;
      e.preventDefault();
      composer.current?.querySelector('[aria-controls="message-'+panel+'"]')?.focus({preventScroll:true});
      setPanel(null);
    };
    document.addEventListener('pointerdown',outside);
    document.addEventListener('keydown',escape);
    return ()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);};
  },[panel]);
  function togglePanel(which,event){
    mention.dismiss();
    setPanel(previous=>previous===which?null:which);
    if(event.detail===0&&panel!==which){
      focusComposerControl('#message-'+which+' button');
    }
  }
  // The keyboard may already have returned to the caption before the next frame.
  function focusComposerControl(selector){
    const from=document.activeElement;
    requestAnimationFrame(()=>{
      if(document.activeElement!==from&&document.activeElement!==document.body)return;
      composer.current?.querySelector(selector)?.focus({preventScroll:true});
    });
  }
  function keepCaret(event){
    if(document.activeElement===composerText.current&&event.target.closest('button'))event.preventDefault();
  }
  function pickAttachment(accept,camera=false){
    setPanel(null);
    const input=filePicker.current;
    if(!input||lock.current)return;
    // Keep the system picker in the trusted click, even after a camera cancellation.
    input.accept=accept;
    input.multiple=!camera;
    if(camera)input.setAttribute('capture','environment');
    else input.removeAttribute('capture');
    input.click();
  }
  // A refresh of the latest messages cannot repair a missing older page.
  const [historyFault,setHistoryFault]=useState(null);
  const historyRequest=useRef(null);
  // A tail refresh cannot recover an interrupted cursor. Keep that
  // cursor until the requested page itself has been merged. One timer and
  // one link event at most, even if subsequent requests keep failing.
  const cursorRecovery=useRef({}),tailRecovery=useRef(false);
  useEffect(()=>{
    if(!historyFault){cursorRecovery.current={};return;}
    const {before,error}=historyFault;
    if(older||!transientReadError(error))return;
    if(cursorRecovery.current.before!==before)cursorRecovery.current={before,attempts:0};
    const cursor=cursorRecovery.current;
    if(cursor.attempts>=2)return;
    const wake=()=>{
      if(!alive.current||document.hidden||historyRequest.current||cursor!==cursorRecovery.current)return;
      cursor.attempts++;
      void loadEarlier(before,true);
    };
    const stop=onReadRecovery(wake);
    const timer=cursor.attempts===0?setTimeout(()=>{if(navigator.onLine!==false)wake();},700):null;
    return ()=>{stop();clearTimeout(timer);};
  },[historyFault,older]);
  useEffect(()=>{
    if(!fault){tailRecovery.current=false;return;}
    if(tailRecovery.current)return;
    const timer=setTimeout(()=>{
      if(alive.current&&!document.hidden&&navigator.onLine!==false&&reads.retryable()){
        tailRecovery.current=true;void load(0,true);
      }
    },650);
    return ()=>clearTimeout(timer);
  },[fault,reads]);
  const fetchPage=useCallback(async(before,current,signal)=>{
    const revision=++pinRequest.current,access=accessVersion.current,controller=signal?null:new AbortController();
    if(controller)readRequests.current.add(controller);
    const available=()=>alive.current&&current()&&access===accessVersion.current;
    try{
      if(!available())return;
      const opening=!before&&!anchor&&!opened.current&&latest.current!==topic.id;
      const after=!before&&!anchor&&moreAfter.current&&lastVisibleSeq.current;
      const path='thread?region='+data.region+'&id='+encodeURIComponent(topic.id)+(before?'&before='+before:anchor?'&around='+anchor:opening?'&open=unread':after?'&after='+after:'');
      const previous=before||after?null:latestPage.current;
      const initial=before?!historyRequest.current?.retrying:!opened.current&&reads.opening();
      const page=await readChatPage(path,previous,signal||controller.signal,status=>{if(!before&&available())reads.response(status);},initial,before?undefined:reads.progress,before?undefined:reads.canReplace);
      if(!available())return;
      if(!before){
        opened.current=true;latest.current=null;latestPage.current=after||(opening&&page.value.first_unread!==null)?null:page;
        moreAfter.current=Boolean(page.value.more_after);
        if(moreAfter.current||after){sticking.current=false;setAway(true);}
        if(opening&&page.value.first_unread){
          pendingBoundary.current=page.value.first_unread;sticking.current=false;
          setDivider(page.value.first_unread);setPersonalMark(page.value.marker);consume.current=page.value.marker;
        }
      }
      const r=page.value,seq=r.messages.at(-1)?.seq||0;
      if(r.archive_anchor&&!focused.current){focused.current=true;setArchive(r.archive_anchor);}
      if(revision===pinRequest.current){
        if(personal)setPeerReadThrough(r.peer_read_through||0);
        setPinned(previous=>shareSnapshot(previous,r.pinned||null));
        setParticipantCount(r.participant_count??null);
        setModeration(previous=>shareSnapshot(previous,r.moderation||{can_manage:false,self:null}));
        if(!r.moderation?.can_manage)setManageMutes(false);
      }
      if(page!==previous){
        const freshTail=!before&&!anchor&&sticking.current&&lastVisibleSeq.current>0&&
          r.more&&r.messages[0]?.seq>lastVisibleSeq.current+1;
        setRanges(previous=>!before&&!anchor&&!after&&!r.messages.length?[]:mergeThreadRanges(freshTail?[]:previous,r,before));
        if(before&&feed.current){
          const el=feed.current,rect=el.getBoundingClientRect();
          const row=[...el.querySelectorAll('[data-message-seq]')].find(row=>row.getBoundingClientRect().bottom>rect.top);
          setHistoryPlace({feed:el,seq:row?.dataset.messageSeq,offset:row?row.getBoundingClientRect().top-rect.top:0,
            height:el.scrollHeight,top:el.scrollTop});
        }
        const bounds=threadPageBounds(r,before,anchor);
        const from=after||bounds.from,to=after&&r.more_after?seq:bounds.to;
        setMessages(previous=>mergeMessages(freshTail?[]:previous,r.messages,from,to));setLoaded(true);
        if(!before)lastVisibleSeq.current=Math.max(lastVisibleSeq.current,seq);
      }
      if(before)setHistoryFault(null);
      else setFault('');
      read.current=Math.max(read.current,r.read_through||0);
      checkVisible.current?.();
    }catch(e){
      if(!available()||e.cancelled)return;
      if(!before)reads.failed(e);
      const denied=[401,403,404].includes(e.status);
      if(before&&!denied)setHistoryFault({before,message:e.message,error:e});
      else setFault(e.message);
      if(denied){
        setHistoryFault(null);
        historyRequest.current=null;setOlder(false);accessVersion.current++;reads.invalidate(e);abortReads();latestPage.current=null;
        moreAfter.current=false;opened.current=false;consume.current=null;setDivider(null);setPersonalMark(null);acknowledged.current=false;read.current=0;lastVisibleSeq.current=0;
        setMessages([]);setPinned(null);setPeerReadThrough(0);setActionMessage(null);setForwarding(null);setEditing(null);setDeleting(null);setModeration(null);setParticipantCount(null);setManageMutes(false);setRanges([]);
      }
    }finally{readRequests.current.delete(controller);}
  },[topic.id,personal,data.region,data.viewer.id,anchor,reads,abortReads]);
  const load=useCallback((before=0,join=false,queue=false)=>before?fetchPage(before,()=>true):reads.run((current,signal)=>fetchPage(0,current,signal),join,queue),[reads,fetchPage]);
  const loadEarlier=useCallback(async(before,retrying=false)=>{
    const ticket={before,retrying};
    historyRequest.current=ticket;setOlder(true);
    try{await load(before);}finally{
      if(ticket===historyRequest.current){historyRequest.current=null;if(alive.current)setOlder(false);}
    }
  },[load]);
  useEffect(()=>{alive.current=true;
    const pauseHistory=()=>{
      if(historyRequest.current){
        setHistoryFault({before:historyRequest.current.before,message:'Загрузка истории прервалась.',error:{}});
      }
    };
    const stop=pollWhileVisible(5000,()=>reads.poll(()=>load(0,true)),()=>{pauseHistory();accessVersion.current++;reads.invalidate();abortReads();});
    const reconnect=()=>{
      if(!document.hidden)reads.reconnect(()=>{
        if(document.hidden)return;
        void load(0,true);
        const pending=historyRequest.current;
        if(pending)void loadEarlier(pending.before);
      },()=>{accessVersion.current++;abortReads();});
    };
    window.addEventListener('online',reconnect);
    const stopNetwork=navigator.connection&&watchNetworkChange(navigator.connection,reconnect);
    const onPush=({data:notice})=>{
      if(!document.hidden&&notice?.kind==='okta-chat'&&(notice.room===topic.id||(publishing&&notice.category==='news')))load(0,true,true);
    };
    navigator.serviceWorker?.addEventListener('message',onPush);
    return ()=>{window.removeEventListener('online',reconnect);stopNetwork?.();navigator.serviceWorker?.removeEventListener('message',onPush);alive.current=false;accessVersion.current++;reads.invalidate();abortReads();stop();};
  },[load,loadEarlier,reads,topic.id,publishing,abortReads]);
  useEffect(()=>{
    const root=feed.current;
    if(!root||!messages.length)return;
    let active=true,timer=0;
    const visible=new Set();
    function queue(){
      if(active&&!timer&&!document.hidden)timer=setTimeout(confirm,140);
    }
    async function confirm(){
      timer=0;
      if(!active||document.hidden||readBusy.current)return;
      const bounds=root.getBoundingClientRect();
      if(!bounds.width||!bounds.height)return;
      const viewport=window.visualViewport;
      const top=Math.max(bounds.top,viewport?.offsetTop||0),left=Math.max(bounds.left,viewport?.offsetLeft||0);
      const bottom=Math.min(bounds.bottom,viewport?viewport.offsetTop+viewport.height:innerHeight);
      const right=Math.min(bounds.right,viewport?viewport.offsetLeft+viewport.width:innerWidth);
      let seq=0,marker=null;
      for(const row of visible){
        const box=row.getBoundingClientRect();
        if(box.bottom>top+1&&box.top<bottom-1&&box.right>left&&box.left<right){
          seq=Math.max(seq,Number(row.dataset.messageSeq));
          if(consume.current?.seq===Number(row.dataset.messageSeq))marker=consume.current;
        }
      }
      if(!seq||!marker&&(anchor?acknowledged.current:seq<=read.current))return;
      readBusy.current=true;
      const access=accessVersion.current,controller=new AbortController();readRequests.current.add(controller);
      try{
        await readChatReceipt('read?region='+data.region,{topic_id:topic.id,seq,...marker&&{marker:marker.signature}},controller.signal);
        if(!alive.current||access!==accessVersion.current)return;
        read.current=Math.max(read.current,seq);
        if(marker&&consume.current===marker){consume.current=null;setPersonalMark(null);}
        navigator.serviceWorker?.getRegistration().then(reg=>reg?.active?.postMessage({kind:'okta-chat-read',room:publishing?announcementRoom:topic.id,seq,region:topic.kind==='topic'?data.region:'global'})).catch(()=>{});
        if(anchor)acknowledged.current=true;
        // A committed receipt supersedes any snapshot requested before it.
        refresh();refreshActivity();checkVisible.current?.();
      }catch{/* The next visible poll retries a receipt. */}
      finally{readRequests.current.delete(controller);readBusy.current=false;}
    }
    const rows=anchor?root.querySelectorAll('#chat-msg-'+anchor):root.querySelectorAll('[data-message-seq]');
    const observer=window.IntersectionObserver&&new IntersectionObserver(entries=>{
      for(const entry of entries){
        if(entry.isIntersecting)visible.add(entry.target);else visible.delete(entry.target);
      }
      queue();
    },{root});
    if(observer)rows.forEach(row=>observer.observe(row));
    else{rows.forEach(row=>visible.add(row));root.addEventListener('scroll',queue,{passive:true});}
    checkVisible.current=queue;queue();
    document.addEventListener('visibilitychange',queue);
    return ()=>{
      active=false;clearTimeout(timer);observer?.disconnect();root.removeEventListener('scroll',queue);
      document.removeEventListener('visibilitychange',queue);checkVisible.current=null;
    };
  },[messages,topic.id,data.region,anchor,refresh,refreshActivity]);
  const mutedUntil=selfMute?.until,muted=Boolean(selfMute);
  useEffect(()=>{
    if(!mutedUntil)return;
    const timer=setTimeout(load,Math.max(0,mutedUntil-Date.now())+200);
    return ()=>clearTimeout(timer);
  },[mutedUntil,load]);
  useEffect(()=>{if(muted){setSaveError('');setPanel(null);setAttaching(false);}},[muted]);
  async function mark(action,enabled,message=null){
    if(markLock.current)return;
    markLock.current=true;setMarkBusy(true);setMarkError('');
    try{
      const result=await api(action+'?region='+data.region,{topic_id:topic.id,enabled,...message&&{seq:message.seq}});
      if(!alive.current)return;
      if(action==='message/unread'){
        consume.current=null;setPersonalMark(result.marker);setDivider(result.marker?.seq||null);
      }
      if(action==='message/pin')await load();
      await refresh();setActionMessage(null);
    }catch(e){if(alive.current)setMarkError(e.message);}
    finally{markLock.current=false;if(alive.current)setMarkBusy(false);}
  }
  async function send(e){e.preventDefault();if(directTool==='scheduled'||reply?.blocked||currentDraftKey.current!==key||filePreparationRef.current?.key===key||lock.current||preparingJpeg||photoPending||readOnly||!moderation||selfMute||fileHint&&!file||!draft.trim()&&!material&&!file)return;
    lock.current=true;setSaving(true);setSaveError('');setJpegRecovery(null);
    const submitted=e.currentTarget?.form||e.currentTarget;
    let outgoing;const controller=new AbortController();sendRequest.current=controller;
    try {
      outgoing=prepareSend(key);
      if((outgoing.replyRef??null)!==(reply?.ref??null))return;
      if(reply?.verify&&(!await reply.verify(controller.signal)||readDraft(key).token!==outgoing.token))return;
      const payload={topic_id:topic.id,token:outgoing.token,...normalizedMessage(outgoing),material_id:outgoing.material||null,...reply&&{reply_to:reply.seq,reply_part:reply.part}};
      if(outgoing.file){
        if(chatMediaType(outgoing.file.name))payload.delivery='media';
        else if(personal){await prepareChatLocalFile(()=>saveLocalFile(data.viewer.id,outgoing.token,outgoing.file),controller.signal);payload.delivery='device';}
        for(let attempt=0;;attempt++){
          const selected=outgoing.files||[outgoing.file];
          if(selected.reduce((sum,file)=>sum+file.size,0)>chatFileLimit)throw Error('Размер сообщения превышает 15 МБ. Подготовьте фото заново.');
          const form=new FormData();form.set('message',JSON.stringify(payload));for(const file of selected)form.append('file',file,file.name);
          try{await writeChatMessage('chat-file-message?'+new URLSearchParams({region:data.region,topic:topic.id}),form,{signal:controller.signal,file:true});break;}
          catch(error){
            const index=selected.length===1?0:error.fileIndex;
            if(attempt||!Number.isInteger(index)||index<0||index>=selected.length||!safePhotoRejection(error,selected[index]))throw error;
            const rest=selected.reduce((sum,file,i)=>sum+(i===index?0:file.size),0),copy=await prepareCompatiblePhoto(selected[index],chatFileLimit-rest,{force:true});
            if(controller.signal.aborted||currentDraftKey.current!==key||!alive.current)throw Object.assign(Error('Отправка отменена.'),{cancelled:true});
            const next=nameLivePhotoCopy(selected.map((file,i)=>i===index?copy:file));if(copy===selected[index])throw error;
            if(!replaceRejectedDraftPhotos(key,outgoing.token,next))throw Object.assign(Error('Черновик изменён.'),{cancelled:true});
            outgoing={...outgoing,file:next[0],files:next.length>1?next:undefined};
          }
        }
      }else await writeChatMessage('message?region='+data.region,payload,{signal:controller.signal});
      if(!alive.current||currentDraftKey.current!==key||sendRequest.current!==controller)return;
      const sameDraft=readDraft(key).token===outgoing.token;
      finishSend(key,outgoing.token,topic.kind==='topic'?otherKey:null);
      if(sameDraft){
        submitted?.dispatchEvent(new Event('desk-composer-sent',{bubbles:true}));
        setReply(current=>current?.seq===reply?.seq?null:current);setAttaching(false);setPanel(null);
      }
      moreAfter.current=false;sticking.current=true;setAway(false);
      if(anchor){latest.current=topic.id;goto('topics',topic.id,'',data.region);void refresh({join:true});}
      else void load().then(()=>{if(alive.current)void refresh({join:true});});
    }
    catch(err){if(alive.current&&currentDraftKey.current===key){
      if(!outgoing)setSaveError('Не удалось подготовить сообщение. Попробуйте ещё раз.');
      else if(!outgoing.files&&!isPreparedPhoto(outgoing.file)&&canPrepareChatJpeg(err,outgoing.file)&&readDraft(key).file===outgoing.file){setSaveError('');setJpegRecovery({key,file:outgoing.file});}
      else setSaveError(err.message);
      if(err.status===403)void load();
    }}finally{if(sendRequest.current===controller)sendRequest.current=null;lock.current=false;if(alive.current)setSaving(false);}
  }
  async function sendSticker(sticker){
    if(reply?.blocked||lock.current||readOnly||!moderation||selfMute)return;
    lock.current=true;setSaving(true);setSaveError('');
    const controller=new AbortController();sendRequest.current=controller;
    const tokenKey=topic.id+'/'+sticker.id+(reply?.ref?'/'+reply.seq+'/'+(reply.part??''):'');
    try{
      let outgoing=stickerTokens.current.get(tokenKey);
      if(!outgoing){outgoing=crypto.randomUUID();stickerTokens.current.set(tokenKey,outgoing);}
      if(reply?.verify&&!await reply.verify(controller.signal))return;
      await writeChatMessage('message?region='+data.region,{topic_id:topic.id,token:outgoing,body:stickerBody(sticker.id),mentions:[],material_id:null,...reply&&{reply_to:reply.seq,reply_part:reply.part}},{signal:controller.signal,sticker:true});
      if(!alive.current||currentDraftKey.current!==key||sendRequest.current!==controller)return;
      setReply(current=>current?.seq===reply?.seq?null:current);setPanel(current=>current==='stickers'?null:current);moreAfter.current=false;sticking.current=true;setAway(false);
      stickerTokens.current.delete(tokenKey);
      void load().then(()=>{if(alive.current)void refresh({join:true});});
    }catch(err){if(alive.current){setSaveError(err.message);if(err.status===403)void load();}}
    finally{if(sendRequest.current===controller)sendRequest.current=null;lock.current=false;if(alive.current)setSaving(false);}
  }
  function afterDirectSend(){
    if(!alive.current)return;voiceInput.current=null;videoInput.current=null;setReply(null);setDirectTool(null);moreAfter.current=false;sticking.current=true;setAway(false);
    if(anchor){latest.current=topic.id;goto('topics',topic.id,'',data.region);refresh();}else load().then(updated=>{if(alive.current&&!updated)refresh();});
  }
  function insertEmoji(emoji) {
    const input = composerText.current;
    if (!input) return;
    const start = input.selectionStart, end = input.selectionEnd;
    const updated = draft.slice(0,start) + emoji + draft.slice(end);
    if (updated.length > 4000) {
      setSaveError('В сообщении уже достигнут предел в 4000 знаков.');
      return;
    }
    editDraft(key,{text:updated,mentions:moveSpans(draft,updated,mentions,start+emoji.length)});
    setSaveError('');
    setPanel(null);
    input.focus({preventScroll:true});
    requestAnimationFrame(() => {
      if (!input.isConnected) return;
      input.setSelectionRange(start + emoji.length, start + emoji.length);
    });
  }
  const sendLabel=publishing?'Опубликовать объявление':'Отправить сообщение';
  const purpose=roomPurpose(topic.id);
  const subtitle=publishing?'Оба региона':personal?roleName(members.find(p=>p.id===topic.peer_id)):regular?chatRegions[data.region]+(common||purpose?'':' · '+areas[topic.area]):group?'Участников: '+topic.group_members.length:nested?'Группа «'+topic.parent_title+'» · участников: '+topic.group_members.length:'Закрытый чат';
  const RemovalIcon=common?(topic.personal_hidden?Eye:EyeOff):Trash2;
  const pinLabel=topic.pinned?'Открепить тему':'Закрепить тему';
  const today=cafeDay();
  const reactTo=useCallback(async(message,chosen)=>{
    if(markLock.current)return;
    const emoji=message.reactions?.some(r=>r.mine&&r.emoji===chosen)?null:chosen;
    markLock.current=true;setMarkBusy(true);setMarkError('');
    try{
      const result=await api('message/reaction?region='+data.region,{topic_id:topic.id,seq:message.seq,emoji});
      if(!alive.current)return;
      reads.invalidate();latestPage.current=null;
      setMessages(previous=>previous.map(item=>item.seq===result.seq?{...item,reactions:result.reactions}:item));
      setActionMessage(null);
    }catch(error){if(alive.current)setMarkError(error.message);}
    finally{markLock.current=false;if(alive.current)setMarkBusy(false);}
  },[topic.id,data.region,reads]);
  const copyable=actionMessage&&actionMessage.body&&!actionMessage.voice_note&&!actionMessage.video_note&&!isStickerBody(actionMessage.body);
  const reactionMessage=actionMessage&&(messages.find(m=>m.seq===actionMessage.seq)||actionMessage);
  const ownReaction=reactionMessage?.reactions?.find(r=>r.mine)?.emoji;
  const chooseReply=useCallback(message=>{setReply(message);setActionMessage(null);setPanel(null);requestAnimationFrame(()=>composerText.current?.focus({preventScroll:true}));},[setReply]);
  const canReply=moderation&&!selfMute&&!readOnly;
  const hasOutbox=moderation&&!common&&!publishing&&!mirror&&!topic.official&&(participates||textOnly);
  const canSchedule=hasOutbox&&canReply&&participates;
  const showRecorders=personal&&!textOnly&&!draft.trim()&&!material&&!fileHint&&!preparingFile&&!saving;
  function openSchedule(){
    if(!hasOutbox||directTool||lock.current||saving)return;
    mention.dismiss();setPanel(null);setDirectTool('scheduled');
  }
  const schedulePress=useSchedulePress(canSchedule&&!directTool&&!saving,openSchedule);
  const scheduleButton=hasOutbox&&<IconButton className="compose-schedule" icon={Clock} label="Отложенные сообщения"
    title={canSchedule?'Отправить позже или посмотреть очередь':'Отложенные сообщения'} aria-haspopup="dialog"
    disabled={saving} onClick={openSchedule}/>;
  const jumpToMessage=useCallback(seq=>{
    if(anchor===seq)feed.current?.querySelector('[data-message-seq="'+seq+'"]')?.scrollIntoView({block:'center'});
    else goto('topics',topic.id,'',data.region,seq);
  },[topic.id,data.region,anchor]);
  const openMessageMenu=useCallback(message=>{setReactionPalette(false);setSelectingText(false);setMarkError('');setActionMessage(message);},[]);
  // A move can interrupt local file preparation. Resume only the unfinished
  // selection once when returning to its slot, never a finished upload.
  useEffect(()=>{
    const saved=readDraft(key);
    if(otherKey&&saved.photoPending&&saved.file&&!filePreparationRef.current)void chooseComposerFiles(saved.files||[saved.file]);
  },[key]);
  async function chooseComposerFile(selected){
    if(!selected||saving||lock.current||currentDraftKey.current!==key)return;
    const turn=++photoAttempt.current,selection={turn,key,file:selected};
    // Close the submit race before the first asynchronous read or React commit.
    filePreparationRef.current=selection;setFilePreparation(selection);setPhotoProgress('');editDraft(key,{file:selected,photoPending:true,photoReduction:null});
    setPreparingJpeg(false);setJpegRecovery(null);setJpegReady(null);setSaveError('');
    const current=()=>alive.current&&turn===photoAttempt.current&&currentDraftKey.current===key;
    try{
      if(!selected.size)throw Error('Выберите непустой файл.');
      selected=(await prepareUploadFile(selected)).file;
      if(!current())return;
      let summary=null;if(chatMediaType(selected.name).startsWith('image/')){summary=await preparePhotoCollection([selected],(i,n)=>{if(current())setPhotoProgress('Готовим фото '+i+' из '+n+'…');});selected=summary.files[0];}else if(!selected.size||selected.size>chatFileLimit)throw Error('Файл должен помещаться в 15 МБ. Видео автоматически не сжимаем.');
      if(!current())return;
      // An explicit rejected selection leaves the visible original available for
      // a deliberate retry, including the existing JPEG recovery workflow.
      if(!chatFileType(selected.name)){setSaveError('Выберите фото, видео, обычный PDF или текстовый файл TXT/CSV.');return;}
      editDraft(key,{file:selected,photoPending:false,photoReduction:summary?.reduced?{originalSize:summary.originalSize,size:summary.size}:null});setSaveError('');
    }catch(error){
      if(current())setSaveError(error.message||'Не удалось подготовить файл. Выберите его снова.');
    }finally{
      if(current()&&filePreparationRef.current===selection){filePreparationRef.current=null;setFilePreparation(null);}
    }
  }
  async function chooseComposerFiles(selected,append=false){
    if(!selected.length||saving||lock.current||currentDraftKey.current!==key)return;
    if(selected.length===1&&!append)return chooseComposerFile(selected[0]);
    const prior=readDraft(key),previous=append?(prior.files||(prior.file&&chatMediaType(prior.file.name)?[prior.file]:[])):[];
    const combined=[...previous,...selected];
    if(combined.length>chatAlbumCount){setSaveError('В одном сообщении можно отправить до 10 фото.');return;}
    const turn=++photoAttempt.current,selection={turn,key,file:{name:'Фотографии · '+combined.length}};
    filePreparationRef.current=selection;setFilePreparation(selection);setJpegRecovery(null);setSaveError('');editDraft(key,{files:combined,photoPending:true,photoReduction:null});setPhotoProgress('');
    const current=()=>alive.current&&turn===photoAttempt.current&&currentDraftKey.current===key;
    try{
      const summary=await preparePhotoCollection(combined,(i,n)=>{if(current())setPhotoProgress('Готовим фото '+i+' из '+n+'…');});
      if(current())editDraft(key,{files:summary.files,photoPending:false,photoReduction:summary.reduced?{originalSize:summary.originalSize,size:summary.size}:null});
    }catch(error){if(current())setSaveError(error.message||'Не удалось подготовить фото. Набор и текст сохранены.');}
    finally{if(current()&&filePreparationRef.current===selection){filePreparationRef.current=null;setFilePreparation(null);}}
  }
  function pasteComposerFile(event){
    let files=Array.from(event.clipboardData?.files||[]);
    if(!files.length)files=Array.from(event.clipboardData?.items||[]).filter(item=>item.kind==='file').map(item=>item.getAsFile()).filter(Boolean);
    if(!files.length){mention.props.onPaste?.(event);return;}
    event.preventDefault();chooseComposerFiles(files,Boolean(readDraft(key).file&&chatMediaType(readDraft(key).file.name)));
  }
  return <section className="thread" data-update-sensitive={directTool==='video'||directTool==='video-retry'||undefined} aria-label={roomCaption(topic)}><header className="thread-head" data-room-purpose={purpose||undefined}><IconButton icon={ChevronLeft} label={nested?'Темы группы':personal?'Личные переписки':'Список тем'} className="mobile-back" onClick={()=>{if(nested){goto('topics',topic.parent_id);openGroupTopics?.();}else backToChatList();}}/>
    {personal?<button type="button" className="text-button" aria-label="Профиль собеседника" onClick={()=>setContact(topic.peer_id)}><Avatar chat id={topic.peer_id} version={topic.peer_avatar_version} name={topic.title}/></button>:group?<Avatar kind="group" id={topic.id} version={topic.avatar_version} name={topic.title}/>:<TopicIcon topic={topic}/>}<div className="row-copy"><h2><button type="button" className="thread-topic-title topic-press-target" {...titlePress}><span>{publishing?'Новости':topic.title}</span>{topic.muted&&<BellOff className="chat-muted-indicator" size={16} role="img" aria-label="Без звука"/>}</button></h2><small>{purpose&&purpose+' · '}{!publishing&&participantCount>0&&`${participantLabel(participantCount)} · `}{subtitle}{moderation?.bot_reader&&" · Доступно API-боту"}</small></div>
    {!common&&regular&&(brew||!topic.department_access)&&canDo(data.viewer,'topics.pin')&&<button type="button" className="topic-pin-toggle" title={pinLabel} aria-label={pinLabel} disabled={markBusy} aria-pressed={Boolean(topic.pinned)}
      onClick={()=>mark('topic/pin',!topic.pinned)}>{topic.pinned?<PinOff size={18}/>:<Pin size={18}/>}<span>{pinLabel}</span></button>}
    {group&&<GroupTopicsToggle unread={topicUnread} onClick={openGroupTopics}/>}
    <IconButton icon={Search} label="Поиск в теме" onClick={()=>openSearch?.(topic)}/>
    <IconButton icon={Ellipsis} label="Параметры чата" onClick={()=>setDetails(true)}/></header>
    {contact&&<StaffContact key={data.viewer.id+'/'+data.viewer.active_format+'/'+data.region+'/'+topic.id+'/'+contact} id={contact} topic={topic.id} chat={{data,topic,refresh,blocked:()=>{
      if(saving||lock.current)return 'Дождитесь окончания отправки в текущем чате.';
      const current=readDraft(key);
      if(filePreparationRef.current||preparingJpeg||current.file||current.fileHint||current.material)return 'Перед переходом отправьте или уберите вложения в текущем чате. Текст черновика останется здесь.';
      if(panel==='stickers')return 'Сначала завершите работу со стикерами и закройте панель, чтобы не потерять выбранное изображение.';
      if(reply)return 'Сначала отправьте или отмените ответ на сообщение. Текст черновика останется здесь.';
      return '';
    }}} onClose={()=>setContact(null)}/>}
    {topicMenu&&<ChatTopicMenu readAll={readAll} refreshActivity={refreshActivity} data={data} topic={topic} viewer={data.viewer} region={data.region} refresh={refresh} close={()=>setTopicMenu(false)}/>}
    {inviting&&<GroupForm data={data} topic={nested?data.rooms.find(room=>room.id===topic.parent_id&&room.kind==='private_group'):topic} refresh={refresh} close={()=>setInviting(false)}/>}
    {systemVideo&&!readOnly&&!selfMute&&<input hidden type="file" accept="video/*" capture="user" aria-label="Снять видеокружок" ref={camera} onChange={recorded}/>}
    {personal&&directTool==='video-retry'&&!readOnly&&!selfMute&&<Dialog title="Видеокружок" onClose={closeVideo}>
      <p role="alert">Не удалось открыть запись. Нажмите «Повторить», чтобы посмотреть снятое видео.</p>
      <div className="button-row">
        <button type="button" className="button primary" onClick={()=>setDirectTool('video')}>Повторить</button>
        <button type="button" className="button secondary" onClick={closeVideo}>Отмена</button>
      </div>
    </Dialog>}
    {personal&&directTool==='video'&&!readOnly&&!selfMute&&<PageContent><VideoRecorder onUnavailable={videoUnavailable} key={topic.id} topic={topic} press={videoInput.current} replyTo={reply?.seq} replyPart={reply?.part} onClose={closeVideo} onSent={afterDirectSend}/></PageContent>}
    {hasOutbox&&directTool==='scheduled'&&<Dialog title="Отложенные сообщения" className="schedule-dialog" busy={scheduleBusy}
      onClose={()=>{setDirectTool(null);focusComposerControl('.compose-schedule');}}>
      <ScheduledMessages key={key} topic={topic} region={data.region} draftKey={key} otherKey={otherKey} draft={current}
        reply={Boolean(reply)} writable={canSchedule} onBusyChange={setScheduleBusy} onDelivered={load}/>
    </Dialog>}
    {archive&&<RegionalArchive topic={topic} data={data} anchor={typeof archive==='number'?archive:0} close={()=>setArchive(false)}/>}
    {details&&<Dialog title={roomCaption(topic)} className={group||nested?"group-details":""} busy={readingAll} onClose={()=>{if(!readAllLock.current)setDetails(false);}}>
      <div className="group-details-content">      {(topic.description!==topic.title&&(topic.description||!(group||nested)))&&<p className="thread-description">{topic.description||subtitle}</p>}
      {['topic','department','lead'].includes(topic.kind)&&<ChatParticipants topic={topic} refresh={refresh} roles={data.role_catalog}/>}
      {Boolean(topic.has_region_archive)&&<button className="button secondary" onClick={()=>{setDetails(false);setArchive(true);}}>Общий архив до разделения</button>}
      {(group||nested)&&<>{group&&topic.group_creator===data.viewer.id&&<GroupPhoto key={topic.id+'/'+(topic.avatar_revision||0)} kind="group" target={topic} refresh={refresh} onSaved={()=>setDetails(false)} onCancel={()=>setDetails(false)}/>}{canInviteGroup(topic,data.viewer)&&(!nested||data.rooms.some(room=>room.id===topic.parent_id&&room.kind==='private_group'))&&<button type="button" className="menu-choice" onClick={()=>{setDetails(false);setInviting(true);}}><span className="icon-tile all"><UserPlus size={21}/></span><span><strong>Добавить участников</strong></span></button>}<GroupMembers topic={topic} viewer={data.viewer} people={members} refresh={refresh}/>
      </>}{moderation?.bot_reader&&<p>Владелец разрешил API-боту читать сообщения этой темы.</p>}<div className="message-actions">
        <ReadAllButton details topic={topic} readAll={readAll} close={()=>setDetails(false)} busy={readingAll} setBusy={setReadingAll} requestLock={readAllLock}/>
        {!mirror&&moderation?.can_manage&&<button type="button" className="menu-choice" onClick={()=>{setDetails(false);setManageMutes(true);}}><span className="icon-tile all"><LockKeyhole size={21}/></span><span><strong>Кто может писать</strong></span></button>}
        <button type="button" className="menu-choice" onClick={()=>{setDetails(false);writeOwner();}}><span className="icon-tile all"><MailPlus size={21}/></span><span><strong>Анонимно владельцу</strong></span></button>
        {regular&&canDo(data.viewer,'topics.move')&&topic.region!=='both'&&<button type="button" className="menu-choice" onClick={()=>{setDetails(false);setMoving(true);}}><span className="icon-tile all"><MapPin size={21}/></span><span><strong>Перенести тему</strong></span></button>}
        {common&&data.viewer.can_remove_common_archive&&<button type="button" className="menu-choice danger" onClick={()=>{setDetails(false);setRemoving(true);}}><span className="icon-tile all"><Trash2 size={21}/></span><span><strong>Удалить архив для всех</strong></span></button>}
        {chatRemovalKind(topic,data.viewer)&&<button type="button" className={'menu-choice'+(common?'':' group-remove-action')} onClick={()=>{setDetails(false);setRemoving(true);}}><span className="icon-tile all"><RemovalIcon size={21}/></span><span><strong>{chatRemovalLabel(topic,chatRemovalKind(topic,data.viewer))}</strong></span></button>}
        {(group||nested)&&topic.group_members?.includes(data.viewer.id)&&topic.group_creator!==data.viewer.id&&
          <button className="menu-choice danger group-leave" type="button" onClick={()=>{setDetails(false);setLeaving(true);}}><LogOut size={18}/>Выйти из группы</button>}
      </div></div></Dialog>}
    {leaving&&<GroupLeave topic={topic} viewer={data.viewer} onClose={()=>{setLeaving(false);setDetails(true);}} onLeft={()=>{
      setLeaving(false);gotoChatView('direct');refresh();refreshActivity?.();
    }}/>}
    {manageMutes&&moderation?.can_manage&&<ChatModeration topic={topic} region={data.region} scope={regular?topic.title+' · '+chatRegions[data.region]:topic.title} onClose={()=>setManageMutes(false)}/>}
    {removing&&common&&data.viewer.can_remove_common_archive&&<CommonArchive close={()=>setRemoving(false)} done={()=>{setRemoving(false);goto('topics','','',data.region);refresh();refreshActivity?.();}}/>}
    {removing&&!common&&<ChatRemoval topic={topic} region={data.region} through={Math.max(topic.last_seq||0,messages.at(-1)?.seq||0)} onClose={()=>setRemoving(false)} onDone={()=>{
      setRemoving(false);if(nested)goto('topics',topic.parent_id);else if(personal||group)gotoChatView('direct');else goto('topics','','',data.region);
      refresh();refreshActivity?.();
    }}/>}
    {moving&&<Dialog title="Перенести тему?" onClose={()=>{if(!moveBusy)setMoving(false);}}><div className="detail-stack"><p>Тема «{topic.title}» и её сообщения будут во вкладке «{chatRegions[otherRegion]}». Отложенные сообщения в этой теме будут отменены.</p><FormError message={moveError}/><div className="button-row"><button className="button secondary" disabled={moveBusy} onClick={()=>setMoving(false)}>Отмена</button><button className="button primary" disabled={moveBusy} onClick={moveTopic}>Перенести</button></div></div></Dialog>}
    {pinned&&<button className="thread-pin" type="button" onClick={()=>jumpToMessage(pinned.seq)}><Pin size={16}/>
      <span><strong>Закреплённое сообщение</strong><small>{messageLabel(pinned.body)||pinned.file_name||pinned.material_title||'Прикреплённый материал'}</small></span></button>}
    {!actionMessage&&<FormError message={markError}/>}
    {forwarding&&<ForwardMessage topics={data.topics} rooms={data.rooms} message={forwarding} region={data.region} account={data.viewer.id} onClose={()=>setForwarding(null)} onSent={(result,region)=>{
      setForwarding(null);goto('topics',result.id,'',region,result.seq);refreshActivity?.();
    }}/>}
    {editing&&<EditMessage message={editing} region={data.region} close={()=>setEditing(null)} saved={async()=>{setEditing(null);await load();refresh();}}/>}
    {deleting&&<Dialog title="Удалить сообщение?" onClose={()=>{if(!markBusy)setDeleting(null);}}>
      <p>{deleting.file_name||deleting.voice_note?'Сообщение и его вложение будут удалены для всех участников. Отменить это действие нельзя.':'Сообщение будет удалено для всех участников. Отменить это действие нельзя.'}</p>
      <FormError message={markError}/><div className="button-row"><button type="button" className="button secondary" disabled={markBusy} onClick={()=>setDeleting(null)}>Отмена</button>
        <button type="button" className="button primary" disabled={markBusy} onClick={removeMessage}>{markBusy?'Удаляем…':'Удалить'}</button></div>
    </Dialog>}
    {messageInfo&&<MessageInfo topic={topic} message={messageInfo} region={data.region} close={()=>setMessageInfo(null)}/>}
    {actionMessage&&<Dialog title="Действия с сообщением" className="message-sheet" busy={markBusy} onClose={()=>{if(!markBusy){setActionMessage(null);setMarkError('');}}}>
      {selectingText?<textarea aria-label="Текст для выделения и копирования" readOnly autoFocus rows={5} value={actionMessage.body} onFocus={e=>e.target.select()}/>:<p className="message-quote">{messageLabel(actionMessage.body)||actionMessage.file_name||data.materials.find(c=>c.id===actionMessage.material_id)?.title||'Прикреплённый материал'}</p>}
      {canReact&&!selectingText&&<fieldset className="message-reaction-picker" disabled={markBusy}>
        <legend className="sr-only">Выберите реакцию</legend>
        <div className="reaction-strip"><div className="quick-reactions">{quickReactions.map(emoji=><button key={emoji} type="button"
          aria-label={reactionNames.get(emoji)} aria-pressed={ownReaction===emoji} onClick={()=>reactTo(reactionMessage,emoji)}>{emoji}</button>)}
          </div><button type="button" className="more-reactions" aria-label="Другие реакции" aria-expanded={reactionPalette} onClick={()=>setReactionPalette(value=>!value)}><Smile size={20}/>Ещё</button>
        </div>
        {reactionPalette&&<EmojiChoices selected={ownReaction} onPick={emoji=>reactTo(reactionMessage,emoji)} label="Все реакции"/>}
      </fieldset>}
      <div className="message-actions">
        {canReply&&<button type="button" disabled={markBusy} onClick={()=>chooseReply(actionMessage)}><Reply size={18}/>Ответить</button>}
        {canForward&&<button type="button" disabled={markBusy} onClick={()=>{setActionMessage(null);setForwarding(actionMessage);}}><Forward size={18}/>Переслать</button>}
        {copyable&&<button type="button" disabled={markBusy} onClick={async()=>{
          try{await navigator.clipboard.writeText(actionMessage.body);setActionMessage(null);}
          catch{setSelectingText(true);setMarkError('Выделите нужный текст и выберите «Скопировать».');}
        }}><Copy size={18}/>Скопировать текст</button>}
      </div>
      <div className="message-actions">
        {copyable&&<button type="button" disabled={markBusy} onClick={()=>setSelectingText(true)}><TextCursorInput size={18}/>Выделить текст</button>}
        {actionMessage.author===data.viewer.id&&copyable&&Date.now()-actionMessage.created_at<=messageEditWindow&&<button type="button" disabled={markBusy} onClick={()=>{setEditing(actionMessage);setActionMessage(null);}}><Pencil size={18}/>Изменить сообщение</button>}
        {canPinMessage&&<button disabled={markBusy} onClick={()=>mark('message/pin',pinned?.seq!==actionMessage.seq,actionMessage)}><Pin size={18}/>{pinned?.seq===actionMessage.seq?'Открепить сообщение':'Закрепить сообщение'}</button>}
        <button type="button" disabled={markBusy} onClick={()=>mark('message/unread',personalMark?.seq!==actionMessage.seq,actionMessage)}><Mail size={18}/>{personalMark?.seq===actionMessage.seq?'Снять отметку непрочитанного':'Отметить как непрочитанное'}</button>
        <button type="button" disabled={markBusy} onClick={()=>{setMessageInfo(actionMessage);setActionMessage(null);}}><Info size={18}/>Сведения</button>
      </div>
      {actionMessage.author===data.viewer.id&&Date.now()-actionMessage.created_at<=120000&&<div className="message-actions"><button type="button" className="danger" disabled={markBusy} onClick={()=>{setDeleting(actionMessage);setActionMessage(null);setMarkError('');}}><Trash2 size={18}/>Удалить сообщение</button></div>}
      <FormError message={markError}/></Dialog>}
    <div className="feed-stage"><div ref={feed} className="message-feed" onScroll={e=>{
      const el=e.currentTarget;
      const distance=el.scrollHeight-el.scrollTop-el.clientHeight;
      if(moreAfter.current&&distance<el.clientHeight*1.5)void load(0,true);
      sticking.current=!moreAfter.current&&distance<40;
      setAway(!sticking.current);rememberPlace();
    }}>
      {fault&&<p className="form-error" role="alert">{fault} <button type="button" className="text-button chat-load-retry" onClick={()=>load(0,true)}>Повторить</button></p>}
      {historyFault&&<p className="form-error" role="alert">{historyFault.message} <button type="button" className="text-button chat-load-retry" disabled={older} onClick={()=>loadEarlier(historyFault.before)}>Повторить</button></p>}
      {!loaded&&!fault&&<p className="muted">Загружаем сообщения…</p>}
      {loaded&&!messages.length&&<Empty icon={MessageCircle} title={publishing||mirror?'Пока нет объявлений':personal?'Начните переписку':'Обсуждение открыто'}>{publishing?'Опубликуйте новость для сотрудников обоих регионов.':mirror?'Здесь появятся новости руководства.':personal?'Сообщения видите вы и ваш собеседник.':regular?'Здесь появятся сообщения коллег по теме «'+topic.title+'».':group||nested?'Переписку видят участники этой группы.':'Здесь появятся сообщения руководства.'}</Empty>}
      <MessageList onQuote={jumpToMessage} onForwardPhoto={canForward?setForwarding:null} divider={divider} onContact={setContact} messages={messages} ranges={ranges} older={older} loadEarlier={loadEarlier} viewerId={data.viewer.id} materials={data.materials} region={data.region} shared={shared}
        personal={personal} peerReadThrough={peerReadThrough} canDownload={canDownloadWorkFiles(data.viewer)} anchor={anchor} today={today} allowMenu={true} openMenu={openMessageMenu} onReact={canReact?reactTo:null} onReply={canReply?chooseReply:null}/>
    </div>{away&&!anchor&&<IconButton className="jump-latest" icon={ArrowDown} label="К последним сообщениям" onClick={()=>{
      if(moreAfter.current){
        moreAfter.current=false;reads.invalidate();latestPage.current=null;void load();
      }
      sticking.current=true;feed.current.scrollTop=feed.current.scrollHeight;setAway(false);
    }}/>}</div>
    {anchor&&<button className="recent-messages" onClick={()=>{latest.current=topic.id;goto('topics',topic.id,'',data.region);}}>К последним сообщениям</button>}
    {readOnly?<div className="chat-readonly"><LockKeyhole size={16}/>{common?'Архив · Только чтение':!participates?'Чат доступен для просмотра':mirror&&canReact?'Объявления руководства · Можно ставить реакции':mirror?'Объявления руководства · Только чтение':'Публикацию объявлений разрешает владелец.'}</div>:!moderation?null:selfMute?<ReadOnlyChat mute={selfMute}>{scheduleButton}</ReadOnlyChat>:personal&&directTool==='voice'?
      <div className="composer voice-composer" data-update-sensitive><PageContent fallback={<p role="status">Открываем микрофон…</p>}>
        <VoiceRecorder onUnavailable={()=>{closeVoice();setSaveError('Не удалось открыть микрофон. Повторите попытку.');}} topic={topic} replyTo={reply?.seq} replyPart={reply?.part} press={voiceInput.current} onClose={closeVoice} onSent={afterDirectSend}/>
      </PageContent></div>:<form ref={composer} className="composer" onSubmit={send}
        data-web-update-sensitive={Boolean(saving||preparingFile||preparingJpeg||photoPending||reply||fileHint||saveError)||undefined}>
      <div className="composer-context" role="region" aria-label="Вложения и ответ" tabIndex={saveError||fileHint||reply||material||canSwitch?0:undefined}>
      {canSwitch&&<button type="button" className="text-button draft-switch" disabled={saving||preparingJpeg||Boolean(preparingFile)}
        aria-label={occupied?'Черновик '+(index+1)+' из 2. Перейти '+(index?'к первому':'ко второму'):'Открыть другой черновик'}
        onMouseDown={keepCaret} onClick={()=>{
          if(lock.current||filePreparationRef.current)return;
          setSaveError('');setAttaching(false);setPanel(null);switchDraft();
        }}>{occupied?'Черновик '+(index+1)+' из 2':'Открыть другой черновик'} <span aria-hidden="true">⇄</span></button>}
      <FormError message={saveError}/>
      <input type="file" hidden multiple ref={filePicker} accept={chatFileAccept} aria-label="Файл для чата" onChange={e=>{const selected=Array.from(e.target.files||[]),append=Boolean(file&&chatMediaType(file.name));e.target.value='';chooseComposerFiles(selected,append);}}/>
      {!preparingFile&&fileHint&&personal&&!chatMediaType(fileHint.name)&&<small>Для первого получения держите приложение открытым на этом устройстве.</small>}
      {files?.length>1&&<ChatAlbumDraft files={files} progress={preparingFile?photoProgress:undefined} disabled={saving||Boolean(preparingFile)} onRemove={index=>{setSaveError('');chooseComposerFiles(files.filter((_,i)=>i!==index),false);}}/>}
      {!files&&fileHints?.length>1&&<small>Выберите набор из {fileHints.length} фото заново после обновления страницы.</small>}
      {(!files?.length||Boolean(preparingFile))&&(preparingFile||fileHint)&&<div className="attach-row chat-file-draft"><Paperclip size={17}/><span>{(preparingFile||fileHint).name}<small role={preparingFile?'status':undefined}>{preparingFile?(photoProgress||'Готовим файл…'):file?saving?'Отправляем…':bytesLabel(fileHint.size):'Выберите файл ещё раз после обновления страницы'}</small></span>
        {!preparingFile&&!file&&<button type="button" className="text-button" onClick={()=>pickAttachment(chatMediaType(fileHint.name)?chatMediaAccept:chatFileAccept)}>Выбрать</button>}
        <IconButton label="Убрать файл" icon={X} disabled={saving} onClick={()=>{photoAttempt.current++;filePreparationRef.current=null;setFilePreparation(null);setPreparingJpeg(false);setJpegRecovery(null);setJpegReady(null);setSaveError('');editDraft(key,{file:null,photoPending:false,photoReduction:null});}}/></div>}
      {photoPending&&file&&!preparingFile&&<button type="button" className="text-button" disabled={saving}
        onClick={()=>chooseComposerFiles(files||[file])}>Повторить подготовку</button>}
      {photoReduction&&<small role="status">Размер уменьшен: {bytesLabel(photoReduction.originalSize)} → {bytesLabel(photoReduction.size)}. Оригиналы на устройстве сохранены.</small>}
      {jpegReady===file&&file&&<small role="status">JPEG-копия готова. Нажмите «{sendLabel}».</small>}
      {recoverable&&<div className="chat-photo-recovery"><p>Обычный кадр без движения, HDR и метаданных. Оригинал на устройстве сохранится.</p>
        <div className="chat-photo-actions"><button type="button" className="text-button" disabled={saving||preparingJpeg} onClick={prepareJpegCopy}>{preparingJpeg?'Готовим JPEG-копию…':'Подготовить JPEG-копию'}</button>
        <button type="button" className="text-button" onClick={()=>{photoAttempt.current++;setPreparingJpeg(false);setJpegRecovery(null);setSaveError('');}}>Отмена</button></div></div>}
      {(attaching||material)&&<div className="attach-row"><label htmlFor="message-material">Материал</label><Select id="message-material" value={material} onChange={e=>setMaterial(e.target.value)}><option value="">Выберите материал</option>{data.materials.map(c=><option value={c.id} key={c.id}>{c.title}</option>)}</Select><IconButton label="Убрать вложение" icon={X} onClick={()=>{setMaterial('');setAttaching(false);}}/></div>}
      {reply&&<div className="ops-reply">
        {reply.blocked?<span role="status">{reply.message}{reply.retry&&<button type="button" className="text-button reply-check" onClick={reply.retry}>Повторить проверку</button>}</span>:
          <span>Ответ · {reply.name} · {(reply.photoLabel||reply.body||reply.file_name||'Вложение').slice(0,100)}</span>}
        <button type="button" aria-label="Отменить ответ" onClick={()=>setReply(null)}>×</button>
      </div>}
      </div>
      {!panel&&mention.menu}
      {panel==='emoji'&&<div className="composer-palette" id="message-emoji" onMouseDown={keepCaret}><EmojiChoices label="Эмодзи для сообщения" onPick={insertEmoji}/></div>}
      {panel==='stickers'&&<div className="composer-palette sticker-palette" id="message-stickers"><StickerPalette disabled={saving||Boolean(reply?.blocked)} onPick={sendSticker}/></div>}
      {panel==='tools'&&<div className="composer-tools message-actions" id="message-tools" role="group" aria-label="Действия с сообщением" onMouseDown={keepCaret}>
        <button type="button" disabled={saving} onClick={()=>pickAttachment(chatMediaAccept)}><Images size={18}/>Фото и видео</button>
        <button type="button" disabled={saving} onClick={()=>pickAttachment('image/*',true)}><Camera size={18}/>Снять фото</button>
        <button type="button" disabled={saving} onClick={()=>pickAttachment(chatFileAccept)}><Paperclip size={18}/>Прикрепить файл</button>
        {canAttachMaterial&&<button type="button" onClick={()=>{setPanel(null);setAttaching(true);focusComposerControl('#message-material');}}><BookOpen size={18}/>Прикрепить материал</button>}
      </div>}
      {publishing&&<div className="announcement-audience" id="announcement-audience">Вся команда · оба региона</div>}
      <div className={"compose-line"+(draft.trim()?" compose-expanded":showRecorders?" compose-recorders":"")}>
        <div className="compose-field">
          {!textOnly&&<IconButton className="compose-attach" icon={ChatClip} label="Вложения" aria-controls="message-tools" aria-expanded={panel==='tools'} onMouseDown={keepCaret} onClick={e=>togglePanel('tools',e)}/>}
          {scheduleButton}
          <div className="compose-input">
          <span aria-hidden="true" className="compose-measure">{draft+'\u200b'}</span>
          <textarea ref={composerText} aria-label="Сообщение" aria-describedby={publishing?'announcement-audience':undefined} placeholder={publishing?'Объявление…':'Сообщение…'} rows={1} maxLength={4000} value={draft} {...mention.props} onPaste={textOnly?undefined:pasteComposerFile}
            onClick={e=>{setPanel(null);mention.props.onClick(e);}}
            onChange={e=>{setPanel(null);mention.props.onChange(e);}}
            onKeyDown={e=>{if(mention.onKeyDown(e))return;if(!e.nativeEvent.isComposing&&e.key==='Enter'&&(e.ctrlKey||e.metaKey))send(e);}}/>
        </div>{!textOnly&&<IconButton icon={ChatSticker} label="Отправить стикер" aria-expanded={panel==='stickers'} aria-controls="message-stickers" onClick={e=>togglePanel('stickers',e)}/>}<IconButton icon={ChatSmile} label="Добавить эмодзи в сообщение" aria-expanded={panel==='emoji'} aria-controls="message-emoji" onMouseDown={keepCaret} onClick={e=>togglePanel('emoji',e)}/></div>
        {showRecorders?
          <><IconButton className="send-button compose-video" icon={Video} label="Видеосообщение" title={systemVideo?'Снять видеокружок':'Нажмите или удерживайте для записи'} {...(systemVideo?{onClick:openVideo}:videoPress.button)}/>
          <IconButton className="send-button compose-record" icon={Mic} label="Голосовое сообщение" title="Нажать для записи, удерживать для быстрой отправки" {...voicePress.button}/></>:
          <button type="submit" disabled={reply?.blocked||saving||preparingJpeg||photoPending||Boolean(preparingFile)||Boolean(fileHint&&!file)||!draft.trim()&&!material&&!file} className="send-button" aria-busy={saving} aria-label={saving?(publishing?'Публикуем объявление':'Отправляем сообщение'):sendLabel} {...schedulePress}>
            {saving?<LoaderCircle className="spin" size={20} aria-hidden="true"/>:<ChatPlane size={24} aria-hidden="true"/>}
          </button>}
      </div>
    </form>}</section>;
}
export function Chats({ onDisplayed, data, id, filters, setFilters, refresh, anchor, refreshActivity, view, settings,writeOwner,createTopic }) {
  useLayoutEffect(()=>{onDisplayed?.(true);return ()=>onDisplayed?.(false);},[onDisplayed]);
  const [openByFolder,setOpenByFolder]=useState({}),[orderRoute,setOrderRoute]=useState(null),[groupPanel,setGroupPanel]=useState('');
  const latest=useRef(null);
  const [receipt,setReceipt]=useState(null);
  const signal=useRequestSignal(data.viewer.id+'/'+data.viewer.active_format+'/'+data.region);
  const readAll=useCallback(async topic=>{
    // A group row includes unread children. Only acknowledge its own timeline.
    const request={topic_id:topic.id,seq:topic.last_seq,all:true,...topic.unread_signature&&{marker:topic.unread_signature}};
    await readChatReceipt('read?region='+data.region,request,signal);
    if(signal.aborted)throw Object.assign(new Error(),{cancelled:true});
    setReceipt(request);
    refresh();refreshActivity();
  },[data.region,refresh,refreshActivity,signal]);
  const lastDirectQuery=useRef(''),[directQuery,setDirectQuery]=useState('');
  const [searchSpec,setSearchSpec]=useState(null),[searchOpen,setSearchOpen]=useState(false),[searchSelected,setSearchSelected]=useState(null);
  const searchScope=data.viewer.id+'/'+data.viewer.active_format+'/'+data.region+'/'+(view||'topic');
  useEffect(()=>{setSearchSpec(null);setSearchOpen(false);setSearchSelected(null);},[searchScope]);
  useEffect(()=>{if(searchSelected&&(id!==searchSelected.topic_id||searchSelected.seq>0&&anchor!==searchSelected.seq)){setSearchSpec(null);setSearchOpen(false);setSearchSelected(null);}},[id,anchor,searchSelected]);
  const filterCount=Number(filters.area!=='*')+Number(filters.unreadOnly);
  const brew=data.viewer.active_format==='brew',leadership=isLeader(data.viewer);
  const active=view==='lead'&&!leadership?'topic':view||'topic';
  const childUnread=useMemo(()=>active==='direct'?groupTopicUnread(data.rooms):null,[active,data.rooms]);
  const filtersOpen=Boolean(openByFolder[active]);
  const orderScope=active+'/'+data.region+'/'+(id||'');
  useEffect(()=>{
    const close=()=>setOrderRoute(null);
    window.addEventListener('hashchange',close);
    return ()=>window.removeEventListener('hashchange',close);
  },[]);
  const room=(active==='topic'?[...data.topics,data.chat_archive].filter(Boolean):data.rooms).find(t=>t.id===id&&(t.kind===active||active==='direct'&&['private_group','group_topic'].includes(t.kind)));
  const [phone]=useState(()=>window.matchMedia('(max-width:760px), (pointer:coarse) and (orientation:landscape) and (max-width:1000px) and (max-height:550px)'));
  const [compact,setCompact]=useState(phone.matches),[menu,setMenu]=useState(false);
  useEffect(()=>{
    const sync=()=>setCompact(phone.matches);
    sync();phone.addEventListener('change',sync);
    return ()=>phone.removeEventListener('change',sync);
  },[phone]);
  useEffect(()=>setMenu(false),[compact,orderScope]);
  const strip=useRef(null);
  useLayoutEffect(()=>{
    const nav=strip.current,selected=nav.querySelector('[aria-pressed=true]');
    if(!compact||!selected)return;
    const reveal=()=>{
      if(nav.scrollWidth<=nav.clientWidth)return;
      const frame=nav.getBoundingClientRect(),tab=selected.getBoundingClientRect();
      if(tab.left<frame.left)nav.scrollLeft+=tab.left-frame.left;
      else if(tab.right>frame.right)nav.scrollLeft+=tab.right-frame.right;
    };
    reveal();
    if(!window.ResizeObserver)return;
    const observer=new ResizeObserver(reveal);observer.observe(nav);observer.observe(selected);
    return ()=>observer.disconnect();
  },[active,compact]);
  // Keep the thread, composer and search field still. Wait for the new list before animating it.
  const layout=useRef(null),previousMode=useRef(active);
  useLayoutEffect(()=>{
    const modes=['topic','lead','direct'];
    const direction=Math.sign(modes.indexOf(active)-modes.indexOf(previousMode.current));
    previousMode.current=active;
    if(window.matchMedia('(prefers-reduced-motion: reduce)').matches)return;
    const target=layout.current?.querySelector(room?'.thread-topic-title > span':'.room-results');
    const transition=target?.animate?.([
      {opacity:.74,transform:'translateX('+(room?6:direction*14)+'px)'},{opacity:1,transform:'none'}
    ],{duration:room?145:165,easing:'ease-out'});
    return ()=>transition?.cancel();
  },[room?.id,active,data.region]);
  const groupId=room?.kind==='private_group'?room.id:room?.kind==='group_topic'?room.parent_id:'';
  useEffect(()=>{setGroupPanel(open=>open===groupId?open:'');},[groupId]);
  const selectedGroup=active==='direct'&&groupId?data.rooms.find(t=>t.kind==='private_group'&&t.id===groupId):null;
  const privateUnread=kind=>kind==='topic'?data.topics.filter(t=>!t.archived).reduce((n,t)=>n+t.unread,0):data.rooms.filter(r=>(r.kind===kind||kind==='direct'&&['private_group','group_topic'].includes(r.kind))&&!r.archived).reduce((n,r)=>n+r.unread,0);
  const folderTopics=useMemo(()=>{
    if(active==='lead')return data.rooms.filter(room=>room.kind==='lead');
    return active==='topic'?data.topics:[];
  },[active,data.rooms,data.topics]);
  const topics=useMemo(()=>filterTopics(folderTopics.filter(t=>!t.archived&&!t.personal_hidden),{...filters,query:''}),[folderTopics,filters]);
  function changeFilter(values) {
    setFilters(current => ({...current, ...values}));
  }
  function openSearch(topic=null){setSearchSelected(null);setSearchSpec({query:topic?'':active==='direct'?directQuery:filters.query,view:active,region:data.region,topic:topic?.id});setSearchOpen(true);}
  const canArrange=brew&&data.viewer.is_owner&&active!=='direct';
  const regions=active==='topic'&&<nav className="city-switch" data-swipe-tabs aria-label="Регионы чата">
    {Object.entries(chatRegions).map(([key,label])=><button key={key} type="button" aria-label={label} aria-pressed={data.region===key} onClick={()=>{if(key!==data.region)goto('topics','','',key);}}>
      {compact&&key==='domodedovo'?<><span className="city-long">{label}</span><span className="city-short">ДМД</span></>:label}
    </button>)}
  </nav>;
  const filterToggle=active!=='direct'&&<button type="button" className={compact?'button secondary':'icon-button'} aria-label="Фильтры тем" aria-expanded={filtersOpen} aria-controls="topic-filters" onClick={()=>setOpenByFolder(current=>({...current,[active]:!current[active]}))}>
    <SlidersHorizontal size={19}/>{compact&&<span>Фильтры тем{filterCount?' · '+filterCount:''}</span>}
  </button>;
  const menuOpen=compact&&menu&&!room;
  const actionsDialog=personal=>menuOpen&&<Dialog title="Действия чата" className="chat-topic-menu" onClose={()=>setMenu(false)}>
    <div className="ops-topic-menu" onClick={event=>{if(event.target.closest('button'))setMenu(false);}}>
      {personal}
      {filterToggle}
      {canArrange&&<button type="button" className="button secondary" onClick={()=>setOrderRoute(orderScope)}><ListOrdered size={19}/>Порядок тем</button>}
      {createTopic&&<button type="button" className="button secondary" onClick={createTopic}><Plus size={19}/>Новая тема</button>}
      {writeOwner&&<button type="button" className="button secondary" aria-haspopup="dialog" onClick={writeOwner}><MailPlus size={19}/>Анонимно владельцу</button>}
    </div>
  </Dialog>;
  return <>{searchSpec&&<ChatSearch key={searchScope+'/'+(searchSpec.topic||'')+'/'+searchSpec.query} spec={searchSpec} open={searchOpen} close={()=>{setSearchOpen(false);setSearchSpec(null);setSearchSelected(null);}} onReset={()=>setSearchSelected(null)} onSelect={item=>{setSearchSelected(item);setSearchOpen(false);}}/>}
    {searchSpec&&searchSelected&&id===searchSelected.topic_id&&(!searchSelected.seq||anchor===searchSelected.seq)&&!searchOpen&&<button type="button" className="text-button search-return" onClick={()=>setSearchOpen(true)}><ChevronLeft size={18}/>Вернуться к результатам поиска</button>}
    {orderRoute===orderScope&&canArrange&&<TopicOrderDialog key={active} data={data} kind={active} refresh={refresh} onClose={()=>setOrderRoute(null)}/>}
    {active!=='direct'&&actionsDialog()}
    <div className={'chat-mode-bar'+(canArrange?' arrange-topics':'')}>
    <nav ref={strip} className="chat-modes" data-swipe-tabs data-mode-count={leadership?3:2} data-mode-unread={privateUnread('topic')||privateUnread('lead')||privateUnread('direct')?true:undefined} aria-label="Виды переписок">
      {Object.entries({topic:'Общие чаты',...(leadership?{lead:'Чат руководства'}:{}),direct:'Личные'}).map(([key,label])=><button type="button" key={key} aria-label={label} aria-pressed={active===key} onClick={()=>gotoChatView(key)}>
        <span className="mode-long">{label}</span><span aria-hidden="true" className="mode-short">{{topic:'Общие',lead:'Руководство',direct:'Личные'}[key]}</span>
        {privateUnread(key)>0&&<b>{privateUnread(key)>99?'99+':privateUnread(key)}</b>}
      </button>)}
    </nav>
    <div className={'chat-search-row'+(!compact&&active!=='direct'?' with-filters':'')}>
      <SearchBox icon={false} value={active==='direct'?directQuery:filters.query} onChange={query=>{if(active==='direct'){lastDirectQuery.current=query;setDirectQuery(query);}else changeFilter({query});}} placeholder={compact?'Поиск чатов':active==='direct'?'Имя или сообщение':'Тема или сообщение'} onSubmit={()=>openSearch()}/>
      <button type="button" className="icon-button chat-search-toggle" aria-label="Найти по истории" onClick={()=>openSearch()}><Search size={19} aria-hidden="true"/></button>
      {compact?<>
        {regions}
        <button type="button" className="icon-button chat-actions-toggle" aria-label="Действия чата" aria-haspopup="dialog" aria-expanded={menuOpen} onClick={()=>setMenu(true)}>
          <Ellipsis size={22} aria-hidden="true"/>{active!=='direct'&&filterCount>0&&<b aria-label={'Фильтров: '+filterCount}>{filterCount}</b>}
        </button>
      </>:filterToggle}
    </div>
    </div>
    {!compact&&(active==='topic'||canArrange||createTopic||writeOwner)&&<div className="chat-context-actions">
      {regions}
      <div className="chat-context-buttons">{writeOwner&&<IconButton icon={MailPlus} label="Анонимно владельцу" aria-haspopup="dialog" onClick={writeOwner}>{active==='direct'&&<span>Анонимно владельцу</span>}</IconButton>}
      {canArrange&&<button type="button" className="topic-order-toggle" title="Порядок тем" aria-label="Порядок тем" onClick={()=>setOrderRoute(orderScope)}><ListOrdered size={19} aria-hidden="true"/><span>Порядок тем</span></button>}
      {createTopic&&<IconButton className="button primary create-button" icon={Plus} label="Новая тема" onClick={createTopic}/>}</div>
    </div>}
    <div ref={layout} className={'chat-layout '+(room?'in-chat':id?'no-chat':'no-chat chat-index')+(selectedGroup?' with-group-topics '+(room.kind==='group_topic'?'child-open':'parent-open'):'')+(groupPanel===room?.id&&room?.kind==='private_group'?' parent-topics-open':'')}>
    {active==='direct'&&<DirectChats readAll={readAll} actionsDialog={compact?actionsDialog:null} data={data} childUnread={childUnread} selected={groupId||id} refresh={refresh} lastQuery={lastDirectQuery} searchOpen={filtersOpen} searchQuery={directQuery} onSearch={setDirectQuery}/>}
    {active!=='direct'&&<aside className="room-list" aria-label={active==='lead'?'Темы руководства':'Темы чата'}>
      <div id="topic-filters" className={'chat-tools topic-filters'+(filtersOpen?' expanded':'')}>
                <div className="chat-filter-row">
          <Select aria-label="Раздел чата" value={filters.area} onChange={e=>changeFilter({area:e.target.value})}>
            <option value="*">Все разделы</option>
            {Object.entries(areas).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          </Select>
          <button type="button" className="unread-filter" aria-pressed={filters.unreadOnly}
            onClick={()=>changeFilter({unreadOnly:!filters.unreadOnly})}>
            <Mail size={15} aria-hidden="true"/>Непрочитанные
          </button>
        </div>
        {filtersOpen&&active==='topic'&&data.viewer.can_remove_common_archive&&data.chat_archive&&
          <button type="button" className="text-button topic-filter-reset" onClick={()=>goto('topics',commonChatId,'',data.region)}>Управление архивом форматов</button>}
        {filterCount>0&&topics.length>0&&<button type="button" className="text-button topic-filter-reset" onClick={()=>setFilters(allTopics)}>Сбросить фильтры</button>}
      </div>
      <div className="room-results">
        {topics.map(topic => <ChatListRow readAll={readAll} data={data} topic={topic} viewer={data.viewer.id} actor={data.viewer} refresh={refresh} region={active==='lead'?'global':data.region} active={topic.id===room?.id}
          key={topic.id}/>)}
        {folderTopics.some(t=>t.personal_hidden)&&<details><summary>Скрытые у меня</summary>{folderTopics.filter(t=>t.personal_hidden).map(topic=><ChatListRow readAll={readAll} data={data} key={topic.id} topic={topic} viewer={data.viewer.id} actor={data.viewer} refresh={refresh} region={data.region}/>)}</details>}
        {isLeader(data.viewer)&&folderTopics.some(t=>t.archived)&&<details><summary>Убранные новостные темы</summary>{folderTopics.filter(t=>t.archived).map(topic=><ChatListRow readAll={readAll} data={data} key={topic.id} topic={topic} viewer={data.viewer.id} actor={data.viewer} refresh={refresh} region={active==='lead'?'global':data.region}/>)}</details>}
        {!topics.length && <Empty icon={filters.unreadOnly ? Mail : MessagesSquare}
          title={filters.unreadOnly ? 'Нет непрочитанных тем' : 'Темы не найдены'}
          action={filterCount>0&&<button type="button" className="text-button" onClick={()=>setFilters(allTopics)}>Сбросить фильтры</button>}/>}
      </div>
    </aside>}
    {selectedGroup&&<GroupTopics readAll={readAll} data={data} parent={selectedGroup} selected={room.id} refresh={refresh} onClose={()=>setGroupPanel('')}/>}
    {room
      ? <RoomThread readAll={readAll} receipt={receipt} topicUnread={childUnread?.get(room.id)} latest={latest} key={[data.viewer.id,data.viewer.active_format,data.region,room.id].join('/')} anchor={anchor} refreshActivity={refreshActivity} topic={room} data={data} refresh={refresh} settings={settings} writeOwner={writeOwner} openGroupTopics={()=>setGroupPanel(groupId)} openSearch={openSearch}/>
      : id&&<div className="chat-placeholder"><Empty icon={MessagesSquare} title={active==='direct'?'Личные сообщения':'Тема не найдена'}>
          {active==='direct'?'Выберите переписку или напишите коллеге.':'Откройте тему, чтобы прочитать переписку или написать коллегам.'}
        </Empty></div>}
  </div></>;
}

function GroupPhoto(props){
  const [editing,setEditing]=useState(false);
  return editing?<AvatarEditor {...props} onSaved={()=>{setEditing(false);props.onSaved?.();}} onCancel={()=>setEditing(false)}/>:<button type="button" className="menu-choice" onClick={()=>setEditing(true)}><span className="icon-tile all"><ImagePlus size={21}/></span><span><strong>{props.target.avatar_version?'Изменить фото группы':'Добавить фото группы'}</strong></span></button>;
}
