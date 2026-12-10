// Mobile WebView can acknowledge a localStorage write before Android has written it to disk.
// Normal browsers and the legacy package keep their existing storage. No data leaves the device.
export function isMobileWebView(device) {
  return /(?:^|\s)OktaDeskMobile\s+OktaDesk\/\d+(?:\s|$)/.test(device?.navigator?.userAgent || '');
}

const devices = new WeakMap();
const privateKey = key => key.startsWith('okta-letters/');
function state(device) {
  if (!devices.has(device)) devices.set(device, {values:new Map(), dirty:new Map(), pending:new Set(), fileWrites:new Set(), status:'idle'});
  return devices.get(device);
}
function connect(device) {
  const local = state(device);
  if (!local.connection) {
    local.connection = new Promise((resolve, reject) => {
      const request = device.indexedDB.open('okta-mobile-settings', 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('settings');
        request.result.createObjectStore('letter-receipts');
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); local.connection = null; };
        resolve(db);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('Хранилище занято'));
    }).catch(error => { local.connection = null; throw error; });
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
  const db = await connect(device);
  await new Promise((resolve, reject) => {
    const tx = db.transaction('settings');
    const request = tx.objectStore('settings').openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      if (!local.values.has(cursor.key)) local.values.set(cursor.key, cursor.value);
      cursor.continue();
    };
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error);
  });
}
export async function loadLetterSettings(account, device = window) {
  if (!account || !isMobileWebView(device)) return;
  const local = state(device), key = 'okta-letters/' + account;
  if (local.values.has(key)) return;
  const db = await connect(device);
  const saved = await new Promise((resolve, reject) => {
    const req = db.transaction('letter-receipts').objectStore('letter-receipts').get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  if (saved !== undefined && !local.values.has(key)) local.values.set(key, saved);
}

export function readDeviceSetting(key, device = window) {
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
  const local = state(device), change = {value};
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
