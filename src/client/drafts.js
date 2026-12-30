import {moveSpans} from './mention-text.js';
const cache = new Map();
const subscribers = new Map();
const empty = Object.freeze({text:'', material:'', token:'', mentions:[]});

export function draftKey(viewer, topic, region = 'kmv') {
  return 'okta-board.draft.' + encodeURIComponent(viewer) + '/' + encodeURIComponent(topic)+(region==='global'?'/global':region==='domodedovo'?'/domodedovo':'');
}

export const hasDraft=value=>Boolean(value&&(value.text||value.material||value.fileHint||value.replyRef));
export function preferredDraft(first,second){
  return hasDraft(second)&&(!hasDraft(first)||(second.picked||0)>(first.picked||0))?1:0;
}
export function selectDraft(key,other){
  const value=readDraft(key);
  if(hasDraft(value))writeDraft(key,{...value,picked:Math.max(value.picked||0,readDraft(other).picked||0)+1});
}

export function readDraft(key) {
  if (!cache.has(key)) {
    let value = empty;
    try {
      const saved = JSON.parse(window.sessionStorage.getItem(key));
      if(saved){delete saved.file;delete saved.files;if(typeof saved.fileHint?.name!=='string')delete saved.fileHint;}
      if (saved && ['text','material','token'].every(k => typeof saved[k] === 'string')) value = {...saved,mentions:Array.isArray(saved.mentions)?saved.mentions.filter(s=>s&&typeof s.id==='string'&&typeof s.label==='string'&&Number.isSafeInteger(s.start)&&saved.text.startsWith('@'+s.label,s.start)):[]};
    } catch {}
    cache.set(key, value);
  }
  return cache.get(key);
}

function writeDraft(key, value) {
  cache.set(key, value);
  try {
    if (hasDraft(value)) {
      const {file,files,...saved}=value;
      window.sessionStorage.setItem(key,JSON.stringify(saved));
    }
    else window.sessionStorage.removeItem(key);
  } catch {}
  subscribers.get(key)?.forEach(notify => notify());
  return value;
}

export function watchDraft(key, notify) {
  if (!subscribers.has(key)) subscribers.set(key, new Set());
  subscribers.get(key).add(notify);
  return () => {
    const listeners = subscribers.get(key);
    listeners?.delete(notify);
    if (!listeners?.size) subscribers.delete(key);
  };
}

export function editDraft(key, values) {
  const current = readDraft(key);
  if(Object.hasOwn(values,'files'))values={...values,file:values.files?.[0]||null};
  const next = {...current, ...values};
  if(Object.hasOwn(values,'file')){
    const file=values.file;
    next.files=values.files?.length>1?values.files:undefined;
    next.fileHints=next.files?.map(file=>({name:file.name,size:file.size,lastModified:file.lastModified}));
    next.fileHint=file?{name:file.name,size:file.size,lastModified:file.lastModified}:null;
    const sameFiles=!current.file||file===current.file&&current.files?.length===next.files?.length&&
      (!next.files||next.files.every((item,i)=>item===current.files[i]));
    if(file&&sameFiles&&current.text===next.text&&current.material===next.material&&current.mentions===next.mentions&&
      current.replyRef===next.replyRef&&current.fileHint?.name===file.name&&current.fileHint.size===file.size&&
      current.fileHint.lastModified===file.lastModified&&JSON.stringify(current.fileHints||null)===JSON.stringify(next.fileHints||null))
      return writeDraft(key,next);
  }
  if(values.text!==undefined&&!values.mentions)next.mentions=moveSpans(current.text,next.text,current.mentions);
  if (current.text===next.text && current.material===next.material && current.mentions===next.mentions&&current.file===next.file&&current.fileHint===next.fileHint&&current.files===next.files&&current.fileHints===next.fileHints&&current.replyRef===next.replyRef) return current;
  return writeDraft(key, {...next, token:''});
}

export function prepareSend(key) {
  const draft = readDraft(key);
  return draft.token ? draft : writeDraft(key, {...draft, token:crypto.randomUUID()});
}

// A known pre-save structural rejection may replace local bytes under the same
// operation token; edits and uncertain responses must not use this path.
export function replaceRejectedDraftPhotos(key,token,files){
  const current=readDraft(key);if(!token||current.token!==token)return false;
  const file=files[0]||null;
  writeDraft(key,{...current,file,files:files.length>1?files:undefined,fileHint:file?{name:file.name,size:file.size,lastModified:file.lastModified}:null,fileHints:files.length>1?files.map(f=>({name:f.name,size:f.size,lastModified:f.lastModified})):undefined});return true;
}
// A lost acknowledgement can leave the queued identifier on a live draft.
// Once its cancellation is confirmed the next schedule needs a fresh id.
export function clearCancelledToken(key,token){
  const current=readDraft(key);
  if(token&&current.token===token)writeDraft(key,{...current,token:''});
}

export function finishSend(key, token, otherKey) {
  const sent=readDraft(key);
  if(!token||sent.token!==token)return;
  // Two matching texts alone never identify the same operation. In particular,
  // a different attachment, reply, mention or pending token owns its own slot.
  if(otherKey){
    const other=readDraft(otherKey);
    const payload=({picked,...data})=>JSON.stringify(data);
    if(other.token===token&&sent.file===other.file&&sent.files===other.files&&payload(sent)===payload(other))
      writeDraft(otherKey,empty);
  }
  writeDraft(key,empty);
}

export function hasUnsentMobileDraft(device=window){
  for(const draft of cache.values())if(hasDraft(draft)||draft.file)return true;
  try{
    const storage=device.sessionStorage;
    for(let i=0;i<storage.length;i++)if(storage.key(i)?.startsWith('okta-board.draft.'))return true;
  }catch{}
  return false;
}

export function hasPendingDraftFile(){
  for(const draft of cache.values())if(draft.file)return true;
  return false;
}

export function forgetDrafts(id,device=window){
  const prefix='okta-board.draft.'+encodeURIComponent(id)+'/';
  for(const key of cache.keys())if(key.startsWith(prefix))cache.delete(key);
  try{
    const storage=device.sessionStorage;
    for(let i=storage.length-1;i>=0;i--){const key=storage.key(i);if(key?.startsWith(prefix))storage.removeItem(key);}
  }catch{}
  for(const [key,listeners] of subscribers)if(key.startsWith(prefix))listeners.forEach(notify=>notify());
}
