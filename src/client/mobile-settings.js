import {requestDeadline} from './request-deadline.js';

// Mobile WebView can acknowledge a localStorage write before Android has written it to disk.
// Normal browsers and the legacy package keep their existing storage. No data leaves the device.
export function isMobileWebView(device) {
  return /(?:^|\s)OktaDeskMobile\s+OktaDesk\/\d+(?:\s|$)/.test(device?.navigator?.userAgent || '');
}

export const mobileReadTimeout=1500;
const devices = new WeakMap();
const privateKey = key => key.startsWith('okta-letters/');
function state(device) {
  if (!devices.has(device)) devices.set(device, {values:new Map(), dirty:new Map(), pending:new Set(), fileWrites:new Set(), privateReady:new Set(), status:'idle'});
  return devices.get(device);
}
function connect(device) {
  const local = state(device);
  if (!local.connection) {
    local.connection = requestDeadline(signal => new Promise((resolve, reject) => {
      let failed=false;
      const request = device.indexedDB.open('okta-mobile-settings', 1);
      request.onupgradeneeded = () => {
        if(failed||signal.aborted){request.transaction?.abort();return;}
        request.result.createObjectStore('settings');
        request.result.createObjectStore('letter-receipts');
      };
      request.onsuccess = () => {
        const db = request.result;
        if(failed||signal.aborted){db.close();return;}
        db.onversionchange = () => { db.close(); local.connection = null; };
        resolve(db);
      };
      request.onerror = () => {failed=true;reject(request.error);};
      request.onblocked = () => {failed=true;reject(new Error('Хранилище занято'));};
    }),{timeoutMs:mobileReadTimeout,message:'Не удалось открыть хранилище настроек вовремя. Повторите попытку.'}).catch(error => { local.connection = null; throw error; });
  }
  return local.connection;
}
export function initializeMobileSettings(device = window) {
  if (!isMobileWebView(device)) return Promise.resolve();
  const local = state(device);
  if (!local.initial) {
    local.status = 'saving';
    local.initial = readSavedSettings(device, local).then(() => { local.status = 'ready'; }, error => {
      local.status = 'error';
      local.initial = null;
      throw error;
    });
  }
  return local.initial;
}
async function readSavedSettings(device, local) {
  const saved=await requestDeadline(async signal=>{
    const db=await connect(device);
    if(signal.aborted)throw new Error('Чтение отменено');
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('settings'),values=new Map();
      const cancel=()=>{try{tx.abort();}catch{}};
      signal.addEventListener('abort',cancel,{once:true});
      const request=tx.objectStore('settings').openCursor();
      request.onsuccess=()=>{const cursor=request.result;if(cursor&&!signal.aborted){values.set(cursor.key,cursor.value);cursor.continue();}};
      tx.oncomplete=()=>{signal.removeEventListener('abort',cancel);resolve(values);};
      tx.onabort=()=>{signal.removeEventListener('abort',cancel);reject(tx.error||new Error('Чтение прервано'));};
    });
  },{timeoutMs:mobileReadTimeout,message:'Не удалось прочитать настройки вовремя. Повторите попытку.'});
  // Commit only a completed read. A timed-out cursor never imports partial or
  // late values and cannot overwrite a user's more recent setting.
  for(const [key,value] of saved)if(!local.values.has(key))local.values.set(key,value);
}
export async function loadLetterSettings(account, device = window) {
  if (!account || !isMobileWebView(device)) return;
  const local = state(device), key = 'okta-letters/' + account;
  if (local.privateReady.has(key)) return;
  const saved=await requestDeadline(async signal=>{
    const db=await connect(device);
    if(signal.aborted)throw new Error('Чтение отменено');
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('letter-receipts'),req=tx.objectStore('letter-receipts').get(key);
      const cancel=()=>{try{tx.abort();}catch{}};
      signal.addEventListener('abort',cancel,{once:true});
      req.onsuccess=()=>{signal.removeEventListener('abort',cancel);resolve(req.result);};
      req.onerror=()=>{signal.removeEventListener('abort',cancel);reject(req.error);};
      tx.onabort=()=>{signal.removeEventListener('abort',cancel);reject(tx.error||new Error('Чтение прервано'));};
    });
  },{timeoutMs:mobileReadTimeout,message:'Не удалось прочитать личные данные вовремя. Повторите попытку.'});
  if (saved !== undefined && !local.values.has(key)) local.values.set(key, saved);
  local.privateReady.add(key);
}

export function readDeviceSetting(key, device = window) {
  // Private legacy storage is imported only after this account's durable store
  // was successfully read. An unavailable IDB must not revive stale receipts.
  if(isMobileWebView(device)&&privateKey(key)&&!state(device).privateReady.has(key)&&!state(device).values.has(key))return null;
  if (isMobileWebView(device) && state(device).values.has(key)) return state(device).values.get(key);
  let value = null;
  try { value = device.localStorage.getItem(key); } catch {}
  if (value !== null && isMobileWebView(device)) writeDeviceSetting(key, value, device);
  return value;
}
export function durableTransaction(db, store) {
  try { return db.transaction(store, 'readwrite', {durability:'strict'}); }
  catch (e) {
    if (!(e instanceof TypeError)) throw e;
    return db.transaction(store, 'readwrite');
  }
}
export function trackDeviceFile(promise, device) {
  if (!isMobileWebView(device)) return promise;
  const {fileWrites} = state(device);
  fileWrites.add(promise);
  return promise.finally(() => fileWrites.delete(promise));
}
function persist(device, key, change) {
  const local = state(device);
  const action = connect(device).then(db => new Promise((resolve, reject) => {
    if (local.dirty.get(key) !== change) { resolve(); return; }
    const name = privateKey(key) ? 'letter-receipts' : 'settings';
    const tx = durableTransaction(db, name);
    // A tombstone prevents importing a removed account's older localStorage value.
    tx.objectStore(name).put(change.value, key);
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error);
  })).then(() => {
    if (local.dirty.get(key) === change) {
      local.dirty.delete(key);
      try { device.localStorage.removeItem(key); } catch {}
    }
    return true;
  }, () => false).finally(() => local.pending.delete(action));
  local.pending.add(action);
  return action;
}
// Synchronous reads reflect the latest selection. Mobile callers needing a receipt await this result.
export function writeDeviceSetting(key, value, device = window) {
  if (!isMobileWebView(device)) {
    try {
      if (value === null) device.localStorage.removeItem(key);
      else device.localStorage.setItem(key, value);
      return true;
    } catch { return false; }
  }
  const local = state(device);
  if(privateKey(key)&&value!==null&&!local.privateReady.has(key))return loadLetterSettings(key.slice('okta-letters/'.length),device)
    .then(()=>writeDeviceSetting(key,value,device),()=>false);
  // Explicit account removal wins even over an outstanding/failed read. Keep
  // the tombstone in memory and dirty until the durable write is acknowledged.
  if(privateKey(key)&&value===null)local.privateReady.add(key);
  const change = {value};
  local.values.set(key, value);
  local.dirty.set(key, change);
  return persist(device, key, change);
}
export function mobileSaveState(device, retry = false) {
  const local = state(device);
  if (retry && local.status === 'error') initializeMobileSettings(device).catch(() => {});
  if (retry && !local.pending.size) {
    for (const [key, change] of local.dirty) persist(device, key, change);
  }
  if (local.status !== 'ready') return local.status === 'error' ? 'error' : 'saving';
  if (local.pending.size || local.fileWrites.size) return 'saving';
  return local.dirty.size ? 'error' : 'ready';
}
